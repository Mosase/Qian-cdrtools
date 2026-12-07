$ErrorActionPreference = 'Stop'
$nativeRoot = $PSScriptRoot
$interop = Join-Path $nativeRoot 'lib\VGCore.Interop.dll'
if (!(Test-Path -LiteralPath $interop -PathType Leaf)) {
 throw '缺少 native/lib/VGCore.Interop.dll。请按 README 的构建说明提供本地 CorelDRAW 2026 Interop 程序集。'
}
$outputRoot = Join-Path $nativeRoot 'bin'
[void](New-Item -ItemType Directory -Path $outputRoot -Force)
$frameworkRoot = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$compiler = Join-Path $frameworkRoot 'csc.exe'
& $compiler /nologo /target:exe /platform:anycpu /link:"$interop" /r:Microsoft.CSharp.dll /r:System.Web.Extensions.dll /out:"$outputRoot\CdrTools.Bridge.exe" "$nativeRoot\Bridge.cs"
if ($LASTEXITCODE -ne 0) { throw 'Bridge 编译失败' }
# 第七轮 H5：独立进程看门狗。进程外抓 minidump——worker 线程那个和主线程同生共死，
# 整进程被挂起 / 机器休眠 / 主进程崩溃这三种情况它都测不到。
& $compiler /nologo /target:exe /platform:anycpu /out:"$outputRoot\CdrTools.Watchdog.exe" "$nativeRoot\Watchdog.cs"
if ($LASTEXITCODE -ne 0) { throw 'Watchdog 编译失败' }
if (Test-Path -LiteralPath "$nativeRoot\Docker.cs") {
 & $compiler /nologo /target:library /platform:anycpu /link:"$interop" /r:Microsoft.CSharp.dll /r:System.Web.Extensions.dll /r:"$frameworkRoot\WPF\PresentationFramework.dll" /r:"$frameworkRoot\WPF\PresentationCore.dll" /r:"$frameworkRoot\WPF\WindowsBase.dll" /r:"$frameworkRoot\System.Xaml.dll" /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll /out:"$outputRoot\CdrTools.Docker.dll" "$nativeRoot\Docker.cs" "$nativeRoot\FeatureWindow.cs" "$nativeRoot\ToolbarLayout.cs" "$nativeRoot\EmbeddedHost.cs" "$nativeRoot\Bridge.cs"
 if ($LASTEXITCODE -ne 0) { throw 'Docker 编译失败' }
}
