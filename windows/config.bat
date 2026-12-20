@echo off
rem 双击修改用户数据目录，改完会自动重启 FarHaven（远栖）
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0goldcage.ps1" -Action config
if "%errorlevel%"=="0" exit /b 0
pause
exit /b 1
