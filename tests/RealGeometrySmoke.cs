using System;using System.Collections.Generic;using System.Runtime.InteropServices;using System.Web.Script.Serialization;using CdrTools;
class RealGeometrySmoke {
 [ComImport,Guid("00000016-0000-0000-C000-000000000046"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]interface IMessageFilter{[PreserveSig]int HandleInComingCall(int a,IntPtr b,int c,IntPtr d);[PreserveSig]int RetryRejectedCall(IntPtr a,int elapsed,int reject);[PreserveSig]int MessagePending(IntPtr a,int b,int c);}
 class Filter:IMessageFilter{public int HandleInComingCall(int a,IntPtr b,int c,IntPtr d){return 0;}public int RetryRejectedCall(IntPtr a,int elapsed,int reject){return elapsed<15000?250:-1;}public int MessagePending(IntPtr a,int b,int c){return 2;}}
 [DllImport("ole32.dll")]static extern int CoRegisterMessageFilter(IMessageFilter filter,out IMessageFilter old);
 static JavaScriptSerializer json=new JavaScriptSerializer();
 static Dictionary<string,object> Send(Bridge b,object value){Console.WriteLine("CHECK "+value.GetType().GetProperty("command").GetValue(value,null));var r=json.Deserialize<Dictionary<string,object>>(b.Dispatch(json.Serialize(value)));if(!Convert.ToBoolean(r["ok"]))throw new Exception(Convert.ToString(r["error"]));return r;}
 [STAThread]static int Main(){IMessageFilter previous;CoRegisterMessageFilter(new Filter(),out previous);dynamic app=null,doc=null,original=null;
 try{app=Activator.CreateInstance(Type.GetTypeFromProgID("CorelDRAW.Application.27"));if(app.Documents.Count>0)original=app.ActiveDocument;doc=app.CreateDocument();doc.Unit=3;
 dynamic source=doc.ActiveLayer.CreateRectangle2(10,20,40,25);source.CreateSelection();var bridge=Bridge.FromApplication(app);var capture=Send(bridge,new{command="capture",scope="selection"});
 string id=Convert.ToString(source.StaticID);
 Send(bridge,new{command="execute",documentToken=capture["documentToken"],page=capture["page"],plan=new{kind="dimensions",sourceIds=new[]{id},color="#ed2435",font="Arial",fontSize=12,decimals=1,unit="mm",showUnit=true,dims=new[]{new{axis=0,x1=10,y1=45,x2=50,y2=45,textX=30,textY=55,text="40.0 mm"}}}});
 var typedDoc=(VGCore.Document)doc;VGCore.Shape label=null,line=null;
 foreach(VGCore.Shape s in typedDoc.ActiveLayer.Shapes){if(s.Type==VGCore.cdrShapeType.cdrTextShape)label=s;else if(s.Name.StartsWith("CDRTools.Dimension:")&&s.SizeHeight>5)line=s;}
 if(label==null||line==null||label.Text.Story.Text!="40.0 mm")throw new Exception("missing annotation");Console.WriteLine("PASS text format and native connectors");
 double before=line.SizeHeight;label.Move(0,15);double after=line.SizeHeight;if(after<before+10)throw new Exception("dimension did not extend with label: "+before+" -> "+after);
 Console.WriteLine("PASS moving number extends dimension: "+before+" -> "+after);
 doc.Undo(); // label movement
 Send(bridge,new{command="clearDimensions"});if(Convert.ToInt32(doc.ActiveLayer.Shapes.Count)!=1)throw new Exception("clear failed");
 Console.WriteLine("PASS clear dimensions retains source");
 source.Rotate(20);source.CreateSelection();capture=Send(bridge,new{command="capture",scope="selection"});dynamic frame=doc.ActiveLayer.CreateRectangle2(80,80,50,40);frame.Rotate(35);frame.CreateSelection();Send(bridge,new{command="capture",scope="selection"});
 double cx=Convert.ToDouble(frame.CenterX),cy=Convert.ToDouble(frame.CenterY),w=Convert.ToDouble(source.SizeWidth),h=Convert.ToDouble(source.SizeHeight);
 Send(bridge,new{command="execute",documentToken=capture["documentToken"],page=capture["page"],plan=new{kind="center",copy=false,powerClip=false,moves=new[]{new{id=id,frameId=Convert.ToString(frame.StaticID),x=cx-w/2,y=cy-h/2,w=w,h=h,rotation=15}}}});
 if(Math.Abs(Convert.ToDouble(source.RotationAngle)-35)>.01||Math.Abs(Convert.ToDouble(source.CenterX)-cx)>.01||Math.Abs(Convert.ToDouble(source.CenterY)-cy)>.01)throw new Exception("center angle mismatch");Console.WriteLine("PASS center follows 35 degree frame from 20 degree content");return 0;
 }catch(Exception e){Console.Error.WriteLine(e);return 1;}finally{if(doc!=null){doc.Dirty=false;doc.Close();}if(original!=null)original.Activate();}
 }
}
