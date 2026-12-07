using System;
using System.Collections;
using System.Diagnostics;
using System.IO;
using System.Reflection;
// P1-1 回归验证：不依赖真实 CDR/COM，只用反射直接调用 PluginSession.Dispatch，
// 验证“windowKey 查不到对应 view 时”的会话归属白名单——
// 会改动 view 状态的命令必须直接失败，绝不能借用另一个仍然打开着的窗口的会话；
// 只读命令仍然可以借用同进程内任意存活 view 的会话来证明身份。
class OwnedSessionFallback {
 static Type session;static BindingFlags flags=BindingFlags.NonPublic|BindingFlags.Static;
 static void Check(bool ok,string msg){if(!ok)throw new Exception("FAIL: "+msg);Console.WriteLine("PASS "+msg);}
 static int Main(string[] args){
  try{
   var assembly=Assembly.LoadFrom(Path.GetFullPath(args[0]));
   session=assembly.GetType("CdrTools.PluginSession");
   string token=(string)session.GetField("Token",flags).GetValue(null);
   var views=(IDictionary)session.GetField("Views",flags).GetValue(null);
   var viewType=session.GetNestedType("RuntimeView",flags);
   var process=Process.GetCurrentProcess();
   object viewA=Activator.CreateInstance(viewType);
   viewType.GetField("Key").SetValue(viewA,"A");
   viewType.GetField("Process").SetValue(viewA,process);
   viewType.GetField("Handle").SetValue(viewA,new IntPtr(1));
   viewType.GetField("Used").SetValue(viewA,12345L);
   views["A"]=viewA;
   var dispatchMethod=session.GetMethod("Dispatch",flags);
   Func<string,string> dispatch=request=>(string)dispatchMethod.Invoke(null,new object[]{request});

   // 1) 会改动 view 状态的命令：目标 windowKey 已不存在（窗口已关闭/回收）时必须
   //    直接失败，绝不允许回落到同进程里另一个仍然打开着的 view 上。
   string reqActivate="{\"command\":\"pluginActivate\",\"windowKey\":\"missing\",\"runtimePid\":"+process.Id+",\"sessionToken\":\""+token+"\"}";
   string respActivate=dispatch(reqActivate);
   Check(respActivate.Contains("\"ok\":false")&&respActivate.Contains("会话失效"),"pluginActivate 对已关闭窗口的 key 必须失败，而不是回落到另一个 view 上");
   Check((long)viewType.GetField("Used").GetValue(viewA)==12345L,"fallback 被拒绝后，其他存活 view（A）的 Used 不应被改动");

   // 2) 只读、无副作用命令：同样查不到 key，但允许借用同进程内任意存活 view 的
   //    会话来证明身份（toolbarGet 本身不使用 view，只需要会话合法）。
   string reqToolbar="{\"command\":\"toolbarGet\",\"windowKey\":\"missing\",\"runtimePid\":"+process.Id+",\"sessionToken\":\""+token+"\"}";
   string respToolbar=dispatch(reqToolbar);
   Check(respToolbar.Contains("\"ok\":true"),"toolbarGet（白名单只读命令）仍可借用同进程内任意存活 view 的会话通过身份验证");
   Check((long)viewType.GetField("Used").GetValue(viewA)==12345L,"只读 fallback 命中的仍然是同一个 A，且不应修改它的状态");

   return 0;
  }catch(Exception error){Console.Error.WriteLine(error);return 1;}
 }
}
