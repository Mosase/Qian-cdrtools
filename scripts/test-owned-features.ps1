$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot
$frameworkRoot='C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$testOutput=Join-Path $projectRoot 'tests\artifacts'
& "$frameworkRoot\csc.exe" /nologo /target:exe /r:"$frameworkRoot\WPF\PresentationFramework.dll" /r:"$frameworkRoot\WPF\PresentationCore.dll" /r:"$frameworkRoot\WPF\WindowsBase.dll" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Xaml.dll /out:"$testOutput\OwnedFeatureHarness.exe" "$projectRoot\tests\OwnedFeatureHarness.cs"
if($LASTEXITCODE -ne 0){throw 'Feature harness compilation failed'}
$process=Start-Process -FilePath "$testOutput\OwnedFeatureHarness.exe" -ArgumentList @(('"'+"$projectRoot\build\payload\CdrTools.Docker.dll"+'"'),('"'+"$testOutput\owned-pids.txt"+'"')) -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput "$testOutput\owned-result.txt" -RedirectStandardError "$testOutput\owned-errors.txt"
Get-Content "$testOutput\owned-result.txt"
Get-Content "$testOutput\owned-errors.txt"
if($process.ExitCode -ne 0){throw 'Feature integration test failed'}
Start-Sleep -Seconds 3
foreach($runtimeProcessId in Get-Content "$testOutput\owned-pids.txt"){if(Get-Process -Id ([int]$runtimeProcessId) -ErrorAction SilentlyContinue){throw 'Feature runtime did not exit with host'}}
Write-Output 'PASS all feature runtimes exit with host'
