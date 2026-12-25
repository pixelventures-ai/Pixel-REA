// The finished text of one routine.
import { asStatement, calls, map, negate, show, some, walk } from './ir.ts';
import type { E, S, Ty } from './ir.ts';
import type { N, Shape } from './shape.ts';
import type { Proc, Program } from './project.ts';
import { hex } from './project.ts';

export interface Routine { proc: Proc; guess?: string; isFunc: boolean; types: Map<number, Ty>; names: Map<number, string>; decl: string[]; why: string[]; shape?: Shape; argList?: string; classes?: Map<number, string>; sizes?: Map<number, number> }
const VBT: Record<string, string> = { UI1: 'Byte', I1: 'Byte', I2: 'Integer', I4: 'Long', R4: 'Single', R8: 'Double', Cy: 'Currency', Date: 'Date', Bool: 'Boolean', Str: 'String', Var: 'Variant', Obj: 'Object' };

export function write(P: Program, r: Routine): string[] {
  const { proc, why } = r;
  const body: string[] = [];
  const word = proc.prop ? 'Property' : r.isFunc ? 'Function' : 'Sub';
  const used = new Map<number, { n: string; t: Ty }>();
  const label = (x: number) => `L_${hex(x)}`;
  const note = (e: E) => walk(e, x => {
    if (x.k === 'bad' && !why.includes(x.why)) why.push(x.why);
    if (x.k === 'var' && x.slot !== undefined && x.slot < 0 && x.n !== proc.name) used.set(x.slot, { n: x.n, t: used.get(x.slot)?.t || (r.types.get(x.slot) ?? x.t ?? '') });
  });
  const out = (d: number, t: string) => body.push('    '.repeat(d) + t);

  const stmt = (s: S): string | undefined => {
    if (s.k === 'free') return undefined;
    if (s.k === 'raw') { s.a.forEach(note); let k = 0; return s.t.replace(/\$(?![\w(]*\$?=)|@(\d+)/g, (m, l) => (l !== undefined ? label(Number(l)) : m === '$' && k < s.a.length ? show(s.a[k++]) : m)); }
    if (s.k === 'do') { note(s.e); return asStatement(s.e); }
    note(s.d); note(s.e);
    const e = plainValue(s.d, s.e, r.types);
    return `${s.obj ? 'Set ' : ''}${show(s.d)} = ${show(e)}${s.word ? `  ' copies ${s.word}` : ''}`;
  };

  const empty = (n: N[]): boolean => n.every(x => x.k === 'b' && !x.b.s.length && !r.shape!.labels.has(x.b.id) || x.k === 'if' && empty(x.a) && empty(x.e) && !calls(x.c));
  const list = (n: N[], d: number) => {
    for (let i = 0; i < n.length; i++) {
      const x = n[i];
      switch (x.k) {
        case 'b': if (r.shape!.labels.has(x.b.id)) body.push(`${label(x.b.id)}:`); for (const s of x.b.s) { const t = stmt(s); if (t !== undefined) out(d, t); } break;
        case 'if': {
          if (empty(x.a) && empty(x.e) && !calls(x.c)) break; // both ways do the same
          note(x.c);
          const sel = asSelect(x);
          if (sel) {
            note(sel.on);
            out(d, `Select Case ${show(sel.on)}`);
            for (const c of sel.cases) { out(d + 1, `Case ${c.on.join(', ')}`); list(c.n, d + 2); }
            if (sel.els.length) { out(d + 1, 'Case Else'); list(sel.els, d + 2); }
            out(d, 'End Select'); break;
          }
          out(d, `If ${show(x.c)} Then`); list(x.a, d + 1);
          let e = x.e;
          for (;;) {
            const [h, j] = e;
            if (h?.k === 'b' && !h.b.s.length && !r.shape!.labels.has(h.b.id) && j?.k === 'if' && e.length === 2 && j.id === h.b.id) { note(j.c); out(d, `ElseIf ${show(j.c)} Then`); list(j.a, d + 1); e = j.e; continue; }
            break;
          }
          if (e.length) { out(d, 'Else'); list(e, d + 1); }
          out(d, 'End If'); break;
        }
        case 'do': {
          let m = x.n, pre = '', post = '';
          const [h, j] = m;
          if (h?.k === 'b' && !h.b.s.length && !r.shape!.labels.has(h.b.id) && j?.k === 'if' && j.id === h.b.id) {
            if (!j.e.length && j.a.length === 1 && j.a[0].k === 'exit' && j.a[0].w === 'Do') { note(j.c); pre = until(j.c); m = m.slice(2); }
          }
          const z = m[m.length - 1];
          if (!pre && z?.k === 'if' && !z.e.length && z.a.length === 1 && z.a[0].k === 'exit' && z.a[0].w === 'Do') { note(z.c); post = until(z.c); m = m.slice(0, -1); }
          out(d, 'Do' + pre); list(m, d + 1); out(d, 'Loop' + post); break;
        }
        case 'for': {
          const f = x.f; note(f.ctr); f.a.forEach(note);
          out(d, f.head === 'Each' ? `For Each ${show(f.ctr)} In ${show(f.a[0])}` : `For ${show(f.ctr)} = ${show(f.a[0])} To ${show(f.a[1])}${f.a[2] ? ` Step ${show(f.a[2])}` : ''}`);
          list(x.n, d + 1); out(d, `Next ${show(f.ctr)}`); break;
        }
        case 'jump': out(d, `GoTo ${label(x.to)}`); break;
        case 'exit': out(d, `Exit ${x.w === 'Sub' ? word : x.w}`); break;
        case 'on': note(x.t.e); out(d, `On ${show(x.t.e)} ${x.t.how} ${x.t.to.map(label).join(', ')}`); break;
        case 'gosub': out(d, `GoSub ${label(x.to)}`); break;
        case 'gret': out(d, 'Return'); break;
        case 'res': out(d, x.t + (x.to !== undefined ? ' ' + label(x.to) : '')); break;
        case 'stop': break;
      }
    }
  };
  if (r.shape) list(r.shape.nodes, 1); else why.push('its jumps could not be written out');

  const lines: string[] = [];
  // a Variant handed over by value takes four places; the three behind it are no arguments of their own
  const said = (n: string) => body.some(l => new RegExp(`\\b${n}\\b`).test(l));
  const a = proc.args?.map(x => `${x.opt ? 'Optional ' : ''}${x.ref || x.ary ? '' : 'ByVal '}${x.n}${x.ary ? '()' : ''} As ${x.cls ? x.cls.replace(/^_/, '') : x.t}`) ?? [...r.names].filter(([o, n]) => o >= 8 && !([4, 8, 12].some(k => r.types.get(o - k) === 'Var') && !said(n))).sort((p, q) => p[0] - q[0]).map(([o, n]) => n + (VBT[r.types.get(o) ?? ''] ? ` As ${VBT[r.types.get(o)!]}` : ''));
  const ret = r.isFunc ? ` As ${proc.ret ?? VBT[r.types.get(-9999) ?? ''] ?? 'Variant'}` : '';
  lines.push(`${proc.kind === 'public' || proc.kind === 'main' ? 'Public' : 'Private'} ${word}${proc.prop ? ' ' + proc.prop : ''} ${proc.name}(${a.join(', ')})${ret}`);
  if (!proc.known) lines.push("    ' The program holds no name for this routine.");
  if (r.guess) lines.push(`    ' If this is a function, ${r.guess} is its result: it is stored but never read here, and nothing in the program calls this routine by name.`);
  if (why.length) for (const w of why) lines.push(`    ' INCOMPLETE: ${w}.`);
  const auto = new Set(r.decl.map(x => x.split(' ')[0]));
  for (const x of r.decl) lines.push(`    Dim ${x}`);
  for (const [slot, v] of [...used].sort((p, q) => q[0] - p[0])) if (!auto.has(v.n)) lines.push(`    Dim ${v.n}${r.sizes?.has(slot) ? ` As String * ${r.sizes.get(slot)}` : r.classes?.get(slot) && (v.t === 'Obj' || !v.t) ? ` As ${r.classes.get(slot)!.replace(/^_/, '')}` : VBT[v.t] ? ` As ${VBT[v.t]}` : ''}`);
  if (lines.length > 1 && body.length) lines.push('');
  lines.push(...body, `End ${word}`);
  return lines;
}

function until(c: E): string { const n = negate(c); return show(n).length <= show(c).length + 4 && !(n.k === 'un' && n.op === 'Not') ? ` While ${show(n)}` : ` Until ${show(c)}`; }

/** A conversion that storing the value would do anyway is not written. */
function plainValue(d: E, e: E, types: Map<number, Ty>): E {
  const t = d.k === 'var' && d.slot !== undefined ? types.get(d.slot) ?? d.t : d.t;
  if (e.k === 'call' && e.cls === 'implicit' && e.a.length === 1 && t && (e.t === t)) return e.a[0];
  if (e.k === 'i' && t === 'Bool') return { ...e, t: 'Bool' };
  return e;
}

/** A chain of tests of one value is a Select Case. */
function asSelect(x: Extract<N, { k: 'if' }>): { on: E; cases: { on: string[]; n: N[] }[]; els: N[] } | undefined {
  const cases: { on: string[]; n: N[] }[] = [];
  let on: E | undefined, cur: N = x, els: N[] = [];
  for (;;) {
    if (cur.k !== 'if') return undefined;
    let p = caseOf(cur.c, on), a = cur.a, e = cur.e;
    if (!p || !cur.e.length && p.t[0].startsWith('Is <>')) { const q = caseOf(negate(cur.c), on); if (q && !cur.e.length) { p = q; a = []; e = cur.a; } } // a Case with nothing in it
    if (!p) return undefined;
    on = p.on;
    cases.push({ on: p.t, n: a });
    els = e;
    const [h, j] = els;
    if (h?.k === 'b' && !h.b.s.length && j?.k === 'if' && els.length === 2 && j.id === h.b.id && caseOf(j.c, on)) { cur = j; continue; }
    break;
  }
  return cases.length >= 2 && on && !calls(on) && (on.k === 'var' || on.k === 'fld' || on.k === 'ix') ? { on, cases, els } : undefined;
}
function caseOf(c: E, on?: E): { on: E; t: string[] } | undefined {
  if (c.k !== 'bin') return undefined;
  if (c.op === 'Or') { const l = caseOf(c.l, on), r = l && caseOf(c.r, l.on); return l && r ? { on: l.on, t: [...l.t, ...r.t] } : undefined; }
  const fixed = (e: E) => !some(e, x => x.k !== 'i' && x.k !== 'f' && x.k !== 's' && x.k !== 'un');
  if (c.op === 'And' && c.l.k === 'bin' && c.r.k === 'bin' && c.l.op === '>=' && c.r.op === '<=' && show(c.l.l) === show(c.r.l) && (!on || show(on) === show(c.l.l)) && fixed(c.l.r) && fixed(c.r.r)) return { on: c.l.l, t: [`${show(c.l.r)} To ${show(c.r.r)}`] };
  if (!/^(=|<>|<|>|<=|>=)$/.test(c.op) || on && show(on) !== show(c.l) || !fixed(c.r)) return undefined;
  if (c.r.k === 'i' && c.r.t === 'Bool') return undefined;
  return { on: c.l, t: [c.op === '=' ? show(c.r) : `Is ${c.op} ${show(c.r)}`] };
}
export { map };
