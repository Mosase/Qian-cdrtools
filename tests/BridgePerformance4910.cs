using System;using System.Collections;using System.Collections.Generic;using System.Linq;using System.Diagnostics;using System.Web.Script.Serialization;using CdrTools;
public static class PerfCounts {public static int Curves,Segments,Conversions,Units,Styles;public static void Reset(){Curves=Segments=Conversions=Units=Styles=0;}}
public class PerfNode {public double PositionX,PositionY;}
public class PerfSegment {public int Type=0;public PerfNode StartNode=new PerfNode(),EndNode=new PerfNode{PositionX=10,PositionY=10};}
public class PerfSegments:IEnumerable {public int Count=400;public IEnumerator GetEnumerator(){for(int i=0;i<Count;i++){PerfCounts.Segments++;yield return new PerfSegment();}}}
public class PerfCurve {public PerfSegments Segments=new PerfSegments();}
public class PerfLayer {public bool Visible=true,Editable=true;public string Name="Layer";public int Index=1;}
public class PerfFill {public int Type=0;}
public class PerfOutline {public int Type=0;public double Width=0.1;}
public class PerfStory {public string Text="text",Font="Arial";public double Size=12;}
public class PerfText {public PerfStory Story=new PerfStory();}
public class PerfShape {
 public int Type=3;public string StaticID=Guid.NewGuid().ToString(),Name="";public bool Locked=false,ThrowBounds=false,ThrowCurve=false;public double RotationAngle=0,SizeWidth=10,SizeHeight=20;
 public PerfLayer Layer=new PerfLayer();public PerfText Text=new PerfText();public PerfRange Shapes=new PerfRange();
 public PerfFill Fill {get{PerfCounts.Styles++;return new PerfFill();}}public PerfOutline Outline {get{PerfCounts.Styles++;return new PerfOutline();}}
 public PerfCurve DisplayCurve {get{if(ThrowCurve)throw new TimeoutException("simulated curve read deadline");PerfCounts.Curves++;return new PerfCurve();}}
 public void GetBoundingBox(ref double x,ref double y,ref double w,ref double h,bool outline){if(ThrowBounds)throw new Exception("simulated shape read failure");x=1;y=2;w=SizeWidth;h=SizeHeight;}
}
public class PerfRange:IEnumerable {public List<PerfShape> Values=new List<PerfShape>();public int Count {get{return Values.Count;}}public PerfShape Item(int i){return Values[i-1];}public void Add(PerfShape s){Values.Add(s);}public PerfRange All(){return this;}public void CreateSelection(){}public IEnumerator GetEnumerator(){return Values.GetEnumerator();}}
public class PerfPage {public int Index=1;public PerfRange Shapes=new PerfRange();}
public class PerfDoc {public string Name="isolated";public int RawUnit=3;public int Unit {get{PerfCounts.Units++;return RawUnit;}}public PerfPage ActivePage=new PerfPage();}
public class PerfDocuments {public int Count=1;}
public class PerfApp {public int VersionMajor=27;public PerfDoc ActiveDocument=new PerfDoc();public PerfDocuments Documents=new PerfDocuments();public PerfRange ActiveSelectionRange {get{return ActiveDocument.ActivePage.Shapes;}}public PerfRange CreateShapeRange(){return new PerfRange();}public double ConvertUnits(double v,int from,int to){PerfCounts.Conversions++;return from==to?v:from==3?v/25.4:v*25.4;}}
class BridgePerformance4910 {
 static JavaScriptSerializer json=new JavaScriptSerializer{MaxJsonLength=8000000};static bool baseline;static int checks;
 static Dictionary<string,object> Send(Bridge bridge,object p,bool success=true){var result=json.Deserialize<Dictionary<string,object>>(bridge.Dispatch(json.Serialize(p)));if(Convert.ToBoolean(result["ok"])!=success)throw new Exception(json.Serialize(result));return result;}
 static void Check(bool condition,string label){if(!condition&&!baseline)throw new Exception(label);checks++;Console.WriteLine("CHECK "+label+" = "+condition);}
 static void Counts(string phase,Stopwatch clock){Console.WriteLine(phase+" ms="+clock.ElapsedMilliseconds+" curves="+PerfCounts.Curves+" segments="+PerfCounts.Segments+" conversions="+PerfCounts.Conversions+" unitReads="+PerfCounts.Units+" styleReads="+PerfCounts.Styles);}
 static int Main(string[] args){baseline=args.Contains("--baseline");try{
  var app=new PerfApp();app.ActiveSelectionRange.Add(new PerfShape());var bridge=Bridge.FromApplication(app);Send(bridge,new{command="capture",scope="selection",tilt=false});
  for(int i=1;i<200;i++)app.ActiveSelectionRange.Add(new PerfShape());
  PerfCounts.Reset();var clock=Stopwatch.StartNew();var capture=Send(bridge,new{command="capture",scope="selection",tilt=false});Counts("capture-200-curves",clock);
  Check(PerfCounts.Segments==0,"ordinary capture does not scan curve nodes");Check(PerfCounts.Units==1&&PerfCounts.Conversions==0,"mm document reads unit once and skips conversions");
  var ids=app.ActiveSelectionRange.Values.Select(s=>s.StaticID).ToArray();PerfCounts.Reset();clock.Restart();Send(bridge,new{command="execute",documentToken=capture["documentToken"],page=1,plan=new{kind="select",ids=ids}});Counts("validate-200-curves",clock);Check(PerfCounts.Segments==0,"validation retains style and bounds checks without angle traversal");
  app.ActiveSelectionRange.Values.RemoveRange(1,199);PerfCounts.Reset();var tilted=Send(bridge,new{command="capture",scope="selection",tilt=true});var item=(Dictionary<string,object>)((IList)tilted["items"])[0];Check(Math.Abs(Convert.ToDouble(item["angle"])-45)<0.001,"angle-sensitive capture preserves actual 45 degree tilt");Check(PerfCounts.Segments==400,"angle capture reads curve once");
  var dimensions=Send(bridge,new{command="capture",scope="selection",extremes=true});item=(Dictionary<string,object>)((IList)dimensions["items"])[0];Check(item.ContainsKey("leftY")&&item.ContainsKey("topX"),"dimension extremes preserved");
  app.ActiveDocument.RawUnit=1;PerfCounts.Reset();capture=Send(bridge,new{command="capture",scope="selection"});item=(Dictionary<string,object>)((IList)capture["items"])[0];Check(Math.Abs(Convert.ToDouble(item["w"])-254)<0.00001,"changed document unit is refreshed on next request");Check(PerfCounts.Conversions==1,"non-mm conversion calculated once per request");
  app.ActiveSelectionRange.Item(1).Type=6;PerfCounts.Reset();Send(bridge,new{command="text",scope="selection"});Check(PerfCounts.Styles==0,"text extraction does not read unused shape styles");
  capture=Send(bridge,new{command="capture",scope="selection"});app.ActiveSelectionRange.Item(1).SizeWidth=11;Send(bridge,new{command="execute",documentToken=capture["documentToken"],page=1,plan=new{kind="select",ids=new[]{ids[0]}}},false);Check(true,"edited bounds rejected before mutation");
  var flags=System.Reflection.BindingFlags.Instance|System.Reflection.BindingFlags.NonPublic;var cache=(IDictionary)typeof(Bridge).GetField("saved",flags).GetValue(bridge);int cacheCount=cache.Count;double priorWidth=Convert.ToDouble(((IDictionary)cache[ids[0]])["w"]);
  app.ActiveSelectionRange.Add(new PerfShape());app.ActiveSelectionRange.Add(new PerfShape{ThrowBounds=true});Send(bridge,new{command="capture",scope="selection"},false);
  Check(cache.Count==cacheCount&&Convert.ToDouble(((IDictionary)cache[ids[0]])["w"])==priorWidth,"failed capture cannot accumulate partial COM records or overwrite prior snapshots");
  app.ActiveSelectionRange.Values.RemoveRange(1,2);app.ActiveSelectionRange.Item(1).Type=3;app.ActiveSelectionRange.Item(1).ThrowCurve=true;
  if(!baseline){Send(bridge,new{command="capture",scope="selection",tilt=true},false);Check(true,"curve read timeout is not swallowed as a zero angle");}
  app.ActiveSelectionRange.Item(1).ThrowCurve=false;Send(bridge,new{command="capture",scope="selection",tilt=true});Check(true,"next capture recovers after a read failure");
  Console.WriteLine("ISOLATED PERFORMANCE CHECKS "+checks);return 0;
 }catch(Exception e){Console.Error.WriteLine(e);return 1;}}
}
