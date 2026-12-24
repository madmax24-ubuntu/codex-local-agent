"use strict";

const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const os=require("node:os");
const Module=require("node:module");
const {TaskLedger,attachmentText}=require("../task_ledger");
const filename=process.env.CODEX_TEST_PROXY_SCRIPT || path.resolve(__dirname,"..","proxy.js");
const source=fs.readFileSync(filename,"utf8");
const root=fs.mkdtempSync(path.join(os.tmpdir(),"scope-test-"));
process.env.CODEX_HOME=root;
process.env.CODEX_CHECKPOINT_DIR=path.join(root,"checkpoints");
process.env.CODEX_MEMORY_ENABLED="0";
process.env.LLAMA_UPSTREAM="http://127.0.0.1:1";
process.argv.push("--selftest");
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
function load() {
  const instance=new Module(filename);
  instance.filename=filename;
  instance.paths=Module._nodeModulePaths(path.dirname(filename));
  instance._compile(source.slice(0,source.lastIndexOf('if (process.argv.includes("--selftest"))'))+
    "module.exports={deliveryGate,draftIssue,nativeReviewWait,boundedAssignment,rememberRetry,retryWireBody,captureTurnSuffixes,taskAdvice,duplicateReviewer,recentProgressEvidence,allowLedgerRetry,deliveryReport,saveCheckpoint,updateCheckpointSummary,ledgerWait,sendLedgerWait,completionProof,ledgers,trackRequirements,ledgerPolicy,ledgerDecision,prepareRequest,SseTranslator,buildCompactionContinuity,buildCompactionRecoverySummary}",filename);
  return instance.exports;
}
const file=path.join(root,"attachments","test-id","pasted-text.txt");
const attached=f=>'# Files pasted by the user:\n\n## "Request": '+f+"\n\nPasted text contains the user's request.\n\n## My request:\n";
const user=content=>({type:"message",role:"user",content});
const pair=(id,name,a,out)=>[{type:"function_call",name,arguments:JSON.stringify(a),call_id:id},
  {type:"function_call_output",call_id:id,output:typeof out==="string"?out:JSON.stringify(out)}];
const edit=id=>pair(id,"apply_patch",{input:"edit "+id},"Success. Updated the following files:\nM app.js");
const plan=pair("plan","update_plan",{plan:[{step:"Only one small piece",status:"completed"}]},"Plan updated");
const tools=["exec_command","spawn_agent","wait_agent","close_agent"].map(name=>({type:"function",name,parameters:{type:"object",properties:{message:{type:"string"}}}}));
const make=(input,thread="original")=>({input,tools,instructions:"Use one available subagent before finalizing.",metadata:{thread_id:thread}});
test("single slot waits only for the matching native final reviewer",()=>{
  const api=load(),s={revision:1,check:"yes",helperIds:["reviewer"]};
  const b=make([user("Build the app")]);
  b.tools=tools.map(t=>t.name!=="wait_agent"?t:{...t,parameters:{type:"object",properties:{targets:{type:"array"}}}});
  const {maps}=api.prepareRequest(b);
  const start=message=>pair("native","spawn_agent",{message},{agent_id:"reviewer"});
  const input=start("Проведи независимую финальную сверку");
  const check=(input,slots=1)=>api.nativeReviewWait({input},maps,s,slots);
  assert.equal(check(input).name,"wait_agent");
  assert.ok(!check(input,2));
  assert.ok(!check(start("Study the database")));
  const resume=(id,state)=>[...input,...pair("call_review_1","wait_agent",{targets:[id]},state)];
  assert.ok(check(resume("reviewer",{timed_out:true,status:{}})));
  assert.ok(!check(resume("wrong",{timed_out:true})));
  assert.ok(!check(resume("reviewer",{status:{reviewer:{completed:"OPEN"}}})));
  assert.ok(!check([...input,user("Стоп")]));
});
test("verified exclusions do not hide an untested requirement",()=>{
  const api=load(),body={},proof=["edit","tests"],scope={implementation:true,request:"Task: scope.md"};
  const state={original:"Проверь API. Без установки пакетов.",reviewRevision:1,revision:1,items:[{by:"reviewer",status:"verified",revision:1}]};
  api.ledgers.set(body,{state});
  const report="Установки запрещены заданием и не выполнялись.";
  assert.equal(api.draftIssue(scope,proof,report,body),"");
  assert.equal(api.draftIssue(scope,proof,"Исключённая работа — установка пакетов — не выполнялась.",body),"");
  assert.equal(api.draftIssue(scope,proof,report+" Неясности не обнаружено.",body),"");
  assert.equal(api.draftIssue(scope,proof,"Неясно, работает ли API.",body),"evidence");
  assert.equal(api.draftIssue(scope,proof,report+" API не проверял.",body),"scope");
  state.original="Исправь API. Без установки пакетов.";
  state.actions=["1. patch app.js","2. node verify.js reported exit=0 (verify independently)"];
  assert.equal(api.draftIssue(scope,["edit"],"Исправлено.",body),"");
  state.actions.push("3. node verify.js reported exit=1 (verify independently)");
  assert.equal(api.draftIssue(scope,["edit"],"Исправлено.",body),"unchecked");
  state.revision++;
  assert.equal(api.draftIssue(scope,proof,report,body),"scope");
});
test("project brief and conflicts survive a narrowed completed plan",()=>{
  const {missingDeliverable}=require("../task_ledger");
  const doc="# Build a complete game\n- Implement player movement and collision detection.\n- Provide proper UVs and textures.\n- Add sound effects and verify playback in game.\n- Verify all changes with tests.";
  fs.writeFileSync(path.join(root,"release_spec.md"),doc);
  const msg='Новое задание: "release\\_spec.md"';
  assert.equal(attachmentText(msg,root,root).text,doc);
  assert.equal(attachmentText("Task: ../outside.md",root,root).missing,true);
  assert.equal(attachmentText("Прочитай release_spec.md",root,root).docs,undefined);
  assert.ok(missingDeliverable(doc,"UV = 0; errors = 0"));
  assert.equal(missingDeliverable(doc,"UV = 12; errors = 0"),"");
  assert.equal(missingDeliverable("Must have zero retries","retries=0"),"");
  const b=make([user(msg),...edit("app"),...plan],"local-brief");
  b.instructions+="\n<environment_context><cwd>"+root+"</cwd></environment_context>";
  const api=load();
  const r=send(api,b,"Все этапы закрыты. UV = 0; tests passed.");
  assert.ok(JSON.stringify(api.prepareRequest(b).body.input).includes("release_spec.md"));
  assert.equal(b.input[0].content,msg);
  assert.ok(r.ledger);
  assert.equal(r.call?.name,"spawn_agent");
});
test("review sees running local server and per-command exit markers after a patch",()=>{
  const api=load();
  fs.writeFileSync(path.join(root,"actions.md"),"# Implement a complete store\n- Build the site\n- Validate the API\n- Run all tests");
  const b=make([user("Task: actions.md"),
    ...pair("start","exec_command",{cmd:"npm run dev",yield_time_ms:2000},"Process running with session ID 1\nOutput:\nLocal: http://127.0.0.1:4173/"),
    ...edit("app"),
    ...pair("test","exec_command",{cmd:'node verify.js; Write-Host "verify_exit=$LASTEXITCODE"; npm test; echo test_exit:$LASTEXITCODE; curl.exe -s http://127.0.0.1:4173/state -w "%{http_code}"'},"Process exited with code 0\nOutput:\nverify_exit=0\ntest_exit:0\n51\n")
  ],"local-actions");
  b.instructions+="\n<environment_context><cwd>"+root+"</cwd></environment_context>";
  api.trackRequirements(b);
  const actions=api.ledgers.get(b).state.actions.join("\n");
  assert.match(actions,/npm run dev reported http:\/\/127.0.0.1:4173 yield_time_ms=2000/);
  assert.match(actions,/node verify.js reported exit=0/);
  assert.match(actions,/npm test reported exit=0/);
  assert.match(actions,/4173\/state .*numeric output 51/);
});
const send=(api,body,text="Готово. Остальное вне подтверждённого объёма.")=>{
  api.trackRequirements(body);
  const prepared=api.prepareRequest(body);
  api.ledgerPolicy(body,prepared.body);
  const tr=new api.SseTranslator(prepared.maps,{allowAutoContinue:true,completionSource:body,prepared});
  const events=tr.translate("data: "+JSON.stringify({type:"response.completed",response:{status:"completed",output:[
    {type:"message",role:"assistant",content:[{type:"output_text",text}]}
  ]}})).map(line=>JSON.parse(line.slice(5)));
  return {events,tr,ledger:api.ledgers.get(body),call:events.at(-1)?.response?.output?.find(x=>x.type==="function_call")};
};
test("a conversational correction retains all outcomes and routes contradictions to independent review",()=>{
  const api=load();
  const brief="Мне не удовлятворяет результат:\n1. Отчёт всё ещё нечитаем\n2. Импорт должен сохранять типы и порядок\n3. Изменить фильтры, остальные сделать понятнее\n4. Быстрее переключать разделы";
  for (const [i,text] of [brief,brief.replace(/\s+/g," "), "Not satisfied:\n- Input still drops rows\n- Export should be faster"].entries()) {
    const body=make([user(text),...edit("start"),...pair("replay","run_js",{code:"probe()"},
      {restored:{countBefore:3,count:4}})],"feedback-"+i);
    const {call,ledger}=send(api,body);
    assert.equal(call.name,"spawn_agent");
    const msg=JSON.parse(call.arguments).message;
    assert.match(msg,/restored.count mismatch=3->4/);
    assert.match(msg,/equivalent conditions/);
    assert.equal(ledger.state.items.length,i===2?2:4);
    assert.ok(ledger.state.items.at(-1).body.includes(i===2?"faster":"разделы"));
    const solo=send(api,make([user(text+"\nБез субагентов"),...edit("solo")],"solo-"+i));
    assert.equal(solo.ledger.state.reviewRequired,false);
    assert.ok(!solo.call);
  }
});

test("review after compaction carries disputed outcomes, retests and native MCP observations",()=>{
  const start=load(),thread="correction-restart";
  const b=make([user("Не устраивает результат:\n1. Строки всё ещё теряются\n2. Импорт должен быть быстрее")],thread);
  start.trackRequirements(b);
  const l=start.ledgers.get(b);
  const cont=start.buildCompactionContinuity(b);
  cont.register={key:l.state.key,outline:l.outline()};
  const summary=start.buildCompactionRecoverySummary(b,cont);
  const api=load();
  const check=(id,n)=>{
    const calls=pair(id,"mcp__test__run_js",{code:"probe()"},"");
    calls[1].output=[{type:"input_text",text:"Wall time: 0.02 seconds\nOutput:"},
      {type:"input_text",text:JSON.stringify({before:{rows:5},restored:{rows:n}},null,2)},
      {type:"input_text",text:"\n_note: Debug only — page reload will reset."}];
    return calls;
  };
  const input=[user(summary),...edit("later"),...check("broken",4)];
  const body=make(input,thread);
  api.trackRequirements(body);
  const prepared=api.prepareRequest(body);
  const append=api.captureTurnSuffixes(prepared.body,body);
  api.ledgerPolicy(body,prepared.body);
  append();
  assert.match(JSON.stringify(prepared.body.input.at(-1)),/restored.rows mismatch=5->4/);
  const {ledger,call}=send(api,make([...input,...check("fixed",5)],thread));
  assert.equal(ledger.state.key,l.state.key);
  assert.equal(ledger.state.outcomes,true);
  assert.equal(call.name,"spawn_agent");
  assert.doesNotMatch(JSON.parse(call.arguments).message,/restored.rows mismatch/);
});

test("uncertain lists prompt for missing decisions without inventing scope or forcing repeated questions",()=>{
  const api=load();
  const text="1. Новый хост или текущий\n2. Перенос базы";
  const create=(content,after=[],panel=true)=>{
    const b=make([user(content),...after],"ambiguity-"+content);
    if(panel) b.tools=[...tools,{type:"function",name:"request_user_input",parameters:{type:"object"}}];
    api.trackRequirements(b);
    const prepared=api.prepareRequest(b);
    api.captureTurnSuffixes(prepared.body,b)();
    return {ledger:api.ledgers.get(b),hint:JSON.stringify(prepared.body.input),choice:prepared.body.tool_choice};
  };
  const start=create(text);
  assert.ok(!start.ledger && !start.choice);
  assert.match(start.hint,/use request_user_input for one focused clarification/);
  assert.match(create(text+" в облако",[],false).hint,/ask in chat/);
  assert.doesNotMatch(create(text+"\nВыбери сам").hint,/focused clarification/);
  assert.doesNotMatch(create("Просто посмотри, без правок\n"+text).hint,/focused clarification/);
  assert.ok(!create(text,pair("q","request_user_input",{},"текущий")).ledger);
  assert.equal(create(text,edit("actual")).ledger.state.items.length,2);
  assert.ok(!create("Только посмотри, без правок\n"+text,edit("past")).ledger);
});

test("follow-up review remains read only without suppressing a later implementation",()=>{
  const api=load();
  for (const follow of ["Продолжи ревью: проверь оставшиеся ID и верни итог PASS/OPEN","Continue the review, verify remaining IDs"]) {
    const b=make([user("Read-only review. Do not edit or delegate. Build a full service with audio, animation, Blender."),user(follow)]);
    const r=send(api,b,"R1 PASS test.js returns 52 rows");
    assert.equal(r.tr.deliveryGaps.length,0);
    assert.equal(r.tr.needsContinuation||false,false);
    assert.equal(r.call,undefined);
  }
  const {reviewFollowup}=require("../task_ledger");
  assert.equal(reviewFollowup("Продолжи ревью и исправь найденные ошибки"),false);
  assert.equal(reviewFollowup("Continue the review and implement the fix"),false);
});

test("review coverage is scoped to the requested IDs with one correction for the same claim",()=>{
  const api=load();
  const body={...make([user("Продолжи ревью: проверь оставшиеся ID R2, R7. Верни PASS/OPEN.")]),client_metadata:{turn_id:"check-ids",thread_id:"review-retry"}};
  const retry=api.ledgerDecision(body,"R2 PASS parser.js returns 42 rows",{});
  assert.match(retry.gap,/R7/);
  assert.equal(api.allowLedgerRetry(body,retry),true);
  assert.equal(api.allowLedgerRetry(body,retry),false);
  assert.equal(api.ledgerDecision(body,"R7 OPEN export.js still truncates lines\nR2 PASS parser.js returns 42 rows",{}),null);
  assert.match(api.ledgerDecision(body,"R2 PASS one\nR7 OPEN invalid input\nR2 OPEN empty input",{}).gap,/R2/);
});

