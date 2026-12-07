$ErrorActionPreference='Stop'
if(!(Get-Process CorelDRW -ErrorAction SilentlyContinue)){return}
$corel=[Activator]::CreateInstance([Type]::GetTypeFromProgID('CorelDRAW.Application.27'))
if($corel.Documents.Count -ne 0){throw 'CDR contains open documents; refusing to close'}
$corel.Quit()
Write-Output 'Closed empty Corel test session; no user document touched'
