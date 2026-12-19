#requires -Version 5.1
[CmdletBinding(SupportsShouldProcess)]
param()

& (Join-Path $PSScriptRoot 'install.ps1') -Uninstall -WhatIf:$WhatIfPreference
