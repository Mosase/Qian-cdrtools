using System;using CdrTools;
class NativeDimensionProbe {
 [STAThread]static int Main(){dynamic app=Activator.CreateInstance(Type.GetTypeFromProgID("CorelDRAW.Application.27")),original=app.Documents.Count>0?app.ActiveDocument:null,doc=null;
 try{doc=app.CreateDocument();doc.Unit=3;dynamic a=doc.CreateFreeSnapPoint(10.0,10.0),b=doc.CreateFreeSnapPoint(50.0,10.0),layer=doc.ActiveLayer;
  dynamic s=((VGCore.Layer)layer).CreateLinearDimension(VGCore.cdrLinearDimensionType.cdrDimensionHorizontal,(VGCore.SnapPoint)a,(VGCore.SnapPoint)b,false,30.0,25.0);Console.WriteLine("PASS minimal "+s.Type);
  dynamic color=app.CreateRGBColor(237,36,53);
  s=((VGCore.Layer)layer).CreateLinearDimension(VGCore.cdrLinearDimensionType.cdrDimensionHorizontal,(VGCore.SnapPoint)a,(VGCore.SnapPoint)b,false,30.0,35.0,0,2,true,VGCore.cdrDimensionLinearUnits.cdrDimensionUnitMM,0,false,false,true,"","",.12,null,(VGCore.Color)color,"Arial",12.0,(VGCore.Color)color);Console.WriteLine("PASS full "+s.Type);
  return 0;
 }catch(Exception e){Console.WriteLine(e);return 1;}finally{if(doc!=null){doc.Dirty=false;doc.Close();}if(original!=null)original.Activate();}}
}
