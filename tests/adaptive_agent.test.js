"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),Module=require("node:module");
const root=fs.mkdtempSync(path.join(os.tmpdir(),"local-adapt-"));
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
Object.assign(process.env,{CODEX_HOME:root,CODEX_CHECKPOINT_DIR:path.join(root,"checkpoints"),CODEX_MEMORY_ENABLED:"0",LLAMA_UPSTREAM:"http://127.0.0.1:1",CODEX_PROXY_DIAG:path.join(root,"proxy.log")});
process.argv.push("--selftest");
const filename=path.resolve(__dirname,"..","proxy.js");
const source=fs.readFileSync(filename,"utf8");
const proxy=new Module(filename);
proxy.filename=filename;
proxy.paths=Module._nodeModulePaths(path.dirname(filename));
proxy._compile(source.slice(0,source.lastIndexOf('if (process.argv.includes("--selftest"))'))+
  "module.exports={prunePostCompactionToolOutputs,shouldAuditDelivery,semanticAudits,completionProof,checkpointProof,team,shareFindings,deliveryScope,trackRequirements,ledgerPolicy,ledgerWait,ledgerDecision,prepareRequest,ledgers,lessonApi,deliveryHash,buildCompactionContinuity,buildCompactionRecoverySummary,stalledWork,captureTurnSuffixes,applySkillWorkflow,skillContext,waitArguments,convertFunctionItem,SseTranslator,taskNotes,normalizeInstructionMessages,ensureGlobalAgentsInstructions,duplicateReviewer,singleAgentLimit,memoryRequestMeta,memoryOutcome,incompleteOutcome}",filename);
const api=proxy.exports;
const {summaryBudget,progress}=require("../adaptive_agent");
const {TaskLedger}=require("../task_ledger");
const {inspect,LessonBook,hash}=require("../technical_lessons");
const {planSkills,extendSkills}=require("../skill_workflow");
const user=content=>({role:"user",type:"message",content});
const pair=(id,name,a,output)=>[{type:"function_call",name,arguments:JSON.stringify(a),call_id:id},{type:"function_call_output",call_id:id,output:typeof output==="string"?output:JSON.stringify(output)}];
const run=(id,cmd,out)=>pair(id,"exec_command",{cmd},out);
const tool=(name,key,type)=>({type:"function",name,parameters:{type:"object",properties:{[key]:{type}},required:[key]}});
const tools=[tool("exec_command","cmd","string"),{type:"namespace",name:"multi_agent_v1",tools:[tool("spawn_agent","message","string"),tool("wait_agent","targets","array"),tool("close_agent","target","string")]}];
const job="Реализуй полностью:\n1. Создай импорт CSV\n2. Добавь экспорт\n3. Проверь оба формата";
function step(input,thread_id="one",extra={}) {
  const b={input,tools,instructions:"Use one available subagent before finalizing.",metadata:{thread_id},...extra};
  api.trackRequirements(b);
  const p=api.prepareRequest(b);
  const append=api.captureTurnSuffixes(p.body,b);
  api.ledgerPolicy(b,p.body);
  const call=api.ledgerWait(b,p.maps);
  append();
  return {b,p,call,l:api.ledgers.get(b)};
}

test("disk changes preserve the active prefix, new turns refresh stale defaults without replacing project rules",()=>{
  const run=(thread_id,turn_id,disk,embedded="initial global")=>{
    const body={client_metadata:{thread_id,turn_id},instructions:"# AGENTS.md instructions\n<INSTRUCTIONS>\n"+embedded+"\nProject constraint\n</INSTRUCTIONS>"};
    api.ensureGlobalAgentsInstructions(body,disk);
    return body.instructions;
  };
  const a=run("a",1,"initial global");
  assert.equal(run("a",1,"updated global"),a);
  assert.ok(run("b",1,"updated global","").includes("updated global"));
  const next=run("a",2,"updated global");
  assert.doesNotMatch(next,/initial global/);
  assert.match(next,/updated global[\s\S]*Project constraint/);
  assert.equal(run("a",2,"third global"),next);
  assert.equal(run("a",2,"third global","third global").includes("third global"),true);
});

test("native AGENTS updates stay after tool results and do not become user goals",()=>{
  const envelope=text=>user("# AGENTS.md instructions\n\n<INSTRUCTIONS>\n"+text+"\n</INSTRUCTIONS>");
  const initial=envelope("Original rules");
  const update=envelope("These AGENTS.md instructions replace all previously provided AGENTS.md instructions.\n\nNew rules");
  const make=(turn_id,disk,extra=[])=>{
    const b={input:[initial,user(job),...extra],client_metadata:{thread_id:"native-update",turn_id}};
    api.normalizeInstructionMessages(b);
    api.ensureGlobalAgentsInstructions(b,disk);
    return b;
  };
  const prefix=make(1,"Original rules").instructions;
  const tail=[...run("probe","node --test","Exit code: 0"),update];
  const second=make(1,"New rules",tail);
  assert.equal(second.instructions,prefix);
  assert.deepEqual(second.input.at(-1),update);
  assert.equal(api.deliveryScope(second).request,job);
  assert.equal(make(2,"New rules",[...tail,user("Продолжай")]).instructions,prefix);
});

