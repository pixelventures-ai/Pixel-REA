"""Fast checks of the rules in pixel_rea.py. No engine runs. Use: python3 -m unittest discover -s tests"""
import base64
import contextlib
import importlib.util
import io
import json
import struct
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.dont_write_bytecode = True
SCRIPT = Path(__file__).resolve().parent.parent / "skill" / "scripts" / "pixel_rea.py"
spec = importlib.util.spec_from_file_location("pixel_rea", SCRIPT)
rea = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rea)


def pe(machine=0x14C, sections=(".text",), clr=0, tail=b""):
    wide = machine == 0x8664
    opt_size = 240 if wide else 224
    opt = bytearray(opt_size)
    struct.pack_into("<H", opt, 0, 0x20B if wide else 0x10B)
    struct.pack_into("<I", opt, (112 if wide else 96) + 14 * 8, clr)
    head = b"MZ" + b"\0" * 58 + struct.pack("<I", 64)
    coff = b"PE\0\0" + struct.pack("<HHIIIHH", machine, len(sections), 0, 0, 0, opt_size, 0)
    return head + coff + bytes(opt) + b"".join(s.encode().ljust(8, b"\0") + b"\0" * 32 for s in sections) + tail


def elf64(etype, vaddr):
    head = b"\x7fELF\x02\x01\x01" + b"\0" * 9 + struct.pack("<HHIQQQIHHHHHH", etype, 62, 1, 0, 64, 0, 0, 64, 56, 1, 0, 0, 0)
    return head + struct.pack("<IIQQQQQQ", 1, 5, 0, vaddr, vaddr, 0, 0, 0)


class Identify(unittest.TestCase):
    def kind(self, data, name="sample.bin"):
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder) / name
            file.write_bytes(data)
            return rea.identify(file)

    def test_windows_families(self):
        for data, kind, native in (
            (pe(), "pe", "native"), (pe(0x8664), "pe", "native"), (pe(clr=0x2000), "dotnet", "dotnet"),
            (pe(tail=b"MSVBVM60.DLL VB5!"), "vb6", "vb"), (pe(tail=b"MSVBVM60.DLL"), "pe", "native"), (pe(tail=b"pbvm90.dll"), "powerbuilder-native", "native"),
            (pe(tail=b"pbvm90.dll HDR*PowerBuilder 0600"), "powerbuilder", "powerbuilder"),
            (pe(tail="HDR*".encode() + "PowerBuilder".encode("utf-16le")), "powerbuilder", "powerbuilder"), (pe(sections=("UPX0", "UPX1")), "pe-packed", None),
            (pe(sections=(".text", ".vmp0")), "pe-protected", None)):
            got = self.kind(data)
            self.assertEqual((got["kind"], got["reader"]), (kind, native))

    def test_foxpro_and_its_encryption(self):
        self.assertEqual(self.kind(b"\xfe\xf2\xff\x20" + b"\0" * 20)["reader"], "foxpro")
        locked = self.kind(b"\xfe\xf2\xee\x92" + b"\0" * 20)
        self.assertIsNone(locked["reader"])
        self.assertIn("protection the maker chose", locked["notes"][0])
        self.assertEqual(self.kind(b"HDR*PowerBuilder" + b"\0" * 20)["reader"], "powerbuilder")

    def test_delphi_is_named_with_a_warning(self):
        got = self.kind(pe(tail=b"SOFTWARE\\Borland\\Delphi\\RTL"))
        self.assertIn("Delphi", got["label"])
        self.assertIn("trust Ghidra", got["notes"][0])

    def test_java_and_fat_mac_share_a_signature(self):
        self.assertEqual(self.kind(b"\xca\xfe\xba\xbe" + struct.pack(">HH", 0, 52))["kind"], "java")
        self.assertEqual(self.kind(b"\xca\xfe\xba\xbe" + struct.pack(">I", 2))["kind"], "macho-fat")

    def test_linux_load_address(self):
        self.assertEqual(self.kind(elf64(3, 0))["elf_base"], 0x100000)
        self.assertEqual(self.kind(elf64(2, 0x400000))["elf_base"], 0)

    def test_archives(self):
        with tempfile.TemporaryDirectory() as folder:
            for entry, kind, label in (("a/B.class", "java", "archive"), ("WEB-INF/classes/B.class", "java", "WAR"),
                                       ("META-INF/application.xml", "archive", "ZIP"), ("readme.txt", "archive", "ZIP"),
                                       ("vendor.jar", "archive", "JAR")):
                file = Path(folder) / "sample.zip"
                with zipfile.ZipFile(file, "w") as z:
                    z.writestr(entry, "x")
                got = rea.identify(file)
                self.assertEqual(got["kind"], kind)
                self.assertIn(label, got["label"] + " ".join(got["notes"]))

    def test_damaged_header_is_reported_not_a_crash(self):
        for data in (b"MZ" + b"\0" * 10, b"\x7fELF\x02\x01", b"MZ" + b"\0" * 58 + struct.pack("<I", 9999)):
            try:
                self.assertIsNone(self.kind(data)["reader"])
            except rea.Stop as stop:
                self.assertEqual(stop.code, 4)


