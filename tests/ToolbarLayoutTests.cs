using System;
using System.IO;
using System.Linq;
using CdrTools;
class ToolbarLayoutTests {
 static void Assert(bool value,string text){if(!value)throw new Exception(text);Console.WriteLine("PASS "+text);}
 static int Main(){
  string root=Path.Combine(Path.GetTempPath(),"cdr-toolbar-test-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(root);
  try{
   string path=Path.Combine(root,"toolbar.json");var defaults=ToolbarLayout.Read(path);
   Assert(defaults.Length==14&&defaults.All(v=>v.visible&&!v.collapsed)&&!defaults.Any(v=>v.id=="settings"),"all tools default to horizontal toolbar without settings");
   var edited=defaults.Reverse().ToArray();edited.First(v=>v.id=="group").collapsed=true;edited.First(v=>v.id=="proof").visible=false;
   edited=edited.Concat(new[]{new ToolbarItem{id="settings",visible=false}}).ToArray(); // 旧配置残留的 settings 应被跳过
   var saved=ToolbarLayout.Save(edited,path);var read=ToolbarLayout.Read(path);
   Assert(saved.Length==14&&!saved.Any(v=>v.id=="settings"),"legacy settings entry is dropped, not rendered");
   Assert(read.First().id=="imagegen"&&read.First(v=>v.id=="group").collapsed&&!read.First(v=>v.id=="proof").visible,"order, more menu and hiding persist");
   var recovered=ToolbarLayout.Save(new[]{new ToolbarItem{id="group"},new ToolbarItem{id="group"},new ToolbarItem{id="legacy-unknown"}},path);
   Assert(recovered.Length==14&&recovered.Count(v=>v.id=="group")==1,"duplicates and unknown ids are skipped, missing ids restored");
   Assert(ToolbarLayout.Save(ToolbarLayout.Defaults(),path).All(v=>v.visible&&!v.collapsed),"restore default layout");return 0;
  }catch(Exception error){Console.Error.WriteLine(error);return 1;}
  finally{if(Path.GetDirectoryName(root)==Path.GetTempPath().TrimEnd('\\')&&Path.GetFileName(root).StartsWith("cdr-toolbar-test-"))Directory.Delete(root,true);}
 }
}
