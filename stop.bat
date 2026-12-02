@echo off
cd /d "%~dp0"
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts\bats.ps1 stop
if not defined NOPAUSE pause
