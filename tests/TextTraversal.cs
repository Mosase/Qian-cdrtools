// 隔离验证 Bridge.cs 的文字遍历与定位（text / locate 两个命令），宿主对象全部用测试
// 替身，不需要真实 CorelDRAW。除了"结果对不对"，还统计每个 COM 属性被读了多少次——
// 这两段跑在 CDR 的 UI 线程上，每一次 s.Type / collection.Count 都是一次真正的跨套间
// 调用，一页两千个对象时"多读一遍"就是两千次多余往返（用户感觉就是 CDR 卡住）。
// 2026-09-10：TextShapes 原来把 s.Type 读两遍（if 一次、else if 再一次），LocateIn 更是
// 把 collection.Count 写在循环条件里、每转一圈问一次。这里把"每个对象只读一次 Type、
// 每个集合只读一次 Count"钉死，防止以后改回去。
using System;using System.Collections.Generic;using System.Web.Script.Serialization;using CdrTools;

public class TraceCounters {
 public int TypeReads, CountReads, ShapesReads, LayerReads, FillReads, OutlineReads, NodeReads;
 public void Reset(){TypeReads=CountReads=ShapesReads=LayerReads=FillReads=OutlineReads=NodeReads=0;}
}
public class TStory {public string Text;}
public class TText {public TStory Story=new TStory();}
public class TLayer {public bool Visible=true,Editable=true;public string Name="图层 1";public int Index=1;}
public class TColor {
 // FixRichBlack 认的是 cdrColorCMYK(2)，且 C、M、Y 都有值、K>=50 才算四色黑。
 public int Type=2,CMYKCyan,CMYKMagenta,CMYKYellow,CMYKBlack=100;
 public int Assigned;
 public void CMYKAssign(int c,int m,int y,int k){CMYKCyan=c;CMYKMagenta=m;CMYKYellow=y;CMYKBlack=k;Assigned++;}
 public override string ToString(){return "CMYK:"+CMYKCyan+","+CMYKMagenta+","+CMYKYellow+","+CMYKBlack;}
}
// 曲线节点：AddExtremes / DetectTilt 每段都要取 StartNode 和 EndNode，取一次就够
// （原来按 PositionX / PositionY 分两次取）。NodeReads 就是用来钉死这一点的。
public class TNode {public double PositionX,PositionY;public TNode(double x,double y){PositionX=x;PositionY=y;}}
public class TSegment {
 public TraceCounters Trace;public int Type;TNode start,end;
 public TSegment(TraceCounters trace,double x0,double y0,double x1,double y1){Trace=trace;start=new TNode(x0,y0);end=new TNode(x1,y1);}
 public TNode StartNode{get{Trace.NodeReads++;return start;}}
 public TNode EndNode{get{Trace.NodeReads++;return end;}}
}
public class TCurve {public List<TSegment> Segments=new List<TSegment>();}
public class TFill {public int Type=1;public TColor UniformColor=new TColor();}
public class TOutline {public int Type=1;public TColor Color=new TColor();public double Width=0.5;}
public class TShape {
 public TraceCounters Trace;
 int type;public string StaticID=Guid.NewGuid().ToString("N"),Name="";public bool Locked;
 TLayer layer=new TLayer();TFill fill=new TFill();TOutline outline=new TOutline();
 public TColor FillColor{get{return fill.UniformColor;}}
 public TText Text=new TText();
 public TRange Members;                       // 只有群组（Type 7）才有
 public bool Selected;
 public double X,Y,W=10,H=5,RotationAngle=0;
 public TShape(TraceCounters trace,int shapeType){Trace=trace;type=shapeType;}
 public int Type{get{Trace.TypeReads++;return type;}}
 public TLayer Layer{get{Trace.LayerReads++;return layer;}}
 public TFill Fill{get{Trace.FillReads++;return fill;}}
 public TOutline Outline{get{Trace.OutlineReads++;return outline;}}
 public TRange Shapes{get{Trace.ShapesReads++;return Members;}}
 public TCurve DisplayCurve;                  // 只有需要走节点的曲线对象才给
 public void GetBoundingBox(ref double x,ref double y,ref double w,ref double h,bool useOutline){x=X;y=Y;w=W;h=H;}
 public void CreateSelection(){Selected=true;}
}
public class TRange {
 public TraceCounters Trace;public List<TShape> Values=new List<TShape>();
 public TRange(TraceCounters trace){Trace=trace;}
 public int Count{get{Trace.CountReads++;return Values.Count;}}
 public TShape Item(int i){return Values[i-1];}
 public TRange All(){return this;}
 public void Add(TShape s){Values.Add(s);}
}
public class TPage {public int Index=1;public TRange Shapes;public void Activate(){}}
public class TLayerRef {public TRange Shapes;}
public class TPages {public int Count=1;public TPage Page;public TPage Item(int i){return Page;}}
public class TDoc {
 public string Name="isolated";public int Unit=3;public TPage ActivePage;public TPages Pages;
 public int Groups,Ended;
 public void BeginCommandGroup(string n){Groups++;}
 public void EndCommandGroup(){Ended++;}
}
public class TDocuments {public int Count=1;}
public class TWindow {public void Refresh(){}}
public class TApp {
 public int VersionMajor=27;public bool Optimization;public TWindow ActiveWindow=new TWindow();
 public TDoc ActiveDocument;public TDocuments Documents=new TDocuments();public TRange ActiveSelectionRange;
 public double ConvertUnits(double v,int from,int to){return v;}
}

