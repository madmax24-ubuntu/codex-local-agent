"use strict";

const router="call_mcp",help="mcp__task_plan__tool_help";
const object=x=>x!==null && typeof x==="object" && !Array.isArray(x);
const parse=x=>{try{return typeof x==="string"?JSON.parse(x):x}catch{return null}};
function matches(value,s,level=0){
  if(!s || level>16)return s!==false;
  if(s.enum && !s.enum.some(v=>JSON.stringify(v)===JSON.stringify(value)))return false;
  if(Object.hasOwn(s,"const") && s.const!==value)return false;
  if(s.anyOf && !s.anyOf.some(x=>matches(value,x,level+1)))return false;
  if(s.oneOf && !s.oneOf.some(x=>matches(value,x,level+1)))return false;
  if(s.allOf && !s.allOf.every(x=>matches(value,x,level+1)))return false;
  if(s.type && ![s.type].flat().some(t=>t==="object"?object(value):t==="array"?Array.isArray(value):t==="integer"?Number.isInteger(value):t==="null"?value===null:typeof value===t))return false;
  if(object(value)){
    if(s.required?.some(k=>!Object.hasOwn(value,k)))return false;
    for(const [k,v] of Object.entries(value)){
      if(Object.hasOwn(s.properties||{},k)){
        if(!matches(v,s.properties[k],level+1))return false;
      }else if(!matches(v,s.additionalProperties,level+1))return false;
    }
  }
  if(Array.isArray(value) && (value.length<s.minItems || value.length>s.maxItems || value.some(x=>!matches(x,s.items,level+1))))return false;
  if(typeof value==="number" && (value<s.minimum || value>s.maximum))return false;
  if(typeof value==="string" && (value.length<s.minLength || value.length>s.maxLength))return false;
  return true;
}

function pack(body,maps){
  if(["full","brief"].includes(process.env.CODEX_MCP_CATALOG) || !Array.isArray(body.tools) ||
     !body.tools.some(t=>t.name===help) || body.tools.some(t=>t.name===router))return 0;
  const entries=new Map(),alias=new Map(),groups=new Map(),keep=[];
  const selected=body.tool_choice?.name || body.tool_choice?.function?.name;
  for(const tool of body.tools){
    const ref=maps.namespaceByFlat.get(tool.name);
    if(!ref?.namespace.startsWith("mcp__") || ref.namespace==="mcp__task_plan" || tool.name===selected){
      keep.push(tool);
      continue;
    }
    const server=ref.namespace.slice(5).replace(/__$/,"");
    const id=server+"."+ref.name;
    const full=maps.functionByName.get(tool.name);
    if(!full || alias.has(id) || entries.has(tool.name))return 0;
    entries.set(tool.name,{id,full});
    alias.set(id,tool.name);
    const required=full.parameters?.required || [];
    const detail=String(tool.description||"").replace(/\s+/g," ").trim().split(/[.!?]\s/)[0];
    const short=detail.length<=54?detail:detail.slice(0,54).replace(/\s+\S*$/,"");
    if(!groups.has(server))groups.set(server,[]);
    groups.get(server).push([ref.name,required.join(","),short]);
  }
  if(!entries.size)return 0;
  const intro="Call one attached MCP tool. name = server.tool, args = JSON object. No shell or native tools here. For full schemas, unclear arguments or side effects first use mcp__task_plan__tool_help with name=server.tool. Respect tool restrictions and user permissions. Catalog by server: tool(required fields) purpose. Optional fields available via tool_help.\n";
  const list=n=>[...groups].map(([server,tools])=>server+":\n"+tools.map(([name,req,desc])=>name+"("+req+")"+(n?" "+desc.slice(0,n):"")).join("\n")).join("\n");
  let text=list(54);
  for(const length of [36,20,0])if(text.length>14900)text=list(length);
  const call={type:"function",name:router,description:intro+text,parameters:{type:"object",properties:{
    name:{type:"string",description:"Exact server.tool, e.g. blender.inspect_asset"},
    args:{type:"object",additionalProperties:true}
  },required:["name","args"],additionalProperties:false}};
  const saved=JSON.stringify(body.tools).length-JSON.stringify([...keep,call]).length;
  if(saved<0)return 0;
  const docs=new Set(),pending=new Map();
  if(Array.isArray(body.input))body.input=body.input.map(item=>{
    if(item?.type==="function_call_output" && pending.has(item.call_id)){
      const answer=typeof item.output==="string"?item.output:item.output?.[0]?.text;
      const name=pending.get(item.call_id);
      if(typeof answer==="string" && entries.has(name) && answer.includes(name) && answer.includes("parameters")){
        docs.add(name);
        const note="\n[Reference only. No operation ran. If the task requests execution, continue with call_mcp using name="+entries.get(name).id+" and args matching the schema. Respect permissions. If only documentation was requested, answer directly.]";
        if(typeof item.output==="string")return {...item,output:item.output+note};
        if(Array.isArray(item.output))return {...item,output:[...item.output,{type:"input_text",text:note}]};
      }
    }
    if(item?.type!=="function_call")return item;
    const args=parse(item.arguments);
    if(!object(args))return item;
    if(item.name===help && item.call_id)pending.set(item.call_id,alias.get(args.name)||args.name);
    const entry=entries.get(item.name);
    return entry?{...item,name:router,arguments:JSON.stringify({name:entry.id,args})}:item;
  });
  maps.catalog={entries,alias,docs};
  body.tools=[...keep,call].sort((a,b)=>a.name.localeCompare(b.name));
  return entries.size;
}

