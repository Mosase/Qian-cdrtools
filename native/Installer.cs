using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Microsoft.Win32;

[assembly: AssemblyFileVersion("1.0.0.0")]

namespace CdrTools.Setup {
 public class CorelVersion {
  public int Major; public string Name, Programs, Executable, Bits;
  public bool Running, Installed;
  public bool Supported { get { return Major==27; } }
  public string Target { get { return Path.Combine(Programs,Major==14?"Draw\\Addons":"Addons","CdrToolsPlugin"); } }
  public override string ToString() { return "CorelDRAW " + Name + " · " + Bits + " 位  |  " + (Installed?"已安装插件":"未安装插件") + (Running?"  |  正在运行":""); }
 }
 public static class InstallEngine {
  public const string Owner="CdrToolsPlugin";
  public static string BackupRoot(CorelVersion version) { return Path.Combine(version.Programs,".ct-backup"); }
  static JavaScriptSerializer Json { get { return new JavaScriptSerializer(); } }
  public static bool IsOwned(string target) {
   try {return Convert.ToString(Json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(target,"cdrtools-install.json")))["owner"])==Owner;} catch {return false;}
  }
  public static List<CorelVersion> Discover() {
   var values=new List<CorelVersion>();
   foreach(var view in new[]{RegistryView.Registry64,RegistryView.Registry32}) {
    using(var machine=RegistryKey.OpenBaseKey(RegistryHive.LocalMachine,view))
    using(var root=machine.OpenSubKey(@"SOFTWARE\Corel\CorelDRAW")) {
     if(root==null) continue;
     foreach(var key in root.GetSubKeyNames()) {
      int major;if(!Int32.TryParse(key.Split('.')[0],out major)) continue;
      using(var version=root.OpenSubKey(key)) {
       string programs=Convert.ToString(version.GetValue("ProgramsDir"));
       if(String.IsNullOrWhiteSpace(programs)) continue;
       programs=Path.GetFullPath(programs).TrimEnd(Path.DirectorySeparatorChar);
       string exe=Path.Combine(programs,"CorelDRW.exe");
       if(!File.Exists(exe)||values.Any(v=>String.Equals(v.Executable,exe,StringComparison.OrdinalIgnoreCase))) continue;
       var item=new CorelVersion {Major=major,Name=major==27?"2026":major==17?"X7":major==14?"X4":key,Programs=programs,Executable=exe,Bits=programs.IndexOf("Programs64",StringComparison.OrdinalIgnoreCase)>=0?"64":"32"};
       item.Running=IsRunning(item);item.Installed=IsOwned(item.Target);values.Add(item);
      }
     }
    }
   }
   return values.OrderByDescending(v=>v.Major).ToList();
  }
  public static bool IsRunning(CorelVersion version) {
   foreach(var proc in Process.GetProcessesByName("CorelDRW")) using(proc) {
    try {if(String.Equals(proc.MainModule.FileName,version.Executable,StringComparison.OrdinalIgnoreCase)) return true;}
    catch {return true;} // Unknown process path: never risk replacing loaded DLLs.
   }
   foreach(var proc in Process.GetProcessesByName("CDR Plugin Runtime")) using(proc) {
    try {if(proc.MainModule.FileName.StartsWith(version.Target+"\\",StringComparison.OrdinalIgnoreCase)) return true;}
    catch {return true;}
   }
   return false;
  }
  static void NoLinks(string target) {
   for(var item=new DirectoryInfo(target);item!=null;item=item.Parent)
    if(item.Exists&&(item.Attributes&FileAttributes.ReparsePoint)!=0) throw new IOException("目标路径包含目录链接，请先人工检查："+item.FullName);
  }
  static string Validate(CorelVersion version) {
   if(!Path.IsPathRooted(version.Programs)||!File.Exists(Path.Combine(version.Programs,"CorelDRW.exe"))) throw new IOException("CDR 安装路径失效，请重新检测");
   string target=Path.GetFullPath(version.Target),root=Path.GetFullPath(version.Programs).TrimEnd('\\');
   if(!target.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase)||Path.GetFileName(target)!=Owner) throw new IOException("插件目标路径校验失败");
   NoLinks(target);
   if(Directory.Exists(target)&&!IsOwned(target)) throw new IOException("同名目录不属于本插件，已停止操作以保护原有文件");
   if(IsRunning(version)) throw new IOException("请先保存稿件并关闭这个版本的 CDR，再安装或卸载。不会自动关闭 CDR。");
   return target;
  }
  static string EntryDestination(string root,ZipArchiveEntry entry) {
   string name=entry.FullName.Replace('/',Path.DirectorySeparatorChar).TrimEnd(Path.DirectorySeparatorChar);
   if(String.IsNullOrEmpty(name)||Path.IsPathRooted(name)||name.IndexOf(':')>=0||name.Split(Path.DirectorySeparatorChar).Any(p=>p==".."||p=="."||p.Length==0)) throw new IOException("安装包包含非法路径");
   string combined=Path.Combine(root,name);
   bool directory=String.IsNullOrEmpty(entry.Name)||entry.FullName.EndsWith("/")||entry.FullName.EndsWith("\\");
   // Check before .NET Framework normalizes the path and throws a generic MAX_PATH error.
   if(combined.Length>=260 || (directory?combined.Length:Path.GetDirectoryName(combined).Length)>=248)
    throw new IOException("安装路径超出系统限制，尚未改动已安装插件。过长的组件路径："+combined);
   string dest=Path.GetFullPath(combined);
   if(!dest.StartsWith(root+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase)) throw new IOException("安装包包含非法路径");
   return dest;
  }
  public static string Change(CorelVersion version,bool uninstall,Func<Stream> payload) {
   string target=Validate(version);
   if(!uninstall&&!version.Supported) throw new IOException("当前版本仅支持 CorelDRAW 2026；已停止 X4/X7 安装适配。");
   if(uninstall&&!Directory.Exists(target)) return "该版本尚未安装本插件。";
   string suffix=Guid.NewGuid().ToString("N").Substring(0,8);
   // Both roots stay shorter than Addons\CdrToolsPlugin, including during rollback.
   string backup=Path.Combine(BackupRoot(version),suffix);
   NoLinks(backup);
   if(Directory.Exists(backup)||File.Exists(backup)) throw new IOException("备份目录名称冲突，请重试");
   if(uninstall) {
    Directory.CreateDirectory(Path.GetDirectoryName(backup));Directory.Move(target,backup);
    return "已卸载插件。设置和上次参数保留；可恢复备份：\n"+backup;
   }
   string staging=Path.Combine(version.Programs,".ct-"+suffix);
   if(Directory.Exists(staging)||File.Exists(staging)) throw new IOException("临时目录名称冲突，请重试");
   NoLinks(staging);Directory.CreateDirectory(staging);
   bool moved=false;
   try {
    using(var stream=payload()) using(var zip=new ZipArchive(stream,ZipArchiveMode.Read)) {
     if(zip.Entries.Count>10000 || zip.Entries.Sum(e=>e.Length)>2000000000L) throw new IOException("安装包过大或损坏");
     // Validate the entire archive at all three locations before extracting any file.
     foreach(var entry in zip.Entries) {EntryDestination(staging,entry);EntryDestination(target,entry);EntryDestination(backup,entry);}
     foreach(var entry in zip.Entries) {
      string dest=EntryDestination(staging,entry);
      if(String.IsNullOrEmpty(entry.Name)||entry.FullName.EndsWith("/")||entry.FullName.EndsWith("\\")) {Directory.CreateDirectory(dest);continue;}
      Directory.CreateDirectory(Path.GetDirectoryName(dest));entry.ExtractToFile(dest,false);
     }
    }
    foreach(string required in new[]{"CdrTools.Docker.dll","AppUI.xslt","UserUI.xslt","Coreldrw.addon","Runtime\\CDR Plugin Runtime.exe","Runtime\\resources\\app.asar"})
     if(!File.Exists(Path.Combine(staging,required))) throw new IOException("安装包缺少组件："+required);
    File.WriteAllText(Path.Combine(staging,"launch.json"),Json.Serialize(new {runtime="Runtime\\CDR Plugin Runtime.exe"}),new UTF8Encoding(false));
    File.WriteAllText(Path.Combine(staging,"cdrtools-install.json"),Json.Serialize(new {owner=Owner,version="1.0.0",corel=version.Major,installedAt=DateTime.UtcNow.ToString("o"),architecture="cdr-owned-feature-windows"}),new UTF8Encoding(false));
    // Recheck immediately before touching the installed version.
    Validate(version);
    if(Directory.Exists(target)) {Directory.CreateDirectory(Path.GetDirectoryName(backup));Directory.Move(target,backup);moved=true;}
    Directory.CreateDirectory(Path.GetDirectoryName(target));Directory.Move(staging,target);
    return "安装完成。请启动 CorelDRAW，顶部会自动出现“CDR Tools”工具栏（千 · 各功能按钮）。\n所有功能从 CDR 内打开，无独立工具主界面。\n已保存的 API 接口、模型选择和参数都会保留。\n"+("若顶部没有出现工具栏，请在 CDR 中勾选：视图 → 工具栏 → CDR Tools。")+(moved?"\n旧插件备份："+backup:"");
   } catch {
    if(moved&&!Directory.Exists(target)&&Directory.Exists(backup)) Directory.Move(backup,target);
    throw;
   } finally {
    // Only this invocation's freshly-created staging directory is disposable.
    if(Directory.Exists(staging)) {NoLinks(staging);Directory.Delete(staging,true);}
   }
  }
 }
 public class InstallerWindow : Window {
  ListBox versions;TextBlock detail,status;Button install,remove,refresh;bool busy;
  public InstallerWindow() {
   Title="CDR Tools · 插件安装器";Width=680;Height=720;MinWidth=640;MinHeight=700;WindowStartupLocation=WindowStartupLocation.CenterScreen;Background=new SolidColorBrush(Color.FromRgb(244,246,249));FontFamily=new FontFamily("Microsoft YaHei UI");FontSize=13;
   Title+=" 5.0";
   var root=new DockPanel {Margin=new Thickness(24)};Content=root;
   var head=new StackPanel();DockPanel.SetDock(head,Dock.Top);root.Children.Add(head);
   head.Children.Add(new TextBlock {Text="CDR 插件安装器",FontSize=25,FontWeight=FontWeights.Bold,Foreground=new SolidColorBrush(Color.FromRgb(25,43,69))});
   head.Children.Add(new TextBlock {Text="只负责安装 / 更新 / 卸载；不会启动独立版。",Margin=new Thickness(0,8,0,18)});
   var footer=new StackPanel();DockPanel.SetDock(footer,Dock.Bottom);root.Children.Add(footer);
   status=new TextBlock {Text="安装前请保存文档并关闭对应版本的 CDR。",TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,12,0,12),Foreground=Brushes.DarkSlateBlue};
   footer.Children.Add(new ScrollViewer {Content=status,MaxHeight=110,VerticalScrollBarVisibility=ScrollBarVisibility.Auto});
   var actions=new StackPanel {Orientation=Orientation.Horizontal};footer.Children.Add(actions);
   install=Button("安装插件",async()=>await Change(false));remove=Button("卸载插件",async()=>await Change(true));refresh=Button("重新检测",Refresh);
   actions.Children.Add(install);actions.Children.Add(remove);actions.Children.Add(refresh);actions.Children.Add(Button("退出",Close));
   footer.Children.Add(new TextBlock {Text="独立版互不影响  ·  卸载保留设置和上次参数  ·  不修改稿件",Margin=new Thickness(0,14,0,0),Foreground=Brushes.Gray,TextWrapping=TextWrapping.Wrap});
   var center=new StackPanel();root.Children.Add(center);
   center.Children.Add(new TextBlock {Text="选择已安装的 CorelDRAW 版本",FontWeight=FontWeights.Bold,Margin=new Thickness(0,0,0,10)});
   versions=new ListBox {Height=145,BorderBrush=Brushes.LightSteelBlue,Padding=new Thickness(8)};
   versions.SelectionChanged+=(s,e)=>UpdateSelection();center.Children.Add(versions);
   detail=new TextBlock {TextWrapping=TextWrapping.Wrap,Margin=new Thickness(12),LineHeight=23};
   center.Children.Add(new Border {Background=Brushes.White,BorderBrush=Brushes.LightSteelBlue,BorderThickness=new Thickness(1),CornerRadius=new CornerRadius(6),Margin=new Thickness(0,14,0,0),Child=detail});
   Closing+=(s,e)=>{if(busy)e.Cancel=true;};Refresh();
  }
  Button Button(string caption,Action action) {var b=new Button {Content=caption,Padding=new Thickness(15,8,15,8),Margin=new Thickness(0,0,8,0)};b.Click+=(s,e)=>action();return b;}
  void Refresh() {
   try {var selected=versions.SelectedItem as CorelVersion;var all=InstallEngine.Discover();versions.ItemsSource=all;versions.SelectedItem=all.FirstOrDefault(v=>selected!=null&&v.Executable==selected.Executable)??all.FirstOrDefault();if(all.Count==0) detail.Text="未检测到已注册的 CorelDRAW。请先安装 CDR，再重新检测。";UpdateSelection();}
   catch(Exception e) {status.Text="检测失败："+e.Message;}
  }
  void UpdateSelection() {
   var v=versions.SelectedItem as CorelVersion;
   install.IsEnabled=!busy&&v!=null&&v.Supported&&!v.Running;remove.IsEnabled=!busy&&v!=null&&v.Installed&&!v.Running;refresh.IsEnabled=!busy;
   install.Content=v!=null&&v.Installed?"更新 / 修复":"安装插件";
   if(v==null)return;
   detail.Text=v+"\n"+v.Executable+"\n\n"+(v.Major==27?"2026：当前优先适配版本。":"此版本已停止适配，仅支持 2026。")+"\n"+(v.Running?"请先保存并关闭 CDR，再点击重新检测。":"安装后从 CDR 顶部的 CDR Tools 工具栏使用。")+"\n功能与 API 设置都在 CDR 插件里，安装器没有工具页。";
  }
  async Task Change(bool uninstall) {
   var v=versions.SelectedItem as CorelVersion;if(v==null||busy)return;
   if(uninstall&&MessageBox.Show(this,"卸载所选 CDR 中的插件？设置与上次参数将保留。","确认卸载",MessageBoxButton.YesNo,MessageBoxImage.Question)!=MessageBoxResult.Yes)return;
   busy=true;UpdateSelection();status.Text=uninstall?"正在卸载…":"正在安装插件组件，请稍候…";
   try {
    status.Text=await Task.Run(()=>{var fresh=InstallEngine.Discover().FirstOrDefault(x=>x.Executable==v.Executable);if(fresh==null)throw new IOException("CDR 路径已变化，请重新检测");return InstallEngine.Change(fresh,uninstall,()=>Assembly.GetExecutingAssembly().GetManifestResourceStream("plugin-payload.zip"));});
   } catch(UnauthorizedAccessException) {status.Text="写入 CDR 目录的权限不足。请关闭本安装器，右键选择“以管理员身份运行”，然后重试。";}
   catch(Exception e) {status.Text="操作未完成："+e.Message;}
   finally {busy=false;Refresh();}
  }
 }
 public class Program {
  [STAThread] public static void Main() {new Application().Run(new InstallerWindow());}
 }
}
