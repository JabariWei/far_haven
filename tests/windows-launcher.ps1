# Offline contract test for the slimmed windows/goldcage.ps1 wrapper.
$ErrorActionPreference = 'Stop'
$script = Join-Path (Split-Path -Parent $PSScriptRoot) 'windows\goldcage.ps1'
. $script

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("goldcage-win-test-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
    $fake = Join-Path $tmp 'goldcage-server.exe'
    Set-Content -Path $fake -Value 'stub' -NoNewline
    $env:GOLDCAGE_BIN = $fake
    if ((Find-Goldcage) -ne $fake) {
        throw "Find-Goldcage did not honor GOLDCAGE_BIN"
    }
    $env:GOLDCAGE_BIN = $null

    if (-not (Get-Command Get-Browser -ErrorAction SilentlyContinue)) {
        throw "Get-Browser helper missing"
    }
    if (-not (Get-Command Update-DesktopShortcut -ErrorAction SilentlyContinue)) {
        throw "Update-DesktopShortcut helper missing"
    }
    if (-not (Get-Command Ensure-Docker -ErrorAction SilentlyContinue)) {
        throw "Ensure-Docker helper missing"
    }
    Write-Host 'windows-launcher: OK'
} finally {
    $env:GOLDCAGE_BIN = $null
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
