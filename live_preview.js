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
  return {name:"live_preview",description:"Display mode "+mode(home)+". For visual work show a running localhost page early or a project image/render in VS Code. Reuse the project development server with hot reload. Live mode can show your generated .blend in a dedicated Blender viewer. Do not use for backend-only work. Opening is not validation. Provide the exact absolute VS Code workspace root.",inputSchema:{type:"object",properties:{root:{type:"string"},target:{type:"string",description:"http(s) loopback URL or absolute workspace image, HTML or generated .blend path"}},required:["root","target"],additionalProperties:false}};
}
async function show(args,home=__dirname){
  const reply=(text,isError=false)=>({content:[{type:"text",text}],isError});
  if(mode(home)==="background")return reply("Background mode. Keep work headless.");
  let request,ack;
  try{
    const root=rootOf(args?.root),target=check(root,args.target);
    if(/\.blend$/i.test(target)&&path.isAbsolute(target)&&mode(home)!=="live")throw Error("Use a preview image outside Live mode");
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
module.exports={mode,setMode,rootOf,check,channel,tool,show};
