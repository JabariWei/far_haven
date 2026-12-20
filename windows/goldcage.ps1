param(
    [ValidateSet('start', 'config', 'rebuild', 'stop')]
    [string]$Action = 'start',
    [string]$Instance = 'default'
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

function Find-Goldcage {
    if ($env:GOLDCAGE_BIN -and (Test-Path $env:GOLDCAGE_BIN)) { return $env:GOLDCAGE_BIN }
    foreach ($candidate in @(
        (Join-Path $Root 'target\release\goldcage-server.exe'),
        (Join-Path $Root 'target\debug\goldcage-server.exe')
    )) {
        if (Test-Path $candidate) { return $candidate }
    }
    $cmd = Get-Command goldcage-server -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    if (Get-Command cargo -ErrorAction SilentlyContinue) {
        Write-Host '正在构建 goldcage-server...'
        & cargo build --release --bin goldcage-server
        if ($LASTEXITCODE -ne 0) { throw '构建 goldcage-server 失败' }
        return (Join-Path $Root 'target\release\goldcage-server.exe')
    }
    throw '未找到 goldcage-server.exe，请先安装 Rust 并运行 cargo build --release --bin goldcage-server'
}

function Ensure-Docker {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & docker info *> $null
    $ok = ($LASTEXITCODE -eq 0)
    $ErrorActionPreference = $prev
    if ($ok) { return }
    $exe = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
    if (-not (Test-Path $exe)) { throw '未找到 Docker Desktop' }
    Write-Host '正在启动 Docker Desktop...'
    Start-Process $exe | Out-Null
    for ($i = 0; $i -lt 60; $i++) {
        Start-Sleep -Seconds 2
        $ErrorActionPreference = 'Continue'
        & docker info *> $null
        $ok = ($LASTEXITCODE -eq 0)
        $ErrorActionPreference = $prev
        if ($ok) { return }
    }
    throw '等待 Docker Desktop 超时'
}

function Get-Browser {
    foreach ($p in @(
        "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
        "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
        "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
        "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
    )) {
        if (Test-Path $p) { return $p }
    }
    return $null
}

function Update-DesktopShortcut {
    param([int]$Port)
    $desktop = [Environment]::GetFolderPath('Desktop')
    $lnk = Join-Path $desktop 'FarHaven（远栖）.lnk'
    if (Test-Path $lnk) {
        $item = Get-Item $lnk -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { return }
    }
    $browser = Get-Browser
    if (-not $browser) { return }
    $shell = New-Object -ComObject WScript.Shell
    $sc = $shell.CreateShortcut($lnk)
    $sc.TargetPath = $browser
    $sc.Arguments = "--app=http://127.0.0.1:$Port/ --start-maximized"
    $sc.Description = 'FarHaven（远栖）'
    $icon = Join-Path $Root 'docs\assets\farhaven.ico'
    if (Test-Path $icon) { $sc.IconLocation = $icon }
    $sc.Save()
}

if ($MyInvocation.InvocationName -eq '.') { return }

$gc = Find-Goldcage
switch ($Action) {
    'start' {
        Ensure-Docker
        if (-not (Test-Path '.env') -and -not (Test-Path 'instances')) {
            & $gc init-default
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        }
        & $gc start $Instance
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        if ($env:NO_BROWSER -ne '1') {
            $envPath = if ($Instance -eq 'default') { '.env' } else { "instances\$Instance\.env" }
            $portStr = & $gc env get $envPath DESKTOP_PORT
            $port = if ($portStr) { [int]$portStr } else { 3000 }
            $browser = Get-Browser
            if ($browser) {
                Start-Process $browser -ArgumentList "--app=http://127.0.0.1:$port/ --start-maximized" | Out-Null
            } else {
                Start-Process "http://127.0.0.1:$port/" | Out-Null
            }
            Update-DesktopShortcut -Port $port
        }
    }
    'stop' {
        & $gc stop $Instance
        exit $LASTEXITCODE
    }
    'config' {
        $dir = Read-Host '数据目录（留空不改，- 使用内部卷）'
        $proxy = Read-Host '上游代理（留空不改，格式 端口 或 IP:端口）'
        $cliArgs = @('config', $Instance)
        if ($dir) { $cliArgs += @('--data-dir', $dir) }
        if ($proxy) { $cliArgs += @('--proxy', $proxy) }
        & $gc @cliArgs
        exit $LASTEXITCODE
    }
    'rebuild' {
        Ensure-Docker
        & $gc rebuild $Instance
        exit $LASTEXITCODE
    }
}
