using System;using System.Collections.Generic;using System.Runtime.InteropServices;using System.Web.Script.Serialization;using System.Diagnostics;using CdrTools;
class RealSame497 {
 static JavaScriptSerializer json=new JavaScriptSerializer();
 static Dictionary<string,object> Send(Bridge b,object value){var r=json.Deserialize<Dictionary<string,object>>(b.Dispatch(json.Serialize(value)));if(!Convert.ToBoolean(r["ok"]))throw new Exception(Convert.ToString(r["error"]));return r;}
 [STAThread]static int Main(){dynamic app=null,doc=null,original=null;bool started=false;try{
  try{app=Marshal.GetActiveObject("CorelDRAW.Application.27");}catch{app=Activator.CreateInstance(Type.GetTypeFromProgID("CorelDRAW.Application.27"));started=true;}
  if(app.Documents.Count>0)original=app.ActiveDocument;doc=app.CreateDocument();doc.Unit=3;Bridge b=Bridge.FromApplication((object)app);dynamic sample=null;
  for(int i=0;i<12;i++){dynamic s=doc.ActiveLayer.CreateRectangle2(i*15,10,10,10);s.Outline.Color=app.CreateRGBColor(i%2==0?255:0,0,i%2==0?0:255);if(i==0)sample=s;}
  sample.CreateSelection();var watch=Stopwatch.StartNew();var r=Send(b,new{command="selectSame",options=new{scope="page",fields=new[]{"outline"},tolerance=.01}});long fast=watch.ElapsedMilliseconds;
  if(Convert.ToInt32(r["count"])!=6||Convert.ToInt32(app.ActiveSelectionRange.Count)!=6)throw new Exception("Color match should select six red outlines");Console.WriteLine("PASS selective outline matching distinguishes red and blue: 6 of 12");
  Console.WriteLine("PERF out-of-process COM 12 objects selective="+fast+" ms");sample.CreateSelection();watch.Restart();try{Send(b,new{command="capture",scope="page"});Console.WriteLine("PERF full capture="+watch.ElapsedMilliseconds+" ms");}catch(Exception e){if(!e.Message.Contains("读取对象耗时过长"))throw;Console.WriteLine("PASS full capture bounded at "+watch.ElapsedMilliseconds+" ms instead of indefinite blocking");}
  sample.CreateSelection();r=Send(b,new{command="selectSame",options=new{scope="page",fields=new[]{"w","h"},tolerance=.01}});if(Convert.ToInt32(r["count"])!=12)throw new Exception("Size matching should include all twelve");Console.WriteLine("PASS width and height matching selects all twelve objects");return 0;
 }catch(Exception e){Console.Error.WriteLine(e);return 1;}finally{try{if(doc!=null){doc.Dirty=false;doc.Close();}}catch{}try{if(original!=null)original.Activate();}catch{}try{if(started&&app!=null&&app.Documents.Count==0)app.Quit();}catch{}}}
}
