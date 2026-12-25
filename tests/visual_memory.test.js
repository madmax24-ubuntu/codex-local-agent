"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const archive=require("../visual_memory");
const png="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const shot=id=>[{type:"function_call",name:"view_image",call_id:id},{type:"function_call_output",call_id:id,output:[{type:"input_text",text:"hero.png"},{type:"input_image",image_url:png}]}];
const done={role:"assistant",content:"Blue background"};
const user={role:"user",content:"Continue"};
test("cache misses preserve the emitted prefix and explicit reopens",t=>{
  const a=archive(setup(t));
  for(const cached of [123,undefined,0]){
    const body={input:shot("a")};
    a.prepare(body,"one",false,String,()=>false);
    assert.ok(JSON.stringify(body).includes(png));
    a.usage(body,cached);
    assert.equal(JSON.stringify(run(a,[...shot("a"),done])).includes(png),true);
  }
  assert.ok(JSON.stringify(run(a,[...history,...shot("b")])).includes(png));
});
const history=[...shot("a"),done,user];
const run=(a,input,thread="one",compact=false)=>{
  const body={input:structuredClone(input)};
  a.prepare(body,thread,compact,String,x=>x.content==="summary");
  return body.input;
};
const setup=t=>{
  const root=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"visual-test-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return root;
};
test("cold replay, isolated originals, selective reopen, warm prefix and index",t=>{
  const root=setup(t), a=archive(root);
  const cold=run(a,history);
  assert.ok(!JSON.stringify(cold).includes(png));
  const dir=path.join(root,fs.readdirSync(root)[0]);
  const index=path.join(dir,"frames.jsonl");
  const row=JSON.parse(fs.readFileSync(index,"utf8"));
  assert.equal(row.caption,"hero.png");
  assert.equal(row.following_message,done.content);
  assert.equal(fs.readFileSync(row.file,"base64"),png.split(",")[1]);
  assert.ok(cold[1].output[1].text.includes(row.file));
  const next=[...history,...shot("b")];
  const reopened=run(a,next);
  assert.deepEqual(reopened.slice(0,history.length),cold);
  assert.equal(reopened.at(-1).output[1].image_url,png);
  assert.deepEqual(run(a,[...next,done]).slice(0,-1),reopened);
  assert.ok(!JSON.stringify(run(a,[...next,done],"one",true)).includes(png));
  assert.ok(run(a,[{role:"user",content:"summary"}])[0].content.includes(index));
  assert.deepEqual(run(archive(root),history),cold);
  assert.equal(fs.readFileSync(index,"utf8").trim().split("\n").length,2);
  assert.ok(!run(a,history,"two")[1].output[1].text.includes(row.file));
});
test("switch, network loss and unanswered frames",t=>{
  const a=archive(setup(t));
  assert.deepEqual(run(a,shot("a")),shot("a"));
  run(a,[user],"two");
  assert.ok(!JSON.stringify(run(a,history)).includes(png));
  const batch=[...shot("b").slice(0,1),shot("c")[0],shot("b")[1],shot("c")[1]];
  assert.deepEqual(run(a,batch),batch);
  a.reset();
  assert.ok(!JSON.stringify(run(a,[...batch,done])).includes(png));
  const direct=[{role:"user",content:[{type:"input_image",image_url:png}]},done];
  assert.deepEqual(run(a,direct),direct);
});
test("keep original on missing scope or disk error",t=>{
  const dir=setup(t),file=path.join(dir,"blocked");
  fs.writeFileSync(file,"x");
  assert.deepEqual(run(archive(file),history),history);
  assert.deepEqual(run(archive(dir),history,"model:llm"),history);
});
test("labels separate capture context from evidence and survive a restart",t=>{
  const root=setup(t);
  const items=[{role:"assistant",content:"Проверяю турель. Возможно, цифра 5."},...shot("x"),done];
  items[1].arguments=JSON.stringify({path:"C:\\private\\turret.png"});
  const out=run(archive(root),items);
  const ref=out[2].output[1].text;
  assert.match(ref,/turret\.png · 1×1 .*не проверен.*турель.*5/);
  assert.match(ref,/view_image/);
  assert.doesNotMatch(ref,/private|Blue background/);
  assert.deepEqual(run(archive(root),items),out);
  assert.equal(run(archive(root),items,"one",true)[2].output[1].text,ref);
});
test("no labels from private reasoning, unrelated turns or preceding screenshots",t=>{
  const a=archive(setup(t));
  const prev={role:"assistant",content:"Previous goal"};
  const input=[prev,user,{type:"reasoning",content:"private"},...shot("x"),...shot("y"),done];
  const out=run(a,input);
  for (const i of [4,6]) assert.doesNotMatch(out[i].output[1].text,/Previous goal|private|Blue background/);
  const secret=run(a,[{role:"assistant",content:"password=secret123"},...shot("z"),done]);
  assert.doesNotMatch(secret[2].output[1].text,/secret123/);
});

test("eighteen warm images survive a cold upstream reply until compaction",t=>{
  const a=archive(setup(t));
  const prefix=[];
  for(let i=0;i<18;i++){
    const body={input:structuredClone([...prefix,...shot("frame"+i)])};
    a.prepare(body,"one",false,String,x=>x.content==="summary");
    a.usage(body,i===17?0:100);
    prefix.push(...shot("frame"+i),done);
  }
  const warm=run(a,prefix);
  assert.equal(warm.filter(x=>Array.isArray(x.output)&&x.output.some(b=>b.image_url===png)).length,18);
  assert.deepEqual(run(a,[...prefix,user]).slice(0,prefix.length),warm);
  assert.ok(!JSON.stringify(run(a,prefix,"one",true)).includes(png));
});
