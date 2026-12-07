param([string]$Output,[switch]$ListText)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;using System.Text;using System.Runtime.InteropServices;
public class FeatureProbe {
 public delegate bool Callback(IntPtr hwnd,IntPtr arg);
 [StructLayout(LayoutKind.Sequential)]public struct Rect {public int Left,Top,Right,Bottom;}
 [DllImport("user32.dll")]public static extern bool EnumWindows(Callback cb,IntPtr arg);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]public static extern int GetWindowText(IntPtr hwnd,StringBuilder text,int n);
 [DllImport("user32.dll")]public static extern bool GetWindowRect(IntPtr hwnd,out Rect rect);
 [DllImport("user32.dll")]public static extern bool IsWindowVisible(IntPtr hwnd);
 [DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
 public static IntPtr Find(uint process){IntPtr found=IntPtr.Zero;EnumWindows((hwnd,arg)=>{uint pid;GetWindowThreadProcessId(hwnd,out pid);var text=new StringBuilder(256);GetWindowText(hwnd,text,256);if(pid==process&&IsWindowVisible(hwnd)&&text.ToString().StartsWith("千 · ")){found=hwnd;return false;}return true;},IntPtr.Zero);return found;}
}
'@
$process=Get-Process CorelDRW | Select-Object -First 1
$handle=[FeatureProbe]::Find($process.Id)
if($handle -eq [IntPtr]::Zero){throw 'No visible feature window'}
$rect=[FeatureProbe+Rect]::new();[void][FeatureProbe]::GetWindowRect($handle,[ref]$rect)
if($Output){$bitmap=[Drawing.Bitmap]::new($rect.Right-$rect.Left,$rect.Bottom-$rect.Top);$graphics=[Drawing.Graphics]::FromImage($bitmap);try{$graphics.CopyFromScreen($rect.Left,$rect.Top,0,0,$bitmap.Size);$bitmap.Save([IO.Path]::GetFullPath($Output),[Drawing.Imaging.ImageFormat]::Png)}finally{$graphics.Dispose();$bitmap.Dispose()};Write-Output "CAPTURE $Output"}
Write-Output "FEATURE $handle $($rect.Right-$rect.Left)x$($rect.Bottom-$rect.Top)"
if($ListText){$root=[Windows.Automation.AutomationElement]::FromHandle($handle);$items=$root.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition);$items | ForEach-Object {$_.Current.Name} | Where-Object {$_} | Select-Object -First 60}
