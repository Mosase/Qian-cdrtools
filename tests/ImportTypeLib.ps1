param([Parameter(Mandatory=$true)][string]$TypeLibPath)

$ErrorActionPreference='Stop'
Add-Type @'
using System;using System.Reflection;using System.Reflection.Emit;using System.Runtime.InteropServices;
public class TlbImport : ITypeLibImporterNotifySink {
 [DllImport("oleaut32.dll",CharSet=CharSet.Unicode)]static extern int LoadTypeLib(string file,out System.Runtime.InteropServices.ComTypes.ITypeLib lib);
 public void ReportEvent(ImporterEventKind k,int c,string m){}
 public Assembly ResolveRef(object lib){throw new Exception("External typelib");}
 public static void Run(string file,string output){System.Runtime.InteropServices.ComTypes.ITypeLib lib;LoadTypeLib(file,out lib);var a=new TypeLibConverter().ConvertTypeLibToAssembly(lib,output,TypeLibImporterFlags.None,new TlbImport(),null,null,"VGCore",null);a.Save(System.IO.Path.GetFileName(output));}
}
'@
[TlbImport]::Run((Resolve-Path -LiteralPath $TypeLibPath).ProviderPath,(Join-Path (Get-Location) 'tests\artifacts\VGCore.Interop.dll'))
