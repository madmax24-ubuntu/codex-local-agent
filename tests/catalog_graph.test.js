"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const os=require("node:os");
const cp=require("node:child_process");
const catalog=require("../tool_catalog");
const graph=require("../memory_graph");

function temp(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"agent-graph-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const name="mcp__demo__inspect";
const schema={type:"object",properties:{path:{type:"string"},count:{type:"integer",minimum:1}},required:["path"],additionalProperties:false};
const tool={type:"function",name,description:"Inspect a file. "+("More reference text. ".repeat(20))+"Never send data outside the workspace.",parameters:schema};
const help={name:"mcp__task_plan__tool_help",type:"function"};
const maps={functionByName:new Map([[name,tool]]),namespaceByFlat:new Map([[name,{}]])};
test("MCP projection retains constraints, cautions and original definitions across turns",()=>{
  const body={tools:[tool,help],input:[]};
  const again=structuredClone(body);
  assert.ok(catalog.project(body,maps)>0);
  assert.equal(body.tools[0].name,name);
  assert.deepEqual(body.tools[0].parameters,schema);
  assert.match(body.tools[0].description,/Never send/);
  assert.ok(tool.description.length>body.tools[0].description.length);
  again.input=[{role:"user",content:"another request"}];
  catalog.project(again,maps);
  assert.deepEqual(again.tools,body.tools);
  assert.equal(catalog.project({tools:[tool]},maps),0);
});
test("invalid arguments get the exact original schema without execution",()=>{
  const body={tools:[tool,help],input:[{type:"function_call",name,call_id:"x"},{type:"function_call_output",call_id:"x",output:"MCP -32602: invalid arguments"}]};
  catalog.project(body,maps);
  assert.equal(body.input.length,2);
  assert.ok(body.input[1].output.includes(JSON.stringify(schema)));
  assert.ok(body.input[1].output.includes(tool.description));
});
test("lookup is metadata only and rejects unknown and ambiguous names",t=>{
  const dir=temp(t),file=path.join(dir,"cache.json");
  const ns={type:"namespace",name:"mcp__demo",tools:[{...tool,name:"inspect"}]};
  fs.writeFileSync(file,JSON.stringify([ns,{...ns,name:"mcp__other"}]));
  assert.equal(catalog.lookup("inspect",file).isError,true);
  assert.equal(catalog.lookup("../../oops",file).isError,true);
  assert.deepEqual(JSON.parse(catalog.lookup(name,file).content[0].text).parameters,schema);
  const out=cp.execFileSync(process.execPath,[path.join(__dirname,"../plan_mcp.js")],{env:{...process.env,CODEX_MCP_TOOL_CACHE:file},input:JSON.stringify({id:1,method:"tools/call",params:{name:"tool_help",arguments:{name}}})+"\n"});
  assert.equal(JSON.parse(out).result.isError,false);
});
const row=(id,problem,files,ok=true)=>({id,problem,files,ok,project:"c:/demo",updated_at:new Date().toISOString(),outcome:ok?"validated":"NEVER_REPEAT"});
const data=[row("a","Knight animation jitter",["src/movement.js"]),row("b","Input bindings",["src/movement.js"]),row("c","Audio stutter",["src/music.js","../unsafe.txt","D:/different/bad.js"],false),{...row("x","Knight",[]),project:"d:/other"},row("denied","Knight",["src/movement.js"]),{...row("old","Knight",[]),updated_at:"2019-01-01"}];
function records(){return graph.records(data,"c:/demo",["denied"],x=>x.ok,x=>x)}
test("cross-language graph lookup is restricted by project, feedback, files and age",()=>{
  const rows=records(),links=graph.graph(rows);
  assert.deepEqual(rows.map(x=>x.id),["a","b","c"]);
  assert.deepEqual(rows[2].files,["src/music.js"]);
  const hits=graph.rank(rows,"анимация рыцаря",links.edges);
  assert.ok(hits.get("a")>hits.get("b"));
  assert.equal(hits.has("c"),false);
  assert.equal(graph.rank(rows,"unrelated",links.edges).size,0);
  assert.ok(graph.rank(rows,"проблема со звуком",links.edges).has("c"));
});
test("Obsidian links resolve, old solutions stay out, revoked notes disappear and manual edits survive",t=>{
  const dir=temp(t),rows=records();
  const sync=r=>graph.vault(dir,"c:/demo",r,graph.graph(r),x=>x);
  sync(rows);
  const root=path.join(dir,"vault",fs.readdirSync(path.join(dir,"vault"))[0]);
  const files=fs.readdirSync(root);
  for(const file of files){
    const text=fs.readFileSync(path.join(root,file),"utf8");
    assert.ok(!text.includes("NEVER_REPEAT"));
    for(const link of text.matchAll(/\[\[([^|]+)\|/g))assert.ok(files.includes(link[1]+".md"));
  }
  const manual=path.join(root,"Index.md");
  fs.appendFileSync(manual,"notes");
  sync([]);
  assert.deepEqual(fs.readdirSync(root),["Index.md"]);
  assert.match(fs.readFileSync(manual,"utf8"),/notes$/);
});

test("restart, compact, failed call recovery and isolated memory",t=>{
  const dir=temp(t);
  const filename=path.resolve(__dirname,"../proxy.js");
  const source=fs.readFileSync(filename,"utf8");
  const Module=require("node:module");
  const env=process.env;
  process.env={...env,CODEX_HOME:dir,CODEX_MEMORY_MAX_ITEMS:"3",CODEX_MEMORY_MAX_CHARS:"1200",CODEX_MEMORY_DIR:dir,CODEX_MEMORY_ENABLED:"1",CODEX_MCP_TOOL_CACHE:path.join(dir,"tools.json"),CODEX_CHECKPOINT_DIR:path.join(dir,"checkpoints")};
  process.argv.push("--selftest");
  t.after(()=>{process.argv.pop();process.env=env});
  const load=()=>{
    const m=new Module(filename);
    m.filename=filename;m.paths=Module._nodeModulePaths(path.dirname(filename));
    m._compile(source.slice(0,source.lastIndexOf('if (process.argv.includes("--selftest"))'))+"module.exports={prepareRequest,MemoryStore,memoryInstructionForRequest}",filename);
    return m.exports;
  };
  const full=[{type:"namespace",name:"mcp__demo",tools:[{...tool,name:"inspect"}]},{type:"namespace",name:"mcp__task_plan",tools:[{...help,name:"tool_help",description:catalog.help.description,parameters:catalog.help.inputSchema}]}];
  const api=load(),store=new api.MemoryStore(dir,true);
  for(const entry of data.slice(0,3))store.upsert({...entry,evidence:entry.ok?["CHECKED_TESTS=PASS"]:[]});
  const user=content=>({type:"message",role:"user",content});
  const prompt=(cwd,content)=>({instructions:"<environment_context><cwd>"+cwd+"</cwd></environment_context>",input:[user(content)]});
  const next=load();
  const memory=next.memoryInstructionForRequest(prompt("C:/demo","Анимация рыцаря"));
  assert.match(memory.block,/validated/);
  assert.ok(memory.block.length<=1200);
  assert.doesNotMatch(next.memoryInstructionForRequest(prompt("C:/other","Анимация рыцаря")).block,/validated/);
  const legacy=next.memoryInstructionForRequest(prompt("C:/demo","проверь звук"));
  assert.match(legacy.block,/music.js/);
  assert.doesNotMatch(legacy.block,/NEVER_REPEAT/);
  assert.equal(store.search("анимация рыцаря","C:/demo",3,["a","b"]).length,0);
  const normal=next.prepareRequest({tools:full,input:[user("Read the file")]});
  for(let i=0;i<3;i++){
    const check=next.prepareRequest({tools:full,input:[user("old"),user("# CONTEXT CHECKPOINT SUMMARY\n## CURRENT TASK\nInspect sample "+i),{type:"function_call",namespace:"mcp__demo",name:"inspect",arguments:"{}",call_id:"arg"},{type:"function_call_output",call_id:"arg",output:"MCP -32602: missing required argument path"}]});
    assert.deepEqual(check.body.tools,normal.body.tools);
    assert.ok(JSON.stringify(check.body.input).includes("Tool reference only"));
    assert.deepEqual(check.maps.functionByName.get(name).parameters,schema);
  }
  store.close();
});
