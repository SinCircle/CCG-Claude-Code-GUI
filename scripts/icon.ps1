$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$source = Join-Path $root 'src\lib\claude-logo.svg'
$icons = Join-Path $root 'src-tauri\icons'
$staging = Join-Path $root 'src-tauri\target\generated-icons'

# Use the same SVG as the UI. Tauri renders separate frames for each ICO size.
& (Join-Path $root 'node_modules\.bin\tauri.cmd') icon $source --output $staging
if ($LASTEXITCODE) { throw 'Tauri icon generation failed' }
New-Item -ItemType Directory -Force -Path $icons | Out-Null
foreach ($name in 'icon.ico', 'icon.png') {
    Copy-Item -LiteralPath (Join-Path $staging $name) -Destination $icons -Force
}
