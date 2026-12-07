$ErrorActionPreference='Stop'
& "$PSScriptRoot\inspect-corel-ui.ps1" -Click '群组'
& "$PSScriptRoot\capture-feature.ps1"
$process=Get-Process CorelDRW | Select-Object -First 1
$handle=[FeatureProbe]::Find($process.Id)
$root=[Windows.Automation.AutomationElement]::FromHandle($handle)
$transform=$root.GetCurrentPattern([Windows.Automation.TransformPattern]::Pattern)
$transform.Resize(430,420)
Start-Sleep -Milliseconds 800
$root.GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern).Close()
& "$PSScriptRoot\inspect-corel-ui.ps1" -Click '群组'
Start-Sleep -Milliseconds 800
$rect=[FeatureProbe+Rect]::new();[void][FeatureProbe]::GetWindowRect($handle,[ref]$rect)
if([Math]::Abs(($rect.Right-$rect.Left)-430) -gt 2 -or [Math]::Abs(($rect.Bottom-$rect.Top)-420) -gt 2){throw 'Feature size did not survive close/reopen'}
Write-Output 'PASS real Corel popup retains 430 x 420 after close and toolbar reopen'
