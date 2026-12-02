@echo off
if "%~1"=="" (echo Usage: git-push.bat "type: message" & pause & exit /b 1)
git add -A
git commit -m "%~1"
git push
pause
