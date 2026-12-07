using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.IO;
using System.Web.Script.Serialization;

// Private stdin/stdout protocol. No network listener, no arbitrary macro/code execution.
namespace CdrTools {
 public class Bridge {
  static JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };
  dynamic app, doc;
  string documentToken = "";
  int version;
  dynamic imageSource;Dictionary<string,object> imageBounds;string imageToken="",imageDocument="";dynamic imageDocumentRef;int imagePage;DateTime imageCreated;
  static string ImageFile(string value,bool vector=false){
   string root=Path.GetFullPath(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),"CDRToolsPlugin","image-jobs"))+Path.DirectorySeparatorChar;
   string file=Path.GetFullPath(value);
   string ext=Path.GetExtension(file).ToLowerInvariant();
   if(!file.StartsWith(root,StringComparison.OrdinalIgnoreCase)||!(vector?new[]{".svg",".eps",".pdf"}.Contains(ext):ext==".png"))throw new Exception("无效生图临时路径");
   for(string dir=Path.GetDirectoryName(file);dir!=null&&dir.Length>=root.Length-1;dir=Path.GetDirectoryName(dir))if(Directory.Exists(dir)&&(File.GetAttributes(dir)&FileAttributes.ReparsePoint)!=0)throw new Exception("生图临时目录不能是链接");
   return file;
  }
  object CaptureImage(Dictionary<string,object> request){
   Connect();imageToken="";imageSource=null;
   dynamic range=app.ActiveSelectionRange;
   if(Convert.ToInt32(range.Count)!=1)throw new Exception("请只选择一张位图图片，再点击读取");
   dynamic source=range.Item(1);
   if(Convert.ToInt32(source.Type)!=5||!Usable(source))throw new Exception("请选择可编辑的单张位图；群组、矢量和容器请先选中其中的图片");
   var bounds=Describe(source);double w=Convert.ToDouble(bounds["w"]),h=Convert.ToDouble(bounds["h"]);
   if(w<=0||h<=0)throw new Exception("图片尺寸无效");
   string file=ImageFile(S(request,"path"));if(File.Exists(file))throw new Exception("临时图已存在，请重新读取");Directory.CreateDirectory(Path.GetDirectoryName(file));
   int width=Math.Max(1,(int)Math.Round(2048*w/Math.Max(w,h))),height=Math.Max(1,(int)Math.Round(2048*h/Math.Max(w,h)));
   dynamic palette=app.CreateStructPaletteOptions();
   dynamic area=app.CreateRect(U(Convert.ToDouble(bounds["x"])),U(Convert.ToDouble(bounds["y"])),U(w),U(h));
   dynamic filter=doc.ExportBitmap(file,802,2,4,width,height,150,150,1,false,true,true,false,0,palette,area);filter.Finish();
   if(!File.Exists(file)||new FileInfo(file).Length>20*1024*1024)throw new Exception("导出的源图片过大或导出失败");
   imageSource=source;imageBounds=bounds;imageDocument=documentToken;imageDocumentRef=doc;imagePage=Convert.ToInt32(doc.ActivePage.Index);imageToken=Guid.NewGuid().ToString("N");imageCreated=DateTime.UtcNow;
   return new{ok=true,token=imageToken,w=w,h=h,page=imagePage,documentName=Convert.ToString(doc.Name)};
  }
  object ImportImage(Dictionary<string,object> request){
   Connect();
   if(imageSource==null||S(request,"token")!=imageToken||(DateTime.UtcNow-imageCreated).TotalMinutes>20)throw new Exception("原图记录已失效；生成结果可保存到文件，但不会导入其他文档");
   // 用户可能在生成期间切换了文档或页面：自动回到原图所在的文档和页面再导入，
   // 而不是直接失败。原图文档关闭时才提示。
   if(!Object.ReferenceEquals((object)doc,(object)imageDocumentRef)){
    bool stillOpen=false;
    for(int i=1;i<=Convert.ToInt32(app.Documents.Count);i++)if(Object.ReferenceEquals((object)app.Documents.Item(i),(object)imageDocumentRef)){stillOpen=true;break;}
    if(!stillOpen)throw new Exception("原图所在文档已关闭，无法自动导入；可保存生成图后自行放置");
    try{((dynamic)imageDocumentRef).Activate();}catch{}
    doc=imageDocumentRef;documentToken=imageDocument;shapes.Clear();saved.Clear();
   }
   int pageCount=Math.Max(1,Convert.ToInt32(doc.Pages.Count));
   int targetPage=Math.Max(1,Math.Min(imagePage,pageCount));
   if(Convert.ToInt32(doc.ActivePage.Index)!=targetPage){try{doc.Pages.Item(targetPage).Activate();}catch{}}
   if(!Usable(imageSource))throw new Exception("请保持原图可编辑，才能自动导入");
   var now=Describe(imageSource);foreach(string key in new[]{"id","layer","type"})if(!Object.Equals(now[key],imageBounds[key]))throw new Exception("原图已发生变化，未自动导入");
   foreach(string key in new[]{"x","y","w","h"})if(Math.Abs(Convert.ToDouble(now[key])-Convert.ToDouble(imageBounds[key]))>0.00001)throw new Exception("原图的位置或尺寸已变化，未自动导入；可保存生成图后自行放置");
   bool vector=B(request,"vector");string file=ImageFile(S(request,"path"),vector);if(!File.Exists(file)||new FileInfo(file).Length>32*1024*1024)throw new Exception("生成图缺失或过大");
   bool begun=false;dynamic imported=null;
   try{doc.BeginCommandGroup(vector?"千 · 矢量图导回":"千 · 生图覆盖");begun=true;dynamic options=app.CreateStructImportOptions();dynamic filter=imageSource.Layer.ImportEx(file,vector?0:802,options);filter.Finish();
    imported=app.ActiveSelectionRange;if(Convert.ToInt32(imported.Count)<1||(!vector&&Convert.ToInt32(imported.Count)!=1))throw new Exception("导入结果无效");
    dynamic shape=Convert.ToInt32(imported.Count)>1?imported.Group():imported.Item(1);Place(shape,imageBounds);shape.OrderFrontOf(imageSource);shape.Name=vector?"千 · Vector Magic 矢量图":"千 · AI 生成图";shape.CreateSelection();
    return new{ok=true,message=(vector?"矢量图":"生成图")+"已导回原图位置和尺寸，原图保留；Ctrl+S 保存 CDR 文档"};
   }catch(Exception error){throw new Exception("自动导入未完成，请检查画布，必要时 Ctrl+Z 撤销。生成文件仍可保存："+error.Message);}finally{if(begun)doc.EndCommandGroup();}
  }
  Dictionary<string, dynamic> shapes = new Dictionary<string, dynamic>();
  Dictionary<string, Dictionary<string, object>> saved = new Dictionary<string, Dictionary<string, object>>();
  static string S(IDictionary<string, object> d, string k, string fallback = "") { return d.ContainsKey(k) ? Convert.ToString(d[k]) : fallback; }
  static double N(IDictionary<string, object> d, string k) { double n = Convert.ToDouble(d[k]); if (Double.IsNaN(n) || Double.IsInfinity(n) || Math.Abs(n) > 1000000) throw new Exception("无效尺寸"); return n; }
  static bool B(IDictionary<string, object> d, string k) { return d.ContainsKey(k) && Convert.ToBoolean(d[k]); }
  static object[] A(IDictionary<string, object> d, string k) { return ((IEnumerable)d[k]).Cast<object>().ToArray(); }
  static Dictionary<string, object> D(object o) { return (Dictionary<string, object>)o; }
  double millimetersPerUnit=Double.NaN;
  System.Diagnostics.Stopwatch readWatch;
  int readBudgetCount;
  // P4-2(a): the whole request holds CDR's UI thread hostage (dispatcher.BeginInvoke in
  // Docker.cs's ServeLoop runs synchronously on it) — CDR does not repaint or respond to
  // input until this call returns. 10s of that reads as "CDR is frozen"; 4s keeps a
  // large-selection failure fast enough that it doesn't feel like a hang before the
  // error even comes back. The tilt path keeps its own tighter 3s budget (tiltWatch).
  void CheckReadBudget(){readBudgetCount++;if(readWatch!=null&&readWatch.ElapsedMilliseconds>4000)throw new TimeoutException("本次范围过大（已读 "+readBudgetCount+" 个对象），请缩小选择范围");}
  // P4-2(a): set only by the WPF-linked Docker.cs host (see Docker.cs NewBridge()); null
  // when Bridge runs as the standalone CdrTools.Bridge.exe, which has no WPF reference.
  public Action YieldPump;
  // P4-2(b): static, not per-instance — every RuntimeView's Bridge shares the same
  // underlying CorelDRAW Application COM object, so only one Execute() can hold
  // app.Optimization=true at a time regardless of which Bridge instance set it. Read by
  // Docker.cs's watchdog timer to force it back off if an exception path here somehow
  // bypasses the finally below and leaves CDR's canvas stuck not repainting.
  public static DateTime? OptimizationOwnerSince;
  // P1-2: DetectTilt 是本次 capture 里最贵的一步（每个对象遍历曲线节点）。同一个对象
  // 在同一份文档内的真实倾斜角不会变，缓存下来避免重复计算；切换文档（documentToken
  // 变化）时清空，防止把旧文档的角度串到新文档同名 StaticID 上。
  Dictionary<string,double> tiltCache=new Dictionary<string,double>();
  System.Diagnostics.Stopwatch tiltWatch;
  bool tiltBudgetExceeded;
  double UnitScale(){
   if(Double.IsNaN(millimetersPerUnit)){
    int unit=Convert.ToInt32(doc.Unit);double scale=unit==3?1:Convert.ToDouble(app.ConvertUnits(1.0,unit,3));
    if(Double.IsNaN(scale)||Double.IsInfinity(scale)||scale<=0)throw new Exception("文档度量单位无效");
    millimetersPerUnit=scale;
   }return millimetersPerUnit;
  }
  double Mm(double value) { return value*UnitScale(); }
  double U(double value) { return value/UnitScale(); }
  void Connect() {
   millimetersPerUnit=Double.NaN;
   if (app == null) app = Marshal.GetActiveObject("CorelDRAW.Application." + version);
   if (Convert.ToInt32(app.Documents.Count) == 0) throw new Exception("请在 CDR 中打开文档");
   dynamic current = app.ActiveDocument;
   if (doc == null || !Object.ReferenceEquals((object)doc, (object)current)) {
    doc = current; documentToken = Guid.NewGuid().ToString("N"); shapes.Clear(); saved.Clear();textPreviews.Clear();tiltCache.Clear();
   }
  }
  bool Usable(VGCore.Shape s) {
   // 锁定判断放在最前面，保持原来的短路顺序（锁定的对象不去取 Layer）；
   // 之后 s.Layer 只取一次，原来 Visible/Editable 各取了一次。
   try {
    if (s.Locked) return false;
    VGCore.Layer layer = s.Layer;
    return layer.Visible && layer.Editable && !Convert.ToString(s.Name).StartsWith("CDRTools.Dimension:");
   }
   catch { return false; }
  }
  // Real tilt of a shape even after CorelDRAW reset its recorded rotation angle:
  // curve shapes keep their geometry in node positions, so the dominant edge direction reveals it.
  static double FoldDegrees(double value){value=((value%360.0)+360.0)%360.0;if(value>180.0)value-=360.0;return value;}
  // 第六轮 Z1：真实倾斜角的第一来源——对象的变换矩阵。
  //
  // 背景（用户反馈"旋转入框角度差得大就会错"）：DetectTilt 原来只对矩形(1)/曲线(3) 走
  // "遍历节点取最长边"这条真的去量的路，文本(6)、位图、以及拿不到成员的群组走的是
  // `return RotationAngle`。而 CDR 会在某些编辑之后**重置**它记录的旋转角（节点遍历那条
  // 路当初存在的理由，就写在下面的注释里），于是一段实际倾斜 -20° 的文本被读成 0°：
  //     批量入框（center）算的是相对旋转量 = 框角 - 源角
  // 源角少了那 -20°，入框之后文本就停在"框角 - 20°"上。两边角度接近时这点误差看不出来，
  // 差得大就是用户图里右边那一列的样子。
  //
  // GetMatrix 是一次 COM 调用、O(1)，而且对所有类型都有效。只在矩阵是"纯旋转 + 等比
  // 缩放"时采信：带镜像（行列式为负）或错切的矩阵，从里面抽出来的角不是视觉上的倾斜角
  // （镜像会多出 180°），那种情况交回给后面的老逻辑。
  static double MatrixAngle(dynamic s){
   try{
    double d11=0,d12=0,d21=0,d22=0,tx=0,ty=0;
    s.GetMatrix(ref d11,ref d12,ref d21,ref d22,ref tx,ref ty);
    if(Math.Sqrt(d11*d11+d12*d12)<1e-9)return double.NaN;
    if(d11*d22-d12*d21<=0)return double.NaN;                        // 镜像
    double angle=Math.Atan2(d12,d11)*180/Math.PI;
    if(Math.Abs(FoldDegrees(angle-Math.Atan2(-d21,d22)*180/Math.PI))>1.0)return double.NaN;   // 错切
    return FoldDegrees(angle);
   }catch{return double.NaN;}   // 老版本 CDR 上取不到就当没有这条路，行为和以前一致
  }
  double DetectTilt(dynamic s,int depth){
   try{
    CheckReadBudget();
    string cacheKey=null;try{cacheKey=Convert.ToString(s.StaticID);}catch{}
    double cached;
    if(cacheKey!=null&&tiltCache.TryGetValue(cacheKey,out cached))return cached;
    double rotation=0;try{rotation=FoldDegrees(Convert.ToDouble(s.RotationAngle));}catch{}
    // A tilt budget blown mid-batch (thousands of curve objects) must degrade to the
    // recorded RotationAngle instead of throwing — the overall 10s CheckReadBudget stays
    // as the hard stop, this is a softer one specific to the tilt path.
    if(tiltBudgetExceeded||(tiltWatch!=null&&tiltWatch.ElapsedMilliseconds>3000)){tiltBudgetExceeded=true;return rotation;}
    int type=Convert.ToInt32(s.Type);
    double result;
    // Once CDR has recorded a non-trivial rotation, trust it and skip the expensive
    // node walk entirely. Previously this short-circuit only applied to groups
    // (Type==7); plain curves/polygons never got it, which was the main cost here.
    double fromMatrix=Math.Abs(rotation)>0.05?double.NaN:MatrixAngle(s);
    if(Math.Abs(rotation)>0.05){
     result=rotation;
    }else if(!double.IsNaN(fromMatrix)&&Math.Abs(fromMatrix)>0.05){
     // 第六轮 Z1：文本/位图/群组也终于有真实角度了，而且不用遍历任何节点。
     result=fromMatrix;
    }else if(type==7){
     if(depth>4){result=0;}
     else{
      double largest=-1;dynamic candidate=null;dynamic members=s.Shapes;int memberCount=Convert.ToInt32(members.Count);
      for(int i=1;i<=memberCount;i++){CheckReadBudget();dynamic member=members.Item(i);double size=Math.Max(Convert.ToDouble(member.SizeWidth),Convert.ToDouble(member.SizeHeight));if(size>largest){largest=size;candidate=member;}}
      result=candidate==null?rotation:DetectTilt(candidate,depth+1);
     }
    }else if(type!=3&&type!=1){
     result=rotation;
    }else{
     // The longest actual straight edge defines a frame's axis, including its closing
     // segment. Modulo 180 preserves vertical frames and sub-degree precision. Capped
     // at the first 512 segments — further segments make negligible difference to which
     // edge is longest, and CDR curves can carry thousands of them.
     double longest=0,angle2=rotation;int count=0;
     foreach(dynamic segment in s.DisplayCurve.Segments){
      CheckReadBudget();
      if(++count>512)break;if(Convert.ToInt32(segment.Type)!=0)continue;
      dynamic startNode=segment.StartNode,endNode=segment.EndNode;   // 各取一次
      double dx=Convert.ToDouble(endNode.PositionX)-Convert.ToDouble(startNode.PositionX),dy=Convert.ToDouble(endNode.PositionY)-Convert.ToDouble(startNode.PositionY);
      double length=dx*dx+dy*dy;if(length<=longest+1e-10)continue;
      longest=length;angle2=Math.Atan2(dy,dx)*180/Math.PI;
      while(angle2>90)angle2-=180;while(angle2<=-90)angle2+=180;
     }
     result=longest>1e-10?angle2:rotation;
    }
    if(cacheKey!=null)tiltCache[cacheKey]=result;
    return result;
   }catch(TimeoutException){throw;}catch{return 0;}
  }
  static double Bezier(double a,double b,double c,double d,double t){double u=1-t;return u*u*u*a+3*u*u*t*b+3*u*t*t*c+t*t*t*d;}
  static IEnumerable<double> Extrema(double p0,double p1,double p2,double p3){
   double a=-p0+3*p1-3*p2+p3,b=2*(p0-2*p1+p2),c=p1-p0;
   if(Math.Abs(a)<1e-12){if(Math.Abs(b)>1e-12){double t=-c/b;if(t>0&&t<1)yield return t;}yield break;}
   double delta=b*b-4*a*c;if(delta<0)yield break;
   double t1=(-b+Math.Sqrt(delta))/(2*a),t2=(-b-Math.Sqrt(delta))/(2*a);
   if(t1>0&&t1<1)yield return t1;if(t2>0&&t2<1)yield return t2;
  }
  void AddExtremes(dynamic shape,Dictionary<string,object> result,int depth=0){
   try{
    CheckReadBudget();
    if(depth>16)return;
    if(Convert.ToInt32(shape.Type)==7){
     var children=new List<Dictionary<string,object>>();
     foreach(dynamic member in shape.Shapes){CheckReadBudget();var child=Bounds(member);AddExtremes(member,child,depth+1);children.Add(child);if(children.Count>2000)return;}
     if(children.Count==0)return;
     var l=children.OrderBy(c=>N(c,"x")).First();var r=children.OrderByDescending(c=>N(c,"x")+N(c,"w")).First();
     var t=children.OrderByDescending(c=>N(c,"y")+N(c,"h")).First();var b=children.OrderBy(c=>N(c,"y")).First();
     result["leftY"]=l.ContainsKey("leftY")?l["leftY"]:N(l,"y")+N(l,"h");result["rightY"]=r.ContainsKey("rightY")?r["rightY"]:N(r,"y")+N(r,"h");
     result["topX"]=t.ContainsKey("topX")?t["topX"]:N(t,"x");result["bottomX"]=b.ContainsKey("bottomX")?b["bottomX"]:N(b,"x");return;
    }
    var points=new List<double[]>();int count=0;
    foreach(dynamic segment in shape.DisplayCurve.Segments){
     CheckReadBudget();
     if(++count>4000)return;
     dynamic startNode=segment.StartNode,endNode=segment.EndNode;   // 各取一次，别按 X/Y 分两次取
     double x0=Convert.ToDouble(startNode.PositionX),y0=Convert.ToDouble(startNode.PositionY),x3=Convert.ToDouble(endNode.PositionX),y3=Convert.ToDouble(endNode.PositionY);
     points.Add(new[]{x0,y0});points.Add(new[]{x3,y3});
     if(Convert.ToInt32(segment.Type)==1){
      double x1=Convert.ToDouble(segment.StartingControlPointX),y1=Convert.ToDouble(segment.StartingControlPointY),x2=Convert.ToDouble(segment.EndingControlPointX),y2=Convert.ToDouble(segment.EndingControlPointY);
      foreach(double t in Extrema(x0,x1,x2,x3).Concat(Extrema(y0,y1,y2,y3)))points.Add(new[]{Bezier(x0,x1,x2,x3,t),Bezier(y0,y1,y2,y3,t)});
     }
    }
    if(points.Count==0)return;
    var left=points.OrderBy(p=>p[0]).ThenByDescending(p=>p[1]).First();var right=points.OrderByDescending(p=>p[0]).ThenByDescending(p=>p[1]).First();
    var top=points.OrderByDescending(p=>p[1]).ThenBy(p=>p[0]).First();var bottom=points.OrderBy(p=>p[1]).ThenBy(p=>p[0]).First();
    result["leftY"]=Mm(left[1]);result["rightY"]=Mm(right[1]);result["topX"]=Mm(top[0]);result["bottomX"]=Mm(bottom[0]);
   }catch(TimeoutException){throw;}catch{} // Bitmap/text shapes use their geometric bounding box.
  }
  Dictionary<string, object> Bounds(VGCore.Shape s) {
   double x = 0, y = 0, w = 0, h = 0;
   s.GetBoundingBox(out x, out y, out w, out h, false);
   return new Dictionary<string,object>{{"x",Mm(x)},{"y",Mm(y)},{"w",Mm(w)},{"h",Mm(h)}};
  }
  Dictionary<string, object> Describe(VGCore.Shape s,bool tilt=false) {
   string id = Convert.ToString(s.StaticID);
   double angle;try{angle=Math.Round(FoldDegrees(tilt?DetectTilt(s,0):s.RotationAngle),2);}catch(TimeoutException){throw;}catch{angle=0;}
   int type = (int)s.Type;
   VGCore.Layer layer = s.Layer;
   var o=Bounds(s);o["id"]=id;o["angle"]=angle;o["type"]=type;o["layer"]=Convert.ToString(layer.Name)+":"+Convert.ToString(layer.Index);
   foreach(string field in new[]{"fill","outline","outlineWidth","font","fontSize"})o[field]=null;
   try { VGCore.Fill fill=s.Fill; int fillType=(int)fill.Type;
         if (fillType == 1) o["fill"] = fill.UniformColor.ToString(); else if (fillType == 0) o["fill"] = "none"; } catch {}
   try { VGCore.Outline outline=s.Outline; int outlineType=(int)outline.Type;
         o["outline"] = outlineType == 0 ? "none" : outline.Color.ToString(); o["outlineWidth"] = Mm(outline.Width); } catch {}
   try { if (type == 6) { VGCore.TextRange story=s.Text.Story; o["font"] = story.Font; o["fontSize"] = story.Size; } } catch {}
   return o;
  }
  object SameValue(dynamic s,string field){
   switch(field){
    case "type":return Convert.ToInt32(s.Type);
    case "fill":{dynamic fill=s.Fill;int fillType=Convert.ToInt32(fill.Type);return fillType==0?(object)"none":fillType==1?(object)((VGCore.Color)fill.UniformColor).ToString():null;}
    case "outline":{dynamic outline=s.Outline;return Convert.ToInt32(outline.Type)==0?"none":((VGCore.Color)outline.Color).ToString();}
    case "outlineWidth":return Mm(Convert.ToDouble(s.Outline.Width));
    case "font":return Convert.ToInt32(s.Type)==6?(object)Convert.ToString(s.Text.Story.Font):null;
    case "fontSize":return Convert.ToInt32(s.Type)==6?(object)Convert.ToDouble(s.Text.Story.Size):null;
    case "w":case "h":double x=0,y=0,w=0,h=0;s.GetBoundingBox(ref x,ref y,ref w,ref h,false);return Mm(field=="w"?w:h);
   }throw new Exception("无效比较属性");
  }
  object SelectSame(Dictionary<string,object> request){
   Connect();var watch=System.Diagnostics.Stopwatch.StartNew();var options=D(request["options"]);
   dynamic selection=app.ActiveSelectionRange;if(Convert.ToInt32(selection.Count)==0)throw new Exception("请先选择对比基准");
   dynamic sample=selection.Item(1);var fields=options.ContainsKey("fields")?A(options,"fields").Select(Convert.ToString).Distinct().ToArray():new[]{"type"};
   if(fields.Length==0)throw new Exception("请选择比较属性");
   var baseline=fields.ToDictionary(f=>f,f=>SameValue(sample,f));if(baseline.Values.Any(v=>v==null))throw new Exception("基准对象含混合或不支持的属性，请取消对应条件");
   double tolerance=options.ContainsKey("tolerance")?N(options,"tolerance"):.01;if(tolerance<0)throw new Exception("容差不能为负数");
   string scope=S(options,"scope","page");dynamic all=scope=="page"?doc.ActivePage.Shapes.All():scope=="layer"?doc.ActiveLayer.Shapes.All():selection;
   dynamic matches=app.CreateShapeRange();int count=Convert.ToInt32(all.Count);
   for(int i=1;i<=count;i++){
    if(watch.ElapsedMilliseconds>8000)throw new Exception("对象读取耗时过长，未改变选择，请缩小范围后重试");
    VGCore.Shape shape=(VGCore.Shape)all.Item(i);if(!Usable(shape))continue;bool match=true;
    foreach(string field in fields){object value;try{value=SameValue(shape,field);}catch{match=false;break;}
     if(value==null){match=false;break;}
     if(baseline[field] is double){double delta=Convert.ToDouble(value)-Convert.ToDouble(baseline[field]);string mode=field=="w"?S(options,"wCompare",S(options,"sizeCompare","same")):field=="h"?S(options,"hCompare",S(options,"sizeCompare","same")):"same";
      match=mode=="greater"?delta>tolerance+1e-9:mode=="less"?delta<-tolerance-1e-9:Math.Abs(delta)<=tolerance+1e-9;
     }else match=Object.Equals(value,baseline[field]);if(!match)break;
    }if(match)matches.Add(shape);
   }
   int found=Convert.ToInt32(matches.Count);if(found>0)matches.CreateSelection();
   return new{ok=true,count=found,elapsedMs=watch.ElapsedMilliseconds,message="已选择 "+found+" 个对象 · "+watch.ElapsedMilliseconds+" ms"};
  }
  object Capture(string scope,bool extremes=false,bool tilt=false) {
   Connect();
   if(scope=="auto")scope=Convert.ToInt32(app.ActiveSelectionRange.Count)>0?"selection":"page";
   dynamic all = scope == "page" ? doc.ActivePage.Shapes.All() : scope == "layer" ? doc.ActiveLayer.Shapes.All() : app.ActiveSelectionRange;
   int count = Convert.ToInt32(all.Count);
   if (count > 2000) throw new Exception("单次最多处理 2000 个对象，请缩小范围");
   var list = new List<object>();var capturedShapes=new Dictionary<string,dynamic>();var capturedValues=new Dictionary<string,Dictionary<string,object>>();int skipped = 0;var captureWatch=System.Diagnostics.Stopwatch.StartNew();
   // tiltWatch/tiltBudgetExceeded are reset per Capture() call: a tight, tilt-only
   // budget so a huge batch degrades to RotationAngle instead of tripping the overall
   // 10s CheckReadBudget and failing the whole request.
   // 第六轮 AB：每次 capture 都要重新量。这个缓存原本是给"同一批里重复查同一个对象"
   // 用的，但它按 StaticID 存、只在换文档时才清 —— 对象被转过之后（用户自己转的，或者
   // 上一次入框转的），读回来的还是旧角度。缓存跨 capture 存活是"入框有时候不对"的
   // 成因之一。每次 capture 清一次：批内的重复查询照样命中，跨批一定重新量。
   tiltCache.Clear();
   tiltWatch=tilt?System.Diagnostics.Stopwatch.StartNew():null;tiltBudgetExceeded=false;
   for (int i = 1; i <= count; i++) {
    if(captureWatch.ElapsedMilliseconds>10000)throw new Exception("本次范围过大（已读 "+(i-1)+" / "+count+" 个对象），请缩小选择范围");
    // P4-2(a): Capture is read-only (no BeginCommandGroup around it), so unlike Execute
    // it's safe to hand the UI thread back to CDR's own message loop periodically —
    // without this a 2000-object selection holds it for the whole call and CDR looks
    // frozen the entire time instead of at least repainting between chunks.
    if(i%100==0&&YieldPump!=null)YieldPump();
    VGCore.Shape s = (VGCore.Shape)all.Item(i);
    if (!Usable(s)) { skipped++; continue; }
    var dto = Describe(s,tilt);if(extremes)AddExtremes(s,dto); string id = (string)dto["id"];
    capturedShapes[id] = s; capturedValues[id] = dto; list.Add(dto);
   }
   if (shapes.Count+capturedShapes.Keys.Count(id=>!shapes.ContainsKey(id)) > 10000) { shapes.Clear(); saved.Clear(); throw new Exception("选择记录已达上限，请重新记录所需对象"); }
   foreach(var pair in capturedShapes){shapes[pair.Key]=pair.Value;saved[pair.Key]=capturedValues[pair.Key];}
   return new { ok = true, documentToken = documentToken, documentName = Convert.ToString(doc.Name), page = Convert.ToInt32(doc.ActivePage.Index), items = list, skipped = skipped, tiltApproximate = tiltBudgetExceeded };
  }
  dynamic Shape(string id) { if (!shapes.ContainsKey(id)) throw new Exception("对象记录已失效，请重新选择"); return shapes[id]; }
  void Validate(string id) {
   CheckReadBudget();
   VGCore.Shape s = (VGCore.Shape)Shape(id);
   if (!Usable(s)) throw new Exception("对象已锁定或不可编辑，请重新预览");
   var current = Describe(s); var before = saved[id];
   foreach (string k in new[] { "x", "y", "w", "h" }) if (Math.Abs(Convert.ToDouble(current[k]) - Convert.ToDouble(before[k])) > 0.00001) throw new Exception("对象位置或尺寸已变化，请重新记录并预览");
   if (!Object.Equals(current["layer"], before["layer"])) throw new Exception("对象图层已变化，请重新预览");
   foreach(string key in new[]{"type","fill","outline","outlineWidth","font","fontSize"}) if(!Object.Equals(current[key],before[key]))throw new Exception("对象样式已变化，请重新预览");
  }
  dynamic Range(IEnumerable<string> ids) { dynamic range = app.CreateShapeRange(); foreach (string id in ids) range.Add(Shape(id)); return range; }
  // 第六轮 AB（2026-09-10 反馈"入框有时候正确、有时候又失败"）：转到**绝对**角度。
  //
  // 原来 JS 侧算好一个相对旋转量（框角 − 记录时的源角）发过来，native 直接
  // Shape.Rotate(那个值)。只要源对象的角度在"记录"之后变过，这个差值就是错的：
  //   · 用户记录完又自己转了一下；
  //   · 上一次入框正是把它转过的（同一批对象再跑一次，就在已经转好的角度上再转一次）；
  //   · DetectTilt 的 tiltCache 按 StaticID 缓存，跨多次 capture 不失效，读回来的
  //     是这个对象**上一次**的角度（下面 Capture/Execute 开头的 tiltCache.Clear() 修的
  //     就是它）。
  // 现在改成：JS 只说"要转到多少度"，差值由这里在真正执行的那一刻按实时角度算。
  // 这样这个操作是幂等的——同一批对象连着跑两次，第二次不会再动。
  void RotateTo(dynamic s, double targetAngle) {
   double current;
   // 这里必须读**实时**角度，所以先把这个对象在 tiltCache 里的条目扔掉：马上就要转动它，
   // 缓存值转完立刻过期；同一次 execute 里如果它被读过一次，缓存里就已经是转之前的值了。
   // （不清这一条的话，连着调两次 RotateTo 会转两次同样的角度——单测场景 H 就是这么发现的。）
   try{tiltCache.Remove(Convert.ToString(s.StaticID));}catch{}
   try{current=DetectTilt(s,0);}catch(TimeoutException){throw;}catch{current=0;}
   // 转完之后缓存里那个值也是错的，一并扔掉。
   try{tiltCache.Remove(Convert.ToString(s.StaticID));}catch{}
   double delta=FoldDegrees(targetAngle-current);
   // 第七轮 A1：跟随角度只跟随目标的**轴向**，朝上/朝下由内容自己决定（用户反馈：
   // "需要分为朝上和朝下，按照读取内容计算，当前是所有都朝上计算的"）。要转超过 90°
   // 才能对上，说明这块内容本来就是倒着的：对齐到 目标角+180 才是它该去的位置。
   // JS 侧 geometry.js 的 alignedAngle 已经按记录时的角度选好了候选，这里再按**实时**
   // 角度兜一次底——记录之后用户又把内容转了 180°，或者角度读数在 tilt/RotationAngle
   // 两条路上不一致时，最终朝向仍然跟着对象现在的样子走，并且连跑两次不会来回翻。
   if(delta>90)delta-=180;else if(delta<-90)delta+=180;
   if(Math.Abs(delta)>0.01)s.Rotate(delta);
  }
  void Place(dynamic s, IDictionary<string, object> move) {
   s.SetSize(U(N(move, "w")), U(N(move, "h")));
   s.CenterX = U(N(move, "x") + N(move, "w") / 2);
   s.CenterY = U(N(move, "y") + N(move, "h") / 2);
  }
  // 第七轮 H3：超过这个数量才分块（日常操作保持单步撤销）；每块这么多个对象。
  const int MoveChunkThreshold = 300, MoveChunkSize = 300;
  static string FormatElapsed(long ms) { return ms < 1000 ? ms + " 毫秒" : (ms / 1000.0).ToString("0.0") + " 秒"; }
  object Execute(Dictionary<string, object> request) {
   var executeWatch = System.Diagnostics.Stopwatch.StartNew();
   Connect();
   if (S(request, "documentToken") != documentToken) throw new Exception("当前文档已变化，请重新记录");
   if(request.ContainsKey("page")&&Convert.ToInt32(request["page"])!=Convert.ToInt32(doc.ActivePage.Index))throw new Exception("当前页面已变化，请回原页重新执行");
   var plan = D(request["plan"]); string kind = S(plan, "kind");
   var ids = new HashSet<string>();
   if (plan.ContainsKey("ids")) foreach (object id in A(plan, "ids")) ids.Add(Convert.ToString(id));
   if (plan.ContainsKey("sourceIds")) foreach (object id in A(plan, "sourceIds")) ids.Add(Convert.ToString(id));
   if (plan.ContainsKey("sourceId")) ids.Add(S(plan, "sourceId"));
   if (plan.ContainsKey("moves")) foreach (object item in A(plan, "moves")) { var move = D(item); ids.Add(S(move, "id")); if (move.ContainsKey("frameId")) ids.Add(S(move, "frameId")); }
   if (plan.ContainsKey("groups")) foreach (object group in A(plan, "groups")) foreach (object id in (IEnumerable)group) ids.Add(Convert.ToString(id));
   foreach (string id in ids) Validate(id);
   if (kind == "select") { if (ids.Count > 0) Range(ids).CreateSelection(); return new { ok = true, message = "已选择 " + ids.Count + " 个对象" }; }
   if (!new[] { "group", "move", "duplicate", "replace", "style", "center", "dimensions" }.Contains(kind)) throw new Exception("不允许的操作");
   // 第六轮 AB：execute 会转动对象，缓存里的角度立刻就过期了。进来先清一次，RotateTo
   // 读到的才是实时角度。
   tiltCache.Clear();
   bool begun = false, optimizationChanged = false, eventsChanged = false;
   bool previousOptimization = Convert.ToBoolean(app.Optimization);
   bool previousEvents = true;
   try {
    if(!previousOptimization){app.Optimization=true;optimizationChanged=true;OptimizationOwnerSince=DateTime.UtcNow;}
    // 第七轮 H2：批量期间关掉事件派发。Optimization 抑制的是屏幕重绘，EventsEnabled
    // 抑制的是每一次改动触发的事件链——两件不同的事，之前只做了前一半。
    // 和 Optimization 一样：只有原来是开着的才由我们关、也只有我们关的才由我们恢复。
    try{previousEvents=Convert.ToBoolean(app.EventsEnabled);if(previousEvents){app.EventsEnabled=false;eventsChanged=true;}}catch{previousEvents=true;}
    doc.BeginCommandGroup("CDR Tools " + kind); begun = true;
    if (kind == "group") foreach (object group in A(plan, "groups")) { var members = ((IEnumerable)group).Cast<object>().Select(Convert.ToString).ToArray(); if (members.Length > 1) Range(members).Group(); }
    if (kind == "duplicate") { dynamic range = Range(A(plan, "ids").Select(Convert.ToString)); foreach (object item in A(plan, "offsets")) { var o = D(item); range.Duplicate(U(N(o, "dx")), U(N(o, "dy"))); } }
    // 第七轮 H3：大批量分块提交。
    //
    // 背景：ServeLoop 把 Execute 排到 **CDR 的 UI 线程**上跑（Docker.cs 的
    // dispatcher.BeginInvoke），整个过程包在一个 BeginCommandGroup 里。2000 个对象的
    // 批量入框会把那条线程占住好几秒——而这期间 Electron 那边任何走激活链的调用都会
    // 被反向阻塞，这正是用户报的卡死。
    // 命令组中途泵消息是不安全的（用户输入会重入对象模型、落进半完成的撤销组里），
    // 所以走另一条路：把 moves 拆成若干块，**每块一个独立的命令组**，块与块之间才让出
    // 消息泵。代价是大批量的撤销从 1 步变成 N 步——只对超过阈值的批量生效，日常几十个
    // 对象的操作仍然是单步撤销，行为一个字节都不变。
    if (new[] { "move", "replace", "style", "center" }.Contains(kind)) {
     var moveItems = A(plan, "moves").ToList();
     int chunk = moveItems.Count > MoveChunkThreshold ? MoveChunkSize : 0;
     int done = 0;
     foreach (object item in moveItems) {
      // 攒够一块就收尾、让泵、再开下一块。第一块用的是外面已经开好的那个命令组。
      if (chunk > 0 && done > 0 && done % chunk == 0) {
       doc.EndCommandGroup(); begun = false;
       if (YieldPump != null) YieldPump();
       doc.BeginCommandGroup("CDR Tools " + kind); begun = true;
      }
      done++;
     var m = D(item); dynamic target = Shape(S(m, "id"));
     bool rotate = m.ContainsKey("targetAngle");
     if (kind == "style") { dynamic source = Shape(S(plan, "sourceId")); target.Fill.CopyAssign(source.Fill); target.Outline.CopyAssign(source.Outline); }
     else if (kind == "replace") {
      dynamic replacement = Shape(S(plan, "sourceId")).Duplicate(0, 0);
      replacement.MoveToLayer(target.Layer); Place(replacement, m);
      if (rotate) { RotateTo(replacement, N(m, "targetAngle")); replacement.CenterX = U(N(m, "x") + N(m, "w") / 2); replacement.CenterY = U(N(m, "y") + N(m, "h") / 2); }
      replacement.OrderFrontOf(target); target.Delete();
     } else {
      dynamic moved = kind == "center" && B(plan, "copy") ? target.Duplicate(0, 0) : target;
      Place(moved, m);
      if (rotate) { RotateTo(moved, N(m, "targetAngle")); moved.CenterX = U(N(m, "x") + N(m, "w") / 2); moved.CenterY = U(N(m, "y") + N(m, "h") / 2); }
      if (kind == "center" && B(plan, "powerClip")) moved.AddToPowerClip(Shape(S(m, "frameId")), -1);
     }
    }
    }
    if (kind == "dimensions") {
     string marker,legacyMarker;
     using(var hash=System.Security.Cryptography.SHA256.Create()){
      // markerKey=对象+轴向+方位+整体+间距；legacy 兼容 4.8.9 之前仅按 sourceIds 的 marker，
      // 重标同一选择时把旧版标注一并收走，避免升级后新旧两组并存。
      string legacy=String.Join(",",A(plan,"sourceIds").Select(Convert.ToString).OrderBy(x=>x));
      legacyMarker="CDRTools.Dimension:"+BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(legacy))).Replace("-","").Substring(0,24);
      marker="CDRTools.Dimension:"+BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(S(plan,"markerKey",legacy)))).Replace("-","").Substring(0,24);
     }
     dynamic layer = doc.ActiveLayer;
     var old = new List<dynamic>();
     dynamic all = doc.ActivePage.Shapes.All();
     int allCount = Convert.ToInt32(all.Count);
     for (int i = 1; i <= allCount; i++) { dynamic s = all.Item(i); if (Convert.ToString(s.Name) == marker || Convert.ToString(s.Name) == legacyMarker) old.Add(s); }

     string hex=S(plan,"color","#ed2435");if(!System.Text.RegularExpressions.Regex.IsMatch(hex,"^#[a-fA-F0-9]{6}$"))throw new Exception("标注颜色无效");
     dynamic color=app.CreateRGBColor(Convert.ToInt32(hex.Substring(1,2),16),Convert.ToInt32(hex.Substring(3,2),16),Convert.ToInt32(hex.Substring(5,2),16));
     var created=new List<dynamic>();
     string dimensionStage="数字";
     try {
      foreach(object item in A(plan,"dims")) {
       var d=D(item);
       dimensionStage="原生尺寸线";
       VGCore.SnapPoint point1=((VGCore.Document)doc).CreateFreeSnapPoint(U(N(d,"x1")),U(N(d,"y1")));
       VGCore.SnapPoint point2=((VGCore.Document)doc).CreateFreeSnapPoint(U(N(d,"x2")),U(N(d,"y2")));
       string unit=S(plan,"unit","mm");
       int units=unit=="cm"?13:unit=="m"?9:unit=="in"?1:unit=="pt"?18:15;
       // VGCore 2026: two SnapPoint objects, followed by native formatting options.
       // Keep both the extension lines and text under CorelDRAW's dimension controller.
       VGCore.Shape dimension=((VGCore.Layer)layer).CreateLinearDimension((VGCore.cdrLinearDimensionType)Convert.ToInt32(d["axis"]),point1,point2,
        false,U(N(d,"textX")),U(N(d,"textY")),0,plan.ContainsKey("decimals")?(int)N(plan,"decimals"):0,B(plan,"showUnit"),(VGCore.cdrDimensionLinearUnits)units,
        VGCore.cdrDimensionPlacement.cdrDimensionWithinLine,false,false,true,"","",U(.12),null,(VGCore.Color)color,S(plan,"font","Arial"),N(plan,"fontSize"),(VGCore.Color)color);
       created.Add(dimension);dimension.Name=marker;
       dimension.Dimension.DynamicText=true;
       dimension.Dimension.TextShape.Name=marker+":text";

      }
      foreach(dynamic previous in old) previous.Delete();
     } catch (Exception dimensionError) {
      foreach(dynamic dim in created)try{dim.Delete();}catch{}
      throw new Exception("创建尺寸标注失败（"+dimensionStage+"）："+dimensionError.GetBaseException().Message);
     }
    }
   } catch (Exception e) { throw new Exception("操作未完全完成，可 Ctrl+Z 撤销本次操作：" + e.Message); }
   // Explicit source/sample records are reusable. Validate rejects changed/deleted objects;
   // Connect resets the bounded cache when the active document changes.
   finally {
    try { if (begun) doc.EndCommandGroup(); }
    finally {
     try{ if(eventsChanged)app.EventsEnabled=previousEvents; }
     finally { if(optimizationChanged){app.Optimization=previousOptimization;OptimizationOwnerSince=null;try{app.ActiveWindow.Refresh();}catch{}} }
    }
   }
   // 把泛泛的"已执行"换成实际耗时，方便判断是不是这次选区太大/太慢。
   return new { ok = true, message = "已执行，耗时 " + FormatElapsed(executeWatch.ElapsedMilliseconds) };
  }
  object ClearDimensions(){
   Connect();var targets=new List<dynamic>();dynamic all=doc.ActivePage.Shapes.All();
   int allCount=Convert.ToInt32(all.Count);
   for(int i=1;i<=allCount;i++){dynamic shape=all.Item(i);string name=Convert.ToString(shape.Name);if(name.StartsWith("CDRTools.Dimension:")&&!name.EndsWith(":text")&&!Convert.ToBoolean(shape.Locked)&&Convert.ToBoolean(shape.Layer.Editable))targets.Add(shape);}
   if(targets.Count==0)return new{ok=true,message="当前页没有本插件生成的标注"};
   doc.BeginCommandGroup("千 · 清除标注");try{foreach(dynamic shape in targets)shape.Delete();}finally{doc.EndCommandGroup();}
   return new{ok=true,message="已清除当前页标注"};
  }
  // 四色黑（C/M/Y/K 都有成分且 K≥50 的合成黑）→ K100 单色黑，填充与轮廓一并处理。
  object BlackConvert(Dictionary<string,object> request){
   Connect();string scope=S(request,"scope","selection");
   if(scope=="selection"&&Convert.ToInt32(app.ActiveSelectionRange.Count)==0)throw new Exception("请先选择对象，或把范围改为当前页/全文档");
   dynamic all=scope=="page"?doc.ActivePage.Shapes.All():scope=="layer"?doc.ActiveLayer.Shapes.All():scope=="document"?(dynamic)doc.Shapes.All():app.ActiveSelectionRange;
   int fills=0,outlines=0;bool begun=false;
   try{doc.BeginCommandGroup("千 · 四色黑转单色黑");begun=true;
    int count=Convert.ToInt32(all.Count);if(count>5000)throw new Exception("单次最多处理 5000 个对象，请缩小范围");
    for(int i=1;i<=count;i++)ConvertBlacks(all.Item(i),ref fills,ref outlines);
   }catch(Exception e){throw new Exception("转换未完全完成，可 Ctrl+Z 撤销："+e.Message);}
   finally{if(begun)doc.EndCommandGroup();}
   if(fills+outlines==0)return new{ok=true,message="没有找到四色黑（C、M、Y、K 都有值且 K≥50）的填充或轮廓"};
   return new{ok=true,message="已把 "+fills+" 处填充、"+outlines+" 处轮廓转为 K100 单色黑"};
  }
  void ConvertBlacks(dynamic s,ref int fills,ref int outlines){
   int type=Convert.ToInt32(s.Type);
   if(type==7){dynamic members=s.Shapes;int memberCount=Convert.ToInt32(members.Count);for(int i=1;i<=memberCount;i++)ConvertBlacks(members.Item(i),ref fills,ref outlines);return;}
   try{dynamic fill=s.Fill;if(Convert.ToInt32(fill.Type)==1&&FixRichBlack(fill.UniformColor))fills++;}catch{}
   try{dynamic outline=s.Outline;if(Convert.ToInt32(outline.Type)!=0&&FixRichBlack(outline.Color))outlines++;}catch{}
  }
  static bool FixRichBlack(dynamic color){
   try{
    if(Convert.ToInt32(color.Type)!=2)return false; // cdrColorCMYK
    int c=Convert.ToInt32(color.CMYKCyan),m=Convert.ToInt32(color.CMYKMagenta),y=Convert.ToInt32(color.CMYKYellow),k=Convert.ToInt32(color.CMYKBlack);
    if(c>0&&m>0&&y>0&&k>=50){color.CMYKAssign(0,0,0,100);return true;}
   }catch{}
   return false;
  }
  static string SafeFileName(string value){
   string name=Convert.ToString(value??"");
   int dot=name.LastIndexOf('.');if(dot>0)name=name.Substring(0,dot);
   var builder=new StringBuilder();
   foreach(char c in name)if(Array.IndexOf(Path.GetInvalidFileNameChars(),c)<0)builder.Append(c);
   return builder.ToString().Trim();
  }
  // 一键导出图片：当前页或当前所选导出为 PNG/JPG，支持 dpi、透明背景（PNG）与抗锯齿。
  object ExportImage(Dictionary<string,object> request){
   Connect();
   bool selection=S(request,"scope","page")=="selection";
   if(selection&&Convert.ToInt32(app.ActiveSelectionRange.Count)==0)throw new Exception("请先选择要导出的对象，或把范围改为当前页");
   double x=0,y=0,w=0,h=0;
   if(selection){
    dynamic range=app.ActiveSelectionRange;
    double minX=double.MaxValue,minY=double.MaxValue,maxX=double.MinValue,maxY=double.MinValue;
    int rangeCount=Convert.ToInt32(range.Count);
    for(int i=1;i<=rangeCount;i++){
     double ix=0,iy=0,iw=0,ih=0;range.Item(i).GetBoundingBox(ref ix,ref iy,ref iw,ref ih,false);
     minX=Math.Min(minX,ix);minY=Math.Min(minY,iy);maxX=Math.Max(maxX,ix+iw);maxY=Math.Max(maxY,iy+ih);
    }
    if(minX==double.MaxValue)throw new Exception("所选对象没有可导出的内容");
    x=minX;y=minY;w=maxX-minX;h=maxY-minY;
   }else{
    dynamic page=doc.ActivePage;
    x=Convert.ToDouble(page.LeftX);y=Convert.ToDouble(page.BottomY);
    w=Convert.ToDouble(page.RightX)-x;h=Convert.ToDouble(page.TopY)-y;
   }
   if(w<=0||h<=0)throw new Exception("导出区域尺寸无效");
   double dpi=N(request,"dpi");if(dpi<36||dpi>2400)dpi=300;
   double wmm=Mm(w),hmm=Mm(h);
   int width=Math.Max(1,(int)Math.Round(wmm/25.4*dpi)),height=Math.Max(1,(int)Math.Round(hmm/25.4*dpi));
   if((double)width*(double)height>400000000)throw new Exception("分辨率过高（"+width+"×"+height+"），请降低 dpi");
   string format=S(request,"format","png");if(format!="png"&&format!="jpg")format="png";
   int filter=format=="jpg"?774:802;
   bool transparent=format=="png"&&B(request,"transparent");
   bool smooth=B(request,"smooth");
   string directory=S(request,"directory");
   if(directory=="")directory=Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
   if(!Path.IsPathRooted(directory))throw new Exception("导出路径无效");
   Directory.CreateDirectory(directory);
   bool autoName=B(request,"autoName");
   string baseName=autoName?DateTime.Now.ToString("yyMMdd"):SafeFileName(S(request,"fileName"));
   if(baseName=="")throw new Exception("请输入文件名或勾选自动命名");
   int serial=1;string file;
   do{file=Path.Combine(directory,baseName+(autoName?"_"+serial:serial==1?"":"_"+serial)+"."+format);serial++;if(serial>100000)throw new Exception("同名文件过多，请更换目录");}
   while(File.Exists(file)||(autoName&&(File.Exists(Path.ChangeExtension(file,"png"))||File.Exists(Path.ChangeExtension(file,"jpg")))));
   dynamic palette=app.CreateStructPaletteOptions();
   dynamic area=app.CreateRect(x,y,w,h);
   dynamic filter2=doc.ExportBitmap(file,filter,selection?2:1,4,width,height,(int)Math.Round(dpi),(int)Math.Round(dpi),smooth?1:0,false,transparent,true,false,0,palette,area);
   filter2.Finish();
   if(!File.Exists(file)||new FileInfo(file).Length==0)throw new Exception("导出失败，请检查文件名和路径");
   return new{ok=true,path=file,directory=Path.GetDirectoryName(file),message="已导出 "+Path.GetFileName(file)+"（"+width+"×"+height+" px · "+Math.Round(dpi)+"dpi）"};
  }
  class TextReplacement {
   public object Shape; public string Id,Original,Replacement; public int Page;
  }
  class TextPreview {
   public string Token,Scope;public int Page;public object PageRef;public DateTime Created;
   public List<TextReplacement> Targets;public HashSet<string> Selection;
  }
  readonly Dictionary<string,TextPreview> textPreviews=new Dictionary<string,TextPreview>();
  static string FlatText(string value){return System.Text.RegularExpressions.Regex.Replace(value??"",@"\s+","");}
  List<TextReplacement> ReadReplacementTargets(string scope){
   var result=new List<TextReplacement>();
   int first=scope=="document"?1:Convert.ToInt32(doc.ActivePage.Index),last=scope=="document"?Convert.ToInt32(doc.Pages.Count):first;
   for(int page=first;page<=last;page++){
    var found=new List<dynamic>();CollectTextShapes(scope=="selection"?app.ActiveSelectionRange:doc.Pages.Item(page).Shapes,found,0);
    foreach(dynamic shape in found){CheckReadBudget();if(result.Count>=20000)throw new Exception("文本数量过多，请缩小范围");result.Add(new TextReplacement{Shape=(object)shape,Id=Convert.ToString(shape.StaticID),Page=page,Original=Convert.ToString(shape.Text.Story.Text)});}
   }
   if(result.Count>20000)throw new Exception("文本数量过多，请缩小范围");
   return result;
  }
  object PreviewReplaceText(Dictionary<string,object> request){
   Connect();string scope=S(request,"scope","page");
   if(!new[]{"page","document","selection"}.Contains(scope))throw new Exception("替换范围无效");
   var pairs=new Dictionary<string,string>();
   foreach(object item in A(request,"pairs")){
    var pair=D(item);string find=S(pair,"find").Trim(),replacement=S(pair,"replace");
    if(find==""||replacement.Trim()=="")continue;
    if(pairs.ContainsKey(find)&&pairs[find]!=replacement)throw new Exception("相同原文对应多个不同结果，请逐条替换");
    pairs[find]=replacement;
   }
   if(pairs.Count==0||pairs.Count>200)throw new Exception("请填写 1–200 条需要替换的 CDR 原文");
   var all=ReadReplacementTargets(scope);var targets=new List<TextReplacement>();var hit=new HashSet<string>();
   bool whole=!request.ContainsKey("wholeWord")||B(request,"wholeWord");
   var keys=pairs.Keys.OrderByDescending(k=>k.Length).ThenBy(k=>k,StringComparer.Ordinal).ToArray();
   string pattern=String.Join("|",keys.Select((k,i)=>"(?<p"+i+">"+(whole?@"(?<![\p{L}\p{N}_])":"")+System.Text.RegularExpressions.Regex.Escape(k)+(whole?@"(?![\p{L}\p{N}_])":"")+")").ToArray());
   var matcher=new System.Text.RegularExpressions.Regex(pattern,System.Text.RegularExpressions.RegexOptions.CultureInvariant,TimeSpan.FromMilliseconds(200));
   foreach(var target in all){
    CheckReadBudget();
    bool matched=false;string output=matcher.Replace(target.Original,m=>{
     for(int i=0;i<keys.Length;i++)if(m.Groups["p"+i].Success){matched=true;hit.Add(keys[i]);return pairs[keys[i]];}return m.Value;
    });
    if(!matched)continue;
    if(!Usable((dynamic)target.Shape))throw new Exception("匹配对象已锁定或不可编辑，请调整后重新预览");
    target.Replacement=output;targets.Add(target);
   }
   int missed=pairs.Count-hit.Count;
   if(targets.Count==0)throw new Exception("未找到匹配的 CDR 原文，未做修改");
   foreach(string old in textPreviews.Where(p=>(DateTime.UtcNow-p.Value.Created).TotalMinutes>2).Select(p=>p.Key).ToArray())textPreviews.Remove(old);
   if(textPreviews.Count>=20)textPreviews.Remove(textPreviews.OrderBy(p=>p.Value.Created).First().Key);
   string id=Guid.NewGuid().ToString("N");
   dynamic highlight=app.CreateShapeRange();int activePage=Convert.ToInt32(doc.ActivePage.Index);
   foreach(var target in targets)if(target.Page==activePage)highlight.Add((dynamic)target.Shape);
   if(Convert.ToInt32(highlight.Count)>0)highlight.CreateSelection();
   textPreviews[id]=new TextPreview{Token=documentToken,Scope=scope,Page=Convert.ToInt32(doc.ActivePage.Index),PageRef=(object)doc.ActivePage,Created=DateTime.UtcNow,Targets=targets,Selection=new HashSet<string>((scope=="selection"?targets:all).Select(t=>t.Id))};
   return new{ok=true,previewId=id,documentName=Convert.ToString(doc.Name),scope=scope,missed=missed,targets=targets.Select(t=>new{id=t.Id,page=t.Page,original=t.Original,replacement=t.Replacement}).ToArray()};
  }
  object ReplaceText(Dictionary<string,object> request){
   Connect();TextPreview preview;string id=S(request,"previewId");
   if(!textPreviews.TryGetValue(id,out preview))throw new Exception("请先预览匹配对象，再确认替换");
   textPreviews.Remove(id);
   if((DateTime.UtcNow-preview.Created).TotalMinutes>2)throw new Exception("替换预览已过期，请重新预览");
   // Corel can return a fresh COM wrapper for the same page; compare the retained
   // page's live index and the active index, then validate stable shape IDs below.
   if(preview.Token!=documentToken||preview.Page!=Convert.ToInt32(doc.ActivePage.Index)||preview.Page!=Convert.ToInt32(((dynamic)preview.PageRef).Index))throw new Exception("文档或页面已切换，请重新预览；未做修改");
   var current=ReadReplacementTargets(preview.Scope);
   if(preview.Scope=="selection"&&!preview.Selection.SetEquals(current.Select(t=>t.Id)))throw new Exception("选中对象已变化，请重新预览；未做修改");
   var byId=current.ToDictionary(t=>t.Page+":"+t.Id);
   foreach(var target in preview.Targets){
    CheckReadBudget();TextReplacement now;byId.TryGetValue(target.Page+":"+target.Id,out now);
    if(now==null||now.Original!=target.Original||!Usable((dynamic)now.Shape))throw new Exception("原文、对象或可编辑状态已变化，请重新预览；未做修改");
    target.Shape=now.Shape;
   }
   bool begun=false,optimizationChanged=false;
   bool previousOptimization=Convert.ToBoolean(app.Optimization);
   try{
    // 2026-09 修复：批量替换一直没设 app.Optimization——Execute() 对所有批量操作都会
    // 先关掉画布重绘再逐个改（见上面 kind=="move"/"replace" 等分支），唯独这条 OCR 批量
    // 替换漏了，导致每改一处文字 CDR 就重绘一次画布。几十处文字、尤其带特效/大字号的
    // 文档，逐次重绘的总耗时很容易超过 Docker.cs ServeLoop 里那个 30 秒的硬超时，
    // 报"CDR 未响应"——但 CDR 那边其实还在继续跑，只是宿主等不下去先报错了。
    if(!previousOptimization){app.Optimization=true;optimizationChanged=true;OptimizationOwnerSince=DateTime.UtcNow;}
    doc.BeginCommandGroup("千 · OCR 替换文本");begun=true;
    foreach(var target in preview.Targets)((dynamic)target.Shape).Text.Story.Text=target.Replacement;
   }catch(Exception error){throw new Exception("替换未完全完成，可 Ctrl+Z 撤销："+error.Message);}
   finally{
    try{if(begun)doc.EndCommandGroup();}
    finally{if(optimizationChanged){app.Optimization=previousOptimization;OptimizationOwnerSince=null;try{app.ActiveWindow.Refresh();}catch{}}}
   }
   return new{ok=true,replaced=preview.Targets.Count,message="已替换 "+preview.Targets.Count+" 处文本"};
  }
  void CollectTextShapes(dynamic collection,List<dynamic> output,int depth){
   if(depth>32||output.Count>20000)throw new Exception("文本层级或数量过多，请缩小范围");
   int count=Convert.ToInt32(collection.Count);for(int i=1;i<=count;i++){CheckReadBudget();dynamic s=collection.Item(i);int type=Convert.ToInt32(s.Type);if(type==6)output.Add(s);else if(type==7)CollectTextShapes(s.Shapes,output,depth+1);}
  }
  void TextShapes(dynamic collection, int page, List<object> output, int depth) {
   if (depth > 32 || output.Count > 20000) throw new Exception("文本层级或数量过多，请缩小范围");
   int count=Convert.ToInt32(collection.Count);for (int i = 1; i <= count; i++) {
    CheckReadBudget();
    dynamic s = collection.Item(i);
    int type = Convert.ToInt32(s.Type);   // 一次 COM 属性调用，别在下面再读一遍
    if (type == 6) {
     CheckReadBudget();var info = Bounds(s); output.Add(new { id = Convert.ToString(s.StaticID), page = page, text = Convert.ToString(s.Text.Story.Text), x = info["x"], y = info["y"], h = info["h"] });
    } else if (type == 7) TextShapes(s.Shapes, page, output, depth + 1);
   }
  }
  bool LocateIn(dynamic collection,string id,int depth) {
   if(depth>32)return false;
   // Count 原来写在循环条件里，每转一圈都要重新问一次 COM；和 TextShapes 一样先取一次。
   int count=Convert.ToInt32(collection.Count);
   for(int i=1;i<=count;i++){
    dynamic s=collection.Item(i);
    if(Convert.ToString(s.StaticID)==id){s.CreateSelection();return true;}
    if(Convert.ToInt32(s.Type)==7&&LocateIn(s.Shapes,id,depth+1))return true;
   }
   return false;
  }
  public static Bridge FromApplication(object host) { return new Bridge { app = host, version = Convert.ToInt32(((dynamic)host).VersionMajor) }; }
  public string Dispatch(string line) {
   try { if (line.Length > 8000000) throw new Exception("请求过大");readWatch=System.Diagnostics.Stopwatch.StartNew();readBudgetCount=0; return json.Serialize(Handle(json.Deserialize<Dictionary<string,object>>(line))); }
   catch (Exception e) { return json.Serialize(new { ok = false, error = e.Message }); }
   finally{readWatch=null;}
  }
  object Handle(Dictionary<string, object> request) {
    string command = S(request,"command");
    if(command=="selectSame")return SelectSame(request);
    if(command=="clearDimensions")return ClearDimensions();
    if(command=="blackConvert")return BlackConvert(request);
    if(command=="exportImage")return ExportImage(request);
    if(command=="previewReplaceText")return PreviewReplaceText(request);
    if(command=="replaceText")return ReplaceText(request);
    if(command=="imageCapture")return CaptureImage(request);
   if(command=="imageImport")return ImportImage(request);
   if (command == "capture") return Capture(S(request,"scope","selection"),B(request,"extremes"),B(request,"tilt"));
   if (command == "execute") return Execute(request);
   if (command == "clear") { shapes.Clear(); saved.Clear(); return new { ok = true }; }
   Connect();
   if(command=="locate") {
    if(S(request,"documentToken")!=documentToken)throw new Exception("文档已切换，请重新读取");
    int page=Convert.ToInt32(request["page"]);
    if(page<1||page>Convert.ToInt32(doc.Pages.Count))throw new Exception("页码已失效");
    dynamic targetPage=doc.Pages.Item(page);targetPage.Activate();
    if(!LocateIn(targetPage.Shapes,S(request,"id"),0))throw new Exception("文字对象已不存在，请重新读取");
    return new{ok=true};
   }
   if (command == "status") return new { ok = true, version = version, documentName = Convert.ToString(doc.Name), documentToken = documentToken, selected = Convert.ToInt32(app.ActiveSelectionRange.Count) };
   if (command == "text") {
    var text = new List<object>(); string scope = S(request,"scope","page");
    if (scope == "document") for (int i = 1; i <= Convert.ToInt32(doc.Pages.Count); i++) TextShapes(doc.Pages.Item(i).Shapes, i, text, 0);
    else TextShapes(scope == "selection" ? app.ActiveSelectionRange : doc.ActivePage.Shapes, Convert.ToInt32(doc.ActivePage.Index), text, 0);
    return new { ok = true, documentToken = documentToken, documentName = Convert.ToString(doc.Name), items = text };
   }
   throw new Exception("未知命令");
  }
  [STAThread] public static void Main(string[] args) {
   Console.InputEncoding = new UTF8Encoding(false); Console.OutputEncoding = new UTF8Encoding(false);
   var bridge = new Bridge { version = args.Length > 0 ? Int32.Parse(args[0]) : 27 };
   string line;
   while ((line = Console.ReadLine()) != null) {
    Console.WriteLine(bridge.Dispatch(line));
   }
  }
 }
}
