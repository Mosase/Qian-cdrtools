using System;using System.IO;using System.Linq;using System.Collections;using System.Collections.Generic;using System.Runtime.InteropServices;using System.Web.Script.Serialization;using CdrTools;
class RealNativeDimensions {
 [ComImport,Guid("00000016-0000-0000-C000-000000000046"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]interface IMessageFilter{[PreserveSig]int HandleInComingCall(int a,IntPtr b,int c,IntPtr d);[PreserveSig]int RetryRejectedCall(IntPtr a,int elapsed,int reject);[PreserveSig]int MessagePending(IntPtr a,int b,int c);}
 class Filter:IMessageFilter{public int HandleInComingCall(int a,IntPtr b,int c,IntPtr d){return 0;}public int RetryRejectedCall(IntPtr a,int elapsed,int reject){return elapsed<12000?200:-1;}public int MessagePending(IntPtr a,int b,int c){return 2;}}
 [DllImport("ole32.dll")]static extern int CoRegisterMessageFilter(IMessageFilter filter,out IMessageFilter old);
 static JavaScriptSerializer json=new JavaScriptSerializer();
 static Dictionary<string,object> Send(Bridge b,object value){var r=json.Deserialize<Dictionary<string,object>>(b.Dispatch(json.Serialize(value)));if(!Convert.ToBoolean(r["ok"]))throw new Exception(Convert.ToString(r["error"]));return r;}
 static Dictionary<string,object> First(Dictionary<string,object> r){return (Dictionary<string,object>)((IEnumerable)r["items"]).Cast<object>().First();}
 static void Check(bool value,string message){if(!value)throw new Exception(message);Console.WriteLine("PASS "+message);}
 static dynamic Frame(dynamic app,dynamic doc,double x,double y,double length,double thickness,double angle){double a=angle*Math.PI/180,dx=Math.Cos(a),dy=Math.Sin(a);dynamic curve=doc.CreateCurve();dynamic sub=curve.CreateSubPath(x,y);sub.AppendLineSegment(x+length*dx,y+length*dy);sub.AppendLineSegment(x+length*dx-thickness*dy,y+length*dy+thickness*dx);sub.AppendLineSegment(x-thickness*dy,y+thickness*dx);sub.Closed=true;return doc.ActiveLayer.CreateCurve(curve);}
 [STAThread]static int Main(string[] args){IMessageFilter old;CoRegisterMessageFilter(new Filter(),out old);dynamic app=null,doc=null,original=null;try{
  app=Activator.CreateInstance(Type.GetTypeFromProgID("CorelDRAW.Application.27"));if(app.Documents.Count>0)original=app.ActiveDocument;doc=app.CreateDocument();doc.Unit=3;Bridge bridge=Bridge.FromApplication((object)app);
  dynamic frame=Frame(app,doc,40,25,27.85,1.5,88);frame.CreateSelection();var capture=Send(bridge,new{command="capture",scope="selection",extremes=true,tilt=true});var dto=First(capture);
  Check(Math.Abs(Convert.ToDouble(frame.RotationAngle))<.001,"curve frame has recorded rotation zero");Check(Math.Abs(Convert.ToDouble(dto["angle"])-88)<.001,"vertical frame detected as 88 degrees, not -2");Check(dto.ContainsKey("topX"),"curve extrema are available");
  dynamic other=Frame(app,doc,20,34,27.03,2,-3.25);other.CreateSelection();var tilted=First(Send(bridge,new{command="capture",scope="selection",tilt=true}));Check(Math.Abs(Convert.ToDouble(tilted["angle"])+3.25)<.001,"fractional baked curve angle preserved");
  dynamic cubic=doc.CreateCurve();dynamic sub=cubic.CreateSubPath(0,0);sub.AppendCurveSegment2(20,0,0,20,20,20,false);dynamic arch=doc.ActiveLayer.CreateCurve(cubic);arch.CreateSelection();var extremes=First(Send(bridge,new{command="capture",scope="selection",extremes=true}));Check(Math.Abs(Convert.ToDouble(extremes["topX"])-10)<.001&&Math.Abs(Convert.ToDouble(extremes["h"])-15)<.001,"Bezier interior highest point calculated analytically");arch.Delete();
  dynamic text=doc.ActiveLayer.CreateArtisticText(0,0,"MP39002J 220");text.CreateSelection();var source=First(Send(bridge,new{command="capture",scope="selection"}));
  double cx=Convert.ToDouble(frame.CenterX),cy=Convert.ToDouble(frame.CenterY),w=Convert.ToDouble(text.SizeWidth),h=Convert.ToDouble(text.SizeHeight);
  Send(bridge,new{command="execute",documentToken=capture["documentToken"],page=capture["page"],plan=new{kind="center",copy=false,powerClip=false,moves=new[]{new{id=source["id"],frameId=dto["id"],x=cx-w/2,y=cy-h/2,w=w,h=h,rotation=88}}}});
  Check(Math.Abs(Convert.ToDouble(text.RotationAngle)-88)<.001,"text rotates along actual vertical frame");text.Delete();
  frame.CreateSelection();capture=Send(bridge,new{command="capture",scope="selection",extremes=true});dto=First(capture);double x=Convert.ToDouble(dto["x"]),y=Convert.ToDouble(dto["y"]),fw=Convert.ToDouble(dto["w"]),fh=Convert.ToDouble(dto["h"]);
  Send(bridge,new{command="execute",documentToken=capture["documentToken"],page=capture["page"],plan=new{kind="dimensions",sourceIds=new[]{dto["id"]},color="#ed2435",font="Arial",fontSize=12,dims=new[]{new{axis=0,x1=x,y1=Convert.ToDouble(dto["leftY"]),x2=x+fw,y2=Convert.ToDouble(dto["rightY"]),textX=x+fw/2,textY=y+fh+8,text=fw.ToString("F2")+" mm"},new{axis=1,x1=Convert.ToDouble(dto["bottomX"]),y1=y,x2=Convert.ToDouble(dto["topX"]),y2=y+fh,textX=x-12,textY=y+fh/2,text=fh.ToString("F2")+" mm"}}}});
  int dimensions=0;foreach(dynamic shape in doc.ActiveLayer.Shapes){if(!Convert.ToString(shape.Name).StartsWith("CDRTools.Dimension:")||Convert.ToInt32(shape.Type)!=14)continue;
   try{dynamic dimension=shape.Dimension;if(dimension==null)continue;dimensions++;
    double oldY=Convert.ToDouble(dimension.Linear.TextY),oldX=Convert.ToDouble(dimension.Linear.TextX);
    dynamic label=dimension.TextShape;label.Move(3,4);
    Console.WriteLine("LABEL "+oldX+","+oldY+" -> "+dimension.Linear.TextX+","+dimension.Linear.TextY+" center="+label.CenterX+","+label.CenterY);
    bool horizontal=Convert.ToInt32(dimension.Linear.Type)==0;
    Check(horizontal?Math.Abs(Convert.ToDouble(dimension.Linear.TextY)-oldY-4)<.01:Math.Abs(Convert.ToDouble(dimension.Linear.TextX)-oldX-3)<.01,"native dimension line follows label in the measured direction");
   }catch(Microsoft.CSharp.RuntimeBinder.RuntimeBinderException){}
  }
  Check(dimensions==2,"two native dimensions, no static line fallback");Check(!Convert.ToBoolean(app.Optimization),"redraw optimization restored");
  bool rejected=false;try{Send(bridge,new{command="execute",documentToken=capture["documentToken"],page=capture["page"],plan=new{kind="dimensions",sourceIds=new[]{dto["id"]},color="invalid",dims=new object[0]}});}catch{rejected=true;}
  Check(rejected&&!Convert.ToBoolean(app.Optimization),"failed operation restores redraw state");
  int retained=0;foreach(dynamic shape in doc.ActiveLayer.Shapes)if(Convert.ToInt32(shape.Type)==14)retained++;
  Check(retained==2,"failed replacement keeps prior native dimensions");
  string output=Path.GetFullPath(args[0]);Directory.CreateDirectory(output);doc.ActivePage.Shapes.All().CreateSelection();var exported=Send(bridge,new{command="exportImage",scope="selection",autoName=true,format="png",dpi=180,transparent=false,smooth=true,directory=output});
  Check(Path.GetFileName(Convert.ToString(exported["path"])).StartsWith(DateTime.Now.ToString("yyMMdd")+"_"),"date_serial export naming");Console.WriteLine("ARTIFACT "+exported["path"]);
  var second=Send(bridge,new{command="exportImage",scope="selection",autoName=true,format="png",dpi=72,transparent=false,smooth=true,directory=output});Check(!Object.Equals(second["path"],exported["path"]),"existing export is retained and serial advances");
  Send(bridge,new{command="clearDimensions"});Check(Convert.ToInt32(doc.ActiveLayer.Shapes.Count)==2,"clear annotations keeps both source frames");
  dynamic grouped=doc.ActiveLayer.Shapes.All().Group();grouped.CreateSelection();var groupDto=First(Send(bridge,new{command="capture",scope="selection",extremes=true}));Check(groupDto.ContainsKey("topX")&&Math.Abs(Convert.ToDouble(groupDto["topX"])-Convert.ToDouble(dto["topX"]))<.001,"group extrema follow the highest member, not the group box corner");return 0;
 }catch(Exception e){Console.Error.WriteLine(e);return 1;}finally{if(doc!=null){doc.Dirty=false;doc.Close();}if(original!=null)original.Activate();}}
}
