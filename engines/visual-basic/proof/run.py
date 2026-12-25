#!/usr/bin/env python3
"""Grades the Visual Basic reader against programs whose source is known.

    python3 proof/run.py FOLDER [--show N]

FOLDER holds clones of the repositories named in README.md. Nothing in them is run: the reader reads the programs, and
the two judges compare what it wrote with the source. Takes about a minute.
"""
import collections, glob, json, os, re, shutil, subprocess, sys, tempfile
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.setrecursionlimit(6000)
import judge  # noqa: E402

MAIN = os.path.join(HERE, "..", "src", "main.ts")
SEMI = "Semi-VB-Decompiler/"
# Held back until the reader was finished on the others. How they did at first sight, and after, is in docs/.
HELD_BACK = {SEMI + "VBScanner/VBScanner.exe": SEMI + "VBScanner/VBScanner.vbp",
          SEMI + "VB3 Decompiler OCX/prjVB3Decompiler.ocx": SEMI + "VB3 Decompiler OCX/prjVB3Decompiler.vbp",
          SEMI + "Semi VB Decompiler/Install Folder/SemiVBDecompiler.exe": SEMI + "Semi VB Decompiler/VBDecompiler.vbp"}


def projects(root, path):
    """The project files a program may have been built from."""
    if path in HELD_BACK:
        return [os.path.join(root, HELD_BACK[path])]
    if path.startswith("DeForm6/"):
        folder, found = os.path.dirname(path.replace("corpus-pcode", "corpus")), []
        while not found and folder.count("/") > 1:
            found = glob.glob(glob.escape(os.path.join(root, folder)) + "/*.[vV][bB][pP]")
            folder = os.path.dirname(folder)
        return sorted(found)
    name = re.sub(r"-(native|pcode)$", "", os.path.splitext(os.path.basename(path))[0])
    source = os.path.join(root, "classicbasic/artifacts/src")
    return sorted(glob.glob(f"{source}/{name}/*.vbp") + glob.glob(f"{source}/{name.split('-')[0]}/*.vbp"))


def read(job):
    root, path, out = job
    run = subprocess.run(["node", MAIN, os.path.join(root, path), out], capture_output=True, text=True, timeout=120)
    if run.returncode:
        return path, out, run.stderr.strip()[-200:], ()
    reply = json.loads(run.stdout)
    return path, out, reply["compiled"], tuple(p["name"].lower() for p in reply["parts"] if p["guessed"])


def grade(job):
    root, path, out, flat, guessed = job
    best = None
    for vbp in projects(root, path):
        rows = []
        try:
            judge.compare(vbp, out, rows, flat)
        except Exception as e:  # a source the judge cannot read is reported, never skipped
            rows = [(vbp, "", "*", "unread", f"{type(e).__name__} {e}"[:120], {})]
        if best is None or sum(r[3] == "same" for r in rows) > sum(r[3] == "same" for r in best):
            best = rows
    # where routines were shared out by estimate, the nth one here need not be the nth one in the source
    return path, [r if r[1] not in guessed or r[3] == "other source" else r[:3] + ("placed by estimate",) + r[4:] for r in best or []]


def main():
    root = os.path.abspath(sys.argv[1])
    show = int(sys.argv[sys.argv.index("--show") + 1]) if "--show" in sys.argv else 0
    here = lambda pattern: [os.path.relpath(p, root) for p in glob.glob(os.path.join(root, pattern), recursive=True)]
    programs = [p for p in here("classicbasic/artifacts/bin/**/*.[eE][xX][eE]") + here("DeForm6/corpus*/**/*.exe") if projects(root, p)]
    work = tempfile.mkdtemp(prefix="vbread-proof-")
    try:
        with ThreadPoolExecutor(6) as pool:
            done = list(pool.map(read, [(root, p, os.path.join(work, str(i))) for i, p in enumerate(programs + list(HELD_BACK))]))
        for path, _, how, _ in done:
            if how not in ("p-code", "machine code"):
                print("NOT READ", path, how)
        sets = [("p-code, every statement on every path", "p-code", False, False), ("p-code, by meaning", "p-code", True, False),
                ("machine code, by meaning", "machine code", True, False), ("machine code of the programs held back, by meaning", "machine code", True, True)]
        with ProcessPoolExecutor(6) as pool:
            for title, how, flat, held_back in sets:
                jobs = [(root, p, out, flat, g) for p, out, h, g in done if h == how and (p in HELD_BACK) == held_back]
                count, bad = collections.Counter(), []
                for path, rows in pool.map(grade, jobs):
                    for r in rows:
                        count[r[3]] += 1
                        if r[3] in ("different", "unread", "too large"):
                            bad.append(f"    {os.path.basename(path)[:28]} {r[1]}.{r[2]}: {r[3]} {r[4]}"[:240])
                other, guess = count.pop("other source", 0), count.pop("placed by estimate", 0)
                print(f"{title}: {len(jobs)} programs, {sum(count.values())} routines: {dict(count)}" + (f"   ({other} program parts have no matching source)" if other else "") + (f"   ({guess} more routines placed by estimate, not graded)" if guess else ""))
                print("\n".join(bad[:show]), end="\n" if bad[:show] else "")
    finally:
        shutil.rmtree(work)


if __name__ == "__main__":
    main()
