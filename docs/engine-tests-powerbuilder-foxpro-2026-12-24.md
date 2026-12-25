# PowerBuilder and FoxPro tests, 2026-12-24

Tested on public programs that come with their original source, on Ahmed's MacBook.

## PowerBuilder

The reader in [engines/powerbuilder](../engines/powerbuilder/README.md), versions 6 to 2022.

| Measure | Result |
|---|---|
| Compiled libraries opened | 375 of 375 |
| Programs (`.exe`) opened | 31 of 31 |
| Functions compared with their source | 11,307 |
| Identical to the source, apart from notation | 10,360 (91.6 percent) |
| Marked incomplete or guessed | 123 (1.1 percent) |
| Wrong order of steps, not marked, where the source is the same version | 0 |
| Window and control properties that match | 68,108 of 68,408 |

The other functions differ in ways that do not change what they do (`dw_1.retrieve()` for `retrieve(dw_1)`, a constant's
value for its name), or their public source is a different version.

**What this does not prove.** The comparison covers what these programs use. An instruction none of them uses could still
be read wrongly. About 90 functions had too many paths to compare. Versions 5 and 2025 had no sample.

## FoxPro

[FoxLift](https://github.com/foxlift/foxlift) 1.0.0, unchanged. Licence AGPL-3.0, which allows this use: it runs as a separate
program and nothing built on it is given to others.

| Measure | Result |
|---|---|
| Applications and programs opened | 73 of 73 that are not encrypted |
| Refused because their maker encrypted them | 11 |
| Compiled programs inside those applications read whole | 333 of 344; the other 11 are marked |
| Forms and class libraries opened | 29 of 29 |
| Source lines found again | 15,404 of 16,491 (93 percent) |

The missing lines are mostly constants shown as values and two files whose public source is a different version. No wrong
logic was found, but FoxPro was compared line by line, not path by path as PowerBuilder was.

## The lesson worth keeping

The first PowerBuilder results looked excellent and were 94 percent right by a simple count. Most of the serious errors
were in the rest, and read perfectly well: a lost `return`, moved brackets, `0.01` turned into `-0`. The first version of
the judge even filed the lost `return` under "layout". Only comparing every path with the original showed them all.