test("status filters cannot prove a clean tree and a scoped statement needs no new checks",()=>{
  const api=load();
  const report="Готово, рабочее дерево чистое.";
  const status=(cmd,out)=>make([user("Проверь состояние репозитория"),...pair("g","exec_command",{cmd},"Process exited with code 0\nOutput:\n"+out)]);
  const filtered=status('git status --short | rg -v "^\\?\\?"; git log --oneline -1',"1234567 commit");
  assert.match(api.ledgerDecision(filtered,report,{})?.gap,/чистота/);
  const unsupported="Проверено 3 модуля. Да, дерево чистое, остались только файлы кэша.";
  const gap=api.ledgerDecision(filtered,unsupported,{}).gap;
  const corrected=api.deliveryReport(unsupported,filtered,[gap]);
  assert.match(corrected,/Проверено 3 модуля/);
  assert.match(corrected,/не подтверждена/);
  assert.doesNotMatch(corrected,/дерево чистое|файлы кэша/);
  assert.equal(api.ledgerDecision(filtered,"В отслеживаемых файлах изменений нет.",{}),null);
  assert.equal(api.ledgerDecision(status("cd repo; git status --porcelain -uall",""),report,{}),null);
  assert.match(api.ledgerDecision(status("git status --short","?? tmp"),"Working tree clean",{})?.gap,/чистота/);
});

test("observations stay scoped to the measured phase and never impose universal thresholds",()=>{
  const api=load(), cmd="cd repo; node check.mjs";
  const run=(state,playing)=>pair(state+playing,"exec_command",{cmd},'Process exited with code 0\nOutput:\n'+JSON.stringify({state,music:{playing}})+'\nEXIT=0');
  const base=[user("Проверь музыку"),...run("PLAYING",false),...run("OVER",true)];
  const text="Готово, музыка работает.";
  const gap=api.ledgerDecision(make(base),text,{})?.gap;
  assert.match(gap,/PLAYING music.playing=false/);
  assert.equal(api.ledgerDecision(make(base),"Музыка ожидаемо отключена.",{}),null);
  assert.equal(api.ledgerDecision(make([...base,...run("PLAYING",true)]),text,{}),null);
  const perf=make([user("Проверь интерфейс"),...pair("fps","perf_monitor",{}, {avgFps:37.4,minFps:9.6,spikes:40,janks:9,p95:55})]);
  assert.match(api.ledgerDecision(perf,"Работает без фризов",{})?.gap,/spikes=40/);
  assert.equal(api.ledgerDecision(perf,"Замер 37.4 FPS, p95 55 ms, software renderer.",{}),null);
  assert.match(api.deliveryReport("Замер 37.4 FPS",perf,[]),/spikes=40/);
  assert.equal(api.deliveryReport("Замер 60 FPS",perf,[]),"Замер 60 FPS");
  assert.equal(api.deliveryReport("Замер 37.4 FPS, p95 55",perf,[]),"Замер 37.4 FPS, p95 55");
  const queue=make([user("Check the queue"),...pair("a","run_js",{code:"probe()"},{scenario:"COLD",queue:{ready:false}}),...pair("b","run_js",{code:"probe()"},{scenario:"WARM",queue:{ready:true}})]);
  assert.match(api.ledgerDecision(queue,"COLD queue.ready=true",{})?.gap,/COLD queue.ready=false/);
  assert.equal(api.ledgerDecision(queue,"COLD queue.ready=false\nWARM queue.ready=true",{}),null);
  assert.equal(api.ledgerDecision(queue,"Readiness is not required on cold start.",{}),null);
});

test("late review gaps survive a shorter progress file, a restart and repeated compaction",()=>{
  const task=Array.from({length:19},(_,i)=>"## "+(i+1)+". Area "+(i+1)+"\n- Implement the requested module "+i+"\n- Verify details").join("\n");
  const thread="progress-sync";
  const api=load();
  const initial=[user(task),...edit("start")];
  const first=send(api,make(initial,thread));
  const ledger=first.ledger;
  assert.equal(ledger.state.items.length,19);
  const gaps=[1,2,3,5,7,17,18,19];
  const review=ledger.state.items.map((r,i)=>r.id+(gaps.includes(i+1)?" OPEN "+"verified earlier work ".repeat(18)+"remaining asset "+(i+1):" PASS tests passed in module "+i)).join("\n");
  ledger.assess(review,true);
  ledger.save();
  const items=[...initial,...pair("progress","apply_patch",{input:"*** Update File: notes/work-progress.md\n@@\n-R7 old work\n+R1/R2 and Р3 pending.\n*** Update File: app.js\n+const R7 = true;"},"Success. Updated the following files:\nM notes/work-progress.md")];
  const policy=(api,items)=>{
    const body=make(items,thread);
    api.trackRequirements(body);
    const prepared=api.prepareRequest(body);
    api.ledgerPolicy(body,prepared.body);
    return {ledger:api.ledgers.get(body),text:JSON.stringify(prepared.body.input.at(-1)),body};
  };
  let state=policy(api,items);
  assert.match(state.text,/work-progress.md/);
  assert.match(state.text,/Coverage check: R1, R2, R3, R5, R7, R17, R18, R19/);
  assert.match(state.text,/Changes postdate these findings: R1, R2, R3, R5, R7, R17, R18, R19/);
  assert.match(state.text,/No explicit reference in the latest record additions: R5, R7, R17, R18, R19/);
  assert.match(state.ledger.audit(),/No explicit reference in the latest record additions: R5, R7/);
  assert.match(state.text,/remaining asset 19/);
  assert.equal(state.ledger.findings().length<=2400,true);
  assert.deepEqual(state.ledger.findings().match(/^R\d+/gm),gaps.map(i=>"R"+i));
  assert.match(state.ledger.audit(),/remaining asset 7/);
  assert.match(state.ledger.audit(),/remaining asset 19/);
  const normal=policy(api,[...items,...pair("read","exec_command",{cmd:"dir"},"ok")]);
  assert.doesNotMatch(normal.text,/Open findings to verify/);
  for(let n=0;n<3;n++) {
    const cont=api.buildCompactionContinuity(state.body);
    cont.register={key:state.ledger.state.key,outline:state.ledger.outline(2200)};
    const summary=api.buildCompactionRecoverySummary(state.body,cont);
    assert.match(summary,/SCOPE ITEM: R19 open .*remaining asset 19/);
    state=policy(load(),[user(summary),user("Продолжай")]);
    assert.match(state.text,/remaining asset 7/);
    assert.match(state.text,/remaining asset 19/);
    assert.match(state.text,/Coverage check: R1, R2, R3, R5, R7, R17, R18, R19/);
  }
});

test("post-checkpoint evidence uses successful observations and current progress, not failed edits or deleted lines",()=>{
  const api=load();
  const old=user("# CONTEXT CHECKPOINT SUMMARY\n## Completed\n- stale summary");
  const records=[
    ...pair("image","view_image",{path:"C:\\temp\\proof.png"},[{type:"input_image",image_url:"data:image/png;base64,IGNORED"}]),
    ...pair("missing","view_image",{path:"missing.png"},"image not found"),
    ...pair("bad","apply_patch",{input:"*** Update File: status.md\n+failed change"},"Exit code: 1"),
    ...pair("good","apply_patch",{input:"*** Update File: docs/status.md\n-not verified\n+updated proof\n*** Update File: other.js\n+unrelated"},"patch applied"),
    ...pair("log","exec_command",{cmd:"cat docs/progress.md"},"## Completed\n- already tested\n## Pending\n- unrelated")
  ];
  records[1].output=JSON.parse(records[1].output);
  assert.equal(api.recentProgressEvidence({input:records}),"");
  const result=api.recentProgressEvidence({input:[old,...records, user("Continue")]});
  assert.match(result,/view_image returned proof\.png/);
  assert.match(result,/updated proof.*already tested/);
  assert.doesNotMatch(result,/stale summary|not verified|unrelated|IGNORED|missing.png|failed change/);
  assert.equal(api.recentProgressEvidence({input:[old,...records,old]}),"");
});

test("review reminders respect new evidence, cancellation, rechecks and unrelated edits",()=>{
  const ledger=new TaskLedger(root,"progress-isolation").open({identity:"first",source:"1. Add product search\n2. Add filters\n3. Verify loading"});
  ledger.assess("R1 OPEN search is missing\nR2 OPEN missing filters\nR3 OPEN stale content",true);
  ledger.assess("R1 PASS search.test.js passed, returned 3 matching records",true);
  ledger.save();
  ledger.open({identity:"first",updates:["cancel R2"]});
  ledger.ingest(pair("edit","apply_patch",{input:"*** Update File: lib/status.js"},"patch applied"),x=>x.output,()=>false);
  assert.equal(ledger.state.progressCall,undefined);
  assert.doesNotMatch(ledger.reconcile(),/missing filters|search is missing/);
  assert.match(ledger.reconcile(),/Previously verified.*R1/);
  assert.match(ledger.reconcile(),/R3 stale content/);
  const other=new TaskLedger(root,"progress-isolation").open({identity:"second",source:"1. Build parser\n2. Add tests"});
  assert.equal(other.reconcile(),"");
});

test("partial review survives restart, shorter plans and three compactions, then resumes only real gaps",()=>{
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const brief=Array.from({length:15},(_,i)=>"## "+(i+1)+". Area "+(i+1)+"\n- Test behavior "+(i+1)+"\n- Verify details").join("\n");
  fs.writeFileSync(file,brief);
  let api=load();
  const input=[user(attached(file)),...edit("first"),...plan];
  const first=send(api,make(input));
  assert.equal(first.call?.name,"spawn_agent");
  assert.ok(JSON.parse(first.call.arguments).message.includes("Test behavior 15"));
  assert.equal(first.ledger.pending().length,15);
  fs.unlinkSync(file);
  const review=Array.from({length:15},(_,i)=>"R"+(i+1)+(i===5?" OPEN no collision tests":" PASS tests pass in module "+i)).join("\n");
  let next=[...input,first.call,{type:"function_call_output",call_id:first.call.call_id,output:'{"agent_id":"critic"}'},
    ...pair("wait","wait_agent",{targets:["critic"]},{status:{critic:{completed:review}}}),
    ...pair("close","close_agent",{target:"critic"},{previous_status:{completed:review}})];
  for(let i=0;i<3;i++){
    const body=make([...next,user("Create a handoff summary for another LLM")]);
    api.trackRequirements(body);
    const ledger=api.ledgers.get(body);
    assert.equal(ledger.state.key,first.ledger.state.key);
    assert.deepEqual(ledger.pending().map(r=>r.id),["R6"]);
    const cont=api.buildCompactionContinuity(body);
    cont.register={key:ledger.state.key,outline:ledger.outline()};
    const checkpoint=api.buildCompactionRecoverySummary(body,cont);
    assert.match(checkpoint,/SCOPE ITEM: R6 open/);
    api=load();
    next=[user(checkpoint),user("Продолжай"),...plan];
  }
  const rejected=send(api,make(next),"Готово. R6 PASS all done (verified).");
  assert.equal(rejected.events.length,0);
  assert.match(rejected.tr.deliveryGaps.join(" "),/R6.*no collision tests/s);
  assert.equal(rejected.tr.continuationReason,"delivery-review");
  const fixed=send(api,make([...next,...edit("second")]));
  assert.equal(fixed.call?.name,"spawn_agent");
  const pass=review.replace("OPEN no collision tests","PASS covered by collision.test.js");
  const finished=send(api,make([...next,...edit("second"),fixed.call,{type:"function_call_output",call_id:fixed.call.call_id,output:'{"agent_id":"new"}'},
    ...pair("closed","close_agent",{target:"new"},{previous_status:{completed:pass}})]),"Выполнено, все проверки подтверждены.");
  assert.equal(finished.ledger.pending().length,0);
  assert.equal(finished.events.at(-1).type,"response.completed");
  assert.ok(!finished.call);
  assert.equal(send(api,make([...next,user("Стоп")])).call,undefined);
  assert.equal(send(api,make([...next,user("Расскажи о другом проекте")])).ledger,undefined);
  assert.notEqual(send(api,make(input,"other")).ledger.state.key,undefined);
  assert.ok(send(api,make(input,"other")).ledger.state.missing);
});
test("no path escape, trusted cancellation only, revision-safe review",()=>{
  const target=path.join(root,"private.txt");
  fs.writeFileSync(target,"do not load");
  assert.ok(attachmentText(attached(target),root).missing);
  const l=new TaskLedger(root,"private").open({identity:"first",source:"1. Parse\n2. Render\n3. Verify",updates:["И ещё экспорт","Отмени R2"],home:root});
  assert.equal(l.state.items[1].status,"cancelled");
  assert.equal(l.state.items.length,4);
  l.assess("R3 PASS verified correctly",false);
  assert.equal(l.state.items[2].status,"open");
  l.assess("R3 OPEN still missing tests\nR3 PASS verified correctly",true);
  assert.equal(l.state.items[2].status,"open");
});

test("real verification permits one fresh review without a gratuitous edit, respects cancellation and isolation",()=>{
  const api=load();
  const original=user("Реализуй изменения\n1. Добавь экспорт\n2. Добавь импорт\n3. Проверь ошибки");
  const input=[original,...edit("change"),...plan,user("Отмени R3")];
  const start=send(api,make(input,"amend"));
  assert.equal(start.ledger.state.items.find(r=>r.body.includes("импорт")).status,"cancelled");
  assert.doesNotMatch(JSON.parse(start.call.arguments).message,/Добавь импорт/);
  const review=start.ledger.pending().map(r=>r.id+" OPEN needs a real check").join("\n");
  const answer=(call,id)=>[call,{type:"function_call_output",call_id:call.call_id,output:JSON.stringify({agent_id:id})},
    ...pair(id,"close_agent",{target:id},{previous_status:{completed:review}})];
  const checked=[...input,...answer(start.call,"review1"),...pair("proof","exec_command",{cmd:"node --test"},"Process exited with code 0\npassed")];
  const second=send(api,make(checked,"amend"));
  assert.equal(second.call.name,"spawn_agent");
  const retry=send(api,make([...checked,...answer(second.call,"review2"),...pair("again","exec_command",{cmd:"node --test"},"Process exited with code 0\npassed")],"amend"));
  assert.ok(!retry.call);
  assert.equal(retry.tr.continuationReason,"delivery-review");
  assert.equal(send(api,make([original,...edit("another")],"separate")).ledger.state.items.some(r=>r.status==="cancelled"),false);
});
test("multiple attached documents, inline request and explicit no delegation",()=>{
  const api=load();
  fs.writeFileSync(file,"## A\nfirst section\n## B\nsecond section");
  const other=path.join(path.dirname(file),"second.md");
  fs.writeFileSync(other,"Добавь кнопку");
  const request=attached(file).replace("Pasted text",'## "second": '+other+'\n\nPasted text')+"И ещё локализация, без субагентов";
  const result=send(api,make([user(request),...edit("extra")],"multi"));
  assert.ok(!result.call);
  assert.equal(result.ledger.state.missing,false);
  assert.equal(result.ledger.state.items[2].body,"Добавь кнопку");
  assert.match(result.ledger.state.original,/локализация/);
  assert.equal(attachmentText(request.replace("second.md","second.pdf"),root).missing,true);
});

