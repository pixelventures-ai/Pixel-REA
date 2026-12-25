# Pixel-REA

Reads old compiled programs that have no source code, using two engines and keeping the better answer for each function.

- **zword** (Rust) reads a whole program in seconds.
- **Ghidra**, driven through **REA**, fills in every function zword could not finish and the ones it never found.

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

Tell Claude what you want to know about the program. By hand:

| Command | What it does |
|---|---|
| `pixel-rea open FILE` | Says what the program is and reads every function (seconds) |
| `pixel-rea fill FILE` | Ghidra completes the rest (minutes; hours for very large programs) |
| `pixel-rea show FILE FUNCTION` | The best answer for one function; `--both` shows both engines |
| `pixel-rea ask FILE find-string "Invoice total"` | Finds the code behind something seen on screen |
| `pixel-rea status` | Lists every program opened on this Mac |

Everything from a job stays in `~/.pixel-rea/` on that Mac. It is not copied to your other computer or to GitHub.
