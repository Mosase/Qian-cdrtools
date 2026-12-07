using System;
using System.Runtime.InteropServices;
public class Probe {
 [STAThread] public static void Main(string[] args) {
  try {
   dynamic app = args.Length>0 && args[0]=="create" ? Activator.CreateInstance(Type.GetTypeFromProgID("CorelDRAW.Application.27")) : Marshal.GetActiveObject("CorelDRAW.Application.27");
   Console.WriteLine("Connected. Documents="+app.Documents.Count+" Version="+app.VersionMajor);
   // Read-only probe: never save, modify, close or quit the user's application/documents.
  } catch(Exception e) { Console.WriteLine(e.ToString()); Environment.ExitCode=1; }
 }
}