test("numbered tasks retain their subclauses and trailing restrictions",()=>{
  const prompt="Доработай склад.\n1. Добавь отчёт. Ключи любые.\n2. Исправь учёт. Проверь переполнение.\n3. Оставь API.\n4. Допиши тесты. Запусти их.\nБез Git, внешней сети и публикаций.";
  const {p,l}=step([user(prompt)],"numbered");
  assert.equal(l.state.items.length,4);
  for (const [i,re] of [/Ключи любые/,/переполнение/,/API/,/публикаций/].entries()) assert.match(l.state.items[i].body,re);
  assert.match(JSON.stringify(p.body)+JSON.stringify(api.taskNotes.get(p.body)),/Git is excluded/);
  const {offline}=require("../skill_registry");
  for (const text of [prompt,"Без сети","Без доступа к интернету","Without git or external network access","no dependencies, network or downloads"]) assert.ok(offline(text),text);
  for (const text of ["Исправь работу сети","Без Git. Проверь состояние сети","Use network tools","no changes to the network module"]) assert.ok(!offline(text),text);
});

test("native shell controls accept integral decimals across JSON and fragmented SSE without changing command text",()=>{
  const maps=api.prepareRequest({input:[user("Проверка")],tools}).maps;
  for(const [name,field] of [["exec_command","yield_time_ms"],["write_stdin","session_id"],["shell_command","timeout_ms"],["exec_command","max_output_tokens"]]){
    const raw='{"cmd":"echo 30000.0","'+field+'":30000.0}',expected=raw.replace(":30000.0}",":30000}");
    const item={id:"fc_x",call_id:"call_x",type:"function_call",name,arguments:""};
    assert.equal(api.convertFunctionItem({...item,arguments:raw},maps).arguments,expected);
    assert.equal(api.convertFunctionItem({...item,namespace:"other",arguments:raw},maps).arguments,raw);
    const s=new api.SseTranslator(maps);
    const send=e=>s.translate("data: "+JSON.stringify({output_index:0,...e})).map(line=>JSON.parse(line.slice(5)));
    const added=send({type:"response.output_item.added",item});
    for (const delta of [raw.slice(0,-2),raw.slice(-2)]) assert.deepEqual(send({type:"response.function_call_arguments.delta",item_id:item.id,delta}),[]);
    const args=send({type:"response.function_call_arguments.done",item_id:item.id});
    if (name!=="write_stdin") assert.equal(added.length+args.length,0);
    const frames=[...added,...args,...send({type:"response.output_item.done",item:{...item,arguments:raw}})];
    const [,delta,done]=frames;
    assert.equal(delta.delta,expected);
    assert.equal(done.arguments,expected);
    assert.equal(frames.at(-1).item.arguments,expected);
  }
});

test("normalize only safe integral native wait timeouts, including split SSE arguments",()=>{
  const maps=api.prepareRequest({input:[user("Проверка")],tools}).maps;
  const item={id:"fc_01",call_id:"call_01",type:"function_call",name:"multi_agent_v1__wait_agent",arguments:""};
  const raw='{"targets":["foo.0"],"timeout_ms":300000.0}',expected=raw.replace("300000.0","300000");
  assert.equal(api.convertFunctionItem({...item,arguments:raw},maps).arguments,expected);
  assert.equal(api.convertFunctionItem({...item,name:"wait_agent",namespace:"multi_agent_v1",arguments:raw},maps).arguments,expected);
  for(const name of ["exec_command","mcp__test__wait_agent"]) assert.equal(api.convertFunctionItem({...item,name,arguments:raw},maps).arguments,raw);
  for(const n of ["1.25","9007199254740992.0",'"300000.0"',"1e4","null","300000","1."]) {
    const text=raw.replace("300000.0",n);
    assert.equal(api.waitArguments(text),text);
  }
  const s=new api.SseTranslator(maps);
  const send=event=>s.translate("data: "+JSON.stringify({output_index:0,...event})).map(line=>JSON.parse(line.slice(5)));
  send({type:"response.output_item.added",item});
  for(const delta of [raw.slice(0,-2),raw.slice(-2)]) assert.deepEqual(send({type:"response.function_call_arguments.delta",item_id:item.id,delta}),[]);
  const [delta,done]=send({type:"response.function_call_arguments.done",item_id:item.id,arguments:raw});
  assert.equal(delta.delta,expected);
  assert.equal(done.arguments,expected);
  assert.equal(send({type:"response.output_item.done",item:{...item,arguments:raw}}).at(-1).item.arguments,expected);
  assert.equal(s.pendingWaitArgs.size,0);
});

