# Builds the Microsoft Store package: <Out>\qrprint-agent-<Version>-win-x64.msix (unsigned; the Store signs it).
# Needs the Windows SDK (makeappx, makepri), which GitHub's Windows runners have.
#   pwsh agent/tools/package-msix.ps1 -Version 0.1.0 -Out out -Sumatra path\to\SumatraPDF.exe `
#     -IdentityName 12345Shop.QRPrintAgent -Publisher 'CN=...' -PublisherDisplayName 'Your name'
# The three identity values are on the app's Partner Center page (Product management, Product identity).
# Without them the package gets placeholder values: fine for testing, rejected by the Store.
param(
  [Parameter(Mandatory)] [string] $Version,
  [Parameter(Mandatory)] [string] $Out,
  [Parameter(Mandatory)] [string] $Sumatra,
  [string] $IdentityName = 'QrPrint.Agent.Dev',
  [string] $Publisher = 'CN=QrPrintDev',
  [string] $PublisherDisplayName = 'QR Print'
)
$ErrorActionPreference = 'Stop'
$agent = Split-Path $PSScriptRoot -Parent
$name = "qrprint-agent-$Version-win-x64"

# MSIX versions are four numbers and the Store wants the last one 0: 0.1.0 and 0.1.0-ci.7 both become 0.1.0.0.
if ($Version -notmatch '^(\d+)\.(\d+)\.(\d+)') { throw "Version must start with X.Y.Z: $Version" }
$msixVersion = "$($Matches[1]).$($Matches[2]).$($Matches[3]).0"

function Find-SdkTool([string] $exe) {
  $found = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.*\x64\$exe" -ErrorAction SilentlyContinue |
    Sort-Object { [version]$_.Directory.Parent.Name } | Select-Object -Last 1
  if (-not $found) { throw "$exe not found: install the Windows SDK" }
  $found.FullName
}
$makeappx = Find-SdkTool 'makeappx.exe'
$makepri = Find-SdkTool 'makepri.exe'

$layout = Join-Path $Out 'msix-layout'
if (Test-Path $layout) { Remove-Item $layout -Recurse -Force }

# A plain folder, not single-file: the package is compressed already and installs files in place.
dotnet publish (Join-Path $agent 'QrPrint.Agent.App') -c Release -r win-x64 --self-contained -nologo `
  -p:DebugType=none -p:Version=$Version -o $layout
if ($LASTEXITCODE) { throw "dotnet publish failed ($LASTEXITCODE)" }

Copy-Item $Sumatra (Join-Path $layout 'SumatraPDF.exe')
Copy-Item (Join-Path $agent 'package\THIRD-PARTY.txt') $layout
Copy-Item (Join-Path $agent 'msix\Assets') $layout -Recurse

$manifest = (Get-Content (Join-Path $agent 'msix\Package.appxmanifest') -Raw).
  Replace('{IdentityName}', $IdentityName).
  Replace('{Publisher}', [Security.SecurityElement]::Escape($Publisher)).
  Replace('{PublisherDisplayName}', [Security.SecurityElement]::Escape($PublisherDisplayName)).
  Replace('{Version}', $msixVersion)
Set-Content (Join-Path $layout 'AppxManifest.xml') $manifest -Encoding utf8

# resources.pri lets Windows pick Square44x44Logo.targetsize-32.png etc. for Assets\Square44x44Logo.png.
$priConfig = Join-Path $Out 'priconfig.xml'
& $makepri createconfig /cf $priConfig /dq en-US /pv 10.0.0 /o | Out-Null
if ($LASTEXITCODE) { throw "makepri createconfig failed ($LASTEXITCODE)" }
& $makepri new /pr $layout /cf $priConfig /mn (Join-Path $layout 'AppxManifest.xml') /of (Join-Path $layout 'resources.pri') /o | Out-Null
if ($LASTEXITCODE) { throw "makepri new failed ($LASTEXITCODE)" }

$msix = Join-Path $Out "$name.msix"
& $makeappx pack /d $layout /p $msix /o
if ($LASTEXITCODE) { throw "makeappx failed ($LASTEXITCODE)" }

"$name.msix: $([math]::Round((Get-Item $msix).Length / 1MB, 1)) MB, package version $msixVersion, identity $IdentityName"
