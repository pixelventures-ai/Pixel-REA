// Native code: the last touches once values are in place. Comparisons made through a helper
// become comparisons, tests that only ask whether a call failed go away, and the loops the
// runtime helps with are put back together.
import { tidy } from './tidy.ts';
import { BIN, CALL, I, NOT, map, negate, show, walk } from './ir.ts';
import type { Block, E, S } from './ir.ts';
import type { NReader } from './native.ts';
import type { Lifted } from './pcode.ts';

/** Say a value more simply without changing it. */
export function simple(e: E): E {
  const f = (e: E): E => {
    e = kidsOf(e);
    if (e.k === 'bin' && (NOT[e.op]) && e.r.k === 'i') {
      const l = e.l;
      if (l.k === 'call' && l.f === '@cmp' && e.r.v === 0) return f(BIN(e.op, l.a[0], l.a[1], 'Bool'));
      if (l.k === 'call' && l.f === '@cmpt' && e.r.v === 0) return BIN(e.op, CALL('StrComp', [l.a[0], l.a[1], I(1)], 'I2'), I(0), 'Bool');
      const cond = l.t === 'Bool' && (l.k === 'bin' && (NOT[l.op] || /^(And|Or|Xor|Is|Like)$/.test(l.op)) || l.k === 'un' && l.op === 'Not' || l.k === 'call');
      if (cond && (e.op === '=' || e.op === '<>')) { if (e.r.v === 0) return e.op === '<>' ? l : negate(l); if (e.r.v === -1) return e.op === '=' ? l : negate(l); }
      if (l.k === 'i') { const a = l.v, b = e.r.v; const v = { '=': a === b, '<>': a !== b, '<': a < b, '>': a > b, '<=': a <= b, '>=': a >= b }[e.op]; return I(v ? -1 : 0, 'Bool'); }
    }
    if (e.k === 'bin' && e.op === '@raw') return e.l;
    if (e.k === 'un' && e.op === 'Not' && e.e.k === 'bin' && NOT[e.e.op] && e.e.t === 'Bool') return negate(e.e);
    return e;
  };
  const kidsOf = (e: E): E => {
    switch (e.k) {
      case 'fld': return { ...e, o: f(e.o) }; case 'ix': return { ...e, a: f(e.a), i: e.i.map(f) }; case 'mem': return { ...e, o: f(e.o), a: e.a.map(f) }; case 'call': return { ...e, a: e.a.map(f) };
      case 'bin': return { ...e, l: f(e.l), r: f(e.r) }; case 'un': case 'adr': case 'is': return { ...e, e: f(e.e) }; default: return e;
    }
  };
  return f(e);
}
export const each = (b: Block, f: (e: E) => E) => {
  b.s = b.s.map(s => (s.k === 'set' ? { ...s, d: f(s.d), e: f(s.e) } : s.k === 'do' ? { ...s, e: f(s.e) } : s.k === 'raw' ? { ...s, a: s.a.map(f) } : s));
  if (b.t.k === 'if') b.t.c = f(b.t.c); else if (b.t.k === 'on') b.t.e = f(b.t.e); else if (b.t.k === 'for') { b.t.a = b.t.a.map(f); b.t.ctr = f(b.t.ctr); }
};

export function finish(L: Lifted, n: NReader) {
  for (const b of L.blocks) {
    // texts on their way to a Declare: write the text itself, not the converted copy
    if (b.t.k === 'if' && b.t.c.k === 'w' && b.t.c.v === '@ok') b.t = { k: 'go', to: b.t.t }; // "did the call work?": the way out on failure is VB's own
  }
  tidy(L.blocks, L.temps, L.sure);
  for (const b of L.blocks) each(b, simple);
  tidy(L.blocks, L.temps, L.sure);
  for (const b of L.blocks) {
    each(b, simple);
    b.s = b.s.filter(s => !(s.k === 'set' && show(s.d) === show(s.e)));
    if (b.t.k === 'if' && b.t.c.k === 'i') b.t = { k: 'go', to: b.t.c.v ? b.t.t : b.t.f };
  }
  loops(L);
  // anything made for this reader only must not reach the text
  for (const b of L.blocks) each(b, e => { walk(e, x => { if (x.k === 'call' && x.f[0] === '@' || x.k === 'var' && x.n[0] === '@' && x.n !== '@Global' || x.k === 'w' && x.v[0] === '@') { const w = `a value (${x.k === 'call' ? x.f : x.k === 'var' ? x.n : (x as { v: string }).v}) could not be put into words`; if (!L.why.includes(w)) L.why.push(w); } }); return e; });
  void n;
}

/** For Each, and For with a Variant or Currency counter: the runtime keeps these loops. */
function loops(L: Lifted) {
  const by = new Map(L.blocks.map(b => [b.id, b]));
  for (const b of L.blocks) {
    if (b.t.k !== 'if') continue;
    let c = b.t.c, yes = b.t.t, no = b.t.f;
    if (c.k === 'un' && c.op === 'Not') { c = c.e; [yes, no] = [no, yes]; }
    if (c.k === 'bin' && (c.op === '=' || c.op === '<>') && c.r.k === 'i' && c.r.v === 0) { if (c.op === '=') [yes, no] = [no, yes]; c = c.l; }
    if (c.k !== 'call') continue;
    if (c.f === '@gosub') { b.t = { k: 'gosub', to: no, f: yes }; continue; }
    if (c.f === '@for') b.t = { k: 'for', head: '', ctr: c.a[0], a: c.a[3].k === 'i' && c.a[3].v === 1 ? [c.a[1], c.a[2]] : [c.a[1], c.a[2], c.a[3]], body: yes, out: no, va: 0 };
    else if (c.f === '@each') b.t = { k: 'for', head: 'Each', ctr: c.a[0], a: [c.a[1]], body: yes, out: no, va: 0 };
    else if (c.f === '@next') b.t = { k: 'next', body: yes, out: no };
  }
  void by;
}
export type { S };
export { map };
