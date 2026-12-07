using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using CdrTools.Setup;
class InstallerTests {
 static int passed;
 static void Check(bool value,string text){if(!value)throw new Exception(text);Console.WriteLine("PASS "+text);passed++;}
 static void Reject(Action action,string text){try{action();}catch(IOException){Check(true,text);return;}throw new Exception("Expected rejection: "+text);}
 static Stream Payload(bool malformed=false){
  var stream=new MemoryStream();using(var zip=new ZipArchive(stream,ZipArchiveMode.Create,true))foreach(var name in malformed?new[]{"../escape.txt"}:new[]{"CdrTools.Docker.dll","AppUI.xslt","UserUI.xslt","Coreldrw.addon","Runtime/CDR Plugin Runtime.exe","Runtime/resources/app.asar"})using(var writer=new StreamWriter(zip.CreateEntry(name).Open()))writer.Write("fixture");stream.Position=0;return stream;
 }
 static Stream TooLongPayload(){var stream=new MemoryStream();using(var zip=new ZipArchive(stream,ZipArchiveMode.Create,true)){using(var writer=new StreamWriter(zip.CreateEntry("first.txt").Open()))writer.Write("must not be extracted before preflight");using(var writer=new StreamWriter(zip.CreateEntry(new String('x',190)+".bin").Open()))writer.Write("too long");}stream.Position=0;return stream;}
 [STAThread] static int Main(string[] args){
  string root=Path.Combine(Path.GetTempPath(),"cdr-native-installer-test-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(root);
  try{
   var version=new CorelVersion {Major=27,Name="2026",Bits="64",Programs=Path.Combine(root,"Programs64")};Directory.CreateDirectory(version.Programs);version.Executable=Path.Combine(version.Programs,"CorelDRW.exe");File.WriteAllText(version.Executable,"fixture");
   Reject(()=>InstallEngine.Change(version,false,()=>Payload(true)),"zip traversal rejected");Check(!File.Exists(Path.Combine(root,"escape.txt")),"no escaped file");
   InstallEngine.Change(version,false,()=>Payload());Check(InstallEngine.IsOwned(version.Target),"install creates owned plugin");
   Check(File.ReadAllText(Path.Combine(version.Target,"launch.json")).Contains("Runtime"),"launcher uses installed internal runtime");
   File.WriteAllText(Path.Combine(version.Target,"preserve.txt"),"old plugin");
   try {InstallEngine.Change(version,false,TooLongPayload);throw new Exception("Long payload should be rejected");}catch(IOException error){Check(error.Message.Contains("过长的组件路径"),"long paths rejected with actionable preflight error");}
   Check(File.ReadAllText(Path.Combine(version.Target,"preserve.txt"))=="old plugin","path preflight does not modify installed plugin");
   Check(!Directory.GetDirectories(version.Programs,".ct-*").Any(d=>Path.GetFileName(d)!=".ct-backup"),"failed preflight recycles its staging directory");
   Reject(()=>InstallEngine.Change(version,false,()=>Payload(true)),"failed update rejected");Check(File.ReadAllText(Path.Combine(version.Target,"preserve.txt"))=="old plugin","failed update preserves working plugin");
   InstallEngine.Change(version,false,()=>Payload());Check(Directory.GetFiles(InstallEngine.BackupRoot(version),"preserve.txt",SearchOption.AllDirectories).Length==1,"update backup retained");
   InstallEngine.Change(version,true,()=>{throw new Exception("uninstall must not read payload");});Check(!Directory.Exists(version.Target),"uninstall removes only installed plugin");
   Directory.CreateDirectory(version.Target);File.WriteAllText(Path.Combine(version.Target,"user.txt"),"user");Reject(()=>InstallEngine.Change(version,false,()=>Payload()),"foreign directory install blocked");Reject(()=>InstallEngine.Change(version,true,()=>Payload()),"foreign directory uninstall blocked");
   Check(File.ReadAllText(Path.Combine(version.Target,"user.txt"))=="user","unrelated files preserved");
   var old=new CorelVersion {Major=14,Programs=version.Programs,Executable=version.Executable};Reject(()=>InstallEngine.Change(old,false,()=>Payload()),"unsupported X4 installation blocked");
   old.Major=17;Reject(()=>InstallEngine.Change(old,false,()=>Payload()),"X7 installation disabled");
   var app=new Application();var window=new InstallerWindow();var content=(FrameworkElement)window.Content;
   content.Margin=new Thickness(0);content.Width=632;content.Height=632;((Panel)content).Background=window.Background;content.Measure(new Size(632,632));content.Arrange(new Rect(0,0,632,632));content.UpdateLayout();
   var image=new RenderTargetBitmap(632,632,96,96,PixelFormats.Pbgra32);image.Render(content);var encoder=new PngBitmapEncoder();encoder.Frames.Add(BitmapFrame.Create(image));
   if(args.Length>0){Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(args[0])));using(var file=File.Create(args[0]))encoder.Save(file);}
   Check(InstallEngine.Discover().Any(v=>v.Major==27),"installed CorelDRAW 2026 detected read-only");
   Console.WriteLine("INSTALLER TESTS PASSED: "+passed);return 0;
  }catch(Exception e){Console.Error.WriteLine(e);return 1;}
  finally{string resolved=Path.GetFullPath(root);if(Path.GetDirectoryName(resolved)==Path.GetTempPath().TrimEnd('\\')&&Path.GetFileName(resolved).StartsWith("cdr-native-installer-test-"))Directory.Delete(resolved,true);}
 }
}
