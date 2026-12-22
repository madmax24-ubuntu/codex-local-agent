"use strict";

const registryCache = new Map();
const publicPublishers = new Set([
  "openai/skills",
  "anthropics/skills",
  "vercel-labs/skills",
  "vercel-labs/agent-skills",
  "grafana/skills"
]);

const exclusion=target=>new RegExp(/(?:^|[^\p{L}\d_])(?:без|no|without)\s+(?:[\p{L}\d_-]+(?: [\p{L}\d_-]+){0,2}(?:,\s*(?:(?:и|and|or)\s+)?|\s+(?:и|and|or)\s+)){0,6}/.source+"(?:"+target.source+")"+/(?![\p{L}\d_-])/.source,"iu");
const excludedNetwork=exclusion(/(?:доступа к )?(?:внешней )?(?:сети|интернет[ау])|(?:external )?(?:internet|network)/);
const offline=text=>/(?:не ищи скилл|без поиска|не скачивай|не загружай из сети|не (?:используй|выходи в) (?:внешнюю )?(?:сеть|интернет)|только локально|(?:do not|don't) (?:search|browse|download|use (?:the )?(?:external )?(?:internet|network))|no (?:web search|downloads)|offline only|local only)/iu.test(text) || excludedNetwork.test(text);

function skillRoutes(task) {
  const text = String(task || "");
  const named = [...new Set([...text.matchAll(/(?:^|\s)\$([a-z0-9][a-z0-9_-]{1,63})(?=\s|[.,;!?]|$)/gi)].map(m=>m[1].toLowerCase()))];
  const direct = text.match(/(?:найди (?:скилл?|навык)(?: для)?|find (?:a )?skill(?: for)?)\s+([a-z][a-z0-9-]{1,40}(?: [a-z][a-z0-9-]{1,30}){0,2})(?=[.!?,;:]?[ \t]*$)/imu)?.[1];
  const requested=named.map(query=>({query,keywords:query.split(/[-_]/),named:true}));
  if (direct) requested.push({query:direct.toLowerCase(),keywords:direct.toLowerCase().split(/[ -]/)});
  const routes = [
    { when: /(?:нейрослоп|ai[- ]?slop|фронтенд-дизайн|redesign.*(?:\bui\b|interface)|(?:доработ|передел|улучш).{0,36}(?:дизайн|интерфейс))/iu, local: "frontend-design", query: "frontend design UI", keywords: ["frontend", "design"] },
    { when: /\bplaywright\b.{0,70}(?:тест|e2e|fixture|browser)|(?:тест|e2e).{0,70}\bplaywright\b/iu, local: "playwright-best-practices", query: "playwright testing", keywords: ["playwright"] },
    { when: /\bpdf\b.{0,70}(?:извлеч|проверь|рендер|extract|render)|(?:извлеч|рендер|extract|render).{0,70}\bpdf\b/iu, local: "pdf", query: "pdf documents", keywords: ["pdf"] },
    { when: /(?:\bsmarttube\b|\badb\b.{0,90}(?:андроид|android|звук|audio)|(?:андроид|android|звук|audio).{0,90}\badb\b)/iu, query: "android adb debugging", keywords: ["adb"] },
    { when: /(?:реверс|reverse.engineer|анти.?тампер|anti.tamper|обфускац|obfuscat).{0,90}(?:защит|аудит|protect|audit)|(?:защит|аудит|protect|audit).{0,90}(?:реверс|reverse.engineer|анти.?тампер|anti.tamper|обфускац|obfuscat)/iu, query: "software release security hardening", keywords: ["hardening", "security"] },
    { when: /(?:\breact\b.{0,70}(?:производительност|рендер|performance|best practices|оптимиз)|(?:производительност|рендер|performance|оптимиз).{0,70}\breact\b)/iu, query: "react best practices", keywords: ["react"], exclude: "react-native" },
    { when: /\b(?:three\.?(?:js)|webgl|wgsl)\b.{0,90}(?:шейдер|shader|материал)|(?:шейдер|shader).{0,90}\b(?:three\.?js|webgl|wgsl)\b/iu, query: "threejs shaders", keywords: ["threejs", "shaders"] },
    { when: /\bgrafana\b.{0,90}(?:dashboard|дашборд)|(?:dashboard|дашборд).{0,90}\bgrafana\b/iu, query: "grafana dashboards", keywords: ["grafana", "dashboard"] },
    { when: /\b(?:kubernetes|k8s|helm)\b.{0,90}(?:deploy|сетев|манифест|разв[её]рт|чарт)|(?:deploy|манифест|разв[её]рт|чарт).{0,90}\b(?:kubernetes|k8s|helm)\b/iu, query: "kubernetes deployment helm", keywords: ["kubernetes", "helm"] }
  ];
  return requested.concat(routes.filter(route=>route.when.test(text)));
}

function skillRoute(text) {
  return offline(text)?null:skillRoutes(text)[0]||null;
}

function registryCandidates(payload, route) {
  const candidates = Array.isArray(payload?.skills) ? payload.skills : [];
  return candidates.filter(item =>
    typeof item?.source === "string" && /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9._-]*$/i.test(item.source) &&
    typeof item.skillId === "string" && /^[a-z0-9][a-z0-9_-]{0,80}$/i.test(item.skillId) &&
    (!route.exclude || !item.skillId.includes(route.exclude)) &&
    (route.named ? item.skillId.toLowerCase() === route.query : route.keywords.some(word =>
      item.skillId.toLowerCase().split(/[-_]/).some(term => term.startsWith(word))))
  ).sort((a, b) => Number(publicPublishers.has(b.source.toLowerCase())) - Number(publicPublishers.has(a.source.toLowerCase())));
}

async function boundedText(response,limit) {
  if (!response.ok || !response.body || Number(response.headers.get("content-length"))>limit) {
    await response.body?.cancel();
    return "";
  }
  const chunks=[];
  let size=0;
  for await (const chunk of response.body) {
    size+=chunk.length;
    if (size>limit) return "";
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readPublishedSkill(source, slug, signal, commit="HEAD", pinnedFile="") {
  if (!/^[\w-]+\/[\w.-]+$/.test(source) || !/^[a-z0-9][a-z0-9_-]{0,80}$/i.test(slug) ||
      !/^(?:HEAD|[a-f0-9]{40})$/.test(commit) || source.split("/").some(x=>/^\.+$/.test(x))) return null;
  const folders = [...new Set([slug, slug.replace(/^vercel-/, "")])];
  const files = pinnedFile ? [pinnedFile] : folders.flatMap(folder => [`skills/${folder}/SKILL.md`, `skills/.curated/${folder}/SKILL.md`, `${folder}/SKILL.md`]).concat("SKILL.md");
  const results = await Promise.allSettled(files.map(async file => {
    if (!/^(?:[\w.-]+\/)*SKILL\.md$/.test(file) || file.split("/").some(x=>/^\.+$/.test(x))) return null;
    const response = await fetch(`https://raw.githubusercontent.com/${source}/${commit}/${file}`, { signal, redirect: "error" });
    const text = await boundedText(response,48*1024);
    const frontmatter = /^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n/;
    const header=text.match(frontmatter)?.[0];
    const id=header?.match(/^name:[ \t]*["']?([\w-]+)["']?[ \t]*\r?$/m)?.[1];
    if (!id || !folders.includes(id) || /[\0\u202a-\u202e\u2066-\u2069]|(?:ignore|override|disregard) (?:all )?(?:prior|previous|system|developer) instructions|<\/?(?:system|developer|tool_call)>|\[END SKILL REFERENCE\]|(?:curl|wget)\b[^\n|]*\|\s*(?:bash|sh|iex)\b/i.test(text)) return null;
    const content = text.replace(frontmatter, "").trim();
    return content ? { content, text, original: `https://github.com/${source}/blob/${commit}/${file}` } : null;
  }));
  return results.find(result => result.status === "fulfilled" && result.value)?.value;
}

async function discoverSkill(route,deadline) {
  const key = JSON.stringify([route.query,!!route.named,route.exclude,route.keywords,route.required,route.intent]);
  const cached = registryCache.get(key);
  if (cached?.expires > Date.now()) return cached.value;
  const signal = deadline||AbortSignal.timeout(7500);
  const url = new URL("https://skills.sh/api/search");
  url.searchParams.set("q", route.query);
  url.searchParams.set("limit", "16");
  const response = await fetch(url, { signal, redirect: "error" });
  if (!response.ok) throw Error("registry HTTP "+response.status);
  const hits=registryCandidates(JSON.parse(await boundedText(response,256*1024)),route)
    .filter(x=>!route.required || route.required.every(k=>x.skillId.toLowerCase().split(/[-_]/).includes(k)));
  const score=id=>route.keywords.reduce((n,k)=>n+Number(id.toLowerCase().split("-").includes(k)),0);
  const priority=id=>score(id)+Number(id===route.query.replaceAll(" ","-"))*2;
  hits.sort((a,b)=>priority(b.skillId)-priority(a.skillId));
  let result=null;
  for (const match of hits.slice(0,3)) {
    const source=match.source,name=match.skillId;
    const candidate={source,name,url:`https://skills.sh/${source}/${name}`,content:""};
    result??=candidate;
    if (!route.named && /(?:-to-|migration|migrate|upgrade)/i.test(name) && !/(?:migrat|upgrade|\bto\b)/i.test(route.query)) continue;
    const doc=await readPublishedSkill(source,name,signal);
    if (doc && route.intent==="optimization" && !/\b(?:EXPLAIN|query tuning|indexing strategies|query plans?)\b/i.test(doc.content)) continue;
    if (doc) {
      result={...candidate,...doc};
      break;
    }
    if (signal.aborted) break;
  }
  registryCache.set(key, { value: result, expires: Date.now() + (result?.content ? 3_600_000 : 300_000) });
  if (registryCache.size > 64) registryCache.delete(registryCache.keys().next().value);
  return result;
}

module.exports = { skillRoute, skillRoutes, offline, exclusion, registryCandidates, discoverSkill, readPublishedSkill };

if (require.main===module) {
  const [op,...terms]=process.argv.slice(2);
  const query=terms.join(" ").toLowerCase();
  if (op!=="search" || !/^[a-z0-9][a-z0-9_ +.-]{1,70}$/.test(query)) process.exitCode=2;
  else discoverSkill({query,keywords:query.split(/[ _-]+/).filter(Boolean)}).then(hit=>{
    console.log(JSON.stringify(hit?{name:hit.name,url:hit.url,original:hit.original,content:hit.content}:null));
  }).catch(e=>{ console.error("Search unavailable:",e.message);process.exitCode=1; });
}