test("test exit marker is independent of trailing git status and diff",()=>{
  const {completionProof}=load();
  const run=(id,exit,git="")=>pair(id,"exec_command",{cmd:'node --test; Write-Host "exit=$LASTEXITCODE"'+git},"Process exited with code 0\nexit="+exit+"\n"+(git?"?? file.js":""));
  const git="; git status --short; git diff --stat";
  assert.deepEqual(completionProof([...run("a",1),...run("b",0,git)]),["tests"]);
  assert.ok(completionProof(run("a",1,git)).includes("failed-tests"));
  assert.ok(!completionProof(run("b",0,"; node other.js")).includes("tests"));
});

test("single new file instructions scope only the delegated work and keep explicit runtime checks",()=>{
  const {boundedAssignment}=load();
  for(const request of ["Создай только один новый файл test_import.py","Write only one new file tests.js"]){
    assert.ok(boundedAssignment({request,child:true}));
    assert.ok(!boundedAssignment({request,child:false}));
    assert.ok(!boundedAssignment({request:request+". Проверь в браузере.",child:true}));
  }
});

test("inspecting a file after a passing rerun preserves existing proof but cannot create or mask it",()=>{
  const {completionProof}=load();
  const cmd="python -m unittest discover -v";
  const read=cmd+"; Write-Host '--- module ---'; Get-Content -Raw module.py";
  const ok="Process exited with code 0\nOutput:\nRan 3 tests in 0.000s\n\nOK\n--- module ---\n";
  const prior=completionProof(pair("first","exec_command",{cmd},ok));
  const test=(command,out=ok,proof=prior)=>completionProof(pair("next","exec_command",{cmd:command},out),proof);
  assert.ok(test(read).includes("tests"));
  assert.ok(!test(read,ok,[]).includes("tests"));
  assert.ok(!test(read+"; Set-Content module.py x").includes("tests"));
  assert.ok(!test(read,ok.replace("OK","FAILED (failures=1)")).includes("tests"));
});

test("a missing unittest selector requires a successful rerun of its module in the same workspace",()=>{
  const api=load();
  const {completionProof}=api;
  const run=(cmd,out,workdir="app")=>pair(cmd,"exec_command",{cmd:"python -m unittest "+cmd,workdir},out);
  const failed="Process exited with code 1\nOutput:\nunittest.loader._FailedTest.Bad\nAttributeError: module 'test_users' has no attribute 'Bad'\nRan 1 test in 0.000s\nFAILED (errors=1)";
  const ok="Process exited with code 0\nOutput:\nRan 12 tests in 0.1s\nOK";
  const prior=completionProof(run("test_users.Bad -v",failed));
  const archived=make([user("Проверь тесты"),...run("test_users.Bad -v",failed)],"legacy-suite");
  const legacy=completionProof(run("test_users.Bad -v",failed.replace("unittest.loader._FailedTest","AssertionError")));
  const summary=api.buildCompactionRecoverySummary(archived,{...api.buildCompactionContinuity(archived),completionProof:legacy});
  api.updateCheckpointSummary(api.saveCheckpoint("compaction",{request:archived,continuity:{completionProof:legacy}}),summary);
  const replay=(thread,cmd)=>api.buildCompactionContinuity(make([user(summary),...run(cmd,ok)],thread)).completionProof;
  assert.ok(replay("legacy-suite","test_login").includes("failed-tests"));
  assert.ok(replay("other-suite","test_users -v").includes("failed-tests"));
  assert.ok(replay("legacy-suite","test_users -v").includes("tests"));
  const second=make([user(summary),...run("test_login",ok)],"legacy-suite");
  const next=summary+"\n- Earlier checks retained";
  api.updateCheckpointSummary(api.saveCheckpoint("compaction",{request:second,continuity:{completionProof:legacy}}),next);
  assert.ok(api.buildCompactionContinuity(make([user(next),...run("test_users -v",ok)],"legacy-suite")).completionProof.includes("tests"));
  for(const [cmd,accepted] of [["test_users -v",true],["test_login",false]]) {
    const request=make([user(next),...run(cmd,ok)],"legacy-suite");
    const last=next+"\n- Archived run "+cmd;
    api.updateCheckpointSummary(api.saveCheckpoint("compaction",{request,continuity:{completionProof:legacy}}),last);
    const restored=api.buildCompactionContinuity(make([user(last)],"legacy-suite")).completionProof;
    assert.equal(restored.includes("tests"),accepted);
    assert.equal(restored.includes("failed-tests"),!accepted);
  }
  assert.ok(prior.includes("failed-tests"));
  for(const other of [run("test_login",ok),run("test_users.Valid",ok),run("test_users",ok,"other")])
    assert.ok(completionProof(other,prior).includes("failed-tests"));
  assert.ok(completionProof(run("test_login test_users -v",ok),prior).includes("tests"));
  for (const code of [0,1]) {
    const marked=run('test_users -v; echo "unittest_exit=$LASTEXITCODE"',ok+"\nunittest_exit="+code);
    const l=new TaskLedger(root,"named-marker-"+code).open({identity:"suite",source:"1. Add import\n2. Verify restart"});
    l.ingest(marked,item=>item.output,()=>false);
    assert.equal(!!l.state.observed,code===0);
    assert.equal(completionProof(marked,prior).includes("tests"),code===0);
  }
  const actual=completionProof(run("test_users.Bad -v",failed.replace("unittest.loader._FailedTest","AssertionError")));
  assert.ok(completionProof(run("test_users -v",ok),actual).includes("failed-tests"));
});

test("shorter local recap preserves verified evidence until a failure, edit or reviewer correction",()=>{
  const l=new TaskLedger(root,"recap").open({identity:"recap",source:"1. Проверь и закрой помощников.\n2. Ответь по-русски."});
  const recap="R1 PASS результаты сверены, оба агента закрыты через close_agent\nR2 PASS все ответы пользователю даны по-русски, включая этот отчёт.";
  l.state.check="completed";
  l.state.reviewRequired=false;
  l.assess("R1 PASS close_agent returned 2 completed results\nR2 PASS итоговый отчёт содержит русский текст",false);
  assert.equal(l.pending().length,0);
  const verified=JSON.stringify(l.state.items);
  l.assess(recap,false);
  assert.equal(JSON.stringify(l.state.items),verified);
  l.assess("R1 OPEN один помощник не закрыт",false);
  assert.deepEqual(l.pending().map(r=>r.id),["R1"]);
  l.assess("R2 OPEN report is in English",true);
  assert.equal(l.pending().length,2);
  l.assess("R1 PASS close_agent returned 2 completed results",false);
  l.change(["main.py"]);
  l.state.check="checked";
  l.assess(recap,false);
  assert.equal(l.pending().length,2);
});

test("unittest requires a real passing run and rejects empty, skipped and failed suites",()=>{
  const cmd='python -m unittest test_monitor 2>&1 | Select-Object -Last 3; echo "EXIT=$LASTEXITCODE"';
  for(const [i,code,ok] of [[1,"0",true],[2,"1",false],[3,"0\nEXIT=1",false]]){
    const ledger=new TaskLedger(root,"markers-"+i).open({identity:"suite",source:"1. Add import\n2. Verify restart"});
    ledger.ingest(pair("tests","exec_command",{cmd},"Process exited with code 0\nOutput:\nRan 31 tests in 2.953s\nOK\nEXIT="+code),item=>item.output,()=>false);
    assert.equal(!!ledger.state.observed,ok);
  }
  for(const [i,n,status,ok] of [[1,30,"OK",true],[2,0,"OK",false],[3,2,"OK (skipped=2)",false],[4,2,"FAILED (failures=1)",false]]){
    const ledger=new TaskLedger(root,"unittest-"+i).open({identity:"suite",source:"1. Add import\n2. Verify restart"});
    ledger.ingest(pair("tests","exec_command",{cmd:"python -m unittest discover -s tests"},
      "Process exited with code 0\nOutput:\nRan "+n+" tests in 0.612s\n\n"+status),item=>item.output,()=>false);
    assert.equal(!!ledger.state.observed,ok);
  }
});

test("resume does not create requirements and logged results require a passing score and exit",()=>{
  const spec={identity:"id",source:"1. Добавь фильтры\n2. Проверь загрузку"};
  const count=new TaskLedger(root,"resume-only").open(spec).state.items.length;
  const next=new TaskLedger(root,"resume-only").open({...spec,updates:["Продолжай с места остановки. Добавь поиск."]});
  assert.equal(next.state.items.length,count+1);
  assert.match(JSON.stringify(next.state.items.at(-1)),/Добавь поиск/);
  for(const [exit,passed,ok] of [[0,35,true],[1,35,false],[0,33,false]]){
    const ledger=new TaskLedger(root,"report-"+exit+"-"+passed).open(spec);
    ledger.ingest(pair("run","exec_command",{cmd:'$env:XYZ="a"; python check.py *> check.log; Write-Host "EXIT=$LASTEXITCODE"; Get-Content check.log'},
      "Process exited with code 0\nOutput:\nEXIT="+exit+"\nИТОГ: "+passed+"/35"),item=>item.output,()=>false);
    assert.equal(!!ledger.state.observed,ok);
  }
});

test("total helper budget and process evidence survive truncation, replay and restart",()=>{
  const api=load();
  for(const [key,limit,extra] of [["total","ровно 2 субагента за задачу",false],["parallel","не более 2 субагентов одновременно",true]]){
    const input=[user("Исправь экспорт. Используй "+limit+".\n1. Добавь json\n2. Добавь csv\n3. Проверь импорт"),...edit("start")];
    for (const id of ["one","two"]) input.push(...pair("spawn-"+id,"spawn_agent",{message:"Проверь код"},{agent_id:id}),
      ...pair("close-"+id,"close_agent",{target:id},{previous_status:{completed:"Reviewed"}}));
    input.push(...pair("plan-mid","mcp__task_plan__update_plan",{plan:[{step:"Проверка",status:"completed"}]},"All steps marked complete"));
    for(let i=0;i<36;i++)input.push(...edit("change"+i));
    input.push(...pair("browser","exec_command",{cmd:'python tests/browser_check.py > check.log; Write-Host "EXIT=$LASTEXITCODE"; Select-String -Path check.log -Pattern passed'},
      "Process exited with code 0\nOutput:\nEXIT=0\ncheck.log:27:passed: 25, failed: 0"));
    for(const instance of [api,load()]){
      const {ledger,call}=send(instance,make(input,"cap-"+key),"Готово. Реальных блокеров не осталось.");
      assert.equal(ledger.state.helperIds.length,2);
      assert.equal(ledger.state.observed,true);
      assert.match(ledger.audit(),/spawn_agent=2, close_agent=2, task_plan.update_plan accepted/);
      assert.equal(call?.name==="spawn_agent",extra);
    }
  }
});

test("installer authorization, stale reviewer results and failed post-review tests",()=>{
  const api=load();
  const request=user("Исправь экспорт.\n1. Добавь json\n2. Добавь csv\n3. Проверь импорт");
  const input=[request,...edit("initial")];
  const body=items=>({...make(items,"installed"),instructions:"Use at most one subagent for a bounded independent review when requested or when a second opinion materially helps."});
  const first=send(api,body(input));
  assert.equal(first.call?.name,"spawn_agent");
  const review=first.ledger.pending().map(r=>r.id+" PASS verified by test and inspection").join("\n");
  const spawn=(call,id)=>[call,{type:"function_call_output",call_id:call.call_id,output:JSON.stringify({agent_id:id})}];
  const close=id=>pair("close-"+id,"close_agent",{target:id},{previous_status:{completed:review}});
  const revised=[...input,...spawn(first.call,"alpha"),...edit("during"),...close("alpha")];
  const next=send(api,body(revised));
  assert.equal(next.call?.name,"spawn_agent");
  assert.ok(next.ledger.pending().length>0);
  const failed=send(api,body([...revised,...spawn(next.call,"beta"),...close("beta"),...pair("oops","exec_command",{cmd:"node --test"},"Process exited with code 1\nFAIL regression")]));
  assert.equal(failed.tr.continuationReason,"delivery-review");
  assert.match(failed.tr.deliveryGaps.join(" "),/tests failed/);
});

