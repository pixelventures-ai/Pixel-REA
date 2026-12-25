#!/usr/bin/env -S python3 -I
"""pixel-rea: read compiled programs and keep the best answer the engines can give.

Windows, Linux and Mac programs: zword (Rust) answers first because it takes seconds. When its answer is incomplete,
Ghidra answers instead, driven through REA. .NET programs go to ILSpy and Java programs to Vineflower, which recover
readable source files. Every program gets a private case folder outside any repository.

    pixel-rea open FILE            identify it and read all of it into code/ (--again after adding missing libraries)
    pixel-rea fill FILE            Windows, Linux, Mac: Ghidra completes what zword could not
    pixel-rea find FILE TEXT       the code that uses a message, a name or an 0xaddress
    pixel-rea show FILE NAME       one function (name or 0xaddress), or one .NET or Java type or Type.member;
                                   --both adds the second engine, or the raw instructions for .NET and Java
    pixel-rea ask  FILE COMMAND .. Windows, Linux, Mac: any read-only zword question (callers, xrefs, pe-imports ...)
    pixel-rea status [FILE]        what is known about one case, or a list of all cases

No engine ever runs the program being studied.
"""
import argparse
import base64
import hashlib
import json
import mmap
import os
import re
import shutil
import signal
import struct
import subprocess
import sys
import zipfile
from pathlib import Path

HOME = Path(os.path.expanduser("~"))
CASES = Path(os.environ.get("PIXEL_REA_CASES", HOME / ".pixel-rea" / "cases"))
CONFIG = HOME / ".pixel-rea" / "config.json"  # written by install.sh: where each engine is, and its version
GHIDRA_PIE_BASE = 0x100000  # Ghidra loads position-independent ELF files here; zword keeps them at 0
SHOW_LINES = 400

# Questions that only read. Anything else zword can do (patching, debugging) is refused by `ask`.
ASK = {"find-function", "find-string", "function-at", "functions", "symbols", "strings", "callers", "callees", "caller-args",
       "xrefs", "search-bytes", "search-insns", "search-const", "instructions-at", "metadata", "classes", "class",
       "pe-imports", "pe-exports", "resources", "inspect"}
NO_STORE = {"resources", "inspect"}
ASK_BY_PATH = NO_STORE | {"decompile", "sweep-export"}  # the rest take zword's ID for a file it has read


ENGINES = {"native": ("zword", "rea", "ghidra"), "dotnet": ("ilspy", "netfx"), "java": ("vineflower", "java")}


class Stop(Exception):
    """A problem to report in plain words. code: 2 bad request, 3 engine failed, 4 not a job for these engines."""

    def __init__(self, message, code=2):
        super().__init__(message)
        self.code = code


def engine(name):
    """One engine's {path, version} on this computer."""
    try:
        found = json.loads(CONFIG.read_text())[name]
    except (OSError, ValueError, KeyError):
        raise Stop("Pixel-REA is not set up on this computer. Run install.sh in the Pixel-REA repository.", 3)
    if not Path(found["path"]).exists():
        raise Stop(f"{name} {found['version']} is missing from {found['path']}. Run install.sh again.", 3)
    return found


def confine(folder, env=None):
    """Command prefix and environment for an engine reading an untrusted file: no network, writes only in the case
    folder, no access to keys and logins, and none of this session's own variables."""
    quote = lambda p: '"' + str(p).replace("\\", "\\\\").replace('"', '\\"') + '"'
    inside = lambda paths: " ".join(f"(subpath {quote(p)})" for p in paths)
    private = [HOME / name for name in (".ssh", ".aws", ".gnupg", ".config", ".claude", ".claude.json", ".codex", ".cursor", ".gemini",
                                        ".netrc", ".npmrc", ".git-credentials", "Library/Keychains", "Library/Mail",
                                        "Library/Messages", "Library/Application Support")]
    profile = ("(version 1)(allow default)"
               "(deny network*)(allow network* (local unix-socket))(allow network* (remote unix-socket))"
               f"(deny file-write*)(allow file-write* {inside([folder.resolve(), '/private/var/folders', HOME / 'Library/ghidra'])}"
               " (regex #\"^/private/tmp/rea-\")"  # REA's own lock and session folders
               " (literal \"/dev/null\") (literal \"/dev/tty\") (literal \"/dev/dtracehelper\"))"
               f"(deny file-read* {inside(private)})"
               # REA tracks the processes it starts with ps, which macOS never starts from inside a sandbox.
               "(allow process-exec (literal \"/bin/ps\") (with no-sandbox))")
    keep = {k: os.environ[k] for k in ("PATH", "HOME", "TMPDIR", "LANG", "USER", "LOGNAME", "SHELL") if k in os.environ}
    return ["/usr/bin/sandbox-exec", "-p", profile], {**keep, **(env or {})}


# ---------------------------------------------------------------- what kind of program is this?

MACHINES = {0x14C: "x86 32-bit", 0x8664: "x86-64", 0x1C0: "ARM", 0x1C4: "ARM", 0xAA64: "ARM64"}
ELF_MACHINES = {3: "x86 32-bit", 62: "x86-64", 40: "ARM", 183: "ARM64", 8: "MIPS", 20: "PowerPC", 243: "RISC-V"}
PACKED = {"UPX0": "UPX", "UPX1": "UPX", ".aspack": "ASPack", ".petite": "Petite", "PEC2": "PECompact",
          ".MPRESS1": "MPRESS"}
PROTECTED = {".vmp0": "VMProtect", ".vmp1": "VMProtect", ".themida": "Themida", ".winlice": "WinLicense"}


def identify(path):
    """Read headers only. Returns kind, label, reader (native, dotnet, java, or None when nothing here reads it), notes, elf_base."""
    path = Path(path)
    if path.is_dir():
        raise Stop(f"{path} is a folder. Point at the program file inside it.")
    size = path.stat().st_size
    if size < 4:
        raise Stop(f"{path} is too small to be a program.")
    with open(path, "rb") as fh, mmap.mmap(fh.fileno(), 0, access=mmap.ACCESS_READ) as data:
        try:
            return _identify(path, data)
        except (struct.error, IndexError):
            raise Stop(f"{path.name} has a damaged or cut-off header, so it cannot be identified.", 4)


