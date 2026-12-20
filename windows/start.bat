@echo off
rem 双击启动 FarHaven（远栖）（第一次运行会生成配置、询问代理端口和数据目录）
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0goldcage.ps1" -Action start
if "%errorlevel%"=="0" exit /b 0
pause
exit /b 1
