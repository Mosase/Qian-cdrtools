param([Parameter(Mandatory=$true)][string]$TypeLibPath)

Add-Type @'
using System;using System.Runtime.InteropServices;using System.Runtime.InteropServices.ComTypes;
using TYPEATTR=System.Runtime.InteropServices.ComTypes.TYPEATTR;using FUNCDESC=System.Runtime.InteropServices.ComTypes.FUNCDESC;using ELEMDESC=System.Runtime.InteropServices.ComTypes.ELEMDESC;
public class TlbProbe {
 [DllImport("oleaut32.dll",CharSet=CharSet.Unicode)]static extern int LoadTypeLib(string file,out ITypeLib lib);
 public static void Run(string file){ITypeLib lib;LoadTypeLib(file,out lib);for(int i=0;i<lib.GetTypeInfoCount();i++){ITypeInfo t;lib.GetTypeInfo(i,out t);IntPtr ptr;t.GetTypeAttr(out ptr);var a=(TYPEATTR)Marshal.PtrToStructure(ptr,typeof(TYPEATTR));for(int j=0;j<a.cFuncs;j++){IntPtr f;t.GetFuncDesc(j,out f);var d=(FUNCDESC)Marshal.PtrToStructure(f,typeof(FUNCDESC));string[] names=new string[50];int count;t.GetNames(d.memid,names,50,out count);if(names[0]=="CreateLinearDimension"){Console.WriteLine(String.Join(", ",names,0,count));for(int k=0;k<d.cParams;k++){var e=(ELEMDESC)Marshal.PtrToStructure(new IntPtr(d.lprgelemdescParam.ToInt64()+k*Marshal.SizeOf(typeof(ELEMDESC))),typeof(ELEMDESC));Console.WriteLine(k+" "+names[k+1]+" VT="+e.tdesc.vt);}}t.ReleaseFuncDesc(f);}t.ReleaseTypeAttr(ptr);}}
}
'@
[TlbProbe]::Run((Resolve-Path -LiteralPath $TypeLibPath).ProviderPath)
