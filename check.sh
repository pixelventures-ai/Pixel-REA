#!/bin/bash
# Proves Pixel-REA works on this Mac, in about a minute: the rules, both engines on a program
# with known answers, and the block that keeps client files off the internet.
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
result $? "both engines are locked in: no internet, no writing outside the case, no reading keys"

if [ "$BAD" = 0 ]; then echo; echo "ALL PASSED. Pixel-REA is ready on this Mac."; else
  echo; echo "SOMETHING FAILED. Details:"; tail -n 6 "$WORK"/*.txt; fi
exit "$BAD"