function resolve(item,maps){
  const cat=maps.catalog;
  if(!cat || item?.type!=="function_call" || item.name!==router)return item;
  const raw=parse(item.arguments);
  const id=typeof raw?.name==="string"?raw.name.trim():"";
  const key=cat.alias.get(id)||id;
  const entry=cat.entries.get(key);
  const args=parse(raw?.args);
  const risk=entry && /\b(?:irreversible|requires? (?:explicit|user)|ask (?:the )?user|charges?|billed|spends?|costs? money|confirmation|consent)\b/i.test(entry.full.description||"");
  const valid=entry && object(args) && Object.keys(raw).every(k=>k==="name" || k==="args") &&
    (!risk || cat.docs.has(key)) && matches(args,entry.full.parameters);
  const out={...item,name:valid?key:help,arguments:JSON.stringify(valid?args:{name:entry?key:"unknown_tool"})};
  delete out.namespace;
  return out;
}

function stream(tr,evt,convert){
  if(!tr.maps.catalog)return;
  const key=tr.itemKey(evt);
  if(!key)return;
  const pending=tr.catalogPending??=new Map();
  const route=evt.item?.type==="function_call" && evt.item.name===router;
  if(route && evt.type==="response.output_item.added"){
    pending.set(key,{args:evt.item.arguments||"",item:evt.item});
    return [];
  }
  const state=pending.get(key);
  if(state && evt.type==="response.function_call_arguments.delta"){
    state.args+=evt.delta||"";
    return [];
  }
  if(state && evt.type==="response.function_call_arguments.done"){
    if(typeof evt.arguments==="string")state.args=evt.arguments;
    return [];
  }
  if((route||state) && evt.type==="response.output_item.done"){
    pending.delete(key);
    const raw={...state?.item,...evt.item,name:router,arguments:evt.item.arguments||state?.args};
    const item=convert(raw,tr.maps);
    tr.sawToolCall=true;
    const index=evt.output_index??0;
    return [
      tr.event({type:"response.output_item.added",output_index:index,item:{...item,arguments:"",status:"in_progress"}}),
      tr.event({type:"response.function_call_arguments.done",output_index:index,item_id:item.id,call_id:item.call_id,arguments:item.arguments}),
      tr.event({...evt,item,output_index:index})
    ];
  }
}
module.exports={pack,resolve,stream,matches};
