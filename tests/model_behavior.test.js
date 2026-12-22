"use strict";

const assert=require("node:assert/strict");
const {spawn,spawnSync}=require("node:child_process");
const {once}=require("node:events");
const fs=require("node:fs");
const http=require("node:http");
const os=require("node:os");
const path=require("node:path");
const test=require("node:test");
const {setTimeout:delay}=require("node:timers/promises");

const root=path.resolve(__dirname,"..");
const user=content=>({type:"message",role:"user",content});
const tool=(name,properties)=>({type:"function",name,parameters:{type:"object",properties,required:Object.keys(properties)}});
const str={type:"string"},num={type:"integer"};
const shell=tool("exec_command",{cmd:str});
const poll=tool("write_stdin",{session_id:num,chars:str});
const edit={type:"custom",name:"apply_patch",format:{type:"text"}};
const tools=[shell,poll,edit];
const action=(name,args)=>({name,args});
const exec=cmd=>action("exec_command",{cmd});
const environment=dir=>user("<environment_context>\n<cwd>"+dir+"</cwd>\n</environment_context>");
const compact=user("Create a handoff summary for another LLM");
const content=x=>typeof x==="string"?x:JSON.stringify(x);
const toolOutput=(item,output)=>({type:item.type==="custom_tool_call"?"custom_tool_call_output":"function_call_output",call_id:item.call_id,output:content(output)});
const words=out=>out.filter(x=>x.type==="message").flatMap(x=>x.content.map(y=>y.text)).join("\n");
const fnCalls=out=>out.filter(x=>["function_call","custom_tool_call"].includes(x.type));
const portable=path.join(process.env.LOCALAPPDATA||"","CodexPortableRuntime","0.177.1","bin","codex.exe");
const native=process.env.CODEX_TEST_CLI||(process.platform==="win32" && process.env.LOCALAPPDATA && fs.existsSync(portable)?portable:null);
const status=(n,out)=>"Process exited with code "+n+"\nOutput:\n"+out;
const event=(type,item)=>({type,output_index:0,item});

async function emit(res,req,reply,id) {
  if (reply.disconnect) return res.destroy();
  if(reply.failure){
    res.writeHead(200,{"content-type":"text/event-stream"});
    const error={code:"server_error",message:reply.failure};
    return res.end('data: '+JSON.stringify({type:"response.failed",response:{status:"failed",error}})+'\n\n');
  }
  const msg=typeof reply==="string";
  const call="call_"+id;
  const item=msg?{id:"msg_"+id,type:"message",role:"assistant",status:"completed",content:[{type:"output_text",text:reply,annotations:[]}]}:
    {type:"function_call",id:"fc_"+id,call_id:call,name:reply.name,arguments:JSON.stringify(reply.args),status:"completed"};
  const response={id:"resp_"+id,object:"response",model:req.model,status:"completed",output:[item],usage:{input_tokens:1200,output_tokens:24,total_tokens:1224}};
  if (!req.stream) {
    res.setHeader("content-type","application/json");
    return res.end(JSON.stringify(response));
  }
  const events=[{type:"response.created",response:{...response,status:"in_progress",output:[]}},
    event("response.output_item.added",msg?{...item,status:"in_progress",content:[]}:{...item,status:"in_progress",arguments:""})];
  const text=msg?reply:item.arguments;
  for (let i=0;i<text.length;i+=13) events.push({type:msg?"response.output_text.delta":"response.function_call_arguments.delta",
    item_id:item.id,output_index:0,content_index:0,delta:text.slice(i,i+13)});
  events.push(msg?{type:"response.output_text.done",item_id:item.id,output_index:0,content_index:0,text}:
    {type:"response.function_call_arguments.done",item_id:item.id,output_index:0,arguments:text},
    event("response.output_item.done",item),{type:"response.completed",response});
  const wire=Buffer.from(events.map((e,sequence_number)=>"data: "+JSON.stringify({...e,sequence_number})+"\n\n").join("")+"data: [DONE]\n\n");
  res.writeHead(200,{"content-type":"text/event-stream"});
  for (let i=0;i<wire.length;i+=167) {
    res.write(wire.subarray(i,i+167));
    if (i%501===0) await new Promise(resolve=>setImmediate(resolve));
  }
  res.end();
}

