#!/usr/bin/env python3
"""Prove the PowerBuilder reader against public libraries that come with their original source.

    run.py WORKFOLDER [PBREAD.DLL]     downloads about 150 MB the first time, then takes under a minute

Run it after any change in this folder. Two numbers must not get worse: functions identical to the source, and
functions that take different paths without being marked INCOMPLETE. The second should only list the libraries named in
REVISIONS below, whose public source is a different revision from the compiled file.
"""
import collections
import json
import os
import re
import subprocess
import sys
import urllib.parse
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.dont_write_bytecode = True
import judge  # noqa: E402
from paths import same  # noqa: E402

REVISIONS = {"002", "007", "261", "289", "490", "494", "495", "514"}
CONFIG = json.loads((Path.home() / ".pixel-rea/config.json").read_text())
ENV = dict(os.environ, PATH=str(Path(CONFIG["dotnet"]["path"]).parent) + ":" + os.environ["PATH"])


def fetch(work):
    need = []
    for line in (HERE / "sources.tsv").read_text().splitlines():
        number, kind, repo, path = line.split("\t")
        file = work / "in" / f"{number}.{kind}"
        if not file.exists() or file.read_bytes()[:6] in (b"\n<?xml", b"404: N"):
            need.append((f"https://raw.githubusercontent.com/{repo}/HEAD/{urllib.parse.quote(path)}", file))
    if need:
        (work / "in").mkdir(parents=True, exist_ok=True)
        (work / "get.txt").write_text("".join(f'url = "{u}"\noutput = "{f}"\n' for u, f in need))
        subprocess.run(["curl", "-sS", "-Z", "--parallel-max", "8", "--retry", "3", "-K", str(work / "get.txt")])


def read(job):
    work, number, reader, near = job
    out = work / "out" / number
    out.mkdir(parents=True, exist_ok=True)
    for old in out.iterdir():
        old.unlink()
    (out / "near").write_text("\n".join(near))
    subprocess.run(["dotnet", reader, str(work / "in" / f"{number}.pbd"), str(out), str(Path(reader).parent), "1252", f"@{out / 'near'}"],
                   capture_output=True, env=ENV)


def compare(job):
    work, number = job
    try:
        return number, judge.compare(str(work / "in" / f"{number}.pbl"), str(work / "out" / number))
    except Exception as problem:  # a damaged download, usually
        return number, repr(problem)


def main():
    work = Path(sys.argv[1]).resolve()
    reader = sys.argv[2] if len(sys.argv) > 2 else CONFIG["pbread"]["path"]
    fetch(work)
    folder = collections.defaultdict(list)
    place = {}
    for line in (HERE / "sources.tsv").read_text().splitlines():
        number, kind, repo, path = line.split("\t")
        if kind == "pbd":
            place[number] = (repo, os.path.dirname(path))
            folder[place[number]].append(number)
    near = {n: [str(work / "in" / f"{o}.pbd") for o in folder[place[n]] if o != n] for n in place}
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(read, [(work, n, reader, near[n]) for n in place]))
    count, seen, wrong = collections.Counter(), set(), []
    with ProcessPoolExecutor(8) as pool:
        for number, rows in pool.map(compare, [(work, n) for n in sorted(place)]):
            if isinstance(rows, str):
                count["libraries not compared"] += 1
                continue
            for entry, key, true, got, _, code in rows:
                if true is None or (entry, key, code) in seen:
                    continue
                seen.add((entry, key, code))
                count["functions compared"] += 1
                marked = "INCOMPLETE" in code or "UNNAMED_" in code
                count["marked incomplete or guessed"] += marked
                if true == got:
                    count["identical to the source"] += 1
                    continue
                steps = lambda q: [x for x in q if not re.match(r"\((ulong|long|integer|char|keycode) \+", x)]
                if same(steps(true), steps(got)) is False and not marked:
                    plain = lambda q: sum(x.split(" ")[0] not in ("if", "elseif", "else", "end", "for", "next", "do", "loop", "choose", "case",
                                                                  "caseelse", "try", "catch", "return", "exit", "continue") for x in steps(q))
                    if plain(true) == plain(got):
                        wrong.append((number, entry, key[0], key[2]))
    for name, n in count.items():
        print(f"{n:>7}  {name}")
    new = [w for w in wrong if w[0] not in REVISIONS]
    print(f"{len(wrong):>7}  take different paths and are not marked; {len(new)} of them in libraries whose source matches")
    for w in new:
        print("        ", *w)
    return bool(new)


if __name__ == "__main__":
    sys.exit(main())
