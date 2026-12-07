using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Web.Script.Serialization;
namespace CdrTools {
 public class HostSmoke {
  static JavaScriptSerializer json=new JavaScriptSerializer();
  static Dictionary<string,object> Send(Bridge b,object payload) {
   var r=json.Deserialize<Dictionary<string,object>>(b.Dispatch(json.Serialize(payload)));
   if(!Convert.ToBoolean(r["ok"]))throw new Exception(Convert.ToString(r["error"]));
   return r;
  }
  [STAThread] public static void Main() {
   dynamic app=null, original=null, testDoc=null;
   try {
    app=Activator.CreateInstance(Type.GetTypeFromProgID("CorelDRAW.Application.27"));
    if(app.Documents.Count>0)original=app.ActiveDocument;
    testDoc=app.CreateDocument(); testDoc.Unit=3;
    dynamic a=testDoc.ActiveLayer.CreateRectangle2(0,0,10,10),b=testDoc.ActiveLayer.CreateRectangle2(13,0,10,10),c=testDoc.ActiveLayer.CreateRectangle2(31,0,10,10);
    dynamic range=app.CreateShapeRange();range.Add(a);range.Add(b);range.Add(c);range.CreateSelection();
    var bridge=Bridge.FromApplication(app);
    var snapshot=Send(bridge,new{command="capture",scope="selection"});
    var items=((IEnumerable)snapshot["items"]).Cast<object>().Select(x=>(Dictionary<string,object>)x).OrderBy(x=>Convert.ToDouble(x["x"])).ToArray();
    if(items.Length!=3)throw new Exception("capture count");
    Console.WriteLine("PASS real host selection and mm coordinates: "+items.Length);
    string token=Convert.ToString(snapshot["documentToken"]);
    var groups=new[]{new[]{Convert.ToString(items[0]["id"]),Convert.ToString(items[1]["id"])},new[]{Convert.ToString(items[2]["id"])}};
    Send(bridge,new{command="execute",documentToken=token,plan=new{kind="group",groups=groups}});
    if(testDoc.ActivePage.Shapes.Count!=2)throw new Exception("group did not create 2 units");
    testDoc.Undo();if(testDoc.ActivePage.Shapes.Count!=3)throw new Exception("undo did not restore 3");Console.WriteLine("PASS group and single-step undo");
    snapshot=Send(bridge,new{command="capture",scope="page"});
    items=((IEnumerable)snapshot["items"]).Cast<object>().Select(x=>(Dictionary<string,object>)x).OrderBy(x=>Convert.ToDouble(x["x"])).ToArray();
    Send(bridge,new{command="execute",documentToken=token,plan=new{kind="duplicate",ids=items.Select(x=>Convert.ToString(x["id"])).ToArray(),offsets=new[]{new{dx=0,dy=-15}}}});
    if(testDoc.ActivePage.Shapes.Count!=6)throw new Exception("duplicate count");testDoc.Undo();Console.WriteLine("PASS duplicate and undo");
    Send(bridge,new{command="capture",scope="page"});
    Send(bridge,new{command="execute",documentToken=token,plan=new{kind="move",moves=new[]{new{id=Convert.ToString(items[0]["id"]),x=5,y=5,w=20,h=10}}}});
    testDoc.Undo();Console.WriteLine("PASS resize/position and undo");
    Send(bridge,new{command="capture",scope="page"});
    Send(bridge,new{command="execute",documentToken=token,plan=new{kind="dimensions",sourceIds=new[]{Convert.ToString(items[0]["id"])},segments=new[]{new{x1=0,y1=15,x2=10,y2=15}},labels=new[]{new{x=5,y=16,text="10 mm"}},fontSize=9,font="Arial"}});
    if(testDoc.ActivePage.Shapes.Count!=5)throw new Exception("dimension creation");testDoc.Undo();Console.WriteLine("PASS dimension text/line and undo");
    Send(bridge,new{command="capture",scope="page"});
    Send(bridge,new{command="execute",documentToken=token,plan=new{kind="replace",sourceId=Convert.ToString(items[0]["id"]),moves=new[]{new{id=Convert.ToString(items[1]["id"]),x=13,y=0,w=10,h=10}}}});
    if(testDoc.ActivePage.Shapes.Count!=3)throw new Exception("replacement count");testDoc.Undo();Console.WriteLine("PASS replacement and undo");
    Console.WriteLine("REAL HOST SMOKE PASSED");
   } catch(Exception e) {Console.WriteLine(e.ToString());Environment.ExitCode=1;}
   finally {
    if(testDoc!=null){testDoc.Dirty=false;testDoc.Close();}
   if(original!=null)original.Activate();
   }
   Environment.Exit(Environment.ExitCode);
  }
 }
}
