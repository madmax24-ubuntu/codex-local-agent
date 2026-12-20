@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
if /i "%~1"=="--check" set "CLA_SETUP_ONLY=1"
if /i "%~1"=="--configure" set "CLA_CONFIGURE=1"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\bootstrap.ps1"
if errorlevel 1 (
    echo Setup failed. Check the message above and run Start-Windows.cmd again.
    pause
    exit /b 1
)
