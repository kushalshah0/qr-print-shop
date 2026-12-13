# Installs (or updates) QR Print Agent for the current Windows user. No admin rights needed.
#   install.cmd                 install or update, then start
#   install.cmd -NoStart        install without starting (CI)
#   install.cmd -Uninstall      remove the app, its shortcut and its start-with-Windows entry
# The pairing and logs live in %LOCALAPPDATA%\QrPrint\Agent and survive updates and uninstalls.
param([switch] $NoStart, [switch] $Uninstall)
$ErrorActionPreference = 'Stop'
$dest = Join-Path $env:LOCALAPPDATA 'Programs\QR Print Agent'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'QR Print Agent.lnk'
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'

# A running copy holds its files open. Stopping it can interrupt a print; the shop presses Reprint if so.
$running = Get-Process QrPrintAgent -ErrorAction SilentlyContinue
if ($running) {
  Write-Host 'Closing the running QR Print Agent...'
  $running | Stop-Process -Force
  $running | Wait-Process -Timeout 10 -ErrorAction SilentlyContinue
}

# Windows can keep a just-closed exe locked for a moment: try again for a few seconds, then say so.
function Retry([scriptblock] $action, [string] $what) {
  for ($i = 1; ; $i++) {
    try { & $action; return }
    catch {
      if ($i -ge 20) { throw "Could not $what ($($_.Exception.Message)). Close QR Print Agent (right-click its icon next to the clock, Quit) and try again." }
      Start-Sleep -Milliseconds 500
    }
  }
}

if ($Uninstall) {
  if (Test-Path $dest) { Retry { Remove-Item $dest -Recurse -Force -ErrorAction Stop } 'remove the app folder' }
  Remove-Item $shortcut -Force -ErrorAction SilentlyContinue
  Remove-ItemProperty $runKey -Name 'QR Print Agent' -ErrorAction SilentlyContinue
  Write-Host 'QR Print Agent removed. Remove this PC on the dashboard (Shop PCs) too.'
  return
}

New-Item -ItemType Directory -Force $dest | Out-Null
Retry { Get-ChildItem $PSScriptRoot | Where-Object { $_.Name -notlike 'install.*' } | Copy-Item -Destination $dest -Recurse -Force -ErrorAction Stop } 'copy the new files'
# Files unzipped from a download carry the "came from the internet" mark, which makes Windows warn on every start.
Get-ChildItem $dest -Recurse -File | Unblock-File

$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($shortcut)
$link.TargetPath = Join-Path $dest 'QrPrintAgent.exe'
$link.WorkingDirectory = $dest
$link.Description = 'Prints QR Print orders on this PC'
$link.Save()

Write-Host "QR Print Agent installed in $dest"
if (-not $NoStart) { Start-Process (Join-Path $dest 'QrPrintAgent.exe') }
