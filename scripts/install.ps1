#requires -Version 5.1
# Run from the release directory. No elevation, no CLI install, no machine-wide changes.
[CmdletBinding(SupportsShouldProcess)]
param([switch] $Uninstall)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\CCG'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'CCG.lnk'
$registry = [Microsoft.Win32.Registry]::CurrentUser
$exe = Join-Path $root 'ccg.exe'
$receipt = Join-Path $root '.ccg-install.json'
$files = 'ccg.exe', 'install.ps1', 'uninstall.ps1', 'explorer-menu.ps1'
. (Join-Path $PSScriptRoot 'explorer-menu.ps1')

function Get-FoldPathState {
    $key = $registry.OpenSubKey('Environment')
    try {
        $raw = if ($key) { $key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames') }
        $kind = if ($null -ne $raw) { $key.GetValueKind('Path') } else { 'ExpandString' }
        if ($kind -notin 'ExpandString', 'String') { throw 'Unexpected registry type for user PATH.' }
        $present = $false
        foreach ($part in ([string]$raw -split ';')) {
            $dir = [Environment]::ExpandEnvironmentVariables($part.Trim().Trim('"')).TrimEnd('\', '/')
            if ($dir.Replace('/', '\') -eq $root) { $present = $true }
        }
        return @{ Raw = $raw; Kind = $kind; Present = $present }
    } finally { if ($key) { $key.Dispose() } }
}

# Preserve unexpanded %VAR% tokens, the registry value type and all other entries.
function Set-FoldUserPath($State, $Record) {
    $value = [string]$State.Raw
    if ($Uninstall) {
        if (!$Record.PathAdded) { return }
        $parts = [Collections.Generic.List[string]]::new()
        foreach ($part in ($value -split ';')) { $parts.Add($part) }
        if (!$parts.Remove($root)) { return }
        $value = $parts -join ';'
    } else {
        if ($State.Present) { return }
        if ($value.Length) { $value += ';' }
        $value += $root
        if ($value.Length -gt 32766) { throw 'User PATH is too long.' }
    }
    $key = $registry.CreateSubKey('Environment')
    try {
        if ($key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames') -cne $State.Raw) {
            throw 'User PATH changed during setup. Run setup again.'
        }
        if ($Uninstall -and !$value.Length -and $Record.PathWasMissing) {
            $key.DeleteValue('Path', $false)
        } else {
            $key.SetValue('Path', $value, $State.Kind)
        }
    } finally { $key.Dispose() }
}

function Send-FoldShellUpdate {
    try {
        if (!('CCGShell' -as [type])) {
            Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CCGShell {
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    public static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, UIntPtr w, string l, uint flags, uint timeout, out UIntPtr result);
    [DllImport("shell32.dll")]
    public static extern void SHChangeNotify(uint evt, uint flags, IntPtr p1, IntPtr p2);
}
'@
        }
        $out = [UIntPtr]::Zero
        [void][CCGShell]::SendMessageTimeout([IntPtr]65535, 26, [UIntPtr]::Zero, 'Environment', 2, 1000, [ref]$out)
        [CCGShell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
    } catch { Write-Warning 'Sign out and back in to refresh Explorer and PATH.' }
}

$action = if ($Uninstall) { 'Uninstall' } else { 'Install or update' }
if (!$PSCmdlet.ShouldProcess($root, "$action CCG, Start Menu shortcut, Explorer verbs and user PATH")) { return }
if ($root.Contains(';')) { throw 'The install folder cannot contain a semicolon.' }
if ((Test-Path -LiteralPath $root) -and ((Get-Item -LiteralPath $root -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw "Refusing redirected install folder: $root"
}
$old = $null
if (Test-Path -LiteralPath $receipt -PathType Leaf) {
    $old = Get-Content -LiteralPath $receipt -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($old.Product -ne 'CCG-User-v1') { throw 'Unknown installation receipt.' }
} elseif ($Uninstall) {
    Write-Output 'No per-user CCG installation found.'
    return
}

$pathState = Get-FoldPathState
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($shortcut)
$hasLink = Test-Path -LiteralPath $shortcut
$ownsLink = $old -and $link.TargetPath -eq $exe -and !$link.Arguments
$ownedFiles = @()
foreach ($name in $files) {
    $dest = Join-Path $root $name
    if (!(Test-Path -LiteralPath $dest)) { continue }
    $item = Get-Item -LiteralPath $dest -Force
    if ($old -and !($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -and
        !$item.PSIsContainer -and (Get-FileHash -LiteralPath $dest -Algorithm SHA256).Hash -eq $old.Files.$name) {
        $ownedFiles += $dest
    } elseif ($Uninstall) { Write-Warning "Keeping modified file: $dest" }
    else { throw "Refusing to replace an unowned or modified file: $dest" }
}
if (Get-Process -Name 'ccg' -ErrorAction SilentlyContinue | Where-Object { $_.Path -in $ownedFiles }) {
    throw 'Close CCG before installing or uninstalling.'
}

if ($Uninstall) {
    Set-FoldUserPath $pathState $old
    Set-CCGExplorerMenu -Exe $exe -Uninstall
    if ($hasLink -and $ownsLink) { Remove-Item -LiteralPath $shortcut }
    foreach ($file in $ownedFiles) { Remove-Item -LiteralPath $file }
    Remove-Item -LiteralPath $receipt
    if (!(Get-ChildItem -LiteralPath $root -Force)) { [IO.Directory]::Delete($root, $false) }
    Write-Output 'Uninstalled CCG. Claude Code and its history were left untouched.'
} else {
    if ($hasLink -and !$ownsLink) { throw "Shortcut already in use: $shortcut" }
    # Respect a disabled menu on upgrades. A fresh installation adopts an existing portable CCG entry.
    $enableMenu = !$old -or (Get-CCGExplorerMenu -Exe $exe)
    if ($enableMenu -and !(Test-CCGExplorerMenuAvailable -Exe $exe)) { throw "Explorer menu already in use." }
    $record = @{
        Product = 'CCG-User-v1'
        PathAdded = (!$pathState.Present -or ($old -and $old.PathAdded))
        PathWasMissing = ($null -eq $pathState.Raw -or ($old -and $old.PathWasMissing))
        Files = @{}
    }
    foreach ($name in $files) {
        $source = Join-Path $PSScriptRoot $name
        if (!(Test-Path -LiteralPath $source -PathType Leaf)) { throw "Missing release file: $source" }
        $record.Files[$name] = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash
    }
    [void][IO.Directory]::CreateDirectory($root)
    foreach ($name in $files) {
        $source = Join-Path $PSScriptRoot $name
        $dest = Join-Path $root $name
        if ($source -ne $dest) { Copy-Item -LiteralPath $source -Destination $dest }
    }
    $record | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath $receipt -Encoding UTF8
    if ($enableMenu) { Set-CCGExplorerMenu -Exe $exe -Enabled $true }
    $link.TargetPath = $exe
    $link.WorkingDirectory = $root
    $link.IconLocation = "$exe,0"
    $link.Save()
    Set-FoldUserPath $pathState $record
    Write-Output "Installed CCG at $root. Open a new terminal for ccg."
}
Send-FoldShellUpdate
