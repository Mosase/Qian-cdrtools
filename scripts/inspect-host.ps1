$ErrorActionPreference='Stop'
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class HostWindowInspection {
 public delegate bool Callback(IntPtr hwnd,IntPtr arg);
 [DllImport("user32.dll")]public static extern bool EnumWindows(Callback callback,IntPtr arg);
 [DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]public static extern int GetWindowText(IntPtr hwnd,StringBuilder text,int count);
 [DllImport("user32.dll")]public static extern bool IsWindowVisible(IntPtr hwnd);
 [DllImport("user32.dll")]public static extern IntPtr GetWindow(IntPtr hwnd,uint cmd);
 public static void Inspect(uint target){EnumWindows((hwnd,arg)=>{uint pid;GetWindowThreadProcessId(hwnd,out pid);if(pid==target){var s=new StringBuilder(512);GetWindowText(hwnd,s,512);Console.WriteLine("handle={0} visible={1} owner={2} title={3}",hwnd,IsWindowVisible(hwnd),GetWindow(hwnd,4),s);}return true;},IntPtr.Zero);}
}
'@
Get-Process CorelDRW -ErrorAction Stop | ForEach-Object { [HostWindowInspection]::Inspect($_.Id) }
