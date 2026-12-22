@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 or newer is needed. Get the LTS version from https://nodejs.org and run this again.
  pause
  exit /b 1
)
node server.js --open
pause
