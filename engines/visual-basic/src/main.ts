// vbread <program> <folder> : writes the recovered source of a Visual Basic 5 or 6 program.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Program } from './project.ts';
import { PReader, findFunctions } from './pcode.ts';
import { tidy } from './tidy.ts';
import { shape } from './shape.ts';
import { write } from './write.ts';
import type { Obj, Proc } from './project.ts';
import { NReader, routinesOf } from './native.ts';
import { finish } from './finish.ts';

export function readPcode(P: Program): Map<Proc, string[]> {
  const recs = new Set<string>();
  findFunctions(P);
  // the first pass learns what only other routines show: which are functions, which arrays hold records
  for (const q of P.procs.values()) { try { new PReader(P, q, recs).run(); } catch { /* told in the second pass */ } }
  const r = new Map<Proc, string[]>();
  for (const q of P.procs.values()) {
    const rd = new PReader(P, q, recs);
    const L = rd.run();
    tidy(L.blocks, L.temps, L.sure);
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
    const L = n.run();
    finish(L, n);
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

export function writeAll(src: string, out: string): Program {
  const P = new Program(new Uint8Array(readFileSync(src)));
  mkdirSync(out, { recursive: true });
  const used = new Set<string>();
  const text = P.p.isPCode ? readPcode(P) : readNative(P);
  for (const o of P.objs) {
    const list = [...text].filter(([q]) => q.obj === o.o.index).sort((a, b) => a[0].order - b[0].order);
    const ext = { Form: 'frm', MDIForm: 'frm', Module: 'bas', Class: 'cls', UserControl: 'ctl', PropertyPage: 'pag', UserDocument: 'dob', Designer: 'dsr' }[o.o.kind];
    writeFileSync(join(out, fileFor(o.o.name, o.o.index, ext, used)), [(o.form?.frm ?? '').replace(/\r\n/g, '\n').replace(/Attribute VB_Name = .*\n?/, ''), `Attribute VB_Name = "${o.o.name}"`, '', ...[...o.vars.values()].filter(v => !o.fixed.has(v.off)).map(v => `Public ${v.n} As ${v.cls ?? v.t}`), ...fixedLines(P, o), '', ...list.flatMap(([, t]) => [...t, ''])].join('\n'));
  }
  return P;
}
if (process.argv[1]?.endsWith('/main.ts')) writeAll(process.argv[2], process.argv[3]);