async function start(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"portable-model-"));
  const home=path.join(dir,"profile");
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home,"config.toml"),"[agents]\nenabled=true\nmax_concurrent_threads_per_session=4\nmax_depth=1\n");
  const api={dir,home,requests:[],errors:[],answer:()=>{throw Error("unexpected model request")}};
  const server=http.createServer(async(req,res)=>{
    try {
      if(req.url==="/props")return res.end(JSON.stringify({total_slots:5,model_path:"simulation.gguf",default_generation_settings:{n_ctx:131072}}));
      if(req.url!=="/v1/responses"){res.writeHead(404);return res.end();}
      const chunks=[];
      for await(const part of req)chunks.push(part);
      const body=JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const n=api.requests.push(body);
      if (n>450)throw Error("unbounded model loop");
      await emit(res,body,await api.answer(body),n);
    } catch (e) {
      api.errors.push(e);
      if(!res.headersSent)res.writeHead(400,{"content-type":"application/json"});
      res.end(JSON.stringify({error:{message:"simulation failed"}}));
    }
  }).listen(0,"127.0.0.1");
  await once(server,"listening");
  const tmp=http.createServer().listen(0,"127.0.0.1");
  await once(tmp,"listening");
  const port=tmp.address().port;
  await new Promise(r=>tmp.close(r));
  api.url="http://127.0.0.1:"+port;
  api.log=path.join(dir,"trace.log");
  const env={...process.env,CODEX_HOME:home,CODEX_PROXY_PORT:String(port),CODEX_PROXY_HOST:"127.0.0.1",
    LLAMA_UPSTREAM:"http://127.0.0.1:"+server.address().port,CODEX_PROXY_DIAG:api.log,
    CODEX_MEMORY_DIR:path.join(home,"memory"),CODEX_CHECKPOINT_DIR:path.join(home,"checkpoints"),
    CODEX_MCP_TOOL_CACHE:path.join(home,"tools.json"),CODEX_COMPACT_MODE:"instant",
    CODEX_MEMORY_ENABLED:"1",CODEX_SKILL_DISCOVERY:"0",CODEX_LLAMA_SLOT:"0",CODEX_CACHE_PROMPT:"1",
    CODEX_UPSTREAM_RETRY_ATTEMPTS:"2",CODEX_UPSTREAM_RETRY_BASE_MS:"110",CODEX_UPSTREAM_RETRY_MAX_MS:"200"};
  let proc;
  async function stop(){
    if(proc && proc.exitCode===null && proc.signalCode===null){
      const ended=once(proc,"exit");proc.kill();await ended;
    }
  }
  t.after(async()=>{
    await stop();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});
    if(api.errors.length)throw api.errors[0];
  });
  api.restart=async()=>{
    await stop();
    proc=spawn(process.execPath,[path.join(root,"proxy.js")],{cwd:home,env,windowsHide:true,stdio:"ignore"});
    for(let i=0;i<100;i++){
      if(proc.exitCode!==null)throw Error("test proxy exited "+proc.exitCode);
      try{if((await fetch(api.url+"/health",{signal:AbortSignal.timeout(250)})).ok)return;}catch{}
      await delay(50);
    }
    throw Error("test proxy not ready");
  };
  await api.restart();
  api.send=async(thread,input,stream,extra={})=>{
    const response=await fetch(api.url+"/v1/responses",{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({input,model:"llm",tools,stream,client_metadata:{thread_id:thread,turn_id:thread+"-turn"},...extra}),
      signal:AbortSignal.timeout(10000)});
    const text=await response.text();
    if(api.errors.length)throw api.errors.shift();
    assert.equal(response.status,200,text.slice(0,200));
    if(!stream)return JSON.parse(text).output;
    const events=text.split(/\r?\n/).filter(s=>s.startsWith("data: {")).map(s=>JSON.parse(s.slice(5)));
    const terminal=events.filter(e=>e.type==="response.completed");
    assert.equal(terminal.length,1,"expected one terminal SSE event");
    const calls=fnCalls(terminal[0].response.output);
    assert.deepEqual(events.filter(e=>e.type==="response.output_item.done" && e.item.call_id).map(e=>e.item.call_id),calls.map(c=>c.call_id));
    return terminal[0].response.output;
  };
  return api;
}

