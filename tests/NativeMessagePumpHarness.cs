using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Threading;
public class FakeCorelApplication { public int VersionMajor {get{return 27;}} }
class NativeMessagePumpHarness {
 [DllImport("user32.dll")]static extern IntPtr GetWindow(IntPtr hwnd,uint command);
 [DllImport("user32.dll")]static extern bool EnumWindows(EnumProc callback,IntPtr param);
 [DllImport("user32.dll")]static extern bool EnumChildWindows(IntPtr parent,EnumProc callback,IntPtr param);
 [DllImport("user32.dll")]static extern IntPtr GetAncestor(IntPtr hwnd,uint flag);
 [DllImport("user32.dll")]static extern int GetWindowLong(IntPtr hwnd,int index);
 [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint process);
 [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr hwnd);
 delegate bool EnumProc(IntPtr hwnd,IntPtr param);
 [STAThread] static int Main(string[] args) {
  int code=1;var window=new System.Windows.Forms.Form{Text="Native Corel Message Pump Test",Width=950,Height=800,Left=-10000,Top=-10000,ShowInTaskbar=true};
  var assembly=Assembly.LoadFrom(Path.GetFullPath(args[0]));assembly.GetType("CdrTools.FeatureWindow").GetField("PreferencePath").SetValue(null,args[1]+".window-sizes.json");
  var earlyToolbar=(System.Windows.Controls.UserControl)Activator.CreateInstance(assembly.GetType("CdrTools.ToolbarUI"),new object[]{new FakeCorelApplication()});
  Console.WriteLine("PASS toolbar loaded before main HWND, without WPF Application");
  window.Shown+=async(s,e)=>{
   try {
    var type=assembly.GetType("CdrTools.DockerUI");
    var docker=Activator.CreateInstance(type,new object[]{new FakeCorelApplication()});var host=new System.Windows.Forms.Integration.ElementHost{Dock=System.Windows.Forms.DockStyle.Top,Height=40,Child=earlyToolbar};window.Controls.Add(host);
    var session=assembly.GetType("CdrTools.PluginSession");
    ((System.Windows.Controls.Button)((System.Windows.Controls.StackPanel)earlyToolbar.Content).Children[2]).RaiseEvent(new RoutedEventArgs(System.Windows.Controls.Button.ClickEvent));
    var ids=(System.Collections.Generic.HashSet<int>)session.GetField("RuntimeProcesses",BindingFlags.Static|BindingFlags.NonPublic).GetValue(null);
    var owner=window.Handle;
    var popup=(Window)session.GetField("Dialog").GetValue(null);var popupHandle=new System.Windows.Interop.WindowInteropHelper(popup).Handle;
    if(popupHandle==owner||GetWindow(popupHandle,4)!=owner)throw new Exception("Feature popup is not owned by the host");
    uint popupPid;GetWindowThreadProcessId(popupHandle,out popupPid);if(popupPid!=Process.GetCurrentProcess().Id)throw new Exception("Popup is not native to host process");
    Console.WriteLine("PASS separate native feature dialog in host process, owned by Corel window");
    IntPtr child=IntPtr.Zero;int runtimePid=0;
    for(int attempt=0;attempt<80&&child==IntPtr.Zero;attempt++) {
     await Task.Delay(250);
     EnumChildWindows(popupHandle,(hwnd,param)=>{uint pid;GetWindowThreadProcessId(hwnd,out pid);if(ids.Contains((int)pid)&&IsWindowVisible(hwnd)&&GetAncestor(hwnd,2)==popupHandle){child=hwnd;runtimePid=(int)pid;return false;}return true;},IntPtr.Zero);
    }
    if(child==IntPtr.Zero)throw new Exception("No embedded plugin window appeared");
    if((GetWindowLong(child,-16)&0x40000000)==0)throw new Exception("Plugin is not a WS_CHILD window");
    File.WriteAllText(args[1],runtimePid.ToString());Console.WriteLine("PASS renderer is embedded inside feature dialog, not in docker");
    foreach(string feature in new[]{"same","group","layout","replace","center","dimensions","calc","settings"}) {
     string panel=feature=="calc"||feature=="settings"?feature:"tools";session.GetMethod("Open").Invoke(null,new object[]{panel,panel=="tools"?feature:""});
     int oldRevision=Convert.ToInt32(session.GetField("LastRenderedRevision").GetValue(null));bool rendered=false;
     for(int attempt=0;attempt<80;attempt++){await Task.Delay(100);if(Convert.ToString(session.GetField("LastRenderedFeature").GetValue(null))==feature&&Convert.ToInt32(session.GetField("LastRenderedRevision").GetValue(null))>oldRevision){rendered=true;break;}}
     if(!rendered)throw new Exception("Feature did not render: "+feature);Console.WriteLine("PASS native button -> embedded renderer: "+feature);
     if(popup.ActualHeight<240||!popup.Title.StartsWith("千 · "))throw new Exception("Invalid feature popup size or title");
    }
    popup.Close();await Task.Delay(100);if(popup.IsVisible)throw new Exception("Close did not hide feature popup");
    session.GetMethod("Open").Invoke(null,new object[]{"tools","group"});await Task.Delay(500);if(!popup.IsVisible)throw new Exception("Toolbar did not reopen feature popup");Console.WriteLine("PASS feature close and reopen without docker");
    popup.Width=428;popup.Height=420;await Task.Delay(700);
    session.GetMethod("Open").Invoke(null,new object[]{"tools","layout"});
    session.GetMethod("Open").Invoke(null,new object[]{"tools","group"});
    if(Math.Abs(popup.Width-428)>1||Math.Abs(popup.Height-420)>1)throw new Exception("Window dimensions reset on feature switch");
    Console.WriteLine("PASS per-feature dimensions retained after switch and reopen");

    var toolbar=(FrameworkElement)Activator.CreateInstance(assembly.GetType("CdrTools.ToolbarUI"),new object[]{new FakeCorelApplication()});var themeMethod=toolbar.GetType().GetMethod("ApplyTheme",BindingFlags.Instance|BindingFlags.NonPublic);for(int i=0;i<12;i++)themeMethod.Invoke(toolbar,null);
    if(Convert.ToInt32(toolbar.GetType().GetProperty("ThemeApplyCount").GetValue(toolbar,null))!=1)throw new Exception("Unchanged theme rebuilt toolbar");Console.WriteLine("PASS unchanged theme does not rebuild toolbar styles");
    code=0;
   }catch(Exception error){Console.Error.WriteLine(error);}
   finally{window.Close();}
  };
  System.Windows.Forms.Application.Run(window);return code;
 }
}
