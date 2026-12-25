#!/bin/bash
# Sets up Pixel-REA on an Apple silicon Mac, from nothing: Java 21, Node, .NET, REA, Ghidra, zword, ILSpy,
# Vineflower, the pixel-rea command, and the skill for Claude and Antigravity. Safe to run again; it skips whatever is already right.
# Every download is pinned to one version and checked against the checksum written here.
set -euo pipefail

ZWORD_VERSION=0.2.4
ZWORD_SHA256=ed4fc73bfc40b5ebf6b3590a2a4677ba171c714743fe470ae47fe666f948d067
GHIDRA_VERSION=12.1.4
GHIDRA_FILE=ghidra_12.1.4_PUBLIC_20260921.zip
GHIDRA_SHA256=ddac49f903da9d5bac833e5cc79395098b9c33cfd3279be5f31bd00387d2d4db
ILSPY_VERSION=11.3.0.10298
ILSPY_SHA256=5c4ca58e1ce27bcf7fc1b3b73afdf97e40a7132647e59f5d8577c4d0605663c4
NETFX_VERSION=1.0.3 # Microsoft's reference files for .NET Framework 4.8; ILSpy looks types up in them
NETFX_SHA256=8a7e348538e7eb91351696911689f49e3d4f63f8bab517432bbe159b8b1104a2
VINEFLOWER_VERSION=1.12.0
VINEFLOWER_SHA256=1dfcfe974395734fa467ce620661c7623d05ba83670de0529b1fbd63ff548b9d
REA_VERSION=6.8.0 # the lock file in engines/rea decides; this is checked against it below

REPO="$(cd "$(dirname "$0")" && pwd -P)"
OPT="$HOME/.local/opt/pixel-rea"
STATE="$HOME/.pixel-rea"
ZWORD_DIR="$OPT/zword-$ZWORD_VERSION"
REA_DIR="$OPT/rea-$REA_VERSION"
GHIDRA_DIR="$HOME/Applications/ghidra_${GHIDRA_VERSION}_PUBLIC"
ILSPY_DIR="$OPT/ilspy-$ILSPY_VERSION"
NETFX_DIR="$OPT/netfx48-refs-$NETFX_VERSION"
VINEFLOWER_DIR="$OPT/vineflower-$VINEFLOWER_VERSION"

say() { printf '\n== %s\n' "$1"; }
fail() { printf '\nSTOPPED: %s\n' "$1" >&2; exit 1; }

[ "$(uname -sm)" = "Darwin arm64" ] || fail "this installer is for Apple silicon Macs."
xcode-select -p >/dev/null 2>&1 || fail "Apple's command line tools are missing. Run: xcode-select --install   Then run this again."
command -v brew >/dev/null || fail "Homebrew is missing. Install it from https://brew.sh (it asks for the Mac's password), then run this again."

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
fetch() { # fetch URL SHA256 FILE
  curl -fL --retry 3 --progress-bar -o "$WORK/$3" "$1"
  echo "$2  $WORK/$3" | shasum -a 256 -c - >/dev/null || fail "$3 does not match its checksum. Nothing was installed from it."
}

say "Java 21, Node and .NET"
JAVA_DIR="$(brew --prefix)/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home"
[ -x "$JAVA_DIR/bin/java" ] || brew install openjdk@21
command -v npm >/dev/null || brew install node
"$JAVA_DIR/bin/java" -version 2>&1 | head -1
echo "node $(node --version)"
find_dotnet() { # any Homebrew .NET that can run ILSpy (version 10 or newer)
  for d in "$(brew --prefix)/opt/dotnet@10/libexec/dotnet" "$(brew --prefix)/opt/dotnet/libexec/dotnet"; do
    if [ -x "$d" ] && "$d" --list-runtimes | grep -qE '^Microsoft\.NETCore\.App [1-9][0-9]\.'; then echo "$d"; return 0; fi
  done
  return 1
}
DOTNET="$(find_dotnet)" || { brew install dotnet@10; DOTNET="$(find_dotnet)" || fail ".NET did not install."; }
echo "dotnet $("$DOTNET" --version)"

say "zword $ZWORD_VERSION"
if [ ! -x "$ZWORD_DIR/zword" ]; then
  NAME="zword-v$ZWORD_VERSION-aarch64-apple-darwin"
  fetch "https://github.com/sai2fast/zword/releases/download/v$ZWORD_VERSION/$NAME.tar.gz" "$ZWORD_SHA256" zword.tar.gz
  tar -xzf "$WORK/zword.tar.gz" -C "$WORK"
  mkdir -p "$ZWORD_DIR"
  cp "$WORK/$NAME/LICENSE" "$WORK/$NAME/THIRD-PARTY-NOTICES.txt" "$WORK/$NAME/zword" "$ZWORD_DIR/"
fi
"$ZWORD_DIR/zword" --version

say "ILSpy $ILSPY_VERSION and Vineflower $VINEFLOWER_VERSION"
NUGET=https://api.nuget.org/v3-flatcontainer
if [ ! -f "$ILSPY_DIR/ilspycmd.dll" ]; then
  fetch "$NUGET/ilspycmd.any/$ILSPY_VERSION/ilspycmd.any.$ILSPY_VERSION.nupkg" "$ILSPY_SHA256" ilspy.zip
  unzip -q "$WORK/ilspy.zip" 'tools/net10.0/any/*' -d "$WORK/ilspy"
  mkdir -p "$ILSPY_DIR"
  cp -R "$WORK/ilspy/tools/net10.0/any/." "$ILSPY_DIR/"