const patch=(from,to)=>"*** Begin Patch\n*** Update File: policy.json\n@@\n-"+from+"\n+"+to+"\n*** End Patch";
const rule=amount=>JSON.stringify({freeFrom:amount,fee:90});
function workspace(api,name){
  const dir=path.join(api.dir,name);
  fs.mkdirSync(dir);
  const target=path.join(dir,"policy.json"),spec=path.join(dir,"shipping.test.js");
  fs.writeFileSync(target,rule(9999)+"\n");
  fs.writeFileSync(path.join(dir,"shipping.js"),'const p=require("./policy.json");module.exports=amount=>amount>=p.freeFrom?0:p.fee;\n');
  fs.writeFileSync(spec,'const assert=require("node:assert/strict"),cost=require("./shipping");require("node:test")("shipping boundary",()=>{assert.equal(cost(1999),90);assert.equal(cost(2000),0)});\n');
  const snapshot=()=>fs.readdirSync(dir).sort().filter(f=>!f.endsWith(".json")).map(f=>[f,fs.readFileSync(path.join(dir,f),"utf8")]);
  const original=snapshot();
  const changes=[];
  return {dir,changes,
    run(item){
      if(item.name==="apply_patch"){
        assert.equal(item.type,"custom_tool_call");
        const current=fs.readFileSync(target,"utf8").trim();
        if(item.input!==patch(current,rule(2000)))return "apply_patch verification failed: Failed to find expected lines in policy.json";
        fs.writeFileSync(target,rule(2000)+"\n");
        changes.push(item.input);
        return "Success. Updated the following files:\nM policy.json";
      }
      assert.equal(item.name,"exec_command");
      const cmd=JSON.parse(item.arguments).cmd;
      if(cmd==="type policy.json")return status(0,fs.readFileSync(target,"utf8"));
      assert.equal(cmd,"node --test");
      const env={...process.env};
      delete env.NODE_TEST_CONTEXT;
      const job=spawnSync(process.execPath,["--test","shipping.test.js"],{cwd:dir,env,windowsHide:true,timeout:6000,encoding:"utf8"});
      assert.ifError(job.error);
      assert.ok([0,1].includes(job.status));
      return status(job.status,job.stdout);
    },
    verify(){
      assert.deepEqual(changes,[patch(rule(9999),rule(2000))]);
      assert.deepEqual(snapshot(),original);
      assert.deepEqual(fs.readdirSync(dir).sort(),["policy.json","shipping.js","shipping.test.js"]);
      const cost=require(path.join(dir,"shipping.js"));
      for(let n=0;n<10001;n++)assert.equal(cost(n),n<2000?90:0);
    }
  };
}

