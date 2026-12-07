using System;
using System.IO;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using CdrTools;
// P2-8 回归：把 14 个功能全部放进"主栏"（visible=true, collapsed=false），断言渲染出
// 的顶部工具栏里没有任何一个被自动折叠进"更多"——之前 Width 被写死 800px，量完 14
// 个按钮必然有约 3 个溢出，无论用户在设置页怎么选都会被强制塞进"更多"。
// 直接与 native/*.cs 源码一起编译（不引用已构建的 CdrTools.Docker.dll），所以这里可以
// 正常引用 public 的 ToolbarUI/ToolbarLayout/ToolbarItem 类型，不需要反射。
public class FakeCorelApplication { public int VersionMajor { get { return 27; } } }
class ToolbarWidthFix {
  static void Check(bool ok, string msg) { if (!ok) throw new Exception("FAIL: " + msg); Console.WriteLine("PASS " + msg); }
  [STAThread] static int Main() {
    var app = new Application();
    string root = Path.Combine(Path.GetTempPath(), "cdr-toolbar-width-" + Guid.NewGuid().ToString("N"));
    Directory.CreateDirectory(root);
    ToolbarLayout.PreferencePath = Path.Combine(root, "toolbar.json");
    try {
      Check(ToolbarLayout.Ids.Length == 14, "14 features defined, got " + ToolbarLayout.Ids.Length);
      // 全部塞进主栏：visible=true, collapsed=false.
      var items = ToolbarLayout.Ids.Select(id => new ToolbarItem { id = id, visible = true, collapsed = false }).ToArray();
      ToolbarLayout.Save(items);

      var toolbar = (FrameworkElement)new ToolbarUI(new FakeCorelApplication());
      var row = (StackPanel)((UserControl)toolbar).Content;
      toolbar.Measure(new Size(double.PositiveInfinity, 36));
      toolbar.Arrange(new Rect(0, 0, toolbar.DesiredSize.Width, 36));
      toolbar.UpdateLayout();

      bool hasMore = row.Children.OfType<Button>().Any(b => {
        var sp = b.Content as StackPanel;
        if (sp == null || sp.Children.Count <= 1) return false;
        var tb = sp.Children[1] as TextBlock;
        return tb != null && tb.Text == "更多";
      });
      Check(!hasMore, "更多 button must not exist when all 14 items fit (even icon-only) inside the fixed Width");
      // 千 badge + 14 个功能按钮，缺一不可——不能有任何一个被悄悄丢掉。
      Check(row.Children.Count == 15, "expected 1 badge + 14 feature buttons in the row, got " + row.Children.Count);
      Console.WriteLine("Toolbar width: " + toolbar.DesiredSize.Width);

      // 反馈回归：Width 曾经只按"全部 14 项图标模式"的预算来定，导致哪怕只有少数几项
      // 显示在主栏，全标签模式的预算测试也几乎总是失败——用户设置了"带文字和图标"却
      // 始终只看到纯图标。这里模拟一个更贴近真实使用的场景（6 项），断言按钮渲染的是
      // 图标+文字（StackPanel 两个子元素），而不是退化成纯图标（单一子元素）。
      var fewIds = ToolbarLayout.Ids.Take(6).ToArray();
      var fewItems = ToolbarLayout.Ids.Select(id => new ToolbarItem { id = id, visible = fewIds.Contains(id), collapsed = false }).ToArray();
      ToolbarLayout.Save(fewItems);
      var toolbar2 = (FrameworkElement)new ToolbarUI(new FakeCorelApplication());
      var row2 = (StackPanel)((UserControl)toolbar2).Content;
      toolbar2.Measure(new Size(double.PositiveInfinity, 36));
      toolbar2.Arrange(new Rect(0, 0, toolbar2.DesiredSize.Width, 36));
      toolbar2.UpdateLayout();
      var buttons2 = row2.Children.OfType<Button>().ToList();
      // 第一个永远是"千"徽标（Content 是纯字符串），之后才是功能按钮；6 项都可见、都不
      // 折叠，所以正好是 1 + 6，不应该出现"更多"。
      Check(buttons2.Count == 7, "expected 1 badge + 6 feature buttons, got " + buttons2.Count);
      var featureButtons = buttons2.Skip(1).ToList();
      // 全标签按钮的 Content 是 StackPanel（图标+文字）；MakeIconOnly 直接把图标/字形当
      // Content，不是 StackPanel——用这个区分两种渲染模式。
      bool anyIconOnly = featureButtons.Any(b => !(b.Content is StackPanel));
      Check(!anyIconOnly, "with only 6 items in 主栏, buttons must render icon+label, not fall back to icon-only");
      return 0;
    } catch (Exception error) {
      Console.Error.WriteLine(error);
      return 1;
    } finally {
      try { Directory.Delete(root, true); } catch { }
    }
  }
}