def _info(kind, label, reader, notes=(), elf_base=0):
    return {"kind": kind, "label": label, "reader": reader, "notes": list(notes), "elf_base": elf_base}


def _identify(path, data):
    head = data[:4]
    if head[:2] == b"MZ":
        return _identify_pe(data)
    if head == b"\x7fELF":
        wide, order = data[4] == 2, "<" if data[5] == 1 else ">"
        etype, machine = struct.unpack_from(order + "HH", data, 16)
        base = GHIDRA_PIE_BASE if etype == 3 and _elf_lowest_load(data, wide, order) == 0 else 0
        return _info("elf", f"Linux program, {ELF_MACHINES.get(machine, f'machine {machine}')}", "native", elf_base=base)
    if head in (b"\xcf\xfa\xed\xfe", b"\xce\xfa\xed\xfe"):
        return _info("macho", "Mac program", "native")
    if head in (b"\xca\xfe\xba\xbe", b"\xca\xfe\xba\xbf"):
        # Java classes share this signature. A fat Mac file has a small slice count here; Java has a version >= 45.
        if struct.unpack_from(">I", data, 4)[0] < 45:
            return _info("macho-fat", "Mac program for several processors", "native")
        return _info("java", "Java class", "java", ["One class on its own. Open the JAR it came from if you have it: names and types come out better."])
    if head == b"PK\x03\x04":
        with zipfile.ZipFile(path) as z:
            names = z.namelist()
        if any(n.endswith(".class") for n in names) or "META-INF/MANIFEST.MF" in names:
            web, server = any(n.startswith("WEB-INF/") for n in names), "META-INF/application.xml" in names
            return _info("java", "Java server application (EAR)" if server else "Java web application (WAR)" if web else "Java archive", "java")
        if any(n.lower().endswith((".jar", ".war")) for n in names):
            return _info("archive", "ZIP archive holding Java archives", None, ["Unzip it, then open the JAR and WAR files inside."])
        return _info("archive", "ZIP archive", None, ["Unzip it, then open the program files inside."])
    return _info("unknown", "unrecognised file", None,
                 ["Not a Windows, Linux or Mac program. Try REA's inspect-artifact on it."])


def _elf_lowest_load(data, wide, order):
    phoff = struct.unpack_from(order + ("Q" if wide else "I"), data, 32 if wide else 28)[0]
    size, count = struct.unpack_from(order + "HH", data, 54 if wide else 42)
    lowest = None
    for i in range(count):
        at = phoff + i * size
        if struct.unpack_from(order + "I", data, at)[0] == 1:
            vaddr = struct.unpack_from(order + ("Q" if wide else "I"), data, at + (16 if wide else 8))[0]
            lowest = vaddr if lowest is None else min(lowest, vaddr)
    return lowest


def _identify_pe(data):
    at = struct.unpack_from("<I", data, 0x3C)[0]
    if data[at:at + 2] == b"NE":
        return _info("ne", "16-bit Windows program", "native", ["Very old format. Check every answer against Ghidra."])
    if data[at:at + 4] != b"PE\0\0":
        return _info("dos", "DOS program", None, ["DOS program: open it in REA with the Ghidra engine by hand."])
    machine, sections = struct.unpack_from("<HH", data, at + 4)
    opt_size = struct.unpack_from("<H", data, at + 20)[0]
    opt = at + 24
    dirs = opt + (112 if struct.unpack_from("<H", data, opt)[0] == 0x20B else 96)
    clr = struct.unpack_from("<I", data, dirs + 14 * 8)[0] if dirs + 15 * 8 <= opt + opt_size else 0
    starts = [opt + opt_size + i * 40 for i in range(sections)]
    names = {data[start:start + 8].rstrip(b"\0").decode("latin1") for start in starts}
    label = f"Windows program, {MACHINES.get(machine, hex(machine))}"
    for name, tool in PROTECTED.items():
        if name in names:
            return _info("pe-protected", f"{label}, protected with {tool}", None,
                         [f"{tool} is a commercial protector. Neither engine can read through it; "
                          "defeating it is a legal question before it is a technical one."])
    for name, tool in PACKED.items():
        if name in names:
            return _info("pe-packed", f"{label}, compressed with {tool}", None,
                         ["Unpack it first (for UPX: upx -d on a copy), then open the unpacked file."])
    if clr:
        return _info("dotnet", ".NET program", "dotnet", _dotnet_notes(data, starts, clr))
    has = lambda pattern: re.search(pattern, data, re.I) is not None
    if has(rb"msvbvm[56]0\.dll"):
        return _info("vb6", f"{label}, Visual Basic 5 or 6", "native",
                     ["Visual Basic: much of the logic may be p-code or runtime calls, so expect gaps in both engines."])
    if has(rb"pbvm\d{2,3}\.dll"):
        return _info("powerbuilder", f"{label}, PowerBuilder", None,
                     ["PowerBuilder logic is in its own bytecode (.pbd files). Needs a PowerBuilder decompiler."])
    if has(rb"vfp\d{1,2}[rt]\w*\.dll"):
        return _info("foxpro", f"{label}, Visual FoxPro", None,
                     ["FoxPro logic is in its own bytecode. Needs a FoxPro decompiler."])
    notes = []
    if has(rb"software\\(borland\\delphi|codegear|embarcadero)"):
        label += ", Delphi"
        notes.append("Delphi: zword 0.2.4 is reported to get most calls wrong. Run fill, and trust Ghidra's version.")
    elif machine == 0x14C:
        notes.append("Old 32-bit Windows code: zword leaves many functions incomplete. Run fill before drawing conclusions.")
    return _info("pe", label, "native", notes)


