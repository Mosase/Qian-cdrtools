param([string]$Click='')
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$process=Get-Process CorelDRW -ErrorAction Stop | Select-Object -First 1
$root=[System.Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle)
$condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button)
$items=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)
foreach($item in $items){$name=$item.Current.Name;if(!$name){$texts=$item.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition);$name=(@($texts | ForEach-Object {$_.Current.Name}) -join ' ').Trim()};if($Click -and ($name -eq $Click -or $name.EndsWith(' '+$Click))){$pattern=$item.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern);$pattern.Invoke();Write-Output "CLICK $name";return};if(!$Click){Write-Output "$name | $($item.Current.AutomationId)"}}
if($Click){throw "Button not found: $Click"}
