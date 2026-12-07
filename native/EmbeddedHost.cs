using System;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
namespace CdrTools {
 public class EmbeddedHost : HwndHost {
  IntPtr holder,child;int lastWidth=-1,lastHeight=-1;
  [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern IntPtr CreateWindowEx(int ex,string cls,string text,int style,int x,int y,int w,int h,IntPtr parent,IntPtr menu,IntPtr instance,IntPtr param);
  [DllImport("user32.dll")]static extern bool DestroyWindow(IntPtr hwnd);
  [DllImport("user32.dll",SetLastError=true)]static extern IntPtr SetParent(IntPtr hwnd,IntPtr parent);
  [DllImport("user32.dll")]public static extern IntPtr GetParent(IntPtr hwnd);
  [DllImport("user32.dll")]static extern int GetWindowLong(IntPtr hwnd,int index);
  [DllImport("user32.dll")]static extern int SetWindowLong(IntPtr hwnd,int index,int value);
  [DllImport("user32.dll")]static extern bool MoveWindow(IntPtr hwnd,int x,int y,int width,int height,bool repaint);
  [DllImport("user32.dll")]static extern bool ShowWindow(IntPtr hwnd,int command);
  [DllImport("user32.dll")]static extern bool GetClientRect(IntPtr hwnd,out RectNative rect);
  [StructLayout(LayoutKind.Sequential)]struct RectNative {public int Left,Top,Right,Bottom;}
  protected override HandleRef BuildWindowCore(HandleRef parent) {
   holder=CreateWindowEx(0,"static","CDR Tools Embedded View",0x40000000|0x10000000|0x02000000,0,0,100,100,parent.Handle,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);
   if(holder==IntPtr.Zero)throw new InvalidOperationException("无法建立 CDR 内嵌功能区域");
   return new HandleRef(this,holder);
  }
  public void Attach(IntPtr hwnd) {
   if(holder==IntPtr.Zero)throw new InvalidOperationException("CDR 功能区域尚未就绪，请重试");
   if(child==hwnd&&GetParent(hwnd)==holder){ResizeChild();ShowWindow(child,5);return;}
   // Real child window, not an owned standalone top-level window.
   int style=GetWindowLong(hwnd,-16);SetWindowLong(hwnd,-16,(style&~unchecked((int)0x80000000)&~0x00C00000&~0x00040000)|0x40000000);
   SetParent(hwnd,holder);
   if(GetParent(hwnd)!=holder)throw new InvalidOperationException("嵌入 CDR 失败（请检查 DPI 和进程权限），未打开独立界面");
   child=hwnd;lastWidth=-1;lastHeight=-1;ResizeChild();ShowWindow(child,5);
  }
  public void ResizeChild() {RectNative rect,current;if(child!=IntPtr.Zero&&GetClientRect(holder,out rect)){int width=Math.Max(1,rect.Right),height=Math.Max(1,rect.Bottom);if(width==lastWidth&&height==lastHeight&&GetClientRect(child,out current)&&current.Right==width&&current.Bottom==height)return;lastWidth=width;lastHeight=height;MoveWindow(child,0,0,width,height,true);}}
  protected override void OnWindowPositionChanged(Rect bounds){base.OnWindowPositionChanged(bounds);ResizeChild();}
  protected override void DestroyWindowCore(HandleRef hwnd){if(child!=IntPtr.Zero){ShowWindow(child,0);SetParent(child,IntPtr.Zero);}DestroyWindow(hwnd.Handle);holder=IntPtr.Zero;}
 }
}
