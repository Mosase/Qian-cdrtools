param([string]$Installer)
$ErrorActionPreference='Stop'
if(Get-Process CorelDRW -ErrorAction SilentlyContinue){throw 'CDR is running; no update performed'}
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$assembly=[Reflection.Assembly]::LoadFile([IO.Path]::GetFullPath($Installer))
$engine=$assembly.GetType('CdrTools.Setup.InstallEngine')
$versions=$engine.GetMethod('Discover').Invoke($null,@())
$version=@($versions | Where-Object {$_.Major -eq 27})
if($version.Count -ne 1){throw 'Expected exactly one CorelDRAW 2026 installation'}
$payload=[Func[IO.Stream]]{$assembly.GetManifestResourceStream('plugin-payload.zip')}
$engine.GetMethod('Change').Invoke($null,@($version[0].PSObject.BaseObject,$false,$payload))
