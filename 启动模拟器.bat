@echo off
setlocal
title Phone Simulator (self-built)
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

REM Remote debugging is OFF by default (a debug port lets any local process drive
REM the app). To enable it for development, set PHONEBOX_DEBUG_PORT=9333 first.
set DEBUGFLAG=
if not "%PHONEBOX_DEBUG_PORT%"=="" set DEBUGFLAG=--remote-debugging-port=%PHONEBOX_DEBUG_PORT%

if "%~1"=="" (
  node_modules\electron\dist\electron.exe . %DEBUGFLAG%
) else (
  node_modules\electron\dist\electron.exe . "%~1" %DEBUGFLAG%
)
