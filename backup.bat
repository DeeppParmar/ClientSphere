@echo off
cd /d "%~dp0"
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts\backup.ps1 || exit /b 1
if not defined NOPAUSE pause
