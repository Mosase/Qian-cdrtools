using System;using VGCore;
class ConnectorSmoke{
 [STAThread]static int Main(){Application app=(Application)Activator.CreateInstance(Type.GetTypeFromProgID("CorelDRAW.Application.27"));Document original=app.Documents.Count>0?app.ActiveDocument:null;Document doc=null;
 try{doc=app.CreateDocument();doc.Unit=cdrUnit.cdrMillimeter;var text=doc.ActiveLayer.CreateArtisticText(30,55,"40 mm");var p=text.SnapPoints.AddUserSnapPoint(text.LeftX,text.BottomY,180,true);var line=doc.ActiveLayer.CreateConnector(doc.CreateFreeSnapPoint(10,45),p);double h=line.SizeHeight;text.Move(0,15);Console.WriteLine("connector "+h+" -> "+line.SizeHeight);if(line.SizeHeight<h+10)throw new Exception("not linked");Console.WriteLine("PASS label linked");return 0;}catch(Exception e){Console.WriteLine(e);return 1;}finally{if(doc!=null){doc.Dirty=false;doc.Close();}if(original!=null)original.Activate();}}
}