fi
if [ ! -f "$NETFX_DIR/v4.8/mscorlib.dll" ]; then
  NAME=microsoft.netframework.referenceassemblies.net48
  fetch "$NUGET/$NAME/$NETFX_VERSION/$NAME.$NETFX_VERSION.nupkg" "$NETFX_SHA256" netfx.zip
  unzip -q "$WORK/netfx.zip" -d "$WORK/netfx"
  mkdir -p "$NETFX_DIR"
  cp -R "$WORK/netfx/build/.NETFramework/v4.8" "$NETFX_DIR/"
fi
if [ ! -f "$VINEFLOWER_DIR/vineflower.jar" ]; then
  fetch "https://github.com/Vineflower/vineflower/releases/download/$VINEFLOWER_VERSION/vineflower-$VINEFLOWER_VERSION.jar" "$VINEFLOWER_SHA256" vineflower.jar
  mkdir -p "$VINEFLOWER_DIR"
  cp "$WORK/vineflower.jar" "$VINEFLOWER_DIR/"
fi
DOTNET_ROLL_FORWARD=LatestMajor "$DOTNET" "$ILSPY_DIR/ilspycmd.dll" --disable-updatecheck --version | head -1
"$JAVA_DIR/bin/java" -jar "$VINEFLOWER_DIR/vineflower.jar" --help 2>&1 | head -1 | tr -d '='

say "REA $REA_VERSION (a private copy; any other REA on this Mac is left alone)"
grep -q "\"rea-agents\": \"$REA_VERSION\"" "$REPO/engines/rea/package.json" || fail "engines/rea/package.json does not ask for REA $REA_VERSION."
if [ ! -f "$REA_DIR/.ready" ]; then
  mkdir -p "$REA_DIR"
  cp "$REPO/engines/rea/package.json" "$REPO/engines/rea/package-lock.json" "$REA_DIR/"
  (cd "$REA_DIR" && npm ci --ignore-scripts --engine-strict --no-audit --no-fund) || fail "REA did not install. If it names a Node version, run: brew upgrade node"
  touch "$REA_DIR/.ready"
fi
"$REA_DIR/node_modules/.bin/rea" --version

say "Ghidra $GHIDRA_VERSION"
if [ ! -f "$GHIDRA_DIR/ghidraRun" ]; then
  fetch "https://github.com/NationalSecurityAgency/ghidra/releases/download/Ghidra_${GHIDRA_VERSION}_build/$GHIDRA_FILE" "$GHIDRA_SHA256" ghidra.zip
  mkdir -p "$HOME/Applications"
  unzip -q "$WORK/ghidra.zip" -d "$WORK/ghidra"
  mv "$WORK/ghidra/ghidra_${GHIDRA_VERSION}_PUBLIC" "$GHIDRA_DIR"
fi
if [ ! -x "$GHIDRA_DIR/Ghidra/Features/Decompiler/build/os/mac_arm_64/decompile" ] &&
   [ ! -x "$GHIDRA_DIR/Ghidra/Features/Decompiler/os/mac_arm_64/decompile" ]; then
  echo "Building Ghidra's Mac decompiler (Ghidra's download does not include it)..."
  (cd "$GHIDRA_DIR/support/gradle" && JAVA_HOME="$JAVA_DIR" ./gradlew --no-daemon -q buildNatives) || fail "Ghidra's Mac decompiler did not build."
fi
echo "Ghidra is at $GHIDRA_DIR"

say "The pixel-rea command and skill"
link() { # link SOURCE TARGET: never replaces anything that is not already a link
  if [ -e "$2" ] && [ ! -L "$2" ]; then fail "$2 already exists and is not a link. Move it away first."; fi
  ln -sfn "$1" "$2"
}
mkdir -p "$HOME/.local/bin" "$HOME/.claude/skills" "$HOME/.gemini/config/skills" "$STATE"
chmod 700 "$STATE"
chmod +x "$REPO/skill/scripts/pixel_rea.py"
link "$REPO/skill/scripts/pixel_rea.py" "$HOME/.local/bin/pixel-rea"
link "$REPO/skill" "$HOME/.claude/skills/pixel-rea"
link "$REPO/skill" "$HOME/.gemini/config/skills/pixel-rea" # Antigravity: its app and its command line both read this
cat >"$STATE/config.json" <<EOF
{
 "zword": {"version": "$ZWORD_VERSION", "path": "$ZWORD_DIR/zword"},
 "rea": {"version": "$REA_VERSION", "path": "$REA_DIR/node_modules/.bin/rea"},
 "ghidra": {"version": "$GHIDRA_VERSION", "path": "$GHIDRA_DIR"},
 "java": {"version": "21", "path": "$JAVA_DIR"},
 "dotnet": {"version": "$("$DOTNET" --version)", "path": "$DOTNET"},
 "ilspy": {"version": "$ILSPY_VERSION", "path": "$ILSPY_DIR/ilspycmd.dll"},
 "netfx": {"version": "$NETFX_VERSION", "path": "$NETFX_DIR/v4.8"},
 "vineflower": {"version": "$VINEFLOWER_VERSION", "path": "$VINEFLOWER_DIR/vineflower.jar"}
}
EOF

say "Installed"
case ":$PATH:" in
  *":$HOME/.local/bin:"*) echo "Command: pixel-rea" ;;
  *) echo "Command: $HOME/.local/bin/pixel-rea   (that folder is not on this Mac's PATH, so use the full path)" ;;
esac
echo "Now prove it works: $REPO/check.sh"
