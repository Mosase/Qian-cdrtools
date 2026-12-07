$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot
$frameworkRoot='C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$testOutput=Join-Path $projectRoot 'tests\artifacts'
[void](New-Item -ItemType Directory -Path $testOutput -Force)
# P1-2 回归：不依赖真实 CDR/COM，反射调用 Bridge.DetectTilt，验证段数上限、短路、
# 缓存三条优化确实生效。与 Bridge.cs 源码一起编译（而不是引用已构建的
# CdrTools.Docker.dll），因为后者混入了 Docker.cs 的 WPF 类型，独立加载会失败。
& "$frameworkRoot\csc.exe" /nologo /target:exe /platform:anycpu /main:TiltPerformance /link:"$projectRoot\native\lib\VGCore.Interop.dll" /r:Microsoft.CSharp.dll /r:System.Web.Extensions.dll /out:"$testOutput\TiltPerformance.exe" "$projectRoot\tests\TiltPerformance.cs" "$projectRoot\native\Bridge.cs"
if($LASTEXITCODE -ne 0){throw 'TiltPerformance compilation failed'}
& "$testOutput\TiltPerformance.exe"
if($LASTEXITCODE -ne 0){throw 'Tilt performance regression test failed'}