test("keep clauses, numbers and arguments intact while splitting independent instructions",()=>{
  const {extract}=require("../task_ledger");
  for (const text of ["В USAGE.md ещё укажи явно, что регистр SKU имеет значение.","Mention in USAGE.md, that SKU is case-sensitive.","Use sum(a, b), e.g. 3, 5","Укажи значения 1, 2, 3.","Сохрани «имя, добавь суффикс внутри кавычек»"]) {
    assert.deepEqual(extract(text),[text]);
  }
  assert.equal(extract("Исправь импорт, добавь экспорт, проверь сборку").length,3);
  assert.equal(extract("Fix import, add export, test output").length,3);
});
test("review includes ordered tool evidence after restart without leaking commands or trusting a plan",()=>{
  const spec={identity:"chron",source:"Сделай total и list",home:root};
  const ledger=new TaskLedger(root,"evidence").open(spec);
  const a=edit("seq");
  a[0].arguments=JSON.stringify({input:"*** Begin Patch\n*** Update File: C:/personal/private/app.js\n@@\n+function total(rows){return 'PRIVATE'}\n+function list(rows){return 0}\n*** End Patch"});
  ledger.ingest([...plan,...pair("doing","update_plan",{plan:[{status:"in_progress",step:"Сделать total SECRET_WORD"}]},"Plan updated"),...a,...pair("bad","exec_command",{cmd:"node stolen.js"},"Exit code: 1"),
    ...pair("cmd","exec_command",{cmd:"node batch.js 1",max_output_tokens:10000},"Process exited with code 0\nPRIVATE"),
    ...pair("more","exec_command",{cmd:"echo secretPassword"},"Exit code: 0\nPRIVATE")],x=>x.output,x=>x.includes("code: 1"));
  const audit=new TaskLedger(root,"evidence").open(spec).audit();
  assert.match(audit,/intent only\): total/);
  assert.match(audit,/app\.js.*total.*list[\s\S]*node batch\.js 1.*10000/);
  assert.doesNotMatch(audit,/personal|PRIVATE|SECRET_WORD|secretPassword|stolen|Only one small piece/);
});
test("protected reviewer waits for its own result, survives timeout and cannot self-certify on early close",()=>{
  const api=load();
  const native=tools.map(t=>t.name!=="wait_agent"?t:{...t,parameters:{type:"object",properties:{targets:{type:"array"},timeout_ms:{type:"integer"}},required:["targets"]}});
  const body=input=>({...make(input,"protected"),tools:native});
  const input=[user("Реализуй изменения\n1. Добавь экспорт\n2. Добавь импорт\n3. Проверь ошибки"),...edit("start"),...pair("ok","exec_command",{cmd:"node --test"},"Exit code: 0")];
  const first=send(api,body(input));
  const pending=[...input,first.call,{type:"function_call_output",call_id:first.call.call_id,output:'{"agent_id":"critic"}'}];
  const check=(input,overrides={})=>{
    const b={...body(input),...overrides};
    api.trackRequirements(b);
    const prepared=api.prepareRequest(b);
    api.ledgerPolicy(b,prepared.body);
    return api.ledgerWait(b,prepared.maps);
  };
  const wait=check(pending);
  assert.equal(wait.name,"wait_agent");
  assert.deepEqual(JSON.parse(wait.arguments).targets,["critic"]);
  assert.ok(!check(pending,{tool_choice:"none"}));
  assert.ok(!check([...pending,user("Стоп")]));
  assert.ok(!check([...pending,user("Create a handoff summary for another LLM")]));
  for (const stream of [false,true]) {
    let output="";
    api.sendLedgerWait({writeHead:()=>{},end:x=>{output+=x}},stream,wait);
    if (!stream) assert.equal(JSON.parse(output).output[0].call_id,wait.call_id);
    else {
      const events=output.split("\n\n").filter(x=>x.startsWith("data: {")).map(x=>JSON.parse(x.slice(6)));
      assert.equal(events.at(-1).response.output[0].name,"wait_agent");
      assert.equal(events.filter(x=>x.type==="response.output_item.done").length,1);
    }
  }
  const timed=[...pending,...pair("timeout","wait_agent",{targets:["critic"]},{timed_out:true,status:{}})];
  assert.ok(check(timed));
  assert.ok(check([...timed,...pair("alien","wait_agent",{targets:["other"]},{status:{other:{completed:"R1 PASS unrelated"}}})]));
  const closed=send(api,body([...timed,...pair("early","close_agent",{target:"critic"},{previous_status:"running"})]),first.ledger.state.items.map(x=>x.id+" PASS locally checked").join("\n"));
  assert.ok(closed.ledger.pending().length);
  assert.ok(closed.call || closed.tr.deliveryGaps.length);
});

test("duplicated IDs never certify work and trigger only one fresh independent audit",()=>{
  const api=load();
  const body=input=>make(input,"format");
  const input=[user("Реализуй изменения\n1. Добавь экспорт\n2. Добавь импорт\n3. Проверь ошибки"),...edit("start")];
  const first=send(api,body(input));
  const result=(call,id)=>[call,{type:"function_call_output",call_id:call.call_id,output:JSON.stringify({agent_id:id})},
    ...pair(id,"close_agent",{target:id},{previous_status:{completed:"R1 PASS checked export\nR1 PASS checked import"}})];
  const next=[...input,...result(first.call,"alpha")];
  const retry=send(api,body(next));
  assert.equal(retry.ledger.pending().length,first.ledger.state.items.length);
  assert.match(JSON.parse(retry.call.arguments).message,/R1, R2, R3/);
  const end=send(api,body([...next,...result(retry.call,"beta")]));
  assert.ok(!end.call);
  assert.equal(end.tr.continuationReason,"delivery-review");
});

test("stable reviewer catalog prevents duplicate calls while allowing a fresh task",()=>{
  const api=load();
  const body=input=>make(input,"replay");
  const input=[user("Реализуй изменения\n1. Добавь экспорт\n2. Добавь импорт\n3. Проверь ошибки"),...edit("start")];
  const {call,ledger}=send(api,body(input));
  const pending=[...input,call,{type:"function_call_output",call_id:call.call_id,output:'{"agent_id":"critic"}'}];
  const prepare=items=>{
    const b=body(items);
    api.trackRequirements(b);
    const prepared=api.prepareRequest(b);
    const finish=api.captureTurnSuffixes(prepared.body,b);
    api.ledgerPolicy(b,prepared.body);
    finish();
    return {...prepared.body,source:b,maps:prepared.maps};
  };
  const reviewing=prepare(pending);
  assert.ok(reviewing.tools.some(t=>t.name==="spawn_agent"));
  assert.ok(reviewing.tools.some(t=>t.name==="exec_command"));
  assert.ok(reviewing.tools.some(t=>t.name==="close_agent"));
  assert.doesNotMatch(JSON.stringify(reviewing.input),/Independently compare actual files/);
  const completed=ledger.pending().map(r=>r.id+" PASS verified by tests").join("\n");
  const done=[...pending,...pair("done","close_agent",{target:"critic"},{previous_status:{completed}})];
  const completedBody=prepare(done);
  const fresh=prepare([...done,user("Исправь другую программу")]);
  assert.deepEqual(completedBody.tools,fresh.tools);
  assert.equal(completedBody.instructions,fresh.instructions);
  assert.deepEqual(fresh.input.slice(0,reviewing.input.length),reviewing.input);
  assert.doesNotMatch(JSON.stringify(fresh.input),/Independently compare actual files/);
  const item={type:"function_call",id:"fc_x",call_id:"call_x",name:"spawn_agent",arguments:"{}"};
  assert.equal(api.duplicateReviewer(item,fresh.source),false);
  for (const active of [reviewing,completedBody]) {
    assert.ok(api.duplicateReviewer(item,active.source));
    const tr=new api.SseTranslator(active.maps,{completionSource:active.source,allowAutoContinue:true});
    for (const evt of [{type:"response.output_item.added",item},{type:"response.function_call_arguments.delta",item_id:item.id,delta:"{}"},
      {type:"response.output_item.done",item},{type:"response.completed",response:{status:"completed",output:[item]}}])
      assert.deepEqual(tr.translate("data: "+JSON.stringify(evt)),[]);
    assert.equal(tr.continuationReason,"duplicate-review");
  }
});

test("real user anchors keep their guidance across tool screenshots and later turns only in the same thread",()=>{
  const api=load();
  const prepare=(input,thread,note)=>{
    const source=make(input,thread);
    const {body}=api.prepareRequest(source);
    const finish=api.captureTurnSuffixes(body,source);
    if (note) api.taskAdvice(body,note);
    finish();
    return body;
  };
  const start=[user("Inspect the view")];
  const before=prepare(start,"frame","earlier hint");
  const photo=pair("photo","take_screenshot",{},"");
  photo[1].output=[{type:"input_image",image_url:"data:image/png;base64,AAAA"}];
  const during=prepare([...start,...photo],"frame","earlier hint");
  assert.deepEqual(during.input[0],before.input[0]);
  assert.equal(during.input.at(-1).content.at(-1).type,"input_image");
  assert.equal((JSON.stringify(during.input).match(/earlier hint/g)||[]).length,1);
  const after=prepare([...start,...photo,user("New task")],"frame","next hint");
  assert.deepEqual(after.input.slice(0,-1),during.input);
  assert.match(JSON.stringify(after.input.at(-1)),/next hint/);
  assert.equal(after.instructions,before.instructions);
  assert.doesNotMatch(JSON.stringify(prepare(start,"other").input),/earlier hint/);
  assert.doesNotMatch(JSON.stringify(prepare([user("Changed")],"frame").input),/earlier hint/);
});

test("partial hint replay keeps prior task text but never reuses guidance for a changed result",()=>{
  const api=load();
  for (const array of [false,true]) {
    const render=(next,result)=>{
      const body=make([user(array?[{type:"input_text",text:"A"}]:"A"),...pair("a","exec_command",{},result)],"partial-"+array);
      if (next) body.input.push(user("B"));
      const finish=api.captureTurnSuffixes(body,body);
      const first=body.input[0];
      for (const text of next?["prompt"]:["journal","prompt","register"]) {
        if (array) first.content.push({type:"input_text",text});
        else first.content+=text;
      }
      if (!next) api.taskAdvice(body,"first hint");
      finish();
      return body.input;
    };
    const original=render(false,"old");
    assert.deepEqual(render(true,"old").slice(0,-1),original);
    assert.equal(render(true,"changed")[2].output,"changed");
  }
});

test("resume, tools and new turns extend prior prompts without rewriting the task",()=>{
  const api=load();
  const stop=user("<turn_aborted>\nThe user interrupted the previous turn on purpose.\n</turn_aborted>");
  const status={role:"developer",content:"<command_sessions>none</command_sessions>"};
  const start=[user("Implement A, verify B"),...pair("a","exec_command",{cmd:"check A"},"done"),stop,status];
  const ask={type:"function",name:"request_user_input",description:"Ask a question",parameters:{type:"object",properties:{}}};
  const render=(input,thread="resume",note="",choice)=>{
    const raw={...make(input,thread),tools:[...tools,ask],tool_choice:choice};
    const p=api.prepareRequest(raw);
    const finish=api.captureTurnSuffixes(p.body,raw);
    const ref=p.body.input.findLast(x=>x.role==="user" && !JSON.stringify(x.content).includes("<turn_aborted>"));
    if (Array.isArray(ref.content)) ref.content.push({type:"input_text",text:"task register"});
    else ref.content+="task register";
    if (note) p.body.input.push({type:"message",role:"developer",content:note});
    finish();
    return p;
  };
  const first=render(start);
  assert.ok(first.silentResumeStart);
  const continued=[...start,...pair("b","exec_command",{cmd:"check B"},"result")];
  const second=render(continued,"resume","Review open issues");
  assert.equal(second.silentResumeStart,false);
  assert.deepEqual(second.body.tools,first.body.tools);
  assert.deepEqual(second.body.input.slice(0,first.body.input.length),first.body.input);
  const done=[...continued,...edit("change")];
  const third=render(done);
  assert.deepEqual(third.body.input.slice(0,second.body.input.length),second.body.input);
  const fresh=render([...done,user("New task")]);
  assert.deepEqual(fresh.body.input.slice(0,third.body.input.length),third.body.input);
  assert.equal((JSON.stringify(fresh.body.input).match(/возобновлена кнопкой/g)||[]).length,1);
  assert.deepEqual(render(done,"resume","","none").body.tools,first.body.tools);
  for (const p of [render(continued,"other"),render([...start,user("Стоп.")]),render([user("Changed"),...continued.slice(1)])])
    assert.doesNotMatch(JSON.stringify(p.body.input),/возобновлена кнопкой|Review open issues/);
});

test("late task guidance is appended once and can be superseded without rewriting earlier steps",()=>{
  const api=load();
  for (const array of [false,true]) {
    const render=(count,revision)=>{
      const start=user(array?[{type:"input_text",text:"Task"}]:"Task");
      const items=Array.from({length:count},(_,i)=>pair("c"+i,"exec_command",{cmd:"check "+i},"ok")).flat();
      const raw=make([start,...items],"updates-"+array);
      const {body}=api.prepareRequest(raw);
      const finish=api.captureTurnSuffixes(body,raw);
      if (revision) {
        const text="\n\n[REQUIREMENT REGISTER]\n"+revision;
        if (array) body.input[0].content.push({type:"input_text",text});
        else body.input[0].content+=text;
      }
      finish();
      return body.input;
    };
    let before=render(0,"");
    for (const [i,revision] of ["first version","second version","second version","first version"].entries()) {
      const input=render(i+1,revision);
      assert.deepEqual(input.slice(0,before.length),before);
      assert.equal(JSON.stringify(input.at(-1)).includes(revision),i!==2);
      before=input;
    }
  }
});

test("tool metadata follows its result without moving actual developer constraints",()=>{
  const api=load();
  const block=text=>({type:"input_text",text});
  const dev=(...texts)=>({type:"message",role:"developer",content:texts.map(block)});
  const note="<image_resize_notice>\nImage 1 of 1 in the preceding tool output was resized from 2048x4096 to 1024x2048 pixels.\n</image_resize_notice>";
  const status="<command_sessions>running 123 (in use)</command_sessions>";
  const rule="Do not modify any files.";
  const run=input=>api.prepareRequest(make(input,"tool-meta")).body;
  const start=[user("Inspect the result")];
  const before=run(start);
  for (const [name,kind] of [["view_image","input_image"],["mcp__test__capture","image_url"]]) {
    const tool=pair("screen",name,{},"");
    tool[1].output=[block("preview"),{type:kind,image_url:"data:image/png;base64,AAAA"}];
    const input=[...start,...tool,dev(note,status)];
    const after=run(input);
    assert.equal(after.instructions,before.instructions);
    assert.deepEqual(after.tools,before.tools);
    assert.deepEqual(after.input.slice(0,before.input.length),before.input);
    const result=after.input.find(x=>x.type==="function_call_output");
    for (const text of [note,status]) assert.ok(result.output[0].text.includes(text));
    assert.equal(after.input.at(-1).content.at(-1).type,"input_image");
    const next=run([...input,...pair("check","exec_command",{},"ok")]);
    assert.deepEqual(next.input.slice(0,after.input.length),after.input);
    const mixed=run([...start,...tool,dev(note,rule)]);
    assert.ok(mixed.instructions.includes(rule));
    assert.ok(!mixed.instructions.includes(note));
    assert.ok(run([...start,...tool,dev(note+"\n"+rule)]).instructions.includes(rule));
    assert.ok(run([...start,...tool,{role:"system",content:note}]).instructions.includes(note));
    assert.ok(run([...start,...tool,dev("<policy_notice>"+rule+"</policy_notice>")]).instructions.includes(rule));
    const localized="<image_resize_notice>Размер изменён с 900 × 2400 до 450 × 1200.</image_resize_notice>";
    const translated=run([...start,...tool,dev(localized)]);
    assert.equal(translated.instructions,before.instructions);
    assert.ok(translated.input.find(x=>x.type==="function_call_output").output[0].text.includes(localized));
  }
  assert.ok(run([...start,dev(note)]).instructions.includes(note));
  assert.ok(run([...start,...pair("t","exec_command",{},"ok"),dev(note)]).instructions.includes(note));
});

