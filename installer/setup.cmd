@echo off
rem Run by LocalAIData-SalienceChat-Setup.exe (IExpress). Unpacks and runs the bridge setup.
set "T=%TEMP%\LocalAIData-SalienceScore-setup"
if exist "%T%" rmdir /s /q "%T%"
mkdir "%T%"
"%SystemRoot%\System32\tar.exe" -xf "%~dp0payload.zip" -C "%T%"
if errorlevel 1 (
  echo Could not unpack the setup. Windows 10 version 1803 or later is required.
  pause
  exit /b 1
)
"%T%\pkg\node.exe" "%T%\pkg\installer\setup.js"
rmdir /s /q "%T%" 2>nul
