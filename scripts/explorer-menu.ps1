# Shared by the per-user installer and the embedded settings command (Windows PowerShell 5.1).
# Dot-sourcing this file never reads or changes the registry.
function Test-CCGMenuPath($Path) {
    return ($Path -is [string] -and $Path -match '^[a-z]:\\[^:*?"<>|\x00-\x1f]*ccg\.exe$' -and
        [IO.Path]::GetFileName($Path) -eq 'ccg.exe' -and [IO.Path]::GetFullPath($Path) -eq $Path)
}

function Get-CCGMenuCommand($Key) {
    $cmd = $Key.OpenSubKey('command')
    if (!$cmd) { return }
    try {
        if ($cmd.SubKeyCount -eq 0 -and $cmd.ValueCount -eq 1 -and
            $cmd.GetValueNames() -contains '' -and $cmd.GetValueKind('') -eq 'String') {
            return $cmd.GetValue('')
        }
    } finally { $cmd.Dispose() }
}

# A missing verb is available. An empty owner denotes a collision, including
# customized verbs and keys with a foreign command or an extra subkey.
function Get-CCGMenuOwner($Registry, $Path, $Argument) {
    $key = $Registry.OpenSubKey($Path)
    if (!$key) { return }
    try {
        if ($key.SubKeyCount -ne 1 -or $key.ValueCount -ne 3) { return '' }
        $names = $key.GetValueNames()
        foreach ($name in '', 'CCGOwner', 'Icon') {
            if ($names -notcontains $name -or $key.GetValueKind($name) -ne 'String') { return '' }
        }
        $owner = $key.GetValue('CCGOwner')
        if (!(Test-CCGMenuPath $owner) -or
            $key.GetValue('') -notin '在 CCG 中打开', '在此文件夹打开 CCG', 'Open in CCG' -or
            $key.GetValue('Icon') -ne ('"{0}",0' -f $owner) -or
            (Get-CCGMenuCommand $key) -ne ('"{0}" --cwd "{1}"' -f $owner, $Argument)) { return '' }
        return $owner
    } finally { $key.Dispose() }
}

function Get-CCGMenuPlan($Exe) {
    if (!(Test-CCGMenuPath $Exe)) { throw 'Expected an absolute path to ccg.exe.' }
    $registry = [Microsoft.Win32.Registry]::CurrentUser
    foreach ($verb in @(
        @{ Shell = 'Directory\shell'; Argument = '%1'; Legacy = 'ClaudeCode' }
        @{ Shell = 'Directory\Background\shell'; Argument = '%V\.'; Legacy = 'OpenClaudeCodeHere' }
    )) {
        $base = 'Software\Classes\' + $verb.Shell
        $verb.Path = "$base\CCG"
        $verb.Original = "$base\" + $verb.Legacy
        $verb.Owner = Get-CCGMenuOwner $registry $verb.Path $verb.Argument
        $verb
    }
}

function Get-CCGExplorerMenu([string]$Exe) {
    $ErrorActionPreference = 'Stop'
    foreach ($verb in (Get-CCGMenuPlan $Exe)) {
        if ($verb.Owner -ne $Exe) { return $false }
    }
    return $true
}

function Test-CCGExplorerMenuAvailable([string]$Exe) {
    $ErrorActionPreference = 'Stop'
    foreach ($verb in (Get-CCGMenuPlan $Exe)) {
        if ('' -ceq $verb.Owner) { return $false }
    }
    return $true
}

