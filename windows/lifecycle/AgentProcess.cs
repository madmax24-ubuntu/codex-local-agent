using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class AgentProcess {
    [StructLayout(LayoutKind.Sequential)] struct BasicInfo { public IntPtr a,b,c,d,pid,parent; }
    [StructLayout(LayoutKind.Sequential)] struct StartupInfo {
        public int cb; public string reserved,desktop,title;
        public int x,y,width,height,columns,rows,fill,flags;
        public short show,reservedSize; public IntPtr reservedPtr,input,output,error;
    }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process,thread; public int pid,tid; }
    [StructLayout(LayoutKind.Sequential)] struct Limits {
        public long processTime,jobTime; public uint flags;
        public UIntPtr minimum,maximum; public uint active; public UIntPtr affinity;
        public uint priority,scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong a,b,c,d,e,f; }
    [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
        public Limits basic; public IoCounters io; public UIntPtr processMemory,jobMemory,peakProcess,peakJob;
    }
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attributes,string name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int type,ref ExtendedLimits limits,int length);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32.dll", SetLastError=true,CharSet=CharSet.Unicode)] static extern bool CreateProcess(string application,StringBuilder command,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr environment,string directory,ref StartupInfo startup,out ProcessInfo process);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process,uint code);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle,uint milliseconds);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process,int type,ref BasicInfo info,int size,out int returned);

    static int Parent(Process process) {
        BasicInfo info=new BasicInfo(); int returned;
        if(NtQueryInformationProcess(process.Handle,0,ref info,Marshal.SizeOf(info),out returned)!=0) return 0;
        return info.parent.ToInt32();
    }
    static string Quote(string value) {
        if(value.Length>0 && value.IndexOfAny(new char[]{' ','\t','\n','\v','"'})<0) return value;
        StringBuilder text=new StringBuilder("\""); int slashes=0;
        foreach(char c in value) {
            if(c=='\\') { slashes++; continue; }
            text.Append('\\',c=='"'?slashes*2+1:slashes); text.Append(c); slashes=0;
        }
        text.Append('\\',slashes*2); return text.Append('"').ToString();
    }
    static string Resolve(string command) {
        if(File.Exists(command)) return Path.GetFullPath(command);
        foreach(string directory in (Environment.GetEnvironmentVariable("PATH")??"").Split(';')) {
            foreach(string suffix in new string[]{"",".exe",".com"}) {
                string candidate=Path.Combine(directory.Trim('"'),command+suffix);
                if(File.Exists(candidate)) return Path.GetFullPath(candidate);
            }
        }
        throw new FileNotFoundException("Executable not found",command);
    }
    public static int Main(string[] args) {
        IntPtr job=IntPtr.Zero; ProcessInfo child=new ProcessInfo();
        List<Process> owners=new List<Process>();
        try {
            bool detached=args.Length>0 && args[0]=="--detached";
            int offset=detached?1:0;
            if(args.Length>offset && args[offset]=="--") offset++;
            if(args.Length<=offset) throw new ArgumentException("Expected executable and arguments");
            if(!detached) {
                int id=Parent(Process.GetCurrentProcess());
                for(int depth=0;id>0 && depth<16;depth++) {
                    Process owner;
                    try { owner=Process.GetProcessById(id); IntPtr handle=owner.Handle; }
                    catch { break; }
                    if(depth>0 && owner.ProcessName.Equals("AgentProcess",StringComparison.OrdinalIgnoreCase)) { owner.Dispose(); break; }
                    if(depth==0 || owner.ProcessName.Equals("Code",StringComparison.OrdinalIgnoreCase)) owners.Add(owner);
                    int next=Parent(owner);
                    if(!owners.Contains(owner)) owner.Dispose();
                    if(next==id) break;
                    id=next;
                }
                if(owners.Count==0) throw new InvalidOperationException("Owner is unavailable");
            }
            job=CreateJobObject(IntPtr.Zero,null);
            if(job==IntPtr.Zero) throw new Win32Exception();
            ExtendedLimits limits=new ExtendedLimits(); limits.basic.flags=0x2000;
            if(!SetInformationJobObject(job,9,ref limits,Marshal.SizeOf(limits))) throw new Win32Exception();
            string executable=Resolve(args[offset]);
            StringBuilder command=new StringBuilder(Quote(executable));
            for(int i=offset+1;i<args.Length;i++) command.Append(' ').Append(Quote(args[i]));
            StartupInfo startup=new StartupInfo(); startup.cb=Marshal.SizeOf(startup); startup.flags=0x101;
            startup.input=GetStdHandle(-10); startup.output=GetStdHandle(-11); startup.error=GetStdHandle(-12);
            if(!CreateProcess(executable,command,IntPtr.Zero,IntPtr.Zero,true,0x08000004,IntPtr.Zero,null,ref startup,out child)) throw new Win32Exception();
            if(!AssignProcessToJobObject(job,child.process)) throw new Win32Exception();
            if(ResumeThread(child.thread)==uint.MaxValue) throw new Win32Exception();
            while(WaitForSingleObject(child.process,300)==258) foreach(Process owner in owners) if(owner.HasExited) return 0;
            uint exitCode;
            if(!GetExitCodeProcess(child.process,out exitCode)) throw new Win32Exception();
            return unchecked((int)exitCode);
        } catch(Exception error) { Console.Error.WriteLine("Agent lifecycle: "+error.Message); return 1; }
        finally {
            if(child.thread!=IntPtr.Zero) CloseHandle(child.thread);
            if(child.process!=IntPtr.Zero) { TerminateProcess(child.process,0); CloseHandle(child.process); }
            if(job!=IntPtr.Zero) CloseHandle(job);
            foreach(Process owner in owners) owner.Dispose();
        }
    }
}