test("follow-ups retain the task, new topics and read-only requests stay separate",()=>{
  const first=step([user(job)],"relation");
  for (const msg of ["Добавь к этому ещё выгрузку в Excel.","В первом пункте оставь старое поведение, всё остальное по плану.","For item 2 support JSON too"]) {
    const x=step([user(job),user(msg)],"relation");
    assert.equal(x.l.state.key,first.l.state.key);
    assert.ok(x.l.state.updates.includes(msg));
    assert.equal(api.buildCompactionContinuity(x.b).task,job.replace(/\s+/g," "));
  }
  for(const msg of ["Кстати, новая задача. Почини форму входа.","Также отдельная задача. Исправь вход.","Now, new task: fix login."]) {
    const b={input:[user(job),user(msg)]};
    assert.equal(api.deliveryScope(b).index,1);
    assert.equal(api.buildCompactionContinuity(b).task,msg);
  }
  assert.ok(api.deliveryScope({input:[user("Хочу, чтобы после входа открывался кабинет")]}).implementation);
  assert.equal(api.deliveryScope({input:[user("Хочу, чтобы после входа открывался кабинет, пока ничего не меняй")]}).implementation,false);
});

test("outcomes reject proxy measurements but accept concrete evidence",()=>{
  const l=new TaskLedger(root,"evidence").open({identity:"results",source:"Не устраивает результат:\n1. Герой и NPC всё ещё выглядят мультяшно\n2. Анимация движения должна быть зрелищнее\n3. Изменить объекты на более зрелищные\n4. Быстрее менять карты бесшовно",home:root});
  l.state.outcomes=true;
  l.assess("R1 PASS У 7 материалов героя roughness=0.8\nR2 PASS У взмаха scale=1.5\nR3 PASS 9 устройств получили надписи и подписи\nR4 PASS Cache.js возвращает ту же группу, UUID совпадает",true);
  assert.equal(l.pending().length,4);
  l.assess("R1 PASS На 2 снимках героя и NPC изменён силуэт\nR2 PASS На 24 кадрах виден взмах каждого оружия\nR3 PASS На 3 снимках видны обновленные объекты\nR4 PASS p95 снизился с 60 до 14 ms на тех же переходах",true);
  assert.deepEqual(l.pending(),[]);
});

const fail=[0,1,2].flatMap(i=>run("f"+i,"npm test -- variant"+i,"Exit code: 1\nOutput:\nError: invalid source format"));
const reads=Array.from({length:6},(_,i)=>run("r"+i,"rg -n variant"+i,"Exit code: 0\nOutput:\n"+"sample repeated output ".repeat(9))).flat();
test("distinguish circular investigation, failed experiments and productive reads",()=>{
  const scan=turn=>progress(turn,{...api.lessonApi,deliveryHash:api.deliveryHash});
  assert.equal(scan(reads).role,"research");
  assert.equal(scan(fail).role,"diagnosis");
  assert.equal(scan([...fail,...run("pass","npm test","Exit code: 0\n3 passed")]),undefined);
  assert.equal(scan(reads.map((x,i)=>x.output?{...x,output:x.output+i}:x)),undefined);
  assert.equal(scan([...fail,...pair("ask","request_user_input",{},"yes")]),undefined);
});

test("sample acceptance guidance is attached once for a risky production batch",()=>{
  const batch=(name,failed=false)=>Array.from({length:5},(_,i)=>
    pair("b"+i,name,{output:"variant-"+i},failed&&i===0?'{"ok":false}':'{"ok":true}'));
  const check=(input,thread)=>JSON.stringify(step(input,thread).p.body.input.at(-1).output);
  const note=/Check one representative output against the user's still-open acceptance criterion/;
  const failed=batch("mcp__assets__render_scene",true);
  const task=user(job);
  assert.doesNotMatch(check([task,...failed.slice(0,3).flat()],"risk"),note);
  assert.match(check([task,...failed.slice(0,4).flat()],"risk"),note);
  assert.doesNotMatch(check([task,...failed.flat()],"risk"),note);
  const more=Array.from({length:3},(_,i)=>pair("extra"+i,"mcp__assets__render_scene",{output:"new-"+i},'{"ok":true}'));
  assert.match(check([task,...failed.flat(),...more.flat()],"risk"),/Production recovery checkpoint 2/);
  assert.doesNotMatch(check([task,...batch("mcp__assets__render_scene").flat()],"healthy"),note);
  const open={type:"message",role:"assistant",content:[{type:"output_text",text:"The requested acceptance criterion remains open."}]};
  const shell=Array.from({length:4},(_,i)=>run("shell"+i,"python tools/export_assets.py "+i,"Exit code: 0\nOutput:\nSaved"));
  assert.match(check([task,open,...shell.flat()],"shell-batch"),note);
});

