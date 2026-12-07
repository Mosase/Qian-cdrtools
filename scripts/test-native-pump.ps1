$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot
$frameworkRoot='C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$testOutput=Join-Path $projectRoot 'tests\artifacts'
& "$frameworkRoot\csc.exe" /nologo /target:exe /r:"$frameworkRoot\WPF\PresentationFramework.dll" /r:"$frameworkRoot\WPF\PresentationCore.dll" /r:"$frameworkRoot\WPF\WindowsBase.dll" /r:"$frameworkRoot\WPF\WindowsFormsIntegration.dll" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Xaml.dll /out:"$testOutput\NativeMessagePumpHarness.exe" "$projectRoot\tests\NativeMessagePumpHarness.cs"
if($LASTEXITCODE -ne 0){throw 'Native host harness compile failed'}
& "$testOutput\NativeMessagePumpHarness.exe" "$projectRoot\build\payload\CdrTools.Docker.dll" "$testOutput\native-runtime-pid.txt"
if($LASTEXITCODE -ne 0){throw 'Native host test failed'}
Start-Sleep -Seconds 5
$runtimeProcessId=[int](Get-Content -LiteralPath "$testOutput\native-runtime-pid.txt")
if(Get-Process -Id $runtimeProcessId -ErrorAction SilentlyContinue){throw 'Runtime did not exit with native host'}
Write-Output 'PASS runtime exits with native host'
