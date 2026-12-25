#!/bin/bash
# Proves Pixel-REA works on this Mac, in about a minute: the rules, every engine on a small program with known
# answers (ordinary code, .NET, Java, PowerBuilder, FoxPro and Visual Basic), and the lock that keeps client files off the internet.
set -uo pipefail
cd "$(dirname "$0")"
TOOL="$PWD/skill/scripts/pixel_rea.py"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
export PIXEL_REA_CASES="$WORK/cases"
BAD=0
result() { if [ "$1" = 0 ]; then echo "PASS  $2"; else echo "FAIL  $2"; BAD=1; fi; }
has() { grep -qE "$1" "$2"; }

python3 -m unittest discover -s tests >"$WORK/rules.txt" 2>&1
result $? "the rules (tests/test_rules.py)"
clang -O1 -o "$WORK/orders" tests/sample.c
result $? "test program built"

"$TOOL" open "$WORK/orders" >"$WORK/open.txt" 2>&1
result $? "zword read the whole program"
"$TOOL" find "$WORK/orders" "fee %d" >"$WORK/find.txt" 2>&1 && has "used by .*main" "$WORK/find.txt"
result $? "a text on screen leads to the function that uses it"
python3 -I - "$TOOL" >"$WORK/names.txt" 2>&1 <<'PY'
import importlib.util, subprocess, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("tool", sys.argv[1]); tool = importlib.util.module_from_spec(spec); spec.loader.exec_module(tool)
have = subprocess.run([tool.engine("zword")["path"], "--help"], capture_output=True, text=True).stdout
missing = [name for name in sorted(tool.ASK) if f"\n  {name} " not in have]
print("missing:", missing); sys.exit(bool(missing))
PY
result $? "every question the tool allows exists in this zword"
"$TOOL" fill "$WORK/orders" >"$WORK/fill.txt" 2>&1 && has "whole-program run: done" "$WORK/fill.txt"
result $? "Ghidra read the whole program through REA"
has "still incomplete: +0$" "$WORK/fill.txt"
result $? "no function left incomplete"

"$TOOL" show "$WORK/orders" _late_fee_cents --both >"$WORK/fee.txt" 2>&1
result $? "both engines answered for one function"
[ "$(grep -cE 'engine: (zword|ghidra)' "$WORK/fee.txt")" = 2 ] && [ "$(grep -cE '2500|0x9c4' "$WORK/fee.txt")" -ge 2 ]
result $? "both found the known minimum fee (2500)"

path_of() { python3 -I -c 'import json,os,sys; print(json.load(open(os.path.expanduser("~/.pixel-rea/config.json")))[sys.argv[1]]["path"])' "$1"; }
DOTNET="$(path_of dotnet)"; REFS="$(path_of netfx)"; JAVA_BIN="$(path_of java)/bin"
csc() { DOTNET_CLI_TELEMETRY_OPTOUT=1 "$DOTNET" "$(ls "$(dirname "$DOTNET")"/sdk/*/Roslyn/bincore/csc.dll | tail -1)" -nologo -noconfig -nostdlib+ -target:library \
  -r:"$REFS/mscorlib.dll" -r:"$REFS/System.dll" -r:"$REFS/System.Drawing.dll" -r:"$REFS/System.Windows.Forms.dll" "$@"; }
mkdir -p "$WORK/net" "$WORK/java"
{ csc -out:"$WORK/net/Billing.dll" tests/Orders.cs && "$JAVA_BIN/javac" --release 8 -nowarn -d "$WORK/java/classes" tests/Orders.java &&
  "$JAVA_BIN/jar" cf "$WORK/java/billing.jar" -C "$WORK/java/classes" .; } >"$WORK/build.txt" 2>&1
