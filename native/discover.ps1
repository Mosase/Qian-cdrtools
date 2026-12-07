$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$items = @()
foreach ($hive in @('Registry::HKEY_LOCAL_MACHINE\SOFTWARE\Corel\CorelDRAW','Registry::HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Corel\CorelDRAW')) {
 if (!(Test-Path -LiteralPath $hive)) { continue }
 foreach ($key in Get-ChildItem -LiteralPath $hive) {
  if ($key.PSChildName -notmatch '^\d+\.\d+$') { continue }
  $values = Get-ItemProperty -LiteralPath $key.PSPath
  $programs = $values.ProgramsDir
  if (!$programs) { continue }
  $exe = Join-Path $programs 'CorelDRW.exe'
  if (!(Test-Path -LiteralPath $exe)) { continue }
  $version = [int]($key.PSChildName.Split('.')[0])
  $bits = if ($programs -match 'Programs64') { 64 } else { 32 }
  $name = if ($version -eq 27) { '2026' } elseif ($version -eq 17) { 'X7' } elseif ($version -eq 14) { 'X4' } else { $key.PSChildName }
  $processes = @(Get-Process -Name CorelDRW -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe })
  $items += [pscustomobject]@{ id = "$version-$bits"; major = $version; name = $name; bits = $bits; programs = $programs; executable = $exe; running = $processes.Count -gt 0; fileVersion = (Get-Item -LiteralPath $exe).VersionInfo.FileVersion }
 }
}
ConvertTo-Json -InputObject @($items) -Depth 4 -Compress
