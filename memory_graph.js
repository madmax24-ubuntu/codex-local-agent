"use strict";

const fs=require("node:fs");
const path=require("node:path");
const crypto=require("node:crypto");
const hash=x=>crypto.createHash("sha256").update(x).digest("hex").slice(0,20);
const groups=[
  /^(?:звук|звуч|аудио|sound|audio|sfx)/u,
  /^(?:анимац|анимир|animat|motion|движен)/u,
  /^(?:персонаж|геро[йяюе]|рыцар|character|hero|knight|avatar)/u,
  /^(?:подвис|зависан|лаги?$|фриз|задержк|тормоз|stutter|latency|freeze|hitch)/u,
  /^(?:мониторинг|мониторить|monitoring|метрик|metric|telemetry|телеметр)/u,
  /^(?:авторизац|аутентификац|вход[аоу]?$|login|authenticat|signin)/u,
  /^(?:баз[аыуе]$|database|sqlite|postgres|mysql)/u,
  /^(?:рендер|отрисов|rendering|renderer)/u,
  /^(?:миграц|migration)/u,
  /^(?:сборк|собрат|build$|компиляц|compilation)/u,
  /^(?:соединен|подключен|connection|reconnect|переподключ)/u
];
const noise=new Set("как почему все что надо сделать исправь проверь снова опять работает нужно для если или это при без the with not and please fix check again error tests test main src index".split(" "));
function terms(s){
  const out=new Set();
  for(const w of String(s).replace(/([a-z])([A-Z])/g,"$1 $2").toLowerCase().match(/[\p{L}\d]{3,48}/gu)||[]){
    if(noise.has(w) || /^\d+$/.test(w))continue;
    out.add(w);
    const i=groups.findIndex(p=>p.test(w));
    if(i>=0)out.add("topic"+i);
    if(w.length>5 && /^[а-яё]+$/u.test(w))out.add(w.replace(/(?:иями|ами|ями|ого|ому|ений|ение|ения|ией|ия|ам|ом|ов|ах|ая|ый|ые|ой|[аеиуяы])$/u,""));
    if(out.size>=120)break;
  }
  return [...out];
}
function relative(file,project){
  const value=String(file).replace(/\\/g,"/").replace(/^\.\//,"");
  const f=value.toLowerCase().startsWith(project.toLowerCase()+"/")?value.slice(project.length+1):value;
  return f.length<=200 && /^(?:[\p{L}\d_. -]+\/)*[\p{L}\d_. -]+\.[a-z\d]{1,14}$/iu.test(f) &&
    !/(?:^|\/)(?:\.{1,2}|\.git|\.ssh|\.env[^/]*|node_modules)(?:\/|$)|\.(?:pem|key|pfx)$/i.test(f)?f:"";
}
function records(items,project,rejected,verified,normalize){
  const blocked=new Set(rejected);
  return items.filter(x=>project!=="global" && normalize(x.project)===project && !blocked.has(x.id) &&
    /^[\w-]{1,80}$/.test(x.id) && Date.parse(x.updated_at)>=Date.now()-180*86400000).map(x=>{
    const files=[...new Set((Array.isArray(x.files)?x.files:[]).map(f=>relative(f,project)).filter(Boolean))].slice(0,12);
    const ok=verified(x);
    return {id:x.id,ok,files,updated:x.updated_at,terms:terms([x.problem,ok?x.outcome:"",...files].join(" ")),item:x};
  }).filter(x=>x.ok || x.files.length);
}

function graph(rows){
  const byFile=new Map(),edges=new Map();
  for(const r of rows)for(const file of r.files){
    if(!byFile.has(file))byFile.set(file,[]);
    byFile.get(file).push(r);
  }
  for(const list of byFile.values()){
    for(const a of list)for(const b of list)if(a!==b){
      if(!edges.has(a.id))edges.set(a.id,new Set());
      edges.get(a.id).add(b.id);
    }
  }
  return {byFile,edges};
}
function rank(rows,query,edges){
  const keys=terms(query).slice(0,36);
  const hits=new Map();
  if(!keys.length || !rows.length)return hits;
  let db;
  try{
    db=new (require("node:sqlite").DatabaseSync)(":memory:");
    db.exec("CREATE VIRTUAL TABLE docs USING fts5(id UNINDEXED, words, tokenize='porter unicode61')");
    const add=db.prepare("INSERT INTO docs VALUES (?,?)");
    for(const r of rows)add.run(r.id,r.terms.join(" "));
    for(const x of db.prepare("SELECT id FROM docs WHERE docs MATCH ? ORDER BY rank LIMIT 32").all(keys.map(k=>'"'+k+'"').join(" OR ")))hits.set(x.id,1);
  }catch{
    for(const r of rows)if(keys.some(k=>r.terms.includes(k)))hits.set(r.id,1);
  }finally{db?.close()}
  for(const r of rows)if(hits.has(r.id)){
    const overlap=keys.filter(k=>r.terms.includes(k));
    const direct=overlap.filter(k=>!/^topic\d+$/.test(k));
    const file=terms(r.files.join(" "));
    const exact=keys.some(k=>file.includes(k));
    if(!r.ok && !exact && direct.length<2 && !overlap.some(k=>/^topic\d+$/.test(k))){hits.delete(r.id);continue}
    const age=Math.max(0,Date.now()-Date.parse(r.updated))/86400000;
    hits.set(r.id,(1+overlap.length*2+(exact?4:0)+Number(r.item.confidence||0))*Math.pow(.5,age/60));
  }
  const byId=new Map(rows.map(r=>[r.id,r]));
  const frequency=new Map();
  for(const r of rows)for(const file of r.files)frequency.set(file,(frequency.get(file)||0)+1);
  for(const [id,score] of [...hits])for(const other of edges.get(id)||[]){
    const target=byId.get(other);
    if(!target?.ok || hits.get(other)===.25 || !target.files.some(f=>frequency.get(f)<=12 && byId.get(id)?.files.includes(f)))continue;
    if(hits.has(other))hits.set(other,hits.get(other)+Math.min(.6,score*.05));
    else if(score>=4.5 && target.files.some(f=>!/(?:^|\/)(?:index|main|app)\./i.test(f) && byId.get(id)?.files.includes(f)))hits.set(other,.25);
  }
  return hits;
}

function vault(dir,project,rows,links,clean){
  const base=path.join(dir,"vault",hash(project));
  for(const entry of [path.dirname(base),base])if(fs.existsSync(entry) && fs.lstatSync(entry).isSymbolicLink())throw Error("Linked vault directory");
  if(!rows.length && !fs.existsSync(base))return;
  fs.mkdirSync(base,{recursive:true,mode:0o700});
  const docs=new Map(),lookup=new Map(rows.map(r=>[r.id,r]));
  const link=(key,title)=>"[["+key+"|"+title+"]]";
  const safe=(s,n)=>clean(s,n).replace(/[\x00-\x1f#<>\[\]{}|!*_\x60\\]/g," ");
  const fileKey=f=>"file-"+hash(project+"\n"+f);
  const note=r=>"case-"+hash(project+"\n"+r.id);
  for(const r of rows){
    const files=r.files.map(f=>link(fileKey(f),f)).join("\n");
    const refs=[...(links.edges.get(r.id)||[])].map(id=>lookup.get(id)).filter(Boolean);
    const related=refs.map(x=>link(note(x),x.updated.slice(0,10)+(x.ok?" · проверено":" · файлы"))).join("\n");
    const text=r.ok?"# Проверенное решение\n\n"+safe(r.item.problem,360)+"\n\n"+safe(r.item.outcome,900):"# История файлов\n\nРезультат не подтверждён. Использовать только для навигации.";
    docs.set(note(r),text+"\n\n"+r.updated+"\n\n"+files+(related?"\n\n## Связанные записи\n\n"+related:""));
  }
  for(const [f,list] of links.byFile)docs.set(fileKey(f),"# "+f+"\n\n"+list.map(r=>link(note(r),r.updated.slice(0,10)+(r.ok?" · проверено":" · файлы"))).join("\n"));
  docs.set("Index","# "+safe(path.basename(project),100)+"\n\n"+[...links.byFile.keys()].map(f=>link(fileKey(f),f)).join("\n")+"\n\n"+rows.filter(r=>!r.files.length).map(r=>link(note(r),r.updated)).join("\n"));
  const managed=text=>{
    const parts=/^<!-- local-agent:([a-f0-9]{20}) -->\n/.exec(text);
    return parts && parts[1]===hash(text.slice(parts[0].length));
  };
  for(const [k,body] of docs){
    const file=path.join(base,k+".md");
    const data="<!-- local-agent:"+hash(body)+" -->\n"+body;
    if(fs.existsSync(file)){
      const old=fs.readFileSync(file,"utf8");
      if(old===data || !managed(old))continue;
    }
    const tmp=file+"."+crypto.randomUUID()+".tmp";
    fs.writeFileSync(tmp,data,{flag:"wx",mode:0o600});
    fs.renameSync(tmp,file);
  }
  for(const f of fs.readdirSync(base)){
    if(!/^(?:case|file)-[a-f0-9]{20}\.md$/.test(f) || docs.has(f.slice(0,-3)))continue;
    const target=path.join(base,f);
    if(managed(fs.readFileSync(target,"utf8")))fs.unlinkSync(target);
  }
}
function pathsFor(rows,query,skip){
  const words=new Set(terms(query)),seen=new Map();
  for(const r of rows)for(const file of r.files){
    if(skip.has(file))continue;
    const points=terms(file).filter(k=>words.has(k)).length;
    if(!points && /(?:^|\/)(?:index|main|app)\./i.test(file))continue;
    seen.set(file,(seen.get(file)||0)+1+points*10);
  }
  return [...seen.keys()].sort((a,b)=>seen.get(b)-seen.get(a)).slice(0,3);
}

module.exports={records,graph,rank,vault,terms,pathsFor};