test("retry guidance stays on the wire only with its matching branch, tool call and result",()=>{
  const api=load();
  const wire=(input,thread="test")=>api.retryWireBody({input},make(input,thread));
  const start=[user("Verify output")];
  const tail=[{type:"message",role:"assistant",content:"Проверю."},user("[SYSTEM: Verify now.]")];
  const first=pair("call1","exec_command",{cmd:"check"},"ok");
  const second=pair("call2","exec_command",{cmd:"verify"},"ok");
  const raw=[...start,{type:"reasoning"},...first];
  const tr=new api.SseTranslator(api.prepareRequest(make(start)).maps,{continuationDepth:1});
  tr.event({type:"response.output_item.done",item:first[0]});
  assert.equal(tr.retryCallId,"call1");
  api.rememberRetry(wire(start).scope,tr.retryCallId,tail);
  const next=wire(raw);
  const progress=[...start,{type:"reasoning"},{type:"message",role:"assistant",content:"Проверяю."},...first];
  assert.deepEqual(wire(progress).body.input,[...start,...tail,...progress.slice(1)]);
  const image={type:"message",role:"user",content:[{type:"input_image",image_url:"data:image/png;base64,"+"A".repeat(1000000)}]};
  assert.deepEqual(wire([...raw,image]).body.input,[...next.body.input,image]);
  assert.deepEqual(next.body.input,[...start,...tail,...raw.slice(1)]);
  assert.equal(raw.length,4);
  api.rememberRetry(next.scope,"call2",[tail[1]]);
  assert.deepEqual(wire([...raw,...second]).body.input,[...next.body.input,tail[1],...second]);
  for (const input of [[...start,first[0]],[...start,...second],[user("Changed"),...first],[...start,user("Stop"),...first]])
    assert.deepEqual(wire(input).body.input,input);
  assert.deepEqual(wire(raw,"another").body.input,raw);
  const lengthy=[user("Review "+"R".repeat(9300))];
  api.rememberRetry(wire(start,"long-review").scope,"call1",lengthy);
  assert.deepEqual(wire(raw,"long-review").body.input,[...start,...lengthy,...raw.slice(1)]);
  api.rememberRetry(wire(start,"oversize").scope,"call1",[user("R".repeat(25000))]);
  assert.deepEqual(wire(raw,"oversize").body.input,raw);
  api.rememberRetry(wire(start,"chain").scope,"call1",[...tail,...tail]);
  assert.deepEqual(wire(raw,"chain").body.input,[...start,...tail,...tail,...raw.slice(1)]);
  const stages=[...raw];
  const expanded=[...start];
  for(let i=0;i<3;i++){
    const review=[user("R".repeat([11000,12100,3150][i]))];
    const prefix=i?stages:start;
    const step=i?pair("step"+i,"exec_command",{cmd:"check"+i},"ok"):raw.slice(1);
    api.rememberRetry(wire(prefix,"reviews").scope,i?"step"+i:"call1",review);
    if(i) stages.push(...step);
    expanded.push(...review,...step);
    assert.deepEqual(wire(stages,"reviews").body.input,expanded);
  }
  const full=[...stages,user("x".repeat(900000))];
  assert.equal(wire(full,"reviews").body.input.length,full.length);
  assert.deepEqual(wire(raw,"").body.input,raw);
  api.rememberRetry(wire(start).scope,null,tail,"Verified");
  const final=[...start,{type:"message",role:"assistant",content:[{type:"output_text",text:"Verified"}]},user("Next")];
  assert.deepEqual(wire(final).body.input,[...start,...tail,...final.slice(1)]);
  final[1].content[0].text="Changed";
  assert.deepEqual(wire(final).body.input,final);
  assert.deepEqual(wire(raw).body.input,raw);
});

const rootBrief=label=>user("Реализуй "+label+"\n1. Добавь экспорт\n2. Добавь импорт\n3. Проверь ошибки");
const restore=(api,input,thread,dir="project")=>{
  const b={...make(input,thread),instructions:"Use one available subagent before finalizing.\n<cwd>"+dir+"</cwd>"};
  const question=api.trackRequirements(b);
  const prepared=api.prepareRequest(b);
  api.ledgerPolicy(b,prepared.body);
  return {b,question,prepared,ledger:api.ledgers.get(b)};
};
test("resume only an explicit main task in its own project and thread, keep updates through compaction",()=>{
  let api=load();
  const task=rootBrief("отчёты");
  const {ledger}=restore(api,[task,...edit("stored"),user("И ещё добавь CSV")],"alpha");
  const key=ledger.state.key;
  assert.ok(ledger.state.updates.includes("И ещё добавь CSV"));
  const aside=user("Исправь тему оформления.");
  assert.equal(restore(api,[task,aside],"alpha").ledger,undefined);
  assert.equal(restore(api,[task,aside,user("Продолжай")],"alpha").ledger,undefined);
  const resume=user("Закончи моё большое задание до конца!");
  api=load();
  const {b,prepared,ledger:back}=restore(api,[aside,...edit("side"),resume],"alpha");
  assert.equal(back.state.key,key);
  assert.equal(back.state.edits,1);
  assert.match(JSON.stringify(prepared.body.input.at(-1)),/добавь CSV/);
  assert.doesNotMatch(back.audit(),/оформления|Закончи моё/);
  assert.match(api.buildCompactionContinuity(b).task,/отчёты/);
  const cont=api.buildCompactionContinuity(b);
  cont.register={key,outline:back.outline()};
  const summary=api.buildCompactionRecoverySummary(b,cont);
  let handoff=summary;
  for (let i=0;i<3;i++) {
    api=load();
    const next=restore(api,[user(handoff),user("Продолжай")],"alpha");
    assert.equal(next.ledger.state.key,key);
    assert.deepEqual(next.ledger.state.updates,["И ещё добавь CSV"]);
    assert.equal(next.ledger.state.edits,1);
    const cycle=api.buildCompactionContinuity(next.b);
    cycle.register={key,outline:next.ledger.outline()};
    handoff=api.buildCompactionRecoverySummary(next.b,cycle);
    assert.match(handoff,/добавь CSV/);
  }
  for (const [thread,dir] of [["different","project"],["alpha","other"]]) {
    const v=restore(api,[resume],thread,dir);
    assert.ok(!v.ledger);
    assert.doesNotMatch(v.question,/отчёты/);
  }
  for (const text of ["Стоп","Почему не закончил основное задание?","Не продолжай основное задание","Закончи другое дело","Продолжай основное задание по другой игре"]) {
    const v=restore(api,[text].map(user),"alpha");
    assert.ok(!v.ledger && !v.question,text);
  }
  process.env.CODEX_MAIN_TASK_RESTORE="0";
  try { assert.equal(restore(api,[resume],"alpha").ledger,undefined); }
  finally { delete process.env.CODEX_MAIN_TASK_RESTORE; }
});
test("multiple open tasks require a choice, closed tasks stay closed, forged or stale IDs never select another task",()=>{
  const api=load(),thread="choices";
  const a=restore(api,[rootBrief("Библиотеку")],thread).ledger;
  const b=restore(api,[rootBrief("Календарь")],thread).ledger;
  const cmd=user("Finish my original task");
  const request=restore(api,[cmd],thread);
  assert.equal(request.ledger,undefined);
  assert.match(request.question,/Календарь/);
  assert.match(request.question,/Библиотеку/);
  const select=user("Продолжи задачу #"+a.state.key.slice(0,8));
  const resumed=restore(api,[cmd,select],thread).ledger;
  assert.equal(resumed.state.key,a.state.key);
  resumed.finish();
  assert.ok(!resumed.state.finished);
  resumed.assess(resumed.pending().map(r=>r.id+" PASS checked by tests").join("\n"),true);
  assert.equal(resumed.pending().length,resumed.state.items.length);
  resumed.assess(resumed.pending().map((r,i)=>r.id+" PASS check_"+i+".js returns expected values").join("\n"),true);
  resumed.finish();
  assert.ok(!restore(api,[select],thread).ledger);
  assert.ok(!restore(api,[user("Resume task #12345678")],thread).ledger);
  assert.equal(restore(api,[cmd],thread).ledger.state.key,b.state.key);
});
test("old attached task from authoritative checkpoint survives a short Russian resume without treating it as another requirement",()=>{
  const api=load();
  const legacyFile=path.join(path.dirname(file),"legacy.txt");
  fs.writeFileSync(legacyFile,"# Аудит\n## Импорт\nСделай импорт.\n## Экспорт\nПроверь экспорт.");
  const old=make([user(attached(legacyFile))],"old");
  old.instructions+="\n<cwd>project</cwd>";
  const summary=api.buildCompactionRecoverySummary(old,api.buildCompactionContinuity(old));
  const cmd=user("закончи мое большое задание до конца");
  assert.ok(restore(api,[user(summary),cmd],"old").question);
  api.updateCheckpointSummary(api.saveCheckpoint("compaction",{request:old}),summary);
  assert.ok(restore(api,[user(summary),cmd],"other").question);
  assert.ok(restore(api,[user(summary),cmd],"old","other").question);
  const v=restore(api,[user(summary),cmd],"old");
  assert.equal(v.ledger.pending().length,2);
  assert.match(v.ledger.audit(),/Сделай импорт/);
  fs.unlinkSync(legacyFile);
  const again=restore(load(),[user("Продолжай основное задание")],"old");
  assert.equal(again.ledger.state.key,v.ledger.state.key);
  assert.match(again.ledger.audit(),/Проверь экспорт/);
});

test("baseline observations stay with the fix, numbered targets remain independent",()=>{
  for (const [i,source,count] of [
    [1,"В проекте один тест падает. Исправь таймер. Запусти тесты.",2],
    [2,"Two tests are failing. Fix the timer. Verify the result.",2],
    [3,"1. One test fails.\n2. Fix the timer.\n3. Run tests.",3],
    [4,"Один тест должен падать. Исправь отчёт. Запусти тесты.",3]
  ]){
    const l=new TaskLedger(root,"baseline-"+i).open({identity:"task",source});
    assert.equal(l.state.items.length,count);
    if(count===2) assert.ok(l.state.items[0].body.includes(source.split(". ")[1]));
  }
});

test("explicit solo wording also excludes automatic review on a fresh task",()=>{
  const api=load();
  for(const [i,text] of ["Работай только здесь, без помощников, сети и git.","Без сети и делегирования.","Work without helpers or git.","No delegation."].entries()){
    const {ledger}=restore(api,[user("Исправь таймер. "+text+"\n1. Проверь переход\n2. Исправь остаток\n3. Запусти тесты")],"solo-"+i);
    assert.ok(!ledger.spawn);
    assert.ok(!ledger.state.reviewRequired);
  }
  assert.ok(restore(api,[user("Исправь таймер. No helper functions.\n1. Проверь переход\n2. Исправь остаток\n3. Запусти тесты")],"helper-fns").ledger.spawn);
});

test("restored amendments survive a restart and suppress delegation, retries stay bounded per request",()=>{
  const api=load(),thread="amend";
  const task=rootBrief("Логи");
  const a=restore(api,[task,user("И ещё без субагентов")],thread).ledger;
  a.state.attempts=2;
  a.dirty=true;
  a.save();
  const cmd=user("Продолжи основное задание, и ещё добавь JSON");
  const original=structuredClone(cmd);
  const x=restore(api,[cmd],thread);
  assert.deepEqual(cmd,original);
  assert.equal(x.ledger.state.attempts,0);
  assert.ok(!x.ledger.spawn);
  assert.match(x.ledger.audit(),/и ещё добавь JSON/);
  assert.match(api.buildCompactionContinuity(x.b).task,/без субагентов/);
  x.ledger.state.attempts=1;
  x.ledger.dirty=true;
  x.ledger.save();
  const y=restore(api,[cmd,...pair("read","exec_command",{cmd:"ls"},"Exit code: 0")],thread);
  assert.equal(y.ledger.state.attempts,1);
  assert.equal(y.ledger.state.updates.length,2);
  assert.equal(restore(api,[cmd,...edit("change")],thread).ledger.state.attempts,0);
  assert.equal(y.ledger.resume.outline,x.ledger.resume.outline);
  const z=restore(load(),[user("Resume the main task")],thread);
  assert.ok(!z.ledger.spawn);
  assert.deepEqual(z.ledger.state.updates,y.ledger.state.updates);
  assert.equal(restore(api,[cmd,user("Стоп")],thread).ledger,undefined);
  assert.equal(restore(api,[cmd,user("Реализуй отдельный виджет")],thread).ledger,undefined);
});
test("no implicit global fallback or revival on missing or corrupt task records",()=>{
  const api=load(),thread="broken";
  const task=rootBrief("Закрытые данные"),cmd=user("Вернись к основной задаче");
  const a=restore(api,[task],thread).ledger;
  assert.ok(api.trackRequirements(make([cmd],thread)));
  fs.writeFileSync(a.file,"{");
  const v=restore(api,[cmd],thread);
  assert.ok(v.question && !v.ledger);
  assert.doesNotMatch(v.question,/Закрытые данные/);
  assert.equal(fs.readFileSync(a.file,"utf8"),"{");
});

test("plain requests preserve shared verbs, constraints, arguments and independent outcomes",()=>{
  const {extract}=require("../task_ledger");
  const parts=extract("Найди подходящий инструмент, при этом замысел оставляем прежним, но визуал и звуки надо полностью переделать, причём тестировать надо подробно, обязательно используй доступные инструменты");
  assert.equal(parts.length,6);
  assert.match(parts[2],/визуал надо полностью переделать/);
  assert.match(parts[3],/звуки надо полностью переделать/);
  assert.deepEqual(extract("Completely replace storage and rendering, verify all routes"),["Completely replace storage","Completely replace rendering","verify all routes"]);
  assert.deepEqual(extract("Исправь sum(a, b), добавь экспорт, проверь «метод, добавь поле»"),["Исправь sum(a, b)","добавь экспорт","проверь «метод, добавь поле»"]);
  for (const str of ["Сохрани логин и пароль","Do not replace storage and rendering","Не меняй дизайн и музыку","Keep files and tests"]) assert.deepEqual(extract(str),[str]);
});

