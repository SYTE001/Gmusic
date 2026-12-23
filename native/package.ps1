param(
    [string]$Nsis = "$env:LOCALAPPDATA\tauri\NSIS\makensis.exe",
    [string]$Wix = "$env:LOCALAPPDATA\tauri\WixTools314",
    [string]$OutputDirectory = "$PSScriptRoot\target\release-package",
    [switch]$PortableOnly
)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
function Invoke-BuildTool($File, [string[]]$Options) {
    & $File @Options
    if ($LASTEXITCODE -ne 0) { throw "$File failed ($LASTEXITCODE)" }
}
if ((rustc -vV) -notcontains "host: x86_64-pc-windows-msvc") { throw "Use Rust x64 MSVC" }
if (!$PortableOnly) {
    if ((& $Nsis /VERSION) -notmatch "v3\.13") { throw "Expected NSIS 3.13" }
    if ((Get-Item "$Wix\candle.exe").VersionInfo.FileVersion -notlike '3.14.1.*') { throw "Expected WiX 3.14.1" }
}
$version = '2.0.0'
$base = "GMusic-$version-x64"
$destination = New-Item -ItemType Directory -Force -Path $OutputDirectory
$out = $destination.FullName
if (Get-ChildItem -LiteralPath $out -Force) { throw "Use an empty release directory" }
Invoke-BuildTool cargo @("build","--locked","--release","-j","2","--bin","gmusic-probe")
$exe = Get-Item "target\release\gmusic-probe.exe"
if ($exe.VersionInfo.ProductVersion -ne $version) { throw "Unexpected executable version" }
Copy-Item -LiteralPath $exe.FullName -Destination "$out\$base.exe"
Invoke-BuildTool python @("packaging/notices.py","$out\NOTICE.txt")
$names = @("$base.exe","NOTICE.txt")
foreach ($guide in @("PREVIEW.md","MIGRATION.md","RELEASE_NOTES.md")) {
    Copy-Item -LiteralPath $guide -Destination $out
    $names += $guide
}
if (!$PortableOnly) {
    $obj = "target\release\gmusic.wixobj"
    Invoke-BuildTool $Nsis @("/V2","/DReleaseDir=$out","/DVersion=$version","packaging\preview.nsi")
    Invoke-BuildTool "$Wix\candle.exe" @("-nologo","-arch","x64","-dReleaseDir=$out","-dVersion=$version","-out",$obj,"packaging\preview.wxs")
    Invoke-BuildTool "$Wix\light.exe" @("-nologo","-spdb","-out","$out\$base.msi",$obj)
    $names += @("$base-setup.exe","$base.msi")
}
$items = foreach ($name in $names) {
    $file = Get-Item -LiteralPath "$out\$name"
    [ordered]@{name=$name;bytes=$file.Length;sha256=(Get-FileHash -LiteralPath $file.FullName).Hash.ToLowerInvariant()}
}
$manifest = [ordered]@{
    sourceHead=(git rev-parse HEAD)
    localChanges=[bool](git status --porcelain -- . ../src-tauri/src ../src-tauri/icons)
    packagingScriptSHA256=(Get-FileHash package.ps1).Hash
    version=$version
    channel="native"
    target="x86_64-pc-windows-msvc"
    rust=(rustc -V)
    signed=$false
    files=$items
}
$manifest | ConvertTo-Json -Depth 4 | Set-Content "$out\manifest.json" -Encoding ASCII
$checksums = $items | ForEach-Object { "$($_.sha256)  $($_.name)" }
$checksums += "$((Get-FileHash -LiteralPath "$out\manifest.json").Hash.ToLowerInvariant())  manifest.json"
$checksums | Set-Content "$out\SHA256SUMS.txt" -Encoding ASCII
Get-Content "$out\SHA256SUMS.txt"
