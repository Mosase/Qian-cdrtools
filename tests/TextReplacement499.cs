using System;using System.Collections.Generic;using System.Linq;using System.Web.Script.Serialization;using CdrTools;
public class TestStory499 {public string Text;}
public class TestText499 {public TestStory499 Story=new TestStory499();}
public class TestLayer499 {public bool Visible=true,Editable=true;}
public class TestShape499 {public int Type=6;public string StaticID=Guid.NewGuid().ToString(),Name="";public bool Locked;public TestLayer499 Layer=new TestLayer499();public TestText499 Text=new TestText499();public TestShape499(string text){Text.Story.Text=text;}}
public class TestRange499 {public List<TestShape499> Values=new List<TestShape499>();public TestApp499 App;public int Count{get{return Values.Count;}}public TestShape499 Item(int i){return Values[i-1];}public void Add(TestShape499 s){Values.Add(s);}public void CreateSelection(){App.ActiveSelectionRange=this;}}
public class TestPage499 {public int Index=1;public TestRange499 Shapes;}
public class TestPages499 {public int Count=1;public TestPage499 Page;public TestPage499 Item(int i){return Page;}}
public class TestDoc499 {public string Name="isolated";public TestPage499 ActivePage;public TestPages499 Pages;public int Groups,Ended;public void BeginCommandGroup(string n){Groups++;}public void EndCommandGroup(){Ended++;}}
public class TestDocuments499 {public int Count=1;}
// Bridge.Execute/ReplaceText 会在批量写入期间把 app.Optimization 打开（抑制屏幕刷新），
// 结束时还原并调一次 ActiveWindow.Refresh()。替身要有这两样，否则一调用就抛。
public class TestWindow499 {public int Refreshed;public void Refresh(){Refreshed++;}}
public class TestApp499 {public int VersionMajor=27;public bool Optimization;public TestWindow499 ActiveWindow=new TestWindow499();public TestDoc499 ActiveDocument;public TestDocuments499 Documents=new TestDocuments499();public TestRange499 ActiveSelectionRange;public TestRange499 CreateShapeRange(){return new TestRange499{App=this};}public TestApp499(params string[] text){var range=CreateShapeRange();foreach(string s in text)range.Add(new TestShape499(s));var page=new TestPage499{Shapes=range};ActiveDocument=new TestDoc499{ActivePage=page,Pages=new TestPages499{Page=page}};ActiveSelectionRange=range;}}
class TextReplacement499 {
 static JavaScriptSerializer json=new JavaScriptSerializer();static int checks;
 static Dictionary<string,object> Send(Bridge b,object p,bool ok=true){var r=json.Deserialize<Dictionary<string,object>>(b.Dispatch(json.Serialize(p)));if(Convert.ToBoolean(r["ok"])!=ok)throw new Exception(json.Serialize(r));return r;}
 static void Check(bool b,string label){if(!b)throw new Exception(label);checks++;Console.WriteLine("PASS "+label);}
 static void Case(bool whole,string find,string replacement,string[] original,string[] expected){var app=new TestApp499(original);var bridge=Bridge.FromApplication(app);var p=Send(bridge,new{command="previewReplaceText",scope="page",wholeWord=whole,pairs=new[]{new{find=find,replace=replacement},new{find="",replace="skip"}}});Send(bridge,new{command="replaceText",previewId=p["previewId"]});Check(app.ActiveDocument.ActivePage.Shapes.Values.Select(s=>s.Text.Story.Text).SequenceEqual(expected),"whole="+whole+" literal "+find+" preserves unmatched content");Check(app.ActiveDocument.Groups==1&&app.ActiveDocument.Ended==1,"one balanced undo group");}
 static int Main(){try{
  Case(true,"123","NEW",new[]{"123","1234","ABC123","123 123"},new[]{"NEW","1234","ABC123","NEW NEW"});
  Case(false,"123","NEW",new[]{"123","1234","ABC123","123 123"},new[]{"NEW","NEW4","ABCNEW","NEW NEW"});
  Case(false,"a.b","$1",new[]{"a.b4","axb"},new[]{"$14","axb"});
  var app=new TestApp499("123","1234");var b=Bridge.FromApplication(app);var p=Send(b,new{command="previewReplaceText",scope="page",wholeWord=false,pairs=new[]{new{find="123",replace="4"},new{find="4",replace="Q"}}});Send(b,new{command="replaceText",previewId=p["previewId"]});Check(app.ActiveDocument.ActivePage.Shapes.Item(1).Text.Story.Text=="4"&&app.ActiveDocument.ActivePage.Shapes.Item(2).Text.Story.Text=="4Q","multiple pairs do not cascade into new replacement text");
  app=new TestApp499("123","1234");b=Bridge.FromApplication(app);p=Send(b,new{command="previewReplaceText",scope="page",wholeWord=false,pairs=new[]{new{find="123",replace="NEW"}}});app.ActiveDocument.ActivePage.Shapes.Item(2).Text.Story.Text="user edit";Send(b,new{command="replaceText",previewId=p["previewId"]},false);Check(app.ActiveDocument.ActivePage.Shapes.Item(1).Text.Story.Text=="123","all original values validated before first write");
  Console.WriteLine("ISOLATED NATIVE CHECKS "+checks);return 0;
 }catch(Exception e){Console.Error.WriteLine(e);return 1;}}
}
