// Command-line front end for the PowerBuilder engine in this folder.
//   pbread FILE OUTDIR TABLES CODEPAGE [@LIST-OF-NEIGHBOUR-LIBRARIES]
// Writes one text file per object into OUTDIR and prints one JSON object about the library.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using PbdViewer.DataModel;
using PbdViewer.Uitils.PbClass;

namespace System.Windows.Media.Imaging
{
	// The engine only stores pictures in this class for a window that does not exist here.
	public class BitmapImage
	{
		public Stream StreamSource;
		public void BeginInit() { }
		public void EndInit() { }
	}
}

public static class Front
{
	public static Encoding Ansi;
	public static string Tables;
	public static string[] Neighbours = new string[0];
	public static readonly Dictionary<PbFunction, string> Broken = new Dictionary<PbFunction, string>();
	private static readonly Dictionary<PbEntry, string> Lost = new Dictionary<PbEntry, string>();

	public static void Unread(PbEntry entry, Exception problem)
	{
		Lost.TryAdd(entry, problem.GetType().Name + ": " + problem.Message);
	}

	public static void Stopped(PbFunction function, string why, bool final)
	{
		if (final)
		{
			Broken.TryAdd(function, why);
		}
	}

	// The built-in types and functions of each release. A release without its own table uses the nearest one that was
	// checked against programs with public source.
	public static Stream Table(ushort version)
	{
		if (version == 315 || version == 319)
		{
			version = 321;
		}
		if (version > 334 && version < 400)
		{
			version = 334;
		}
		string path = Path.Combine(Tables, version.ToString("x4") + ".bin");
		return File.Exists(path) ? File.OpenRead(path) : null;
	}

	private static readonly HashSet<string> Inherited = new HashSet<string> { "all instance variables", "all functions and events" };

	private static void Write(TreeNode node, string owner, bool top, StringBuilder o)
	{
		if (Inherited.Contains(node.Name))
		{
			return;
		}
		string text = (node.Text ?? "").Replace("\r\n", "\n");
		if (node is FunctionNode)
		{
			string name = (owner == "" ? "" : owner + ".") + node.Name;
			string[] lines = text.Split('\n');
			string signature = lines[0].TrimStart('/').Trim();
			string kind = Regex.Match(signature, @"\b(event|subroutine|function)\b").Value;
			o.Append("//# " + name + "\n" + signature + "\n");
			List<string> body = new List<string>();
			foreach (string line in lines.Skip(1).Where(l => !string.IsNullOrWhiteSpace(l)))
			{
				string plain = Regex.Replace(line, "^(\\s*)-------([0-9A-F]{4})$", "$1// INCOMPLETE: instruction $2 is not known");
				body.Add(Regex.Replace(plain, "(?<=[A-Za-z_\\])])\\.(00[0-9A-F]{2})\\b", ".UNNAMED_$1").TrimEnd());
			}
			string tangled = Tangled(body);
			foreach (string line in tangled == null ? Chained(body) : body)
			{
				o.Append("    " + line + "\n");
			}
			if (tangled != null)
			{
				o.Append("    // INCOMPLETE: the order of steps could not be fully rebuilt (" + tangled + "). The statements are right; how they branch may not be.\n");
			}
			o.Append("end " + (kind == "" ? "function" : kind) + "\n\n");
			return;
		}
		if (node is ControlNode)
		{
			owner = Regex.Replace(node.Name, @"\(.*$", "");
			o.Append("// ======== control " + node.Name + "\n");
		}
		else if (node is StructureNode)
		{
			o.Append("//# " + node.Name + "\nstructure " + node.Name + "\n" + Indent(text) + "end structure\n\n");
			return;
		}
		else if (text != "" && !top)
		{
			o.Append("// " + (owner == "" ? "" : owner + ": ") + node.Name + "\n" + Indent(text) + "\n");
		}
		else if (text != "")
		{
			o.Append(text + "\n");
		}
		foreach (TreeNode child in node.Children)
		{
			Write(child, owner, false, o);
		}
	}

