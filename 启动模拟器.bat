@echo off
setlocal
title Android Simulator (self-built)
cd /d "%~dp0"

REM Electron must NOT run in Node-only mode; some environments set this globally.
set ELECTRON_RUN_AS_NODE=

if not exist "node_modules\electron\dist\electron.exe" (
  echo.
  echo [ERROR] Electron runtime missing.
  echo Run:  install-electron-runtime.bat
  echo.
  pause
  exit /b 1
)

if "%~1"=="" (
  node_modules\electron\dist\electron.exe . --remote-debugging-port=9333
) else (
  node_modules\electron\dist\electron.exe . "%~1" --remote-debugging-port=9333
)
