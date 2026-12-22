# Embedded in ccg.exe. Follow Anthropic's native Windows distribution layout
# without evaluating downloaded PowerShell or using the active project as cwd.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$base = 'https://downloads.claude.ai/claude-code-releases'
$channel = $env:CCG_INSTALL_CHANNEL
if ($channel -notin 'latest', 'stable') { exit 1 }
$platform = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'win32-arm64' } else { 'win32-x64' }
$launcher = Join-Path $env:USERPROFILE '.local\bin\claude.exe'
$failure = 'network'
$directory = $null
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $version = (Invoke-RestMethod -Uri "$base/latest" -MaximumRedirection 0 -TimeoutSec 25).Trim()
    $failure = 'integrity'
    if ($version -notmatch '^[0-9]+\.[0-9]+\.[0-9]+$') { throw 'Invalid release' }
    $failure = 'network'
    $manifest = Invoke-RestMethod -Uri "$base/$version/manifest.json" -MaximumRedirection 0 -TimeoutSec 25
    $failure = 'integrity'
    $expected = $manifest.platforms.$platform.checksum
    if ($expected -notmatch '^[a-f0-9]{64}$') { throw 'Invalid manifest' }

    $failure = 'access'
    $directory = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('ccg-' + [Guid]::NewGuid().ToString('N')))
    $binary = Join-Path $directory.FullName 'claude.exe'
    $failure = 'network'
    [Console]::WriteLine('ccg:downloading')
    Invoke-WebRequest -UseBasicParsing -Uri "$base/$version/$platform/claude.exe" -MaximumRedirection 0 -OutFile $binary -TimeoutSec 480
    $failure = 'integrity'
    [Console]::WriteLine('ccg:verifying')
    if ((Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash -ne $expected) { throw 'Checksum mismatch' }
    $signature = Get-AuthenticodeSignature -LiteralPath $binary
    if ($signature.Status -ne 'Valid' -or
        $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -ne 'Anthropic, PBC') {
        throw 'Unexpected publisher'
    }

    $failure = 'changed'
    if ((Test-Path -LiteralPath $launcher) -or (Get-Command claude.exe -CommandType Application -ErrorAction SilentlyContinue)) {
        throw 'Installation changed'
    }
    $failure = 'failed'
    [Console]::WriteLine('ccg:installing')
    & $binary install $channel
    if ($LASTEXITCODE -ne 0) { throw 'Installation failed' }
} catch {
    if ($_.Exception -is [UnauthorizedAccessException]) { $failure = 'access' }
    [Console]::Error.WriteLine("ccg:$failure")
    exit 1
} finally {
    if ($directory) {
        Remove-Item -LiteralPath $binary -Force -ErrorAction SilentlyContinue
        try { [IO.Directory]::Delete($directory.FullName) } catch [IO.IOException] {} catch [UnauthorizedAccessException] {}
    }
}