result $? ".NET and Java test programs built"
managed() { # managed LABEL FILE FEE_METHOD REFUSE_METHOD RAW_MARK
  "$TOOL" open "$2" >"$WORK/$1-open.txt" 2>&1 && has "not recovered: +0$" "$WORK/$1-open.txt" && has "as a guess: +0$" "$WORK/$1-open.txt"
  result $? "$1: whole program recovered, nothing missing or guessed"
  "$TOOL" find "$2" "Days late cannot be negative" >"$WORK/$1-find.txt" 2>&1 && has "$4" "$WORK/$1-find.txt"
  result $? "$1: a text on screen leads to the method that uses it"
  "$TOOL" show "$2" "$3" --both >"$WORK/$1-show.txt" 2>&1 && [ "$(grep -c 2500 "$WORK/$1-show.txt")" -ge 2 ] && has "$5" "$WORK/$1-show.txt"
  result $? "$1: source and raw instructions agree on the known minimum fee"
}
managed .NET "$WORK/net/Billing.dll" LateFees.FeeCents "LateFees.Refuse" "ldc.i4"
managed Java "$WORK/java/billing.jar" Orders.feeCents "Orders.refuse" "sipush"
{ csc -out:"$WORK/net/Again.dll" "$PIXEL_REA_CASES"/Billing.dll-*/code/Shop/Billing/LateFees.cs &&
  "$JAVA_BIN/javac" --release 8 -nowarn -d "$WORK/java/again" "$PIXEL_REA_CASES"/billing.jar-*/code/shop/billing/Orders.java; } >"$WORK/again.txt" 2>&1
result $? "the recovered .NET and Java source compiles again"

PB7=tests/samples/powerbuilder-7.sample; PB2019=tests/samples/powerbuilder-2019.sample; FOX=tests/samples/foxpro-9.sample
"$TOOL" open "$PB7" >"$WORK/pb7.txt" 2>&1 && has "PowerBuilder 7$" "$WORK/pb7.txt" && has "not recovered: +0$" "$WORK/pb7.txt" &&
  "$TOOL" show "$PB7" f_replace >"$WORK/pb7-show.txt" 2>&1 && has "global function|public function string +f_replace" "$WORK/pb7-show.txt"
result $? "PowerBuilder 7: whole program recovered"
"$TOOL" open "$PB2019" >"$WORK/pb19.txt" 2>&1 && has "PowerBuilder 2019$" "$WORK/pb19.txt" && has "not recovered: +0$" "$WORK/pb19.txt" &&
  "$TOOL" find "$PB2019" "Error Number: " >"$WORK/pb19-find.txt" 2>&1 && has "nvo_pdfconverter.of_setassemblyerror" "$WORK/pb19-find.txt"
result $? "PowerBuilder 2019: a text on screen leads to the function that uses it"
"$TOOL" show "$PB2019" of_signalerror >"$WORK/pb19-show.txt" 2>&1 && has "^    this\.event ue_error\(\)$" "$WORK/pb19-show.txt" && ! has "^    +else$" "$WORK/pb19-show.txt"
result $? "PowerBuilder 2019: a step that always runs is not shown inside an if"
"$TOOL" open "$FOX" >"$WORK/fox.txt" 2>&1 && has "not recovered: +0$" "$WORK/fox.txt" &&
  "$TOOL" find "$FOX" "un gusto saludarte" >"$WORK/fox-find.txt" 2>&1 && has "\.Saludar$" "$WORK/fox-find.txt" &&
  "$TOOL" show "$FOX" saludar >"$WORK/fox-show.txt" 2>&1 && has "IF NOT EMPTY\(LCNOMBRE\)" "$WORK/fox-show.txt"
result $? "FoxPro: whole program recovered, and a text leads to the procedure that uses it"