class TextTraversal {
 static JavaScriptSerializer json=new JavaScriptSerializer();static int checks;
 static void Check(bool ok,string label){if(!ok)throw new Exception(label);checks++;Console.WriteLine("PASS "+label);}
 static Dictionary<string,object> Send(Bridge b,object payload){
  var r=json.Deserialize<Dictionary<string,object>>(b.Dispatch(json.Serialize(payload)));
  if(!Convert.ToBoolean(r["ok"]))throw new Exception(json.Serialize(r));
  return r;
 }
 // 一页：文字、非文字、含两个文字的群组、又一个文字。共 4 个顶层对象 + 2 个群组成员。
 static TApp Scene(TraceCounters trace,out TShape deepText){
  var page=new TRange(trace);
  page.Add(Text(trace,"UK12 EU30.5 US13"));
  page.Add(new TShape(trace,3));                       // 曲线，不是文字
  var group=new TShape(trace,7){Members=new TRange(trace)};
  group.Members.Add(Text(trace,"260829 鑫文 1649W-188A"));
  deepText=Text(trace,"MADE IN CHINA");
  group.Members.Add(deepText);
  page.Add(group);
  page.Add(Text(trace,"291-368-058"));
  var p=new TPage{Shapes=page};
  return new TApp{ActiveDocument=new TDoc{ActivePage=p,Pages=new TPages{Page=p}},ActiveSelectionRange=new TRange(trace)};
 }
 static TShape Text(TraceCounters trace,string value){var s=new TShape(trace,6);s.Text.Story.Text=value;return s;}

