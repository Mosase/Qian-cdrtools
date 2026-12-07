$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot
Push-Location $projectRoot
try {
 $compiler='C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
 & $compiler /nologo /target:exe /main:RealTextReplacement /link:native\lib\VGCore.Interop.dll /r:Microsoft.CSharp.dll /r:System.Web.Extensions.dll /out:tests\artifacts\RealTextReplacement.exe tests\RealTextReplacement.cs native\Bridge.cs
 if($LASTEXITCODE -ne 0){throw 'Text replacement test compile failed'}
 & .\tests\artifacts\RealTextReplacement.exe
 if($LASTEXITCODE -ne 0){throw 'Text replacement test failed'}
} finally {Pop-Location}
