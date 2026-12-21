# Offline fixture. Only the test payload's SHA-256 and temporary file lifecycle are real.
$ErrorActionPreference = 'Stop'
$source = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '..\src-tauri\src\bridge\update\install.ps1'))
$source = $source.Replace('Invoke-RestMethod ', 'Get-FixtureRelease ')
$source = $source.Replace('Invoke-WebRequest ', 'Save-FixtureDownload ')
$source = $source.Replace('Get-AuthenticodeSignature ', 'Get-FixtureSignature ')
$source = $source.Replace('Get-Command claude.exe', 'Find-FixtureCommand claude.exe')
$source = $source.Replace('Test-Path -LiteralPath $launcher', 'Test-FixtureLauncher $launcher')
$source = $source.Replace('& $binary install $channel', '$LASTEXITCODE = Invoke-FixtureInstaller $binary install $channel')
$source = $source.Replace('$env:CCG_INSTALL_CHANNEL', '$target').Replace('$env:PROCESSOR_ARCHITECTURE', '$arch')
$source = $source.Replace('$env:USERPROFILE', '$scratch').Replace('[IO.Path]::GetTempPath()', '$scratch')
$source = $source.Replace('[Console]::Error.WriteLine(', 'Write-Output (').Replace('exit 1', 'return 1')

# Refuse to run if a new invocation has not been isolated.
$fixture = [scriptblock]::Create($source)
$allowed = 'Join-Path', 'New-Item', 'Remove-Item', 'Get-FileHash', 'Write-Output',
    'Get-FixtureRelease', 'Save-FixtureDownload', 'Get-FixtureSignature',
    'Find-FixtureCommand', 'Test-FixtureLauncher', 'Invoke-FixtureInstaller'
foreach ($cmd in $fixture.Ast.FindAll({ param($n) $n -is [Management.Automation.Language.CommandAst] }, $true)) {
    if ($cmd.GetCommandName() -notin $allowed) { throw "Unmocked invocation: $cmd" }
}
if ($source -match '\$env:|GetTempPath\(|\bexit\s+\d') { throw 'Unmocked process state' }

function Get-FixtureRelease($Uri, $MaximumRedirection, $TimeoutSec) {
    if ($MaximumRedirection -ne 0 -or $TimeoutSec -le 0) { throw 'Invalid request options' }
    if ($Uri -eq "$origin/latest") {
        if ($case -eq 'version') { return '9.8.7/other' }
        return '9.8.7'
    }
    if ($Uri -ne "$origin/9.8.7/manifest.json") { throw 'Unexpected release URL' }
    if ($case -eq 'manifest') { return @{ platforms = @{} } }
    return @{ platforms = @{ $expectedPlatform = @{ checksum = $checksum } } }
}

function Save-FixtureDownload([switch]$UseBasicParsing, $Uri, $OutFile, $MaximumRedirection, $TimeoutSec) {
    if ($Uri -ne "$origin/9.8.7/$expectedPlatform/claude.exe" -or $MaximumRedirection -ne 0) {
        throw 'Unexpected download URL'
    }
    $folder = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($OutFile))
    if ([IO.Path]::GetDirectoryName($folder) -ne $scratch -or [IO.Path]::GetFileName($OutFile) -ne 'claude.exe') {
        throw 'Download escaped the test directory'
    }
    $trace.path = $OutFile
    [IO.File]::WriteAllText($OutFile, $(if ($case -eq 'bad-hash') { 'changed' } else { 'fixture' }))
    if ($case -eq 'locked') { $trace.lock = [IO.File]::OpenRead($OutFile) }
    if ($case -eq 'network') { throw 'Download interrupted' }
    if ($case -eq 'access') { throw [UnauthorizedAccessException]::new() }
}

