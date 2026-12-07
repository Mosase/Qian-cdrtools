using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
// 第六轮 Y0：可复现的卡死台架。
//
// 「卡死」这条反馈已经跨了六轮，每一轮都是"看日志 → 猜一个成因 → 改 → 等用户下次反馈"，
// 成本全花在等复现上。这个台架把它变成一条命令：假 CDR 宿主（真的加载 CdrTools.Docker.dll、
// 真的把 Electron 运行时拉起来、真的走 SetOwner 建立属窗关系）在 UI 线程上 Sleep 一段时间
// 不泵消息，然后从另一条线程测量插件到底卡了多久。
//
// 场景 A（属窗激活）：宿主 UI 线程阻塞期间，给一个已隐藏的功能窗口 PostMessage
//   WM_SHOW_FEATURE。运行时收到后会走 window-lifecycle.js 的 reveal()：show()+focus()。
//   如果这两个调用真的被 owner 线程的激活链卡住，窗口要等宿主解除阻塞之后才会可见——
//   IsWindowVisible 从外面轮询，测的就是这个。
// 场景 B（进程膨胀）：连续开 12 个功能若干轮，数运行时那一棵进程树有多少个进程。
public class FreezeTestApp { public int VersionMajor { get { return 27; } } }
class FreezeHarness {
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
 [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hwnd);
 [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, int message, IntPtr w, IntPtr l);
 [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hwnd, int msg, IntPtr w, IntPtr l);
 [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int command);
 const int WM_CLOSE = 0x10, WM_SHOW_FEATURE = 0x8001;
 // 第七轮 C7：测试专用的"把其余窗口合并进我"，只有 dock.js 在 testHooks 为真时才挂这个钩子。
 const int WM_TEST_MERGE = 0x8004;

 static Type session;
 static BindingFlags flags = BindingFlags.NonPublic | BindingFlags.Static;
 static object View(string key) { return ((IDictionary)session.GetField("Views", flags).GetValue(null))[key]; }
 static T Field<T>(object view, string key) { return (T)view.GetType().GetField(key).GetValue(view); }
 static void Open(string panel, string tool) { session.GetMethod("Open").Invoke(null, new object[] { panel, tool }); }
 static readonly List<string> report = new List<string>();
 static void Say(string line) { Console.WriteLine(line); report.Add(line); }

 static async Task<IntPtr> WaitView(string key) {
  for (int attempt = 0; attempt < 160; attempt++) {
   await Task.Delay(100);
   var view = View(key);
   if (view != null && Field<IntPtr>(view, "Handle") != IntPtr.Zero && IsWindowVisible(Field<IntPtr>(view, "Handle"))) return Field<IntPtr>(view, "Handle");
  }
  throw new Exception("功能窗口没能打开: " + key);
 }