	// An else that holds nothing but one if is written "else if", as a programmer would. Anything after that inner if
	// belongs to the else, so then the two stay apart.
	private static List<string> Chained(List<string> lines)
	{
		int Depth(string line) => line.Length - line.TrimStart().Length;
		for (int i = lines.Count - 2; i >= 0; i--)
		{
			if (lines[i].Trim() != "else" || !lines[i + 1].TrimStart().StartsWith("if ") || !lines[i + 1].EndsWith("then") || Depth(lines[i + 1]) != Depth(lines[i]) + 4)
			{
				continue;
			}
			int inner = lines.FindIndex(i + 2, l => l.Trim() == "end if" && Depth(l) == Depth(lines[i + 1]));
			if (inner < 0 || inner + 1 >= lines.Count || lines[inner + 1].Trim() != "end if" || Depth(lines[inner + 1]) != Depth(lines[i]))
			{
				continue;
			}
			lines[i] = lines[i] + " " + lines[i + 1].TrimStart();
			lines.RemoveAt(inner);
			for (int k = i + 2; k < inner; k++)
			{
				lines[k] = lines[k].Substring(4);
			}
			lines.RemoveAt(i + 1);
		}
		return lines;
	}

	// Every block has to open and close in order, and nothing may jump to a place that is not shown.
	private static string Tangled(IEnumerable<string> lines)
	{
		Stack<string> open = new Stack<string>();
		foreach (string raw in lines)
		{
			string line = raw.Trim(), word = Regex.Match(line, @"^\w+(?: (?:if|choose|try|case))?").Value;
			if (Regex.IsMatch(line, @"^(?:else )?if .* then (?:not )?goto [0-9A-F]{4}$") || Regex.IsMatch(line, "^goto [0-9A-F]{4}$"))
			{
				return "a jump is left over";
			}
			string closes = null;
			if (line.StartsWith("if ") && line.EndsWith("then")) open.Push("if");
			else if (line.StartsWith("for ") && line.Contains(" to ")) open.Push("for");
			else if (line == "do" || line.StartsWith("do while ") || line.StartsWith("do until ")) open.Push("do");
			else if (line.StartsWith("choose case ")) open.Push("choose");
			else if (line == "try") open.Push("try");
			else if (word == "end if") closes = "if";
			else if (line == "next") closes = "for";
			else if (line == "loop" || line.StartsWith("loop while ") || line.StartsWith("loop until ")) closes = "do";
			else if (word == "end choose") closes = "choose";
			else if (word == "end try") closes = "try";
			else if ((line == "else" || line.StartsWith("else if ")) && (open.Count == 0 || open.Peek() != "if")) return "an else without its if";
			else if (line.StartsWith("case ") && (open.Count == 0 || open.Peek() != "choose")) return "a case outside its choose";
			else if ((line == "exit" || line == "continue") && !open.Contains("for") && !open.Contains("do")) return "a loop exit outside a loop";
			if (closes != null && (open.Count == 0 || open.Pop() != closes))
			{
				return "blocks that do not nest";
			}
		}
		return open.Count > 0 ? "a block that never ends" : null;
	}

	private static string Indent(string text)
	{
		return string.Concat(text.Split('\n').Where(l => l.Trim() != "").Select(l => "    " + l.TrimEnd() + "\n"));
	}

	// A compiled DataWindow keeps its SQL, column names and texts as plain strings among binary layout data.
	private static string DataWindow(byte[] data, bool unicode)
	{
		List<string> found = new List<string>();
		StringBuilder run = new StringBuilder();
		void End()
		{
			string s = run.ToString().Trim();
			if (s.Length >= 3 && s.Any(char.IsLetter) && (found.Count == 0 || found[found.Count - 1] != s))
			{
				found.Add(s);
			}
			run.Clear();
		}
		string all = unicode ? null : Ansi.GetString(data);
		int count = unicode ? data.Length / 2 : all.Length;
		foreach (int shift in unicode ? new[] { 0, 1 } : new[] { 0 })
		{
			for (int i = 0; i < count - shift; i++)
			{
				char c = unicode ? (char)(data[i * 2 + shift] | data[i * 2 + shift + 1] << 8) : all[i];
				if ((c >= ' ' && c < '\u007f') || c == '\t' || c == '\r' || c == '\n' || (c >= '\u00c0' && c < '\u0250' && run.Length > 0))
				{
					run.Append(c);
				}
				else
				{
					End();
				}
			}
			End();
		}
		bool Sql(string s) => Regex.IsMatch(s, @"^\s*(PBSELECT\s*\(|SELECT\b|WITH\b.*\bSELECT\b|UPDATE\b|INSERT\b|DELETE\b|EXEC(UTE)?\b|\d+\s+EXECUTE\b)", RegexOptions.IgnoreCase | RegexOptions.Singleline) && s.Length > 12;
		StringBuilder o = new StringBuilder("// DataWindow. Its SQL and texts are recovered below; its layout is not.\n\n");
		foreach (string s in found.Where(Sql).Distinct())
		{
			o.Append("//# sql\n" + s.Replace("\r\n", "\n").Replace("~\"", "\"") + "\n\n");
		}
		o.Append("//# texts\n" + string.Join("\n", found.Where(s => !Sql(s)).Distinct()) + "\n");
		return o.ToString();
	}

