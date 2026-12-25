# A client job, end to end

The aim is rarely "decompile everything". It is to understand the few functions that matter, change or rebuild them, and
prove the result behaves the same. Decompiling is the quick part. Finding the right functions and proving them is the job.

## 1. Before touching a file

- Ahmed has the client's written permission, and a lawyer has confirmed the client may do this. A vendor going out of
  business does not end its copyright, and licence terms differ. **If he has not said this is settled, ask him once**, in the same reply as your first findings. Reading may
  start meanwhile; nothing goes back to the client before he answers.
- Get the program from the client's own install, with every DLL and data file beside it, plus the version in use. Old
  servers often hold several copies with similar names; the registry and shortcuts show which one really runs.
- Learn the question: which weakness, which screen, which calculation, which file or database. A job with no question
  has no end.

## 2. Identify

`pixel-rea open FILE` on the main program and on each DLL that belongs to the vendor (not Microsoft's).

| It says | Do this |
|---|---|
| Windows, 32-bit | Always run `fill`. In testing zword alone finished 386 of 4,946 functions; with Ghidra, all but 3 |
| Windows, Delphi | Always run `fill`, and trust Ghidra over zword |
| Windows 64-bit, Mac, Linux | Start with zword; run `fill` in the background |
| Compressed (UPX and similar) | Unpack a copy with that packer's own tool, then open it |
| Protected (VMProtect, Themida) | Stop. Tell Ahmed |
| .NET | `open` gives C# source. Do it from the install folder, so its other DLLs are beside it. Web sites: open each DLL in `bin`; the `.aspx` pages are already readable |
| Java | `open` gives Java source. For a WAR or EAR, then open the vendor's own archives it lists |
| Visual Basic, compiled to p-code | `open` gives nearly the original source. Open its own DLL and OCX files too |
| Visual Basic, compiled to machine code | `open` gives a strong draft. Check each routine that matters with `show --both`, and prove it on the running program |
| PowerBuilder | Open the `.exe`, then every `.pbd` it names, from the install folder. Ask for the `.pbl` files too: they are the source |
| PowerBuilder compiled to machine code | Hard. Ask whether any `.pbd` or `.pbl` files exist before promising anything |
| FoxPro | Open the `.exe` or `.app`: it holds every program and form |
| FoxPro, encrypted by its maker | Stop. Ask who holds the source or an unencrypted copy. Tell Ahmed |

**Then check whether it is a known program.** `ask FILE find-string "Copyright"` and `ask FILE resources` usually give a
name, version and maker. If it is open source, or built on open source, get that source at that version and read it
instead: it is far better than any decompiled text. Known weaknesses are listed by name and version too.

Write down the SHA-256 that `open` stores in the case folder, so there is never doubt about which file was studied.

## 3. Find the functions that matter

Do **not** read functions in address order, and do **not** hand hundreds to an AI at once: it runs out of room and starts
inventing. Start from something real and walk outward.

For .NET, Java, Visual Basic, PowerBuilder and FoxPro this is quick: `find`, `show`, then ordinary reading of source. The steps below are for the rest.

1. Pick an anchor the client can see: an error message, a report title, a table name, a file name, a menu label.
2. `pixel-rea find FILE "that text"` lists the functions that use it. Run `fill` first on 32-bit Windows: before that,
   the list can name the wrong function.
3. Walk up with `pixel-rea find FILE 0xADDRESS` (every function that mentions this one) and down by reading what it calls.
   Expect thousands of functions to shrink to a few dozen.
4. If text gives nothing: `pe-imports` and `xrefs` on the calls that must be involved (database, file, network, crypto).
5. If nothing calls a function, it is probably called through a table (common in C++). `find` prints the
   `ask FILE search-bytes ...` command that locates the table; then `find` the table's address.
6. Search the merged code directly: `grep -rl "0x9c4" ~/.pixel-rea/cases/<case>/code/`

## 4. Understand them

- `pixel-rea show` one function at a time, lowest-level first. Give it a plain name, then use that name in its callers.
- For anything that decides money, access or safety: `show --both`. For .NET, Java and Visual Basic that adds the raw instructions; for
  Windows, Linux and Mac programs it adds the second engine, and `ask FILE instructions-at 0xADDRESS` settles a
  disagreement. PowerBuilder and FoxPro have one reader each: test the running program instead.
- Do not tell a subagent the answer you expect. It will find it whether or not it is there.
- Keep a table: address, plain name, what it does, evidence (address and engine), how sure, who confirmed it.

## 5. Write the specification

One page per business function: inputs, rules, outputs, edge cases, and the address each rule came from. Someone who uses
the software reads it and corrects it. **Nothing is rebuilt from a page they have not confirmed.**

## 6. Fix or rebuild

Cheapest first:

1. **Shield it.** Take it off the network, limit who reaches it, filter the bad input in front of it. Often the same day.
2. **Replace one part.** A single DLL or service with the same entry points and a corrected inside.
3. **Rebuild it** from the confirmed specification. Write new code from the specification, not from the decompiled text.

## 7. Prove it

- Collect real inputs and the old program's outputs before changing anything. Include the odd cases.
- On an isolated machine, run old and new on the same inputs and compare every output. Explain every difference.
- For a security fix, show the attack working on the old one and failing on the new one.

## 8. Close

Hand over the specification, new source code, the proof, and a list of what is still unknown. Ask the client whether to
keep or delete their files, then act on it: the case folders are in `~/.pixel-rea/cases/`.

## Where a job's notes live

`~/.pixel-rea/jobs/<client>-<system>/JOB.md` on the Mac doing the job (use the program's name when no client was named): the question, permission, files and SHA-256s, the
function table, decisions, and what is next. Update it as you go, so a new session can continue. These notes are not
backed up by this repository; ask Ahmed where the client's copy should go.