def _dotnet_notes(data, sections, clr):
    notes = []
    for start in sections:
        size, address, raw_size, raw = struct.unpack_from("<IIII", data, start + 8)
        if address <= clr < address + max(size, raw_size):
            if not struct.unpack_from("<I", data, raw + clr - address + 16)[0] & 1:  # the "only .NET code" flag
                notes.append("Part of this file is ordinary machine code (C++/CLI). Only its .NET part is recovered here.")
            break
    for mark, tool in ((b"DotfuscatorAttribute", "Dotfuscator"), (b"ConfusedByAttribute", "ConfuserEx"),
                       (b"SmartAssembly.Attributes", "SmartAssembly"), (b"ObfuscarAttribute", "Obfuscar"),
                       (b"BabelObfuscatorAttribute", "Babel")):
        if data.find(mark) >= 0:
            notes.append(f"Scrambled with {tool}: the logic is readable but names are not, and some methods may be hidden. Go by texts and what is called.")
    return notes


# ---------------------------------------------------------------- is zword's answer good enough?

def gaps(status, text):
    """Why zword's text is not a full answer. An empty list means it is usable."""
    found = []
    if status != "complete":
        found.append(f"zword marked it {status}")
    if "__jump_indirect" in text:
        found.append("a branch table it could not follow")
    if "unknown arguments" in text or "more arguments unknown" in text:
        found.append("calls with unknown arguments")
    if re.search(r"\b__unknown|\bunknown_[a-z]", text):
        found.append("values it could not trace")
    return found


# ---------------------------------------------------------------- case folders

class Case:
    def __init__(self, folder):
        self.dir = Path(folder)
        self.meta = json.loads((self.dir / "case.json").read_text())
        self.target = self.dir / "target" / self.meta["target"]
        self.store, self.code = self.dir / "zword-store", self.dir / "code"
        self.ghidra, self.single = self.dir / "ghidra", self.dir / "ghidra-single"

    def save(self):
        tmp = self.dir / "case.json.tmp"
        tmp.write_text(json.dumps(self.meta, indent=1))
        tmp.replace(self.dir / "case.json")

    @property
    def base(self):
        return self.meta["info"]["elf_base"]

    # -- both engines run behind confine()
    def zword(self, command, *args, check=True):
        subject = str(self.target.resolve()) if command in ASK_BY_PATH else self.meta["zword_id"]
        locked, env = confine(self.dir)
        run = subprocess.run([*locked, engine("zword")["path"], command, subject, *args,
                              *([] if command in NO_STORE else ["--store", str(self.store.resolve())])],
                             capture_output=True, text=True, errors="replace", env=env)
        if check and run.returncode:
            raise Stop(f"zword failed: {(run.stderr or run.stdout).strip()[-600:]}", 3)
        return run

    # -- Ghidra through REA
    def rea(self, *args, minutes):
        rea = engine("rea")["path"]
        locked, env = confine(self.dir, {"GHIDRA_INSTALL_DIR": engine("ghidra")["path"], "JAVA_HOME": engine("java")["path"],
                                         "REA_GHIDRA_STARTUP_TIMEOUT_MS": str(minutes * 60_000)})
        child = subprocess.Popen([*locked, rea, *args, "--provider", "ghidra", "--format", "json"],
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, errors="replace",
                                 env=env, cwd=self.dir)
        try:
            out, err = child.communicate(timeout=minutes * 60)
        except (subprocess.TimeoutExpired, KeyboardInterrupt) as why:
            child.terminate()  # our own child only; REA closes the Ghidra it started when asked to stop
            child.communicate()
            if isinstance(why, KeyboardInterrupt):
                raise
            raise Stop(f"Ghidra did not finish within {minutes} minutes. Raise it with --minutes.", 3)
        if child.returncode:
            raise Stop(f"REA/Ghidra failed: {(err.strip() or out.strip())[-900:]}", 3)
        return json.loads(out)

    # -- ILSpy, Vineflower and javap
    def managed(self, tool, *args, check=True):
        if tool == "ilspy":
            command = [engine("dotnet")["path"], engine("ilspy")["path"], "--disable-updatecheck", *args]
            extra = {"DOTNET_ROLL_FORWARD": "LatestMajor", "DOTNET_EnableDiagnostics": "0", "DOTNET_gcServer": "0",
                     "DOTNET_CLI_TELEMETRY_OPTOUT": "1"}
        else:
            java = Path(engine("java")["path"]) / "bin"
            command = [str(java / "javap"), *args] if tool == "javap" else [str(java / "java"), "-jar", engine("vineflower")["path"], *args]
            extra = {"JAVA_HOME": str(java.parent)}
        locked, env = confine(self.dir, extra)
        run = subprocess.run([*locked, *command], capture_output=True, text=True, errors="replace", env=env, cwd=self.dir)
        if check and run.returncode:
            raise Stop(f"{tool} failed: {(run.stderr or run.stdout).strip()[-900:]}", 3)
        return run

    def ghidra_text(self, address):
        """Ghidra's text for a zword address, from the whole-program run or an earlier single run."""
        name = f"0x{address + self.base:x}.c"
        for folder in (self.ghidra / "functions", self.single):
            if (folder / name).is_file():
                return strip_rea_header((folder / name).read_text(errors="replace"))
        return None

    def ghidra_one(self, selector, address, minutes):
        text = self.ghidra_text(address) if address is not None else None
        if text is None:
            ask = f"0x{address + self.base:x}" if address is not None else selector
            text = self.rea("decompile", str(self.target), f"--procedure={ask}", minutes=minutes).get("normalized_result")
            if not isinstance(text, str) or not text.strip():
                raise Stop(f"Ghidra has no code for {ask}.", 3)
            if address is not None:
                self.single.mkdir(exist_ok=True)
                (self.single / f"0x{address + self.base:x}.c").write_text(text)
        return text.strip() + "\n"


def strip_rea_header(text):
    lines = text.splitlines()
    while lines and (lines[0].startswith("// ") or not lines[0].strip()):
        lines.pop(0)
    return "\n".join(lines) + "\n"


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def find_case(path):
    path = Path(path)
    if not path.is_file():
        raise Stop(f"No such file: {path}")
    digest = sha256(path)
    for folder in CASES.glob(f"*-{digest[:12]}"):
        if (folder / "case.json").is_file() and Case(folder).meta["sha256"] == digest:
            return Case(folder), digest
    return None, digest


