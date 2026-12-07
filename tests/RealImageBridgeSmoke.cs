using System;using System.IO;using System.Collections.Generic;using System.Web.Script.Serialization;
using CdrTools;
class RealImageBridgeSmoke {
 static JavaScriptSerializer json=new JavaScriptSerializer();
 static Dictionary<string,object> Send(Bridge bridge,object value,bool success=true){var r=json.Deserialize<Dictionary<string,object>>(bridge.Dispatch(json.Serialize(value)));if(Convert.ToBoolean(r["ok"])!=success)throw new Exception(Convert.ToString(r.ContainsKey("error")?r["error"]:"Unexpected success"));return r;}
 [STAThread]static int Main(string[] args){dynamic app=null,doc=null,original=null;string root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),"CDRToolsPlugin","image-jobs","job-"+Guid.NewGuid());Directory.CreateDirectory(root);
 try{app=Activator.CreateInstance(Type.GetTypeFromProgID("CorelDRAW.Application.27"));if(app.Documents.Count>0)original=app.ActiveDocument;
  doc=app.CreateDocument();doc.Unit=3;dynamic options=app.CreateStructImportOptions();dynamic filter=doc.ActiveLayer.ImportEx(Path.GetFullPath(args[0]),802,options);filter.Finish();dynamic source=app.ActiveShape;source.SetSize(48,32);source.CenterX=60;source.CenterY=80;source.CreateSelection();string sourceId=Convert.ToString(source.StaticID);
  var bridge=Bridge.FromApplication(app);string sourcePath=Path.Combine(root,"source.png"),outputPath=Path.Combine(root,"generated.png");
  var info=Send(bridge,new{command="imageCapture",path=sourcePath});if(!File.Exists(sourcePath))throw new Exception("No exported bitmap");
  if(Math.Abs(Convert.ToDouble(info["w"])-48)>.001||Math.Abs(Convert.ToDouble(info["h"])-32)>.001)throw new Exception("Wrong source dimensions");Console.WriteLine("PASS real CDR selected bitmap export and 48 x 32 mm snapshot");
  File.Copy(Path.GetFullPath(args[0]),outputPath);string token=Convert.ToString(info["token"]);
  source.CenterX=65;Send(bridge,new{command="imageImport",token=token,path=outputPath},false);if(doc.ActivePage.Shapes.Count!=1)throw new Exception("Changed source was imported");source.CenterX=60;Console.WriteLine("PASS moved source rejected without import");
  Send(bridge,new{command="imageImport",token=token,path=outputPath});dynamic result=app.ActiveShape;
  if(doc.ActivePage.Shapes.Count!=2||Convert.ToString(result.StaticID)==sourceId)throw new Exception("Original not preserved");
  if(Math.Abs(Convert.ToDouble(result.SizeWidth)-48)>.001||Math.Abs(Convert.ToDouble(result.SizeHeight)-32)>.001||Math.Abs(Convert.ToDouble(result.CenterX)-60)>.001||Math.Abs(Convert.ToDouble(result.CenterY)-80)>.001)throw new Exception("Imported geometry mismatch");
  Console.WriteLine("Z order: generated="+Convert.ToString(result.ZOrder)+", source="+Convert.ToString(source.ZOrder));
  if(Convert.ToString(source.Layer.Shapes.Item(1).StaticID)!=Convert.ToString(result.StaticID))throw new Exception("Generated image not above original");Console.WriteLine("PASS generated bitmap imported at original size/center, directly above original");
  Send(bridge,new{command="imageImport",token=token,path=outputPath},false);Console.WriteLine("PASS duplicate import token rejected");
  doc.Undo();if(doc.ActivePage.Shapes.Count!=1)throw new Exception("Undo did not restore original");Console.WriteLine("PASS one-step undo retains original bitmap");return 0;
 }catch(Exception e){Console.Error.WriteLine(e);return 1;}finally{if(doc!=null){doc.Dirty=false;doc.Close();}if(original!=null)original.Activate();foreach(string file in new[]{"source.png","generated.png"}){string path=Path.Combine(root,file);if(File.Exists(path))File.Delete(path);}Directory.Delete(root);}
 }
}