class Gaps(unittest.TestCase):
    def test_a_complete_label_is_not_enough(self):
        self.assertEqual(rea.gaps("complete", "int f() { return 1; }"), [])
        self.assertTrue(rea.gaps("complete", "g(/* unknown arguments */);"))
        self.assertTrue(rea.gaps("complete", "__jump_indirect(x);"))
        self.assertTrue(rea.gaps("complete", "v = unknown_ebp_401076;"))
        self.assertTrue(rea.gaps("partial", "int f() { return 1; }"))


CS = """namespace Shop;

public class Desk : Form
{
\tpublic delegate void Done(object who);

\t[Browsable(false)]
\tpublic int Count { get; set; }

\tprivate string[] names = new string[2]
\t{
\t\t"a (", "b"
\t};

\tpublic int Total => Count * 2;

\tpublic Desk()
\t\t: base()
\t{
\t\tif (Count > 0)
\t\t{
\t\t\tRun<int>("x");
\t\t}
\t}

\tvoid IDisposable.Dispose()
\t{
\t}

\tpublic class Inner
\t{
\t\tpublic abstract T Run<T>(string text);
\t}
}
"""
JAVA = """package shop;

public class Desk {
   private static final String[] NAMES = new String[]{"a", "b"};

   @Override
   public String toString() {
      return "x";
   }

   private static int wide(
      int a, char b
   ) {
      return a;
   }

   static enum Kind {
      ONE("1"),
      TWO("2");

      private Kind(String s) {
      }
   }
}
"""


class Outline(unittest.TestCase):
    def parts(self, text):
        lines = text.splitlines()
        return {f"{owner}.{name}": (lines[first].strip(), lines[last].strip()) for owner, name, first, last in rea.outline(lines)}

    def test_csharp(self):
        got = self.parts(CS)
        self.assertEqual(set(got), {"Desk.Count", "Desk.names", "Desk.Total", "Desk.Desk", "Desk.Dispose", "Desk.Inner.Run"})
        self.assertEqual(got["Desk.Count"], ("[Browsable(false)]", "public int Count { get; set; }"))
        self.assertEqual(got["Desk.names"][1], "};")
        self.assertEqual(got["Desk.Desk"], ("public Desk()", "}"))

    def test_java(self):
        got = self.parts(JAVA)
        self.assertEqual(set(got), {"Desk.NAMES", "Desk.toString", "Desk.wide", "Desk.Kind.ONE", "Desk.Kind.TWO", "Desk.Kind.Kind"})
        self.assertEqual(got["Desk.toString"], ("@Override", "}"))
        self.assertEqual(got["Desk.wide"], ("private static int wide(", "}"))


PB = """// w_main.win, built on window

// properties
    string title = "Orders"

//# open
event long open()
    if x then
        return
    end if
end event

// ======== control cb_ok
//# cb_ok.clicked
event long clicked()
    close(parent)
end event
"""
FOX = """DO start
PROCEDURE start
? "hi"
ENDPROC
DEFINE CLASS desk AS form
  Caption = "Desk"
  PROCEDURE Init
    ? 1
  FUNCTION Total(a)
    RETURN a
ENDDEFINE
"""