def need_case(path):
    case, _ = find_case(path)
    if case is None:
        raise Stop(f"{Path(path).name} has not been opened yet. Run: pixel-rea open {path}")
    return case


def make_case(path, digest, info):
    path = Path(path)
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", path.name)[:60].lstrip(".") or "program"
    folder = CASES / f"{safe}-{digest[:12]}"
    if (folder / "case.json").is_file():  # another file whose SHA-256 starts the same way
        folder = CASES / f"{safe}-{digest}"
    CASES.mkdir(parents=True, exist_ok=True, mode=0o700)
    folder.mkdir(exist_ok=True, mode=0o700)
    (folder / "target").mkdir(exist_ok=True)
    copy = folder / "target" / safe
    copy.unlink(missing_ok=True)  # left by an open that never finished
    if info["kind"] == "macho-fat":
        archs = subprocess.run(["/usr/bin/lipo", "-archs", str(path)], capture_output=True, text=True).stdout.split()
        arch = next((a for a in ("arm64", "x86_64", "arm64e", "i386") if a in archs), None)
        if arch is None:
            raise Stop(f"No processor type in {path.name} that these engines read: {' '.join(archs)}", 4)
        subprocess.run(["/usr/bin/lipo", str(path), "-thin", arch, "-output", str(copy)], check=True)
        info["label"] += f" (reading the {arch} part)"
    else:
        shutil.copyfile(path, copy)
        if sha256(copy) != digest:
            raise Stop(f"{path.name} changed while it was being copied. Try again.")
    copy.chmod(0o400)
    meta = {"source": str(path.resolve()), "sha256": digest, "target": safe, "info": info, "zword_id": sha256(copy),
            "engines": {name: engine(name)["version"] for name in ENGINES[info["reader"]]}, "ghidra": "not run"}
    (folder / "case.json").write_text(json.dumps(meta, indent=1))
    return Case(folder)


# ---------------------------------------------------------------- the merged view of the whole program

def zword_rows(case):
    with open(case.dir / "zword.tsv", encoding="ascii") as fh:
        for line in fh:
            address, status, body, *_ = line.rstrip("\n").split("\t") + ["", ""]
            yield int(address, 16), status, base64.b64decode(body).decode("utf-8", "replace")


def write_code(case):
    """code/ holds one file per function from the better engine. Its first line says which, and whether it is whole."""
    fresh = case.dir / "code.new"
    shutil.rmtree(fresh, ignore_errors=True)
    fresh.mkdir()
    tally = {"functions": 0, "zword": 0, "ghidra": 0, "ghidra_only": 0, "incomplete": 0, "placeholders": 0}
    index, seen = [], set()

    def put(address, engine, state, text):
        tally["functions"] += 1
        (fresh / f"0x{address:x}.c").write_text(f"// engine: {engine} | {state}\n{text.rstrip()}\n")
        index.append(f"0x{address:x}\t{engine}\t{state}\n")

    for address, status, text in zword_rows(case):
        seen.add(address)
        why = gaps(status, text)
        better = case.ghidra_text(address) if why else None
        if not why:
            tally["zword"] += 1
            put(address, "zword", "complete", text)
        elif better:
            tally["ghidra"] += 1
            put(address, "ghidra", "zword was incomplete: " + "; ".join(why), better)
        else:
            tally["incomplete"] += 1
            put(address, "zword", "INCOMPLETE: " + "; ".join(why), text)
    done = case.ghidra / "functions"
    if done.is_dir():
        for file in sorted(done.glob("0x*.c")):
            address = int(file.stem, 16) - case.base
            if address < 0 or address in seen:
                continue
            text = strip_rea_header(file.read_text(errors="replace"))
            if "halt_baddata()" in text and text.count(";") <= 2:  # Ghidra's marker for an outside function, no code in it
                tally["placeholders"] += 1
                continue
            tally["ghidra_only"] += 1
            put(address, "ghidra", "zword did not find this function", text)
    (case.dir / "index.tsv").write_text("address\tengine\tstate\n" + "".join(sorted(index, key=lambda row: int(row.split("\t")[0], 16))))
    shutil.rmtree(case.code, ignore_errors=True)
    fresh.rename(case.code)
    case.meta["tally"] = tally
    case.save()
    return tally


# ---------------------------------------------------------------- .NET and Java: whole source files, not functions

READERS = {"dotnet": ("ilspy", ".cs"), "java": ("vineflower", ".java")}
INNER_LIMIT = 4 << 30  # stop unpacking an archive that claims to hold more than this


def managed_gaps(reader, text):
    """(broken, unsure): code the decompiler could not recover, and places it marked as a guess."""
    if reader == "dotnet":
        broken = len(re.findall(r"DecompilerException|Error decompiling|/\*Error", text))
        return broken, len(re.findall(r"Unknown result type|Expected \w+, but got Unknown", text))
    broken = text.count("$VF: Couldn't be decompiled")
    return broken, text.count("$VF: ") - broken


def managed_state(broken, unsure):
    if broken:
        return f"INCOMPLETE: {broken} part(s) could not be recovered"
    return f"complete, with {unsure} place(s) marked as a guess" if unsure else "complete"


def unpack_inner(case):
    """Copy out the archives a Java program carries inside it, so each can be opened as its own program."""
    found, room = [], INNER_LIMIT
    if not zipfile.is_zipfile(case.target):
        return found
    folder = case.dir / "inside"
    shutil.rmtree(folder, ignore_errors=True)
    with zipfile.ZipFile(case.target) as z:
        for item in z.infolist():
            if item.is_dir() or not item.filename.lower().endswith((".jar", ".war", ".ear", ".rar")):
                continue
            folder.mkdir(exist_ok=True)
            safe = re.sub(r"[^A-Za-z0-9._-]+", "_", item.filename.replace("\\", "/").rsplit("/", 1)[-1])[-120:].lstrip(".") or "inner.jar"
            out = folder / safe
            if out.exists():
                out = folder / f"{len(found)}-{safe}"
            with z.open(item) as src, open(out, "wb") as dst:
                while block := src.read(1 << 20):
                    room -= len(block)
                    if room < 0:
                        raise Stop(f"{case.meta['target']} unpacks to more than {INNER_LIMIT >> 30} GB. Unpack it by hand.", 3)
                    dst.write(block)
            found.append({"name": item.filename, "file": out.name, "bytes": out.stat().st_size})
    return found