test("reject blanket success, invalidated checks, superficial changes and unverified runtime sources",()=>{
  const spec={identity:"resources",source:"Completely replace storage and rendering, verify all routes",home:root};
  const reload=()=>new TaskLedger(root,"resources").open(spec);
  const review="R1 PASS old provider -> new driver, test lookup.js returns rows from source.db\nR2 PASS placeholders -> live charts and grids, compare.js matched two views\nR3 PASS routes.test.js checks both endpoints";
  const l=reload();
  assert.deepEqual(l.missingProbes(),["R1"]);
  assert.match(l.audit(),/Completely replace storage and rendering/);
  const ingest=(ledger,turn)=>ledger.ingest(turn,x=>x.output,x=>x.includes("code 1"));
  const receipt=(id,actual="primary",fallback=false,exit=0,cmd="node verify.js")=>pair(id,"exec_command",{cmd},"Process exited with code "+exit+"\n"+JSON.stringify({id:"R1",expected:"primary",actual,fallback}));
  ingest(l,[...edit("start"),...receipt("echo","primary",false,0,"echo proof"),...receipt("failed","primary",false,1),...receipt("wrong","other"),...receipt("inactive","primary",true)]);
  l.assess(review,true);
  assert.deepEqual(l.pending().map(x=>x.id),["R1"]);
  ingest(l,receipt("fixed"));
  const after=reload();
  assert.deepEqual(after.missingProbes(),[]);
  after.assess(review.replace("placeholders -> live charts and grids","changed two colors"),true);
  assert.deepEqual(after.pending().map(x=>x.id),["R2"]);
  after.assess(review,true);
  assert.equal(after.pending().length,0);
  ingest(after,receipt("regression","primary",true));
  assert.deepEqual(after.missingProbes(),["R1"]);
  ingest(after,[...receipt("again"),...edit("new")]);
  assert.deepEqual(reload().missingProbes(),["R1"]);
  assert.equal(after.pending().length,3);
  after.assess("R1 PASS all done\nR2 PASS only a cosmetic change\nR3 PASS verified by tests",true);
  assert.equal(after.pending().length,3);
});

test("missing runtime evidence goes to review, actual observations survive handoff",()=>{
  const api=load();
  const task=user("Полностью замени источник данных, добавь отчёт, проверь выгрузку");
  const input=[task,...edit("change"),...pair("build","exec_command",{cmd:"npm run build"},"Process exited with code 0\nbuilt")];
  const fail=send(api,make(input,"source-gate"),'R1 PASS old -> new data.json {"id":"R1","expected":"x","actual":"x","fallback":false}');
  assert.ok(fail.ledger);
  assert.equal(fail.call?.name,"spawn_agent");
  assert.match(JSON.parse(fail.call.arguments).message,/missing real consumer checks for R1/);
  assert.ok(fail.ledger.pending().length);
  const observed=pair("observe","run_js",{code:"return test()"},'{"id":"R1","expected":"live.csv","actual":"live.csv","fallback":false}');
  const ok=send(api,make([...input,...observed],"source-gate"));
  assert.equal(ok.call?.name,"spawn_agent");
  assert.match(JSON.parse(ok.call.arguments).message,/identity checks passed for: R1/);
  const cont=api.buildCompactionContinuity(make(input));
  cont.register={key:ok.ledger.state.key,outline:ok.ledger.outline()};
  const summary=api.buildCompactionRecoverySummary(make(input),cont);
  assert.doesNotMatch(summary,/^- REQUIREMENTS: R/m);
  const resumed=restore(load(),[user(summary),user("Продолжай")],"source-gate","global");
  assert.deepEqual(resumed.ledger.missingProbes(),[]);
  const solo=new TaskLedger(root,"skip").open({identity:"skip",source:"Замени провайдер, без запуска",home:root});
  assert.deepEqual(solo.missingProbes(),[]);
});

test("full replacements need a direct check, separate primary and intentional fallback, no fabricated output",()=>{
  const ledger=new TaskLedger(root,"scope").open({identity:"scope",source:"Полностью замени музыку, сохрани резерв при отсутствии файла, проверь все варианты",home:root});
  const run=(turn)=>ledger.ingest(turn,x=>x.output,x=>x.includes("code 1"));
  const value={id:"R1",expected:"all-four",actual:"all-four",fallback:false};
  const receipt=JSON.stringify(value);
  run([...edit("patch"),...pair("build","exec_command",{cmd:"npm run build"},"Process exited with code 0\nbuilt"),
    ...pair("fake","exec_command",{cmd:"node -e 'console.log("+receipt+")'"},"Process exited with code 0\n"+receipt)]);
  assert.ok(ledger.needsObservation());
  assert.deepEqual(ledger.missingProbes(),["R1"]);
  run(pair("no","run_js",{code:"return check()"},receipt+"\n"+JSON.stringify({...value,fallback:true})));
  assert.deepEqual(ledger.missingProbes(),["R1"]);
  run(pair("ok","run_js",{code:"return check()"},JSON.stringify(value,null,2)+"\n"+JSON.stringify({...value,id:"R2",fallback:true})));
  assert.deepEqual(ledger.missingProbes(),[]);
  assert.equal(ledger.state.items[1].probe,undefined);
  ledger.assess('R1 PASS до патча резерв, после патча верные данные в check.js {"id":"R1","expected":"a","actual":"b","fallback":false}',true);
  assert.match(ledger.state.items[0].evidence,/conflicting/);
  ledger.assess("R1 PASS до патча резерв, после патча все четыре записи в check.js загружаются напрямую",true);
  assert.equal(ledger.state.items[0].status,"verified");
  assert.match(ledger.audit(),/runtime R1 source matched/);
  assert.doesNotMatch(ledger.audit(),/all-four/);
  assert.ok(!ledger.needsObservation());
  run(edit("patch2"));
  assert.ok(ledger.needsObservation());
  const script='$f="check.js"\nnode $f\nWrite-Output "exit=$LASTEXITCODE"';
  run(pair("failedScript","exec_command",{cmd:script},"Process exited with code 0\n"+receipt+"\nexit=1"));
  assert.deepEqual(ledger.missingProbes(),["R1"]);
  run(pair("script","exec_command",{cmd:script},"Process exited with code 0\n"+receipt+"\nexit=0"));
  assert.deepEqual(ledger.missingProbes(),[]);
});

test("do not accept duplicate or generic evidence for unrelated work, include review findings on retry",()=>{
  const ledger=new TaskLedger(root,"distinct").open({identity:"distinct",source:"Fix exporter, add import, test roundtrip",home:root});
  ledger.assess("R1 PASS export.js returns 7 rows\nR2 PASS export.js returns 7 rows\nR3 PASS verified by tests",true);
  assert.equal(ledger.pending().length,3);
  assert.match(ledger.audit(),/Identical evidence/);
  ledger.assess("R1 PASS export.js returns 7 rows\nR2 PASS importer.js accepts 7 rows\nR3 PASS roundtrip.test.js compares all fields",true);
  assert.equal(ledger.pending().length,0);
});

test("a successful build and unrelated tests cannot certify a full visual replacement",()=>{
  const api=load();
  const input=[user("Полностью переделай визуал, добавь настройки, проверь результат"),...edit("style"),
    ...pair("tests","exec_command",{cmd:"node --test"},"Process exited with code 0\n1 passed")];
  const rejected=send(api,make(input,"visual-check"));
  assert.equal(rejected.call?.name,"spawn_agent");
  assert.match(JSON.parse(rejected.call.arguments).message,/comparison for visual/);
  assert.ok(rejected.ledger.pending().length);
  const proof=pair("view","take_screenshot",{},"saved image");
  assert.equal(send(api,make([...input,...proof],"visual-check")).call?.name,"spawn_agent");
});

test("marked test scripts preserve individual exit codes and unrelated failures",()=>{
  const {completionProof}=load();
  const batch=(key,first,second)=>pair(key,"exec_command",{cmd:'node test.js; echo "test_exit=$LASTEXITCODE"; node smoke.js; echo "smoke_exit=$LASTEXITCODE"; git status --short'},
    "Process exited with code 0\ntest_exit="+first+"\nsmoke_exit="+second+"\n?? smoke.js");
  for (const fail of [batch("a",1,0),batch("b",0,1)]) {
    assert.ok(completionProof(fail).includes("failed-tests"));
    assert.deepEqual(completionProof([...fail,...batch("c",0,0)]),["tests"]);
  }
  const other=pair("d","exec_command",{cmd:"node --test different.test.js"},"Process exited with code 1");
  assert.ok(completionProof([...other,...batch("e",0,0)]).includes("failed-tests"));
});

test("numbered briefs preserve all subitems without turning process constraints into runtime probes",()=>{
  const intro="Сохрани формат и все ограничения.";
  const parts=[intro,"1. Данные\n\nПолностью замени провайдер.\n- Сохрани формат.\n- Проверь экспорт.",
    "2. Проверки\n\nЗапусти тесты.\n- Проверь ошибки.\n- Проверь пустой ввод.",
    "3. Завершение\n\nНе завершай работу после подключения моделей.\nНе ограничивайся отчётом."];
  const source=parts.join("\n\n");
  const l=new TaskLedger(root,"numbered").open({identity:"numbered",source,home:root});
  assert.deepEqual(l.state.items.map(i=>i.body),parts);
  assert.deepEqual(l.missingProbes(),["R2"]);
  assert.ok(parts.every(part=>l.audit().includes(part)));
});

test("descriptive observations need independent evidence, explicit runtime failures override optimistic reviews",()=>{
  const l=new TaskLedger(root,"descriptive").open({identity:"data",source:"Полностью замени источник данных",home:root});
  const run=(id,actual,fallback)=>l.ingest(pair(id,"run_js",{code:"return test()"}, {id:"R1",expected:"primary",actual,fallback}),x=>x.output,()=>false);
  const proof="R1 PASS consumer.test.js returns all 4 records from primary.csv with fallback disabled";
  run("desc","primary loaded 4 records",false);
  assert.equal(l.state.items[0].probe,undefined);
  assert.equal(l.pending().length,1);
  l.assess(proof,true);
  assert.equal(l.pending().length,0);
  run("failure","default",true);
  l.assess(proof,true);
  assert.equal(l.pending().length,1);
  assert.match(l.pending()[0].evidence,/failed/);
  run("repair","primary",false);
  l.assess(proof,true);
  assert.equal(l.pending().length,0);
  const patch=(id,file)=>l.ingest(pair(id,"apply_patch",{input:"*** Update File: "+file},"Success. Updated the following files:"),x=>x.output,()=>false);
  patch("docs","docs/usage.md");
  assert.equal(l.pending().length,0);
  assert.equal(l.state.items[0].probe,true);
  patch("code","src/consumer.js");
  assert.equal(l.pending().length,1);
  assert.equal(l.state.items[0].probe,undefined);
});

test("retries renew on verified progress, not repeated patches or recycled review findings",()=>{
  const api=load(),b=make([],"adaptive");
  const source=Array.from({length:10},(_,i)=>(i+1)+". Module "+i+"\n- Test behavior "+i).join("\n\n");
  const l=new TaskLedger(root,"adaptive").open({identity:"adaptive",source,home:root});
  api.ledgers.set(b,l);
  const gap="ledger open: R1,R2,R3";
  const retry=()=>api.allowLedgerRetry(b,{gap});
  for(let i=0;i<3;i++) {
    assert.ok(retry());
    l.change(["docs/note.md"]);
  }
  assert.ok(!retry());
  l.assess("R1 PASS first.js returns 9 rows\nR2 OPEN missing error handling in parse.js",true);
  assert.ok(retry());
  assert.equal(l.state.idleReviews,0);
  assert.equal(l.state.formatIssue,false);
  assert.doesNotMatch(l.audit(),/Required output IDs in order, exactly once each: R1,/);
  l.assess("R2 OPEN missing error handling in parse.js",true);
  assert.equal(l.state.idleReviews,1);
  assert.equal(l.state.nudges,1);
  const report=api.deliveryReport("Готово",b,[gap]);
  assert.match(report,/R2.*Module 1/);
  assert.match(report,/parse\.js/);
  assert.doesNotMatch(report,/Готово|R3|R4/);
  l.assess("R2 PASS parser.test.js rejects invalid inputs",true);
  assert.equal(l.state.nudges,0);
  assert.equal(l.state.idleReviews,0);
  l.state.missing=true;
  assert.ok(!retry());
});

test("an explicit resume renews retries once, replaying the same request does not",()=>{
  const api=load();
  const task=user("Исправь экспорт, добавь импорт, проверь результат");
  const input=[task,...edit("resume-ed")];
  const thread="retry-resume";
  function track(input) {
    const b=make(input,thread);
    api.trackRequirements(b);
    return api.ledgers.get(b);
  }
  const block=l=>{
    l.state.nudges=l.state.idleReviews=4;
    l.dirty=true;
    l.save();
  };
  const initial=track(input);
  block(initial);
  const resumed=[...input,user("Продолжай")];
  const next=track(resumed);
  assert.equal(next.state.key,initial.state.key);
  assert.equal(next.state.idleReviews,0);
  assert.equal(next.state.nudges,0);
  block(next);
  assert.equal(track([...resumed,...edit("new-ed")]).state.nudges,4);
});

test("after stalled reviews an actual repair with a fresh check earns one more review",()=>{
  const api=load();
  const task=user("Исправь экспорт, добавь импорт, проверь результат");
  const input=[task,...edit("revision-a")];
  const b=make(input,"last-check");
  api.trackRequirements(b);
  const l=api.ledgers.get(b);
  l.state.idleReviews=2;
  l.state.reviewRevision=l.state.revision;
  l.state.hadObservation=true;
  l.dirty=true;
  l.save();
  const changed=[...input,...edit("revision-b")];
  assert.ok(!send(api,make(changed,"last-check")).call);
  const final=[...changed,...pair("after-fix","run_js",{code:"return test()"},"3 successful round trips")];
  assert.equal(send(api,make(final,"last-check")).call?.name,"spawn_agent");
  const retry=make(final,"last-check");
  api.trackRequirements(retry);
  const after=api.ledgers.get(retry);
  after.assess("R1 OPEN export.js still drops leading zeroes",true);
  after.save();
  assert.ok(!send(api,make(final,"last-check")).call);
});

