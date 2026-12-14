@echo off
rem Started by Chrome (native messaging). Uses the bundled Node.js when installed,
rem or Node.js from PATH in a development checkout.
if exist "%~dp0node\node.exe" (
  "%~dp0node\node.exe" "%~dp0host.js" %*
) else (
  node "%~dp0host.js" %*
)
