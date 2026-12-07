$ErrorActionPreference='Stop'
# 第六轮 Y0：卡死复现台架。假 CDR 宿主的 UI 线程停止泵消息，测量插件被拖住多久。
# 用法: npm run test:freeze  [阻塞秒数，默认 30]
$projectRoot=Split-Path $PSScriptRoot
$frameworkRoot='C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$testOutput=Join-Path $projectRoot 'tests\artifacts'
$blockSeconds=if($args.Count -ge 1){$args[0]}else{30}
[void](New-Item -ItemType Directory -Path $testOutput -Force)
$payload=Join-Path $projectRoot 'build\payload\CdrTools.Docker.dll'
if(-not (Test-Path -LiteralPath $payload)){throw "找不到 $payload，先跑 npm run dist 和 npm run payload"}
& "$frameworkRoot\csc.exe" /nologo /target:exe /platform:anycpu `
  /r:"$frameworkRoot\WPF\PresentationFramework.dll" /r:"$frameworkRoot\WPF\PresentationCore.dll" /r:"$frameworkRoot\WPF\WindowsBase.dll" `
  /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Management.dll /r:"$frameworkRoot\System.Xaml.dll" `
  /out:"$testOutput\FreezeHarness.exe" "$projectRoot\tests\FreezeHarness.cs"
if($LASTEXITCODE -ne 0){throw 'FreezeHarness compilation failed'}
$process=Start-Process -FilePath "$testOutput\FreezeHarness.exe" -ArgumentList @(('"'+$payload+'"'),('"'+$testOutput+'"'),$blockSeconds) -Wait -PassThru `
  -RedirectStandardOutput "$testOutput\freeze-out.txt" -RedirectStandardError "$testOutput\freeze-err.txt"
Get-Content "$testOutput\freeze-out.txt"
$errors=Get-Content "$testOutput\freeze-err.txt" -Raw
if($errors -and $errors.Trim()){Write-Output '--- stderr ---';Write-Output $errors}
# 台架跑完把残留的运行时收掉，免得下一次测量数到上一次的进程。
Get-Process -Name 'CDR Plugin Runtime' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
if($process.ExitCode -ne 0){throw 'Freeze harness failed'}