def read_managed(case):
    """ILSpy or Vineflower writes the whole program into code/ as source files."""
    reader = case.meta["info"]["reader"]
    name, suffix = READERS[reader]
    fresh, beside = case.dir / "code.new", Path(case.meta["source"]).parent
    shutil.rmtree(fresh, ignore_errors=True)
    fresh.mkdir()
    if reader == "dotnet":
        near = ["-r", str(beside)] if beside.is_dir() else []
        run = case.managed("ilspy", "-p", "--nested-directories", "--ignore-decompilation-errors", *near,
                           "-r", engine("netfx")["path"], "-o", str(fresh.resolve()), str(case.target.resolve()))
    else:
        case.meta["inner"] = unpack_inner(case)
        jars = [case.dir / "inside" / i["file"] for i in case.meta["inner"]] + (sorted(beside.glob("*.jar"))[:300] if beside.is_dir() else [])
        near = [f"-e={jar}" for jar in jars if "," not in str(jar) and jar.name != Path(case.meta["source"]).name]
        run = case.managed("vineflower", "--folder", "--error-message=This part could not be recovered.", *near, str(case.target.resolve()), str(fresh.resolve()))
    (case.dir / "decompiler.log").write_text(run.stdout + run.stderr)
    sources = sorted(fresh.rglob("*" + suffix))
    if not sources and not case.meta.get("inner"):
        raise Stop(f"{name} produced no source: {(run.stderr or run.stdout).strip()[-600:] or 'the program holds no code of its own'}", 3)
    shipped = set()  # some programs carry their own original source
    if reader == "java" and zipfile.is_zipfile(case.target):
        with zipfile.ZipFile(case.target) as z:
            shipped = {n for n in z.namelist() if n.endswith(suffix)}
    tally = {"files": 0, "original": 0, "incomplete": 0, "unsure": 0, "other": sum(f.is_file() for f in fresh.rglob("*")) - len(sources)}
    rows = []
    for file in sources:
        where = str(file.relative_to(fresh))
        if where in shipped:
            tally["original"] += 1
            rows.append(f"{where}\toriginal\tthe maker's own source, found inside the program\n")
            continue
        tally["files"] += 1
        broken, unsure = managed_gaps(reader, file.read_text(errors="replace"))
        tally["incomplete"] += bool(broken)
        tally["unsure"] += bool(unsure and not broken)
        rows.append(f"{where}\t{name}\t{managed_state(broken, unsure)}\n")
    short = sum(len(f.stem) <= 2 or not f.stem.isascii() for f in sources)
    case.meta["scrambled"] = len(sources) >= 10 and short > 0.4 * len(sources)
    (case.dir / "index.tsv").write_text("file\tengine\tstate\n" + "".join(rows))
    shutil.rmtree(case.code, ignore_errors=True)
    fresh.rename(case.code)
    case.meta["tally"] = tally
    case.save()


TYPE_LINE = re.compile(r"^\s*(?:(?:public|private|protected|internal|static|sealed|non-sealed|abstract|partial|final|readonly|unsafe|new"
                       r"|strictfp|file|ref)\s+)*(?:(?:class|struct|interface|enum|@interface|record(?:\s+(?:class|struct))?)\s+"
                       r"|delegate\s+[\w<>\[\],.?]+\s+(?=[\w$]+(?:<[^()]*>)?\())([A-Za-z_@$][\w$]*)")
QUOTED = re.compile(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'')


def outline(lines):
    """Every member as (type, name, first line, last line), going by the steady indentation both decompilers write."""
    members, stack, notes_from, i = [], [], None, 0
    depth = lambda text: len(text) - len(text.lstrip())
    while i < len(lines):
        line, bare = lines[i], lines[i].strip()
        if not bare or bare[0] in "{}*#" or bare.startswith(("//", "/*")):
            i += 1
            continue
        indent = depth(line)
        while stack and stack[-1][0] >= indent:
            stack.pop()
        kind = TYPE_LINE.match(line)
        if kind:
            stack.append((indent, kind.group(1)))
            notes_from = None
        elif stack and re.fullmatch(r"\[.*\]|@[\w.]+(\(.*\))?", bare):  # an attribute or annotation on its own line
            notes_from = i if notes_from is None else notes_from
        elif stack:
            end = _member_end(lines, i, indent, depth)
            named = re.search(r"([A-Za-z_~$][\w$]*)(?:<[^()]*>)?\(", bare) or re.search(r"([A-Za-z_$][\w$]*)\s*(?:\[[^\]]*\])?\s*(?:=|\{|;|,|$)", bare)
            members.append((".".join(name for _, name in stack), named.group(1) if named else "", i if notes_from is None else notes_from, end))
            notes_from, i = None, end
        i += 1
    return members


def _member_end(lines, start, indent, depth):
    opened, inside = False, 0  # inside: round brackets still open, as when parameters run over several lines
    for k in range(start, len(lines)):
        bare = lines[k].strip()
        if not bare:
            continue
        if k > start and depth(lines[k]) < indent:
            return k - 1
        level = depth(lines[k]) == indent
        plain = QUOTED.sub("", bare)
        inside += plain.count("(") - plain.count(")")
        if level and k > start and bare.startswith("}"):
            return k
        if k == start and bare.endswith("}") and "{" in bare:
            return k
        if (level and bare == "{") or ((k == start or level and bare[0] == ")") and bare.endswith("{")):
            opened = True
        if not opened and inside <= 0 and bare.endswith((";", ",")):
            return k
    return len(lines) - 1


def source_files(case):
    suffix = READERS[case.meta["info"]["reader"]][1]
    for row in (case.dir / "index.tsv").read_text().splitlines()[1:]:
        where, made_by, _ = row.split("\t")
        if where.endswith(suffix):
            yield where, (case.code / where).read_text(errors="replace").splitlines(), made_by


