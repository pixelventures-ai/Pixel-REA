# Engine tests, 2026-12-24

The measurements behind Pixel-REA. All on Ahmed's MacBook (M2 Max) with zword 0.2.4, REA 6.8.0 and Ghidra 12.1.4.

## An old Windows program: 7za.exe 9.20 (2010, 32-bit, no symbols, 588 KB)

This is the closest test to a client's software.

| | zword alone | zword, then Ghidra |
|---|---|---|
| Functions found | 1,308 | 4,946 |
| With usable code | 386 | 4,943 |
| Time | 1.5 s | 107 s more |

- 919 functions zword left incomplete came from Ghidra. 3 stayed incomplete.
- 3,638 functions were found only by Ghidra. Most are tiny clean-up handlers; 1,036 are longer than a dozen lines.
- "Usable" means no known gap. The code was not compared with 7-Zip's source.

## A modern Mac program: SQLite's shell (arm64, 1.7 MB, 3,397 named functions)

| Test | REA + Ghidra | zword |
|---|---|---|
| First answer on a new program | 54 s | 0.25 s |
| Next questions, ordinary functions | 7 to 218 ms | 23 to 59 ms |
| Every function | 48 s to start, then 79 s | 1.5 s on 8 threads |
| Peak memory, first answer | 1,150 MB | 42 MB |

- zword cut 16 functions short at a branch table it could not follow. Ghidra recovered all 16 (for example 1,830 lines
  against 14). zword had labelled all 16 partial.
- zword's `complete` label is not enough alone: in libcrypto, 1,572 functions labelled complete still contain calls with
  unknown arguments. That is why `gaps()` in the tool reads the text as well as the label.
- `sqlite3VdbeExec` gave 140 lines in zword's whole-program mode and 9,447 when asked for alone. `show` always asks alone.

## Not tested here

- **Delphi.** A zword pull request ([#170](https://github.com/sai2fast/zword/pull/170), open) reports 2 to 3 percent of
  calls right in zword 0.2.4 against about 88 percent in Ghidra 12.1.4.
- A zword bug ([#167](https://github.com/sai2fast/zword/issues/167), open): half a result dropped while still marked complete.
- Very large programs, 16-bit programs and Visual Basic. For .NET and Java see [the other test file](engine-tests-dotnet-java-2026-12-24.md).

## Why it is built this way

| Option | Decision |
|---|---|
| A small tool that runs both engines unchanged | **Chosen by Ahmed, 2026-12-24** |
| Add zword inside REA | Not now. REA's last engine took about 11,900 lines, and its maintainers decide on new ones |
| Fork REA | No. About 950,000 lines, with 3,270 commits in the week before |

## Prior work worth reading

[Thoughtworks, "From Black Box to Blueprint"](https://martinfowler.com/articles/black-box-to-blueprint.html): the same kind
of job, 45 compiled files and no source. Handing everything to an AI made it invent answers. Starting from one table name
and walking the call tree cut 4,000 functions to about 40. They finished one slice, not the whole system.