class OtherOutlines(unittest.TestCase):
    def test_powerbuilder(self):
        lines = PB.splitlines()
        got = {name: (lines[a], lines[b]) for name, a, b in rea.marked_outline(lines)}
        self.assertEqual(got, {"open": ("//# open", "end event"), "cb_ok.clicked": ("//# cb_ok.clicked", "end event")})

    def test_foxpro(self):
        lines = FOX.splitlines()
        got = {name: (lines[a].strip(), lines[b].strip()) for name, a, b in rea.fox_outline(lines)}
        self.assertEqual(got, {"main": ("DO start", "DO start"), "start": ("PROCEDURE start", "ENDPROC"),
                               "desk.properties": ("DEFINE CLASS desk AS form", 'Caption = "Desk"'),
                               "desk.Init": ("PROCEDURE Init", "? 1"), "desk.Total": ("FUNCTION Total(a)", "RETURN a")})

    def test_visual_basic(self):
        text = ["VERSION 5.00", "Begin VB.Form Form1", "End", "", "Private Sub cmdPay_Click()", "    Pay 5", "End Sub", "",
                "Public Property Get Total() As Currency", "    Total = m_34", "End Property"]
        self.assertEqual(list(rea.vb_outline(text)), [("design", 0, 3), ("cmdPay_Click", 4, 6), ("Total", 8, 10)])
        self.assertEqual(list(rea.vb_outline(["Attribute VB_Name = \"Empty\""])), [("design", 0, 0)])

    def test_a_form_is_written_out_with_its_code(self):
        fields = [("PLATFORM", "C", 8), ("CLASS", "M", 4), ("BASECLASS", "M", 4), ("OBJNAME", "M", 4), ("PARENT", "M", 4),
                  ("PROPERTIES", "M", 4), ("METHODS", "M", 4), ("OBJCODE", "M", 4)]
        texts = ["commandbutton", "commandbutton", "cmdSave", "frmMain", 'Caption = "Save"', "PROCEDURE Click\r\n* keep\r\nENDPROC", ""]
        memo, blocks = bytearray(512), []
        struct.pack_into(">H", memo, 6, 64)
        for text in texts:
            blocks.append(len(memo) // 64 if text else 0)
            if text:
                part = struct.pack(">II", 1, len(text)) + text.encode()
                memo += part + b"\0" * (-len(part) % 64)
        record = b" " + b"WINDOWS " + b"".join(struct.pack("<I", b) for b in blocks)
        head = bytearray(32 + 32 * len(fields) + 1)
        struct.pack_into("<BBBBIHH", head, 0, 0x30, 0, 0, 0, 1, len(head), len(record))
        for i, (name, kind, size) in enumerate(fields):
            head[32 + i * 32:32 + i * 32 + len(name)] = name.encode()
            head[32 + i * 32 + 11], head[32 + i * 32 + 16] = ord(kind), size
        head[-1] = 0x0D
        with tempfile.TemporaryDirectory() as folder:
            form = Path(folder) / "main.scx"
            form.write_bytes(bytes(head) + record)
            with self.assertRaises(rea.Stop):
                rea.fox_table(form, None, None)
            (Path(folder) / "MAIN.SCT").write_bytes(bytes(memo))
            text = rea.fox_table(form, Path(folder) / "none", None)
            self.assertIn("the maker's own source", text)
            names = [name for name, *_ in rea.fox_outline(text.splitlines())]
            self.assertIn("frmMain.cmdSave.Click", names)
            self.assertIn('Caption = "Save"', text)


class Managed(unittest.TestCase):
    def test_missing_code_is_not_called_complete(self):
        self.assertEqual(rea.managed_gaps("dotnet", "/*Error near IL_0001: Unknown opcode: 0x24*/;"), (1, 0))
        self.assertEqual(rea.managed_gaps("dotnet", "//IL_0001: Unknown result type (might be due to invalid IL)"), (0, 1))
        self.assertEqual(rea.managed_gaps("java", "// $VF: Couldn't be decompiled\n// $VF: Unable to simplify"), (1, 1))
        self.assertEqual(rea.managed_gaps("powerbuilder", "    // INCOMPLETE: x\n    a.UNNAMED_0002 = 1"), (1, 1))
        self.assertEqual(rea.managed_gaps("vb", "    ' INCOMPLETE: x\n    a = \"' INCOMPLETE: \"\n    ' fine"), (1, 0))
        self.assertEqual(rea.managed_gaps("foxpro", "* [compiled statement 174, 63 bytes]\n* INCOMPLETE: x\n* fine"), (2, 0))
        self.assertIn("INCOMPLETE", rea.managed_state(1, 0))
        self.assertEqual(rea.managed_state(0, 0), "complete")

    def test_text_in_a_resource_file_leads_to_the_name_the_code_uses(self):
        with tempfile.TemporaryDirectory() as folder:
            code = Path(folder) / "code"
            code.mkdir()
            (Path(folder) / "case.json").write_text(json.dumps({"target": "x", "info": {"elf_base": 0, "reader": "dotnet"}}))
            (code / "Shop.resx").write_text('<data name="LateMsg">\n  <value>Payment is late</value>\n</data>\n')
            (code / "Desk.cs").write_text(CS.replace('"x"', '"Payment is late"'))
            (Path(folder) / "index.tsv").write_text("file\tengine\tstate\nDesk.cs\tilspy\tcomplete\n")
            seen = io.StringIO()
            with contextlib.redirect_stdout(seen):
                rea.find_managed(rea.Case(folder), "Payment is late")
            self.assertIn("by the name LateMsg", seen.getvalue())
            self.assertIn("Desk.Desk", seen.getvalue())

    def test_archives_inside_cannot_escape_the_case_folder(self):
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder) / "case"
            (folder / "target").mkdir(parents=True)
            with zipfile.ZipFile(folder / "target" / "app.war", "w") as z:
                for name in ("../../evil.jar", "WEB-INF/lib/a.jar", "other/lib/a.jar"):
                    z.writestr(name, name)
            (folder / "case.json").write_text(json.dumps({"target": "app.war", "info": {"elf_base": 0}}))
            found = rea.unpack_inner(rea.Case(folder))
            self.assertEqual([f["file"] for f in found], ["evil.jar", "a.jar", "2-a.jar"])
            self.assertEqual(len(list((folder / "inside").iterdir())), 3)
            self.assertFalse((folder.parent / "evil.jar").exists())


