using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Interop;
using System.Linq;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using System.Windows.Controls.Primitives;
using System.Runtime.InteropServices;
using Microsoft.Win32;

namespace CdrTools {
 public static class HostTheme {
  static string cached;static int cachedMajor=-1;static DateTime cachedAt;
  // pluginState 轮询会为每个功能窗口各取一次主题（可见时每秒一轮）；配色是用户手动改的，
  // 缓存 1 秒既跟手，又把这条热路径上的注册表访问压到每秒最多一次。
  public static string Read(int major) {
   if(cached!=null&&major==cachedMajor&&(DateTime.UtcNow-cachedAt).TotalMilliseconds<1000)return cached;
   cachedMajor=major;cachedAt=DateTime.UtcNow;return cached=ReadFresh(major);
  }
  static string ReadFresh(int major) {
   try {using(var key=Registry.CurrentUser.OpenSubKey(@"Software\Corel\CorelDRAW\"+major+@".0\Draw\Application Preferences\WindowScheme")) {
    string value=key==null?"":Convert.ToString(key.GetValue("Colors"));string lower=value.ToLowerInvariant();
    if(lower.Contains("black"))return "black";if(lower.Contains("dark"))return "dark";if(lower.Contains("medium")||lower.Contains("grey"))return "medium";if(lower.Contains("light")||lower.Contains("white"))return "light";
   }}catch {}return "dark";
  }
  public static Brush Brush(string hex){return new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));}
  public static void Apply(Control control,string theme) {
   bool dark=theme=="dark"||theme=="black";control.Background=Brush(theme=="black"?"#202020":dark?"#282828":theme=="medium"?"#b6b6b6":"#f1f1f1");control.Foreground=Brush(dark?"#eeeeee":"#202020");
   var style=new Style(typeof(Button));style.Setters.Add(new Setter(Control.BackgroundProperty,control.Background));style.Setters.Add(new Setter(Control.ForegroundProperty,control.Foreground));style.Setters.Add(new Setter(Control.BorderBrushProperty,Brush(dark?"#575757":"#888888")));style.Setters.Add(new Setter(Control.BorderThicknessProperty,new Thickness(0)));style.Setters.Add(new Setter(Control.HorizontalContentAlignmentProperty,HorizontalAlignment.Center));style.Setters.Add(new Setter(Control.PaddingProperty,new Thickness(7,4,7,4)));
   var template=new ControlTemplate(typeof(Button));var border=new FrameworkElementFactory(typeof(Border));border.SetValue(Border.BackgroundProperty,new TemplateBindingExtension(Control.BackgroundProperty));border.SetValue(Border.BorderBrushProperty,new TemplateBindingExtension(Control.BorderBrushProperty));border.SetValue(Border.BorderThicknessProperty,new TemplateBindingExtension(Control.BorderThicknessProperty));border.SetValue(Border.PaddingProperty,new TemplateBindingExtension(Control.PaddingProperty));var content=new FrameworkElementFactory(typeof(ContentPresenter));content.SetValue(ContentPresenter.HorizontalAlignmentProperty,new TemplateBindingExtension(Control.HorizontalContentAlignmentProperty));content.SetValue(ContentPresenter.VerticalAlignmentProperty,VerticalAlignment.Center);border.AppendChild(content);template.VisualTree=border;style.Setters.Add(new Setter(Control.TemplateProperty,template));
   var hover=new Trigger {Property=UIElement.IsMouseOverProperty,Value=true};hover.Setters.Add(new Setter(Control.BackgroundProperty,Brush(dark?"#484848":"#dedede")));style.Triggers.Add(hover);control.Resources[typeof(Button)]=style;
  }
 }
 public class ToolbarUI : UserControl {
  static readonly List<WeakReference> instances=new List<WeakReference>();
  [DllImport("user32.dll")]static extern bool RedrawWindow(IntPtr hwnd,IntPtr rect,IntPtr region,uint flags);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int MessageBox(IntPtr hwnd,string text,string caption,uint flags);
  public string AppliedLayout {get;private set;}
  public static int ApplySavedLayout(){
   int count=0;
   foreach(var reference in instances.ToArray()){
    var toolbar=reference.Target as ToolbarUI;
    if(toolbar==null||toolbar.Dispatcher.HasShutdownStarted){instances.Remove(reference);continue;}
    Action apply=()=>{toolbar.Rebuild();toolbar.UpdateLayout();var source=PresentationSource.FromVisual(toolbar) as HwndSource;if(source!=null)RedrawWindow(source.Handle,IntPtr.Zero,IntPtr.Zero,0x185);};
    if(toolbar.Dispatcher.CheckAccess())apply();else toolbar.Dispatcher.Invoke(apply);
    count++;
   }
   return count;
  }
  bool arranging;Point dragStart;
  [DllImport("user32.dll",EntryPoint="GetWindowLongW")]static extern int GetWindowStyle(IntPtr hwnd,int index);
  [DllImport("user32.dll",EntryPoint="SetWindowLongW")]static extern int SetWindowStyle(IntPtr hwnd,int index,int value);
  [DllImport("user32.dll")]static extern bool SetWindowPos(IntPtr hwnd,IntPtr after,int x,int y,int cx,int cy,uint flags);
  void ConfigureSurface(){var source=PresentationSource.FromVisual(this) as HwndSource;if(source==null)return;
   if(source.CompositionTarget!=null){source.CompositionTarget.RenderMode=RenderMode.SoftwareOnly;source.CompositionTarget.BackgroundColor=((SolidColorBrush)Background).Color;}
   int style=GetWindowStyle(source.Handle,-16);if((style&0x40000000)==0)return;SetWindowStyle(source.Handle,-16,style&~0x00800000&~0x00400000);
   int extra=GetWindowStyle(source.Handle,-20);SetWindowStyle(source.Handle,-20,extra&~0x00000200&~0x00020000);
   SetWindowPos(source.Handle,IntPtr.Zero,0,0,0,0,0x0027);
  }
  void SaveArrangement(ToolbarItem[] items){
   Dispatcher.BeginInvoke(new Action(()=>{try{int before=LayoutBuildCount;ToolbarLayout.Save(items);if(LayoutBuildCount==before)Rebuild();}catch(Exception error){System.Windows.MessageBox.Show("工具栏保存失败："+error.Message,"千 · 工具栏");}}),DispatcherPriority.Background);
  }
  // 第五轮 S2：工具栏几乎被按钮铺满，只有"行的空白处"才能弹出这几项，用户实际上点不到。
  // 每个按钮自己的右键菜单也补上，行为和空白处一致。
  // 用户反馈追加：卡死时（点击没反应、CDR 未响应）需要一个手动重启入口——"重启插件"
  // 强杀共享后端进程并清空 native 侧的窗口记录，下一次点工具栏会像重新打开一样重新启动。
  static void AppendSessionItems(ContextMenu menu){
   menu.Items.Add(new Separator());
   var settingsItem=new MenuItem{Header="设置"};settingsItem.Click+=(s,e)=>{e.Handled=true;PluginSession.Open("settings","");};menu.Items.Add(settingsItem);
   var closeAllItem=new MenuItem{Header="全部关闭"};closeAllItem.Click+=(s,e)=>{e.Handled=true;PluginSession.CloseAllViews();};menu.Items.Add(closeAllItem);
   menu.Items.Add(new Separator());
   var restartItem=new MenuItem{Header="重启插件（卡死时使用）"};
   restartItem.Click+=(s,e)=>{
    e.Handled=true;
    int choice=MessageBox(PluginSession.ResolveHostWindow(),"将强制关闭所有已打开的功能窗口并重启插件后台，未保存的内容会丢失。\n仅在插件卡死、点击没有反应时使用。确定要重启吗？","千 · 重启插件",0x30|0x4|0x40000);
    if(choice==6)PluginSession.RestartRuntime();
   };
   menu.Items.Add(restartItem);
   // 第六轮 Y1(d)：卡顿反馈里最缺的就是现场。两侧日志分别在 runtime-stall.log 和
   // native-stall.log 里，让用户自己去 %AppData% 翻是不现实的——一键打包到桌面。
   var diagItem=new MenuItem{Header="导出诊断包（卡顿后发给开发）"};
   diagItem.Click+=(s,e)=>{e.Handled=true;PluginSession.ExportDiagnostics();};
   menu.Items.Add(diagItem);
  }
  void WireDrag(Button button,string id){
   button.AllowDrop=true;
   button.PreviewMouseLeftButtonDown+=(s,e)=>{dragStart=e.GetPosition(this);};
   button.PreviewMouseMove+=(s,e)=>{if(!arranging||e.LeftButton!=System.Windows.Input.MouseButtonState.Pressed)return;Point p=e.GetPosition(this);if(Math.Abs(p.X-dragStart.X)<SystemParameters.MinimumHorizontalDragDistance&&Math.Abs(p.Y-dragStart.Y)<SystemParameters.MinimumVerticalDragDistance)return;
    e.Handled=true;DragDrop.DoDragDrop(button,new DataObject("CDRTools.Button",id),DragDropEffects.Move);
   };
   button.DragOver+=(s,e)=>{e.Effects=arranging&&e.Data.GetDataPresent("CDRTools.Button")?DragDropEffects.Move:DragDropEffects.None;e.Handled=true;};
   button.Drop+=(s,e)=>{if(!arranging||!e.Data.GetDataPresent("CDRTools.Button"))return;string from=Convert.ToString(e.Data.GetData("CDRTools.Button"));var items=ToolbarLayout.Read().ToList();var moving=items.FirstOrDefault(i=>i.id==from);if(moving==null||from==id)return;items.Remove(moving);int at=items.FindIndex(i=>i.id==id);if(at<0)return;moving.visible=true;moving.collapsed=false;items.Insert(at,moving);SaveArrangement(items.ToArray());e.Handled=true;};
   var menu=new ContextMenu();var arrange=new MenuItem{Header="调整顺序",IsCheckable=true,IsChecked=arranging};arrange.Click+=(s,e)=>{arranging=arrange.IsChecked;Rebuild();};menu.Items.Add(arrange);
   var fold=new MenuItem{Header="移入更多"};fold.Click+=(s,e)=>{e.Handled=true;var items=ToolbarLayout.Read();foreach(var item in items)if(item.id==id)item.collapsed=true;SaveArrangement(items);};menu.Items.Add(fold);
   AppendSessionItems(menu);
   button.ContextMenu=menu;
  }
  static bool WithinButton(DependencyObject d){
   while(d!=null){
    if(d is Button)return true;
    DependencyObject parent=(d is Visual||d is System.Windows.Media.Media3D.Visual3D)?VisualTreeHelper.GetParent(d):null;
    d=parent??LogicalTreeHelper.GetParent(d);
   }
   return false;
  }
  StackPanel row;Popup overflow;string lastTheme;string layoutStamp;bool subscribed;public int ThemeApplyCount {get;private set;}public int LayoutBuildCount {get;private set;}
  public ToolbarUI(object app) {
   PluginSession.Init(app,Dispatcher);row=new StackPanel{Orientation=Orientation.Horizontal};Content=row;Height=32;
   // CDR caches the wpfhost allocation. Keep it stable across toolbar edits — size Width
   // once, up front, to fit every one of the 14 possible toolbar items in FULL-LABEL mode
   // plus the 千 badge and a 更多 button, instead of a flat 800px cap or an icon-only
   // budget. A flat 800px cap made 主栏 always force ~3 items into 更多 regardless of the
   // user's 主栏/更多/隐藏 choices. Budgeting only for icon-only width (an earlier version
   // of this fix) traded that bug for a different one: full-label buttons are 2-3x wider
   // than icon-only ones, so even a handful of visible items already exceeded an
   // icon-only-sized budget, and Rebuild()'s full-label fit test failed almost every time —
   // showing icons only even when "带文字和图标" was configured and plenty of items would
   // have fit with labels on a real screen. Budgeting for full-label width of all 14 gives
   // Rebuild() a fair shot at full-label mode first; it still falls back to icon-only, and
   // as a last resort real folding, within this fixed budget — Rebuild() itself never
   // touches Width.
   double fullLabelBudget=48; // 千 badge
   foreach(string id in ToolbarLayout.Ids){var entry=PluginSession.GetEntry(id);var probe=Make(entry[0],ShortLabel(id,entry[1]),id);probe.Measure(new Size(Double.PositiveInfinity,32));fullLabelBudget+=probe.DesiredSize.Width;}
   fullLabelBudget+=70; // 更多按钮与边距，和 Rebuild() 的预算口径一致
   Width=Math.Min(SystemParameters.PrimaryScreenWidth-120,Math.Max(300,fullLabelBudget));ClipToBounds=true;UseLayoutRounding=true;SnapsToDevicePixels=true;
   ApplyTheme();Rebuild();
   var context=new ContextMenu();var toggle=new MenuItem{Header="调整顺序",IsCheckable=true};toggle.Click+=(s,e)=>{arranging=toggle.IsChecked;Rebuild();};context.Items.Add(toggle);
   var reset=new MenuItem{Header="恢复默认顺序"};reset.Click+=(s,e)=>SaveArrangement(ToolbarLayout.Defaults());context.Items.Add(reset);
   // L2 第三轮反馈：工具栏空白处右键也要有「设置/全部关闭」，和 Electron 侧 dock 标签条的
   // 右键菜单（buildDockMenu）对齐。挂在 ToolbarUI 自身（构造时一次）而不是每次 Rebuild()
   // 都清空重建的 row 上，否则拖动排序或折叠触发的重建会把这个菜单丢掉。
   // 第五轮 S2：这两项原来只挂在这条"行的空白处"，而行几乎被按钮铺满，用户实际点不到——
   // 抽成 AppendSessionItems()，每个按钮自己的右键菜单和「千」徽标也补一份。
   AppendSessionItems(context);
   ContextMenu=context;
   // arranging（拖动排序）期间右键是给 WireDrag() 里每个按钮自己的 ContextMenu（同样有
   // "调整顺序"复选框）用来"结束调整"的——ContextMenuOpening 是冒泡事件，按钮自己的菜单
   // 弹出时这个事件也会一路冒泡到 ToolbarUI 自己身上，如果不分辨来源、只要 arranging 就
   // 无脑 e.Handled=true，会把按钮那份也一起吞掉，右键就再也退不出调整模式了。只在事件
   // 确实来自空白区（起点不落在任何按钮内部）时才拦这个菜单。
   ContextMenuOpening+=(s,e)=>{if(arranging&&!WithinButton(e.OriginalSource as DependencyObject))e.Handled=true;};
   PresentationSource.AddSourceChangedHandler(this,(s,e)=>Dispatcher.BeginInvoke(new Action(ConfigureSurface)));
   instances.Add(new WeakReference(this));
   var timer=new DispatcherTimer{Interval=TimeSpan.FromSeconds(2)};timer.Tick+=(s,e)=>{if(layoutStamp!=ToolbarLayout.Stamp)Rebuild();ApplyTheme();if(PluginSession.Dialog!=null)PluginSession.Dialog.ApplyTheme();};
   Loaded+=(s,e)=>{ConfigureSurface();var source=PresentationSource.FromVisual(this) as HwndSource;if(source!=null&&source.CompositionTarget!=null)source.CompositionTarget.RenderMode=RenderMode.SoftwareOnly;if(!subscribed){ToolbarLayout.Changed+=Rebuild;subscribed=true;}Rebuild();timer.Start();};
   Unloaded+=(s,e)=>{timer.Stop();if(overflow!=null)overflow.IsOpen=false;if(subscribed){ToolbarLayout.Changed-=Rebuild;subscribed=false;}};
  }
  void Rebuild(){
   if(!Dispatcher.CheckAccess()){Dispatcher.BeginInvoke(new Action(Rebuild));return;}
   layoutStamp=ToolbarLayout.Stamp;
   if(overflow!=null){overflow.IsOpen=false;overflow.Child=null;overflow=null;}
   row.Children.Clear();LayoutBuildCount++;
   var badge=new Button{Content="千",FontSize=19,FontWeight=FontWeights.Bold,Margin=new Thickness(2,0,3,0),ToolTip="千 · 插件设置"};badge.Click+=(s,e)=>PluginSession.Open("settings","");
   // 第五轮 S2：「千」徽标是最好找的位置，也给一份设置/全部关闭/重启的右键菜单。
   var badgeMenu=new ContextMenu();AppendSessionItems(badgeMenu);badge.ContextMenu=badgeMenu;
   row.Children.Add(badge);
   var layout=ToolbarLayout.Read();
   // P2-8: 用户在设置页做的 主栏/更多/隐藏 选择优先——folded 只放用户显式勾了"收进
   // 更多"的项。自动折叠只在版面真的放不下时才触发：先把整排换成纯图标（通常这一步
   // 就够了），仍放不下才从最后一项开始真正折叠，并标记"因宽度不足自动收起"。
   var folded=new List<ToolbarItem>();foreach(var item in layout)if(item.visible&&item.collapsed)folded.Add(item);
   var autoFolded=new HashSet<string>();
   var visibleItems=new List<ToolbarItem>();foreach(var item in layout)if(item.visible&&!item.collapsed&&item.id!="settings")visibleItems.Add(item);
   badge.Measure(new Size(Double.PositiveInfinity,32));
   double budget=Width-70-badge.DesiredSize.Width;
   var placed=new List<KeyValuePair<ToolbarItem,Button>>();
   {
    double used=0;var made=new List<KeyValuePair<ToolbarItem,Button>>();bool fits=true;
    foreach(var item in visibleItems){var entry=PluginSession.GetEntry(item.id);var button=Make(entry[0],ShortLabel(item.id,entry[1]),item.id);button.Measure(new Size(Double.PositiveInfinity,32));if(used+button.DesiredSize.Width>budget){fits=false;break;}used+=button.DesiredSize.Width;made.Add(new KeyValuePair<ToolbarItem,Button>(item,button));}
    if(fits)placed=made;
   }
   if(placed.Count!=visibleItems.Count){
    double used=0;var made=new List<KeyValuePair<ToolbarItem,Button>>();
    foreach(var item in visibleItems){var entry=PluginSession.GetEntry(item.id);var button=MakeIconOnly(entry[0],item.id,entry[1]);button.Measure(new Size(Double.PositiveInfinity,32));if(used+button.DesiredSize.Width>budget){folded.Add(item);autoFolded.Add(item.id);continue;}used+=button.DesiredSize.Width;made.Add(new KeyValuePair<ToolbarItem,Button>(item,button));}
    placed=made;
   }
   foreach(var pair in placed){var item=pair.Key;var button=pair.Value;string id=item.id;var entry=PluginSession.GetEntry(id);WireDrag(button,id);button.Click+=(s,e)=>{if(!arranging)PluginSession.Open(PluginSession.IsTool(id)?"tools":id,PluginSession.IsTool(id)?id:"");};button.ToolTip=arranging?"拖动调整顺序，右键结束调整":entry[1];row.Children.Add(button);}
   if(folded.Count>0){
    var more=Make("⋯","更多");more.Click+=(s,e)=>{
     if(overflow!=null&&overflow.IsOpen){overflow.IsOpen=false;return;}
     var menu=new StackPanel{Background=Background};
     foreach(var fold in folded){string key=fold.id;bool auto=autoFolded.Contains(key);var foldedEntry=PluginSession.GetEntry(key);var line=new StackPanel{Orientation=Orientation.Horizontal};line.Children.Add(IconOrGlyph(foldedEntry[0],key));line.Children.Add(new TextBlock{Text=foldedEntry[1],VerticalAlignment=VerticalAlignment.Center});var option=new Button{Content=line,HorizontalContentAlignment=HorizontalAlignment.Left,MinWidth=170,Height=30,Style=(Style)Resources[typeof(Button)],ToolTip=auto?"因宽度不足自动收起":null};var promote=new ContextMenu();var promoteItem=new MenuItem{Header="移回工具栏"};promoteItem.Click+=(x,y)=>{y.Handled=true;var items=ToolbarLayout.Read().ToList();var chosen=items.First(i=>i.id==key);chosen.visible=true;chosen.collapsed=false;items.Remove(chosen);items.Insert(0,chosen);SaveArrangement(items.ToArray());};promote.Items.Add(promoteItem);option.ContextMenu=promote;option.ContextMenuOpening+=(x,y)=>{if(overflow!=null)overflow.StaysOpen=true;};promote.Closed+=(x,y)=>{if(overflow!=null)overflow.StaysOpen=false;};option.Click+=(x,y)=>{overflow.IsOpen=false;PluginSession.Open(PluginSession.IsTool(key)?"tools":key,PluginSession.IsTool(key)?key:"");};menu.Children.Add(option);}
     overflow=new Popup{PlacementTarget=more,Placement=PlacementMode.Bottom,StaysOpen=false,AllowsTransparency=false,PopupAnimation=PopupAnimation.None,Child=new Border{Background=Background,BorderBrush=HostTheme.Brush("#707070"),BorderThickness=new Thickness(1),Padding=new Thickness(3),Child=menu}};overflow.IsOpen=true;
    };
    row.Children.Add(more);
   }
   row.Measure(new Size(Double.PositiveInfinity,32));InvalidateMeasure();InvalidateVisual();
   AppliedLayout=String.Join("|",layout.Select(i=>i.id+":"+i.visible+":"+i.collapsed));
  }
  void ApplyTheme(){string value=HostTheme.Read(PluginSession.Major);if(value==lastTheme)return;if(overflow!=null)overflow.IsOpen=false;lastTheme=value;HostTheme.Apply(this,value);row.Background=Background;ThemeApplyCount++;}
  static string ShortLabel(string id,string fallback){switch(id){case "same":return "相同";case "group":return "群组";case "layout":return "排版";case "replace":return "替换";case "center":return "入框";case "dimensions":return "标注";case "unify":return "统一";case "black":return "转黑";case "export":return "导图";default:return fallback;}}
  FrameworkElement IconOrGlyph(string icon,string id){string iconPath=id==null?null:Path.Combine(Path.GetDirectoryName(typeof(ToolbarUI).Assembly.Location),"Icons",id+".png");
   if(id!=null&&PluginSession.IsTool(id)&&File.Exists(iconPath)){var bitmap=new BitmapImage();bitmap.BeginInit();bitmap.CacheOption=BitmapCacheOption.OnLoad;bitmap.UriSource=new Uri(iconPath);bitmap.DecodePixelWidth=48;bitmap.EndInit();bitmap.Freeze();return new Image{Source=bitmap,Width=20,Height=20,Margin=new Thickness(0,0,4,0),VerticalAlignment=VerticalAlignment.Center};}
   return new TextBlock{Text=icon,FontSize=15,Margin=new Thickness(0,0,4,0),Foreground=HostTheme.Brush("#69b4f2"),VerticalAlignment=VerticalAlignment.Center};}
  Button Make(string icon,string label,string id=null){var content=new StackPanel{Orientation=Orientation.Horizontal};
   content.Children.Add(IconOrGlyph(icon,id));content.Children.Add(new TextBlock{Text=label,VerticalAlignment=VerticalAlignment.Center});return new Button{Content=content,Margin=new Thickness(1,0,1,0),ToolTip=label};}
  // P2-8: 图标模式——放不下带文字的按钮时先退化到这个，通常就能塞下全部；ToolTip 用
  // 完整名称（不是工具栏上的短标签），因为文字没了，悬停提示是唯一的名称来源。
  Button MakeIconOnly(string icon,string id,string fullLabel){return new Button{Content=IconOrGlyph(icon,id),Margin=new Thickness(1,0,1,0),Padding=new Thickness(4,2,4,2),ToolTip=fullLabel};}
 }
 // Compatibility entry for the old docker command. It only bootstraps the toolbar and closes.
 public class DockerUI : UserControl {
  TextBlock status;bool initialized;
  public DockerUI(object application){
   PluginSession.Init(application,Dispatcher);PluginSession.Current=this;
   status=new TextBlock{Text="千：正在显示顶部工具栏…",Margin=new Thickness(8)};Content=status;MinWidth=180;
   Loaded+=(s,e)=>{if(initialized)return;initialized=true;Dispatcher.BeginInvoke(new Action(()=>{try{EnsureToolbar();((dynamic)PluginSession.Application).FrameWork.HideDocker(PluginSession.DockerGuid);}catch(Exception error){Report(error.Message);}}),DispatcherPriority.ContextIdle);};
  }
  public void Report(string text){status.Text=text;}
  public void EnsureToolbar(){PluginSession.EnsureToolbar();}
 }
 public static class PluginSession {
  public const string DockerGuid="b73c35ef-3c2b-4713-b7be-1c57d1385593",ToolbarGuid="e1f17285-46ea-44c4-a3aa-826c94d36cb0";
  public static readonly string[][] Tools={new[]{"▣","选择相同","same"},new[]{"⊞","智能群组","group"},new[]{"▦","快速排版","layout"},new[]{"⇄","精确替换","replace"},new[]{"⊡","批量入框","center"},new[]{"↔","尺寸标注","dimensions"},new[]{"⤢","统一尺寸","unify"},new[]{"■","四色黑转单色黑","black"},new[]{"⇩","导图","export"}};
  public static readonly string[][] Panels={new[]{"∑","计算","calc"},new[]{"✓","校对","check"},new[]{"▧","图校","proof"},new[]{"T","OCR","ocr"},new[]{"✧","生图","imagegen"},new[]{"⚙","设置","settings"}};
  public static object Application;public static int Major;public static DockerUI Current;public static FeatureWindow Dialog;public static IntPtr Child;
  public static string LastRenderedFeature="";public static int LastRenderedRevision=-1;
  static Dispatcher dispatcher;static Bridge bridge;static string panel="tools",tool="group";static int revision;
  class RuntimeView {public string Key,Panel,Tool;public Process Process;public IntPtr Handle;public int Revision,Action;public long Used;public bool Editing;public Bridge Bridge;
   // P4-1(4): when to know a PostMessage(SHOW_FEATURE) actually got through. Cleared by
   // pluginActivate/pluginWindow/pluginRendered; if it's still set when the same feature
   // is opened again shortly after, the earlier message was never received — self-heal.
   public DateTime ShowPostedAt;public int ShowPostedRevision=-1;}
  static readonly Dictionary<string,RuntimeView> Views=new Dictionary<string,RuntimeView>();
  // One shared runtime process hosts every feature window; feature opens are delivered
  // to it as spawn entries on the next pluginState poll.
  static readonly Dictionary<string,RuntimeView> PendingSpawn=new Dictionary<string,RuntimeView>();
  // L2: CDR 工具栏右键「全部关闭」——native 侧不能直接调用 Electron，走 spawn 同一条
  // pluginState 轮询下发给共享后端，由 Electron 侧的 closeAllFeatureWindows() 消费。
  static readonly HashSet<string> PendingClose=new HashSet<string>();
  static HwndSource shortcutSource;static DispatcherTimer shortcutTimer;static string shortcut="·",registered="",shortcutError="";static RuntimeView activeView;
  // P1-1: 当 windowKey 查不到对应 view 时（该窗口已被回收/关闭），只有这些"无副作用、
  // 只需要证明是本进程合法会话"的命令才允许借用同进程内任意一个存活 view 执行；
  // 会改动 view 状态（Revision/Editing/Used/activeView/Handle 等）的命令一律不允许
  // fallback，宁可让该请求失败，也不能把状态污染到另一个仍然打开着的窗口上。
  static readonly HashSet<string> SharedSessionOk = new HashSet<string>{
    "toolbarGet","status","text","capture","locate","selectSame","clearDimensions",
    "blackConvert","exportImage","previewReplaceText","replaceText","execute"
  };
  [DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]static extern bool PostMessage(IntPtr hwnd,int message,IntPtr w,IntPtr l);
  [DllImport("user32.dll")]static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll",EntryPoint="SetWindowLongPtrW")]static extern IntPtr SetOwner64(IntPtr hwnd,int index,IntPtr owner);
  [DllImport("user32.dll",EntryPoint="SetWindowLongW")]static extern int SetOwner32(IntPtr hwnd,int index,int owner);
  [DllImport("user32.dll")]static extern bool RegisterHotKey(IntPtr hwnd,int id,uint modifiers,uint key);
  [DllImport("user32.dll")]static extern bool UnregisterHotKey(IntPtr hwnd,int id);
  static void SetOwner(IntPtr hwnd,IntPtr owner){if(IntPtr.Size==8)SetOwner64(hwnd,-8,owner);else SetOwner32(hwnd,-8,owner.ToInt32());}
  // 每 150ms 跑一次 RefreshShortcut，别每次都新建一个 Process 对象只为读自己的 pid。
  static readonly uint CurrentProcessId=(uint)Process.GetCurrentProcess().Id;
  static RuntimeView ShortcutTarget(){
   IntPtr foreground=GetForegroundWindow();uint pid;GetWindowThreadProcessId(foreground,out pid);
   return SelectShortcutTarget(foreground,pid);
  }
  static RuntimeView SelectShortcutTarget(IntPtr foreground,uint pid){
   var visible=Views.Values.Where(v=>v.Handle!=IntPtr.Zero&&IsWindow(v.Handle)&&IsWindowVisible(v.Handle)&&v.Panel!="settings").ToList();
   var focused=Views.Values.FirstOrDefault(v=>v.Handle==foreground);
   if(focused!=null&&(focused.Editing||focused.Panel=="settings"))return null;
   // 用户反馈（2026-09-10）：按一次截图快捷键之后，必须先点一下 CDR 才能再截第二次。
   // 原因就在这一行：框选遮罩是运行时进程里的一个窗口，但它不在 Views 里（没注册过
   // HWND），用户一点它去拉选框，它就成了前台窗口 —— 于是 focused==null 且 pid 不是
   // CDR，这里返回 null，150ms 后热键被注销。遮罩收起来之后前台落在哪儿是不确定的，
   // 只要没落回 CDR 或某个功能窗口上，热键就一直不回来。
   // 插件自己的窗口不是"别的程序"：前台属于任何一个已知的运行时进程都算还在插件里。
   if(pid!=CurrentProcessId&&focused==null&&!RuntimeProcesses.Contains((int)pid))return null;
   return visible.OrderByDescending(v=>v.Used).FirstOrDefault();
  }
  static bool ParseShortcut(string chord,out uint modifiers,out uint key){
   modifiers=0x4000;key=0;foreach(string raw in chord.Split('+')){string part=raw.Trim().ToUpperInvariant();if(part=="CTRL"||part=="CONTROL"||part=="COMMANDORCONTROL")modifiers|=2;else if(part=="ALT")modifiers|=1;else if(part=="SHIFT")modifiers|=4;else if(part=="·"||part=="`"||part=="BACKQUOTE")key=0xC0;else if(part.Length==1&&char.IsLetterOrDigit(part[0]))key=part[0];else if(part=="SPACE")key=32;else {int f;if(part.StartsWith("F")&&int.TryParse(part.Substring(1),out f)&&f>=1&&f<=24)key=(uint)(111+f);else return false;}}return key!=0;
  }
  static void RefreshShortcut(){
   // No feature window open at all: the shortcut can only ever resolve to null, so skip
   // GetForegroundWindow/GetWindowThreadProcessId entirely instead of paying for them
   // on every tick while the plugin is fully idle.
   if(Views.Count==0){if(registered!=""){UnregisterHotKey(shortcutSource.Handle,7101);registered="";shortcutError="";}return;}
   string wanted=ShortcutTarget()==null?"":shortcut;if(wanted==registered)return;
   UnregisterHotKey(shortcutSource.Handle,7101);registered="";shortcutError="";uint mods,key;
   if(wanted!=""){if(!ParseShortcut(wanted,out mods,out key))shortcutError="快捷键格式无效";else if(RegisterHotKey(shortcutSource.Handle,7101,mods,key))registered=wanted;else shortcutError="快捷键被其他程序占用";}
  }
  static void StartShortcuts(){
   shortcutSource=new HwndSource(new HwndSourceParameters("CDR Tools shortcut"){Width=0,Height=0,WindowStyle=0});
   shortcutSource.AddHook((IntPtr hwnd,int msg,IntPtr w,IntPtr l,ref bool handled)=>{if(msg==0x312&&w.ToInt32()==7101){var target=ShortcutTarget();if(target!=null){target.Action++;WakeRuntime(target.Process);}handled=true;}return IntPtr.Zero;});
   shortcutTimer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(150)};shortcutTimer.Tick+=(a,b)=>RefreshShortcut();shortcutTimer.Start();
  }
  // Resident feature processes are closed windows, not exits: each parks an Electron tree.
  // Recycle hidden views that idle past 10 minutes or fall outside the 3 most recently
  // used, by asking the runtime to quit itself (0x8002). Visible windows are never touched.
  const int HostRecycleMessage=0x8002,ParkedKeep=3;
  static readonly TimeSpan ParkedIdleLimit=TimeSpan.FromMinutes(10);
  static void StartRecycler(){
   var timer=new DispatcherTimer{Interval=TimeSpan.FromMinutes(1)};
   timer.Tick+=(a,b)=>{
    if(Views.Count==0)return;
    foreach(var dead in Views.Where(kv=>kv.Value.Process==null||kv.Value.Process.HasExited).Select(kv=>kv.Key).ToList())Views.Remove(dead);
    // A spawn that was delivered but never registered (runtime hiccup) retries on the
    // next Open; entries stuck unregistered for minutes are dropped entirely.
    foreach(var stale in Views.Where(kv=>kv.Value.Handle==IntPtr.Zero&&(DateTime.UtcNow-new DateTime(kv.Value.Used)).TotalMinutes>3).Select(kv=>kv.Key).ToList()){Views.Remove(stale);PendingSpawn.Remove(stale);}
    // P3: a dock-enabled container's members share one HWND (electron/plugin/dock.js —
    // multiple Views[key] entries with the same Handle). IsWindowVisible only sees the
    // container's OS visibility, not which tab is on top, so a key parked behind an
    // active sibling tab in the same container reads as "visible" here and never becomes
    // a recycle candidate even though its own content isn't on screen. Conservative, not
    // incorrect — it just means shared-container members recycle less eagerly than a
    // solo window would once actually hidden (the whole container, and therefore every
    // remaining member, has to go invisible together first).
    var parked=Views.Values.Where(v=>v.Handle!=IntPtr.Zero&&IsWindow(v.Handle)&&!IsWindowVisible(v.Handle)).OrderByDescending(v=>v.Used).ToList();
    long cutoff=DateTime.UtcNow.Subtract(ParkedIdleLimit).Ticks;
    for(int i=0;i<parked.Count;i++)if(i>=ParkedKeep||parked[i].Used<cutoff){try{PostMessage(parked[i].Handle,HostRecycleMessage,IntPtr.Zero,IntPtr.Zero);}catch{}}
   };
   timer.Start();
  }
  // P4-2(b): app.Optimization=true suppresses CDR's canvas repaint (Bridge.Execute sets
  // it for the duration of one command group). The finally there always clears it on a
  // normal or thrown-exception path, so this should be unreachable — but if the CDR UI
  // thread were ever interrupted by another plugin/dialog while inside that block and
  // never returned to run the finally, the canvas would stop redrawing indefinitely and
  // read to the user as "CDR is frozen". Cheap insurance: force it back off after 30s.
  static void StartOptimizationWatchdog(){
   var timer=new DispatcherTimer{Interval=TimeSpan.FromSeconds(30)};
   timer.Tick+=(a,b)=>{
    var since=Bridge.OptimizationOwnerSince;
    if(since==null||(DateTime.UtcNow-since.Value).TotalSeconds<30)return;
    Bridge.OptimizationOwnerSince=null;
    try{((dynamic)Application).Optimization=false;((dynamic)Application).ActiveWindow.Refresh();}catch{}
    try{
     string dir=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),"CDRToolsPlugin");
     Directory.CreateDirectory(dir);
     File.AppendAllText(Path.Combine(dir,"native-last-error.log"),DateTime.UtcNow.ToString("o")+" | app.Optimization 卡在 true 超过 30 秒，已被看门狗强制复位\n",Encoding.UTF8);
    }catch{}
   };
   timer.Start();
  }
  // 第六轮 Y1(c)：CDR 侧的停顿心跳。运行时那边的 runtime-stall.log 只知道"主进程晚了
  // 多久"，分不出是它自己卡住了，还是被 CDR 的 UI 线程反向拖住的——两侧各一份带时间戳
  // 的日志一对，才有答案。
  // 用 Input 优先级是故意的：Input(5) 正是 CDR 自己的鼠标键盘所在的档位，这个 ping 的往返
  // 时间就是用户手里"点了没反应"的那个延迟本身。
  static string LogDirectory(){
   string dir=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),"CDRToolsPlugin");
   Directory.CreateDirectory(dir);return dir;
  }
  const long StallLogMax=512*1024;
  public static void AppendNativeStallLog(string line){
   try{
    string file=Path.Combine(LogDirectory(),"native-stall.log");
    try{var info=new FileInfo(file);if(info.Exists&&info.Length>StallLogMax){string old=file+".1";if(File.Exists(old))File.Delete(old);File.Move(file,old);}}catch{}
    File.AppendAllText(file,line,Encoding.UTF8);
   }catch{}
  }
  // 当前正在 dispatcher 上跑的那条命令是什么时候开始的（0 = 没有）。写在 ServeLoop 的
  // BeginInvoke 里，读在下面的心跳里。
  static long dispatchStartedTicks;
  // 第七轮 F1：当前这一拍心跳 ping 是什么时候发出去的（0 = 上一拍已经回来了）。
  // 由心跳线程写、由管道线程读，两边都不经过 UI 线程——这正是它能在 UI 线程卡住时
  // 还能回答问题的原因。
  static long pingStartedTicks;
  const int StallPingIntervalMs=1000,StallPingReportMs=2000;
  // 第七轮 F1：健康判定用比日志低得多的阈值。两边的代价完全不对称——
  //   误报"忙"：Electron 少抢一次前台，窗口照样用 SW_SHOWNOACTIVATE 显示出来，几乎零代价；
  //   漏报"忙"：一次走激活链的调用同步冻住主进程几十秒，就是用户报的那个卡死。
  // 所以这里偏向报忙。日志那条继续用 2000ms，免得把日志刷满。
  const int HealthBusyMs=400;
  // 第七轮 F1：界面线程健康度，**在管道线程上直接回答，不进 dispatcher**。
  //
  // 为什么需要它：Electron 侧决定"能不能碰激活链"（dock.js 的 _focusWhenHostAlive）
  // 用的是 host.js 的 lastOkAt——"最近一次收到回应的时间"。那是个被动判据，滞后，
  // 而且第六轮 Y2 实测会误判：窗口是在 CDR 卡住之后 1.5 秒才被唤醒的，那一刻判据还
  // 显示"活着"，于是照样去 focus，照样卡了 28.5 秒。
  // 状态管道的白名单命令**仍然要 BeginInvoke 到 UI 线程**，所以 UI 线程一卡它们也一起卡
  // ——白名单防的是"管道被长操作占住"，防不了"UI 线程被占住"。这条命令是唯一的例外。
  public static Dictionary<string,object> HostHealth(){
   var now=DateTime.UtcNow;
   long ping=Interlocked.Read(ref pingStartedTicks);
   long waitingMs=ping==0?0:(long)(now-new DateTime(ping)).TotalMilliseconds;
   // 插件自己的命令（Capture/Execute）正占着 UI 线程时，这个是**立刻**知道的，
   // 不用等心跳那一拍——而按目前的证据，这恰恰是最可能的成因。
   long dispatch=Interlocked.Read(ref dispatchStartedTicks);
   long dispatchMs=dispatch==0?0:(long)(now-new DateTime(dispatch)).TotalMilliseconds;
   return new Dictionary<string,object>{
    {"ok",true},
    {"busy",waitingMs>=HealthBusyMs||dispatchMs>=HealthBusyMs},
    {"waitingMs",waitingMs},
    {"dispatchMs",dispatchMs},
    // 是不是插件自己的命令占着 UI 线程，还是 CDR 在忙它自己的事。
    {"pluginCommand",dispatch!=0?LastProtocolCommand:""},
   };
  }
  static void StartStallWatch(){
   var worker=new Thread(()=>{
    while(!dispatcher.HasShutdownStarted){
     Thread.Sleep(StallPingIntervalMs);
     try{
      var watch=System.Diagnostics.Stopwatch.StartNew();
      Interlocked.Exchange(ref pingStartedTicks,DateTime.UtcNow.Ticks);
      var ping=dispatcher.BeginInvoke(new Action(()=>{}),DispatcherPriority.Input);
      bool completed=ping.Wait(TimeSpan.FromSeconds(60))==DispatcherOperationStatus.Completed;
      long waited=watch.ElapsedMilliseconds;
      Interlocked.Exchange(ref pingStartedTicks,0);
      if(!completed){try{ping.Abort();}catch{}}
      if(waited<StallPingReportMs)continue;
      long started=Interlocked.Read(ref dispatchStartedTicks);
      string busy=started==0?"无（不是插件命令占的）"
       :"插件命令 "+LastProtocolCommand+"，已跑 "+(long)(DateTime.UtcNow-new DateTime(started)).TotalMilliseconds+"ms";
      AppendNativeStallLog(DateTime.UtcNow.ToString("o")
       +" | CDR 界面线程等待 "+waited+"ms"+(completed?"":"（超过 60 秒仍未响应）")
       +" | 占用者="+busy
       +" | 功能窗口="+Views.Count
       +"\n");
     }catch{}
    }
   }){IsBackground=true};
   worker.Start();
  }
  // 第六轮 Y1(d)：把两侧的日志 + 一份环境信息打包到桌面。整个过程在后台线程上跑——
  // 会用到这个菜单的时候，UI 线程本来就已经很紧张了，不能再往上压一次文件拷贝。
  public static void ExportDiagnostics(){
   var worker=new Thread(()=>{
    string message;
    try{
     string source=LogDirectory(),stamp=DateTime.Now.ToString("yyyyMMdd-HHmmss");
     string staging=Path.Combine(Path.GetTempPath(),"CDR插件诊断-"+stamp);
     Directory.CreateDirectory(staging);
     foreach(string name in new[]{"runtime-stall.log","runtime-stall.log.1","native-stall.log","native-stall.log.1","native-last-error.log","recognition-failures.log","dumps\\watchdog.log"}){
      string file=Path.Combine(source,name);
      // 日志正被追加写着，独占拷贝会撞上共享冲突——按共享读打开自己读一遍。
      if(!File.Exists(file))continue;
      try{
       // 名字里可能带子目录（dumpswatchdog.log），暂存区里得先把那一层建出来，
       // 否则 FileStream 直接失败、被下面的 catch 吞掉，用户拿到的包里少一份证据。
       string dest=Path.Combine(staging,name);
       Directory.CreateDirectory(Path.GetDirectoryName(dest));
       using(var input=new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete))
       using(var output=new FileStream(dest,FileMode.Create,FileAccess.Write))input.CopyTo(output);}catch{}
     }
     var environment=new StringBuilder();
     environment.AppendLine("导出时间: "+DateTime.Now.ToString("o"));
     environment.AppendLine("CDR 主版本: "+Major);
     environment.AppendLine("操作系统: "+Environment.OSVersion.VersionString+"  64 位进程: "+(IntPtr.Size==8));
     try{environment.AppendLine("插件组件: "+System.Diagnostics.FileVersionInfo.GetVersionInfo(typeof(DockerUI).Assembly.Location).FileVersion+"  "+typeof(DockerUI).Assembly.Location);}catch{}
     environment.AppendLine("功能窗口: "+Views.Count+"（"+String.Join("、",Views.Keys.ToArray())+"）");
     environment.AppendLine("后端进程: "+String.Join("、",RuntimeProcesses.Select(id=>id.ToString()).ToArray()));
     environment.AppendLine("最近一条协议命令: "+LastProtocolCommand+"  最近一条协议错误: "+LastProtocolError);
     environment.AppendLine("最近一次打开失败: "+LastOpenError);
     File.WriteAllText(Path.Combine(staging,"环境.txt"),environment.ToString(),Encoding.UTF8);
     string target=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),"CDR插件诊断-"+stamp+".zip");
     if(File.Exists(target))File.Delete(target);
     System.IO.Compression.ZipFile.CreateFromDirectory(staging,target);
     try{Directory.Delete(staging,true);}catch{}
     message="诊断包已导出到桌面：\n"+Path.GetFileName(target)+"\n\n请把这个文件发给开发。";
    }catch(Exception error){message="导出诊断包失败："+error.Message+"\n日志本身在 %AppData%\\CDRToolsPlugin\\ 下，可以手工打包。";}
    try{dispatcher.BeginInvoke(new Action(()=>MessageBox(ResolveHostWindow(),message,"千 · 导出诊断包",0x40|0x40000)),DispatcherPriority.Background);}catch{}
   }){IsBackground=true};
   worker.Start();
  }
  static readonly string Token=Guid.NewGuid().ToString("N");
  static readonly HashSet<int> RuntimeProcesses=new HashSet<int>();
  [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
  [DllImport("user32.dll")]static extern bool IsWindow(IntPtr hwnd);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetWindowTextW(IntPtr hwnd,StringBuilder text,int count);
  public static void Init(object application,Dispatcher ui) {
   if(Application!=null)return;Application=application;dispatcher=ui;Major=Convert.ToInt32(((dynamic)application).VersionMajor);bridge=NewBridge();
   StartShortcuts();StartRecycler();StartOptimizationWatchdog();StartStallWatch();var thread=new Thread(Serve){IsBackground=true};thread.Start();
  }
  public static bool IsTool(string id){foreach(var entry in Tools)if(entry[2]==id)return true;return false;}
  public static string[] GetEntry(string id){foreach(var entry in Tools)if(entry[2]==id)return entry;foreach(var entry in Panels)if(entry[2]==id)return entry;throw new Exception("未知功能");}
  public static void EnsureToolbar(){
   dynamic app=Application;dynamic bar=null;
   try{bar=app.FrameWork.CommandBars["CDR Tools"];}catch{}
   if(bar==null){bar=app.FrameWork.CommandBars.Add("CDR Tools",1,false);bar.Controls.Add(ToolbarGuid,0,false);}
   else if(bar.Controls.Count==0)bar.Controls.Add(ToolbarGuid,0,false);
   bar.Visible=true;
  }
  delegate bool EnumProc(IntPtr hwnd,IntPtr arg);
  [DllImport("user32.dll")]static extern bool EnumWindows(EnumProc callback,IntPtr arg);
  [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")]static extern IntPtr GetWindow(IntPtr hwnd,uint command);
  [DllImport("user32.dll")]static extern bool GetWindowRect(IntPtr hwnd,out NativeRect rect);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int MessageBox(IntPtr hwnd,string text,string caption,uint flags);
  [StructLayout(LayoutKind.Sequential)]struct NativeRect{public int Left,Top,Right,Bottom;}
  public static IntPtr ResolveHostWindow(){
   // Addons may load before the splash closes or before the main window exists.
   // Never retain the startup MainWindowHandle or select our own owned popup.
   IntPtr best=IntPtr.Zero;long area=0;uint current=(uint)Process.GetCurrentProcess().Id;
   EnumWindows((hwnd,arg)=>{uint pid;GetWindowThreadProcessId(hwnd,out pid);NativeRect rect;
    if(pid==current&&IsWindowVisible(hwnd)&&GetWindow(hwnd,4)==IntPtr.Zero&&GetWindowRect(hwnd,out rect)){
     long size=(long)(rect.Right-rect.Left)*(rect.Bottom-rect.Top);if(size>area){best=hwnd;area=size;}
    }return true;},IntPtr.Zero);return best;
  }
  public static string LastOpenError="";
  public static string LastProtocolCommand="",LastProtocolError="";
  static void ReportFailure(Exception error){
   LastOpenError=error.GetBaseException().Message;
   try{string dir=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),"CDRToolsPlugin");Directory.CreateDirectory(dir);
    // One bounded diagnostic record; never write the session token or API configuration.
    string detail=DateTime.UtcNow.ToString("o")+" | "+panel+"/"+tool+"\n"+error.ToString();
    File.WriteAllText(Path.Combine(dir,"native-last-error.log"),detail.Length>16000?detail.Substring(0,16000):detail,Encoding.UTF8);
   }catch{}
   if(Dialog!=null&&Dialog.IsVisible)Dialog.Report("无法打开功能："+LastOpenError);
   else{
    // P4-2(c): ReportFailure runs inside Open(), itself called from Dispatch() which
    // ServeLoop invokes synchronously via dispatcher.BeginInvoke(...).Wait(30s). A
    // MessageBox.Show here would be a real Win32 modal loop running ON that same
    // dispatcher operation — it wouldn't return until the user clicks it, holding the
    // whole dispatcher (and everything queued behind this request) hostage the entire
    // time. Defer it with BeginInvoke so it opens AFTER this Dispatch() call has already
    // returned its (failure) result to the client; MB_TOPMOST so it can't silently fall
    // behind CDR's main window and look like nothing happened.
    string message="无法打开功能："+LastOpenError+"\n请重新安装新版插件。错误已记录到 %AppData%\\CDRToolsPlugin\\native-last-error.log。";
    dispatcher.BeginInvoke(new Action(()=>MessageBox(ResolveHostWindow(),message,"千 · 插件错误",0x10|0x40000)),DispatcherPriority.Background);
   }
  }
  // P4-2(a): Bridge.cs is also built standalone (CdrTools.Bridge.exe, no WPF reference),
  // so it cannot reference Dispatcher itself. It calls back through this plain Action
  // instead, letting only the WPF-linked Docker.cs host pump the dispatcher at
  // Background priority so CDR gets a chance to repaint mid-Capture on a big selection.
  static Bridge NewBridge(){var b=Bridge.FromApplication(Application);b.YieldPump=()=>{try{dispatcher.Invoke(new Action(()=>{}),DispatcherPriority.Background);}catch{}};return b;}
  static bool LiveHandle(RuntimeView view){
   uint pid;
   if(view.Handle==IntPtr.Zero||!IsWindow(view.Handle))return false;
   if(GetWindowThreadProcessId(view.Handle,out pid)==0||pid!=(uint)view.Process.Id)return false;
   // The HWND number alone isn't enough proof: Windows reuses a destroyed window's HWND
   // value within the same process, and the shared backend keeps several untitled
   // Electron helper windows (GPU/network/renderer) alive in that same process. A real
   // feature window's title is always "千 · <功能名>" (see main.js createWindow); a
   // recycled/reused HWND landing on one of those helper windows will have an empty or
   // different title, so treat that as not live.
   var title=new StringBuilder(64);GetWindowTextW(view.Handle,title,64);
   return title.ToString().StartsWith("千 · ",StringComparison.Ordinal);
  }
  public static void CloseAllViews(){
   if(!dispatcher.CheckAccess()){dispatcher.Invoke(new Action(CloseAllViews));return;}
   foreach(var k in Views.Keys)PendingClose.Add(k);
   // 和 spawn 一条路：别让"全部关闭"干等下一次轮询（每个运行时进程捅一次就够）。
   foreach(var process in Views.Values.Select(v=>v.Process).Where(p=>p!=null).Distinct().ToList())WakeRuntime(process);
  }
  // 用户反馈：插件卡死（点工具栏没反应）时需要一个手动重启入口——菜单见 ToolbarUI
  // AppendSessionItems 的"重启插件"。既然是卡死了才会用到，不走 pluginClosed 那套先礼
  // 后兵的通知（那条通道本来就可能是卡住的源头），直接杀掉共享后端进程、清空 native 侧
  // 全部记录；下一次点工具栏 Open() 会发现 Views 里没有任何记录，像第一次打开一样重新
  // 启动一个干净的进程。
  // 第六轮 V3：Process.Kill() 只结束父进程，Electron 的 GPU/渲染/工具子进程会变成孤儿，
  // 继续占着内存和句柄——"开太多轮越来越卡"里有它一份。改成杀整棵进程树。
  static void KillTree(Process process){
   try{
    var killer=Process.Start(new ProcessStartInfo("taskkill.exe","/PID "+process.Id+" /T /F"){UseShellExecute=false,CreateNoWindow=true});
    if(killer!=null&&!killer.WaitForExit(3000)){try{killer.Kill();}catch{}}
   }catch{}
   // taskkill 不可用（被策略挡掉等）时至少把父进程收掉，别什么都不做。
   try{if(!process.HasExited)process.Kill();}catch{}
  }
  public static void RestartRuntime(){
   if(!dispatcher.CheckAccess()){dispatcher.Invoke(new Action(RestartRuntime));return;}
   var processes=Views.Values.Select(v=>v.Process).Where(p=>p!=null).Distinct().ToList();
   // 第六轮 V3：先清 native 侧的记录，再到后台线程杀进程。UI 线程一秒都不该等在
   // taskkill 上——会用到这个菜单的时候，这条线程本来就已经很紧张了。
   // （菜单/确认框本身能不能弹出来，取决于 UI 线程有没有被插件主进程拖住，那是
   //   第六轮 V1/V2 修的事；这里只保证"点下去之后"不再添堵。）
   Views.Clear();PendingSpawn.Clear();PendingClose.Clear();RuntimeProcesses.Clear();activeView=null;Child=IntPtr.Zero;
   RefreshShortcut();
   var worker=new Thread(()=>{foreach(var process in processes)KillTree(process);}){IsBackground=true};
   worker.Start();
  }
  // 第五轮 R2：新功能只是进 PendingSpawn，要等运行时下一次 pluginState 轮询才被发现
  // （全部窗口都隐藏时那是 2000ms）。给同进程任一存活窗口捅一下，让它立刻来取。
  const int WakePollMessage=0x8003;
  static void WakeRuntime(Process process){
   if(process==null)return;
   var live=Views.Values.FirstOrDefault(v=>v.Process==process&&v.Handle!=IntPtr.Zero&&IsWindow(v.Handle));
   if(live!=null)try{PostMessage(live.Handle,WakePollMessage,IntPtr.Zero,IntPtr.Zero);}catch{}
  }
  public static void Open(string targetPanel,string targetTool) {
   if(!dispatcher.CheckAccess()){dispatcher.Invoke(new Action(()=>Open(targetPanel,targetTool)));return;}
   try{
    string id=targetPanel=="tools"?targetTool:targetPanel;var entry=GetEntry(id);
    panel=targetPanel;tool=targetTool;revision++;LastOpenError="";
    IntPtr corel=ResolveHostWindow();
    if(corel==IntPtr.Zero)throw new InvalidOperationException("CDR 主窗口尚未就绪，请等主窗口显示后重试");
    RuntimeView view;
    if(Views.TryGetValue(id,out view)&&view.Process!=null&&!view.Process.HasExited&&!LiveHandle(view)){
     // Window recycled in the shared backend but the exit notice was lost: re-deliver.
     view.Handle=IntPtr.Zero;view.Revision++;view.Used=DateTime.UtcNow.Ticks;PendingSpawn[id]=view;activeView=view;
     WakeRuntime(view.Process);
     return;
    }
    if(Views.TryGetValue(id,out view)&&view.Process!=null&&!view.Process.HasExited){
     // P4-1(4): PostMessage succeeding doesn't mean the renderer received/handled
     // WM_SHOW_FEATURE. If the same feature is opened again within 2s and nothing
     // (pluginActivate/pluginWindow/pluginRendered) acknowledged the previous post,
     // nobody's listening — most likely a stale handle that slipped past LiveHandle.
     // Self-heal instead of leaving the toolbar looking dead: force a respawn.
     if(view.ShowPostedRevision==view.Revision&&(DateTime.UtcNow-view.ShowPostedAt).TotalSeconds<2){
      view.Handle=IntPtr.Zero;view.Revision++;view.Used=DateTime.UtcNow.Ticks;PendingSpawn[id]=view;activeView=view;
      WakeRuntime(view.Process);
      return;
     }
     view.Revision++;view.Used=DateTime.UtcNow.Ticks;activeView=view;
     view.ShowPostedAt=DateTime.UtcNow;view.ShowPostedRevision=view.Revision;
     PostMessage(view.Handle,0x8001,IntPtr.Zero,IntPtr.Zero);return;
    }
    // Shared backend: any live feature window's process can host the new feature.
    var host=Views.Values.FirstOrDefault(v=>v.Process!=null&&!v.Process.HasExited);
    if(host!=null){
     view=new RuntimeView{Key=id,Panel=panel,Tool=tool,Revision=revision,Used=DateTime.UtcNow.Ticks,Process=host.Process,Bridge=NewBridge(),Handle=IntPtr.Zero};
     Views[id]=view;PendingSpawn[id]=view;activeView=view;
     WakeRuntime(view.Process);
     return;
    }
    Views.Remove(id);PendingSpawn.Remove(id);
    string dir=Path.GetDirectoryName(typeof(DockerUI).Assembly.Location);var cfg=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(dir,"launch.json"),Encoding.UTF8));
    string executable=Path.GetFullPath(Path.Combine(dir,Convert.ToString(cfg["runtime"])));
    if(!executable.StartsWith(dir+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase)||!File.Exists(executable))throw new Exception("插件内部组件缺失，请修复安装");
    view=new RuntimeView{Key=id,Panel=panel,Tool=tool,Revision=revision,Used=DateTime.UtcNow.Ticks,Bridge=NewBridge()};Views[id]=view;activeView=view;
    view.Process=Process.Start(new ProcessStartInfo(executable,"--cdr-pid="+Process.GetCurrentProcess().Id+" --cdr-session="+Token+" --panel="+panel+" --tool="+tool+" --window-key="+id){UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=Path.GetDirectoryName(executable)});
    RuntimeProcesses.Add(view.Process.Id);
   }catch(Exception error){ReportFailure(error);}
  }
  static string Find(string[][] items,string key){foreach(var item in items)if(item[2]==key)return item[1];return "CDR Tools";}
  static object State(RuntimeView view){return new Dictionary<string,object>{{"ok",true},{"panel",view.Panel},{"tool",view.Tool},{"revision",view.Revision},{"action",view.Action},{"theme",HostTheme.Read(Major)},{"embedded",false},{"shortcutError",shortcutError}};}
  static string Dispatch(string request) {
   var json=new JavaScriptSerializer();
   try{
    var data=json.Deserialize<Dictionary<string,object>>(request);if(!data.ContainsKey("sessionToken")||Convert.ToString(data["sessionToken"])!=Token)throw new Exception("请从当前 CDR 打开插件");
    string command=Convert.ToString(data["command"]);
    LastProtocolCommand=command;
    RuntimeView view=null;string key=data.ContainsKey("windowKey")?Convert.ToString(data["windowKey"]):"";
    if(key!=""){
     int runtimePid=data.ContainsKey("runtimePid")?Convert.ToInt32(data["runtimePid"]):-1;
     if(!Views.TryGetValue(key,out view)||view.Process==null||view.Process.HasExited||view.Process.Id!=runtimePid){
      // The shared backend stamps its primary window on requests; that window may have
      // been recycled. Any window of the same live process proves the session — but
      // only for read-only commands (SharedSessionOk); a state-mutating command must
      // bind the exact view entry or fail, never silently act on a different window.
      var fallback=SharedSessionOk.Contains(command)?Views.Values.FirstOrDefault(v=>v.Process!=null&&!v.Process.HasExited&&v.Process.Id==runtimePid):null;
      if(fallback==null)throw new Exception("功能窗口会话失效");
      view=fallback;
     }
    }
    if(command=="toolbarGet")return json.Serialize(new {ok=true,items=ToolbarLayout.Read()});
    if(command=="toolbarSave"){var items=ToolbarLayout.Save(json.Deserialize<ToolbarItem[]>(json.Serialize(data["items"])));int applied=ToolbarUI.ApplySavedLayout();return json.Serialize(new {ok=true,items=items,applied=applied>0});}
    if(command=="pluginOpen"){Open(Convert.ToString(data["panel"]),Convert.ToString(data["tool"]));return json.Serialize(new {ok=LastOpenError=="",error=LastOpenError});}
    if(view==null)view=activeView;
    if(command=="pluginHello")return json.Serialize(State(view));
    if(command=="pluginState"){
     var state=(Dictionary<string,object>)State(view);
     // 第六轮 AA4：CDR 主窗的屏幕矩形。收起的功能窗口要吸附在它的左下角，而容器窗口和
     // 主窗之间只有属主关系、没有位置跟随，运行时那边自己拿不到这个矩形。GetWindowRect
     // 是一次纯读的系统调用，附在本来就要发的这条状态里，没有额外往返。
     NativeRect hostRect;IntPtr hostWindow=ResolveHostWindow();
     if(hostWindow!=IntPtr.Zero&&GetWindowRect(hostWindow,out hostRect))
      state["hostRect"]=new Dictionary<string,object>{{"x",hostRect.Left},{"y",hostRect.Top},{"width",hostRect.Right-hostRect.Left},{"height",hostRect.Bottom-hostRect.Top}};
     state["windows"]=Views.Values.Where(p=>p.Process==view.Process&&p.Handle!=IntPtr.Zero).ToDictionary(p=>p.Key,p=>State(p));
     foreach(var stale in PendingSpawn.Values.Where(p=>(DateTime.UtcNow-new DateTime(p.Used)).TotalSeconds>15).ToList()){PendingSpawn.Remove(stale.Key);if(stale.Handle==IntPtr.Zero)Views.Remove(stale.Key);}
     var mine=PendingSpawn.Values.Where(p=>Views.ContainsKey(p.Key)&&Views[p.Key].Process!=null&&Views[p.Key].Process==view.Process).ToList();
     if(mine.Count>0){
      state["spawn"]=mine.Select(p=>new Dictionary<string,object>{{"panel",p.Panel},{"tool",p.Tool},{"windowKey",p.Key},{"revision",p.Revision}}).ToArray();}
     if(PendingClose.Count>0){state["closeKeys"]=PendingClose.ToArray();PendingClose.Clear();}
     return json.Serialize(state);
    }
    if(command=="pluginShortcut"){uint mods,vk;string value=Convert.ToString(data["shortcut"]);if(value!=""&&!ParseShortcut(value,out mods,out vk))throw new Exception("快捷键格式无效，请使用 ·、F1 或 Ctrl+Alt+字母");shortcut=value;RefreshShortcut();return json.Serialize(new{ok=true});}
    // 第六轮 Y2：把功能窗口提到前台这件事，只能由 owner（CDR 主窗）所在的这条线程来做。
    // 运行时那边自己调 focus()（SetForegroundWindow）会走 Windows 的激活链，需要**这条**
    // 线程配合——它一忙，运行时的主进程就同步卡在那儿，台架实测卡了 28.5 秒。反过来由
    // 这边做就没有这个问题：CDR 忙的时候这条命令根本轮不上，超时了事，运行时一秒不等。
    // 顺带还更容易成功：前台锁规则下，本来就是前台进程的 CDR 有资格设置前台窗口。
    if(command=="pluginFocus"){
     if(view!=null&&view.Handle!=IntPtr.Zero&&IsWindow(view.Handle))SetForegroundWindow(view.Handle);
     return json.Serialize(new{ok=true});
    }
    // 截图结束后把前台还给 CDR 自己。理由同 pluginFocus：这种事只有 owner 那条线程做
    // 才是安全的，而且前台锁规则下也只有它有资格。
    if(command=="pluginHostFocus"){
     IntPtr host=ResolveHostWindow();
     if(host!=IntPtr.Zero)SetForegroundWindow(host);
     return json.Serialize(new{ok=true});
    }
    if(command=="pluginActivate"){view.Used=DateTime.UtcNow.Ticks;activeView=view;view.ShowPostedRevision=-1;RefreshShortcut();return json.Serialize(new{ok=true});}
    if(command=="pluginEditing"){view.Editing=Convert.ToBoolean(data["editing"]);RefreshShortcut();return json.Serialize(new{ok=true});}
    if(command=="pluginHidden"){view.Editing=false;RefreshShortcut();return json.Serialize(new{ok=true});}
    // P3: already correct for a dock-enabled container sharing one HWND across several
    // keys, with no changes needed — the handle check compares against Views[key]'s OWN
    // stored Handle, keyed by `key` first, so removing one member never touches a
    // sibling's Views entry even though their Handle values are identical.
    if(command=="pluginClosed"){if(key!=""&&Views.ContainsKey(key)&&(!data.ContainsKey("handle")||Convert.ToString(data["handle"])==Views[key].Handle.ToInt64().ToString())){Views.Remove(key);PendingSpawn.Remove(key);if(activeView!=null&&activeView.Key==key)activeView=Views.Values.OrderByDescending(v=>v.Used).FirstOrDefault();}RefreshShortcut();return json.Serialize(new{ok=true});}
    if(command=="pluginCaptureBegin"){bool visible=IsWindowVisible(view.Handle);return json.Serialize(new{ok=true,visible=visible,revision=view.Revision});}
    if(command=="pluginCaptureEnd"){return json.Serialize(new{ok=true});}
    if(command=="pluginFault")throw new Exception(Convert.ToString(data["error"]));
    if(command=="pluginViewReady")return json.Serialize(new{ok=true});
    if(command=="pluginRendered"){LastRenderedFeature=Convert.ToString(data["feature"]);LastRenderedRevision=Convert.ToInt32(data["revision"]);if(view!=null)view.ShowPostedRevision=-1;return json.Serialize(new{ok=true});}
    if(command=="pluginWindow"){
     int pid=Convert.ToInt32(data["pid"]);uint actual;var hwnd=new IntPtr(Convert.ToInt64(data["handle"]));GetWindowThreadProcessId(hwnd,out actual);
     if(!RuntimeProcesses.Contains(pid)||actual!=(uint)pid||!IsWindow(hwnd)||view.Process.Id!=pid)throw new Exception("插件窗口身份验证失败");
     SetOwner(hwnd,ResolveHostWindow());view.Handle=hwnd;view.ShowPostedRevision=-1;Child=hwnd;PendingSpawn.Remove(key);return json.Serialize(State(view));
    }
    return (view==null?bridge:view.Bridge).Dispatch(request);
   }catch(Exception error){LastProtocolError=error.Message;return json.Serialize(new {ok=false,error=error.Message});}
  }
  // P0-2 originally tried 4 concurrent accept-loops here to close the reconnect gap
  // between disposing one pipe instance and the next WaitForConnection() being ready.
  // Reverted to a single instance after real-machine testing reported the plugin
  // feeling generally slower — with no way to reproduce or instrument that on this
  // machine, the safer call is to give up the (unconfirmed) accept-latency win and
  // keep the pipe layer exactly as it was. The one part of that change kept below is
  // unrelated to concurrency and safe on its own: a read-timeout now writes back an
  // error instead of silently dropping the connection.
  const int ServerInstances=1;
  // 第六轮 V5（＝第五轮 R1）：状态/生命周期命令单独走一条管道。工作管道
  // （CdrTools-<pid>）仍然是 ServerInstances=1、一个 accept 线程，一个字节没动——上面那段
  // 注释里的"并发 accept 被真机反馈变慢"教训依然成立。这里解决的是另一件事：一次 execute
  // 期间 accept 线程卡在 operation.Wait 里，任何新连接都进不来，连 pluginState 轮询和新窗口
  // 的 pluginWindow 注册都被挡在门外（"打开功能要卡几秒 / 点了没反应"）。这些命令都不碰
  // 文档，各自的 Dispatch 仍然在同一个 dispatcher 上串行执行，没有引入新的竞态。
  static readonly HashSet<string> StatePipeCommands = new HashSet<string>{
    "pluginState","pluginHello","pluginActivate","pluginEditing","pluginHidden","pluginClosed","pluginWindow","pluginFocus","pluginHostFocus","pluginHealth"
  };
  // 第六轮 Y3：状态管道起 2 条 accept 线程（实例上限 4）。一条正在处理请求时，另一条仍然
  // 挂在 WaitForConnection() 上——原来是"处理完 → 释放管道 → 循环回去重新创建"，两次之间
  // 有一段这条管道压根不存在的空窗，客户端只要有一次落进去就永久降级回工作管道（那是
  // 「时间久了忽然就卡」的机制，客户端一侧见 host.js 的 statePipeRetryAt）。
  // ⚠️ 工作管道保持 ServerInstances=1、一条 accept 线程，一个字节不动：第五轮的并发 accept
  // 被真机反馈"整体变慢"回退过一次，教训见上面的注释。
  const int StatePipeInstances=4,StatePipeWorkers=2;
  static void Serve(){
   var security=new PipeSecurity();security.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User,PipeAccessRights.FullControl,AccessControlType.Allow));
   for(int i=0;i<ServerInstances;i++){var worker=new Thread(()=>ServeLoop(security,"",null)){IsBackground=true};worker.Start();}
   for(int i=0;i<StatePipeWorkers;i++){var stateWorker=new Thread(()=>ServeLoop(security,"-state",StatePipeCommands)){IsBackground=true};stateWorker.Start();}
  }
  static void ServeLoop(PipeSecurity security,string suffix,HashSet<string> allowed){
   // JavaScriptSerializer is not documented as thread-safe; one instance per accept
   // thread avoids relying on that across the now-concurrent ServeLoop workers.
   var json=new JavaScriptSerializer();
   while(!dispatcher.HasShutdownStarted)try{
    using(var pipe=new NamedPipeServerStream("CdrTools-"+Process.GetCurrentProcess().Id+suffix,PipeDirection.InOut,allowed==null?ServerInstances:StatePipeInstances,PipeTransmissionMode.Byte,PipeOptions.None,8192,8192,security)){
     pipe.WaitForConnection();using(var reader=new StreamReader(pipe,new UTF8Encoding(false),false,8192,true))using(var writer=new StreamWriter(pipe,new UTF8Encoding(false),8192,true){AutoFlush=true}){
      var read=reader.ReadLineAsync();
      if(!read.Wait(5000)){
       // Previously this just dropped the connection with no response, leaving the
       // client to wait out its own timeout instead of failing fast.
       try{writer.WriteLine(json.Serialize(new{ok=false,error="请求读取超时"}));}catch{}
       continue;
      }
      string request=read.Result;if(request!=null&&request.Length<=8000000){
       // 第六轮 V5：状态管道只接白名单里的轻量命令。解析不出 command 或不在名单里的，
       // 直接回错误，不进 Dispatch——这条管道存在的意义就是"永远不会被长操作占住"。
       if(allowed!=null){
        string probed="",probedToken="";
        try{var probe=json.Deserialize<Dictionary<string,object>>(request);
          if(probe.ContainsKey("command"))probed=Convert.ToString(probe["command"]);
          if(probe.ContainsKey("sessionToken"))probedToken=Convert.ToString(probe["sessionToken"]);
        }catch{}
        if(!allowed.Contains(probed)){try{writer.WriteLine(json.Serialize(new{ok=false,error="该命令不走状态通道"}));}catch{}continue;}
        // 第七轮 F1：就地回答，**不进 dispatcher**。这条命令存在的全部意义就是
        // "UI 线程卡住的时候也要能回答"——一旦排进 dispatcher，它就和别的命令一起卡死了。
        if(probed=="pluginHealth"){
         // 这条命令不进 Dispatch，所以会话校验必须在这里自己做一遍——"就地回答"不能
         // 顺带把鉴权也跳过了。
         object reply=probedToken==Token?(object)HostHealth():new Dictionary<string,object>{{"ok",false},{"error","请从当前 CDR 打开插件"}};
         try{writer.WriteLine(json.Serialize(reply));}catch{}continue;
        }
       }
       DateTime expires=DateTime.UtcNow.AddSeconds(15);
       // 第六轮 Y5：工作命令不再用 Normal。WPF 的优先级数值是
       //   Background(4) < Input(5) < Loaded(6) < Render(7) < DataBind(8) < Normal(9)，
       // 也就是说原来插件排队的每一条命令（包括十几秒的 execute）都抢在 CDR 自己的鼠标
       // 键盘处理**前面**。同一个文件里 YieldPump 用的是 Background，理由正是"让 CDR 有
       // 机会重画"——入口这里却用 Normal，等于一边让路一边插队。
       // 选 Input 而不是 Background：Background 会一直等到消息队列空了才跑，用户持续动
       // 鼠标时有饿死的风险；Input 是"和用户的输入按到达顺序排队"，既不插队也不饿死。
       // 状态管道那几条命令都是零成本的（只读一个字段），保持 Normal。
       var priority=allowed==null?DispatcherPriority.Input:DispatcherPriority.Normal;
       // 第六轮 Y1(c)：记下"这条命令是什么时候真正开始在 UI 线程上跑的"，停顿心跳要用它
       // 来区分"CDR 被我们自己的命令占住"和"CDR 在忙它自己的事"。
       var operation=dispatcher.BeginInvoke(new Func<string>(()=>{
        if(DateTime.UtcNow>expires)return json.Serialize(new{ok=false,error="CDR 忙碌，请求已过期，未执行"});
        Interlocked.Exchange(ref dispatchStartedTicks,DateTime.UtcNow.Ticks);
        try{return Dispatch(request);}finally{Interlocked.Exchange(ref dispatchStartedTicks,0);}
       }),priority);
       if(operation.Wait(TimeSpan.FromSeconds(30))==DispatcherOperationStatus.Completed)writer.WriteLine((string)operation.Result);
       else{operation.Abort();writer.WriteLine(json.Serialize(new{ok=false,error="CDR 未响应；已开始的操作请检查画布，未开始的请求已取消"}));}
      }
     }
    }
   }catch{
    // 第六轮 Y3：这里原来无条件 Sleep(100)——客户端一次 ECONNRESET 就换来 100ms 的
    // "这条管道不存在"真空期。异常路径退避是对的（防止死循环打满 CPU），但正常收尾
    // 走的是上面的 using 释放，不经过这里。
    Thread.Sleep(100);
   }
  }
 }
}
