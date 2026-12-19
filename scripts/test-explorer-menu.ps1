# Pure in-memory tests. No native shell updates, GUI or registry handles.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
class MenuTestKey {
    [hashtable]$Keys = @{}
    [hashtable]$Values = @{}
    [int]$ValueCount = 0
    [int]$SubKeyCount = 0
    [void] Dispose() {}
    [MenuTestKey] OpenSubKey([string]$Path) {
        $key = $this
        foreach ($part in $Path.Split('\')) {
            $key = $key.Keys[$part]
            if (!$key) { return $null }
        }
        return $key
    }
    [MenuTestKey] OpenSubKey([string]$Path, [bool]$Write) { return $this.OpenSubKey($Path) }
    [MenuTestKey] CreateSubKey([string]$Path) {
        $key = $this
        foreach ($part in $Path.Split('\')) {
            if (!$key.Keys.ContainsKey($part)) {
                $key.Keys[$part] = [MenuTestKey]::new()
                $key.SubKeyCount = $key.Keys.Count
            }
            $key = $key.Keys[$part]
        }
        return $key
    }
    [void] DeleteSubKey([string]$Path, [bool]$Throw) {
        $parent = $this.OpenSubKey([IO.Path]::GetDirectoryName($Path))
        $parent.Keys.Remove([IO.Path]::GetFileName($Path))
        $parent.SubKeyCount = $parent.Keys.Count
    }
    [object] GetValue([string]$Name) { return $this.Values[$Name] }
    [string] GetValueKind([string]$Name) {
        if (!$this.Values.ContainsKey($Name)) { throw 'Missing registry value' }
        if ($this.Values[$Name] -is [string]) { return 'String' }
        return 'DWord'
    }
    [string[]] GetValueNames() { return $this.Values.Keys }
    [void] SetValue([string]$Name, [object]$Value) {
        $this.Values[$Name] = $Value
        $this.ValueCount = $this.Values.Count
    }
    [void] DeleteValue([string]$Name, [bool]$Throw) {
        $this.Values.Remove($Name)
        $this.ValueCount = $this.Values.Count
    }
}
function Assert-Menu([bool]$Ok, [string]$Reason) { if (!$Ok) { throw $Reason } }
$content = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '..\scripts\explorer-menu.ps1'))
$content = $content.Replace('[Microsoft.Win32.Registry]::CurrentUser', '$script:memory')
if ($content -match 'Win32.Registry|HKCU|HKEY_|Registry::') { throw 'Unmocked registry call' }
. ([scriptblock]::Create($content))
function Send-CCGExplorerUpdate { $script:notifies++ }
$script:notifies = 0
$script:memory = [MenuTestKey]::new()
$one = 'D:\我的项目\ccg.exe'
$two = 'C:\Program Files\CCG\ccg.exe'
$base = 'Software\Classes\Directory'
$paths = "$base\shell\CCG", "$base\Background\shell\CCG"
$wt = [IO.Path]::Combine([Environment]::GetFolderPath('LocalApplicationData'), 'Microsoft\WindowsApps\wt.exe')
$cmd = '"{0}" new-tab --reloadEnvironment -d "%V" cmd.exe /k "set TERM=xterm-256color&& claude' -f $wt
$legacy = $memory.CreateSubKey("$base\shell\ClaudeCode")
$bg = $memory.CreateSubKey("$base\Background\shell\OpenClaudeCodeHere")
foreach ($key in $legacy, $bg) {
    $key.SetValue('', '在此文件夹打开 Claude Code')
    $key.SetValue('Icon', 'claude.exe')
}
$legacy.CreateSubKey('command').SetValue('', $cmd + '"')
$bg.CreateSubKey('command').SetValue('', $cmd + ' --dangerously-skip-permissions"')
Assert-Menu (Test-CCGExplorerMenuAvailable $one) 'initial collision'
Assert-Menu (!(Get-CCGExplorerMenu $one)) 'already enabled'
Set-CCGExplorerMenu -Exe $one -Enabled $true -Chinese $true
Set-CCGExplorerMenu -Exe $one -Enabled $true -Chinese $true
Assert-Menu ((Get-CCGExplorerMenu $one) -and !(Get-CCGExplorerMenu $two)) 'ownership'
Assert-Menu ($notifies -gt 0) 'notification'
foreach ($key in $legacy, $bg) {
    Assert-Menu ($key.GetValue('CCGHiddenBy') -eq $one -and $key.GetValue('LegacyDisable') -ceq '') 'hidden'
}
Assert-Menu ($memory.OpenSubKey($paths[0]).GetValue('') -eq '在此文件夹打开 CCG') 'Chinese'
Assert-Menu ($memory.OpenSubKey($paths[0] + '\command').GetValue('') -eq ('"{0}" --cwd "%1"' -f $one)) 'folder command'
Assert-Menu ($memory.OpenSubKey($paths[1] + '\command').GetValue('') -eq ('"{0}" --cwd "%V\."' -f $one)) 'background command'
$memory.OpenSubKey($paths[0]).SetValue('', '在 CCG 中打开')
Assert-Menu (Test-CCGExplorerMenuAvailable $two) 'older installer upgrade'
Set-CCGExplorerMenu -Exe $two -Enabled $true -Chinese $false
Set-CCGExplorerMenu -Exe $one -Uninstall
Assert-Menu ((Get-CCGExplorerMenu $two) -and $legacy.GetValue('CCGHiddenBy') -eq $two) 'foreign uninstall'
Assert-Menu ($memory.OpenSubKey($paths[1]).GetValue('') -eq 'Open in CCG') 'English'
Set-CCGExplorerMenu -Exe $two -Uninstall
foreach ($key in $legacy, $bg) {
    Assert-Menu ($key.ValueCount -eq 2 -and $key.GetValue('Icon') -eq 'claude.exe') 'restoration'
}
Assert-Menu ($legacy.OpenSubKey('command').GetValue('') -eq ($cmd + '"')) 'original command'
Assert-Menu ($bg.OpenSubKey('command').GetValue('') -eq ($cmd + ' --dangerously-skip-permissions"')) 'background original'
$legacy.SetValue('LegacyDisable', '')
$bg.OpenSubKey('command').SetValue('', $cmd + ' && echo foreign"')
Set-CCGExplorerMenu -Exe $two -Enabled $true
Set-CCGExplorerMenu -Exe $two -Enabled $true
Assert-Menu ($legacy.ValueCount -eq 3 -and $bg.ValueCount -eq 2) 'leave disabled and modified legacy keys'
Set-CCGExplorerMenu -Exe $two -Enabled $false
Assert-Menu ($legacy.GetValue('LegacyDisable') -ceq '' -and !$memory.OpenSubKey($paths[0])) 'preserve user disable'
$conflict = $memory.CreateSubKey($paths[1])
$conflict.SetValue('CCGOwner', $one)
$conflict.SetValue('', 'Open in CCG')
$conflict.SetValue('Icon', ('"{0}",0' -f $one))
$conflict.CreateSubKey('command').SetValue('', 'other-program.exe')
Assert-Menu (!(Test-CCGExplorerMenuAvailable $two)) 'reject foreign executable'
$rejected = $false
try { Set-CCGExplorerMenu -Exe $two -Enabled $true } catch { $rejected = $true }
Assert-Menu ($rejected -and !$memory.OpenSubKey($paths[0])) 'preflight prevents partial write'
Set-CCGExplorerMenu -Exe $one -Uninstall
Assert-Menu ($memory.OpenSubKey($paths[1] + '\command').GetValue('') -eq 'other-program.exe') 'preserve modified command'
Write-Output 'PASS: in-memory menu registration, upgrades, switching, ownership, restoration and collisions'