def space_of(lines):
    """The namespace or package a file declares."""
    for line in lines:
        found = re.match(r"\s*(?:namespace|package)\s+([\w.@]+)", line)
        if found:
            return found.group(1)
    return ""


def managed_matches(case, wanted):
    """Where a name lives: ("type", file, full type name, first line, last line, engine) or the same for "member"."""
    wanted = re.sub(r"[$+/]", ".", wanted).strip(".")
    ends = lambda full: full == wanted or full.endswith("." + wanted)
    types, members = [], []
    for where, lines, made_by in source_files(case):
        space, stack = space_of(lines), []
        for i, line in enumerate(lines):
            kind = TYPE_LINE.match(line)
            if kind:
                indent = len(line) - len(line.lstrip())
                stack = [s for s in stack if s[0] < indent] + [(indent, kind.group(1))]
                full = ".".join(filter(None, [space, *(name for _, name in stack)]))
                if ends(full):
                    last = i if line.rstrip().endswith(";") else next(
                        (k for k in range(i + 1, len(lines)) if lines[k].startswith(line[:indent] + "}")), len(lines) - 1)
                    types.append(("type", where, full, i, last, made_by))
        for owner, name, first, last in outline(lines):
            full = ".".join(filter(None, [space, owner]))
            if ends(f"{full}.{name}"):
                members.append(("member", where, full, first, last, made_by))
    return types or members


def raw_instructions(case, full, member):
    """The instructions themselves (IL or Java bytecode) for a type, or for one member of it."""
    simple = full.rsplit(".", 1)[-1]
    if case.meta["info"]["reader"] == "dotnet":
        lines_of = {where: lines for where, lines, _ in source_files(case)}
        space = max((space_of(lines) for lines in lines_of.values() if full.startswith(space_of(lines) + ".")), key=len, default="")
        inner = full[len(space) + 1:] if space else full
        run = case.managed("ilspy", "-il", "-t", (space + "." if space else "") + inner.replace(".", "+"), str(case.target.resolve()), check=False)
        text = run.stdout
        if member:
            name = r"\.c?ctor" if member == simple else rf"(?:[\w.]*\.)?(?:[gs]et_|add_|remove_)?{re.escape(member)}"
            blocks = re.findall(r"^[ \t]*\.method\b.*?^[ \t]*\} // end of method [^\n]*", text, re.M | re.S)
            text = "\n\n".join(b for b in blocks if re.search(rf"// end of method .*::{name}$", b))
        return text
    options = [full.replace(".", "/")]
    while "/" in options[-1]:
        options.append("$".join(options[-1].rsplit("/", 1)))
    subject = str(case.target.resolve())
    if zipfile.is_zipfile(case.target):
        with zipfile.ZipFile(case.target) as z:
            entry = next((n for o in options for n in z.namelist() if n == o + ".class" or n.endswith("/" + o + ".class")), None)
        if entry is None:
            return ""
        subject = f"jar:{case.target.resolve().as_uri()}!/{entry}"
    text = case.managed("javap", "-c", "-p", "-constants", subject, check=False).stdout
    if member:
        blocks = re.split(r"\n\s*\n", text)
        name = rf"[\w.$]*\b{re.escape(simple)}" if member == simple else re.escape(member)
        text = "\n\n".join(b for b in blocks if re.search(rf"(?<![\w$.]){name}\(", re.sub(r"^Compiled from.*\n.*\{\n", "", b).lstrip("\n").split("\n")[0]))
    return text


def show_managed(case, a):
    name, suffix = READERS[case.meta["info"]["reader"]]
    found = managed_matches(case, a.function)
    if not found:
        raise Stop(f"Nothing is called {a.function}. Use Type, Type.member or a longer dotted name; find searches the text.")
    owners = sorted({f[2] for f in found})
    if len(owners) > 1:
        kind = "" if found[0][0] == "type" else "." + a.function.rsplit(".", 1)[-1]
        raise Stop(f"{len(owners)} places match. Pick one:\n" + "\n".join(f"  {o}{kind}" for o in owners[:40]))
    member = a.function.replace("$", ".").rsplit(".", 1)[-1] if found[0][0] == "member" else None
    label, parts, broken = owners[0] + (f".{member}" if member else ""), {}, 0
    for _, where, full, first, last, made_by in found:
        lines = (case.code / where).read_text(errors="replace").splitlines()
        parts.setdefault(made_by, []).append(f"// {where}:{first + 1}\n" + "\n".join(lines[first:last + 1]))
    if "original" in parts:
        emit(case, label, "original", "the maker's own source, found inside the program; check it is the same version",
             "\n\n".join(parts["original"]) + "\n", None, a.all, suffix)
    if name in parts:
        text = "\n\n".join(parts[name]) + "\n"
        broken, unsure = managed_gaps(case.meta["info"]["reader"], text)
        emit(case, label, name, managed_state(broken, unsure), text, None, a.all, suffix)
    if a.both or broken:
        raw = raw_instructions(case, owners[0], member)
        if not raw.strip():
            raise Stop("The raw instructions for this could not be listed.", 3)
        emit(case, label, "raw", "the program's own instructions, not a guess", raw, None, a.all, ".txt")


def find_managed(case, text):
    """Every line of recovered source, settings and resources that holds a text, with the member it sits in."""
    escaped = text.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n").replace("\t", "\\t")
    hits = keys = 0
    for file in sorted(case.code.rglob("*")):
        if not file.is_file() or file.stat().st_size > 50_000_000 or b"\0" in (raw := file.read_bytes())[:4096]:
            continue
        lines = raw.decode("utf-8", "replace").splitlines()
        rows = [i for i, line in enumerate(lines) if text in line or escaped in line]
        if not rows:
            continue
        members = outline(lines) if file.suffix in (".cs", ".java") else []
        for i in rows:
            hits += 1
            if hits > 60:
                continue
            owner = next((f"{o}.{n}" for o, n, first, last in members if first <= i <= last), "")
            print(f"{file.relative_to(case.code)}:{i + 1}  {owner}\n    {lines[i].strip()[:200]}")
            key = None
            if file.suffix == ".resx":
                key = next((m.group(1) for k in range(i, max(i - 4, -1), -1) if (m := re.search(r'<data name="([^"]+)"', lines[k]))), None)
            elif file.suffix == ".properties" and "META-INF" not in file.parts:
                key = re.split(r"\s*[=:]", lines[i].strip(), maxsplit=1)[0]
            if key and key != text:
                keys += 1
                print(f"    the code asks for this text by the name {key}: find that next")
    if not hits:
        print("That text is not in the recovered source, settings or resources. Try part of it, or upper and lower case.")
    if hits > 60:
        print(f"... {hits - 60} more. Use a longer piece of the text.")