 // 运行时那一棵进程树：Electron 的 GPU / 渲染 / 工具进程和主进程是同一个可执行文件，
 // 按镜像路径数就够了（台架环境里不会有第二个 CDR 的运行时在跑）。
 // 光有总数不够用：要知道封顶开关有没有生效，必须按 --type= 分类，所以顺带从 WMI 里
 // 把命令行读出来。
 static int RuntimeProcessCount(string executable, out long workingSetMb, out string breakdown) {
  int count = 0; long total = 0;
  var pids = new HashSet<int>();
  foreach (var process in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(executable))) {
   try { count++; total += process.WorkingSet64; pids.Add(process.Id); } catch { }
  }
  workingSetMb = total / (1024 * 1024);
  var types = new Dictionary<string, int>();
  try {
   using (var search = new System.Management.ManagementObjectSearcher("SELECT ProcessId,CommandLine FROM Win32_Process WHERE Name='" + Path.GetFileName(executable).Replace("'", "") + "'"))
   foreach (System.Management.ManagementObject row in search.Get()) {
    int pid = Convert.ToInt32(row["ProcessId"]);
    if (!pids.Contains(pid)) continue;
    string line = Convert.ToString(row["CommandLine"]) ?? "";
    int at = line.IndexOf("--type=");
    string kind = at < 0 ? "browser(主进程)" : line.Substring(at + 7).Split(' ')[0];
    types[kind] = types.ContainsKey(kind) ? types[kind] + 1 : 1;
   }
  } catch (Exception error) { types["WMI 读取失败: " + error.Message] = 0; }
  breakdown = String.Join("、", types.OrderByDescending(kv => kv.Value).Select(kv => kv.Key + " " + kv.Value).ToArray());
  return count;
 }

 static string StallLogPath() {
  return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "CDRToolsPlugin", "runtime-stall.log");
 }
 static long StallLogLength() { try { var info = new FileInfo(StallLogPath()); return info.Exists ? info.Length : 0; } catch { return 0; } }
 static string StallLogSince(long offset) {
  try {
   using (var stream = new FileStream(StallLogPath(), FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {
    if (stream.Length <= offset) return "";
    stream.Seek(offset, SeekOrigin.Begin);
    using (var reader = new StreamReader(stream)) return reader.ReadToEnd().Trim();
   }
  } catch { return ""; }
 }

 // 第七轮 F1：从管道问一次界面线程健康度。故意不经过任何 UI 线程调用。
 static string healthReply = "（没问到）";
 static int healthProbes = 0;
 static string AskHealth(){
  try{
   string token = Convert.ToString(session.GetField("Token", BindingFlags.NonPublic | BindingFlags.Static).GetValue(null));
   using(var pipe=new System.IO.Pipes.NamedPipeClientStream(".","CdrTools-"+Process.GetCurrentProcess().Id+"-state",System.IO.Pipes.PipeDirection.InOut)){
    pipe.Connect(3000);
    using(var writer=new StreamWriter(pipe,new System.Text.UTF8Encoding(false),8192,true){AutoFlush=true})
    using(var reader=new StreamReader(pipe,new System.Text.UTF8Encoding(false),false,8192,true)){
     writer.WriteLine("{\"command\":\"pluginHealth\",\"sessionToken\":\""+token+"\"}");
     var line=reader.ReadLineAsync();
     return line.Wait(5000)?line.Result:"（5 秒内没有回应 = 这条通道也被 UI 线程拖住了）";
    }
   }
  }catch(Exception error){return "（失败: "+error.GetBaseException().Message+"）";}
 }

 [STAThread] static int Main(string[] args) {
  int code = 1;
  string dll = Path.GetFullPath(args[0]);
  string outputDir = Path.GetFullPath(args[1]);
  int blockSeconds = args.Length > 2 ? int.Parse(args[2]) : 30;
  string executable = Path.Combine(Path.GetDirectoryName(dll), "Runtime", "CDR Plugin Runtime.exe");
  Directory.CreateDirectory(outputDir);
  var window = new System.Windows.Forms.Form { Text = "CDR freeze harness", Width = 900, Height = 700, Left = 40, Top = 40, ShowInTaskbar = true };
  var assembly = Assembly.LoadFrom(dll);
  session = assembly.GetType("CdrTools.PluginSession");
  window.Shown += async (s, e) => {
   try {
    ShowWindow(window.Handle, 5); await Task.Delay(300);
    session.GetMethod("Init").Invoke(null, new object[] { new FreezeTestApp(), System.Windows.Threading.Dispatcher.CurrentDispatcher });

    // ---------- 场景 A ----------
    Open("tools", "group"); IntPtr group = await WaitView("group");
    Open("tools", "layout"); IntPtr layout = await WaitView("layout");
    Open("settings", ""); IntPtr settings = await WaitView("settings");
    Say("准备完成：3 个功能窗口，全部是宿主窗口的属窗");

    // 隐藏其中一个（走 Electron 自己的隐藏路径，窗口对象还活着），一会儿要把它唤回来。
    SendMessage(group, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
    for (int i = 0; i < 40 && IsWindowVisible(group); i++) await Task.Delay(100);
    if (IsWindowVisible(group)) throw new Exception("功能窗口没有被隐藏，场景 A 无法测量");

    long logOffset = StallLogLength();
    long revealMs = -1; bool revealed = false;
    var measure = new Thread(() => {
     // 等宿主 UI 线程真的进入阻塞再动手。
     Thread.Sleep(1500);
     var watch = Stopwatch.StartNew();
     PostMessage(group, WM_SHOW_FEATURE, IntPtr.Zero, IntPtr.Zero);
     while (watch.ElapsedMilliseconds < (blockSeconds + 15) * 1000) {
      if (IsWindowVisible(group)) { revealed = true; break; }
      Thread.Sleep(20);
     }
     revealMs = watch.ElapsedMilliseconds;
     // 第七轮 F1：UI 线程正卡着，此刻问一次 pluginHealth——它在 CDR 侧由管道线程就地
     // 回答、不进 dispatcher，所以必须答得上来，而且必须报告 busy。这是 Electron 那边
     // 判断"能不能碰激活链"的新依据；答不上来或报告不忙，这条判据就是坏的。
     // 阻塞期间反复探：既验证"这条通道在 UI 线程卡着时仍然答得上来"，也验证
     // "它确实会报告 busy"。记下第一条说 busy 的回应，以及探测了几次。
     for (int probe = 0; probe < (blockSeconds + 5) * 2; probe++) {
      string reply = AskHealth();
      healthProbes++;
      if (reply.Contains("\"busy\":true")) { healthReply = reply; break; }
      healthReply = reply;
      Thread.Sleep(500);
     }
    }) { IsBackground = true };
    measure.Start();

    // 宿主的 UI 线程停止泵消息——这就是"CDR 忙 / CDR 卡"。
    var blockWatch = Stopwatch.StartNew();
    Thread.Sleep(blockSeconds * 1000);
    blockWatch.Stop();
    measure.Join(20000);

    Say("场景 A · 宿主 UI 线程阻塞 " + blockWatch.ElapsedMilliseconds + "ms");
    Say("场景 A · 唤醒隐藏窗口（reveal）耗时 " + revealMs + "ms" + (revealed ? "" : "（超时仍未可见）"));
    Say("场景 A · 判定: " + (revealed && revealMs < 2000
     ? "PASS 属窗激活没有被宿主线程拖住"
     : "FAIL 属窗激活被宿主 UI 线程反向阻塞了（用户看到的就是「点什么都没反应」）"));

    await Task.Delay(3000);   // 让运行时的心跳有机会把这次停顿写进日志
    string logged = StallLogSince(logOffset);
    Say("场景 A · UI 线程卡着时问 pluginHealth（探测 " + healthProbes + " 次）: " + healthReply);
    Say("场景 A · 判定（健康通道）: " + (healthReply.Contains("\"busy\":true")
     ? "PASS 宿主线程卡住期间，健康通道照常回答且报告 busy"
     : "FAIL 健康通道没能报出 busy —— Electron 那边就还是拿不到可靠判据"));
    Say("场景 A · runtime-stall.log 新增:\n" + (logged == "" ? "（没有新增记录）" : logged));

    // ---------- 场景 C ----------
    // 场景 A 测的是 reveal（showKey）那条路。mergeInto 是另一条：它同样在一个已注册的
    // CDR 属窗上做激活链调用，而且拖拽合并时 applyDrop 会连着调好几次。这条路只能由
    // 拖拽和右键菜单到达，所以借 dock.js 的测试钩子（WM_TEST_MERGE）在这里触发。
    // 观测点：合并会把来源那个 solo 容器 destroy 掉，它的 HWND 随之消失。
    if (Environment.GetEnvironmentVariable("CDR_TOOLS_TEST_DOCK_ENABLED") != "1") {
     Say("场景 C · SKIP 未启用 dock（设 CDR_TOOLS_TEST_DOCK_ENABLED=1 再跑；非 dock 模式下没有容器，也就没有这条路）");
    } else if (!IsWindow(layout) || !IsWindow(settings)) {
     Say("场景 C · SKIP 预备窗口已不在，无法测量");
    } else {
     long logOffsetC = StallLogLength();
     long mergeMs = -1; bool mergedOk = false;
     var mergeMeasure = new Thread(() => {
      Thread.Sleep(1500);                     // 等宿主 UI 线程真的进入阻塞
      var watch = Stopwatch.StartNew();
      PostMessage(settings, WM_TEST_MERGE, IntPtr.Zero, IntPtr.Zero);
      while (watch.ElapsedMilliseconds < (blockSeconds + 15) * 1000) {
       if (!IsWindow(layout)) { mergedOk = true; break; }
       Thread.Sleep(20);
      }
      mergeMs = watch.ElapsedMilliseconds;
     }) { IsBackground = true };
     mergeMeasure.Start();
     var blockWatchC = Stopwatch.StartNew();
     Thread.Sleep(blockSeconds * 1000);
     blockWatchC.Stop();
     mergeMeasure.Join(20000);
     Say("场景 C · 宿主 UI 线程阻塞 " + blockWatchC.ElapsedMilliseconds + "ms");
     Say("场景 C · 合并（mergeInto）耗时 " + mergeMs + "ms" + (mergedOk ? "" : "（超时仍未完成）"));
     Say("场景 C · 判定: " + (mergedOk && mergeMs < 2000
      ? "PASS 拖拽合并没有被宿主线程拖住"
      : "FAIL mergeInto 被宿主 UI 线程反向阻塞了（拖拽合并时整个插件冻住）"));
     await Task.Delay(3000);
     string loggedC = StallLogSince(logOffsetC);
     Say("场景 C · runtime-stall.log 新增:" + Environment.NewLine + (loggedC == "" ? "（没有新增记录）" : loggedC));
    }

    // ---------- 场景 D ----------
    // 场景 A/C 测的是"宿主 UI 线程完全停摆"。模态循环是另一种宿主状态，而且更常见：
    // CDR 弹了个对话框、或者用户拉开了一个菜单——那条线程**在**泵消息，只是在一个嵌套
    // 的模态循环里。理论上激活链调用这时候能被正常服务，但这是假设，没测过。
    // 真实使用中这个状态出现的频率远高于"线程整个卡死"。
    if (!IsWindow(settings)) {
     Say("场景 D · SKIP 预备窗口已不在");
    } else {
     long logOffsetD = StallLogLength();
     long revealMsD = -1; bool revealedD = false;
     SendMessage(settings, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);   // 先隐藏，一会儿唤回来
     for (int i = 0; i < 40 && IsWindowVisible(settings); i++) await Task.Delay(100);
     var modalMeasure = new Thread(() => {
      Thread.Sleep(1500);                     // 等模态框真的起来
      var watch = Stopwatch.StartNew();
      PostMessage(settings, WM_SHOW_FEATURE, IntPtr.Zero, IntPtr.Zero);
      while (watch.ElapsedMilliseconds < (blockSeconds + 15) * 1000) {
       if (IsWindowVisible(settings)) { revealedD = true; break; }
       Thread.Sleep(20);
      }
      revealMsD = watch.ElapsedMilliseconds;
     }) { IsBackground = true };
     modalMeasure.Start();
     // 宿主 UI 线程进入模态循环（在泵消息，但停在嵌套循环里），到点自己关掉。
     var modal = new System.Windows.Forms.Form { Text = "宿主模态框", Width = 320, Height = 160, StartPosition = System.Windows.Forms.FormStartPosition.CenterScreen };
     var closeTimer = new System.Windows.Forms.Timer { Interval = blockSeconds * 1000 };
     closeTimer.Tick += (ts, te) => { closeTimer.Stop(); modal.Close(); };
     modal.Shown += (ms, me) => closeTimer.Start();
     var modalWatch = Stopwatch.StartNew();
     modal.ShowDialog(window);
     modalWatch.Stop();
     modalMeasure.Join(20000);
     Say("场景 D · 宿主处于模态循环 " + modalWatch.ElapsedMilliseconds + "ms（这条线程在泵消息，只是在嵌套循环里）");
     Say("场景 D · 唤醒隐藏窗口耗时 " + revealMsD + "ms" + (revealedD ? "" : "（超时仍未可见）"));
     Say("场景 D · 判定: " + (revealedD && revealMsD < 2000
      ? "PASS 宿主开着模态框时窗口照常唤醒"
      : "FAIL 宿主的模态循环把功能窗口挡住了"));
     await Task.Delay(3000);
     string loggedD = StallLogSince(logOffsetD);
     Say("场景 D · runtime-stall.log 新增:" + Environment.NewLine + (loggedD == "" ? "（没有新增记录）" : loggedD));
    }

    // ---------- 场景 B ----------
    long baselineMb; string baselineKinds; int baseline = RuntimeProcessCount(executable, out baselineMb, out baselineKinds);
    Say("场景 B · 3 个窗口时: 运行时进程 " + baseline + " 个，合计 " + baselineMb + "MB（" + baselineKinds + "）");
    string[] everything = { "same", "group", "layout", "replace", "center", "dimensions", "unify", "black", "export", "calc", "check", "proof" };
    for (int round = 0; round < 3; round++) {
     foreach (string key in everything) {
      Open(session.GetMethod("IsTool").Invoke(null, new object[] { key }).Equals(true) ? "tools" : key,
           session.GetMethod("IsTool").Invoke(null, new object[] { key }).Equals(true) ? key : "");
      await Task.Delay(250);
     }
     await Task.Delay(1500);
     long roundMb; string roundKinds; int roundCount = RuntimeProcessCount(executable, out roundMb, out roundKinds);
     Say("场景 B · 第 " + (round + 1) + " 轮后: 功能窗口 " + ((IDictionary)session.GetField("Views", flags).GetValue(null)).Count
      + "，运行时进程 " + roundCount + " 个，合计 " + roundMb + "MB（" + roundKinds + "）");
    }
    code = 0;
   } catch (Exception error) {
    Console.Error.WriteLine(error);
    foreach (string key in new[] { "LastOpenError", "LastProtocolCommand", "LastProtocolError" })
     Console.Error.WriteLine(key + ": " + session.GetField(key).GetValue(null));
   } finally {
    try { File.WriteAllLines(Path.Combine(outputDir, "freeze-report.txt"), report.ToArray()); } catch { }
    window.Close();
   }
  };
  System.Windows.Forms.Application.Run(window);
  return code;
 }
}
