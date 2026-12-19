param(
    [string]$Nsis = "$env:LOCALAPPDATA\tauri\NSIS\makensis.exe",
    [string]$Wix = "$env:LOCALAPPDATA\tauri\WixTools314"
)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
function Invoke-BuildTool($File, [string[]]$Options) {
    & $File @Options
    if ($LASTEXITCODE -ne 0) { throw "$File failed ($LASTEXITCODE)" }
}
if ((rustc -vV) -notcontains "host: x86_64-pc-windows-msvc") { throw "Use Rust x64 MSVC" }
if ((& $Nsis /VERSION) -notmatch "v3\.13") { throw "Expected NSIS 3.13" }
if ((Get-Item "$Wix\candle.exe").VersionInfo.FileVersion -notlike '3.14.1.*') { throw "Expected WiX 3.14.1" }
Invoke-BuildTool cargo @("build","--locked","--release","-j","2")
$out = "target\preview"
New-Item -ItemType Directory -Force -Path $out | Out-Null
Copy-Item target\release\gmusic-probe.exe "$out\GMusicNative.exe" -Force
Invoke-BuildTool python @("packaging/notices.py")
Invoke-BuildTool $Nsis @("/V2","packaging\preview.nsi")
Invoke-BuildTool "$Wix\candle.exe" @("-nologo","-arch","x64","-out","$out\preview.wixobj","packaging\preview.wxs")
$base = "GMusic-Native-Preview-2.0.0-x64"
Invoke-BuildTool "$Wix\light.exe" @("-nologo","-out","$out\$base.msi","$out\preview.wixobj")
$items = foreach($name in @("GMusicNative.exe","$base-setup.exe","$base.msi","NOTICE.txt")) {
    $file = Get-Item "$out\$name"
    [ordered]@{name=$name;bytes=$file.Length;sha256=(Get-FileHash $file.FullName).Hash.ToLowerInvariant()}
}
$manifest = [ordered]@{commit=(git rev-parse HEAD);packagingScriptSHA256=(Get-FileHash package.ps1).Hash;version="2.0.0";channel="native-preview";target="x86_64-pc-windows-msvc";rust=(rustc -V);signed=$false;files=$items}
$manifest | ConvertTo-Json -Depth 4 | Set-Content "$out\manifest.json" -Encoding ASCII
$items | ForEach-Object { "$($_.sha256)  $($_.name)" } | Set-Content "$out\SHA256SUMS.txt" -Encoding ASCII
Get-Content "$out\SHA256SUMS.txt"
