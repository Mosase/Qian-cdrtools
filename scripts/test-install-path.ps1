$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot
$frameworkRoot='C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$testExe=Join-Path $projectRoot 'tests\artifacts\InstallPathRegression.exe'
& "$frameworkRoot\csc.exe" /nologo /target:exe /main:InstallPathRegression /r:System.Web.Extensions.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll /r:"$frameworkRoot\WPF\PresentationFramework.dll" /r:"$frameworkRoot\WPF\PresentationCore.dll" /r:"$frameworkRoot\WPF\WindowsBase.dll" /r:System.Xaml.dll /out:"$testExe" "$projectRoot\native\Installer.cs" "$projectRoot\tests\InstallPathRegression.cs"
if($LASTEXITCODE -ne 0){throw 'Path regression compile failed'}
& $testExe $projectRoot
if($LASTEXITCODE -ne 0){throw 'Path regression failed'}
