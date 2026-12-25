# Handoff

**Rewritten:** 2026-12-24. **State:** built, tested and ready for a first job. Nothing is running or half done.

## What works

- `install.sh` sets up an Apple silicon Mac from nothing. Rehearsed in an empty home folder in 50 seconds, including the
  Ghidra download and building its Mac decompiler. Java, Node, Homebrew and Apple's tools were already there, so installing
  those was **not** rehearsed.
- `check.sh` passes all ten checks on the MacBook. It has not run on the Mac Studio yet.
- `pixel-rea open / fill / find / show / ask / status`, tested on a 2010 32-bit Windows program, a Mac program and a Linux library.
- A stopped `fill` leaves no Ghidra behind and continues when run again.
- Cold start: a fresh Claude given only this repository and "go look at the repo" set itself up and correctly answered a
  question about the Windows program. Everything it tripped on is fixed.
- Both engines run locked in (`confine()` in the tool): no internet, writing only inside the case folder and temporary
  folders, no reading keys or logins, none of the session's own variables. `check.sh` tries to break each rule.

## Known gaps

| Gap | What to do when it matters |
|---|---|
| .NET and Java are recognised, not read | Install ILSpy or Vineflower for that job; add it to the tool if it comes up twice |
| Visual Basic, PowerBuilder, FoxPro | No good route yet. Research it for the client's exact version |
| No Delphi program tested | Compare both engines on the first one |
| `ask callers`, `xrefs` and `find-string` are zword alone, and can name the wrong function on 32-bit Windows | Use `find`, which reads the merged code |
| Program versions are not compared with each other | zword has a `diff` command that could be added |

## Decisions

- 2026-12-24, Ahmed: private tool, used only by him for consulting, not a product. Its own private repo in the Pixel
  Ventures organisation. A small tool over unchanged engines, not a fork of REA.
- Engines are pinned (zword 0.2.4, REA 6.8.0, Ghidra 12.1.4). To move one: change it at the top of `install.sh` (for REA
  also `engines/rea`, then `npm install --package-lock-only --ignore-scripts` there), run `install.sh` and `check.sh`, push.

## Next

1. On the other Mac: clone, `./install.sh`, `./check.sh`.
2. A first real program. Its gaps decide what gets built next, not this list.
