"use strict";

if(!process.env.AGENT_UI_OWNER_PID) {
  process.env.AGENT_UI_OWNER_PID=String(process.pid);
  const http=require('node:http');
  const emit=http.Server.prototype.emit;
  const port=Number(process.env.AGENT_UI_PORT);
  const delay=Number(process.env.AGENT_UI_CLOSE_DELAY_MS)||12000;
  const clients=new Set();
  let timer;
  let stopping=false;
  const attach=connection=>{
    clearTimeout(timer);
    clients.add(connection);
    connection.once('close',()=>{
      clients.delete(connection);
      if(clients.size || stopping) return;
      timer=setTimeout(()=>{
        if(clients.size || stopping) return;
        stopping=true;
        setTimeout(()=>process.exit(0),8000).unref();
        if(process.listenerCount('SIGTERM')) process.emit('SIGTERM');
        else process.exit(0);
      },delay);
    });
  };
  http.Server.prototype.emit=function(event,...args){
    if(this.address()?.port===port){
      if(event==='request' && args[0].method==='GET' && args[0].url?.split('?')[0]==='/api/events') attach(args[1]);
      if(event==='upgrade' && args[0].url?.startsWith('/api/')) {
        const socket=args[1];
        const write=socket.write;
        socket.write=function(chunk,...rest){
          const header=String(chunk).slice(0,128);
          if(header.startsWith('HTTP/')) {
            socket.write=write;
            if(/^HTTP\/1\.[01] 101\b/.test(header)) attach(socket);
          }
          return write.call(this,chunk,...rest);
        };
      }
    }
    return emit.call(this,event,...args);
  };
}
