$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot
Push-Location $projectRoot
try {
 $fx='C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
 & "$fx\csc.exe" /nologo /target:exe /main:RealNativeDimensions /link:native\lib\VGCore.Interop.dll /r:Microsoft.CSharp.dll /r:System.Web.Extensions.dll /out:tests\artifacts\RealNativeDimensions.exe tests\RealNativeDimensions.cs native\Bridge.cs
 if($LASTEXITCODE -ne 0){throw 'Native dimensions test compile failed'}
 & .\tests\artifacts\RealNativeDimensions.exe tests\artifacts\native-dimensions
 if($LASTEXITCODE -ne 0){throw 'Native dimensions test failed'}
 & "$fx\csc.exe" /nologo /target:exe /r:native\bin\CdrTools.Docker.dll /r:System.Web.Extensions.dll /r:"$fx\WPF\PresentationFramework.dll" /r:"$fx\WPF\PresentationCore.dll" /r:"$fx\WPF\WindowsBase.dll" /r:System.Xaml.dll /out:native\bin\ToolbarRepair489.exe tests\ToolbarRepair489.cs
 if($LASTEXITCODE -ne 0){throw 'Toolbar test compile failed'}
 & .\native\bin\ToolbarRepair489.exe tests\artifacts\toolbar-optimization
 if($LASTEXITCODE -ne 0){throw 'Toolbar test failed'}
} finally {Pop-Location}
