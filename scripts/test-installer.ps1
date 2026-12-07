$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot
$frameworkRoot='C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$testOutput=Join-Path $projectRoot 'tests\artifacts'
[void](New-Item -ItemType Directory -Path $testOutput -Force)
& "$frameworkRoot\csc.exe" /nologo /target:exe /main:InstallerTests /r:System.Web.Extensions.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll /r:"$frameworkRoot\WPF\PresentationFramework.dll" /r:"$frameworkRoot\WPF\PresentationCore.dll" /r:"$frameworkRoot\WPF\WindowsBase.dll" /r:System.Xaml.dll /out:"$testOutput\InstallerTests.exe" "$projectRoot\native\Installer.cs" "$projectRoot\tests\InstallerTests.cs"
if($LASTEXITCODE -ne 0){throw '安装器测试编译失败'}
& "$testOutput\InstallerTests.exe" "$testOutput\installer.png"
if($LASTEXITCODE -ne 0){throw '安装器测试失败'}
