@echo off
REM Secure Exam Portal - Teacher Host starter for Windows.
cd /d "%~dp0"

where node >nul 2>nul
if %ERRORLEVEL% neq 0 (
  echo.
  echo   Node.js was not found on this computer.
  echo   Install Node.js LTS from https://nodejs.org first, then run this file again.
  echo.
  pause
  exit /b 1
)

echo Starting the Secure Exam Portal host...
node server.js
pause