	public static int Main(string[] a)
	{
		Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
		Ansi = Encoding.GetEncoding(int.Parse(a[3]));
		Tables = a[2];
		if (a.Length > 4 && a[4].StartsWith("@"))
		{
			Neighbours = File.ReadAllLines(a[4].Substring(1));
		}
		PbProject project = new PbProject(a[0]);
		PbFile file = project.Files[0];
		List<object> report = new List<object>();
		HashSet<string> used = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
		string[] kinds = { "apl", "str", "fun", "win", "men", "udo" };
		HashSet<string> sources = new HashSet<string>(file.Entries.Where(e => e.Suffix.ToLower().StartsWith("sr")).Select(e => e.Name.ToLower() + "." + e.Suffix.ToLower()));
		Dictionary<string, string> sourceOf = new Dictionary<string, string> { { "apl", "sra" }, { "str", "srs" }, { "fun", "srf" }, { "win", "srw" }, { "men", "srm" }, { "udo", "sru" }, { "dwo", "srd" } };
		foreach (PbEntry entry in file.Entries)
		{
			string kind = entry.Suffix.ToLower(), state = "complete", made = "pbread", text = null;
			if (sourceOf.ContainsKey(kind) && sources.Contains(entry.Name.ToLower() + "." + sourceOf[kind]))
			{
				continue; // the original source of this object is in the same library
			}
			string lost;
			if (kind.StartsWith("sr"))
			{
				made = "original";
				state = "the maker's own source, found inside the library";
				text = entry.Source;
			}
			else if (kinds.Contains(kind) && entry.IsNative)
			{
				state = "INCOMPLETE: only declared here; its code is in a native extension (.pbx or .dll)";
				text = "// " + entry.EntryName + " is declared here, but its code is in a native extension: a .pbx or .dll beside this library.\n";
			}
			else if (Lost.TryGetValue(entry, out lost))
			{
				state = "INCOMPLETE: the object could not be read (" + lost + ")";
				text = "// INCOMPLETE: the object could not be read (" + lost + ")\n";
			}
			else if (kind == "dwo")
			{
				state = "DataWindow: SQL and texts only, not its layout";
				text = DataWindow(entry.Raw, project.IsUnicode);
			}
			else if (kinds.Contains(kind))
			{
				PbType parent = entry.EntryObject?.InheritType;
				StringBuilder o = new StringBuilder("// " + entry.EntryName + (parent == null ? "" : ", built on " + parent.Name) + "\n\n");
				try
				{
					Write(new EntryNode(entry), "", true, o);
				}
				catch (Exception problem)
				{
					o.Append("// INCOMPLETE: the rest of this object could not be printed (" + problem.GetType().Name + ": " + problem.Message + ")\n");
				}
				text = o.ToString();
				int bad = Regex.Matches(text, "// INCOMPLETE: ").Count, vague = Regex.Matches(text, @"\.UNNAMED_").Count;
				if (bad > 0)
				{
					state = "INCOMPLETE: " + bad + " place(s) could not be recovered";
				}
				else if (vague > 0)
				{
					state = "complete, with " + vague + " place(s) marked as a guess";
				}
			}
			else if (kind == "exe")
			{
				text = entry.Source;
				made = "listing";
				state = "the libraries and objects this program loads";
			}
			string where = Regex.Replace(entry.EntryName, @"[^\w.$#%-]+", "_").Trim('.');
			if (where == "" || where.Length > 120)
			{
				where = "object." + Regex.Replace(kind, @"\W", "");
			}
			for (int n = 2; !used.Add(where); n++)
			{
				where = Regex.Replace(where, @"^(~\d+~)?", "~" + n + "~");
			}
			if (text == null)
			{
				File.WriteAllBytes(Path.Combine(a[1], where), entry.Raw);
				made = "embedded";
				state = "a file carried inside the library";
			}
			else
			{
				where += made == "original" || kind == "exe" ? "" : ".txt";
				File.WriteAllText(Path.Combine(a[1], where), text.Replace("\r\n", "\n").TrimEnd() + "\n", new UTF8Encoding(false));
			}
			report.Add(new { file = where, kind, made, state });
		}
		Console.WriteLine(JsonSerializer.Serialize(new { version = (int)project.Version, unicode = project.IsUnicode, entries = report }));
		return 0;
	}
}
