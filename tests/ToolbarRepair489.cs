using System;using System.IO;using System.Linq;using System.Reflection;using System.Windows;using System.Windows.Controls;using System.Windows.Controls.Primitives;using System.Windows.Media;using System.Windows.Media.Imaging;using CdrTools;
public class ToolbarTestCorel {public int VersionMajor{get{return 27;}}}
class ToolbarRepair489 {
 static void Check(bool ok,string message){if(!ok)throw new Exception(message);Console.WriteLine("PASS "+message);}
 static void Save(FrameworkElement control,string file,double width,double height){control.Measure(new Size(width,height));control.Arrange(new Rect(0,0,width,height));control.UpdateLayout();var image=new RenderTargetBitmap((int)width,(int)height,96,96,PixelFormats.Pbgra32);image.Render(control);var png=new PngBitmapEncoder();png.Frames.Add(BitmapFrame.Create(image));using(var stream=File.Create(file))png.Save(stream);}
 [STAThread]static int Main(string[] args){var app=new Application();string output=Path.GetFullPath(args[0]);Directory.CreateDirectory(output);ToolbarLayout.PreferencePath=Path.Combine(output,"toolbar-test.json");ToolbarLayout.Save(ToolbarLayout.Defaults());var toolbar=new ToolbarUI(new ToolbarTestCorel());var window=new Window{Title="CDR toolbar repair test",Content=toolbar,Width=840,Height=110,Background=toolbar.Background,ShowInTaskbar=false,Left=100,Top=100};int result=1;
 window.Loaded+=async(sender,e)=>{await System.Threading.Tasks.Task.Delay(100);try{
  double width=toolbar.Width;var rebuild=toolbar.GetType().GetMethod("Rebuild",BindingFlags.Instance|BindingFlags.NonPublic);
  for(int i=0;i<12;i++){
   var layout=ToolbarLayout.Defaults();foreach(var item in layout){item.collapsed=i%2==0&&item.id.Length%2==0;item.visible=i%3!=0||item.id!="group";}if(i%2==1)Array.Reverse(layout);
   ToolbarLayout.Save(layout);toolbar.UpdateLayout();var row=(StackPanel)toolbar.Content;
   Check(toolbar.Width==width,"host width remains stable during configuration changes");
   foreach(FrameworkElement child in row.Children){var bounds=child.TransformToAncestor(toolbar).TransformBounds(new Rect(0,0,child.ActualWidth,child.ActualHeight));if(bounds.Right>width+.1)throw new Exception("toolbar button clipped");}
  }
  Check(toolbar.LayoutBuildCount>=13,"all configuration changes really rebuilt the toolbar");
  toolbar.RaiseEvent(new RoutedEventArgs(FrameworkElement.UnloadedEvent));
  var direct=ToolbarLayout.Defaults().Reverse().ToArray();ToolbarLayout.Save(direct);
  int beforeDirect=toolbar.LayoutBuildCount;
  Check(ToolbarUI.ApplySavedLayout()>0,"save explicitly reaches the native toolbar even after Unloaded");
  Check(toolbar.LayoutBuildCount>beforeDirect&&toolbar.AppliedLayout.StartsWith("imagegen:"),"direct apply updates the reordered layout without timer or Loaded events");
  toolbar.RaiseEvent(new RoutedEventArgs(FrameworkElement.LoadedEvent));
  int previousBuilds=toolbar.LayoutBuildCount;
  File.WriteAllText(ToolbarLayout.PreferencePath,new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(ToolbarLayout.Defaults().Reverse().ToArray()));
  await System.Threading.Tasks.Task.Delay(2300);
  Check(toolbar.LayoutBuildCount>previousBuilds,"external configuration write refreshes without a shared static event");
  var final=ToolbarLayout.Defaults();foreach(var item in final)item.collapsed=new[]{"export","unify","black"}.Contains(item.id);ToolbarLayout.Save(final);toolbar.UpdateLayout();
  Save(toolbar,Path.Combine(output,"toolbar-489.png"),width,32);
  var more=(Button)((StackPanel)toolbar.Content).Children[((StackPanel)toolbar.Content).Children.Count-1];more.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
  var popup=(Popup)toolbar.GetType().GetField("overflow",BindingFlags.Instance|BindingFlags.NonPublic).GetValue(toolbar);Check(popup.IsOpen,"more menu opens in its own popup");
  Save((FrameworkElement)popup.Child,Path.Combine(output,"toolbar-menu-489.png"),200,((StackPanel)((Border)popup.Child).Child).Children.Count*30+8);
  foreach(Button option in ((StackPanel)((Border)popup.Child).Child).Children){var line=(FrameworkElement)option.Content;Check(line.TransformToAncestor(option).Transform(new Point(0,0)).X<12,"more menu content is actually left aligned");}
  ToolbarLayout.Save(ToolbarLayout.Defaults());Check(!popup.IsOpen,"configuration change closes stale popup");
  ToolbarLayout.Save(ToolbarLayout.Defaults());
  var first=(Button)((StackPanel)toolbar.Content).Children[1];var toggle=(MenuItem)first.ContextMenu.Items[0];toggle.IsChecked=true;toggle.RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
  first=(Button)((StackPanel)toolbar.Content).Children[1];var drop=(DragEventArgs)Activator.CreateInstance(typeof(DragEventArgs),BindingFlags.Instance|BindingFlags.NonPublic,null,new object[]{new DataObject("CDRTools.Button","group"),DragDropKeyStates.None,DragDropEffects.Move,first,new Point(1,1)},null);drop.RoutedEvent=DragDrop.DropEvent;first.RaiseEvent(drop);await System.Threading.Tasks.Task.Delay(100);
  Check(ToolbarLayout.Read()[0].id=="group","drag drop reorder persisted immediately");
  foreach(Button item in ((StackPanel)toolbar.Content).Children.OfType<Button>())Check(item.BorderThickness.Left==0,"buttons have no white border");
  ToolbarLayout.Save(ToolbarLayout.Defaults());
  first=(Button)((StackPanel)toolbar.Content).Children[1];((MenuItem)first.ContextMenu.Items[1]).RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));await System.Threading.Tasks.Task.Delay(100);
  Check(ToolbarLayout.Read().First(i=>i.id=="same").collapsed,"move into more persists collapsed state");
  more=(Button)((StackPanel)toolbar.Content).Children[((StackPanel)toolbar.Content).Children.Count-1];more.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));popup=(Popup)toolbar.GetType().GetField("overflow",BindingFlags.Instance|BindingFlags.NonPublic).GetValue(toolbar);
  var foldedButton=((StackPanel)((Border)popup.Child).Child).Children.OfType<Button>().First();((MenuItem)foldedButton.ContextMenu.Items[0]).RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));await System.Threading.Tasks.Task.Delay(100);
  Check(!ToolbarLayout.Read().First(i=>i.id=="same").collapsed&&ToolbarLayout.Read()[0].id=="same","move back promotes into visible toolbar area");
  Check(toolbar.ThemeApplyCount==1,"unchanged theme is not rebuilt repeatedly");result=0;
 }catch(Exception error){Console.Error.WriteLine(error);}finally{window.Close();}};app.Run(window);return result;}
}
