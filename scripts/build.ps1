$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
if (!(Test-Path node_modules)) { npm.cmd ci; if ($LASTEXITCODE) { throw 'npm ci failed' } }
npm.cmd run build
if ($LASTEXITCODE) { throw 'UI build failed' }
# Rust embeds source paths in diagnostics, including those from dependencies.
# Remap the entire build, keeping directories with spaces as single arguments.
$originalFlags = $env:CARGO_ENCODED_RUSTFLAGS
$cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $HOME '.cargo' }
$flags = @()
if ($originalFlags) { $flags += $originalFlags }
elseif ($env:RUSTFLAGS) { $flags += $env:RUSTFLAGS.Trim() -split '\s+' }
$flags += "--remap-path-prefix=$HOME=/home/build"
$flags += "--remap-path-prefix=$cargoHome=/cargo"
$flags += "--remap-path-prefix=$((Get-Location).Path)=/ccg"
try {
    $env:CARGO_ENCODED_RUSTFLAGS = $flags -join [char]31
    & "$PSScriptRoot\msvc.cmd" cargo build --locked --release --target-dir src-tauri/target --features custom-protocol --manifest-path src-tauri/Cargo.toml
    if ($LASTEXITCODE) { throw 'Rust build failed' }
} finally {
    $env:CARGO_ENCODED_RUSTFLAGS = $originalFlags
}
$exe = Get-Item -LiteralPath 'src-tauri\target\release\ccg.exe'
$version = (Get-Content -Raw -LiteralPath 'package.json' | ConvertFrom-Json).version
if ($exe.VersionInfo.ProductVersion -ne $version) { throw 'Build version does not match package.json' }
$dir = New-Item -ItemType Directory -Force (Join-Path (Get-Location) 'release')
$target = Join-Path $dir.FullName 'ccg.exe'
Copy-Item -LiteralPath $exe.FullName -Destination $target
$sha = [Security.Cryptography.SHA256]::Create()
try {
    $digest = [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($target))).Replace('-', '').ToLowerInvariant()
    Write-Output "SHA-256 $digest  $target"
} finally {
    $sha.Dispose()
}
