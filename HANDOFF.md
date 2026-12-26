# Handoff

**Rewritten:** 2026-12-25. **State:** built, tested and ready for a first job. Nothing is running or half done.

## What works

- `install.sh` sets up an Apple silicon Mac from nothing. Rehearsed in an empty home folder in 50 seconds, including the
  Ghidra download and building its Mac decompiler. Java, Node, .NET, Homebrew and Apple's tools were already there, so
  installing those was **not** rehearsed.
- `check.sh` passes all 27 checks on the MacBook. It has not run on the Mac Studio yet.
- **.NET (ILSpy) and Java (Vineflower)**, added the same day: `open`, `find`, `show`, `status`. Tested on NUnit and log4net
  (2006 to 2010), log4j, commons-codec, a Struts 2 web application, an EAR and a single class.
- **PowerBuilder 5 to 2022 (own reader) and FoxPro (FoxLift)**, added the same day. Proved against public programs with their
  source: [docs/engine-tests-powerbuilder-foxpro-2026-12-24.md](docs/engine-tests-powerbuilder-foxpro-2026-12-24.md).
- **Visual Basic 5 and 6 (own reader)**, added 2026-12-25. Compared with the source of public programs: P-code 98.8 percent of
  routines proved the same; machine code 80 percent, and 60 percent on three programs held back, with most gaps marked:
  [docs/engine-tests-visual-basic-2026-12-25.md](docs/engine-tests-visual-basic-2026-12-25.md).
- **Antigravity** uses the same skill through `~/.gemini/config/skills/pixel-rea`. Tested with `agy` 1.6.3: from a plain
  question it found the skill by itself, followed the call into a second DLL and answered correctly. Not tried in the app
  window, which reads the same folder.
- `pixel-rea open / fill / find / show / ask / status`, tested on a 2010 32-bit Windows program, a Mac program and a Linux library.
- A stopped `fill` leaves no Ghidra behind and continues when run again.
- Cold start: a fresh Claude given only this repository and "go look at the repo" set itself up and correctly answered a
  question about the Windows program. Everything it tripped on is fixed.
- Both engines run locked in (`confine()` in the tool): no internet, writing only inside the case folder and temporary
  folders, no reading keys or logins, none of the session's own variables. `check.sh` tries to break each rule.

## Known gaps

| Gap | What to do when it matters |
|---|---|
| Scrambled .NET or Java is noticed, not unscrambled | Go by texts and calls. Purpose-made cleaners exist; research one for that scrambler |
| C++/CLI files: only the .NET part is read | REA with Ghidra reads the rest, without the lock |
| .NET 5 and later in one single file | ILSpy can unpack it (`--dump-package`); add it when a client has one |
| Visual Basic compiled to machine code: perhaps one routine in ten to twenty is wrong without a mark | `show OBJECT.ROUTINE --both` for every routine that matters. `engines/visual-basic/proof/run.py --show 50` lists what to improve |
| Visual Basic: members of outside libraries (ADO databases, the file system object, extra controls) are shown by position | Look the position up in that library's documentation. Best next step: read the names from the library's own file when it is beside the program |
| Visual Basic 5: one control was read, but no version 5 program with source was found to prove it | Treat it like machine code: check what matters |
| Visual Basic 4 and older | Not read. A different file format |
| PowerBuilder DataWindow layout, and PowerBuilder compiled to machine code | SQL and texts are recovered, layout is not. Machine code goes to zword and Ghidra |
| PowerBuilder 5, 2025 and unknown versions | No sample was found to test. `open` says so for a version it does not know |
| FoxPro older than Visual FoxPro 8 | Not tested. FoxLift is made for version 9 |
| Runs on Apple silicon Macs only, not on a Windows computer | Windows programs are read on the Mac: copy the file over. If Ahmed asks for "Windows support", build it for Linux inside Windows (WSL), not for Windows itself. Needed: a Linux path in `install.sh`, a Linux replacement for the Mac-only lock in `confine()`, and for `lipo`; WSL's setting that starts Windows programs turned off; `check.sh` passing on that computer. zword 0.2.4 has Linux and Windows downloads. Nothing of this is built or tested |
| No Delphi program tested | Compare both engines on the first one |
| `ask callers`, `xrefs` and `find-string` are zword alone, and can name the wrong function on 32-bit Windows | Use `find`, which reads the merged code |
| Program versions are not compared with each other | zword has a `diff` command that could be added |

## Decisions

- 2026-12-24, Ahmed: private tool, used only by him for consulting, not a product. Its own private repo in the Pixel
  Ventures organisation. A small tool over unchanged engines, not a fork of REA.
- Engines are pinned (zword 0.2.4, REA 6.8.0, Ghidra 12.1.4, ILSpy 11.3.0, Vineflower 1.12.0). To move one: change it at the top of `install.sh` (for REA
  also `engines/rea`, then `npm install --package-lock-only --ignore-scripts` there), run `install.sh` and `check.sh`, push.

## Next

1. On the other Mac: clone (or `git pull`), `./install.sh`, `./check.sh`.
2. Visual Basic, if a job needs it: names for ADO and other common libraries, read from the library's own file.
3. A first real program. Its gaps decide what gets built next, not this list.
