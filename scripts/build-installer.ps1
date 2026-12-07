param([switch]$ReusePayload,[string]$OutputName='CDR插件安装器.exe',[string]$PayloadDirectory='build\payload',[string]$PayloadZip='build\plugin-payload.zip')
$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot
$frameworkRoot='C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$releaseRoot=Join-Path $projectRoot 'release'
[void](New-Item -ItemType Directory -Path $releaseRoot -Force)
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zipPath=Join-Path $projectRoot $PayloadZip
if($ReusePayload){if(!(Test-Path -LiteralPath $zipPath)){throw 'Missing payload ZIP'}}else{
 if(Test-Path -LiteralPath $zipPath){throw '安装负载 ZIP 已存在；请检查旧构建后再构建'}
 [IO.Compression.ZipFile]::CreateFromDirectory((Join-Path $projectRoot $PayloadDirectory),$zipPath,[IO.Compression.CompressionLevel]::Optimal,$false)
}
if([IO.Path]::GetFileName($OutputName) -ne $OutputName -or !($OutputName.EndsWith('.exe'))){throw 'OutputName must be an EXE filename'}
$outputExe=Join-Path $releaseRoot $OutputName
if(Test-Path -LiteralPath $outputExe){throw 'Output already exists; choose a new release name'}
& "$frameworkRoot\csc.exe" /nologo /target:winexe /platform:anycpu /r:System.Web.Extensions.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll /r:"$frameworkRoot\WPF\PresentationFramework.dll" /r:"$frameworkRoot\WPF\PresentationCore.dll" /r:"$frameworkRoot\WPF\WindowsBase.dll" /r:System.Xaml.dll /win32icon:"$projectRoot\1.ico" "/resource:$zipPath,plugin-payload.zip" /out:"$outputExe" "$projectRoot\native\Installer.cs"
if($LASTEXITCODE -ne 0){throw '安装器编译失败'}
Get-Item -LiteralPath $outputExe | Select-Object FullName,Length
