$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot
$frameworkRoot='C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$testOutput=Join-Path $projectRoot 'tests\artifacts'
& "$frameworkRoot\csc.exe" /nologo /target:exe /r:"$frameworkRoot\WPF\PresentationFramework.dll" /r:"$frameworkRoot\WPF\PresentationCore.dll" /r:"$frameworkRoot\WPF\WindowsBase.dll" /r:System.Xaml.dll /out:"$testOutput\PluginHostHarness.exe" "$projectRoot\tests\PluginHostHarness.cs"
if($LASTEXITCODE -ne 0){throw 'Host harness compile failed'}
& "$testOutput\PluginHostHarness.exe" "$projectRoot\build\payload\CdrTools.Docker.dll" "$testOutput\runtime-pid.txt"
if($LASTEXITCODE -ne 0){throw 'Host ownership test failed'}
$runtimeProcessId=[int](Get-Content -LiteralPath "$testOutput\runtime-pid.txt")
Start-Sleep -Seconds 5
if(Get-Process -Id $runtimeProcessId -ErrorAction SilentlyContinue){throw 'Plugin runtime did not exit with its host'}
Write-Output 'PASS plugin runtime exits when host closes'
