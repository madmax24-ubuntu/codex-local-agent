"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const http=require("node:http"),fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {spawn}=require("node:child_process");
const {once}=require("node:events");
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const listen=async s=>{s.listen(0,"127.0.0.1");await once(s,"listening");return "http://127.0.0.1:"+s.address().port};
const script=path.resolve(__dirname,"..",fs.existsSync(path.resolve(__dirname,"../proxy.js"))?"proxy.js":"codex_llamacpp_proxy.js");
const busy="batch slots are active; use BGEN or wait for completion";
const unknown="unknown command (expected GEN, BGEN, BSTOP, STOP, PREFILL, ENC_IMG, IMG, or QUIT; got: BYIELD 0)";
for(const capacity of [1,2])test("generation admission and recovery on "+capacity+" slot(s)",{timeout:30000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"agent-slots-"));
  const seen=[],slots=[],counts=new Map();
  let active=0,peak=0,unblock;
  const gate=new Promise(resolve=>{unblock=resolve});
  const engine=http.createServer(async(req,res)=>{
    if(req.url==="/props")return res.end(JSON.stringify({total_slots:capacity,default_generation_settings:{n_ctx:131072}}));
    if(req.url!=="/v1/responses"){res.writeHead(404);return res.end()}
    let raw="";
    for await(const part of req)raw+=part;
    const body=JSON.parse(raw),id=body.client_metadata.thread_id,n=(counts.get(id)||0)+1;
    seen.push(id);slots.push(body.id_slot);counts.set(id,n);
    peak=Math.max(peak,++active);
    res.once("finish",()=>active--);
    if(id==="parent")await gate;
    if(id==="json"&&n===1){
      res.writeHead(503,{"content-type":"application/json"});
      return res.end(JSON.stringify({error:{message:busy}}));
    }
    res.writeHead(200,{"content-type":"text/event-stream"});
    const send=e=>res.write("data: "+JSON.stringify(e)+"\n\n");
    send({type:"response.created",response:{id:"resp_test",status:"in_progress",output:[]}});
    if(id==="partial")send({type:"response.output_item.done",output_index:0,item:{type:"function_call",id:"fc_x",call_id:"call_x",name:"shell_command",arguments:'{"command":"echo ok"}'}});
    if(id==="partial"||id==="persistent"||id==="recover"&&n<4)send({type:"response.failed",response:{error:{code:"server_error",message:n===1?unknown:n===2?busy:"BGEN: slot 0 busy"}}});
    else send({type:"response.completed",response:{id:"resp_test",status:"completed",output:[{id:"msg_x",type:"message",role:"assistant",status:"completed",content:[{type:"output_text",text:"OK"}]}]}});
    res.end();
  });
  const url=await listen(engine),tmp=http.createServer(),base=await listen(tmp);
  await new Promise(resolve=>tmp.close(resolve));
  const child=spawn(process.execPath,[script],{cwd:dir,stdio:"ignore",env:{...process.env,CODEX_HOME:dir,CODEX_CHECKPOINT_DIR:path.join(dir,"checkpoints"),CODEX_MCP_TOOL_CACHE:path.join(dir,"tools.json"),CODEX_SKILL_DISCOVERY:"0",CODEX_PROXY_DIAG:path.join(dir,"log"),CODEX_PROXY_PORT:new URL(base).port,LLAMA_UPSTREAM:url,CODEX_MEMORY_ENABLED:"0",CODEX_UPSTREAM_RETRY_BASE_MS:"100",CODEX_UPSTREAM_RETRY_MAX_MS:"100",CODEX_DOWNSTREAM_HEARTBEAT_MS:"100"}});
  t.after(async()=>{
    unblock();if(child.exitCode===null){const exited=once(child,"exit");child.kill();await exited}
    engine.closeAllConnections();engine.close();fs.rmSync(dir,{recursive:true,force:true});
  });
  const until=async fn=>{for(let i=0;i<200;i++){if(await fn())return;await sleep(30)}throw Error("timeout "+seen)};
  await until(()=>fetch(base+"/health").then(r=>r.ok,()=>false));
  const run=(id,signal)=>fetch(base+"/v1/responses",{method:"POST",signal,headers:{"content-type":"application/json"},body:JSON.stringify({input:[{type:"message",role:"user",content:"Say OK"}],model:"llm",tools:[],stream:true,client_metadata:{thread_id:id,root_turn_id:"test",...(id==="parent"?{}:{"x-codex-parent-thread-id":"parent"})}})}).then(r=>r.text());
  const parent=run("parent");await until(()=>seen.length===1);
  const a=new AbortController();
  if(capacity===1){
    const canceled=run("cancel",a.signal).catch(e=>e.name);
    await until(()=>fs.readFileSync(path.join(dir,"log"),"utf8").includes("SLOT_QUEUE waiting"));
    a.abort();await canceled;
  }
  const helper=run("helper");
  if(capacity===2)await until(()=>seen.includes("helper"));
  else await sleep(350);
  unblock();
  for(const answer of await Promise.all([parent,helper]))assert.match(answer,/response\.completed/);
  assert.deepEqual(seen,["parent","helper"]);assert.equal(peak,capacity);
  assert.deepEqual(slots,[0,capacity-1]);
  if(capacity===2)return;
  for(const [id,count] of [["recover",4],["json",2],["partial",1],["persistent",5]]){
    const answer=await run(id);
    assert.equal(counts.get(id),count,id);
    if(id==="partial"||id==="persistent")assert.match(answer,/response\.failed/);
    else {assert.match(answer,/response\.completed/);assert.doesNotMatch(answer,/response\.failed/)}
  }
});
