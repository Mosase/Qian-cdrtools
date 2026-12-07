using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

// 第七轮 H5：独立进程看门狗。
//
// 已有的 worker 线程看门狗（electron/plugin/stall-watchdog-worker.js）能测出"主线程被
// 同步调用占住"，但它有三种天生测不到的情况——因为它和主线程在同一个进程里，一起被冻：
//   · 整个进程被挂起（杀软沙箱、手动 suspend、调试器附加）
//   · 整台机器休眠 / 新式待机
//   · 主进程直接崩溃
// 而且无论 JS 侧插多少探针，都只能覆盖"我们想到的地方"。进程外抓一份 minidump，
// 主线程的**原生**调用栈直接写在里面：卡在 SendMessageW 等谁的窗口、卡在哪个
// NtWriteFile、还是在 V8 里跑正则——一次现场就能定案。
//
// 用法：CdrTools.Watchdog.exe --pid=<主进程> --beat=<心跳文件> --dump=<输出目录>
//                            [--timeout=20000] [--poll=1000]
// 心跳文件由 worker 线程写，内容是"主线程最后一次心跳距今多少毫秒"。
//   · 主线程卡住   → 文件还在被写，但里面的值越来越大
//   · 进程被挂起   → 文件的 mtime 也不再变
// 两种都算停顿。目标进程消失就退出，绝不留守。
static class Watchdog {
 [DllImport("dbghelp.dll", SetLastError = true)]
 static extern bool MiniDumpWriteDump(IntPtr process, uint pid, IntPtr file, int type, IntPtr exception, IntPtr userStream, IntPtr callback);
 [DllImport("kernel32.dll", SetLastError = true)]
 static extern IntPtr OpenProcess(int access, bool inherit, int pid);
 [DllImport("kernel32.dll", SetLastError = true)]
 static extern bool CloseHandle(IntPtr handle);

 const int PROCESS_QUERY_INFORMATION = 0x0400, PROCESS_VM_READ = 0x0010;
 // MiniDumpNormal(0) 就带全部线程的调用栈；加 ThreadInfo 便于对上线程号。
 // 不取 FullMemory：那会几百 MB，而我们要的是栈，不是堆。
 const int MiniDumpNormal = 0x0000, MiniDumpWithThreadInfo = 0x1000;

 static string Arg(string[] args, string name, string fallback) {
  foreach (string a in args) if (a.StartsWith("--" + name + "=", StringComparison.Ordinal)) return a.Substring(name.Length + 3);
  return fallback;
 }

 static void Log(string dumpDir, string line) {
  try { File.AppendAllText(Path.Combine(dumpDir, "watchdog.log"), DateTime.UtcNow.ToString("o") + " | " + line + Environment.NewLine); } catch { }
 }

 // Electron 主进程的一份 dump 是几 MB 起步，攒久了会把用户的 AppData 撑起来。
 // 写新的之前先把旧的裁到只剩最近几份——留几份是为了能对比"每次卡的是不是同一处"。
 const int KeepDumps = 5;
 static void TrimDumps(string dumpDir) {
  try {
   var files = new DirectoryInfo(dumpDir).GetFiles("cdr-plugin-*.dmp");
   Array.Sort(files, (a, b) => b.LastWriteTimeUtc.CompareTo(a.LastWriteTimeUtc));
   for (int i = KeepDumps - 1; i < files.Length; i++) try { files[i].Delete(); } catch { }
  } catch { }
 }

 static bool WriteDump(int pid, string dumpDir, out string path) {
  TrimDumps(dumpDir);
  path = Path.Combine(dumpDir, "cdr-plugin-" + pid + "-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".dmp");
  IntPtr handle = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, false, pid);
  if (handle == IntPtr.Zero) return false;
  try {
   using (var stream = new FileStream(path, FileMode.Create, FileAccess.Write))
    return MiniDumpWriteDump(handle, (uint)pid, stream.SafeFileHandle.DangerousGetHandle(), MiniDumpNormal | MiniDumpWithThreadInfo, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
  } catch { return false; } finally { CloseHandle(handle); }
 }

 static int Main(string[] args) {
  int pid; if (!int.TryParse(Arg(args, "pid", ""), out pid)) return 2;
  string beatFile = Arg(args, "beat", ""), dumpDir = Arg(args, "dump", "");
  if (beatFile == "" || dumpDir == "") return 2;
  int timeoutMs = int.Parse(Arg(args, "timeout", "20000"), CultureInfo.InvariantCulture);
  int pollMs = int.Parse(Arg(args, "poll", "1000"), CultureInfo.InvariantCulture);
  try { Directory.CreateDirectory(dumpDir); } catch { }

  Process target;
  try { target = Process.GetProcessById(pid); } catch { return 0; }   // 已经没了，不用守
  Log(dumpDir, "独立看门狗已启动 | 目标 pid=" + pid + " | 阈值 " + timeoutMs + "ms | 心跳文件 " + beatFile);

  bool dumped = false;
  while (true) {
   Thread.Sleep(pollMs);
   try { if (target.HasExited) { Log(dumpDir, "目标进程已退出，看门狗结束"); return 0; } } catch { return 0; }

   long lateMs = -1; bool fileStale = false;
   try {
    var info = new FileInfo(beatFile);
    if (!info.Exists) continue;                 // 还没写出来，再等等
    // 文件自身多久没被动过 = 进程整体是不是还在跑（挂起 / 休眠时这个会涨）。
    double sinceWrite = (DateTime.UtcNow - info.LastWriteTimeUtc).TotalMilliseconds;
    fileStale = sinceWrite > timeoutMs;
    long parsed;
    if (long.TryParse(File.ReadAllText(beatFile).Trim(), out parsed)) lateMs = parsed;
   } catch { continue; }                        // 正在被写、读不到，下一拍再说

   bool stalled = fileStale || lateMs >= timeoutMs;
   if (!stalled) { dumped = false; continue; }  // 恢复了，允许下次再抓
   if (dumped) continue;                        // 一次停顿只抓一份

   dumped = true;
   string path;
   bool ok = WriteDump(pid, dumpDir, out path);
   Log(dumpDir, (ok ? "已抓取 minidump" : "抓取 minidump 失败")
    + " | 主线程晚了 " + lateMs + "ms"
    + " | 心跳文件停更=" + fileStale + "（停更说明整个进程被挂起或机器睡了，不只是主线程卡住）"
    + (ok ? " | " + path : " | Win32 错误 " + Marshal.GetLastWin32Error()));
  }
 }
}
