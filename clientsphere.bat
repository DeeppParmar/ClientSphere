@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"
set "NOPAUSE=1"

if /i "%~1"=="all" goto RUN_ALL
if /i "%~1"=="start" (
  call run.bat
  exit /b %ERRORLEVEL%
)
if /i "%~1"=="check" (
  call test.bat || exit /b 1
  call demo.bat || exit /b 1
  call incident.bat || exit /b 1
  call check.bat || exit /b 1
  exit /b 0
)

:MENU
cls
echo ==================================================
echo   ClientSphere Enterprise CRM Launcher
echo ==================================================
echo   1. Run All - Setup, Verify, and Start Website
echo   2. Start Website and Services (3000, 4000, 8000)
echo   3. Stop Services
echo   4. Run Tests and Checks (Tests, Demo, Incident, Gate)
echo   5. Backup and Restore Database
echo   6. Run Incident Simulation (A15)
echo   7. Run Capstone Demo (12-Point Verification)
echo   0. Exit
echo ==================================================
set "CHOICE="
set /p "CHOICE=Enter choice [0-7]: "
if defined CHOICE set "CHOICE=%CHOICE: =%"

if "%CHOICE%"=="1" goto RUN_ALL
if "%CHOICE%"=="2" (
  call run.bat || goto ERR
  pause
  goto MENU
)
if "%CHOICE%"=="3" (
  call stop.bat
  pause
  goto MENU
)
if "%CHOICE%"=="4" (
  call test.bat || goto ERR
  call demo.bat || goto ERR
  call incident.bat || goto ERR
  call check.bat || goto ERR
  echo.
  echo ALL TESTS AND CHECKS PASSED!
  pause
  goto MENU
)
if "%CHOICE%"=="5" (
  call backup.bat || goto ERR
  call restore.bat || goto ERR
  pause
  goto MENU
)
if "%CHOICE%"=="6" (
  call incident.bat || goto ERR
  echo Incident simulation complete. Check docs\INCIDENT-001.md
  pause
  goto MENU
)
if "%CHOICE%"=="7" (
  call demo.bat || goto ERR
  pause
  goto MENU
)
if "%CHOICE%"=="0" exit /b 0
echo Invalid choice.
pause
goto MENU

:RUN_ALL
echo.
echo === Running Setup, All Checks, and Starting Website ===
call setup.bat || goto ERR
call test.bat || goto ERR
call demo.bat || goto ERR
call incident.bat || goto ERR
call backup.bat || goto ERR
call restore.bat || goto ERR
call check.bat || goto ERR
call run.bat || goto ERR
echo.
echo === EVERYTHING PASSED AND LIVE SERVICES STARTED ===
if /i "%~1"=="all" exit /b 0
pause
goto MENU

:ERR
echo.
echo [ERROR] A step failed! Check output above.
if /i "%~1"=="all" exit /b 1
pause
goto MENU
