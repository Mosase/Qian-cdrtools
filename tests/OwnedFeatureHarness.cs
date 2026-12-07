using System;
using System.IO;
using System.Diagnostics;
using System.Collections;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Interop;
public class FeatureTestApp {public int VersionMajor {get{return 27;}}}
class OwnedFeatureHarness {
 [DllImport("user32.dll")]static extern IntPtr GetWindow(IntPtr hwnd,uint command);
 [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr hwnd);
 [DllImport("user32.dll")]static extern int GetWindowLong(IntPtr hwnd,int index);
 [DllImport("user32.dll")]static extern bool SetForegroundWindow(IntPtr hwnd);
 [DllImport("user32.dll")]static extern bool ShowWindow(IntPtr hwnd,int command);
 [DllImport("user32.dll")]static extern bool MoveWindow(IntPtr hwnd,int x,int y,int w,int h,bool repaint);
 [DllImport("user32.dll")]static extern bool GetWindowRect(IntPtr hwnd,out Rect r);
 [DllImport("user32.dll")]static extern bool GetClientRect(IntPtr hwnd,out Rect r);
 [DllImport("user32.dll")]static extern bool PrintWindow(IntPtr hwnd,IntPtr dc,uint flags);
 [DllImport("user32.dll")]static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
 [DllImport("user32.dll")]static extern uint GetDpiForWindow(IntPtr hwnd);
 [DllImport("user32.dll")]static extern IntPtr SendMessage(IntPtr hwnd,int msg,IntPtr w,IntPtr l);
 struct Rect {public int Left,Top,Right,Bottom;}
 static Type session;static BindingFlags flags=BindingFlags.NonPublic|BindingFlags.Static;
 static object View(string key){return ((IDictionary)session.GetField("Views",flags).GetValue(null))[key];}
 static T Field<T>(object view,string key){return (T)view.GetType().GetField(key).GetValue(view);}
 static void Open(string panel,string tool){session.GetMethod("Open").Invoke(null,new object[]{panel,tool});}
 static async Task<IntPtr> WaitView(string key){for(int i=0;i<120;i++){await Task.Delay(100);var v=View(key);if(v!=null&&Field<IntPtr>(v,"Handle")!=IntPtr.Zero&&IsWindowVisible(Field<IntPtr>(v,"Handle")))return Field<IntPtr>(v,"Handle");}throw new Exception("Window failed to open: "+key);}
 static void Check(bool ok,string msg){if(!ok)throw new Exception(msg);Console.WriteLine("PASS "+msg);}
 static void PaintCheck(IntPtr hwnd,string file){
  var previous=SetThreadDpiAwarenessContext(new IntPtr(-4));
  try{Rect rect;GetClientRect(hwnd,out rect);using(var bitmap=new System.Drawing.Bitmap(rect.Right,rect.Bottom)){
   using(var graphics=System.Drawing.Graphics.FromImage(bitmap)){var dc=graphics.GetHdc();try{Check(PrintWindow(hwnd,dc,3),"client surface captured");}finally{graphics.ReleaseHdc(dc);}}
   bitmap.Save(file,System.Drawing.Imaging.ImageFormat.Png);
   var colors=new System.Collections.Generic.HashSet<int>();int dark=0,total=0;
   for(int y=5;y<bitmap.Height-5;y+=3)for(int x=5;x<bitmap.Width-5;x+=3){var c=bitmap.GetPixel(x,y);colors.Add(c.ToArgb());if(x>bitmap.Width-20||y>bitmap.Height-20){total++;if(c.R<10&&c.G<10&&c.B<10)dark++;}}
   Check(colors.Count>30,"window contains painted controls, not a blank surface");
   Check(dark<total*.15,"right and bottom client edges are painted without black bands");
   Console.WriteLine("PAINT "+bitmap.Width+"x"+bitmap.Height+" DPI "+GetDpiForWindow(hwnd)+" "+file);
  }}finally{SetThreadDpiAwarenessContext(previous);}
 }
 [STAThread]static int Main(string[] args){
  int code=1;var window=new System.Windows.Forms.Form{Text="CDR feature integration test",Width=850,Height=640,ShowInTaskbar=true,Left=60,Top=60};
  var assembly=Assembly.LoadFrom(Path.GetFullPath(args[0]));session=assembly.GetType("CdrTools.PluginSession");
  window.Shown+=async(s,e)=>{try{
   ShowWindow(window.Handle,5);await Task.Delay(300);
   session.GetMethod("Init").Invoke(null,new object[]{new FeatureTestApp(),System.Windows.Threading.Dispatcher.CurrentDispatcher});
   Open("tools","group");IntPtr group=await WaitView("group");Open("settings","");IntPtr settings=await WaitView("settings");Open("tools","layout");IntPtr layout=await WaitView("layout");
   Check(group!=settings&&group!=layout&&IsWindowVisible(group)&&IsWindowVisible(settings)&&IsWindowVisible(layout),"three independent features remain open");
   foreach(IntPtr hwnd in new[]{group,settings,layout}){Check(GetWindow(hwnd,4)==window.Handle,"feature is owned by CDR host");Check((GetWindowLong(hwnd,-16)&0x40000000)==0,"feature uses normal top-level focus and drag semantics");}
   MoveWindow(group,130,140,420,410,true);await Task.Delay(600);Rect before;GetWindowRect(group,out before);
   SendMessage(group,0x10,IntPtr.Zero,IntPtr.Zero);await Task.Delay(300);Check(!IsWindowVisible(group)&&IsWindowVisible(layout),"closing one feature leaves other features open");
   Open("tools","group");await Task.Delay(600);Rect after;GetWindowRect(group,out after);Check(IsWindowVisible(group)&&before.Left==after.Left&&before.Top==after.Top&&before.Right==after.Right&&before.Bottom==after.Bottom,"position and dimensions retained on close/reopen");
   for(int cycle=0;cycle<10;cycle++){
    SendMessage(settings,0x10,IntPtr.Zero,IntPtr.Zero);await Task.Delay(150);Check(!IsWindowVisible(settings),"settings closes through Electron");
    Open("settings","");await WaitView("settings");MoveWindow(settings,160,120,cycle%2==0?490:620,cycle%2==0?560:640,true);await Task.Delay(450);
    PaintCheck(settings,Path.Combine(Path.GetDirectoryName(args[1]),"owned-settings-"+cycle+".png"));
   }
   Open("tools","group");await Task.Delay(350);MoveWindow(group,130,140,260,255,true);await Task.Delay(350);PaintCheck(group,Path.Combine(Path.GetDirectoryName(args[1]),"owned-group.png"));
   var choose=session.GetMethod("SelectShortcutTarget",flags);var target=choose.Invoke(null,new object[]{window.Handle,(uint)Process.GetCurrentProcess().Id});Check(target==View("group"),"unified shortcut targets most recently opened visible feature");
   Check(choose.Invoke(null,new object[]{settings,(uint)Field<Process>(View("settings"),"Process").Id})==null,"settings input does not trigger a feature");
   View("group").GetType().GetField("Editing").SetValue(View("group"),true);Check(choose.Invoke(null,new object[]{group,(uint)Field<Process>(View("group"),"Process").Id})==null,"typing in feature inputs disables shortcut interception");
   Check(choose.Invoke(null,new object[]{IntPtr.Zero,1u})==null,"shortcut is inactive outside CDR and its features");
   ShowWindow(group,0);ShowWindow(layout,0);ShowWindow(settings,0);await Task.Delay(300);Check(choose.Invoke(null,new object[]{window.Handle,(uint)Process.GetCurrentProcess().Id})==null,"all features closed disables shortcut");
   SendMessage(group,0x8002,IntPtr.Zero,IntPtr.Zero);await Task.Delay(1000);
   Check(View("group")==null,"hidden feature is recycled and unregistered");
   Open("tools","group");group=await WaitView("group");Check(IsWindowVisible(group),"recycled feature reopens through shared backend");
   SendMessage(group,0x10,IntPtr.Zero,IntPtr.Zero);SendMessage(layout,0x8002,IntPtr.Zero,IntPtr.Zero);SendMessage(settings,0x8002,IntPtr.Zero,IntPtr.Zero);await Task.Delay(1200);
   SendMessage(group,0x8002,IntPtr.Zero,IntPtr.Zero);await Task.Delay(700);
   Check(View("group")!=null,"last hidden window retains the backend message pump");
   Open("proof","");await WaitView("proof");Check(((System.Collections.Generic.HashSet<int>)session.GetField("RuntimeProcesses",flags).GetValue(null)).Count==1,"opening after all panels were hidden uses the same healthy backend");
   var ids=((System.Collections.Generic.HashSet<int>)session.GetField("RuntimeProcesses",flags).GetValue(null)).ToArray();File.WriteAllLines(args[1],ids.Select(x=>x.ToString()).ToArray());
   code=0;
  }catch(Exception error){Console.Error.WriteLine(error);foreach(string key in new[]{"LastOpenError","LastProtocolCommand","LastProtocolError"})Console.Error.WriteLine(key+": "+session.GetField(key).GetValue(null));foreach(DictionaryEntry entry in (IDictionary)session.GetField("Views",flags).GetValue(null)){var process=Field<Process>(entry.Value,"Process");Console.Error.WriteLine(entry.Key+": pid="+process.Id+" exited="+process.HasExited+" handle="+Field<IntPtr>(entry.Value,"Handle"));}}finally{window.Close();}};
  System.Windows.Forms.Application.Run(window);return code;
 }
}
