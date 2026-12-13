# Builds the pilot package: <Out>\qrprint-agent-<Version>-win-x64.zip (+ .sha256).
# Used by CI on every push and by tagged releases (agent-v*), so both ship the same thing.
#   pwsh agent/tools/package.ps1 -Version 0.1.0 -Out out -Sumatra path\to\SumatraPDF.exe
param(
  [Parameter(Mandatory)] [string] $Version,
  [Parameter(Mandatory)] [string] $Out,
  [Parameter(Mandatory)] [string] $Sumatra
)
$ErrorActionPreference = 'Stop'
$agent = Split-Path $PSScriptRoot -Parent
$name = "qrprint-agent-$Version-win-x64"
$app = Join-Path $Out 'QR Print Agent'
if (Test-Path $app) { Remove-Item $app -Recurse -Force }

# One self-contained exe (no .NET install needed), compressed; native SQLite unpacks on first start.
dotnet publish (Join-Path $agent 'QrPrint.Agent.App') -c Release -r win-x64 --self-contained -nologo `
  -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:EnableCompressionInSingleFile=true `
  -p:DebugType=none -p:Version=$Version -o $app
if ($LASTEXITCODE) { throw "dotnet publish failed ($LASTEXITCODE)" }

Copy-Item $Sumatra (Join-Path $app 'SumatraPDF.exe')
Copy-Item (Join-Path $agent 'package\*') $app
(Get-Content (Join-Path $app 'README.txt') -Raw).Replace('{version}', $Version) | Set-Content (Join-Path $app 'README.txt') -NoNewline

$zip = Join-Path $Out "$name.zip"
if (Test-Path $zip) { Remove-Item $zip }
Compress-Archive -Path $app -DestinationPath $zip
$hash = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  $name.zip" | Set-Content "$zip.sha256" -NoNewline

Get-ChildItem $app | Format-Table Name, @{ n = 'MB'; e = { [math]::Round($_.Length / 1MB, 1) } } -AutoSize
"$name.zip: $([math]::Round((Get-Item $zip).Length / 1MB, 1)) MB, sha256 $hash"
