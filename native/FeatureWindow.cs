using System;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.IO;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using System.Windows.Threading;
namespace CdrTools {
 public class FeatureWindow : Window {
  public readonly EmbeddedHost View;readonly TextBlock message;bool quitting;string lastTheme;
  string featureKey;bool restoring;readonly DispatcherTimer saveTimer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(500)};
  public class Dimensions {public double Width {get;set;} public double Height {get;set;}}
  readonly Dictionary<string,Dimensions> sizes=new Dictionary<string,Dimensions>();
  public static string PreferencePath=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),"CDRToolsPlugin","window-sizes-compact.json");
  [StructLayout(LayoutKind.Sequential)]struct NativeRect{public int Left,Top,Right,Bottom;}
  [DllImport("user32.dll")]static extern bool GetWindowRect(IntPtr hwnd,out NativeRect rect);
  public FeatureWindow(IntPtr corel){
   ShowInTaskbar=false;MinWidth=300;MinHeight=240;Width=320;Height=330;ResizeMode=ResizeMode.CanResizeWithGrip;WindowStartupLocation=WindowStartupLocation.Manual;
   try{if(File.Exists(PreferencePath)&&new FileInfo(PreferencePath).Length<16000){var stored=new JavaScriptSerializer().Deserialize<Dictionary<string,Dimensions>>(File.ReadAllText(PreferencePath));foreach(var item in stored)if(sizes.Count<20&&Valid(item.Value))sizes[item.Key]=item.Value;}}catch{}
   if(corel!=IntPtr.Zero)new WindowInteropHelper(this).Owner=corel;
   var layout=new DockPanel();Content=layout;message=new TextBlock{TextWrapping=TextWrapping.Wrap,Margin=new Thickness(8),Visibility=Visibility.Collapsed};DockPanel.SetDock(message,Dock.Bottom);layout.Children.Add(message);View=new EmbeddedHost();layout.Children.Add(View);
   // SourceInitialized can precede attachment of the Window visual in a native CDR host.
   // Position only after the HWND and its composition target are ready.
   saveTimer.Tick+=(s,e)=>{saveTimer.Stop();SaveSize();};SizeChanged+=(s,e)=>{if(!restoring&&featureKey!=null&&WindowState==WindowState.Normal){saveTimer.Stop();saveTimer.Start();}};
   Closing+=(s,e)=>{SaveSize();if(!quitting){e.Cancel=true;Hide();}};
  }
  static bool Valid(Dimensions value){return value!=null&&value.Width>=300&&value.Width<=4000&&value.Height>=240&&value.Height<=3000;}
  void SaveSize(){if(restoring||featureKey==null||WindowState!=WindowState.Normal)return;var value=new Dimensions{Width=Width,Height=Height};if(!Valid(value))return;sizes[featureKey]=value;
   try{Directory.CreateDirectory(Path.GetDirectoryName(PreferencePath));File.WriteAllText(PreferencePath,new JavaScriptSerializer().Serialize(sizes));}catch{}
  }
  public void Present(IntPtr corel){
   var helper=new WindowInteropHelper(this);if(corel!=IntPtr.Zero&&helper.Owner!=corel)helper.Owner=corel;
   Show();UpdateLayout();
   var source=HwndSource.FromHwnd(helper.Handle);NativeRect rect;
   if(corel!=IntPtr.Zero&&source!=null&&source.CompositionTarget!=null&&GetWindowRect(corel,out rect)){
    var transform=source.CompositionTarget.TransformFromDevice;var origin=transform.Transform(new Point(rect.Left,rect.Top));
    double hostWidth=(rect.Right-rect.Left)*transform.M11,hostHeight=(rect.Bottom-rect.Top)*transform.M22;
    Height=Math.Max(MinHeight,Math.Min(Height,hostHeight-80));
    Left=origin.X+Math.Max(12,hostWidth-Width-32);Top=origin.Y+Math.Max(12,Math.Min(80,hostHeight-Height-12));
   }
   Activate();
  }
  public void SetFeature(string panel,string caption,string key=null){
   key=key??panel;Title="千 · "+caption;
   if(featureKey!=key){SaveSize();restoring=true;featureKey=key;Dimensions size;
    if(!sizes.TryGetValue(key,out size))size=DefaultSize(panel,key);
    Width=size.Width;Height=size.Height;restoring=false;
   }ApplyTheme();
  }
  static Dimensions DefaultSize(string panel,string key){
   if(panel=="settings")return new Dimensions{Width=520,Height=500};
   if(panel=="proof"||panel=="check")return new Dimensions{Width=600,Height=420};
   if(panel=="ocr"||panel=="imagegen")return new Dimensions{Width=380,Height=420};
   if(panel=="calc")return new Dimensions{Width=350,Height=420};
   if(key=="replace")return new Dimensions{Width=320,Height=260};
   if(key=="dimensions")return new Dimensions{Width=340,Height=370};
   if(key=="unify")return new Dimensions{Width=300,Height=330};
   if(key=="black")return new Dimensions{Width=300,Height=230};
   if(key=="export")return new Dimensions{Width=320,Height=460};
   return new Dimensions{Width=320,Height=330};
  }
  public void Ready(){message.Visibility=Visibility.Collapsed;}
  public void ApplyTheme(){string theme=HostTheme.Read(PluginSession.Major);if(theme==lastTheme)return;lastTheme=theme;HostTheme.Apply(this,theme);}
  public void Report(string text){message.Text=text;message.Visibility=Visibility.Visible;}
  public void Shutdown(){quitting=true;Close();}
 }
}
