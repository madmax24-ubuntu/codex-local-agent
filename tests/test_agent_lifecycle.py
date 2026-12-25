import ctypes
import http.client
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest


@unittest.skipUnless(sys.platform == 'win32', 'Windows process ownership')
class AgentLifecycleTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        compiler=Path(os.environ['WINDIR'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
        if not compiler.exists() or not shutil.which('node.exe'):
            raise unittest.SkipTest('C# compiler and Node required')
        directory=tempfile.TemporaryDirectory(prefix='agent-lifecycle-build-')
        cls.addClassCleanup(directory.cleanup)
        cls.runner=Path(directory.name)/'AgentProcess.exe'
        source=Path(__file__).resolve().parents[1]/'windows/lifecycle/AgentProcess.cs'
        subprocess.run([compiler,'/nologo','/target:exe','/platform:x64','/out:'+str(cls.runner),str(source)],check=True,capture_output=True)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='agent-lifecycle-test-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.node = shutil.which('node.exe')
        self.assertTrue(self.runner.exists())
        self.pids = self.root/'pids.txt'
        self.child = self.root/'child.cjs'
        self.child.write_text("const fs=require('fs'); fs.appendFileSync(process.argv[2],process.pid+'\\n'); if(process.argv[3]!=='leaf')require('child_process').spawn(process.execPath,[__filename,process.argv[2],'leaf'],{stdio:'ignore'}); setInterval(()=>{},1000);")

    def alive(self, pid):
        api = ctypes.WinDLL('kernel32', use_last_error=True)
        api.OpenProcess.restype = ctypes.c_void_p
        api.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint]
        api.CloseHandle.argtypes = [ctypes.c_void_p]
        handle = api.OpenProcess(0x100000, False, pid)
        if not handle:
            return False
        try:
            return api.WaitForSingleObject(handle, 0) == 258
        finally:
            api.CloseHandle(handle)

    def wait_for(self, test, timeout=6):
        end = time.monotonic()+timeout
        while time.monotonic() < end:
            if test():
                return
            time.sleep(.05)
        self.fail('Timed out waiting for expected process state')

    def ids(self):
        return [int(x) for x in self.pids.read_text().splitlines()] if self.pids.exists() else []

    def test_stdio_and_exit_code(self):
        code = "process.stdin.once('data',x=>{process.stdout.write(x);process.exitCode=7})"
        result = subprocess.run([self.runner,'--',self.node,'-e',code], input=b'pipe check',capture_output=True,timeout=6)
        self.assertEqual(result.stdout,b'pipe check')
        self.assertEqual(result.returncode,7)

    def test_owner_exit_closes_only_its_descendants(self):
        unrelated = subprocess.Popen([self.node,'-e','setInterval(()=>{},1000)'])
        self.addCleanup(lambda: (unrelated.terminate(), unrelated.wait(timeout=3)) if unrelated.poll() is None else None)
        owner_code = 'import subprocess,sys,time; subprocess.Popen(sys.argv[1:]); time.sleep(2)'
        owner = subprocess.Popen([sys.executable,'-c',owner_code,str(self.runner),'--',self.node,str(self.child),str(self.pids)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        self.addCleanup(lambda: owner.terminate() if owner.poll() is None else None)
        self.wait_for(lambda: len(self.ids())==2)
        ids = self.ids()
        owner.wait(timeout=5)
        self.wait_for(lambda: not any(self.alive(pid) for pid in ids))
        self.assertIsNone(unrelated.poll())

    def test_last_ui_connection_close_and_refresh(self):
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            port = sock.getsockname()[1]
        server = self.root/'server.cjs'
        server.write_text("require('child_process').spawn(process.execPath,[process.argv[2],process.argv[3]],{stdio:'ignore'});require('http').createServer((req,res)=>{res.writeHead(200,{'Content-Type':'text/event-stream'});res.write('data: ready\\n\\n')}).listen(Number(process.env.AGENT_UI_PORT),'127.0.0.1');process.on('SIGTERM',()=>process.exit(0));")
        preload = Path(__file__).resolve().parents[1]/'windows/lifecycle/ui_lifetime.cjs'
        env = dict(os.environ,AGENT_UI_PORT=str(port),AGENT_UI_CLOSE_DELAY_MS='600')
        env.pop('AGENT_UI_OWNER_PID',None)
        run = subprocess.Popen([self.runner,'--detached','--',self.node,'--require',str(preload),str(server),str(self.child),str(self.pids)],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        self.addCleanup(lambda: run.terminate() if run.poll() is None else None)
        self.wait_for(lambda: len(self.ids())==2)
        def connect():
            client=http.client.HTTPConnection('127.0.0.1',port,timeout=2)
            client.request('GET','/api/events')
            response=client.getresponse()
            self.addCleanup(response.close)
            self.addCleanup(client.close)
            return client,response
        first,a=connect()
        second,b=connect()
        a.close();first.close()
        time.sleep(.8)
        self.assertIsNone(run.poll())
        b.close();second.close()
        time.sleep(.15)
        third,c=connect()
        time.sleep(.8)
        self.assertIsNone(run.poll())
        c.close();third.close()
        run.wait(timeout=5)
        self.wait_for(lambda: not any(self.alive(pid) for pid in self.ids()))


if __name__ == '__main__':
    unittest.main()
