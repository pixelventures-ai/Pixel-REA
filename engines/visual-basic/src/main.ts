// vbread <program> <folder> : writes the recovered source of a Visual Basic 5 or 6 program.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Program } from './project.ts';
import { PReader, findFunctions } from './pcode.ts';
import { tidy } from './tidy.ts';
import { shape } from './shape.ts';
import { write } from './write.ts';
import type { Obj, Proc } from './project.ts';
import { instructions } from './list.ts';
import { NReader, routinesOf } from './native.ts';
import { finish, trueFalse } from './finish.ts';

/** One routine that cannot be read must not cost the others, and must not go missing either. */
const lost = (P: Program, q: Proc, e: unknown): string[] => write(P, { proc: q, isFunc: false, types: new Map(), names: new Map(), decl: [], why: [`it could not be read (${(e as Error).message.slice(0, 120)})`] });

export function readPcode(P: Program): Map<Proc, string[]> {
  const recs = new Set<string>();
  findFunctions(P);
  // the first pass learns what only other routines show: which are functions, which arrays hold records
  for (const q of P.procs.values()) { try { new PReader(P, q, recs).run(); } catch { /* told in the second pass */ } }
  const r = new Map<Proc, string[]>();
  for (const q of P.procs.values()) {
    const rd = new PReader(P, q, recs);
    let L; try { L = rd.run(); } catch (e) { r.set(q, lost(P, q, e)); continue; }
    tidy(L.blocks, L.temps, L.sure);
    trueFalse(L, q);
    const types = L.types;
    if (rd.result !== undefined && types.get(rd.result)) types.set(-9999, types.get(rd.result)!);
    const ret = P.returns.get(q.key); if (ret) types.set(-9999, ret);
    r.set(q, write(P, { proc: q, isFunc: L.isFunc, guess: rd.guess, types, names: L.names, decl: L.decl, why: L.why, shape: shape(L.blocks, L.entry, L.handlers), classes: rd.classes, sizes: rd.sizes }));
  }
  return r;
}

export function readNative(P: Program): Map<Proc, string[]> {
  const recs = new Set<string>(), flows = routinesOf(P), r = new Map<Proc, string[]>();
  // the first pass learns what only other routines show: which return a value, which arrays hold records
  for (const [q, f] of flows) { try { const n = new NReader(P, q, f, recs), L = n.run(); finish(L, n); } catch { /* told in the second pass */ } }
  let first = true;
  for (const [q, f] of flows) {
    const n = new NReader(P, q, f, recs);
    // what looked like an argument may be the place for a result: judged again now that every caller is known
    if (first) { first = false; for (const [k, v] of n.w.hidden) if (!v) n.w.hidden.delete(k); for (const r of recs) if (/^(var|arg)_|^r\d/.test(r)) recs.delete(r); }
    let L; try { L = n.run(); finish(L, n); } catch (e) { r.set(q, lost(P, q, e)); continue; }
    r.set(q, write(P, { proc: q, isFunc: n.isFunc, types: L.types, names: L.names, decl: L.decl, why: L.why, shape: f.blocks.size ? shape(L.blocks, L.entry, L.handlers) : undefined, classes: n.classes, sizes: n.sizes }));
  }
  return r;
}

/** The name of a part comes from the program being read, so it is not trusted as a file name: letters, digits, - and _ only, and never the same twice. */
export function fileFor(name: string, index: number, ext: string, used: Set<string>): string {
  const base = name.replace(/[^\p{L}\p{N}_-]/gu, '_').slice(0, 80) || `Object${index}`;
  let f = `${base}.${ext}`;
  for (let n = 2; used.has(f.toLowerCase()); n++) f = `${base}_${n}.${ext}`;
  used.add(f.toLowerCase());
  return f;
}

