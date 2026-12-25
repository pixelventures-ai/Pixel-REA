# Pixel-REA

Reads old compiled programs that have no source code, and picks the right engine for each.

| Program | Engine | What comes out |
|---|---|---|
| .NET | ILSpy | C# source files, close to the original |
| Java | Vineflower | Java source files, close to the original |
| Visual Basic 5 and 6 | vbread (in this repository) | Visual Basic source for each form, module and class. Nearly exact for P-code; a strong draft for machine code |
| PowerBuilder | pbread (in this repository) | PowerScript for every window and object, and the SQL in DataWindows |
| FoxPro | FoxLift | FoxPro source, and forms, classes, reports and menus as text |
| Windows, Linux, Mac | zword in seconds, then Ghidra (through REA) for what zword could not finish | C-like text for each function |

Private. Used only by Ahmed, in his consulting work.

## Set up a Mac

```sh
gh repo clone pixelventures-ai/Pixel-REA ~/Documents/GitHub/Pixel-REA
cd ~/Documents/GitHub/Pixel-REA
./install.sh
./check.sh
```

Needs an Apple silicon Mac with Apple's command line tools and Homebrew. The installer handles everything else.

## Use it

**Claude Code:** say what you want to know about the program, from any folder. Or type `/pixel-rea`.

**Antigravity** (the app and `agy`): type `/pixel-rea`, then the program's path and your question. Start a new
conversation after installing. When it asks to run `pixel-rea`, allow it.

By hand:

| Command | What it does |
|---|---|
| `pixel-rea open FILE` | Says what the program is and reads all of it (seconds) |
| `pixel-rea fill FILE` | Windows, Linux, Mac: Ghidra completes the rest (minutes; hours for very large programs) |
| `pixel-rea show FILE NAME` | One function, type, object, or `Type.member`; `--both` to cross-check |
| `pixel-rea find FILE "Invoice total"` | Finds the code behind something seen on screen |
| `pixel-rea status` | Lists every program opened on this Mac |

Everything from a job stays in `~/.pixel-rea/` on that Mac. It is not copied to your other computer or to GitHub.
