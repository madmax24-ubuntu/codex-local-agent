"use strict";
const vscode=require("vscode"),fs=require("node:fs"),path=require("node:path"),live=require("./live_preview");
function activate(ctx){
  const home=process.env.CODEX_HOME;
  if(!home||!path.isAbsolute(home))return;
  const watching=new Map(),visible=new Map();
  const viewers=new Map();
  async function scene(root,file){
    if(live.mode(home)!=="live")throw Error("Blender requires Live mode");
    const dir=live.channel(home,root);
    let child=viewers.get(root);
    if(!child){
      const exe=process.env.CODEX_PREVIEW_BLENDER;
      if(!exe||!path.isAbsolute(exe)||!fs.existsSync(exe))throw Error("Set CODEX_PREVIEW_BLENDER to your Blender executable or use a preview image");
      const inbox=path.join(dir,require("node:crypto").randomUUID()+".scene");
      child=require("node:child_process").spawn(exe,["--factory-startup","--disable-autoexec",file,"--python",path.join(__dirname,"preview_scene.py"),"--",root,inbox],{stdio:"ignore",windowsHide:false});
      child.inbox=inbox;
      viewers.set(root,child);
      child.once("exit",()=>viewers.delete(root));
      await new Promise((resolve,reject)=>{child.once("spawn",resolve);child.once("error",e=>{viewers.delete(root);reject(e)})});
      return "Blender viewer started";
    }
    const inbox=child.inbox,id=require("node:crypto").randomUUID(),reply=inbox+"."+id;
    if(fs.existsSync(inbox))throw Error("Viewer busy");
    fs.writeFileSync(inbox+".tmp",JSON.stringify({file,id,expires:Date.now()+4500}),{flag:"wx"});
    fs.renameSync(inbox+".tmp",inbox);
    for(let i=0;i<50;i++){
      await new Promise(resolve=>setTimeout(resolve,100));
      if(fs.existsSync(reply)){
        const status=fs.readFileSync(reply,"utf8");
        fs.unlinkSync(reply);
        return status;
      }
    }
    throw Error("Blender did not confirm the update. Check its window.");
  }
  let queue=Promise.resolve();
  const tabs=()=>vscode.window.tabGroups.all.map(g=>g.activeTab).filter(Boolean);
  const sameUri=(tab,dest,isUrl)=>{
    const uri=tab?.input?.uri;
    if(!uri)return false;
    if(isUrl)return uri.toString()===vscode.Uri.parse(dest).toString();
    return uri.scheme==="file"&&path.resolve(uri.fsPath).toLowerCase()===path.resolve(dest).toLowerCase();
  };
  async function display(root,target){
    const dest=live.check(root,target);
    if(path.isAbsolute(dest)&&/\.blend$/i.test(dest))return scene(root,dest);
    const url=/^https?:/i.test(dest);
    const activeMatch=tabs().find(t=>(visible.has(dest)&&t===visible.get(dest))||sameUri(t,dest,url));
    if(activeMatch){visible.set(dest,activeMatch);return "Already visible in VS Code"}
    const before=tabs(),active=vscode.window.tabGroups.activeTabGroup;
    const column=vscode.window.tabGroups.all.length>1?vscode.window.tabGroups.all.at(-1).viewColumn:vscode.ViewColumn.Beside;
    const uri=url?vscode.Uri.parse(dest):vscode.Uri.file(dest);
    if(url||/\.html?$/i.test(dest)){
      await vscode.commands.executeCommand("simpleBrowser.api.open",uri,{viewColumn:column,preserveFocus:true});
    }else{
      await vscode.commands.executeCommand("vscode.open",uri,{viewColumn:column,preserveFocus:true,preview:true});
    }
    let tab;
    for(let i=0;i<12;i++){
      await new Promise(resolve=>setTimeout(resolve,150));
      tab=tabs().find(t=>!before.includes(t))||tabs().find(t=>sameUri(t,dest,url));
      if(tab)break;
    }
    if(!tab)throw Error("Could not confirm a new preview tab");
    if(active.activeTab===tab&&before.length===1&&vscode.window.tabGroups.all.length===1&&active.tabs.length>1){
      await vscode.commands.executeCommand("workbench.action.moveEditorToRightGroup");
      tab=tabs().find(t=>!before.includes(t))||tabs().find(t=>sameUri(t,dest,url))||tab;
    }
    visible.set(dest,tab);
    return "Opened in VS Code";
  }
  function refresh(){
    const roots=new Set();
    if(vscode.workspace.isTrusted)for(const folder of vscode.workspace.workspaceFolders||[]){
      if(folder.uri.scheme!=="file")continue;
      try{roots.add(live.rootOf(folder.uri.fsPath))}catch{}
    }
    for(const [root,timer] of watching)if(!roots.has(root)){clearInterval(timer);watching.delete(root)}
    for(const root of roots){
      if(watching.has(root))continue;
      const dir=live.channel(home,root);
      fs.mkdirSync(dir,{recursive:true,mode:0o700});
      watching.set(root,setInterval(()=>{
        let files;
        try{files=fs.readdirSync(dir)}catch{return}
        for(const name of files){
          if(!/^[a-f0-9-]{36}\.json$/.test(name))continue;
          const file=path.join(dir,name);
          let data;
          try{
            if(fs.lstatSync(file).size>10000||!fs.lstatSync(file).isFile())continue;
            data=JSON.parse(fs.readFileSync(file,"utf8"));
            fs.unlinkSync(file);
          }catch{continue}
          queue=queue.then(async()=>{
            if(!watching.has(root)||!Number.isFinite(data?.expires)||data.expires<Date.now())return;
            let result;
            try{result=live.mode(home)==="background"?"Background mode":await display(root,data.target)}catch(e){result=e.message}
            fs.writeFileSync(file+".ack",result,{flag:"wx"});
          }).catch(()=>{});
        }
      },350));
    }
  }
  ctx.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(refresh),vscode.workspace.onDidGrantWorkspaceTrust(refresh),{dispose(){for(const timer of watching.values())clearInterval(timer);watching.clear()}});
  refresh();
}
module.exports={activate};
