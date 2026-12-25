"use strict";

function relation(text) {
  const head=text.slice(0,320).trim().replace(/^(?:(?:кстати|к слову|теперь|да|ок|также|и ещ[её]|also|btw|now|by the way)[,.:!\s]+)+/iu,"");
  if (/^(?:(?:это|начни|начинаем|переключись на)\s+)?(?:(?:новая|отдельная|другая|новую|отдельную|другую)\s+задач[ау]|(?:новый|другой|отдельный) (?:проект|вопрос|запрос)|(?:start )?(?:a )?(?:new|separate|unrelated|different) (?:task|request|project|topic))(?=[\s:,.!—-]|$)/iu.test(head)) return "new";
  if (/^(?:(?:добавь|дополни|прибавь|добавим|включи|добавить|добавьте)\s+(?:к этому|туда|сюда|в (?:тот же|этот же)|ещ[её]|также)|к (?:этому|предыдущему|тому же)|в дополнение|в (?:этой|той же) задаче|(?:в|по|для|насч[её]т|измени|уточни|исправь)\s+(?:(?:\d+|перв|втор|трет|четв[её]рт|последн)\S*\s+пункт|пункт\S*\s*№?\s*\d+)|остальн\S+ (?:по плану|оставь)|не то[,.!]|(?:add|append|include) (?:to (?:this|that)|this to|also)|(?:in|for|change|update|regarding) (?:step|item|requirement)\s*#?\d+|as part of (?:this|the same)|on top of (?:that|this))/iu.test(head)) return "update";
  return "";
}

function intent(text) {
  const steps=text.split(/\.\s+|\n+/).map(s=>s.trim().replace(/^\d+[.)]\s*/,"")).filter(Boolean);
  if (steps.length>=2 && steps.every(s=>/^(?:перенести|обновить|добавить|реализовать|исправить|сохранить|создать|настроить|проверить|улучшить|заменить|собрать|оптимизировать|сделать)\s/iu.test(s))) return true;
  return /^(?:(?:я\s+)?(?:хочу|хотелось бы|нужно|надо|сделай так),?\s+чтобы\s+|(?:i (?:want|need)|we need) (?:the |a |you |this ).{1,100}\bto\s|не то[.! ,]+.{0,100}(?:опять|вс[её] ещ[её]|снова)|(?:вс[её] ещ[её]|опять|снова) (?:пропал|сломал|тормоз|висн|пада))/iu.test(text);
}

const measures=/\d+(?:[.,]\d+)?\s*(?:ms\b|мс|сек|мин|fps|s\b|kb|mb|гб|мб|%|запрос|кадр|ops|req|rps|times\b|раз)|(?:p(?:50|95|99)|latency|throughput|fps|задержк|время (?:кадра|ответа))\s*[:=]?\s*\d|benchmark\S* .{0,55}(?:faster|passed|below|under|ускор|быстр)/iu;
const views=/скриншот|снимк|кадр|рендер|визуальн|внешн.{0,10}вид|силуэт|на экран|pixel.?diff|snapshot|screenshot|rendered|visually|silhouette|frames?\b|video|видео/iu;
const action=/анимац|движен|motion\b|animation|взмах|удар|атак[аиу]|переход[ыа]? между/iu;
const appearance=/выгляд|мультяш|визуал|оформлен|перерис|зрелищ|внешн.{0,10}вид|look(?:s|ing)?\s|visual|appearance|aesthetic|redraw/iu;
const speed=/быстрее|ускор(?:ь|ить|ени)|производительн|тормоз|задержк|фриз|\b(?:speed up|faster|throughput|latency|performance|fps|stutter)/iu;

function evidenceGap(body,proof) {
  if (/(?:не (?:замерял|проверял|сравнивал|измерял)|без (?:проверки|замера)|not (?:measured|compared|checked)|only (?:the )?build passed)/iu.test(proof)) return "Verify the missing outcome or report the specific limitation.";
  if (speed.test(body) && !measures.test(proof) && !/(?:измер|замер|benchmark|профил|measured).{0,60}(?:→|->|ниже|быстр|сократ|reduced|improved)/iu.test(proof))
    return "Compare the requested performance under equivalent conditions. Cite an observed metric or a tested threshold, not the optimization mechanism.";
  if (action.test(body) && /зрелищ|анимац|видн|motion|animation|visible/iu.test(body) && !/(?:кадр|фаз[аы]|времени|траектор|видео|timeline|frames?\b|trajectory|sequence|video|playback|keyframes?|motion test|animation test)/iu.test(proof))
    return "Check motion over time for the requested variants. A single activation or scale does not show motion.";
  if (appearance.test(body) && !views.test(proof) && /(?:roughness|opacity|material|scale|color|цвет|материал|подпис|label|параметр|свойств|значени|оттен|размер|пул|pool|mesh)/iu.test(proof))
    return "Compare what is actually visible across the requested subjects. A parameter or label alone is indirect evidence.";
  if (/^(?:\S+\s+){0,4}(?:build|сборка|npm run build)\s*(?:ok|успешна|passed|exit[= ]+0|прошла)[.! ]*$/iu.test(proof) && !/сборк|\bbuild\b/iu.test(body))
    return "A successful build alone does not demonstrate this outcome.";
  return "";
}

function summaryBudget(c,ledger,cap,context,estimate,evidenceChars=0) {
  const pending=ledger?.pending().length||0;
  const active=(c.plan||[]).filter(x=>x.status!=="completed").length;
  const density=(c.task?.length||0)+(c.latestUpdate?.length||0)+(c.review?.length||0)+(c.register?.outline?.length||0);
  const weight=Math.max(active,pending)*240+Math.min(16,c.referencedPaths?.length||0)*72+Math.min(2048,Math.ceil(evidenceChars/32))+
    Math.min(20,c.limits?.length||0)*64+Math.min(16,c.earlierUpdates?.length||0)*96+Math.ceil(density/3)+
    Math.min(12,ledger?.state.edits||0)*64+(ledger?.state.reviewer?384:0);
  const room=Math.max(1024,context-estimate-Math.max(1024,Math.ceil(context*0.02)));
  return Math.min(cap,room,Math.ceil((1536+weight)/256)*256);
}

function batchProgress(turn,api) {
  const production=/^(?:build|generat(?:e|ion)|export|render|convert|migrate|process|transform|import|synthesize|train)(?:[_-]|$)/i;
  const calls=new Map(), attempts=new Map();
  let unresolved=false;
  for (const item of turn.slice(-96)) {
    if (item?.type==="message" && item.role==="assistant") {
      const text=Array.isArray(item.content)?item.content.map(part=>part?.text||"").join(" "):String(item.content||"");
      if (/(?:\bPARTIAL\b|still (?:open|blocked|unverified)|remains (?:open|blocked|unverified)|не (?:закрыт|подтвержд|соответств|выполнен)|(?:ещ[её]|по-прежнему) (?:нужн|открыт|пада))/iu.test(text)) unresolved=true;
      continue;
    }
    if (item?.type==="function_call" && item.call_id) {
      calls.set(item.call_id,item);
      continue;
    }
    if (item?.type!=="function_call_output") continue;
    const call=calls.get(item.call_id);
    if (!call) continue;
    const name=String(call.name).split("__").at(-1);
    let operation=production.test(name)?name:"";
    if (/^(?:exec_command|shell_command)$/.test(name)) {
      let cmd;
      try {
        const args=JSON.parse(call.arguments);
        cmd=args?.cmd || args?.command;
      } catch {}
      const script=typeof cmd==="string" && cmd.match(/^(?:node|py|python3?)\s+(?:[\w./\\-]*[/\\])?([\w-]+)\.(?:m?js|py)(?:\s|$)/i);
      if (script && production.test(script[1])) operation=script[1];
    }
    if (!operation) continue;
    const family=(call.namespace||"")+"/"+operation;
    const state=attempts.get(family)||{count:0,variants:new Set(),failed:false};
    state.count++;
    const args=typeof call.arguments==="string"?call.arguments:JSON.stringify(call.arguments||{});
    state.variants.add(api.deliveryHash(args));
    const output=api.toolOutputText(item).slice(0,1200);
    state.failed ||= api.failedCheck(output.split(/^Output:/m)[0]) ||
      /(?:\b(?:EXCEPTION_ACCESS_VIOLATION|MCP error|tool call failed)\b|"isError"\s*:\s*true|"ok"\s*:\s*false)/i.test(output);
    if (item===turn.at(-1) && state.count>=4 && state.variants.size>=3 && (state.failed || unresolved)) {
      const stage=Math.floor(state.count/4);
      return "Production recovery checkpoint "+stage+". Check one representative output against the user's still-open acceptance criterion on the actual delivery path before repeating or expanding this method. A successful export or changed artifact alone does not establish that the criterion passed. If it passes, reuse the evidence and continue the batch. Otherwise test a different causal hypothesis, inspect the installed tool's capabilities and authoritative documentation, or use another available interface. Diagnose input dispatch, process or desktop ownership and target state when an operation reports success but has no effect. Verify the effect before another attempt. Repeating the same ineffective interaction or increasing cosmetic changes does not fix a failed requirement. Retest older blockers against current evidence. If alternatives require changing a requirement, ask a focused question and preserve completed work.";
    }
    attempts.set(family,state);
  }
}

function progress(turn,api) {
  const calls=new Map(),recent=[];
  for (const item of turn.slice(-52)) {
    if (!item?.call_id) continue;
    if (/^(?:function_call|custom_tool_call)$/.test(item.type)) {
      calls.set(item.call_id,item);
      continue;
    }
    const call=calls.get(item.call_id);
    if (!call || !/^(?:function_call_output|custom_tool_call_output)$/.test(item.type)) continue;
    const name=String(call.name).split("__").at(-1);
    if (/^(?:update_plan|write_stdin|wait|wait_agent|status|bridge_status|health)$/.test(name)) continue;
    if (/^(?:spawn_agent|close_agent|request_user_input|send_input)$/.test(name)) {
      recent.length=0;
      continue;
    }
    const raw=api.toolOutputText(item);
    const text=raw.length>24000?raw.slice(0,12000)+raw.length+raw.slice(-12000):raw;
    const cmd=String(call.arguments||call.input||"").slice(0,1400);
    if (/Process running with session|permission denied|access denied|requires approval|user cancel|transport closed|not connected/i.test(text.slice(0,500))) {
      recent.length=0;
      continue;
    }
    const read=/^(?:read_file|search_graph|query_graph|get_code_snippet|trace_path|search|open_file|list_files|grep|find_files)$/.test(name) ||
      /^(?:exec_command|shell_command)$/.test(name) && /(?:get-content|select-string|type |cat |rg |grep |sed |git show|git diff)/i.test(cmd);
    const data=text.replace(/^(?:Wall time:|Chunk ID:|Original token count:|Process exited with code|Exit code:|Output:).*$/gim,"").replace(/\s+/g," ").trim();
    const failed=api.failedCheck(text.slice(0,700).split(/^Output:/m)[0]) || /^(?:error:|tool call failed|MCP error|FAIL )/i.test(data.slice(0,120));
    if (!failed && !read) {
      recent.length=0;
      continue;
    }
    recent.push({failed,signature:api.deliveryHash(name+cmd),result:api.deliveryHash(data),size:data.length,name});
  }
  const tail=recent.slice(-10);
  const failures=tail.filter(x=>x.failed);
  if (failures.length>=3 && tail.at(-1)?.failed && new Set(failures.map(x=>x.signature)).size>=2 &&
      new Set(failures.map(x=>x.result)).size<failures.length)
    return {role:"diagnosis",reason:"Different attempts returned the same failure. Isolate the first failed assumption and test a different hypothesis.",tools:[...new Set(failures.map(x=>x.name))]};
  const reads=tail.filter(x=>!x.failed && x.size>=80);
  if (reads.length>=6 && reads.length===tail.length && new Set(reads.map(x=>x.result)).size<=Math.floor(reads.length/2) &&
      new Set(reads.map(x=>x.signature)).size>=2)
    return {role:"research",reason:"Several searches returned the same evidence. Reuse it, identify the missing fact and inspect a different source or take the next verifiable step.",tools:[...new Set(reads.map(x=>x.name))]};
}

const skipChecks=/(?:без (?:проверок|тестов|запуска)|не (?:проверяй|запускай|тестируй)|тесты не (?:запускай|нужны)|только код|\b(?:no tests|do not (?:run|test|verify)|skip (?:verification|tests)|code only)\b)/iu;
const prohibitions=[
  [/(?:не (?:меняй|трогай|редактируй|обновляй)|\b(?:do not|don't|never) (?:change|edit|touch|modify|update))/iu,/(?:не (?:менял|трогал|редактировал|обновлял)(?:ся|[аио](?:сь)?)?(?!\p{L})|\b(?:did not|didn't) (?:change|edit|touch|modify|update)|\bnot (?:changed|edited|touched|modified|updated))/iu],
  [/(?:не (?:запускай|прогоняй|выполняй)|\b(?:do not|don't|never) (?:run|execute)|\bskip\b)/iu,/(?:не (?:запускал|прогонял|выполнял)|\b(?:did not|didn't) (?:run|execute)|\bnot (?:run|executed))/iu]
];

function subject(text) {
  return text.toLowerCase().replace(/[\x60*_]/g,"").replace(/\b(?:i|the|was|were|as requested)\b|(?:по просьбе|как просили|как договорились)/giu," ")
    .replace(/документаци[юяи]|\b(?:docs|documentation)\b/giu,"docs").replace(/тест[ыаов]*|\btests?\b/giu,"tests").trim().replace(/\s+/g," ");
}

function scopedProse(text,request) {
  const clauses=String(request||"").split(/[;!?\n,]|\.(?=\s|$)/u).slice(-100);
  const excluded=prohibitions.map(([ban])=>new Set(clauses.filter(c=>ban.test(c)).map(c=>subject(c.replace(ban,""))).filter(Boolean)));
  if (/(?:без тестов|тесты не (?:запускай|нужны)|не (?:прогоняй|запускай) тесты|\b(?:no tests|skip (?:the )?tests|do not run (?:the )?tests)\b)/iu.test(request)) excluded[1].add("tests");
  return String(text||"").replace(/\x60{3}[\s\S]*?\x60{3}|^>.*$/gm,"")
    .replace(/(?:с текстом|текст ошибки|строк[уае]|error message|literal)\s*[:=]?\s*(?:«[^»\n]*»|"[^"\n]*")/giu,"")
    .split(/(?:[;!?\n,]|\.(?=\s|$))\s*/u)
    .filter(c=>!prohibitions.some(([,claim],i)=>claim.test(c) && excluded[i].has(subject(c.replace(claim,"")))))
    .join(". ").replace(/\x60[^\x60\n]*\x60/g,"");
}

function uncertainty(text,proof,request="") {
  if (!proof.includes("edit") || proof.some(p=>/^(?:failed-|reviewer=|running-|unresolved-)/.test(p))) return "";
  const prose=scopedProse(text,request);
  if (/(?:остав(?:ил[аи]?|лен[оаы]?)|отлож(?:ил[аи]?|ен[оаы]?)|перен[её]с(?:ла|ли)?)[^.!\n]{0,80}(?:на потом|на позже|на следующ|до следующ)|(?:ещ[её] (?:не сделано|предстоит|не готово)|пока не (?:доделал|исправил|реализовал))|\b(?:left|saved|deferred|postponed|put off)\b[^.!?\n]{0,90}\b(?:for later|until later|until next|for next|to the next)|\b(?:still pending|remains unfinished|not yet implemented)\b/iu.test(prose)) return "deferred";
  if (/(?:не удалось|не провер[яие]|не выполнял|не запускал|не трогал|не менял|вне (?:задачи|объ[её]ма)|not (?:checked|tested|run|changed|verified)|did(?: not|n't) (?:change|run|test|verify)|could not|out of scope)/iu.test(prose)) return "scope";
  if (/(?:не уверен|нет уверенности|сомневаюсь|под вопросом|неясно(?!\p{L})|не могу подтвердить|вероятно|предположительно|вроде бы|должн[оаы]? (?:теперь )?(?:работать|помочь|исправить)|скорее всего|\b(?:unsure|uncertain|not (?:quite )?sure|not confident|cannot confirm|probably|presumably|should (?:now )?work|appears to be|might (?:work|fix))\b)/iu.test(prose)) return "evidence";
  if (!proof.some(p=>["tests","observed"].includes(p)) && !skipChecks.test(request) &&
      /(?:исправь|почини|устрани|починить|исправить|\b(?:fix|repair|resolve)\b)/iu.test(request)) return "unchecked";
  return "";
}

function semanticCheck(reason) {
  return "Resolve the ambiguity in the preceding draft against the full user request, later corrections and observed evidence. "+
    (reason==="deferred"?"Find the deferred work. If in scope, take the next permitted tool action now. Do not silently drop it. ":
      reason==="unchecked"?"The edit has no observed behavior check. Verify the original issue with the smallest permitted check or explain why verification is unavailable. ":
      reason==="scope"?"Separate work deliberately excluded by the user from a required but missing check. Never do prohibited work or conceal an omission. ":
      "Distinguish tested behavior from an inference. A passing test for another behavior is insufficient. ")+
    "Use prior experience only as a lead. If there is a specific permitted gap, address it. Otherwise report the verified outcome and any real limitation. Do not repeat valid checks. Ask only for a material decision you cannot infer.";
}

module.exports={relation,intent,evidenceGap,summaryBudget,progress,batchProgress,uncertainty,semanticCheck,scopedProse};
