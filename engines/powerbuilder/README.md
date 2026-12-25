# The PowerBuilder reader

Turns compiled PowerBuilder libraries (`.pbd`), programs (`.exe`) and source libraries (`.pbl`) into text. `install.sh` at
the top of the repository compiles it; `pixel-rea` runs it, locked in like every other engine.

## Where it comes from

The engine in `src/Uitils` and `src/DataModel`, and the tables, are from
[Hucxy/PbdViewer](https://github.com/Hucxy/PbdViewer) at commit `b46fd3e`, MIT licence ([LICENSE](LICENSE)). It is kept here,
changed, because the public code is a Windows desktop program, had errors, and has stopped: its newer release is marked
"No source code", and was not used or looked into. `src/PbRead.cs` is ours.

**Keep it private.** The tables list the built-in types of each PowerBuilder release and came from its runtime. The code
itself has the look of something recovered from a compiled program. Neither is ours to publish.

## What was changed, and why

| Error in the original | Effect |
|---|---|
| Brackets dropped between `and` and `or` | `(a or b) and c` read as `a or b and c` |
| Decimals from 10.5 on read with the old layout | `0.01` became `-0` |
| A bare `return` in an event deleted | An early exit vanished: "if not changed then return" did nothing |
| A bare `return` in a function taken for an `else` | A step that always runs appeared inside an `if` |
| Unknown instructions ended a function silently | 354 functions stopped early with no sign of it |
| `exit` and `continue` given to the nearest block, not the enclosing loop | A loop exit where there was an `else` |
| `else` joined to any `if` that followed | Independent checks were chained |
| `false`, `0` and empty properties printed without a value | A hidden control looked like a visible one |
| `blob(text, encoding)` lost its first argument | |
| 11.0, 11.2 and everything after 12.6 did not open | They now use the nearest table that proved right |
| DataWindow calls shown as `__get_attribute("name", true)` | Now `dwo.name`, as written |
| New 64-bit instructions in 12.5 unknown | Worked out from programs with public source |

Anything still not understood is marked `INCOMPLETE` in the text, and every function is checked for blocks that do not
nest and jumps that lead nowhere.

## Proof

```sh
python3 engines/powerbuilder/proof/run.py ~/pb-proof
```

It downloads 187 public libraries with their source (about 150 MB, once), reads the compiled ones, and compares every
function by meaning: statements, conditions, and every path through them. On 2026-12-24:

```
  11307  functions compared
  10360  identical to the source
    123  marked incomplete or guessed
      9  take different paths and are not marked; 0 of them in libraries whose source matches
```

Exit code 1 means a new wrong path: do not ship that change.
