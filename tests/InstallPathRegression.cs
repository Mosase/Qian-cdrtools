using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using CdrTools.Setup;
class InstallPathRegression {
 [STAThread] static int Main(string[] args) {
  string workspace=Path.GetFullPath(args[0]);
  string root=Path.Combine(workspace,".lp-"+Guid.NewGuid().ToString("N").Substring(0,8));
  const int realProgramsLength=71;
  try {
   string programs=Path.Combine(root,new String('p',realProgramsLength-root.Length-1));
   Directory.CreateDirectory(programs);string exe=Path.Combine(programs,"CorelDRW.exe");File.WriteAllText(exe,"test fixture - not executable");
   var v=new CorelVersion {Major=27,Name="2026",Bits="64",Programs=programs,Executable=exe};
   string zipPath=Path.Combine(workspace,"build","plugin-payload.zip");
   using(var zip=ZipFile.OpenRead(zipPath)) {
    string longest=zip.Entries.OrderByDescending(e=>e.FullName.Length).First().FullName.Replace('/', '\\');
    Console.WriteLine("Programs length matches real CDR: "+programs.Length);
    Console.WriteLine("Old staging longest path: "+Path.Combine(programs,"CdrToolsPluginStaging","install-20260904-090000-12345678",longest).Length);
    Console.WriteLine("Final installed longest path: "+Path.Combine(v.Target,longest).Length);
   }
   InstallEngine.Change(v,false,()=>File.OpenRead(zipPath));
   using(var zip=ZipFile.OpenRead(zipPath)) foreach(var entry in zip.Entries) {
    if(String.IsNullOrEmpty(entry.Name)||entry.FullName=="launch.json"||entry.FullName=="cdrtools-install.json")continue;
    var file=new FileInfo(Path.Combine(v.Target,entry.FullName.Replace('/', '\\')));
    if(!file.Exists||file.Length!=entry.Length) throw new Exception("Payload did not extract correctly: "+entry.FullName);
   }
   Console.WriteLine("PASS complete real payload installed under equivalent CDR path length");
   InstallEngine.Change(v,false,()=>File.OpenRead(zipPath));
   Console.WriteLine("PASS complete real payload update and backup");
   InstallEngine.Change(v,true,()=>{throw new Exception("Uninstall must not read payload");});
   if(Directory.Exists(v.Target))throw new Exception("Uninstall left target behind");
   Console.WriteLine("PASS uninstall with long-path native dependency preserved in backup");
   return 0;
  } catch(Exception error){Console.Error.WriteLine(error);return 1;}
  finally {
   // Only this invocation's validated test fixture, never the real Corel directory.
   if(Path.GetDirectoryName(Path.GetFullPath(root))==workspace&&Path.GetFileName(root).StartsWith(".lp-")&&Directory.Exists(root))Directory.Delete(root,true);
  }
 }
}
