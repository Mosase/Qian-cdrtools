using System;using System.Collections;using System.Collections.Generic;using System.Linq;using System.Runtime.InteropServices;using System.Web.Script.Serialization;using CdrTools;
class RealTextReplacement {
 [ComImport,Guid("00000016-0000-0000-C000-000000000046"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]interface IMessageFilter{[PreserveSig]int HandleInComingCall(int a,IntPtr b,int c,IntPtr d);[PreserveSig]int RetryRejectedCall(IntPtr a,int elapsed,int reject);[PreserveSig]int MessagePending(IntPtr a,int b,int c);}
 class Filter:IMessageFilter{public int HandleInComingCall(int a,IntPtr b,int c,IntPtr d){return 0;}public int RetryRejectedCall(IntPtr a,int elapsed,int reject){return elapsed<12000?200:-1;}public int MessagePending(IntPtr a,int b,int c){return 2;}}
 [DllImport("ole32.dll")]static extern int CoRegisterMessageFilter(IMessageFilter filter,out IMessageFilter old);
 static JavaScriptSerializer json=new JavaScriptSerializer();static int checks;
 static Dictionary<string,object> Send(Bridge b,object input,bool ok=true){var r=json.Deserialize<Dictionary<string,object>>(b.Dispatch(json.Serialize(input)));if(Convert.ToBoolean(r["ok"])!=ok)throw new Exception("Unexpected result: "+json.Serialize(r));return r;}
 static void Check(bool value,string label){if(!value)throw new Exception(label);checks++;Console.WriteLine("PASS "+label);}
 static object Preview(string text,string value,string scope="page"){return new{command="previewReplaceText",scope=scope,pairs=new[]{new{find=text,replace=value}}};}
 static object Apply(Dictionary<string,object> preview){return new{command="replaceText",previewId=preview["previewId"]};}
 [STAThread]static int Main(){IMessageFilter old;CoRegisterMessageFilter(new Filter(),out old);dynamic app=null,doc=null,other=null,original=null;bool started=false;
  try{
   try{app=Marshal.GetActiveObject("CorelDRAW.Application.27");}catch{app=Activator.CreateInstance(Type.GetTypeFromProgID("CorelDRAW.Application.27"));started=true;}
   if(app.Documents.Count>0)original=app.ActiveDocument;
   doc=app.CreateDocument();doc.Unit=3;Bridge bridge=Bridge.FromApplication((object)app);
   dynamic a=doc.ActiveLayer.CreateArtisticText(10,10,"ABC123"),b=doc.ActiveLayer.CreateArtisticText(10,30,"XYZ789");
   Send(bridge,new{command="replaceText",scope="page",pairs=new[]{new{find="ABC123",replace="bad"}}},false);Check(Convert.ToString(a.Text.Story.Text)=="ABC123","unpreviewed replacement rejected");
   var plan=Send(bridge,Preview("ABC123","NEW123"));Check(((IEnumerable)plan["targets"]).Cast<object>().Count()==1,"preview identifies one object");
   Send(bridge,Apply(plan));Check(Convert.ToString(a.Text.Story.Text)=="NEW123"&&Convert.ToString(b.Text.Story.Text)=="XYZ789","only the previewed object replaced");
   doc.Undo();Check(Convert.ToString(a.Text.Story.Text)=="ABC123","one undo restores text");Send(bridge,Apply(plan),false);Check(Convert.ToString(a.Text.Story.Text)=="ABC123","preview cannot be replayed");
   plan=Send(bridge,Preview("ABC123","NEW123"));a.Text.Story.Text="user edit";Send(bridge,Apply(plan),false);Check(Convert.ToString(a.Text.Story.Text)=="user edit","changed original rejected without overwrite");a.Text.Story.Text="ABC123";
   dynamic duplicate=doc.ActiveLayer.CreateArtisticText(30,10,"ABC123");var repeated=Send(bridge,Preview("ABC123","NEW123"));Check(((IEnumerable)repeated["targets"]).Cast<object>().Count()==2,"duplicate objects counted independently");
   var three=Send(bridge,new{command="previewReplaceText",scope="page",pairs=new[]{new{find="ABC123",replace="NEW123"},new{find="XYZ789",replace="NEW789"}}});Check(((IEnumerable)three["targets"]).Cast<object>().Count()==3,"two duplicate objects plus different content count as three");Send(bridge,Apply(three));Check(Convert.ToString(a.Text.Story.Text)=="NEW123"&&Convert.ToString(duplicate.Text.Story.Text)=="NEW123"&&Convert.ToString(b.Text.Story.Text)=="NEW789","all three previewed occurrences replaced");doc.Undo();Check(Convert.ToString(a.Text.Story.Text)=="ABC123"&&Convert.ToString(duplicate.Text.Story.Text)=="ABC123"&&Convert.ToString(b.Text.Story.Text)=="XYZ789","one undo restores all three occurrences");
   a.CreateSelection();plan=Send(bridge,Preview("ABC123","NEW123","selection"));b.CreateSelection();Send(bridge,Apply(plan),false);Check(Convert.ToString(a.Text.Story.Text)=="ABC123","selection change rejected");
   a.CreateSelection();plan=Send(bridge,Preview("ABC123","NEW123","selection"));Send(bridge,Apply(plan));Check(Convert.ToString(duplicate.Text.Story.Text)=="ABC123"&&Convert.ToString(a.Text.Story.Text)=="NEW123","selected duplicate can be replaced unambiguously");doc.Undo();duplicate.Delete();
   dynamic exact=doc.ActiveLayer.CreateArtisticText(10,50,"123"),partial=doc.ActiveLayer.CreateArtisticText(30,50,"1234");dynamic pairRange=app.CreateShapeRange();pairRange.Add(exact);pairRange.Add(partial);pairRange.CreateSelection();
   var words=Send(bridge,new{command="previewReplaceText",scope="selection",wholeWord=true,pairs=new[]{new{find="123",replace="NEW"}}});Check(((IEnumerable)words["targets"]).Cast<object>().Count()==1,"whole word excludes 1234");Send(bridge,Apply(words));Check(Convert.ToString(exact.Text.Story.Text)=="NEW"&&Convert.ToString(partial.Text.Story.Text)=="1234","whole word replaces only 123");doc.Undo();
   pairRange.CreateSelection();words=Send(bridge,new{command="previewReplaceText",scope="selection",wholeWord=false,pairs=new[]{new{find="123",replace="NEW"},new{find="",replace="unused row"}}});Check(((IEnumerable)words["targets"]).Cast<object>().Count()==2,"partial matching finds both objects and ignores blank row");Send(bridge,Apply(words));Check(Convert.ToString(exact.Text.Story.Text)=="NEW"&&Convert.ToString(partial.Text.Story.Text)=="NEW4","partial replacement preserves suffix 4");doc.Undo();
   pairRange.CreateSelection();words=Send(bridge,new{command="previewReplaceText",scope="selection",wholeWord=false,pairs=new[]{new{find="123",replace="4"},new{find="4",replace="Q"}}});Send(bridge,Apply(words));Check(Convert.ToString(exact.Text.Story.Text)=="4"&&Convert.ToString(partial.Text.Story.Text)=="4Q","multiple row replacement uses original text without cascading");doc.Undo();exact.Delete();partial.Delete();
   plan=Send(bridge,Preview("ABC123","NEW123"));other=app.CreateDocument();dynamic otherText=other.ActiveLayer.CreateArtisticText(10,10,"ABC123");Send(bridge,Apply(plan),false);Check(Convert.ToString(otherText.Text.Story.Text)=="ABC123"&&Convert.ToString(a.Text.Story.Text)=="ABC123","switching document cannot replace matching text in another document");
   doc.Activate();plan=Send(bridge,Preview("ABC123","NEW123"));doc.AddPages(1);doc.Pages.Item(2).Activate();Send(bridge,Apply(plan),false);Check(Convert.ToString(a.Text.Story.Text)=="ABC123","switching page rejected");doc.Pages.Item(1).Activate();
   plan=Send(bridge,new{command="previewReplaceText",scope="page",pairs=new[]{new{find="ABC123",replace="NEW123"},new{find="XYZ789",replace="NEW789"}}});
   b.Text.Story.Text="changed before confirm";Send(bridge,Apply(plan),false);Check(Convert.ToString(a.Text.Story.Text)=="ABC123","all targets validated before the first write");b.Text.Story.Text="XYZ789";
   plan=Send(bridge,Preview("ABC123","NEW123"));a.Locked=true;Send(bridge,Apply(plan),false);Check(Convert.ToString(a.Text.Story.Text)=="ABC123","newly locked target rejected");a.Locked=false;
   plan=Send(bridge,Preview("ABC123","NEW123"));a.Delete();Send(bridge,Apply(plan),false);Check(Convert.ToString(b.Text.Story.Text)=="XYZ789","deleted target rejected before writes");
   Console.WriteLine("TEXT REPLACEMENT CHECKS "+checks);return 0;
  }catch(Exception e){Console.Error.WriteLine(e);return 1;}
  finally{try{if(other!=null){other.Dirty=false;other.Close();}}catch{}try{if(doc!=null){doc.Dirty=false;doc.Close();}}catch{}try{if(original!=null)original.Activate();}catch{}try{if(started&&app!=null&&app.Documents.Count==0)app.Quit();}catch{}CoRegisterMessageFilter(old,out old);}
 }
}