basic() { # basic LABEL FILE RAW_MARK: the source of WriteTenantFile is known, line by line
  "$TOOL" open "$2" >"$WORK/$1.txt" 2>&1 && has "compiled to $1$" "$WORK/$1.txt" && [ "$(grep -c "not recovered: *0$" "$WORK/$1.txt")" = 2 ] &&
    "$TOOL" find "$2" "Write error: " >"$WORK/$1-find.txt" 2>&1 && has "Form1.WriteTenantFile$" "$WORK/$1-find.txt"
  result $? "Visual Basic ($1): whole program recovered, and a text leads to the routine that uses it"
  "$TOOL" show "$2" WriteTenantFile --both >"$WORK/$1-show.txt" 2>&1 && has "^    Open filename For Output As #" "$WORK/$1-show.txt" &&
    has "^    Print #.*, content;$" "$WORK/$1-show.txt" && has "\.Caption = \"Status: File written: \" & filename$" "$WORK/$1-show.txt" &&
    has "^    WriteTenantFile = True$" "$WORK/$1-show.txt" && has "$3" "$WORK/$1-show.txt"
  result $? "Visual Basic ($1): a routine reads as its source does, with its instructions beside it"
}
basic "p-code" tests/samples/visual-basic-6-p-code.sample "^[0-9a-f]{4}  VCallAd "
basic "machine code" tests/samples/visual-basic-6-machine-code.sample "^[0-9a-f]{8}  call \[__vbaFileOpen\]"
python3 -I - "$TOOL" tests/samples/visual-basic-6-p-code.sample "$WORK" >"$WORK/hostile.txt" 2>&1 <<'PY'
import importlib.util, json, os, pathlib, subprocess, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("tool", sys.argv[1]); tool = importlib.util.module_from_spec(spec); spec.loader.exec_module(tool)
data, work = pathlib.Path(sys.argv[2]).read_bytes(), pathlib.Path(sys.argv[3])
bad = work / "hostile.exe"; bad.write_bytes(data.replace(b"\0Form1\0", b"\0../x1\0"))
out = work / "deep" / "er"; out.mkdir(parents=True)
run = subprocess.run([tool.engine("node")["path"], tool.engine("vbread")["path"], str(bad), str(out)], capture_output=True, text=True)
names = [p["name"] for p in json.loads(run.stdout)["parts"]]
print(names, os.listdir(work / "deep"), os.listdir(out))
sys.exit(not ("../x1" in names and os.listdir(work / "deep") == ["er"] and len(os.listdir(out)) == len(names)))
PY
result $? "Visual Basic: a form named like a path cannot write outside its folder"

python3 -I - "$TOOL" "$WORK" >"$WORK/lock.txt" 2>&1 <<'PY'
import importlib.util, os, pathlib, subprocess, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("tool", sys.argv[1]); tool = importlib.util.module_from_spec(spec); spec.loader.exec_module(tool)
case = pathlib.Path(sys.argv[2]) / "locked"; case.mkdir()
os.environ["PIXEL_REA_TEST_SECRET"] = "x"
locked, env = tool.confine(case)
runs = lambda *command: subprocess.run([*locked, *command], env=env, capture_output=True).returncode == 0
outside = pathlib.Path.home() / ".pixel-rea" / "lock-test"
checks = {
    "internet blocked": not runs("/usr/bin/curl", "-s", "-m", "5", "-o", "/dev/null", "https://example.com"),
    "own folder writable": runs("/usr/bin/touch", str(case / "x")),
    "other folders not writable": not runs("/usr/bin/touch", str(outside)) and not outside.exists(),
    "keys not readable": not runs("/bin/ls", str(pathlib.Path.home() / "Library/Keychains")),
    "session variables not passed": "PIXEL_REA_TEST_SECRET" not in env,
}
for name, good in checks.items(): print("ok " if good else "NOT OK", name)
sys.exit(not all(checks.values()))
PY
result $? "every engine is locked in: no internet, no writing outside the case, no reading keys"

if [ "$BAD" = 0 ]; then echo; echo "ALL PASSED. Pixel-REA is ready on this Mac."; else
  echo; echo "SOMETHING FAILED. Details:"; for f in "$WORK"/*.txt; do echo "== $(basename "$f")"; tail -n 6 "$f" | cut -c1-600; done; fi
exit "$BAD"
