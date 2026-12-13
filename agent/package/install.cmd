@echo off
rem Double-click to install or update QR Print Agent (runs install.ps1 without changing the PC's script policy).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
if errorlevel 1 (
  echo.
  echo Installation failed. Send a photo of this window to QR Print support.
  if not defined CI pause
  exit /b 1
)