 static int Main(){try{
  // 断言文案是中文；不显式指定编码时，控制台按本地代码页解码 UTF-8 会变成乱码。
  try{Console.OutputEncoding=new System.Text.UTF8Encoding(false);}catch{}
  var trace=new TraceCounters();TShape deepText;
  var app=Scene(trace,out deepText);
  var bridge=Bridge.FromApplication(app);

  trace.Reset();
  var read=Send(bridge,new{command="text",scope="page"});
  var items=(System.Collections.ArrayList)read["items"];
  Check(items.Count==4,"文字对象全部读到（含群组里那两个），实测 "+items.Count);
  var texts=new List<string>();
  foreach(Dictionary<string,object> item in items)texts.Add(Convert.ToString(item["text"]));
  Check(texts.Contains("MADE IN CHINA")&&texts.Contains("260829 鑫文 1649W-188A"),"群组内部的文字也在结果里");
  // 顶层 4 个 + 群组内 2 个 = 6 个对象，每个只该读一次 Type。
  Check(trace.TypeReads==6,"每个对象只读一次 Type（原来非文字对象会读两遍），实测 "+trace.TypeReads);
  // 页面集合 1 次 + 群组成员集合 1 次。
  Check(trace.CountReads==2,"每个集合只读一次 Count，实测 "+trace.CountReads);

  // locate：定位群组深处那一条
  trace.Reset();
  Send(bridge,new{command="locate",documentToken=Convert.ToString(read["documentToken"]),page=1,id=deepText.StaticID});
  Check(deepText.Selected,"定位命中群组内部的文字对象并选中它");
  Check(trace.CountReads==2,"定位时每个集合也只读一次 Count（原来写在循环条件里、每转一圈问一次），实测 "+trace.CountReads);

  // capture：所有效率工具共用的读取入口，每个对象都要过 Usable() + Describe()。
  // 原来同一个对象上 s.Type 取 2 次、s.Layer 取 2 次（Usable 里还有 2 次）、
  // s.Fill 取 3 次、s.Outline 取 3 次；2000 个对象就是上万次多余的跨套间调用。
  trace.Reset();
  var captured=Send(bridge,new{command="capture",scope="page"});
  var shapes=(System.Collections.ArrayList)captured["items"];
  Check(shapes.Count==4,"顶层 4 个对象都被读到（群组算一个），实测 "+shapes.Count);
  // 4 个对象：Usable 各 1 次 Layer + Describe 各 1 次 Layer = 8；Type 各 1 次 = 4。
  Check(trace.TypeReads==4,"capture 时每个对象只读一次 Type（原来 Describe 里读两遍），实测 "+trace.TypeReads);
  Check(trace.LayerReads==8,"capture 时每个对象 Usable/Describe 各只取一次 Layer（原来各取两次，共 16），实测 "+trace.LayerReads);
  Check(trace.FillReads==4,"capture 时每个对象只取一次 Fill（原来取三次），实测 "+trace.FillReads);
  Check(trace.OutlineReads==4,"capture 时每个对象只取一次 Outline（原来取三次），实测 "+trace.OutlineReads);

  // extremes：尺寸标注要的"真实支撑点"。用一个直角三角形（0,0）(10,0)(10,5)，
  // 三条直线段，结果可以手算：左边最低点 y=0、右边最高点 y=5、最高点 x=10、最低点 x=0。
  var trace2=new TraceCounters();
  var curve=new TShape(trace2,3){X=0,Y=0,W=10,H=5};
  curve.DisplayCurve=new TCurve();
  curve.DisplayCurve.Segments.Add(new TSegment(trace2,0,0,10,0));
  curve.DisplayCurve.Segments.Add(new TSegment(trace2,10,0,10,5));
  curve.DisplayCurve.Segments.Add(new TSegment(trace2,10,5,0,0));
  var page2=new TRange(trace2);page2.Add(curve);
  var p2=new TPage{Shapes=page2};
  var app2=new TApp{ActiveDocument=new TDoc{ActivePage=p2,Pages=new TPages{Page=p2}},ActiveSelectionRange=new TRange(trace2)};
  var bridge2=Bridge.FromApplication(app2);
  var withExtremes=Send(bridge2,new{command="capture",scope="page",extremes=true});
  var one=(Dictionary<string,object>)((System.Collections.ArrayList)withExtremes["items"])[0];
  Check(one.ContainsKey("leftY")&&one.ContainsKey("topX"),"extremes 走完了曲线节点（AddExtremes 的异常是被吞掉的，缺键就说明它中途失败了）");
  Check(Convert.ToDouble(one["leftY"])==0&&Convert.ToDouble(one["rightY"])==5,"左右支撑点的 Y 算对了，实测 "+one["leftY"]+" / "+one["rightY"]);
  Check(Convert.ToDouble(one["topX"])==10&&Convert.ToDouble(one["bottomX"])==0,"上下支撑点的 X 算对了，实测 "+one["topX"]+" / "+one["bottomX"]);
  Check(trace2.NodeReads==6,"每段只取一次 StartNode 和一次 EndNode（3 段 = 6 次，原来按 X/Y 分开取是 12 次），实测 "+trace2.NodeReads);

  // 四色黑转单色黑：一个四色黑填充（C/M/Y 都有值、K>=50）+ 一个已经是 K100 的。
  var trace3=new TraceCounters();
  var rich=new TShape(trace3,3);
  rich.FillColor.CMYKCyan=60;rich.FillColor.CMYKMagenta=40;rich.FillColor.CMYKYellow=40;rich.FillColor.CMYKBlack=100;
  var plain=new TShape(trace3,3);   // 默认就是 0,0,0,100，不该被改
  var page3=new TRange(trace3);page3.Add(rich);page3.Add(plain);
  var p3=new TPage{Shapes=page3};
  var doc3=new TDoc{ActivePage=p3,Pages=new TPages{Page=p3}};
  var app3=new TApp{ActiveDocument=doc3,ActiveSelectionRange=new TRange(trace3)};
  var bridge3=Bridge.FromApplication(app3);
  trace3.Reset();
  var converted=Send(bridge3,new{command="blackConvert",scope="page"});
  Check(Convert.ToString(converted["message"]).Contains("1 处填充"),"只把真正的四色黑转掉，实测 "+converted["message"]);
  Check(rich.FillColor.Assigned==1&&rich.FillColor.CMYKCyan==0&&rich.FillColor.CMYKBlack==100,"四色黑那个被改成 K100");
  Check(plain.FillColor.Assigned==0,"本来就是 K100 的没被动过");
  Check(doc3.Groups==1&&doc3.Ended==1,"整批只开一个撤销组并正常结束");
  Check(trace3.FillReads==2&&trace3.OutlineReads==2,"每个对象只取一次 Fill 和一次 Outline（原来各取两次），实测 "+trace3.FillReads+" / "+trace3.OutlineReads);

  Console.WriteLine("ISOLATED TRAVERSAL CHECKS "+checks);return 0;
 }catch(Exception e){Console.Error.WriteLine(e);return 1;}}
}
