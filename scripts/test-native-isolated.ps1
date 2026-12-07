# 原生隔离检查：用测试替身直接驱动 native/Bridge.cs，不需要真实 CorelDRAW，也不会碰
# 任何真实文档。覆盖批量替换（TextReplacement499）和文字遍历/定位（TextTraversal）。
# 后者除了结果正确性，还统计 COM 属性读取次数——那两段跑在 CDR 的 UI 线程上，多读一遍
# 就是每个对象多一次跨套间往返。
$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot
Push-Location $projectRoot
try {
 $compiler='C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
 [void](New-Item -ItemType Directory -Force tests\artifacts)
 $suites=@(
  @{Name='TextReplacement499'; Source='tests\TextReplacement499.cs'},
  @{Name='TextTraversal';      Source='tests\TextTraversal.cs'}
 )
 foreach($suite in $suites){
  $exe="tests\artifacts\$($suite.Name).exe"
  & $compiler /nologo /target:exe /main:$($suite.Name) /link:native\lib\VGCore.Interop.dll /r:Microsoft.CSharp.dll /r:System.Web.Extensions.dll /out:$exe $suite.Source native\Bridge.cs
  if($LASTEXITCODE -ne 0){throw "$($suite.Name) 编译失败"}
  & ".\$exe"
  if($LASTEXITCODE -ne 0){throw "$($suite.Name) 检查失败"}
 }
 Write-Host 'ISOLATED NATIVE SUITES PASSED'
} finally {Pop-Location}
