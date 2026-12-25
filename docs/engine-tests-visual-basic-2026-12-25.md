# Visual Basic 5 and 6 tests, 2026-12-25

Tested on public programs that come with their original source, on Ahmed's MacBook. The reader is
[engines/visual-basic](../engines/visual-basic/README.md).

Visual Basic could compile a program in two ways, and they are very different to read. `open` says which one a program is.

| | P-code | Machine code |
|---|---|---|
| Programs read | 82 | 88 |
| Routines compared with their source | 983 | 1,010 |
| Proved to do the same as the source | **971 (98.8 percent)** | **807 (79.9 percent)** |
| Marked `INCOMPLETE` by the reader | 0 | 48 (4.8 percent) |
| Not proved: different, or beyond what the judge can follow | 12 | 155 (15.3 percent) |

**On programs the reader was not built with, machine code does worse.** Three programs were held back until the reader worked
on the others. They are the better guide to a client's program:

| Three programs held back | At first sight* | After fixing what they showed |
|---|---|---|
| Routines that could be graded | 217 | 263 |
| Proved the same | 121 (56 percent) | 157 (60 percent) |
| Marked `INCOMPLETE` | 42 (19 percent) | 31 (12 percent) |
| Not proved | 54 (25 percent) | 75 (28 percent) |

\* After teaching it one runtime helper that thread-safe controls use. Without it, most of one program was marked. The 46 routines
added later became gradeable once routines were filed under the right module; they are harder than the rest.

## What "not proved" means

The judge follows both versions step by step and has to reach the same results. Compiled machine code is rearranged, and
sometimes the judge cannot follow although the text is right. 23 unproved routines were read by hand beside their source:
14 were right and 9 had a mistake. Six of those are now fixed or marked. The other three are small: an extra argument, a
needless `.f_0`, an argument the compiler reused as a variable. So expect **some wrong routines that are not marked** in machine code,
perhaps one in twenty in simple programs and one in ten in others. That is an estimate from this small sample. In P-code the 12 that remain are names shown as
numbers, unused results, or sources the judge cannot read; no wrong logic was found in them.

## Routines that are not there

The program states how many routines each module had. In machine code fewer may be found, because Microsoft's linker left out
routines nobody used: one control states 234 and holds about 177, and 177 is what its source reaches. `open` says how many are
left out. Which module a routine without a name belongs to is then an estimate.

## Also tried

- 32 further program files, some of them copies of each other, up to 8 MB: all were read. A P-code program with 553
  routines had 6 incomplete.
- DLL and OCX files work like programs. One Visual Basic 5 control was read (18 routines, 5 incomplete); **no Visual Basic 5
  program with source was found**, so version 5 is not proved.
- 651 deliberately damaged programs, 75 of them with the final version: every run ended, and none took longer than 5 seconds.
- A form named like a path (`../x1`) stays inside its folder. `check.sh` repeats this one every time.

## What was tried first

[VBLens](https://github.com/SoWhatNaniv/VBLens) (MIT) reads the same programs and shows readable code. Compared with the
source it was often wrong without saying so: routine names shifted by one, decimal arithmetic scrambled, `Select Case`
branches lost. Its readers for the file layout, forms and libraries are good and are used here. Everything that turns
instructions into statements is new.

## The lesson worth keeping

Numbers on the programs you tuned with flatter you: 80 percent there, 56 to 60 percent on the next three programs. And what
looked like a list of small faults was mostly a few general ones, such as a variable believed to be zero after a routine had
filled it. Each was found by comparing with the source, never by reading the output, because the output always read well.
