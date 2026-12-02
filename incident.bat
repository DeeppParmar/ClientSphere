@echo off
cd /d "%~dp0"
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts\bats.ps1 incident || exit /b 1
if not defined NOPAUSE pause