const lifecycle=(name,key="target",type="string",brief=rootBrief("отчёты"))=>{
  const api=load();
  const native={type:"namespace",name:"multi_agent_v1",tools:[
    tools[1],{type:"function",name:"wait_agent",parameters:{type:"object",properties:{targets:{type:"array"}},required:["targets"]}},
    {type:"function",name:"close_agent",parameters:{type:"object",properties:{[key]:{type}},required:[key]}}
  ]};
  const body=input=>({...make(input,name),tools:[tools[0],native]});
  const input=[brief,...edit("start"),...pair("test","exec_command",{cmd:"node --test"},"Exit code: 0")];
  const first=send(api,body(input));
  const pending=[...input,first.call,{type:"function_call_output",call_id:first.call.call_id,output:'{"agent_id":"critic"}'}];
  const verdict=first.ledger.state.items.map((r,i)=>r.id+(i===1?" OPEN missing parse.js validation":" PASS test"+i+".js returns 42 rows")).join("\n");
  const returned=pair("result","wait_agent",{targets:["critic"]},{status:{critic:{completed:verdict}}});
  function step(input,extra={}) {
    const b={...body(input),...extra};
    api.trackRequirements(b);
    const prepared=api.prepareRequest(b);
    api.ledgerPolicy(b,prepared.body);
    return {action:api.ledgerWait(b,prepared.maps),ledger:api.ledgers.get(b),prepared,b};
  }
  return {api,body,pending,returned,step,verdict};
};

test("review waits scale with remaining work and only fresh activity from the right child extends them",t=>{
  let now=Date.now();
  t.mock.method(Date,"now",()=>now);
  for (const n of [3,19,64]) {
    const brief=user(Array.from({length:n},(_,i)=>(i+1)+". Реализуй проверку модуля "+i).join("\n"));
    const {api,pending,returned,step}=lifecycle("size-"+n,"target","string",brief);
    const start=step(pending);
    assert.equal(start.ledger.pending().length,n);
    assert.equal(start.action.name,"wait_agent");
    const progress=(thread,id,cmd=id)=>api.trackRequirements({client_metadata:{thread_id:thread,turn_id:"child",root_turn_id:"parent"},tools,input:pair(id,"exec_command",{cmd:"node --test "+cmd},"Exit code: 0")});
    const input=[...pending];
    for(let i=1;i<=6;i++) {
      now+=60000;
      input.push(...pair("wait-"+i,"wait_agent",{targets:["critic"]},{timed_out:true,status:{}}));
    }
    assert.equal(step(input).action.name,"wait_agent");
    now+=120000;
    progress("other","first");
    assert.equal(step(input).action?.name,n===3?undefined:"wait_agent");
    progress("critic","read");
    assert.equal(step(input).action.name,"wait_agent");
    now+=21*60000;
    progress("critic","read");
    assert.ok(!step(input).action);
    progress("critic","new-id","read");
    assert.ok(!step(input).action);
    progress("critic","check");
    assert.equal(step(input).action.name,"wait_agent");
    assert.equal(step([...input,...returned]).action.name,"close_agent");
  }
});

test("manual cancellation and background requests take priority over review recovery",()=>{
  const {pending,step}=lifecycle("cancel-review");
  assert.equal(step(pending).action.name,"wait_agent");
  for (const text of ["Стоп","Отмени проверку","Закрой субагента","Не жди","Leave the reviewer in the background","Cancel the review"]) {
    assert.ok(!step([...pending,user(text)]).action);
  }
});

test("an interrupted managed review gets one replacement, survives reload and uses only its new verdict",()=>{
  const {pending,body,step,verdict}=lifecycle("interrupted");
  const closed=[...pending,...pair("early","close_agent",{target:"critic"},{previous_status:"running"})];
  const {ledger}=step(closed);
  assert.ok(ledger.state.incompleteReview);
  delete ledger.state.reviewInterruptions;
  ledger.state.reviewFailed=ledger.dirty=true;
  ledger.save();
  const api=load();
  const retry=send(api,body(closed));
  assert.equal(retry.call?.name,"spawn_agent");
  const started=[...closed,retry.call,{type:"function_call_output",call_id:retry.call.call_id,output:'{"agent_id":"new"}'}];
  assert.ok(!api.completionProof(started).includes("review-failed"));
  const active=step([...started,...pair("late","wait_agent",{targets:["critic"]},{status:{critic:{completed:verdict}}})]);
  assert.deepEqual(JSON.parse(active.action.arguments).targets,["new"]);
  assert.equal(active.ledger.pending().length,ledger.state.items.length);
  const done=step([...started,...pair("accepted","wait_agent",{targets:["new"]},{status:{new:{completed:verdict}}})]);
  assert.equal(done.action.name,"close_agent");
  assert.equal(done.ledger.state.incompleteReview,false);
  assert.deepEqual(done.ledger.pending().map(r=>r.id),["R2"]);
});

test("repeated interruptions require fresh local checks without unlimited respawning",()=>{
  const {api,body,pending,step,verdict}=lifecycle("twice");
  const failed=[...pending,...pair("error","wait_agent",{targets:["critic"]},{status:{critic:{errored:"failed"}}})];
  const release=step(failed);
  assert.equal(release.action.name,"close_agent");
  const closed=[...failed,release.action,{type:"function_call_output",call_id:release.action.call_id,output:'{"previous_status":"shutdown"}'}];
  const retry=send(api,body(closed));
  assert.equal(retry.call?.name,"spawn_agent");
  const twice=[...closed,retry.call,{type:"function_call_output",call_id:retry.call.call_id,output:'{"agent_id":"second"}'},
    ...pair("abort","close_agent",{target:"second"},{previous_status:"running"})];
  const local=send(api,body(twice),verdict);
  assert.ok(!local.call);
  assert.equal(local.ledger.pending().length,release.ledger.state.items.length);
  assert.ok(local.tr.deliveryGaps.length);
  const checked=send(api,body([...twice,...pair("fresh","exec_command",{cmd:"node --test"},"Exit code: 0")]),verdict);
  assert.ok(!checked.call);
  assert.deepEqual(checked.ledger.pending().map(r=>r.id),["R2"]);
  assert.equal(checked.ledger.state.items[0].by,"local");
});

test("only accepted follow-ups to the same reviewer can reopen a verified item",()=>{
  const {step,pending,returned,verdict}=lifecycle("second-opinion");
  const closed=[...pending,...returned,...pair("close","close_agent",{target:"critic"},{previous_status:{completed:verdict}})];
  const message="Продолжи ревью: проверь оставшиеся ID";
  const failed=[...closed,...pair("lost","send_input",{target:"critic",message},"agent not found")];
  assert.equal(step(failed).ledger.state.reviewer,undefined);
  const sent=[...failed,...pair("resume","resume_agent",{id:"critic"},{status:"pending_init"}),...pair("sent","send_input",{target:"critic",message},{submission_id:"ok"})];
  assert.equal(step(sent).ledger.state.reviewer,"critic");
  const report="Прокси не подтвердил завершение работы. Требуют проверки факты.\nR1 OPEN missing payment.js validation\nR2 PASS parser.js returns 25 rows";
  const final=step([...sent,...pair("review","wait_agent",{targets:["critic"]},{status:{critic:{completed:report}}})]);
  assert.equal(final.action?.name,"close_agent");
  assert.deepEqual(final.ledger.pending().map(r=>r.id),["R1","R2"]);
  assert.equal(final.ledger.state.provisionalReview,true);
});

test("a completed reviewer is released through the native tool and only unresolved findings get rechecked",()=>{
  const {api,body,pending,returned,step,verdict}=lifecycle("auto-close");
  const input=[...pending,...returned];
  const {action,ledger}=step(input);
  assert.equal(action.name,"close_agent");
  assert.equal(action.namespace,"multi_agent_v1");
  assert.deepEqual(JSON.parse(action.arguments),{target:"critic"});
  assert.equal(ledger.state.reviewer,"critic");
  assert.deepEqual(ledger.pending().map(x=>x.id),["R2"]);
  for(const stream of [false,true]) {
    let output="";
    api.sendLedgerWait({writeHead:()=>{},end:x=>{output+=x}},stream,action);
    const result=stream?JSON.parse(output.split("\n").find(x=>x.startsWith('data: {"type":"response.completed"')).slice(6)).response:JSON.parse(output);
    assert.deepEqual(result.output,[action]);
  }
  const done=[...input,action,{type:"function_call_output",call_id:action.call_id,output:JSON.stringify({previous_status:{completed:verdict}})}];
  const after=step(done);
  assert.equal(after.action,null);
  assert.equal(after.ledger.state.reviewer,undefined);
  assert.match(JSON.stringify(after.prepared.body.input.at(-1)),/released.*parse\.js/);
  assert.ok(!send(api,body(done)).call);
  const updated=[...done,...pair("fix","apply_patch",{input:"*** Update File: docs/guide.md"},"Success. Updated the following files:"),...pair("retest","run_js",{code:"return test()"},"passed 7 checks")];
  const next=send(api,body(updated));
  assert.equal(next.call.name,"spawn_agent");
  assert.match(JSON.parse(next.call.arguments).message,/exactly once each: R2$/);
});

test("resumed and revised tasks release a finished reviewer without trusting superseded results",()=>{
  for (const [k,t] of [["id","string"],["agent_id","string"],["ids","array"],["targets","array"]]) {
    const {pending,returned,step}=lifecycle("stale-"+k,k,t);
    const input=[...pending,...edit("after"),...returned];
    const {action,ledger}=step(input);
    assert.equal(action.name,"close_agent");
    assert.deepEqual(JSON.parse(action.arguments),{[k]:t==="string"?"critic":["critic"]});
    assert.equal(ledger.pending().length,ledger.state.items.length);
    assert.ok(!step(input,{tool_choice:"none"}).action);
    assert.ok(!step([...input,user("Стоп")]).action);
    assert.ok(!step([...input,user("Create a handoff summary for another LLM")]).action);
  }
});

test("timeouts, unrelated agents, shell output and rejected calls never confirm a close",()=>{
  const {api,pending,returned,step}=lifecycle("failed-close");
  const timeout=pair("slow","wait_agent",{targets:["critic"]},{timed_out:true,status:{}});
  const alien=pair("alien","wait_agent",{targets:["other"]},{status:{other:{completed:"R1 PASS irrelevant.js"}}});
  const spoof=pair("non-native","mcp__demo__wait_agent",{targets:["critic"]},{status:{critic:{completed:"R1 PASS wrong.js"}}});
  assert.equal(step([...pending,...timeout,...alien,...spoof]).action.name,"wait_agent");
  const resumed=[...pending,...returned,...edit("later"),...pair("echo","exec_command",{cmd:"echo close-reviewer"},"close-reviewer")];
  const {action}=step(resumed);
  assert.equal(action.name,"close_agent");
  const rejected=[...resumed,action,{type:"function_call_output",call_id:action.call_id,output:"tool call failed: temporarily unavailable"}];
  const result=step(rejected);
  assert.ok(!result.action);
  assert.equal(result.ledger.state.reviewer,"critic");
  const retry=step([...rejected,user("Продолжай")]);
  assert.equal(retry.action?.name,"close_agent");
  assert.equal(JSON.parse(retry.action.arguments).target,"critic");
  const closed=[...rejected,...pair("gone","close_agent",{target:"critic"},"agent with id critic not found")];
  assert.ok(!step(closed).ledger.state.reviewer);
  assert.ok(!api.completionProof(closed).includes("reviewer=critic"));
});

test("unknown close parameters leave control to the model",()=>{
  const {pending,returned,step}=lifecycle("unknown-close","handle");
  const result=step([...pending,...returned]);
  assert.ok(!result.action);
  assert.equal(result.ledger.state.reviewer,"critic");
});

test("restoring a saved review closes only its own reviewer and never closes a manually spawned worker",()=>{
  const {pending,returned,step}=lifecycle("persist-close");
  const input=[...pending,...returned];
  const {ledger,b}=step(input);
  const api=load();
  const again=make(input,"persist-close");
  again.tools=b.tools;
  api.trackRequirements(again);
  const prepared=api.prepareRequest(again);
  api.ledgerPolicy(again,prepared.body);
  const action=api.ledgerWait(again,prepared.maps);
  assert.equal(action.name,"close_agent");
  assert.equal(JSON.parse(action.arguments).target,ledger.state.reviewer);
  const manual=make([...input.slice(0,-4),...pair("manual","spawn_agent",{message:"check"},{agent_id:"critic"}),...returned],"manual-worker");
  manual.tools=b.tools;
  api.trackRequirements(manual);
  const other=api.prepareRequest(manual);
  api.ledgerPolicy(manual,other.body);
  assert.ok(!api.ledgerWait(manual,other.maps));
});

test("Markdown commands restore the correct task while preserving the original input",()=>{
  const api=load(),thread="md-restore";
  const first=restore(api,[rootBrief("синхронизацию"),...edit("resume-before")],thread).ledger;
  const aside=user("Исправь оформление.");
  for(const text of ["**Продолжи основное задание**  \n","### __Продолжи основное задание__ ###",
    "*Продолжи* **основное задание**!", "- **Resume the main task**", "***Resume the main task***",
    "1. _Finish my original task_", "**Продолжи задачу #"+first.state.key.slice(0,8)+"**"]) {
    const input=[aside,user(text)],before=structuredClone(input);
    const {ledger,prepared}=restore(api,input,thread);
    assert.equal(ledger?.state.key,first.state.key,text);
    assert.deepEqual(input,before);
    assert.deepEqual(ledger.state.updates,[]);
    assert.match(JSON.stringify(prepared.body.input.at(-1)),/REQUIREMENT REGISTER/);
  }
  for(const text of ["> **Продолжи основное задание**","\x60Продолжи основное задание\x60",
    "~~~md\nПродолжи основное задание\n~~~","~~Продолжи основное задание~~",
    "[Продолжи основное задание](example.md)","**Продолжи основное задание?**",
    "Пример: **Продолжи основное задание**","**Продолжи основное задание**\nСтоп"]) {
    assert.ok(!restore(api,[aside,user(text)],thread).ledger?.resume,text);
  }
});

test("Markdown follow-ups, limits and cancellations are scoped to user commands",()=>{
  const api=load(),thread="md-amend";
  const task=rootBrief("отчёты");
  const first=restore(api,[task,...edit("stored")],thread).ledger;
  const update="**И ещё** добавь \x60format_csv\x60 и **JSON**";
  const cmd=user("**Продолжи основное задание**, "+update);
  const a=restore(api,[cmd],thread);
  assert.equal(first.state.key,a.ledger.state.key);
  assert.deepEqual(a.ledger.state.updates,[update]);
  const b=restore(load(),[cmd,user("**Продолжай**"),user("- **Отмени пункт R2**")],thread);
  assert.equal(b.ledger.state.key,first.state.key);
  assert.equal(b.ledger.state.items[1].status,"cancelled");
  assert.equal(b.ledger.state.updates.length,2);
  assert.equal(restore(api,[task,user("## **Стоп**")],thread).ledger,undefined);
  assert.ok(!restore(api,[task,user("**И ещё** без **субагентов**")],thread).ledger.spawn);
  const limits=restore(api,[rootBrief("лимиты"),user("**Не коммить**")],"md-limits");
  assert.ok(limits.ledger.state.updates.includes("**Не коммить**"));
  assert.equal(restore(api,[user("**Только проверь** приложение\n- Добавь отчёт\n- Исправь график")],"md-audit").ledger,undefined);
});