test("tool outputs retain the same representation while a compacted thread appends results",()=>{
  const summary=label=>user("Another language model started to solve this problem and produced a summary of its thinking process. You also have access to the state of the tools that were used by that language model. Use this to build on the work that has already been done and avoid duplicating work. Here is the summary produced by the other language model, use the information in this summary to assist with your own analysis:\n"+label);
  const output=(id,char)=>({type:"function_call_output",call_id:id,output:char.repeat(9000)});
  const first=[summary("Step two pending"),output("old","A"),output("recent","B")];
  const extended=[...first,output("next","C"),output("latest","D")];
  const trim=(input,thread)=>{
    const body={input:structuredClone(input)};
    const stats=api.prunePostCompactionToolOutputs(body,1200,2,thread);
    return {input:body.input,stats};
  };
  const initial=trim(first,"one-thread");
  const appended=trim(extended,"one-thread");
  assert.equal(appended.stats.reused,2);
  assert.deepEqual(appended.input.slice(0,first.length),initial.input);
  assert.equal(trim(extended,"another-thread").stats.reused,0);
  assert.equal(trim([summary("Step three pending"),...extended.slice(1)],"one-thread").stats.reused,0);
  const corrected=trim([extended[0],output("old","E"),...extended.slice(2)],"one-thread");
  assert.equal(corrected.stats.reused,3);
  assert.match(corrected.input[1].output,/^E+/);
});

test("one permitted agent is a task budget, not a per-revision allowance",()=>{
  assert.ok(api.singleAgentLimit("Use only one subagent for review"));
  for (const msg of ["Use one subagent at a time","Use one subagent per module","Use two subagents"]) assert.ok(!api.singleAgentLimit(msg));
  const task=user(job+"\nРазрешаю одного субагента для независимой проверки.");
  assert.equal(step([task,...fail],"reserved").call,null);
  const edited=[task,...pair("p","apply_patch",{input:"*** Update File: lib.js\n+export const n=1"},"patch applied"),...run("t","node --test","Exit code: 0\n4 passed")];
  const spawn={message:"Review the changes"};
  const input=[...edited,...pair("model","spawn_agent",spawn,{agent_id:"check1"}),...pair("w","wait_agent",{targets:["check1"]},{status:{check1:{completed:"A corner case failed"}}}),...pair("c","close_agent",{target:"check1"},{previous_status:{completed:"A corner case failed"}}),...pair("fix","apply_patch",{input:"*** Update File: lib.js\n+export const m=1"},"patch applied"),...run("again","node --test","Exit code: 0\n5 passed")];
  const x=step(input,"one-budget");
  assert.equal(x.l.state.reviewRequired,false);
  assert.equal(x.l.pending().length,x.l.state.items.length);
  assert.ok(api.duplicateReviewer({type:"function_call",name:"spawn_agent"},x.b));
  assert.ok(api.ledgerDecision(x.b,"Готово",x.p.maps)?.gap);
  assert.equal(step(edited,"new-budget").l.state.reviewRequired,true);
  const unrelated=step([...edited,...pair("foreign","mcp__test__spawn_agent",spawn,{agent_id:"check1"})],"foreign");
  assert.ok(!unrelated.l.state.delegated);
  assert.ok(!step([...edited,...pair("fail","spawn_agent",spawn,{error:"not started"})],"no-id").l.state.delegated);
});

test("parallel reviewers survive mixed results, compaction, followup and out-of-order closure",()=>{
  const ids=["alpha","beta","gamma","delta"];
  const input=ids.flatMap(id=>pair(id,"spawn_agent",{message:id},{agent_id:id}));
  const report=(id,value)=>pair("wait-"+id,"wait_agent",{targets:ids},{status:{[id]:{completed:value}}});
  const close=id=>pair("bye-"+id,"close_agent",{target:id},{previous_status:"completed"});
  const first=api.completionProof([...input,...report("gamma","result"),...close("beta")]);
  assert.ok(first.includes("reviewed=gamma") && !first.includes("review-returned"));
  const prior=api.checkpointProof("- DELIVERY EVIDENCE: "+first.join(","));
  assert.deepEqual(prior,first);
  const after=api.completionProof([...report("alpha","ok"),...report("delta","ok")],prior);
  assert.ok(after.includes("review-returned"));
  const resumed=api.completionProof(pair("again","send_input",{target:"gamma",message:"more evidence"},{submission_id:"arg"}),after);
  assert.ok(!resumed.includes("reviewed=gamma") && !resumed.includes("review-returned"));
  const end=api.completionProof([...report("gamma","verified"),...close("gamma"),...close("alpha"),...close("delta")],resumed);
  assert.deepEqual(end.sort(),["delegated","review-returned"]);
  const err=api.completionProof([...input,...pair("check","wait_agent",{targets:ids},{status:{gamma:{errored:"failed"},alpha:{completed:"ok"}}})]);
  assert.ok(err.includes("review-failed") && err.includes("reviewed=alpha") && !err.includes("review-returned"));
});

