# .NET and Java tests, 2026-12-24

ILSpy 11.3.0 and Vineflower 1.12.0, through `pixel-rea`, on Ahmed's MacBook (M2 Max). All programs are open source.

| Program | Kind | Time to read all of it | Files | Not recovered | Marked as a guess |
|---|---|---|---|---|---|
| NUnit GUI 2.5.7 (2010) | .NET, Windows Forms | 0.9 s | 18 | 0 | 0 |
| log4net 1.2.10 (2006) | .NET 1.1 | 0.9 s | 213 | 0 | 0 |
| log4j 1.2.17 | Java | 1.7 s | 284 | 0 | 0 |
| struts2-blank 2.0.14 | Java web application | 0.5 s | 3, plus 3 of its original source files | 0 | 0 |

## What was checked

- **It compiles again.** All 24 files recovered from commons-codec 1.3 (2004) compiled with no errors. log4j's only errors
  came from libraries that were not there. `check.sh` repeats this on small .NET and Java programs every time.
- **`show` cuts in the right place.** All 5,810 members in the four programs came out with balanced brackets and nothing
  left outside.
- **It matches the original.** `LogLog.warn` in log4j has the same logic as the published source. One method was compared,
  not all of them.
- **It admits failure.** One method was damaged on purpose in a .NET and in a Java file. Both were reported INCOMPLETE,
  with the raw instructions shown instead.

## The one setting that mattered

ILSpy looks types up in the libraries a program was built against. A Mac has no .NET Framework, so it guessed: 284 places
in NUnit's GUI and 321 in its toolkit. With Microsoft's reference files for .NET Framework 4.8 installed, both fell to 0.
The program's own DLLs matter the same way: one of them opened alone had 9 guesses, and none with its neighbours beside it.

## Not tested

Scrambled programs, C++/CLI, Visual Basic .NET and F# (they come out as C#), very large programs, .NET 5 and later.
