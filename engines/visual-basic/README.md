# The Visual Basic reader

Turns programs made with Visual Basic 5 and 6 (`.exe`, `.dll`, `.ocx`) back into `.frm`, `.bas`, `.cls` and `.ctl` text,
whether they were compiled to P-code or to machine code. It is TypeScript that Node (22.18 or newer) runs as it is, with no
other packages. `install.sh` at the top of the repository copies it into place; `pixel-rea` runs it, locked in like every other engine.

```sh
node src/main.ts PROGRAM FOLDER                              # writes the files, prints a summary as JSON
node src/main.ts --instructions PROGRAM OBJECT ROUTINE       # the instructions of one routine
```

## Where it comes from

| Part | From |
|---|---|
| `src/vblens/` : file layout, forms, control and library descriptions, the x86 decoder | [VBLens](https://github.com/SoWhatNaniv/VBLens) at commit `08df543`, MIT ([licence](src/vblens/LICENSE)). Parts of it build on the `visualbasic` crate, Apache-2.0 ([licence](src/vblens/visualbasic-crate-LICENSE.txt)) |
| Everything else in `src/` | Ours. VBLens' own decompiler was not used: it was often wrong without saying so |

Some facts about the file layout were learned from the documentation of [DeForm6](https://github.com/Stiven-Gjekaj/DeForm6).
That project is GPL, so none of its code is here.

## How it works

| File | Job |
|---|---|
| `project.ts` | The parts of the program, their routines, names, arguments, variables and fixed arrays |
| `pcode.ts` | P-code instructions to statements |
| `flow.ts`, `native.ts` | Machine code: first the ways through a routine and what stands on the stack, then statements |
| `reader.ts`, `rtc.ts` | What both share: objects, arrays, records, the runtime's functions |
| `tidy.ts`, `finish.ts` | Folds the compiler's helper values away, but only where that cannot change what happens |
| `shape.ts` | Loops and `If`s from jumps. It checks its own result against the jumps, and falls back to labels and `GoTo` |
| `write.ts`, `main.ts`, `list.ts` | The text, the files, the instruction listing |

**The rule everywhere: never a silent guess.** What is not understood becomes an `' INCOMPLETE:` line that says why.

## Proof

Clone these three, side by side, into one folder (nothing in them is run):

| Repository | Commit |
|---|---|
| [victoria-devs/classicbasic](https://github.com/victoria-devs/classicbasic) | `74180f3` |
| [Stiven-Gjekaj/DeForm6](https://github.com/Stiven-Gjekaj/DeForm6) | `b9505be` |
| [VBGAMER45/Semi-VB-Decompiler](https://github.com/VBGAMER45/Semi-VB-Decompiler) | `d097e68` |

```sh
python3 engines/visual-basic/proof/run.py FOLDER            # about half a minute; --show 20 lists what differs
```

On 2026-12-25 it printed:

```
p-code, every statement on every path: 82 programs, 983 routines: same 971, different 7, unread 5
p-code, by meaning: 82 programs, 983 routines: same 941, different 33, unread 5, too large 4
machine code, by meaning: 88 programs, 1010 routines: same 807, different 146, marked 48, unread 8, too large 1
machine code of the programs held back, by meaning: 3 programs, 263 routines: same 157, different 74, marked 31, unread 1
```

**Do not ship a change that lowers a "same" number.** `judge.py` compares every statement on every path and suits P-code.
`equal.py` compares what a routine does, because machine code is rearranged; the second line runs it on P-code to show how far it
can be trusted. Both have their own Visual Basic parser (`vbtext.py`) and share nothing with the reader.
