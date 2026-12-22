"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const Module=require("node:module");
const os=require("node:os");
const dispatch=require("../mcp_dispatch");
const graph=require("../memory_graph");
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"agent-route-"));
test.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
process.env.CODEX_HOME=process.env.CODEX_MEMORY_DIR=process.env.CODEX_CHECKPOINT_DIR=dir;
process.env.CODEX_MEMORY_ENABLED="0";
process.env.CODEX_MCP_CATALOG="compact";
process.argv.push("--selftest");
const file=path.resolve(__dirname,"../proxy.js");
const source=fs.readFileSync(file,"utf8");
const mod=new Module(file);
mod.filename=file;
mod.paths=Module._nodeModulePaths(path.dirname(file));
mod._compile(source.slice(0,source.lastIndexOf('if (process.argv.includes("--selftest"))'))+"module.exports={prepareRequest,SseTranslator,rewriteResponseObject}",file);
const api=mod.exports;
const fn=(name,parameters,description="Read one item. "+"Detailed usage. ".repeat(110))=>({type:"function",name,description,parameters});
const params={type:"object",properties:{path:{type:"string"},count:{type:"integer",minimum:1},mode:{enum:["read","stats"]},tags:{type:"array",items:{type:"string"}}},required:["path"],additionalProperties:false};
const helper={type:"namespace",name:"mcp__task_plan",tools:[fn("tool_help",{type:"object"},"Get full schema"),fn("update_plan",{type:"object"},"Keep a plan")]};
const inventory=[helper,fn("exec_command",{type:"object"},"Shell"),...["alpha","beta"].map(k=>({type:"namespace",name:"mcp__"+k,tools:[fn("read",params),fn("charge",params,"Requires explicit consent. "+"Costs money. ".repeat(30))]}))];
const user=content=>({role:"user",type:"message",content});
const request=(more=[],tools=inventory,tool_choice="auto")=>api.prepareRequest({model:"llm",tools:structuredClone(tools),tool_choice,input:[user("Read a record"),...more]});
const call=(name,args,id="z")=>({type:"function_call",name:"call_mcp",arguments:JSON.stringify({name,args}),id,call_id:"call_"+id});
const result=(p,item)=>{
  const reply={output:[structuredClone(item)]};
  api.rewriteResponseObject(reply,p.maps);
  return reply.output[0];
};
test("dispatch only current MCP names and preserve native tools and tool choices",()=>{
  const p=request();
  assert.equal(p.maps.catalog.entries.size,4);
  assert.deepEqual(p.body.tools.map(t=>t.name),["call_mcp","exec_command","mcp__task_plan__tool_help","mcp__task_plan__update_plan"]);
  const choice={type:"function",name:"mcp__alpha__read"};
  const forced=request([],inventory,choice);
  assert.ok(forced.body.tools.some(t=>t.name===choice.name));
  assert.equal(forced.maps.catalog.entries.has(choice.name),false);
  assert.equal(request([],inventory.slice(1)).maps.catalog,undefined);
  const a=result(p,call("beta.read",{path:"путь"}));
  assert.equal(a.namespace,"mcp__beta");
  assert.equal(a.name,"read");
  assert.deepEqual(JSON.parse(a.arguments),{path:"путь"});
  assert.equal(a.call_id,"call_z");
  const isolated=structuredClone(inventory);
  isolated[3].name="mcp__gamma";
  const other=request([],isolated);
  assert.ok(other.maps.catalog);
  assert.equal(result(other,call("beta.read",{path:"x"})).name,"tool_help");
  const small=request([],inventory.slice(0,3));
  assert.equal(small.maps.catalog,undefined);
  assert.ok(small.body.tools.some(t=>t.name==="mcp__alpha__read"));
});
test("no command execution for unknown names, truncated calls, invalid inputs or missing documentation",()=>{
  const p=request();
  for(const item of [call("exec_command",{cmd:"echo"}),call("read",{}),call("alpha.charge",{path:"x"}),call("alpha.read",{}),call("alpha.read",{path:"x",mode:"write"}),call("alpha.read",{path:"x",tags:[3]}),call("alpha.read",{path:"x",count:0}),call("alpha.read",{path:"x",unexpected:true}),{...call("beta.read",{}),arguments:"{"}]){
    const fixed=result(p,item);
    assert.equal(fixed.namespace,"mcp__task_plan");
    assert.equal(fixed.name,"tool_help");
    assert.ok(!fixed.arguments.includes("echo"));
  }
});
test("request-specific tool help and history survive without changing catalog prefix",()=>{
  const sample=request();
  const next=request([{type:"function_call",namespace:"mcp__task_plan",name:"tool_help",arguments:'{"name":"beta.charge"}',call_id:"a"},
    {type:"function_call_output",call_id:"a",output:JSON.stringify({name:"mcp__beta__charge",parameters:params})},
    {type:"function_call",namespace:"mcp__alpha",name:"read",arguments:'{"path":"local"}',call_id:"b"},
    {type:"function_call_output",call_id:"b",output:"OK"}]);
  assert.deepEqual(sample.body.tools,next.body.tools);
  assert.equal(result(next,call("beta.charge",{path:"x"})).name,"charge");
  assert.equal(result(sample,call("beta.charge",{path:"x"})).name,"tool_help");
  const history=next.body.input.find(x=>x.name==="call_mcp");
  assert.deepEqual(JSON.parse(history.arguments),{name:"alpha.read",args:{path:"local"}});
  for(let i=0;i<3;i++)assert.deepEqual(request([user("# CONTEXT CHECKPOINT SUMMARY\n## CURRENT TASK\nRead a record "+i)]).body.tools,sample.body.tools);
});
test("fragmented interleaved SSE calls resolve once, retain indexes and agree with JSON",()=>{
  const p=request();
  const tr=new api.SseTranslator(p.maps);
  const send=e=>tr.translate("data: "+JSON.stringify(e)).map(x=>JSON.parse(x.slice(5)));
  const items=[call("alpha.read",{path:"A"},"a"),call("beta.read",{path:"B"},"b")];
  for(const [i,item] of items.entries()){
    assert.deepEqual(send({type:"response.output_item.added",output_index:i,item:{...item,arguments:""}}),[]);
    for(const delta of [item.arguments.slice(0,12),item.arguments.slice(12)])assert.deepEqual(send({type:"response.function_call_arguments.delta",item_id:item.id,call_id:item.call_id,delta}),[]);
  }
  for(const i of [1,0]){
    const raw=items[i];
    const out=send({type:"response.output_item.done",output_index:i,item:{...raw,arguments:""}});
    assert.deepEqual(out.map(e=>e.type),["response.output_item.added","response.function_call_arguments.done","response.output_item.done"]);
    assert.ok(out.every(e=>e.output_index===i));
    assert.deepEqual(out[2].item,result(p,raw));
    assert.equal(out[1].arguments,out[2].item.arguments);
  }
});
test("large groups of notes retain all reverse edges and manual edits",()=>{
  const rows=Array.from({length:31},(_,i)=>({id:String(i),updated:"2026-12-01",files:["one.txt"],ok:false}));
  const links=graph.graph(rows);
  for(const r of rows)assert.equal(links.edges.get(r.id).size,30);
  graph.vault(dir,"c:/demo",rows,links,x=>x);
  const folder=path.join(dir,"vault",fs.readdirSync(path.join(dir,"vault"))[0]);
  const files=fs.readdirSync(folder).filter(n=>n.startsWith("case-"));
  for(const f of files)assert.equal(fs.readFileSync(path.join(folder,f),"utf8").match(/\[\[case-/g)?.length,30);
});

test("only recover missing tools from the same chat and project, never widen a live subset",()=>{
  const compact=user("# CONTEXT CHECKPOINT SUMMARY\n## CURRENT TASK\nRead a file");
  const run=(thread,project,tools,summary)=>api.prepareRequest({model:"llm",tools:structuredClone(tools),metadata:{thread_id:thread},input:[user("<environment_context><cwd>"+project+"</cwd></environment_context>"),summary?compact:user("Read a file")]}).maps;
  run("sessionA","C:/one",inventory,false);
  const sparse=[inventory[1],{type:"namespace",name:"multi_agent_v1",tools:[fn("wait_agent",{type:"object"})]}];
  assert.ok(run("sessionA","C:/one",sparse,true).namespaceByFlat.has("mcp__alpha__read"));
  assert.equal(run("sessionB","C:/one",sparse,true).namespaceByFlat.has("mcp__alpha__read"),false);
  assert.equal(run("sessionA","C:/two",sparse,true).namespaceByFlat.has("mcp__alpha__read"),false);
  assert.equal(run("sessionA","C:/one",sparse,false).namespaceByFlat.has("mcp__alpha__read"),false);
  assert.equal(run("sessionA","C:/one",inventory.slice(0,3),true).namespaceByFlat.has("mcp__beta__read"),false);
  assert.equal(run("sessionA","C:/one",sparse,true).namespaceByFlat.has("mcp__beta__read"),false);
});

test("Strata accepts contiguous historical tool pairs without losing commentary or changing the next prefix",()=>{
  const items=[user("Read the test files")];
  const call=(i)=>({type:"function_call",name:"exec_command",arguments:"{}",call_id:"call_"+i});
  const result=(i)=>({type:"function_call_output",call_id:"call_"+i,output:"value "+i});
  for(let i=0;i<96;i++){
    items.push(call(i));
    if(i<43)items.push({type:"message",role:"assistant",content:"Progress "+i});
    items.push(result(i));
  }
  const prep=input=>api.prepareRequest({model:"llm",tools:[],input}).body.input;
  const before=JSON.stringify(items);
  const a=prep(items);
  assert.equal(JSON.stringify(items),before);
  assert.equal(a.filter(x=>x.role==="assistant").length,43);
  assert.equal(a.filter(x=>x.type==="function_call_output").length,96);
  for(const [i,x] of a.entries())if(x.type==="function_call_output")assert.equal(a[i-1].call_id,x.call_id);
  const b=prep([...items,call(96),result(96)]);
  assert.deepEqual(b.slice(0,a.length),a);
  const parallel=[call(1),call(2),result(2),result(1)];
  const order=x=>[x.type,x.call_id];
  assert.deepEqual(prep([user("Inspect files"),...parallel]).slice(-4).map(order),parallel.map(order));
});
