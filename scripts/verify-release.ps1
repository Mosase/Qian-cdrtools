param([string]$Installer,[string]$PayloadDirectory='build\payload')
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.IO.Compression
$projectRoot=Split-Path $PSScriptRoot
$assembly=[Reflection.Assembly]::LoadFile([IO.Path]::GetFullPath($Installer))
$stream=$assembly.GetManifestResourceStream('plugin-payload.zip')
$zip=[IO.Compression.ZipArchive]::new($stream)
try {
 foreach($relative in @('CdrTools.Docker.dll','Runtime/resources/app.asar','Icons/same.png','Icons/group.png','Icons/layout.png','Icons/replace.png','Icons/center.png','Icons/dimensions.png','Icons/unify.png','Icons/black.png','Icons/export.png')){
  $entry=$zip.Entries | Where-Object { $_.FullName.Replace('\','/') -eq $relative }
  if(!$entry){throw "Missing embedded asset: $relative"}
  $source=$entry.Open()
  try{$hash=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($source)).Replace('-','')}finally{$source.Dispose()}
  if($hash -ne (Get-FileHash -LiteralPath (Join-Path (Join-Path $projectRoot $PayloadDirectory) $relative)).Hash){throw "Embedded hash mismatch: $relative"}
  Write-Output "PASS embedded payload matches build: $relative"
 }
} finally {$zip.Dispose();$stream.Dispose()}