function Get-FixtureSignature($LiteralPath) {
    if ($LiteralPath -ne $trace.path) { throw 'Unexpected signature target' }
    $trace.verified = $true
    $certificate = [pscustomobject]@{ Publisher = 'Anthropic, PBC' }
    if ($case -eq 'publisher') { $certificate.Publisher = 'Different publisher' }
    $certificate | Add-Member ScriptMethod GetNameInfo { $this.Publisher }
    $status = if ($case -eq 'signature') { 'NotSigned' } else { 'Valid' }
    return @{ Status = $status; SignerCertificate = $certificate }
}

function Test-FixtureLauncher($Path) {
    if ($Path -ne (Join-Path $scratch '.local\bin\claude.exe')) { throw 'Unexpected launcher path' }
    return $case -eq 'launcher'
}

function Find-FixtureCommand($Name, $CommandType) {
    if ($Name -ne 'claude.exe' -or $CommandType -ne 'Application') { throw 'Unexpected PATH lookup' }
    return $case -eq 'path'
}

function Invoke-FixtureInstaller($Path, $Verb, $Channel) {
    $trace.calls++
    if ($Path -ne $trace.path -or $Verb -ne 'install' -or $Channel -ne $target) { throw 'Invalid arguments' }
    if ($case -eq 'failed') { return 1 }
    return 0
}

function Test-InstallCase($case, $expected, $calls = 0, $target = 'latest', $arch = 'AMD64') {
    $trace = @{ calls = 0; verified = $false }
    $expectedPlatform = if ($arch -eq 'ARM64') { 'win32-arm64' } else { 'win32-x64' }
    try { $actual = (& $fixture) -join ' ' }
    finally {
        if ($trace.lock) {
            $trace.lock.Dispose()
            [IO.File]::Delete($trace.path)
            [IO.Directory]::Delete([IO.Path]::GetDirectoryName($trace.path))
        }
    }
    if ($actual -ne $expected -or $trace.calls -ne $calls) {
        throw "$case returned '$actual' with $($trace.calls) installer calls"
    }
    if ($case -eq 'bad-hash' -and $trace.verified) { throw 'Signature checked before hash rejection' }
    $shouldDownload = $case -notin 'version', 'manifest', 'invalid'
    if ([bool]$trace.path -ne $shouldDownload) { throw "$case download mismatch" }
    if ([IO.Directory]::GetFileSystemEntries($scratch).Length) { throw "$case left temporary files" }
}

$origin = 'https://downloads.claude.ai/claude-code-releases'
$sha = [Security.Cryptography.SHA256]::Create()
try { $checksum = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::ASCII.GetBytes('fixture'))).Replace('-', '') }
finally { $sha.Dispose() }
$root = Join-Path $PSScriptRoot '..\.qa\portable0429'
$scratch = [IO.Directory]::CreateDirectory((Join-Path $root ('installer ' + [guid]::NewGuid().ToString('N')))).FullName
$protocol = [Net.ServicePointManager]::SecurityProtocol
try {
    Test-InstallCase success '' 1
    Test-InstallCase stable '' 1 stable ARM64
    Test-InstallCase invalid '1' 0 invalid
    Test-InstallCase version 'ccg:integrity 1'
    Test-InstallCase manifest 'ccg:integrity 1'
    Test-InstallCase network 'ccg:network 1'
    Test-InstallCase access 'ccg:access 1'
    Test-InstallCase bad-hash 'ccg:integrity 1'
    Test-InstallCase signature 'ccg:integrity 1'
    Test-InstallCase publisher 'ccg:integrity 1'
    Test-InstallCase launcher 'ccg:changed 1'
    Test-InstallCase path 'ccg:changed 1'
    Test-InstallCase failed 'ccg:failed 1' 1
    Test-InstallCase locked '' 1
} finally {
    [Net.ServicePointManager]::SecurityProtocol = $protocol
    [IO.Directory]::Delete($scratch)
}
Write-Output 'PASS: offline CLI installation, validation, concurrent installs, failures and cleanup'
