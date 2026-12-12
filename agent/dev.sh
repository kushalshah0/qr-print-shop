#!/usr/bin/env bash
# Run a command in the .NET 10 SDK container, from agent/, as the current user.
#   agent/dev.sh dotnet test
#   agent/dev.sh dotnet run --project QrPrint.Agent.Cli -- run
# NuGet packages are cached in the qrprint-nuget volume; the Cli's pairing lives in agent/.cli-data.
set -euo pipefail
cd "$(dirname "$0")"
docker volume create qrprint-nuget >/dev/null
# The volume starts root-owned; hand it to this user once.
docker run --rm -v qrprint-nuget:/nuget alpine chown "$(id -u):$(id -g)" /nuget >/dev/null
tty=()
[[ -t 0 && -t 1 ]] && tty=(-it)
exec docker run --rm "${tty[@]}" \
  --user "$(id -u):$(id -g)" \
  -e HOME=/tmp/home -e DOTNET_CLI_HOME=/tmp/home -e NUGET_PACKAGES=/nuget \
  -e DOTNET_CLI_TELEMETRY_OPTOUT=1 -e DOTNET_NOLOGO=1 -e DOTNET_SKIP_FIRST_TIME_EXPERIENCE=1 \
  -e QRPRINT_DATA="${QRPRINT_DATA:-/src/.cli-data}" \
  -v qrprint-nuget:/nuget -v "$PWD:/src" -w /src \
  mcr.microsoft.com/dotnet/sdk:10.0 "$@"