test("native team shares visible notes only, isolates turns and preserves prompt prefix",()=>{
  const team=api.team,old=team.limit;
  team.limit=4;
  try {
    const meta={thread_id:"child-a",root_turn_id:"root",turn_id:"sub","x-codex-parent-thread-id":"main"};
    const message=text=>({type:"message",role:"assistant",content:[{type:"output_text",text}]});
    const publish=text=>api.shareFindings({client_metadata:meta},[message(text)]);
    publish("[TEAM] config.js line 3 mismatched");
    publish("[TEAM] config.js line 3 mismatched");
    publish("[TEAM] password=secret");
    api.shareFindings({client_metadata:meta},[{type:"reasoning",text:"[TEAM] hidden"}]);
    const notes=m=>{const a=[];team.advise(m,{},(_,line)=>a.push(line));return a.join("\n")};
    const peer={...meta,thread_id:"child-b"};
    assert.doesNotMatch(notes(meta),/mismatched/);
    assert.doesNotMatch(notes({...peer,root_turn_id:"fresh"}),/mismatched/);
    assert.doesNotMatch(notes({...peer,"x-codex-parent-thread-id":"other"}),/mismatched/);
    assert.doesNotMatch(notes(peer),/hidden|password=secret/);
    assert.equal(notes(peer).split("mismatched").length,2);
    const wrapped=input=>{
      const b={input,tools,client_metadata:peer},p=api.prepareRequest(b);
      const done=api.captureTurnSuffixes(p.body,b);
      team.advise(peer,p.body,(body,value)=>{
        if (!api.taskNotes.has(body)) api.taskNotes.set(body,[]);
        api.taskNotes.get(body).push(value);
      });
      done();
      return p.body.input;
    };
    const first=[user("Read config.js")];
    const before=wrapped(first);
    publish("[TEAM] line 9 confirmed");
    const next=wrapped([...first,...run("one","type config.js","exit code: 0")]);
    assert.deepEqual(next.slice(0,before.length),before);
    assert.match(JSON.stringify(next.at(-1)),/line 9 confirmed/);
    assert.equal(team.slot(meta,0,1),0);
    assert.equal(team.slot(meta,0,5),1);
    assert.equal(team.slot(peer,0,5),2);
    assert.equal(team.slot(meta,0,5),1);
    assert.equal(team.slot({thread_id:"main"},0,5),0);
    team.release(meta.thread_id);
    assert.equal(team.slot({...peer,thread_id:"new-peer"},0,5),1);
  } finally {team.limit=old;team.rooms.clear();team.slots.clear();}
});

test("concurrency selection updates only the agents table, preserving model settings",()=>{
  const {agentLimit,configureAgents}=require("../agent_team");
  const original="[other]\r\nmax_concurrent_threads_per_session = 9\r\n[agents]\r\nenabled = true\r\nmax_concurrent_threads_per_session = 1 # original\r\nmax_depth = 1\r\n[next]\r\nkey=8";
  for (const n of [1,2,3,4]) {
    const updated=configureAgents(original,n);
    assert.equal(updated,original.replace("1 #",n+" #"));
    assert.equal(agentLimit(updated),n);
    assert.equal(agentLimit(configureAgents("[agents]\nmax_depth=1",n)),n);
    assert.equal(agentLimit(configureAgents("model='test'",n)),n);
  }
  for (const invalid of [-1,0,2.4,5,NaN]) assert.throws(()=>configureAgents(original,invalid));
});

