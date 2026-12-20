@echo off
chcp 65001 >nul
cd /d "%~dp0.." || goto failed
docker compose stop || goto failed
echo FarHaven（远栖） 已停止（登录状态和设置会保留）。
timeout /t 3 >nul
exit /b 0
:failed
pause
exit /b 1
