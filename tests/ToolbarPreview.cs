using System;
using System.IO;
using System.Reflection;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
class ToolbarPreview {
 [STAThread] static void Main(string[] args){
  var app=new Application();var assembly=Assembly.LoadFrom(Path.GetFullPath(args[0]));
  var toolbar=(FrameworkElement)Activator.CreateInstance(assembly.GetType("CdrTools.ToolbarUI"),new object[]{new FakeCorelApplication()});
  var row=(System.Windows.Controls.StackPanel)((System.Windows.Controls.UserControl)toolbar).Content;
  string[] labels={"相同","群组","排版","替换","入框","标注","计算","校对","图校","OCR","生图","设置"};
  for(int i=0;i<labels.Length;i++){
   var content=(System.Windows.Controls.StackPanel)((System.Windows.Controls.Button)row.Children[i+1]).Content;
   if(((System.Windows.Controls.TextBlock)content.Children[1]).Text!=labels[i])throw new Exception("Wrong label: "+labels[i]);
   if(i<6&&!(content.Children[0] is System.Windows.Controls.Image))throw new Exception("AI icon missing: "+labels[i]);
  }
  Console.WriteLine("PASS six AI image icons, six short labels, remaining five labels unchanged");
  toolbar.Measure(new Size(Double.PositiveInfinity,36));double width=toolbar.DesiredSize.Width;toolbar.Arrange(new Rect(0,0,width,36));toolbar.UpdateLayout();
  if(width>1600||width<200)throw new Exception("Unexpected horizontal toolbar width: "+width);
  var image=new RenderTargetBitmap((int)Math.Ceiling(width),36,96,96,PixelFormats.Pbgra32);image.Render(toolbar);var png=new PngBitmapEncoder();png.Frames.Add(BitmapFrame.Create(image));using(var file=File.Create(args[1]))png.Save(file);
  Console.WriteLine("PASS horizontal native toolbar with icon: "+width+" x 36");
 }
}
