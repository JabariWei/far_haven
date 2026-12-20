@echo off
rem 双击：下载最新的基础镜像并重建桌面镜像，然后用新镜像重启 FarHaven（远栖）（登录状态在数据卷里，不会丢）
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0goldcage.ps1" -Action rebuild
if "%errorlevel%"=="0" exit /b 0
pause
exit /b 1