test("hybrid judgement distinguishes dependencies, unclear claims and verified results",()=>{
  const {schedule,requestedLimit}=require("../agent_team"),{uncertainty}=require("../adaptive_agent");
  assert.equal(requestedLimit("не более двух субагентов",4),2);
  assert.equal(requestedLimit("only three subagents",4),3);
  assert.equal(requestedLimit("up to 4 subagents",2),2);
  const s={reviewer:"worker",probeActive:true,reviewRevision:1,revision:1};
  assert.equal(schedule(s,{request:"do both"},[],2),"decide");
  assert.equal(schedule(s,{request:"do both in parallel"},[],2),"independent");
  assert.equal(schedule(s,{request:"Сначала дождись ответа"},[],2),"dependency");
  assert.equal(schedule({...s,probeActive:false},{request:"finish"},[],4),"final");
  assert.equal(uncertainty("Изменения проверены, тесты прошли.",["edit","tests"]),"");
  assert.equal(uncertainty("Исправил таймер, тесты не менялись.",["edit","tests"],"Исправь таймер, тесты не меняй."),"");
  assert.equal(uncertainty("Тесты не менялись.",["edit","tests"],"Обнови тесты."),"scope");
  assert.equal(uncertainty("Тесты не менялись. Код не менял.",["edit","tests"],"Исправь таймер, тесты не меняй."),"scope");
  assert.equal(uncertainty("Это должно работать",["edit","tests"]),"evidence");
  assert.equal(uncertainty("Other tests not run.",["edit","tests"]),"scope");
  assert.equal(uncertainty("This should work",["edit","failed-tests"]),"");
});

test("ambiguous repairs get one semantic pass, unambiguous or read-only responses get none",()=>{
  const b={tools,client_metadata:{thread_id:"semantic",turn_id:"one"},input:[user("Исправь округление в fee.js"),
    ...pair("fix","apply_patch",{input:"edit"},"Success. Updated the following files:\nM fee.js"),...run("test","npm test","Exit code: 0\n3 passed")]};
  assert.ok(!api.shouldAuditDelivery("Исправил округление. Три теста прошли.",b));
  assert.ok(api.shouldAuditDelivery("Исправил округление, теперь должно работать.",b));
  assert.match(api.semanticAudits.get(b),/Distinguish tested behavior/);
  assert.ok(!api.shouldAuditDelivery("Теперь должно работать.",b));
  const read={...b,client_metadata:{thread_id:"semantic",turn_id:"two"},input:[user("Только отчёт, ничего не меняй."),...b.input.slice(1)]};
  assert.ok(!api.shouldAuditDelivery("Должно работать.",read));
});

test("semantic audit renews on new evidence but ignores echoed reports and duplicate test results",()=>{
  const b={tools,client_metadata:{thread_id:"proof",turn_id:"fixed"},input:[user("Исправь округление в fee.js"),
    ...pair("fix","apply_patch",{input:"edit"},"Success. Updated the following files:\nM fee.js")]};
  assert.ok(api.shouldAuditDelivery("Готово.",b));
  assert.ok(!api.shouldAuditDelivery("Всё исправлено.",b));
  b.input.push(...run("t1","npm test","Exit code: 0\n3 passed"));
  assert.ok(api.shouldAuditDelivery("Пока не уверен, что все варианты работают.",b));
  b.input.push(...run("t2","npm test","Exit code: 0\n3 passed"));
  assert.ok(!api.shouldAuditDelivery("Пока не уверен, что все варианты работают.",b));
});

test("a negative constraint excludes only its matching action from a draft",()=>{
  const {uncertainty}=require("../adaptive_agent");
  const proof=["edit","tests"];
  const query="Исправь ошибку. Документацию не меняй.";
  assert.equal(uncertainty("Документацию не менял.",proof,query),"");
  assert.equal(uncertainty("Документацию не менял, интеграцию не проверял.",proof,query),"scope");
  assert.equal(uncertainty("I did not change the docs.",proof,"Fix the bug. Do not change the documentation."),"");
  assert.equal(uncertainty("Документацию не менял.",proof,"Измени документацию."),"scope");
  assert.equal(uncertainty("I left the export fix for later.",proof,"Fix the export."),"deferred");
});

