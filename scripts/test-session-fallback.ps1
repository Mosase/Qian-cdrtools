$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot
$frameworkRoot='C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$testOutput=Join-Path $projectRoot 'tests\artifacts'
[void](New-Item -ItemType Directory -Path $testOutput -Force)
# P1-1 回归：不依赖真实 CDR/COM，直接反射调用 PluginSession.Dispatch，验证 windowKey
# 查不到对应 view 时的会话归属白名单——只有只读命令允许借用同进程内其他 view 的会话，
# 会改动 view 状态的命令必须直接失败，绝不能污染另一个仍然打开着的窗口。
& "$frameworkRoot\csc.exe" /nologo /target:exe /out:"$testOutput\OwnedSessionFallback.exe" "$projectRoot\tests\OwnedSessionFallback.cs"
if($LASTEXITCODE -ne 0){throw 'OwnedSessionFallback compilation failed'}
$dll=Join-Path $projectRoot 'native\bin\CdrTools.Docker.dll'
if(-not (Test-Path $dll)){throw "CdrTools.Docker.dll not found at $dll — run npm run native first"}
& "$testOutput\OwnedSessionFallback.exe" $dll
if($LASTEXITCODE -ne 0){throw 'Session fallback regression test failed'}
