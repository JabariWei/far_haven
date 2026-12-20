@echo off
chcp 65001 >nul
setlocal
rem 隐私自检，并显示真机信息方便对比
cd /d "%~dp0.." || goto failed
echo ############ 容器内看到的信息 ############
docker compose exec -u root desktop /usr/local/bin/box-check
set "checkResult=%errorlevel%"
echo.
echo ############ 真机信息（仅显示在你屏幕上，用于对比） ############
powershell -NoProfile -Command "$ErrorActionPreference = 'Stop'; Get-CimInstance Win32_BIOS | Format-List SerialNumber; Get-CimInstance Win32_ComputerSystemProduct | Format-List Name,UUID; Get-NetAdapter | Format-Table Name,MacAddress -AutoSize" || goto failed
pause
exit /b %checkResult%
:failed
pause
exit /b 1