test("bounded helper cannot pass requirements or replace final review",()=>{
  let input=[user(job),...fail];
  const x=step(input);
  assert.equal(x.call?.name,"spawn_agent");
  assert.match(JSON.parse(x.call.arguments).message,/Independent diagnosis/);
  assert.equal(step([user(job),...reads],"search").call.name,"spawn_agent");
  assert.equal(step([user(job+"\nБез субагентов"),...fail],"solo").call,null);
  assert.equal(step(input,"child",{client_metadata:{turn_id:"child",root_turn_id:"parent",thread_id:"child"}}).call,null);
  assert.equal(step(input,"limited",{tools:[tools[0]]}).call,null);
  input.push(x.call,{type:"function_call_output",call_id:x.call.call_id,output:'{"agent_id":"helper"}'});
  const active=step(input);
  assert.equal(active.call,null);
  assert.match(JSON.stringify(active.p.body.input),/independent work remains/);
  const plan=pair("hold","update_plan",{plan:[{step:"Дождаться ответа по диагностике",status:"in_progress"}]},"Plan updated");
  input.push(...plan);
  const wait=step(input).call;
  assert.equal(wait.name,"wait_agent");
  input.push(wait,{type:"function_call_output",call_id:wait.call_id,output:JSON.stringify({status:{helper:{completed:"R1 PASS test.js returns 9"}}})});
  const close=step(input).call;
  assert.equal(close.name,"close_agent");
  input.push(close,{type:"function_call_output",call_id:close.call_id,output:'{"previous_status":{"completed":"done"}}'});
  input.push(...pair("ready","update_plan",{plan:[{step:"Диагностика",status:"completed"}]},"Plan updated"));
  const end=step([...input,...pair("fix","apply_patch",{input:"edit"},"Success. Updated the following files:\nM app.js"),...run("t","npm test","Exit code: 0\n3 passed")]);
  assert.equal(end.l.pending().length,x.l.pending().length);
  assert.equal(end.call,null);
  assert.match(api.ledgerDecision(end.b,"Готово.",end.p.maps).gap,/tests failed/);
  const fixed=step([...end.b.input,...[0,1,2].flatMap(i=>run("pass"+i,"npm test -- variant"+i,"Exit code: 0\n3 passed"))]);
  const decision=api.ledgerDecision(fixed.b,"Готово.",fixed.p.maps);
  assert.equal(decision.call?.name,"spawn_agent",decision.gap);
});

test("offline compliance does not invalidate a verified fix or excuse missing tests",()=>{
  const task=text=>api.memoryRequestMeta({input:[{type:"message",role:"user",content:text}]});
  const local=task("Исправь расчёт. Без Git, внешней сети, индексации и субагентов.");
  const report="Тесты прошли, внешние действия не выполнялись.";
  const blocked=(meta,text)=>api.incompleteOutcome(api.memoryOutcome(meta,text));
  assert.equal(blocked(local,report),false);
  assert.equal(blocked(task("Исправь расчёт и проверь внешнее API."),report),true);
  assert.equal(blocked(local,"Тесты не выполнялись. Внешние действия не выполнялись."),true);
  assert.equal(blocked(local,"Тесты и внешние действия не выполнялись."),true);
  assert.equal(blocked(local,"Внешние действия не выполнялись. Задача не выполнена."),true);
});

test("a failing Node suite with zero cancellations is a diagnostic, not an empty or cancelled run",()=>{
  const {emptySuite}=require("../technical_lessons");
  const out="Process exited with code 1\nOutput:\nℹ tests 1\nℹ pass 0\nℹ fail 1\nℹ cancelled 0\nError [PrecisionMismatchError]: wrong units";
  assert.equal(emptySuite(out),false);
  assert.equal(emptySuite("ℹ tests 0\nℹ pass 0\nℹ fail 0"),true);
  assert.equal(emptySuite("0 passed, 1 failed"),false);
  const read=text=>inspect({turn:run("fail","node --test",text)},null,api.lessonApi);
  assert.equal(read(out).issue?.kind,"signature");
  assert.equal(read(out.replace("cancelled 0","cancelled 1")).records.length,0);
  assert.equal(read(out.replace("fail 1","fail 0")).records.length,0);
});

test("evidence can refer to an observed test command without repeating it for a tool label",()=>{
  const {observeSkills,skillGap}=require("../skill_workflow");
  const plan={provided:["named-skill"],observed:[],docs:[{name:"named-skill"}]};
  const item={body:"Use $named-skill to correct rounding."};
  const evidence="Applied named-skill rounding rule, node --test passed 4 precision tests.";
  const check=cmd=>observeSkills(plan,{},"exec_command",{cmd},"Process exited with code 0\nOutput:\nℹ pass 4\nℹ fail 0");
  check("pytest");
  assert.ok(skillGap(plan,item,evidence));
  check("node --test");
  assert.equal(skillGap(plan,item,evidence),"");
  assert.ok(skillGap(plan,item,"Only installed named-skill, node --test passed 4 tests."));
});

test("new diagnostics learn only from matching verified runs inside the same project",()=>{
  const broken=run("a","npm test","Exit code: 1\nOutput:\nPacketMismatchError: private_value not aligned");
  const patch=[{type:"custom_tool_call",name:"apply_patch",call_id:"p",input:"*** Begin Patch\n*** Update File: app.js\n@@\n+await flush();\n*** End Patch"},{type:"custom_tool_call_output",call_id:"p",output:"Success. Updated the following files:\nM app.js"}];
  const trace=turn=>({...inspect({turn},null,api.lessonApi),run:hash(turn.length+"test")});
  const book=new LessonBook(root,()=>{});
  const meta={project:"A",projectJournalId:hash("A")};
  const learn=cmd=>book.finish({...meta,learning:trace([...broken,...patch,...run("b",cmd,"Exit code: 0\n2 passed")])},true);
  learn("pytest");
  assert.equal(book.read().length,0);
  learn("npm test");
  const hint=(project,err)=>book.hint({...meta,project,learning:trace(err)},"");
  assert.match(hint("A",broken),/asynchronous/);
  assert.equal(hint("B",broken),"");
  assert.equal(hint("A",run("a","npm test","Exit code: 1\nOtherError: wrong value")),"");
  assert.doesNotMatch(fs.readFileSync(book.file,"utf8"),/private_value|PacketMismatch/);
});

