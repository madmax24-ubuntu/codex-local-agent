"use strict";
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const modes=["auto","live","background"];
const setting=home=>path.join(home,"preview-mode.txt");
function mode(home=__dirname){
  try{
    const value=fs.readFileSync(setting(home),"utf8").trim();
    return modes.includes(value)?value:"background";
  }catch(e){return e.code==="ENOENT"?"auto":"background"}
}
function setMode(home,choice){
  const value=modes[Number(choice)-1]||String(choice).toLowerCase();
  if(!modes.includes(value))throw Error("Choose auto, live or background");
  fs.writeFileSync(setting(home),value+"\n");
  return value;
}
function rootOf(root){
  if(typeof root!=="string"||!path.isAbsolute(root)||/^[\\/]{2}/.test(root))throw Error("Use an absolute local workspace folder");
  const real=fs.realpathSync.native(root);
  if(!fs.statSync(real).isDirectory())throw Error("Expected workspace folder");
  return real;
}
function check(root,target){
  if(typeof target!=="string"||target.length>2048||/[\x00-\x1f]/.test(target))throw Error("Invalid preview target");
  if(/^https?:\/\//i.test(target)){
    const url=new URL(target);
    if(url.username||url.password||!["localhost","127.0.0.1","[::1]"].includes(url.hostname))throw Error("Only loopback preview URLs without credentials are allowed");
    return url.href;
  }
  if(!path.isAbsolute(target)||/^[\\/]{2}/.test(target))throw Error("Expected local URL or absolute file path");
  const file=fs.realpathSync.native(target),rel=path.relative(fs.realpathSync.native(root),file);
  if(path.isAbsolute(rel)||rel.split(path.sep)[0]===".."||!(/\.(?:html?|png|jpe?g|gif|webp|blend)$/i.test(file))||!fs.statSync(file).isFile())throw Error("Use an HTML, image or Blender file inside this workspace");
  return file;
}
const channel=(home,root)=>path.join(home,".live-preview",crypto.createHash("sha256").update(process.platform==="win32"?root.toLowerCase():root).digest("hex").slice(0,24));
function tool(home=__dirname){
  return {name:"live_preview",description:"Display mode "+mode(home)+". For visual work show a running localhost page early or a project image/render in VS Code. Reuse the project development server with hot reload. Show preview.png for Blender output. Open .blend only on explicit user request. Do not use for backend-only work. Opening is not validation. Provide the exact absolute VS Code workspace root.",inputSchema:{type:"object",properties:{interactive:{type:"boolean",description:"Only true when the user explicitly requests the Blender editor"},root:{type:"string"},target:{type:"string",description:"http(s) loopback URL or absolute workspace image, HTML or generated .blend path"}},required:["root","target"],additionalProperties:false}};
}
async function show(args,home=__dirname){
  const reply=(text,isError=false)=>({content:[{type:"text",text}],isError});
  if(mode(home)==="background")return reply("Background mode. Keep work headless.");
  let request,ack;
  try{
    const root=rootOf(args?.root);
    let target=check(root,args.target);
    if(/\.blend$/i.test(target)&&path.isAbsolute(target)&&mode(home)!=="live")throw Error("Use a preview image outside Live mode");
    if (/\.blend$/i.test(target) && args.interactive!==true) target=check(root,path.join(path.dirname(target),"preview.png"));
    const dir=channel(home,root),id=crypto.randomUUID();
    if(!fs.existsSync(dir))throw Error("Open this trusted folder in Portable VS Code with Live Preview enabled. Continue testing independently.");
    request=path.join(dir,id+".json");
    ack=request+".ack";
    fs.writeFileSync(request+".tmp",JSON.stringify({target,expires:Date.now()+6500}),{mode:0o600,flag:"wx"});
    fs.renameSync(request+".tmp",request);
    for(let i=0;i<80;i++){
      await new Promise(resolve=>setTimeout(resolve,100));
      if(fs.existsSync(ack)){
        const status=fs.readFileSync(ack,"utf8");
        return reply(status,!["Opened in VS Code","Already visible in VS Code","Blender viewer started","Updated Blender viewer"].includes(status));
      }
    }
    return reply("No response from this workspace. Continue with normal checks.",true);
  }catch(e){return reply(e.message,true)}
  finally{for(const file of [request,ack])if(file)try{fs.unlinkSync(file)}catch{}}
}
function latestOutput(items){
  if(!Array.isArray(items))return -1;
  for(let i=items.length-1;i>=0;i--){
    const item=items[i];
    if(item?.type==="reasoning")continue;
    if(item?.role==="developer"){
      const text=Array.isArray(item.content)?item.content.map(x=>x?.text).join(""):item.content;
      if(/^\s*<command_sessions>[\s\S]*<\/command_sessions>\s*$/.test(text))continue;
    }
    return item?.type==="function_call_output"?i:-1;
  }
  return -1;
}
function automaticPreview(home,log,open=show){
  const seen=new Set(),shown=new Set();
  function remember(set,key){
    set.add(key);
    if(set.size>512)set.delete(set.values().next().value);
  }
  return async function observe(body,root,thread,request){
    if(mode(home)!=="live"||!Array.isArray(body?.input)||!path.isAbsolute(root)||!thread||thread.startsWith("model:")||
       body.client_metadata?.["x-codex-parent-thread-id"]||body.tool_choice==="none"||
       /(?:без (?:окон|предпросмотра|показа)|не (?:показывай|открывай|запускай)|только в фоне|background only|headless only|no (?:windows|preview)|do not (?:open|show)|don't (?:open|show))/iu.test(request))return;
    const items=body.input;
    const actions=[];
    for(let i=latestOutput(items);i>=0;i--){
      const item=items[i];
      if(item?.type==="reasoning")continue;
      if(item?.type!=="function_call_output"||!item.call_id)break;
      const key=thread+":"+item.call_id;
      if(seen.has(key))continue;
      const call=items.findLast(x=>x.type==="function_call"&&x.call_id===item.call_id);
      if(!call)continue;
      remember(seen,key);
      let args;
      try{args=JSON.parse(call.arguments||"{}")}catch{continue}
      const name=call.name.split("__").at(-1);
      const ns=call.namespace||call.name;
      const text=(Array.isArray(item.output)?item.output.map(x=>x?.text||"").join("\n"):String(item.output||"")).slice(0,48000);
      if(/Error executing tool|Process exited with code [1-9]|"isError":\s*true/i.test(text))continue;
      if(name==="live_preview"||/background only|headless only|--no-preview/i.test(args.cmd||""))continue;
      const add=target=>{if(target)actions.push({name,target})};
      if(["exec_command","shell_command","write_stdin"].includes(name)){
        const command=args.cmd||args.command||"";
        const start=/(?:^|\s)["']?(?:npm|pnpm|yarn|bun|npx|vite|next|ng|astro|nuxt|quasar|flutter|deno|parcel|webpack|python3?\s+-m\s+http\.server)(?:\.cmd|\.exe|\.ps1)?["']?(?:\s|$)/i;
        if((name==="write_stdin"||start.test(command))&&/(?:vite\s+v|next\.js|webpack|astro\s+v|local:\s*https?:|development server|app running at)/i.test(text)){
          const clean=text.replace(/\x1b\[[0-9;]*m/g,"");
          const match=clean.match(/(?:local|app running at|development server|listening on)\s*:?\s*(https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{2,5})\/?(?=\s|$)/i);
          if(match)add(match[1]+"/");
        }
      }else if(/threejs/i.test(ns)&&["bridge_status","set_dev_port"].includes(name)){
        add(text.match(/Proxy:\s*https?:\/\/\S+\s*(?:→|->)\s*(https?:\/\/(?:localhost|127\.0\.0\.1):\d{2,5})\/?(?=\s|$)/i)?.[1]);
      }else if(/blender/i.test(ns)&&["build_asset","sample_character","validate_glb"].includes(name)&&typeof args.output==="string"){
        const report=(Array.isArray(item.output)?item.output:[]).find(x=>x?.text?.trim().startsWith("{"));
        let data;
        try{data=JSON.parse(report?.text||text)}catch{continue}
        if(data?.directory!==args.output||data.success===false||data.error||data.ok===false||!path.isAbsolute(args.output)||/^[\\/]{2}/.test(args.output))continue;
        const relative=path.relative(root,args.output);
        if(path.isAbsolute(relative)||relative.split(path.sep)[0]==="..")continue;
        const file=path.join(args.output,"preview.png");
        if(fs.existsSync(file)&&!fs.lstatSync(file).isSymbolicLink())add(file);
      }else if(/threejs|playwright|comfy/i.test(ns)&&/screenshot|generate_image|render_image/.test(name)){
        add(text.match(/(?:Saved to|Output file):\s*([^\r\n]+?\.(?:png|webp|jpe?g))\s*$/im)?.[1]);
      }
    }
    for(const {name,target} of actions){
      try{
        const dest=check(root,target),key=thread+":"+dest;
        if(shown.has(key))continue;
        remember(shown,key);
        const result=await Promise.resolve().then(()=>open({root,target:dest},home)).catch(()=>({isError:true}));
        if(result.isError)shown.delete(key);
        log("LIVE_PREVIEW tool="+name+" type="+(path.isAbsolute(dest)?path.extname(dest):"browser")+" ok="+Number(!result.isError));
      }catch{log("LIVE_PREVIEW skipped tool="+name)}
    }
  };
}
module.exports={mode,setMode,rootOf,check,channel,tool,show,automaticPreview,latestOutput};
