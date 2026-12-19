$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$version = (Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json).version
$artifacts = New-Item -ItemType Directory -Force (Join-Path $root 'artifacts')
$zip = Join-Path $artifacts "CCG-$version-Windows-x64.zip"
$exe = Get-Item -LiteralPath (Join-Path $root 'release\ccg.exe')
if ($exe.VersionInfo.ProductVersion -ne $version) { throw 'Build version does not match package.json' }
& node (Join-Path $PSScriptRoot 'notices.mjs')
if ($LASTEXITCODE) { throw 'Cannot collect dependency notices' }
$files = 'release\ccg.exe','scripts\Install.cmd','scripts\Uninstall.cmd','scripts\install.ps1','scripts\uninstall.ps1','scripts\explorer-menu.ps1','docs\usage.md','artifacts\THIRD-PARTY-NOTICES.txt' |
    ForEach-Object { Join-Path $root $_ }
Compress-Archive -LiteralPath $files -DestinationPath $zip -Force
$sha = [System.Security.Cryptography.SHA256]::Create()
try {
    $checksum = [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($zip))).Replace('-', '').ToLowerInvariant()
} finally {
    $sha.Dispose()
}
Set-Content -LiteralPath (Join-Path $artifacts 'SHA256SUMS.txt') -Value "$checksum  $(Split-Path $zip -Leaf)" -Encoding Ascii
Get-Item -LiteralPath $zip | Format-Table Name,Length
