@echo off
setlocal
title Install Electron runtime
cd /d "%~dp0"

set MIRROR=https://npmmirror.com/mirrors/electron/
set VER=45.6.1
set PKG=electron-v%VER%-win32-x64.zip
set DEST=node_modules\electron\dist

if exist "%DEST%\electron.exe" (
  echo [OK] Electron runtime already present.
  exit /b 0
)

echo Downloading %PKG% ...
if not exist "tmp" mkdir tmp
curl -L --max-time 570 -o "tmp\%PKG%" "%MIRROR%/%VER%/%PKG%"
if errorlevel 1 (
  echo [ERROR] download failed
  pause
  exit /b 1
)

echo Extracting ...
if exist "%DEST%" rmdir /s /q "%DEST%"
powershell -NoProfile -Command "Expand-Archive -Path 'tmp\%PKG%' -DestinationPath '%DEST%' -Force"
if errorlevel 1 (
  echo [ERROR] extract failed
  pause
  exit /b 1
)

echo Writing path.txt ...
> node_modules\electron\path.txt echo electron.exe

echo.
echo [DONE] Electron runtime installed.
pause
