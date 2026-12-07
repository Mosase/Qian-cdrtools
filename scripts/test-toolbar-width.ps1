$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot
$frameworkRoot='C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$testOutput=Join-Path $projectRoot 'tests\artifacts'
[void](New-Item -ItemType Directory -Path $testOutput -Force)
# P2-8 回归：把 14 个功能全部放进主栏，断言渲染出的顶部工具栏不会有任何一个被自动
# 折叠进"更多"。和 Docker.cs 源码一起编译（而不是引用已构建的 CdrTools.Docker.dll），
# 因为后者独立加载会失败（同一原因见 test-tilt-performance.ps1 的注释）。
& "$frameworkRoot\csc.exe" /nologo /target:exe /platform:anycpu /main:ToolbarWidthFix `
  /link:"$projectRoot\native\lib\VGCore.Interop.dll" `
  /r:Microsoft.CSharp.dll /r:System.Web.Extensions.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll `
  /r:"$frameworkRoot\WPF\PresentationFramework.dll" /r:"$frameworkRoot\WPF\PresentationCore.dll" /r:"$frameworkRoot\WPF\WindowsBase.dll" /r:"$frameworkRoot\System.Xaml.dll" `
  /out:"$testOutput\ToolbarWidthFix.exe" `
  "$projectRoot\tests\ToolbarWidthFix.cs" "$projectRoot\native\Docker.cs" "$projectRoot\native\FeatureWindow.cs" "$projectRoot\native\ToolbarLayout.cs" "$projectRoot\native\EmbeddedHost.cs" "$projectRoot\native\Bridge.cs"
if($LASTEXITCODE -ne 0){throw 'ToolbarWidthFix compilation failed'}
& "$testOutput\ToolbarWidthFix.exe"
if($LASTEXITCODE -ne 0){throw 'Toolbar width regression test failed'}