# ---------------------------------------------------------------- reports

def report(case):
    info, t = case.meta["info"], case.meta.get("tally")
    print(f"{case.meta['target']}: {info['label']}")
    for note in info["notes"]:
        print(f"  note: {note}")
    if info["reader"] in READERS:
        return report_managed(case, t or {})
    if t:
        print(f"  functions: {t['functions']}")
        print(f"    read fully by zword:            {t['zword']}")
        print(f"    taken from Ghidra instead:      {t['ghidra']}")
        print(f"    found only by Ghidra:           {t['ghidra_only']}")
        print(f"    still incomplete:               {t['incomplete']}")
    print(f"  Ghidra whole-program run: {case.meta['ghidra']}")
    print(f"  code: {case.code}")
    if t and t["incomplete"] and case.meta["ghidra"] == "not run":
        print(f"  next: pixel-rea fill \"{case.meta['source']}\"   (minutes to hours, run it in the background)")


def report_managed(case, t):
    if case.meta.get("scrambled"):
        print("  note: Most names are one or two letters: they were scrambled on purpose. Go by texts and what is called.")
    if t.get("original"):
        print(f"  THE MAKER'S OWN SOURCE is inside: {t['original']} file(s). Read those first (index.tsv marks them original).")
    print(f"  source files recovered:           {t.get('files', 0)}")
    print(f"    with parts not recovered:       {t.get('incomplete', 0)}")
    print(f"    with places marked as a guess:  {t.get('unsure', 0)}")
    print(f"  settings, pages and resources:    {t.get('other', 0)}")
    inner = case.meta.get("inner") or []
    if inner:
        print(f"  archives inside it: {len(inner)}. Open the ones the vendor wrote; the rest are other people's libraries, and "
              "their versions are worth checking for known weaknesses.")
        for item in inner[:60]:
            print(f"    {item['bytes']:>11,}  {case.dir / 'inside' / item['file']}")
    if t.get("unsure") and case.meta["info"]["reader"] == "dotnet":
        print("  Guesses usually mean a missing library. Put the program's other DLLs beside it, then: open --again")
    print(f"  code: {case.code}")


# ---------------------------------------------------------------- commands

def cmd_open(a):
    case, digest = find_case(a.file)
    if case is None:
        info = identify(a.file)
        if not info["reader"]:
            raise Stop(f"{Path(a.file).name}: {info['label']}. " + " ".join(info["notes"]), 4)
        case = make_case(a.file, digest, info)
    if case.meta["info"]["reader"] in READERS:
        case.meta["source"] = str(Path(a.file).resolve())  # its neighbours may only be there now
        if a.again or not (case.dir / "index.tsv").is_file():
            read_managed(case)
        return report(case)
    twin = Path(a.file).with_suffix(".dll")
    if case.meta["info"]["kind"] == "pe" and twin != Path(a.file) and twin.is_file() and identify(twin)["reader"] == "dotnet":
        print(f"This file only starts {twin.name}, which is a .NET program. Open that one instead.")
    if a.again:
        (case.dir / "zword.tsv").unlink(missing_ok=True)
    if not (case.dir / "zword.tsv").is_file():
        part = case.dir / "zword.part.tsv"
        part.unlink(missing_ok=True)
        case.zword("sweep-export", "--output", str(part.resolve()), "--workers", str(max(1, min(8, (os.cpu_count() or 2) - 2))))
        part.rename(case.dir / "zword.tsv")
        write_code(case)
    report(case)


def cmd_fill(a):
    case = need_case(a.file)
    if case.meta["info"]["reader"] in READERS:
        raise Stop("Nothing to fill: .NET and Java programs are read whole by open.")
    if case.meta["ghidra"] != "done":
        resume = ["--resume"] if (case.ghidra / "decompile-journal.jsonl").is_file() else []
        case.meta["ghidra"] = "started, not finished"
        case.save()
        case.rea("decompile-all", str(case.target), "--output", str(case.ghidra), *resume, minutes=a.minutes)
        case.meta["ghidra"] = "done"
        case.save()
    write_code(case)
    report(case)


def cmd_show(a):
    case = need_case(a.file)
    if case.meta["info"]["reader"] in READERS:
        return show_managed(case, a)
    run = case.zword("decompile", a.function, "--budget-ms", "60000", "--max-bytes", "1048576", check=False)
    try:
        reply = json.loads(run.stdout)
    except ValueError:
        reply = {"status": "failed", "message": (run.stderr or run.stdout).strip()[-300:]}
    if reply.get("status") == "ambiguous":
        raise Stop("Several functions have that name. Use an address:\n" + json.dumps(reply.get("candidates"), indent=1)[:3000])
    text, address = reply.get("pseudocode") or "", reply.get("address")
    address = int(address, 16) if address else (int(a.function, 16) if a.function.lower().startswith("0x") else None)
    if text:
        # `status` is about the text. `analysis_status` is stricter and says partial for almost every function.
        why = gaps(reply.get("status"), text)
        if reply.get("complete_text") is False and reply.get("next_offset"):
            why.append("its text was cut at the size limit")
    else:
        why = [f"zword has no function here ({reply.get('status')})"]
    label = f"{a.function}" + (f" at 0x{address:x}" if address is not None else "")
    failed = None
    if why or a.both:
        try:
            other = case.ghidra_one(a.function, address, a.minutes)
        except Stop as problem:
            other, failed = None, str(problem)
    else:
        other = None
    if a.both and text:
        emit(case, label, "zword", "complete" if not why else "INCOMPLETE: " + "; ".join(why), text, address, a.all)
    if other:
        emit(case, label, "ghidra", "second opinion" if not why else "zword was incomplete: " + "; ".join(why), other, address, a.all)
    elif not a.both and text:
        emit(case, label, "zword", "complete" if not why else "INCOMPLETE: " + "; ".join(why), text, address, a.all)
    if failed:
        raise Stop(f"Ghidra could not answer, so {'the text above is INCOMPLETE' if why and text else 'there is no second opinion'}. {failed}", 3)