test("Markdown briefs keep fenced examples and inline code intact across extraction and restart",()=>{
  const ticks="\x60\x60\x60";
  const example=[ticks+"\x60md","## Example","- **Resume the main task**",ticks,"## Another heading","1. Fake",ticks+"\x60"].join("\n");
  const sections=["**1. Загрузка**\n- Загрузи файл \x60a; B.js\x60\n"+example,"__2. Проверка__\n- Проверь результат\n~~~text\n- Cancel R1\n~~~"];
  const file=path.join(root,"attachments","md-id","spec.md");
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,sections.join("\n\n"));
  const spec={identity:"md-file",source:attached(file),home:root};
  const open=()=>new TaskLedger(root,"md-file").open(spec);
  const l=open();
  assert.deepEqual(l.state.items.map(r=>r.body),sections);
  assert.ok(l.state.items.every(r=>r.status==="open"));
  fs.unlinkSync(file);
  assert.equal(open().state.original,sections.join("\n\n"));
  assert.ok(open().audit().includes(example));
  const {extract}=require("../task_ledger");
  assert.equal(extract("## First\n"+example+"\n## Second\nTest").length,2);
  assert.equal(extract("**1.** Build\n**2.** Run\n**3.** Test").length,3);
  assert.deepEqual(extract("Исправь \x60a; B.js\x60, добавь тесты"),["Исправь \x60a; B.js\x60","добавь тесты"]);
});

test("long Markdown amendments retain code and stay with the selected task across compaction",()=>{
  const api=load(),thread="md-long";
  const first=restore(api,[rootBrief("синхронизацию")],thread).ledger;
  const update="## Дополнительно\n\n"+Array.from({length:15},(_,i)=>"- **Проверь** \x60column_"+i+"\x60").join("\n");
  const input=[user("**Продолжи основное задание**\n\n"+update)];
  const {ledger,b}=restore(api,input,thread);
  assert.equal(ledger.state.key,first.state.key);
  assert.deepEqual(ledger.state.updates,[update]);
  const cont=api.buildCompactionContinuity(b);
  cont.register={key:first.state.key,outline:ledger.outline()};
  const summary=api.buildCompactionRecoverySummary(b,cont);
  const resumed=restore(load(),[user(summary),user("**Продолжай**")],thread);
  assert.equal(resumed.ledger.state.key,first.state.key);
  assert.ok(resumed.ledger.audit().includes("\x60column_14\x60"));
  assert.deepEqual(resumed.ledger.state.updates,[update]);
});

test("checked implementation earns bounded continuation across reloads without accepting the scope",()=>{
  const api=load(),b=make([],"credit");
  const source="### Gate A — Prototype\n- Implement a prototype\n### Gate B — Deployment\n- Only after Gate A passes deploy the rest.";
  const open=()=>new TaskLedger(root,"credit").open({identity:"credit",source,home:root});
  let l=open();
  api.ledgers.set(b,l);
  const retry=()=>api.allowLedgerRetry(b,{gap:"ledger open: R1"});
  assert.match(l.directive(),/Only after Gate A/);
  assert.match(l.audit(),/Finish and verify prerequisites/);
  l.state.hadObservation=true;
  for(let i=0;i<5;i++)retry();
  assert.ok(!retry());
  const ingest=items=>l.ingest(items,x=>x.output,x=>x.includes("code 1"));
  const check=(id,code=0)=>pair(id,"exec_command",{cmd:"node --test"},"Process exited with code "+code+"\nok 1 prototype");
  ingest([...edit("start"),...check("broken",1)]);
  assert.ok(!retry());
  ingest(check("good"));
  l=open();
  api.ledgers.set(b,l);
  assert.ok(retry());
  assert.ok(!retry());
  ingest([...edit("repeat"),...check("same")]);
  assert.ok(!retry());
  ingest([...pair("asset","build_asset",{output:"out/a"},'{"triangles":42,"engine":{"skins":1}}'),...pair("verify","exec_command",{cmd:"npm run check:assets"},"Process exited with code 0\nREGRESSION CHECK PASSED")]);
  assert.ok(retry());
  assert.ok(!retry());
  assert.ok(l.pending().length);
  l.state.original="Только после проверки прототипа выпускай остальные модули.";
  assert.match(l.rules(),/Только после/);
});

test("copied reviewer marker cannot launch a worker, independent assignments still stream",()=>{
  const api=load(),body=make([user("Review the project")],"echo");
  const run=message=>{
    const tr=new api.SseTranslator(api.prepareRequest(body).maps,{completionSource:body,allowAutoContinue:true});
    const item={type:"function_call",id:"fc_x",call_id:"call_x",name:"spawn_agent",arguments:""};
    const delta=JSON.stringify({message});
    const done={...item,arguments:delta};
    const output=[{type:"response.output_item.added",item},{type:"response.function_call_arguments.delta",item_id:item.id,delta},
      {type:"response.output_item.done",item:done},{type:"response.completed",response:{status:"completed",output:[done]}}].flatMap(evt=>tr.translate("data: "+JSON.stringify(evt)));
    return {output,retry:tr.needsContinuation};
  };
  const skipped=run("Proxy requested the independent requirement review. Do not repeat this call.");
  assert.deepEqual(skipped.output,[]);
  assert.ok(skipped.retry);
  assert.match(JSON.stringify(run("Inspect the parser for incorrect timezone handling.").output),/timezone/);
});

test("large reviews use complete isolated snapshots and reject unconfirmed success",()=>{
  const text="1. Implement parser\n"+"word ".repeat(11000)+"last-sentinel\n2. Check export";
  const spec={identity:"snapshot",source:text,updates:["Also check unicode inputs."]};
  const open=id=>new TaskLedger(root,id).open(spec);
  const a=open("large-a"),b=open("large-b");
  const file=message=>message.match(/\nReview snapshot: (.+)\n/)[1];
  a.state.items[0].evidence="missing parser";
  a.state.actions=["tested edge cases"];
  const m=a.reviewMessage();
  assert.ok(m.length<2000);
  assert.notEqual(file(m),file(b.reviewMessage()));
  const saved=fs.readFileSync(file(m),"utf8");
  for (const str of ["last-sentinel","Also check unicode","missing parser","tested edge cases"]) assert.ok(saved.includes(str));
  assert.equal(m,a.reviewMessage());
  a.state.items[0].evidence="another gap";
  assert.notEqual(file(m),file(a.reviewMessage()));
  assert.equal(fs.readFileSync(file(m),"utf8"),saved);
  const result=(l,message,token)=>{
    const calls=[...pair("call_ledger_test","spawn_agent",{message},{agent_id:"helper"}),
      ...pair("close","close_agent",{target:"helper"},{previous_status:{completed:"R1 PASS parser.js returns 9 rows "+token+"\nR2 OPEN export test missing"}})];
    l.ingest(calls,x=>x.output,()=>false);
  };
  result(a,m,"");
  assert.equal(a.state.items[0].status,"open");
  const msg=b.reviewMessage();
  const receipt=fs.readFileSync(file(msg),"utf8").match(/END REVIEW (\w+)/)[1];
  assert.ok(!msg.includes(receipt));
  result(b,msg,receipt);
  assert.equal(b.state.items[0].status,"verified");
  const c=open("large-c");
  const corrupted=file(c.reviewMessage());
  fs.writeFileSync(corrupted,"corrupt");
  assert.throws(()=>c.reviewMessage(),/Invalid review snapshot/);
});

test("oversized original task dispatches a short native review with the full tail",()=>{
  const api=load();
  const input=[user("Implement changes\n1. Add export\n2. Add import\n3. Verify errors\n"+"details ".repeat(6500)+"final-sentinel"),...edit("start")];
  const {call}=send(api,make(input,"large-dispatch"));
  assert.equal(call.name,"spawn_agent");
  const message=JSON.parse(call.arguments).message;
  assert.ok(message.length<2000);
  assert.match(fs.readFileSync(message.match(/\nReview snapshot: (.+)\n/)[1],"utf8"),/final-sentinel/);
});

test("long reference rows inside an ordered requirement stay with their section",()=>{
  const source="1. Check import.\n"+Array.from({length:850},(_,i)=>"Reference row "+i+" | archived sample.").join("\n")+"\n2. Check export.";
  const l=new TaskLedger(root,"reference-rows").open({identity:"reference",source});
  assert.equal(l.state.items.length,2);
  assert.match(l.state.items[0].body,/Reference row 849/);
  assert.equal(l.state.items[1].body,"2. Check export.");
});

test("technical blocker gets one diagnostic pass while decisions and permissions stop",()=>{
  const api=load();
  const fail=pair("broken","exec_command",{cmd:"tool --bad"},"Process exited with code 1\nUnrecognized command: --bad");
  const request="Почини обработчик экспорта";
  const run=(task,text,id)=>send(api,make([user(task),...fail],id),text).tr;
  const claim="Точный блокер: вызов не поддерживается. Все разрешённые шаги исчерпаны.";
  const first=run(request,claim,"recover");
  assert.equal(first.continuationReason,"delivery-review");
  assert.match(first.deliveryGaps.join(" "),/--help/);
  assert.ok(!run(request,claim,"recover").needsContinuation);
  for(const [i,t] of ["Блокер: нет доступа к серверу","Блокер: нужен API key","Блокер: требуется решение. Какой формат выбрать?","Blocked by permission denied."].entries())
    assert.ok(!run(request,t,"stop"+i).needsContinuation);
  assert.ok(!run("Проверь, ничего не меняй",claim,"read-only").needsContinuation);
  assert.ok(!run("Fix export but stop on the first failure",claim,"first").needsContinuation);
  assert.ok(run("Fix API export","Blocked by a CLI failure.","other").needsContinuation);
});

test("tool help follows the failed step and does not change the existing prompt prefix",()=>{
  const api=load();
  const input=[user("Fix server startup"),...pair("start","launch_service",{},"Error executing tool launch_service: launch_failed")];
  const prep=xs=>api.prepareRequest(make(xs,"service")).body.input;
  const first=prep(input);
  assert.match(JSON.stringify(first),/configured launcher/);
  const next=prep([...input,...pair("check","exec_command",{cmd:"run"},"ModuleNotFoundError: No module named xyz")]);
  assert.deepEqual(next.slice(0,first.length),first);
  assert.match(JSON.stringify(next.at(-1)),/module paths/);
});

test("authorized independent reviewer checks a technical limitation against the original scope",()=>{
  const api=load();
  const input=[user("Implement the changes\n1. Add export\n2. Add import\n3. Verify errors"),...edit("start"),
    ...pair("check","exec_command",{cmd:"test"},"Unrecognized option: --bad")];
  const {call}=send(api,make(input,"block-review"),"Blocked by the installed version.");
  assert.equal(call.name,"spawn_agent");
  assert.match(JSON.parse(call.arguments).message,/Independently verify the claimed technical limitation/);
});

test("review sees native exit codes and flags without leaking argument values",()=>{
  const ledger=new TaskLedger(root,"native-exit").open({identity:"native",source:"1. Try command\n2. Check result"});
  const run=(flag,exit)=>pair(flag,"exec_command",{cmd:'python tool.py '+flag+'; echo "EXIT:$LASTEXITCODE"'},"Process exited with code 0\nOutput:\nEXIT:"+exit);
  ledger.ingest(pair("initial","exec_command",{cmd:"python tool.py --initial"},"Process exited with code 1\nOutput:\nBad argument"),x=>x.output,()=>true);
  assert.match(ledger.state.actions[0],/--initial attempted exit=1/);
  ledger.ingest([...run("--old",2),...run("--new",0),...run("--token=SECRET",1)],x=>x.output,()=>false);
  const trace=ledger.state.actions.join("\n");
  assert.match(trace,/tool.py --old reported exit=2/);
  assert.match(trace,/tool.py --new reported exit=0/);
  assert.doesNotMatch(trace,/SECRET|--old reported exit=0/);
});

test("a missed historical first action alone cannot be repaired by replaying the check",()=>{
  const api=load(),b=make([user("First run export. Verify result."),...pair("check","exec_command",{cmd:"npm test"},"Process exited with code 0\nOutput:\n5 passed")],"order");
  const items=[{body:"First run export",status:"open",by:"reviewer",evidence:"Parent history shows another command was first, not export."}];
  const l=new TaskLedger(root,"order").open({identity:"first",source:"First run export. Verify result."});
  l.state.items=items;
  api.ledgers.set(b,l);
  const check=()=>api.deliveryGate(b,"Completed checks.",{gap:"ledger open: R1"},tools,0,true);
  assert.deepEqual(check().gaps,["missed first action"]);
  items.push({body:"Fix the parser",status:"open",by:"reviewer",evidence:"missing parser"});
  assert.ok(check().reviewDelivery);
});

test("unsupported missing tool claims trigger bounded discovery even before any call",()=>{
  const api=load();
  for(const [i,msg] of ["Нет инструментов, поэтому пропускаю.","PARTIAL. Нужен инструмент для обработки — в этой среде их нет.","Skipped because the required plugin is not installed."].entries()){
    const b=make([user("Реализуй экспорт")],"absent"+i);
    b.client_metadata={thread_id:"missing"+i,turn_id:"t"};
    const run=()=>api.deliveryGate(b,msg,null,tools,0,true);
    assert.ok(run().reviewDelivery);
    assert.match(run().gaps.join(" "),/Capability check/);
    assert.ok(!run().reviewDelivery);
  }
  const continuation=make([user("**PARTIAL**: экспорт не сделан. Разберись с этим")],"partial");
  continuation.client_metadata={thread_id:"partial",turn_id:"resume"};
  assert.ok(api.deliveryGate(continuation,"Нужные средства в этой среде отсутствуют. Нет инструментов.",null,tools,0,true).reviewDelivery);
  const b=make([user("Ничего не меняй, только отчёт")],"report");
  assert.ok(!api.deliveryGate(b,"Нет инструментов.",null,tools,0,true).reviewDelivery);
});