/** The fixed arrays an object declares. */
function fixedLines(P: Program, o: Obj): string[] {
  return [...o.fixed].map(([off, q]) => {
    const v = o.vars.get(off), n = v?.n ?? P.globals.get(o.o.modulePublicVA + off)?.n ?? `${o.o.kind === 'Module' ? 'g' : 'm'}_${off.toString(16).toUpperCase()}`;
    return `${v ? 'Public' : 'Private'} ${n}(${q.dims.map(d => `${d.lb} To ${d.lb + d.n - 1}`).join(', ')})${q.vt ? ` As ${q.vt}` : ` ' records of ${q.size} bytes`}`;
  });
}

export interface Part { file: string; name: string; kind: string; routines: number; unnamed: number; incomplete: number; missing: number; guessed: boolean }
const EXT: Record<string, string> = { Form: 'frm', MDIForm: 'frm', Module: 'bas', Class: 'cls', UserControl: 'ctl', PropertyPage: 'pag', UserDocument: 'dob', Designer: 'dsr' };

export function writeAll(src: string, out: string): { P: Program; parts: Part[] } {
  const P = new Program(new Uint8Array(readFileSync(src)));
  mkdirSync(out, { recursive: true });
  const used = new Set<string>(), parts: Part[] = [], text = P.p.isPCode ? readPcode(P) : readNative(P);
  const put = (name: string, kind: string, index: number, ext: string, head: string[], list: [Proc, string[]][], says = 0) => {
    const file = fileFor(name, index, ext, used);
    list.sort((a, b) => a[0].order - b[0].order);
    writeFileSync(join(out, file), [...head, ...list.flatMap(([, t]) => [...t, ''])].join('\n'));
    parts.push({ file, name, kind, routines: list.length, unnamed: list.filter(([q]) => !q.known).length, incomplete: list.filter(([, t]) => t.some(l => /^\s*' INCOMPLETE: /.test(l))).length, missing: P.p.isPCode ? Math.max(0, says - list.length) : 0, guessed: list.some(([q]) => !!(q as { guessed?: boolean }).guessed) });
  };
  for (const o of P.objs) put(o.o.name, o.o.kind, o.o.index, EXT[o.o.kind] ?? 'bas', [(o.form?.frm ?? '').replace(/\r\n/g, '\n').replace(/Attribute VB_Name = .*\n?/, ''), `Attribute VB_Name = "${o.o.name}"`, '', ...[...o.vars.values()].filter(v => !o.fixed.has(v.off)).map(v => `Public ${v.n} As ${v.cls ?? v.t}`), ...fixedLines(P, o), ''], [...text].filter(([q]) => q.obj === o.o.index), claimed(o));
  // code that no part of the program lays claim to is still code
  const known = new Set(P.objs.map(o => o.o.index)), rest = [...text].filter(([q]) => !known.has(q.obj));
  if (rest.length) put('Unplaced', 'Module', -1, 'bas', ["' Which part of the program these routines belong to is not known.", ''], rest);
  return { P, parts };
}

/** How many routines a part says it has, without what it declares from other libraries. */
const claimed = (o: Obj): number => { const n = o.o.methodCount - o.o.pcodeMethodCount; return n > 0 && n < 20000 ? n : 0; };

function main(a: string[]) {
  if (a[0] === '--instructions' && a.length === 4) return void process.stdout.write(instructions(new Program(new Uint8Array(readFileSync(a[1]))), a[2], a[3]) + '\n');
  if (a.length !== 2) { process.stderr.write('usage: main.ts PROGRAM FOLDER   or   main.ts --instructions PROGRAM PART ROUTINE\n'); process.exitCode = 2; return; }
  const { P, parts } = writeAll(a[0], a[1]);
  process.stdout.write(JSON.stringify({ compiled: P.p.isPCode ? 'p-code' : 'machine code', project: P.p.projectName, starts: [...P.procs.values()].some(q => q.kind === 'main') ? 'Sub Main' : '', declares: [...new Set([...P.declByStub.values(), ...P.declByEntry.values()])].sort(), notes: P.notes, parts }) + '\n');
}
if (process.argv[1]?.endsWith('/main.ts')) {
  try { main(process.argv.slice(2)); } catch (e) { process.stderr.write(`${(e as Error).message}\n`); process.exitCode = 1; }
}
