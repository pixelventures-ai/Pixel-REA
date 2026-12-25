#!/bin/bash
# Compiles the PowerBuilder engine. build.sh DOTNET OUTDIR
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(dirname "$1")"
REFS="$(ls -d "$ROOT"/packs/Microsoft.NETCore.App.Ref/10.*/ref/net10.0 | tail -1)"
mkdir -p "$2"
SOURCES=()
while IFS= read -r file; do SOURCES+=("$file"); done < <(find src -name '*.cs' | sort)
LIBS=()
for lib in "$REFS"/*.dll; do LIBS+=("-r:$lib"); done
"$1" "$(ls "$ROOT"/sdk/10.*/Roslyn/bincore/csc.dll | tail -1)" -nologo -noconfig -optimize+ -target:exe \
  -nowarn:CS0649,CS0169,CS0414,CS0618,CS0219,CS8632 -out:"$2/pbread.dll" "${LIBS[@]}" "${SOURCES[@]}"
cp tables/*.bin "$2/"
cp LICENSE "$2/"
echo '{"runtimeOptions":{"tfm":"net10.0","framework":{"name":"Microsoft.NETCore.App","version":"10.0.0"},"configProperties":{"System.Globalization.Invariant":true}}}' >"$2/pbread.runtimeconfig.json"