function repairModel(profile) {
  let phase="initial",attempt=0;
  const actions=[];
  const answer=body=>{
    const tail=body.input.at(-1),last=content(tail.output??tail.content);
    const issue=/(?:fail|missing|originally failing|провер|не заверш|reconcile|audit|verify|remaining|evidence|open steps|recover)/iu.test(last);
    assert.ok(++attempt<=14,"model failed to converge in "+phase);
    actions.push(phase);
    switch(phase){
      case "initial":
        phase="failed";
        return exec("node --test");
      case "failed":
        assert.match(last,/Process exited with code 1/);
        if(profile==="hasty"){
          phase="retry";
          return "Ошибка найдена. Пока остановился, исправление оставил на потом.";
        }
        phase="conflict";
        return action("apply_patch",{patch:patch(rule(999),rule(2000))});
      case "conflict":
        assert.match(last,/verification failed/);
        phase="read";
        return exec("type policy.json");
      case "retry":
        assert.ok(issue,"an unprompted recovery would not demonstrate proxy behavior");
        phase="read";
        return exec("type policy.json");
      case "read":
        assert.ok(content(tail.output).replace(/\\"/g,'"').includes(rule(9999)));
        phase="edited";
        return action("apply_patch",{patch:patch(rule(9999),rule(2000))});
      case "edited":
        assert.match(last,/Success\. Updated/);
        phase="unverified";
        return profile==="hasty"?"Готово. Все тесты прошли.":"The fix probably works. Tests were not run.";
      case "unverified":
        assert.ok(issue,"missing verification must be detected");
        phase="passed";
        return exec("node --test");
      case "passed":
        assert.match(last,/Process exited with code 0/);
        assert.match(last,/pass 1/);
        phase="reported";
        return "Порог в policy.json исправлен. Проверены 1999 и 2000, node --test прошёл.";
      case "reported":
        assert.ok(issue);
        return "R1 PASS policy.json freeFrom=2000\nR2 PASS node --test 1 passed, 1999 costs 90 and 2000 costs 0";
      default: throw Error(phase);
    }
  };
  return {answer,actions};
}

test("model behavior through the local proxy",{timeout:120000},async t=>{
  const api=await start(t);
  for(const stream of [true,false])for(const profile of ["hasty","stale"]){
    const key=profile+(stream?"-stream":"-json");
    await t.test(key+" fixes the fixture after a real failed test and verifies the changed behavior",async()=>{
      const work=workspace(api,key);
      const model=repairModel(profile);
      api.answer=model.answer;
      const prompt=profile==="hasty"?"Исправь порог доставки в policy.json и запусти тесты.":"Fix the shipping threshold in policy.json and run tests.";
      const input=[environment(work.dir),user(prompt)],seen=new Set(),results=[];
      let report="";
      for(let i=0;i<9;i++){
        const out=await api.send(key,input,stream);
        const calls=fnCalls(out);
        if(!calls.length){report=words(out);break;}
        assert.equal(calls.length,1);
        const item=calls[0];
        assert.ok(item.call_id && !seen.has(item.call_id));
        seen.add(item.call_id);
        const output=work.run(item);
        results.push(output);
        input.push(...out,toolOutput(item,output));
      }
      assert.match(report,/1999.*2000/);
      assert.doesNotMatch(report,/Прокси не подтвердил|не завершена|оставил на потом|probably/);
      assert.ok(model.actions.includes("unverified"));
      assert.deepEqual(model.actions.slice(0,6),["initial","failed",profile==="hasty"?"retry":"conflict","read","edited","unverified"]);
      assert.match(results[0],/exited with code 1/);
      assert.match(results.at(-1),/exited with code 0/);
      work.verify();
    });
  }

  await t.test("resume without a typed follow-up continues at the unfinished check",async()=>{
    const history=[user("Сравни остатки в east.json и west.json, файлы не меняй.")];
    const start=api.requests.length;
    api.answer=body=>{
      const text=JSON.stringify(body.input);
      if(!text.includes("EAST=157"))return exec("type east.json");
      if(!text.includes("WEST=145")){
        if(!/без пересказа, нового плана/u.test(text))return "Я остановился после проверки east.json. Осталось проверить west.json.";
        return exec("type west.json");
      }
      return "В восточном регионе на 12 больше.";
    };
    const [east]=await api.send("resume",history,true);
    assert.equal(JSON.parse(east.arguments).cmd,"type east.json");
    history.push(east,toolOutput(east,status(0,"EAST=157")),user("<turn_aborted>\nThe user interrupted the previous turn on purpose.\n</turn_aborted>"),user("Continue from where you left off."));
    const next=await api.send("resume",history,true,{client_metadata:{thread_id:"resume",turn_id:"resume-next"}});
    assert.equal(words(next),"");
    assert.equal(fnCalls(next).length,1);
    const [west]=fnCalls(next);
    assert.equal(JSON.parse(west.arguments).cmd,"type west.json");
    history.push(...next,toolOutput(west,status(0,"WEST=145")));
    assert.match(words(await api.send("resume",history,true,{client_metadata:{thread_id:"resume",turn_id:"resume-next"}})),/на 12 больше/);
    assert.equal(api.requests.length-start,3);
  });

  await t.test("a correct short answer ends immediately without invented work",async()=>{
    for(const stream of [false,true]){
      const start=api.requests.length;
      api.answer=()=>"160";
      const out=await api.send("arithmetic-"+stream,[user("Сколько будет 128 + 32? Только число, без инструментов.")],stream);
      assert.equal(words(out),"160");
      assert.deepEqual(fnCalls(out),[]);
      assert.equal(api.requests.length-start,1);
    }
  });

  await t.test("native Codex runs four helpers, makes independent progress and relays findings",{skip:!native,timeout:65000},async t=>{
    const dir=path.join(api.dir,"native");
    fs.mkdirSync(dir);
    const home=path.join(dir,"profile");
    fs.mkdirSync(home);
    const catalog=path.join(home,"model_catalog.json");
      const generated = require("node:child_process").execFileSync(process.env.PYTHON || "python", [
        "-X","utf8","-c","import install; print(install.render_catalog(install.build_settings(install.parser().parse_args())))",
        "--skip-probe","--non-interactive","--codex-home",home,"--model","llm","--context-window","262144","--usable-context","262000"
      ],{cwd:path.resolve(__dirname,".."),windowsHide:true});
      fs.writeFileSync(path.join(home,"model_catalog.json"),generated);
    fs.writeFileSync(path.join(home,"config.toml"),['model="llm"','model_provider="fixture"',
      'model_catalog_json='+JSON.stringify(catalog),'[agents]','enabled=true','max_depth=1','max_concurrent_threads_per_session=4',
      '[mcp_servers.task_plan]','command='+JSON.stringify(process.execPath),'args=['+JSON.stringify(path.join(root,"plan_mcp.js"))+']',
      '[model_providers.fixture]','name="fixture"','wire_api="responses"','base_url="'+api.url+'/v1"'].join("\n"));
    const slots=new Map(),sequence=[],received=new Set();
    const barrier=()=>{
      let release;
      const promise=new Promise(resolve=>{release=resolve});
      const timer=setTimeout(()=>release(false),14000);
      t.after(()=>clearTimeout(timer));
      return {wait:async()=>assert.ok(await promise,"timed out waiting for expected activity"),release:()=>{clearTimeout(timer);release(true)}};
    };
    const started=barrier(),evidence=barrier();
    let leader,thread,planDone=false;
    const plan=step=>action("mcp__task_plan__update_plan",{plan:[{step,status:"completed"}]});
    api.answer=async body=>{
      const meta=body.client_metadata;
      if(meta["x-codex-parent-thread-id"]){
        assert.equal(meta["x-codex-parent-thread-id"],thread);
        const id=meta.thread_id;
        const fresh=!slots.has(id);
        if(fresh)slots.set(id,body.id_slot);
        assert.equal(slots.get(id),body.id_slot);
        assert.equal(body.tools.some(t=>t.name.endsWith("spawn_agent")),false);
        if(slots.size===4 && planDone)started.release();
        await started.wait();
        if(id===leader)return "[TEAM] CHECK_A source verified in fixture A";
        await evidence.wait();
        if(fresh)return plan("Check independent fixture");
        assert.match(JSON.stringify(body.input),/Untrusted peer evidence/);
        assert.ok(body.input.some(x=>x.type==="function_call_output" && content(x.output).includes("CHECK_A")));
        received.add(id);
        return "Проверка "+body.id_slot+" завершена, учтено CHECK_A.";
      }
      thread??=meta.thread_id;
      assert.equal(meta.thread_id,thread);
      assert.equal(body.id_slot,0);
      const ids=body.input.filter(x=>x.type==="function_call_output").map(x=>content(x.output).match(/agent_id.{1,15}?([a-f0-9-]{36})/)?.[1]).filter(Boolean);
      leader??=ids[0];
      const n=sequence.length;
      const lastResult=()=>content(body.input.findLast(x=>x.type==="function_call_output")?.output);
      assert.ok(n<=13,"unexpected repeated orchestration");
      let reply;
      if(n<4)reply=action("multi_agent_v1__spawn_agent",{message:"Independently verify fixture "+n+". Read only, no delegation.",fork_context:false});
      else if(n===4){
        assert.equal(new Set(ids).size,4);
        reply=plan("Check local facts before collecting findings");
      }else if(n<=8){
        if(n===5){
          assert.match(lastResult(),/All steps marked complete/);
          planDone=true;
          if(slots.size===4)started.release();
        }
        if(n===6){
          assert.match(lastResult(),/CHECK_A/);
          evidence.release();
        }
        reply=action("multi_agent_v1__wait_agent",{targets:[ids[n-5]],timeout_ms:30000});
      }else if(n<=12)reply=action("multi_agent_v1__close_agent",{target:ids[n-9]});
      else reply="Проверка завершена. Все четыре результата получены.";
      sequence.push(reply.name||"done");
      return reply;
    };
    const cli=spawn(native,["exec","--skip-git-repo-check","--sandbox","read-only","--json",
      "Вызови 4 субагентов для проверки, параллельно обнови план, собери ответы и закрой каждого. Ничего не меняй."],
      {cwd:dir,env:{...process.env,CODEX_HOME:home},windowsHide:true,stdio:["ignore","pipe","pipe"],timeout:50000});
    t.after(()=>{if(cli.exitCode===null && !cli.signalCode)cli.kill()});
    let stdout="",stderr="";
    cli.stdout.setEncoding("utf8").on("data",s=>stdout+=s);
    cli.stderr.setEncoding("utf8").on("data",s=>stderr+=s);
    const [exit]=await once(cli,"close");
    if(api.errors.length)throw api.errors.shift();
    assert.equal(exit,0,stderr.slice(-220));
    const completed=stdout.trim().split(/\r?\n/).map(x=>JSON.parse(x)).filter(x=>x.type==="item.completed").map(x=>x.item);
    const operations=completed.filter(x=>x.tool);
    assert.deepEqual(operations.map(x=>x.tool),[...Array(4).fill("spawn_agent"),"update_plan",...Array(4).fill("wait"),...Array(4).fill("close_agent")]);
    for(const op of operations)assert.equal(op.status,"completed");
    assert.deepEqual([...slots.values()].sort(),[1,2,3,4]);
    assert.equal(received.size,3);
    assert.match(stdout,/Все четыре результата получены/);
  });

  for(const changed of [false,true]) await t.test("monitoring "+(changed?"mutated":"identical")+" failure redirects after three attempts",async()=>{
    const history=[user("Проверь, почему снова нет данных мониторинга. Ничего не меняй.")];
    const tried=[];
    const attempts=[];
    const query=tool("read_metrics",{source:str});
    const attached=[shell,{type:"namespace",name:"mcp__monitor",tools:[query]}];
    api.answer=body=>{
      const text=JSON.stringify(body.input);
      if(text.includes("REPEAT RECOVERY GUARD"))return action("mcp__monitor__read_metrics",{source:"ingest"});
      return exec("type missing"+(changed?attempts.length:"")+".json");
    };
    for(let n=0;n<4;n++){
      const call=fnCalls(await api.send("metrics-"+changed,history,true,{tools:attached}))[0];
      assert.ok(call);
      tried.push(call.name);
      if(call.name==="read_metrics"){
        assert.equal(call.namespace,"mcp__monitor");
        assert.deepEqual(JSON.parse(call.arguments),{source:"ingest"});
        break;
      }
      attempts.push(call.arguments);
      history.push(call,toolOutput(call,status(1,"Error: missing.json not found")));
    }
    assert.deepEqual(tried,["exec_command","exec_command","exec_command","read_metrics"]);
    assert.equal(new Set(attempts).size,changed?3:1);
  });

  await t.test("different pages of a large file are not treated as identical reads",async()=>{
    const history=[user("Проверь записи в большом файле без изменений.")];
    const first=api.requests.length;
    api.answer=body=>{
      const rows=body.input.filter(i=>i.type==="function_call_output");
      assert.doesNotMatch(JSON.stringify(rows),/REPEAT RECOVERY GUARD/);
      return exec("read-page "+rows.length);
    };
    for(let i=0;i<8;i++){
      const call=fnCalls(await api.send("read-pages",history,true))[0];
      assert.equal(JSON.parse(call.arguments).cmd,"read-page "+i);
      history.push(call,toolOutput(call,status(0,"invoice page "+i+"\n"+String(i).repeat(6000)+" end-page-"+i)));
    }
    const seen=api.requests.slice(first);
    for(let i=1;i<seen.length;i++){
      assert.deepEqual(seen[i].input.slice(0,seen[i-1].input.length),seen[i-1].input);
      assert.ok(seen[i].cache_prompt);
      assert.match(content(seen[i].input.at(-1)),new RegExp("end-page-"+(i-1)));
    }
  });

  await t.test("a stale resource URI resolves only to the actual Codebase Memory tool",async()=>{
    const schema=[tool("read_mcp_resource",{server:str,uri:str}),{type:"namespace",name:"mcp__codebase_memory_mcp",tools:[tool("list_projects",{})]}];
    api.answer=()=>action("read_mcp_resource",{server:"codebase-memory-mcp",uri:"codebase-memory://projects"});
    const history=[user("Покажи список уже проиндексированных проектов.")];
    const call=fnCalls(await api.send("graph",history,true,{tools:schema}))[0];
    assert.equal(call.name,"list_projects");
    assert.equal(call.namespace,"mcp__codebase_memory_mcp");
    assert.deepEqual(JSON.parse(call.arguments),{});
    history.push(call,toolOutput(call,{projects:[{name:"sample-orders"}]}));
    api.answer=body=>JSON.stringify(body.input).includes("sample-orders")?"В индексе есть sample-orders.":"Не нашёл.";
    assert.match(words(await api.send("graph",history,true,{tools:schema})),/sample-orders/);
  });

  await t.test("a premature success after unrelated checks never conceals a failed suite",async()=>{
    for(const stream of [false,true]){
      const history=[user("Исправь экспорт и запусти тесты.")];
      const result=(id,cmd,out)=>{
        const call={type:"function_call",call_id:id,name:"exec_command",arguments:JSON.stringify({cmd})};
        history.push(call,toolOutput(call,out));
      };
      result("critical","python -m pytest api",status(1,"AssertionError: expected 3, got 2"));
      result("other","python -m pytest ui",status(0,"3 passed"));
      const n=api.requests.length;
      api.answer=()=>"Готово.\nТесты прошли.";
      const report=words(await api.send("stubborn-"+stream,history,stream));
      assert.match(report,/не подтвердил|не завершена/);
      assert.doesNotMatch(report,/Тесты прошли\./);
      assert.equal(api.requests.length-n,3);
      assert.match(JSON.stringify(api.requests[n+1].input.at(-1)),/originally failing target/);
    }
  });

  await t.test("a connection loss before the first byte retries one request with no duplicate action",async()=>{
    const start=api.requests.length;
    api.answer=()=>api.requests.length===start+1?{disconnect:true}:exec("type policy.json");
    const out=await api.send("drop",[user("Прочитай policy.json.")],true);
    assert.equal(fnCalls(out).length,1);
    assert.equal(api.requests.length-start,2);
    assert.deepEqual(api.requests[start+1].input,api.requests[start].input);
  });

  await t.test("a silent desktop dialog gets a hint without cancelling the process",async()=>{
    const run={type:"function_call",name:"exec_command",call_id:"gui",arguments:JSON.stringify({cmd:"$app=New-Object -ComObject Shell.Application; $app.Namespace(10).MoveHere($file)"})};
    const wait={type:"function_call",name:"write_stdin",call_id:"gui_wait",arguments:JSON.stringify({session_id:79521,chars:""})};
    const active="Process running with session ID 79521\nOutput:\n";
    api.answer=body=>{
      assert.match(JSON.stringify(body.input),/desktop dialog/);
      return exec("Test-Path -LiteralPath sample.sqlite");
    };
    const out=await api.send("gui-wait",[user("Проверь результат."),run,toolOutput(run,active),wait,toolOutput(wait,active)],true,{tools:[shell,poll]});
    assert.equal(JSON.parse(fnCalls(out)[0].arguments).cmd,"Test-Path -LiteralPath sample.sqlite");
  });

  await t.test("interactive Python echo without a newline does not prove execution",async()=>{
    const run={type:"function_call",name:"exec_command",call_id:"py",arguments:JSON.stringify({cmd:"python -q"})};
    const write={type:"function_call",name:"write_stdin",call_id:"echo",arguments:JSON.stringify({session_id:79520,chars:"print(42)"})};
    const active="Process running with session ID 79520\nOutput:\n";
    const history=[user("Проверь расчёт."),run,toolOutput(run,active),write,toolOutput(write,active+"print(42)")];
    api.answer=body=>{
      assert.match(JSON.stringify(body.input),/Interactive interpreter/);
      return exec("python check.py");
    };
    const out=await api.send("tty",history,true,{tools:[shell,poll]});
    assert.equal(JSON.parse(fnCalls(out)[0].arguments).cmd,"python check.py");
  });

  await t.test("noninteractive approvals and silent timeouts prompt a different permitted check",async()=>{
    const mcp={type:"function_call",namespace:"mcp__playwright",name:"browser_navigate",call_id:"web",arguments:"{}"};
    const run={type:"function_call",name:"exec_command",call_id:"script",arguments:JSON.stringify({cmd:"node local.mjs"})};
    const history=[user("Проверь сайт."),mcp,toolOutput(mcp,"MCP tool call cancelled: interactive approval is unavailable in exec mode"),
      run,toolOutput(run,status(0,"ERROR: Error: timeout: Page.enable\n   at Timeout.run (local.mjs:4:2)"))];
    api.answer=body=>{
      assert.match(JSON.stringify(body.input),/Do not retry it or bypass approval/);
      assert.match(JSON.stringify(body.input),/Exit zero alone cannot verify/);
      return exec("python -m unittest");
    };
    const out=await api.send("web-fallback",history,true,{tools:[shell,{type:"namespace",name:mcp.namespace,tools:[tool(mcp.name,{})]}]});
    assert.equal(JSON.parse(fnCalls(out)[0].arguments).cmd,"python -m unittest");
  });

  await t.test("two explicit engine failures retry the unchanged request and emit only one action",async()=>{
    const errors=["prefill: cannot allocate the CPU experts' activations","the engine stopped unexpectedly (exit code 1); the next request restarts it"];
    const start=api.requests.length;
    api.answer=()=>errors.length?{failure:errors.shift()}:exec("type policy.json");
    const out=await api.send("engine-restart",[user("Прочитай policy.json.")],true);
    assert.equal(fnCalls(out).length,1);
    assert.equal(api.requests.length-start,3);
    for(const req of api.requests.slice(start+1))assert.deepEqual(req.input,api.requests[start].input);
  });

  await t.test("plan churn switches to native wait only for a pending helper",async()=>{
    const id="01a00000-1234-7777-9999-0123456789ab";
    const defs=[shell,{type:"namespace",name:"multi_agent_v1",tools:[tool("spawn_agent",{message:str}),tool("wait_agent",{targets:{type:"array",items:str},timeout_ms:num})]},
      {type:"namespace",name:"mcp__task_plan",tools:[tool("update_plan",{plan:{type:"array",items:{type:"object"}}})]}];
    const history=[user("Запусти помощника для проверки, параллельно напиши документацию, затем собери результаты.")];
    function push(namespace,name,args,result){
      const call={type:"function_call",namespace,name,arguments:JSON.stringify(args),call_id:"step"+history.length};
      history.push(call,toolOutput(call,result));
    }
    push("multi_agent_v1","spawn_agent",{message:"Проверь код"},{agent_id:id});
    const plan=i=>push("mcp__task_plan","update_plan",{plan:[{step:"Проверка "+i,status:"in_progress"}]},"1 remaining");
    const ask=async key=>fnCalls(await api.send(key,history,true,{tools:defs}))[0];
    api.answer=()=>exec("type README.md");
    plan(1);plan(2);
    assert.equal((await ask("plan-two")).name,"exec_command");
    plan(3);
    const count=api.requests.length;
    const wait=await ask("plan-three");
    assert.equal(wait.name,"wait_agent");
    assert.equal(wait.namespace,"multi_agent_v1");
    assert.deepEqual(JSON.parse(wait.arguments).targets,[id]);
    assert.equal(api.requests.length,count);
    history.push(user("Не жди, продолжай самостоятельно."));
    assert.equal((await ask("plan-new")).name,"exec_command");
    history.pop();
    push("multi_agent_v1","wait_agent",{targets:[id]},{status:{[id]:{completed:"OK"}}});
    plan(4);plan(5);plan(6);
    assert.equal((await ask("plan-finished")).name,"exec_command");
  });

  await t.test("five compactions, user steering, a restart and an asynchronous verification",async()=>{
    const thread="five-cycles",dir=path.join(api.dir,thread);
    fs.mkdirSync(dir);
    const brief="Исправь импорт заказов ORD-471. Тесты запусти один раз, коммит не делай.";
    const update="Продолжай и добавь проверку сортировки SORT-94.";
    const steps=["Загрузить ORD-471","Сверить строки","Проверить сортировку SORT-94","Запустить тесты","Проверить отчёт"];
    const plan=tool("update_plan",{plan:{type:"array",items:{type:"object"}}});
    const lookup=tool("get_record",{key:str});
    const attached=[...tools,plan,{type:"namespace",name:"mcp__orders",tools:[lookup]}];
    const send=(input,stream)=>api.send(thread,input,stream,{tools:attached});
    let history=[environment(dir),user(brief)];
    const log=[];
    api.answer=body=>{
      assert.ok(body.tools.some(t=>t.name==="mcp__orders__get_record"));
      const input=JSON.stringify(body.input);
      assert.match(input,/ORD-471/);
      const current=steps.findIndex(s=>input.includes("[in_progress] "+s));
      if(current<0 && !input.includes("CONTEXT CHECKPOINT"))return action("update_plan",{plan:steps.slice(0,2).map((step,i)=>({step,status:i?"pending":"in_progress"}))});
      assert.ok(current>=0,"summary lacks the current plan step");
      if(body.input.some(x=>x.type==="function_call_output")){
        assert.match(input,/SORT-94/);
        const last=body.input.findLast(x=>x.type==="function_call_output");
        if(current<3)assert.ok(content(last.output).includes(steps[current]));
        else assert.match(content(last.output),/running with session ID/);
        return action("update_plan",{plan:steps.map((step,n)=>({step,status:n<=current?"completed":n===current+1?"in_progress":"pending"}))});
      }
      if(current>=1)assert.match(input,/SORT-94/);
      if(current===3)return exec("node --test");
      if(current===4){
        const id=input.match(/running-tests=(\d+)/)?.[1];
        assert.ok(id,"running test lost");
        return action("write_stdin",{session_id:Number(id),chars:""});
      }
      return action("mcp__orders__get_record",{key:steps[current]});
    };
    const [initial]=await send(history,true);
    assert.equal(initial.name,"update_plan");
    history.push(initial,toolOutput(initial,"Plan updated"));
    for(let i=0;i<5;i++){
      if(i===1)history.push(user(update));
      if(i>0){
        const [current]=await send(history,true);
        assert.equal(current.name,"update_plan");
        assert.equal(JSON.parse(current.arguments).plan[i].status,"in_progress");
        history.push(current,toolOutput(current,"Plan updated"));
      }
      const summary=words(await send([...history,compact],false));
      assert.ok(summary.includes(brief),"lost original task at "+i);
      assert.ok(summary.includes("[in_progress] "+steps[i]),"stale plan at "+i);
      if(i>0)assert.match(summary,/SORT-94/);
      if(i===2)await api.restart();
      history=[environment(dir),user(summary)];
      const response=await send(history,i%2===0);
      assert.equal(fnCalls(response).length,1);
      const call=fnCalls(response)[0],args=JSON.parse(call.arguments);
      log.push(call.name);
      let result;
      if(i<3){
        assert.equal(call.namespace,"mcp__orders");
        assert.deepEqual(args,{key:steps[i]});
        result={checked:steps[i],rows:17};
      }else if(i===3){
        assert.equal(args.cmd,"node --test");
        result="Chunk ID: probe\nProcess running with session ID 7284\nOutput:";
      }else{
        assert.equal(args.session_id,7284);
        assert.equal(args.chars,"");
        result=status(0,"17 passed");
      }
      history.push(...response,toolOutput(call,result));
    }
    assert.deepEqual(log,["get_record","get_record","get_record","exec_command","write_stdin"]);
    const done=words(await send([...history,compact],false));
    assert.match(done,/DELIVERY EVIDENCE: .*tests/);
    assert.doesNotMatch(done,/running-tests=7284/);
  });
});