class Merge(unittest.TestCase):
    def test_better_engine_wins_and_ghidra_only_functions_are_kept(self):
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            meta = {"source": "x", "sha256": "0", "target": "x", "ghidra": "done", "engines": {},
                    "info": {"kind": "elf", "label": "x", "native": True, "notes": [], "elf_base": 0x100000}}
            (folder / "case.json").write_text(json.dumps(meta))
            rows = [("0x10", "complete", "good"), ("0x20", "partial", "half"), ("0x30", "partial", "half")]
            (folder / "zword.tsv").write_text(
                "".join(f"{a}\t{s}\t{base64.b64encode(t.encode()).decode()}\n" for a, s, t in rows))
            done = folder / "ghidra" / "functions"
            done.mkdir(parents=True)
            for address in (0x100010, 0x100020, 0x100040):
                (done / f"0x{address:x}.c").write_text("// rea decompile_all\n// name: f\n\nvoid f(void) {}\n")
            (done / "0x100050.c").write_text("// rea\n\nvoid puts(void)\n{\n  halt_baddata();\n}\n")
            tally = rea.write_code(rea.Case(folder))
            self.assertEqual(tally, {"functions": 4, "zword": 1, "ghidra": 1, "ghidra_only": 1, "incomplete": 1, "placeholders": 1})
            first = lambda a: (folder / "code" / a).read_text().splitlines()[0]
            self.assertIn("zword | complete", first("0x10.c"))
            self.assertIn("engine: ghidra", first("0x20.c"))
            self.assertIn("INCOMPLETE", first("0x30.c"))
            self.assertIn("did not find", first("0x40.c"))


class Find(unittest.TestCase):
    def test_users_come_from_the_merged_code(self):
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            (folder / "case.json").write_text(json.dumps({"target": "x", "info": {"elf_base": 0}}))
            (folder / "code").mkdir()
            bodies = {"0x401aa2": "int FUN_00401aa2(void)\n{ return 0x148a4b4; }\n",
                      "0x401be5": "int FUN_00401be5(void)\n{ p = s_Can_not_open_0048a4b4; }\n",
                      "0x402000": 'int sub_402000(void)\n{ say("Can not open" /* 0x48a4b4 */); }\n',
                      "0x403000": 'int named(void)\n{ say("Can not open file"); }\n'}
            for where, body in bodies.items():
                (folder / "code" / f"{where}.c").write_text("// engine: ghidra | x\n" + body)
            (folder / "index.tsv").write_text("address\tengine\tstate\n" + "".join(f"{w}\tghidra\tx\n" for w in bodies))
            case = rea.Case(folder)
            self.assertEqual([(w, n) for w, n, *_ in rea.users_of(case, 0x48A4B4, "Can not open")],
                             [("0x401be5", "FUN_00401be5"), ("0x402000", "sub_402000"), ("0x403000", "named")])


class Cases(unittest.TestCase):
    def test_a_case_is_matched_on_the_whole_fingerprint(self):
        with tempfile.TemporaryDirectory() as folder:
            before, rea.CASES = rea.CASES, Path(folder) / "cases"
            try:
                program = Path(folder) / "app.exe"
                program.write_bytes(pe())
                digest = rea.sha256(program)
                impostor = rea.CASES / f"app.exe-{digest[:12]}"
                impostor.mkdir(parents=True)
                (impostor / "case.json").write_text(json.dumps({"sha256": digest[:12] + "f" * 52, "target": "app.exe"}))
                self.assertIsNone(rea.find_case(program)[0])
            finally:
                rea.CASES = before


class Commands(unittest.TestCase):
    def test_ask_refuses_anything_that_changes_a_program(self):
        for command in ("patch", "patch-write", "annotate", "debug", "emulate", "types-define", "sweep-export"):
            self.assertNotIn(command, rea.ASK)


if __name__ == "__main__":
    unittest.main()
