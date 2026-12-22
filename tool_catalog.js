"use strict";

const fs=require("node:fs");
const path=require("node:path");
const help={
  name:"tool_help",
  description:"Read the full documentation and argument schema for one attached MCP tool by server.tool or exact name, e.g. comfy.generate_image. Use before unfamiliar or ambiguous calls. Does not execute it.",
  annotations:{readOnlyHint:true,openWorldHint:false},
  inputSchema:{type:"object",properties:{name:{type:"string",maxLength:256}},required:["name"],additionalProperties:false}
};

function lookup(name,file=process.env.CODEX_MCP_TOOL_CACHE || path.join(__dirname,"mcp-tool-cache.json")){
  const result=(text,isError=false)=>({isError,content:[{type:"text",text}]});
  if(typeof name!=="string" || !name.trim() || name.length>256)return result("Provide one attached tool name.",true);
  try{
    const matches=[];
    for(const ns of JSON.parse(fs.readFileSync(file,"utf8"))){
      if(ns?.type!=="namespace" || !ns.name?.startsWith("mcp__"))continue;
      for(const tool of ns.tools || []){
        const full=ns.name.replace(/__$/,"")+"__"+tool.name;
        if(full===name.trim() || ns.name.slice(5).replace(/__$/,"")+"."+tool.name===name.trim() || tool.name===name.trim())matches.push({name:full,description:tool.description,parameters:tool.parameters});
      }
    }
    if(matches.length===1)return result(JSON.stringify(matches[0]));
    if(matches.length>1)return result("Use the full name: "+matches.map(t=>t.name).join(", "),true);
  }catch{}
  return result("Schema unavailable. Check the exact name in the current tool list.",true);
}

const caution=/\b(?:destructive|irreversible|requires? (?:explicit|user)|ask (?:the )?user|charges?|billed|spends?|costs? money|confirmation|consent|do not|must not|never|permission)\b|нельзя|запрещ|согласие|разрешени/iu;
function brief(text){
  if(typeof text!=="string" || text.length<=240)return text;
  const lines=text.split(/\n\s*\n|(?<=[.!?])\s+(?=[A-ZА-Я])/u).map(x=>x.replace(/\s+/g," ").trim()).filter(Boolean);
  if(!lines.length || lines[0].length>380 || text.length>32000)return text;
  return [...new Set([lines[0],...lines.slice(1).filter(x=>caution.test(x))])].join(" ");
}

function project(body,maps){
  if(!Array.isArray(body.tools) || process.env.CODEX_MCP_CATALOG==="full" ||
      !body.tools.some(t=>t.name==="mcp__task_plan__tool_help"))return 0;
  let saved=0;
  body.tools=body.tools.map(t=>{
    if(!maps.namespaceByFlat.has(t.name) || !t.name.startsWith("mcp__") ||
        /^mcp__(task_plan|codebase_memory_mcp|microsoft_hcu|context7|node_repl)__/.test(t.name))return t;
    const desc=brief(t.description);
    if(!desc || desc.length>=t.description.length)return t;
    saved+=t.description.length-desc.length;
    return {...t,description:desc};
  });
  if(Array.isArray(body.input)){
    const calls=new Map(),explained=new Set();
    for(const it of body.input){
      if(it?.type==="function_call")calls.set(it.call_id,it.name);
      if(it?.type!=="function_call_output" || !it.call_id)continue;
      const name=calls.get(it.call_id);
      if(!name?.startsWith("mcp__") || name==="mcp__task_plan__tool_help")continue;
      const out=typeof it.output==="string"?it.output:it.output?.[0]?.text;
      if(typeof out!=="string" || !/(?:invalid (?:arguments|params)|schema validation|validation error|missing required (?:field|argument|parameter)|-32602\b)/i.test(out.slice(0,600)))continue;
      const full=maps.functionByName.get(name);
      if(!full || explained.has(name) || explained.size>=3)continue;
      const note="\n[Tool reference only. Correct arguments before retrying. Do not repeat a completed operation.]\n"+JSON.stringify({name,description:full.description,parameters:full.parameters});
      if(note.length>6500 || out.includes("[Tool reference only."))continue;
      explained.add(name);
      if(typeof it.output==="string")it.output+=note;
      else if(Array.isArray(it.output))it.output=[...it.output,{type:"input_text",text:note}];
    }
  }
  return saved;
}
module.exports={help,lookup,project,brief};
