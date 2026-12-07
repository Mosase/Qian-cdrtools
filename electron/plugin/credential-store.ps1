$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$request=[Console]::In.ReadToEnd() | ConvertFrom-Json
$values=@(foreach($value in $request.values){
 try {
  $bytes=[Convert]::FromBase64String($value)
  if($request.mode -eq 'encrypt'){$result=[Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)}
  elseif($request.mode -eq 'decrypt'){$result=[Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)}
  else{throw 'Invalid operation'}
  [Convert]::ToBase64String($result)
 }catch{$null}
})
[Console]::Out.Write((ConvertTo-Json -InputObject $values -Compress))