def emit(case, label, engine, state, text, address, everything, suffix=".c"):
    folder = case.dir / "answers"
    folder.mkdir(exist_ok=True)
    file = folder / f"{re.sub(r'[^A-Za-z0-9_.-]+', '_', label)[:80]}.{engine}{suffix}"
    file.write_text(text)
    lines = text.rstrip("\n").split("\n")
    print(f"// {label} | engine: {engine} | {state} | {len(lines)} lines | {file}")
    print("\n".join(lines if everything else lines[:SHOW_LINES]))
    if len(lines) > SHOW_LINES and not everything:
        print(f"// ... {len(lines) - SHOW_LINES} more lines in the file above (or use --all)")


def users_of(case, address, text=None):
    """Functions whose merged code mentions an address or a text. zword's own list can name the wrong function in old
    32-bit programs, because it guesses where a function ends; the merged code has Ghidra's boundaries."""
    places = {address, address + case.base}
    seek = r"(?:0x|_)0*(?:" + "|".join(f"{p:x}" for p in places) + r")(?![0-9a-fA-F])"
    if text:
        shown = text[:60].replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n").replace("\t", "\\t").replace("\r", "\\r")
        seek += "|" + re.escape('"' + shown)
    seek = re.compile(seek, re.I if not text else 0)
    for row in (case.dir / "index.tsv").read_text().splitlines()[1:]:
        where, engine_name, state = row.split("\t")
        body = (case.code / f"{where}.c").read_text(errors="replace").partition("\n")[2]
        if int(where, 16) != address and seek.search(body):
            name = re.search(r"^[A-Za-z_][^\n;={}]*?([A-Za-z_][\w:.~]*)\s*\(", body, re.M)
            yield where, name.group(1) if name else "", engine_name, state


def cmd_find(a):
    case = need_case(a.file)
    if case.meta["info"]["reader"] in READERS:
        return find_managed(case, a.text)
    if re.fullmatch(r"0x[0-9a-fA-F]+", a.text):
        spots, more = [(int(a.text, 16), None)], False
    else:
        reply = json.loads(case.zword("find-string", a.text, "--limit", "32").stdout)
        spots = [(int(s["address"], 16), s["text"]) for s in reply.get("strings", [])]
        more = bool(reply.get("next_offset"))
    if not spots:
        print("That text is not in the program as plain text. Try part of it, or another anchor: some programs keep "
              "messages in resources (ask FILE resources) or in a separate file.")
    for address, text in spots:
        print(f"0x{address:x}" + (f"  {json.dumps(text[:160])}" if text else ""))
        found = list(users_of(case, address, text))
        for where, name, engine_name, state in found:
            print(f"    used by {where}  {name}  [{engine_name}; {state}]")
        if not found:
            width = 4 if "32-bit" in case.meta["info"]["label"] else 8
            print("    no function names it directly. It may be reached through a table: ask FILE search-bytes "
                  f"\"{address.to_bytes(width, 'little').hex(' ')}\", then find the address that returns")
    if more:
        print("More texts match than are shown. Use a longer piece of the text.")
    if case.meta["ghidra"] != "done":
        print("WARNING: Ghidra has not read this whole program yet, so functions can be missing or wrong here. Run fill, then ask again.")


def cmd_ask(a):
    if a.command not in ASK:
        raise Stop(f"ask only runs questions that read: {', '.join(sorted(ASK))}")
    case = need_case(a.file)
    if case.meta["info"]["reader"] in READERS:
        raise Stop(f"ask is for Windows, Linux and Mac programs. This one is readable source: use find and show, or grep {case.code}")
    run = case.zword(a.command, *a.rest, check=False)
    sys.stdout.write(run.stdout)
    if run.returncode:
        raise Stop(f"zword: {run.stderr.strip()[-600:]}", 3)


def cmd_status(a):
    if a.file:
        return report(need_case(a.file))
    folders = sorted(CASES.glob("*/case.json"))
    for file in folders:
        report(Case(file.parent))
    if not folders:
        print("No cases yet.")


def main(argv=None):
    p = argparse.ArgumentParser(prog="pixel-rea", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("open"); s.add_argument("file"); s.add_argument("--again", action="store_true"); s.set_defaults(run=cmd_open)
    s = sub.add_parser("fill"); s.add_argument("file"); s.add_argument("--minutes", type=int, default=240); s.set_defaults(run=cmd_fill)
    s = sub.add_parser("show"); s.add_argument("file"); s.add_argument("function")
    s.add_argument("--both", action="store_true"); s.add_argument("--all", action="store_true")
    s.add_argument("--minutes", type=int, default=30); s.set_defaults(run=cmd_show)
    s = sub.add_parser("find"); s.add_argument("file"); s.add_argument("text"); s.set_defaults(run=cmd_find)
    s = sub.add_parser("ask"); s.add_argument("file"); s.add_argument("command"); s.add_argument("rest", nargs=argparse.REMAINDER)
    s.set_defaults(run=cmd_ask)
    s = sub.add_parser("status"); s.add_argument("file", nargs="?"); s.set_defaults(run=cmd_status)
    a = p.parse_args(argv)
    signal.signal(signal.SIGTERM, signal.default_int_handler)  # so a stopped run also stops the Ghidra it started
    try:
        a.run(a)
    except KeyboardInterrupt:
        print("pixel-rea: stopped. Run the same command again; fill continues where it left off.", file=sys.stderr)
        return 130
    except Stop as problem:
        print(f"pixel-rea: {problem}", file=sys.stderr)
        return problem.code
    return 0


if __name__ == "__main__":
    sys.exit(main())