test("native skill messages preserve the user's request, restrictions and single copy of the exact document",async()=>{
  const home=fs.mkdtempSync(path.join(root,"native-skill-"));
  const dir=path.join(home,"skills","fixture-test"),file=path.join(dir,"SKILL.md");
  fs.mkdirSync(dir,{recursive:true});
  const doc="---\nname: fixture-test\ndescription: Local regression fixture\n---\nInspect the inputs and verify the resulting invoice. TEST-453";
  fs.writeFileSync(file,doc);
  const prompt="Исправь расчёт, используй $fixture-test. Без Git, внешней сети и субагентов.";
  const native="<skill>\n<name>fixture-test</name>\n<path>"+file+"</path>\n"+doc+"\n</skill>";
  const input=[user(prompt),user([{type:"input_text",text:native}])];
  const scope=api.deliveryScope({input});
  assert.equal(scope.request,prompt);
  assert.equal(require("../skill_registry").offline(scope.request),true);
  assert.equal(api.buildCompactionContinuity({input}).task,prompt);
  assert.equal(api.deliveryScope({input:[user("Объясни "+native)]}).index,0);
  const task=prompt+"\n1. Исправь итог.\n2. Сохрани ключи.\n3. Запусти тесты.";
  const extra="Продолжай это же задание. Дополнение — добавь сумму.";
  const result=step([user(task),input[1],user(extra)],"skill-followup");
  assert.equal(result.l.state.source,task);
  assert.deepEqual(result.l.state.updates,[extra]);
  assert.equal(result.l.state.reviewRequired,false);
  const spawn={type:"function_call",name:"spawn_agent",namespace:"multi_agent_v1"};
  assert.ok(api.duplicateReviewer(spawn,result.b));
  assert.ok(!api.duplicateReviewer({...spawn,namespace:"mcp__test"},result.b));
  const english=step([user("Fix the failing tests without git, network or subagents.")],"native-solo");
  assert.ok(api.duplicateReviewer(spawn,english.b));
  const allowed=step([user("Fix the failing tests without Git. Use a subagent.")],"native-allowed");
  assert.ok(!api.duplicateReviewer(spawn,allowed.b));
  assert.ok(result.l.state.items.every(x=>!x.body.includes("TEST-453")));
  const {renderSkills}=require("../skill_workflow");
  const plan=await planSkills({home,project:home,dir:home,text:prompt,network:false});
  const render=(input,epoch)=>renderSkills(plan,{input,phase:"",epoch,first:input[0]});
  render(input,"before");
  assert.ok(plan.provided.includes("fixture-test"));
  assert.equal(JSON.stringify(input).split("TEST-453").length,2);
  const next=[user(prompt)];
  render(next,"after");
  assert.match(JSON.stringify(next),/TEST-453/);
});

test("skill selection follows project manifests, a new failure and offline constraints",async()=>{
  const opts={network:false,home:root,project:root,dir:root,complex:true};
  fs.writeFileSync(path.join(root,"pyproject.toml"),'[project]\ndependencies=["fastapi"]');
  const p=await planSkills({...opts,text:"Почини сервер и проверь маршруты"});
  assert.ok(p.misses.includes("fastapi offline"));
  const phase={...opts,task:"Почини сервер",phase:"sqlite error"};
  assert.equal(await extendSkills(p,phase),true);
  assert.equal(await extendSkills(p,phase),false);
  assert.deepEqual(p.explored,["sqlite"]);
  assert.equal(await extendSkills(p,{...phase,task:"Без скиллов",phase:"redis"}),false);
});

test("summary adapts to work and free space without overriding the configured ceiling",()=>{
  const c={task:"Fix CSV"},busy={...c,plan:Array.from({length:12},()=>({status:"pending"}))};
  assert.ok(summaryBudget(c,null,4096,131072,74000)<summaryBudget(busy,null,4096,131072,74000));
  assert.equal(summaryBudget(busy,null,4096,131072,74000),4096);
  assert.equal(summaryBudget(busy,null,4096,32000,29200),1776);
  assert.equal(summaryBudget(busy,null,2048,32000,20000),2048);
});