function Set-CCGOriginalMenu($Registry, $Path, $Exe, $Enabled, $Uninstall) {
    $key = $Registry.OpenSubKey($Path, $true)
    if (!$key) { return }
    try {
        $tag = 'CCGHiddenBy'
        $names = $key.GetValueNames()
        $marked = $names -contains $tag
        $hidden = $names -contains 'LegacyDisable'
        if ($marked -and ($key.GetValueKind($tag) -ne 'String' -or
            !(Test-CCGMenuPath $key.GetValue($tag)))) { return }
        if (!$Enabled) {
            if (!$marked -or ($Uninstall -and $key.GetValue($tag) -ne $Exe)) { return }
            if ($hidden -and $key.GetValueKind('LegacyDisable') -eq 'String' -and
                $key.GetValue('LegacyDisable') -ceq '') { $key.DeleteValue('LegacyDisable', $false) }
            $key.DeleteValue($tag, $false)
            return
        }
        # Never claim an originally hidden verb, nor replace its label, icon or command.
        if (($hidden -and !$marked) -or $key.SubKeyCount -ne 1 -or
            $key.GetValue('') -ne '在此文件夹打开 Claude Code' -or
            @($names | Where-Object { $_ -notin '', 'Icon', 'LegacyDisable', $tag }).Count) { return }
        $wt = [IO.Path]::Combine([Environment]::GetFolderPath('LocalApplicationData'), 'Microsoft\WindowsApps\wt.exe')
        $expected = '"{0}" new-tab --reloadEnvironment -d "%V" cmd.exe /k "set TERM=xterm-256color&& claude' -f $wt
        if ((Get-CCGMenuCommand $key) -notin ($expected + '"'), ($expected + ' --dangerously-skip-permissions"')) { return }
        if (!$marked -or $key.GetValue($tag) -ne $Exe) { $key.SetValue($tag, $Exe) }
        if (!$hidden) { $key.SetValue('LegacyDisable', '') }
    } finally { $key.Dispose() }
}

function Send-CCGExplorerUpdate {
    if (!('CCG.ExplorerUpdate' -as [type])) {
        Add-Type -Namespace CCG -Name ExplorerUpdate -MemberDefinition @'
        [System.Runtime.InteropServices.DllImport("shell32.dll")]
        public static extern void SHChangeNotify(uint evt, uint flags, System.IntPtr first, System.IntPtr second);
'@
    }
    [CCG.ExplorerUpdate]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
}

function Set-CCGExplorerMenu {
    param([string]$Exe, [bool]$Enabled, [bool]$Chinese = ((Get-UICulture).Name -like 'zh*'), [switch]$Uninstall)
    $ErrorActionPreference = 'Stop'
    if ($Uninstall) { $Enabled = $false }
    $registry = [Microsoft.Win32.Registry]::CurrentUser
    $label = if ($Chinese) { '在此文件夹打开 CCG' } else { 'Open in CCG' }
    $verbs = Get-CCGMenuPlan $Exe
    foreach ($verb in $verbs) {
        if ($Enabled -and '' -ceq $verb.Owner) { throw "Context menu already in use: $($verb.Path)" }
    }
    foreach ($verb in $verbs) {
        $path = $verb.Path
        if ((Get-CCGMenuOwner $registry $path $verb.Argument) -cne $verb.Owner) { throw 'Context menu changed during setup.' }
        if ($Enabled) {
            $key = $registry.CreateSubKey($path)
            try {
                $key.SetValue('CCGOwner', $Exe)
                $key.SetValue('', $label)
                $key.SetValue('Icon', ('"{0}",0' -f $Exe))
                $cmd = $key.CreateSubKey('command')
                try { $cmd.SetValue('', ('"{0}" --cwd "{1}"' -f $Exe, $verb.Argument)) }
                finally { $cmd.Dispose() }
            } finally { $key.Dispose() }
        } elseif ($verb.Owner -and (!$Uninstall -or $verb.Owner -eq $Exe)) {
            $registry.DeleteSubKey("$path\command", $false)
            $registry.DeleteSubKey($path, $false)
        }
        Set-CCGOriginalMenu $registry $verb.Original $Exe $Enabled $Uninstall
    }
    try { Send-CCGExplorerUpdate } catch { Write-Warning 'Explorer could not be refreshed.' }
}
