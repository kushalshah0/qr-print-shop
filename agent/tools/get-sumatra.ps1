# Downloads the pinned SumatraPDF build, checks its SHA-256 and saves it as <Dest>\SumatraPDF.exe.
# SumatraPDF is GPLv3 (https://github.com/sumatrapdfreader/sumatrapdf); it ships unmodified next to the agent.
#   pwsh agent/tools/get-sumatra.ps1 -Dest out [-Arch 64|arm64]
param(
  [Parameter(Mandatory)] [string] $Dest,
  [ValidateSet('64', 'arm64')] [string] $Arch = '64'
)
$ErrorActionPreference = 'Stop'
$Version = '3.6.1'
$Sha256 = @{
  '64'    = '98b33a518d42986856d225064b0cd2d3643ecf78cbf84ab873d26cc51877a544'
  'arm64' = 'f21091ca6741e4049b0ca375121708a7959803d39336f0468084808943667ffe'
}

$zip = Join-Path ([IO.Path]::GetTempPath()) "SumatraPDF-$Version-$Arch.zip"
Invoke-WebRequest "https://www.sumatrapdfreader.org/dl/rel/$Version/SumatraPDF-$Version-$Arch.zip" -OutFile $zip
$actual = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actual -ne $Sha256[$Arch]) { throw "SumatraPDF checksum mismatch: $actual" }

New-Item -ItemType Directory -Force $Dest | Out-Null
$unpacked = Join-Path ([IO.Path]::GetTempPath()) "sumatra-$Arch"
Expand-Archive $zip -DestinationPath $unpacked -Force
Move-Item (Join-Path $unpacked "SumatraPDF-$Version-$Arch.exe") (Join-Path $Dest 'SumatraPDF.exe') -Force
Remove-Item $zip, $unpacked -Recurse -Force
Write-Host "SumatraPDF $Version ($Arch) -> $(Join-Path $Dest 'SumatraPDF.exe')"
