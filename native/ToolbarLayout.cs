using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;
namespace CdrTools {
 public class ToolbarItem {public string id {get;set;} public bool visible {get;set;} public bool collapsed {get;set;}}
 public static class ToolbarLayout {
  // 设置由工具栏最前面的“千”打开，不再是工具栏项。
  public static readonly string[] Ids={"same","group","layout","replace","center","dimensions","unify","black","export","calc","check","proof","ocr","imagegen"};
  public static event Action Changed;
  public static int Revision {get;private set;}
  public static string PreferencePath;
  static string StorePath {get{return PreferencePath??Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),"CDRToolsPlugin","toolbar.json");}}
  // Other Corel host AppDomains/processes do not share static Changed events.
  public static string Stamp {get{try{var file=new FileInfo(StorePath);return file.Exists?file.LastWriteTimeUtc.Ticks+":"+file.Length:"missing";}catch{return "unavailable";}}}
  public static ToolbarItem[] Defaults(){return Ids.Select(id=>new ToolbarItem{id=id,visible=true}).ToArray();}
  public static ToolbarItem[] Validate(ToolbarItem[] values){
   if(values==null)throw new Exception("工具栏配置无效");
   // 旧配置里的 settings 与未知项直接跳过（而不是整体作废），保留用户其余排列。
   var seen=new HashSet<string>();var result=new List<ToolbarItem>();
   foreach(var item in values){if(item==null||!Ids.Contains(item.id)||!seen.Add(item.id))continue;result.Add(new ToolbarItem{id=item.id,visible=item.visible,collapsed=item.visible&&item.collapsed});}
   foreach(string id in Ids)if(!seen.Contains(id))result.Add(new ToolbarItem{id=id,visible=true});
   return result.ToArray();
  }
  public static ToolbarItem[] Read(string path=null){try{path=path??StorePath;if(!File.Exists(path)||new FileInfo(path).Length>16384)return Defaults();return Validate(new JavaScriptSerializer().Deserialize<ToolbarItem[]>(File.ReadAllText(path)));}catch{return Defaults();}}
  public static ToolbarItem[] Save(ToolbarItem[] input,string path=null){
   var values=Validate(input);path=path??StorePath;Directory.CreateDirectory(Path.GetDirectoryName(path));
   string temporary=path+"."+Guid.NewGuid().ToString("N")+".tmp";
   try{File.WriteAllText(temporary,new JavaScriptSerializer().Serialize(values),new UTF8Encoding(false));if(File.Exists(path))File.Replace(temporary,path,null);else File.Move(temporary,path);}finally{if(File.Exists(temporary))File.Delete(temporary);}
   Revision++;if(Changed!=null)Changed();return values;
  }
 }
}
