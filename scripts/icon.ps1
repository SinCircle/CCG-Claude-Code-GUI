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

# Keep the CCG silhouette and alpha channel. The notification header needs
# a full-color asset: flat single-color artwork can be tinted by the shell.
$mark = Get-Content -LiteralPath $source -Raw -Encoding UTF8
$color = @'
<defs>
  <linearGradient id="clay" x1="22%" y1="0%" x2="78%" y2="100%">
    <stop stop-color="#EE936C"/>
    <stop offset=".5" stop-color="#D97757"/>
    <stop offset="1" stop-color="#BC5035"/>
  </linearGradient>
</defs>
<path fill="url(#clay)"
'@
$notification = $mark.Replace('<path fill="#D97757"', $color)
if ($notification -eq $mark) { throw 'Unexpected CCG mark' }
$svg = Join-Path $staging 'notification.svg'
[IO.File]::WriteAllText($svg, $notification, [Text.UTF8Encoding]::new($false))
& (Join-Path $root 'node_modules\.bin\tauri.cmd') icon $svg --output $staging --png 96
if ($LASTEXITCODE) { throw 'Notification icon generation failed' }
Copy-Item -LiteralPath (Join-Path $staging '96x96.png') -Destination (Join-Path $icons 'notification.png') -Force

Push-Location -LiteralPath $root
try {
    node scripts/notification-icons.mjs
    if ($LASTEXITCODE) { throw 'Notification task icon generation failed' }
} finally {
    Pop-Location
}
