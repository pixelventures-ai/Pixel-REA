// Native code: the last touches once values are in place. Comparisons made through a helper
// become comparisons, tests that only ask whether a call failed go away, and the loops the
// runtime helps with are put back together.
import { tidy } from './tidy.ts';
import { BIN, CALL, I, NOT, map, negate, show, walk } from './ir.ts';
import type { Block, E, S } from './ir.ts';
import { terms } from './native.ts';
import type { NReader } from './native.ts';
import type { Lifted } from './pcode.ts';
import type { Proc } from './project.ts';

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
      if (l.k === 'bin' && (l.op === '-' || l.op === '+') && l.r.k === 'i' && (e.op === '=' || e.op === '<>') && l.t !== 'R8') return f(BIN(e.op, l.l, I(l.op === '-' ? e.r.v + l.r.v : e.r.v - l.r.v, e.r.t), 'Bool'));
      if (l.k === 'i') { const a = l.v, b = e.r.v; const v = { '=': a === b, '<>': a !== b, '<': a < b, '>': a > b, '<=': a <= b, '>=': a >= b }[e.op]; return I(v ? -1 : 0, 'Bool'); }
    }
    if (e.k === 'bin' && e.op === '-' && e.r.k === 'call' && e.r.f === '@high' && e.l.k === 'bin' && e.l.op === 'Xor' && show(e.l.r) === show(e.r) && show(e.l.l) === show(e.r.a[0])) return CALL('Abs', [e.l.l], e.l.l.t);
    if (e.k === 'bin' && e.op === '\\' && e.r.k === 'i' && e.r.v && e.l.k === 'bin' && e.l.op === '*' && e.l.r.k === 'i' && e.l.r.v === e.r.v) return e.l.l;
    if (e.k === 'un' && e.op === '-' && e.e.k === 'un' && e.e.op === '-') return e.e.e;
    if (e.k === 'bin' && (e.op === '=' || e.op === '<>') && e.r.k === 'i' && e.r.v === 0 && e.l.k === 'un' && e.l.op === '-') return f(BIN(e.op, e.l.e, e.r, 'Bool'));
    if (e.k === 'bin' && e.op === '@raw') return BIN('*', e.l, I(10000), 'R8');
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

/** A yes/no variable is given True or False, not -1 or 0. */
export function trueFalse(L: Lifted, proc: Proc) {
  for (const b of L.blocks) for (const s of b.s) if (s.k === 'set' && s.e.k === 'i' && (s.e.v === 0 || s.e.v === -1) && (s.d.k === 'var' && s.d.n === proc.name ? proc.ret === 'Boolean' : (s.d as { t?: string }).t === 'Bool')) s.e = { ...s.e, t: 'Bool' };
}

export function finish(L: Lifted, n: NReader) {
  for (const b of L.blocks) {
    // texts on their way to a Declare: write the text itself, not the converted copy
    if (b.t.k === 'if' && b.t.c.k === 'w' && b.t.c.v === '@ok') b.t = { k: 'go', to: b.t.t }; // "did the call work?": the way out on failure is VB's own
  }
  tidy(L.blocks, L.temps, L.sure);
  for (const b of L.blocks) each(b, simple);
  yesNo(L); join(L);
  // a register filled once and read only right there is a helper like any other
  { const def = new Map<number, Block[]>(), use = new Map<number, Set<Block>>();
    for (const b of L.blocks) { for (const s of b.s) if (s.k === 'set' && s.d.k === 'var' && s.d.slot !== undefined && s.d.slot > 5000 && s.d.slot < 6000) (def.get(s.d.slot) ?? def.set(s.d.slot, []).get(s.d.slot)!).push(b); each(b, e => { walk(e, x => { if (x.k === 'var' && x.slot !== undefined && x.slot > 5000 && x.slot < 6000) (use.get(x.slot) ?? use.set(x.slot, new Set()).get(x.slot)!).add(b); }); return e; }); }
    for (const [k, v] of def) if (v.length === 1 && use.get(k)!.size === 1) { L.temps.add(k); L.sure.add(k); } }
  for (const b of L.blocks) each(b, simple);
  tidy(L.blocks, L.temps, L.sure);
  for (const b of L.blocks) {
    each(b, simple);
    b.s = b.s.filter(s => !(s.k === 'set' && show(s.d) === show(s.e)));
    if (b.t.k === 'if' && b.t.c.k === 'i') b.t = { k: 'go', to: b.t.c.v ? b.t.t : b.t.f };
  }
  halves(L);
  trueFalse(L, n.proc);
  loops(L);
  plainArgs(L, n);
  elements(L, n);
  arrays(L);
  // the compiler's own notes about an array (where its data stands, where its bounds begin), written down and not needed any more
  const read = new Set<number>();
  for (const b of L.blocks) { for (const s of b.s) { const f = (e: E) => walk(e, x => { if (x.k === 'var' && x.slot !== undefined) read.add(x.slot); }); if (s.k === 'set') { f(s.e); if (s.d.k !== 'var') f(s.d); } else if (s.k === 'do') f(s.e); else if (s.k === 'raw') s.a.forEach(f); } each(b, e => e); const t = b.t; for (const e of t.k === 'if' ? [t.c] : t.k === 'on' ? [t.e] : t.k === 'for' ? [t.ctr, ...t.a] : []) walk(e, x => { if (x.k === 'var' && x.slot !== undefined) read.add(x.slot); }); }
  for (const b of L.blocks) b.s = b.s.filter(s => !(s.k === 'set' && s.d.k === 'var' && s.d.slot !== undefined && s.d.slot < 0 && !read.has(s.d.slot) && s.e.k === 'fld' && ((s.e as { sure?: boolean }).sure || (s.e as { org?: unknown }).org) && /^f_(C|1[048C]|2[048C])$/.test(s.e.n)));
  for (const b of L.blocks) each(b, bounds);
  // anything made for this reader only must not reach the text
  for (const b of L.blocks) each(b, e => { walk(e, x => { if (x.k === 'call' && x.f[0] === '@' || x.k === 'var' && x.n[0] === '@' && x.n !== '@Global' || x.k === 'w' && x.v[0] === '@') { const w = `a value (${x.k === 'call' ? x.f : x.k === 'var' ? x.n : (x as { v: string }).v}) could not be put into words`; if (!L.why.includes(w)) L.why.push(w); } }); return e; });
  // a value that is read must have been given somewhere
  const given = new Set<string>(), asked = new Set<string>();
  const own = (x: E): x is Extract<E, { k: 'var' }> => x.k === 'var' && x.slot !== undefined && x.slot >= 4000;
  for (const b of L.blocks) {
    for (const s of b.s) if (s.k === 'set' && own(s.d)) given.add(s.d.n);
    each(b, e => { walk(e, x => { if (own(x)) asked.add(x.n); }); return e; });
    if (b.t.k === 'for' && own(b.t.ctr)) given.add(b.t.ctr.n);
  }
  for (const v of asked) if (!given.has(v)) L.why.push(`the value ${v} is used but was never seen being set`);
  // routines of modules whose result someone uses are functions
  const use = (e: E, top: boolean) => walk(e, x => { const k = (x as { key?: number }).key; if (x.k === 'call' && k !== undefined && !(top && x === e) && !n.w.fnRet.has(k)) n.w.fnRet.set(k, 'I4'); });
  for (const b of L.blocks) { for (const s of b.s) { if (s.k === 'set') { use(s.e, false); use(s.d, false); } else if (s.k === 'do') use(s.e, true); else if (s.k === 'raw') s.a.forEach(a => use(a, false)); } if (b.t.k === 'if') use(b.t.c, false); else if (b.t.k === 'on') use(b.t.e, false); else if (b.t.k === 'for') b.t.a.forEach(a => use(a, false)); }
}

/** Two stretches of code that always follow each other are one. */
function join(L: Lifted) {
  const by = new Map(L.blocks.map(b => [b.id, b])), ways = new Map<number, number>(), keep = new Set([L.entry, ...L.handlers]);
  const add = (n: unknown) => { if (typeof n === 'number') ways.set(n, (ways.get(n) ?? 0) + 1); else if (Array.isArray(n)) n.forEach(add); };
  for (const b of L.blocks) for (const [k, v] of Object.entries(b.t)) if (!['k', 'c', 'e', 'a', 'ctr', 'head', 'va'].includes(k)) add(v);
  const gone = new Set<number>();
  for (const b of L.blocks) {
    if (gone.has(b.id)) continue;
    for (let z = b.t.k === 'go' ? by.get(b.t.to) : undefined; z && z !== b && ways.get(z.id) === 1 && !keep.has(z.id) && !gone.has(z.id); z = b.t.k === 'go' ? by.get(b.t.to) : undefined) { b.s.push(...z.s); b.t = z.t; gone.add(z.id); }
  }
  if (gone.size) L.blocks = L.blocks.filter(b => !gone.has(b.id));
}
/** "If the test holds then 1 else 0", kept for later use: that is the test itself. */
function yesNo(L: Lifted) {
  const by = new Map(L.blocks.map(b => [b.id, b])), ways = new Map<number, number>();
  const outs = (b: Block): number[] => (b.t.k === 'if' ? [b.t.t, b.t.f] : b.t.k === 'go' ? [b.t.to] : b.t.k === 'ret' || b.t.k === 'stop' ? [] : [NaN]);
  let odd = false;
  for (const b of L.blocks) for (const o of outs(b)) { if (Number.isNaN(o)) odd = true; ways.set(o, (ways.get(o) ?? 0) + 1); }
  if (odd) return; // jumps this pass does not follow
  const gone = new Set<number>();
  const one = (id: number) => { const b = by.get(id); const s = b?.s[0]; return b && b.s.length === 1 && b.t.k === 'go' && ways.get(id) === 1 && s?.k === 'set' && s.d.k === 'var' && s.e.k === 'i' && !L.handlers.includes(id) ? { v: s.d, n: s.e.v, to: b.t.to } : undefined; };
  for (const b of L.blocks) {
    if (b.t.k !== 'if' || gone.has(b.id)) continue;
    const { t, f, c } = b.t; let T = one(t), F = one(f), before = -1;
    if (T && !F && T.to === f || F && !T && F.to === t) { // one of the two values was put there before the test
      const w = (T ?? F)!; before = b.s.findLastIndex(s => s.k === 'set' && s.d.k === 'var' && s.d.n === w.v.n);
      const s = b.s[before]; if (!s || s.k !== 'set' || s.e.k !== 'i') continue;
      const reads = (e: E) => { let r = false; walk(e, x => { if (x.k === 'var' && x.n === w.v.n) r = true; }); return r; };
      if (reads(c) || b.s.slice(before + 1).some(q => q.k === 'set' && (reads(q.e) || reads(q.d)) || q.k === 'do' && reads(q.e) || q.k === 'raw' && q.a.some(reads))) continue;
      const o = { v: w.v, n: s.e.v, to: w.to }; if (T) F = o; else T = o;
    }
    if (!T || !F || T.v.n !== F.v.n || T.to !== F.to) continue;
    const pair = [T.n, F.n].join();
    const e: E | undefined = pair === '1,0' ? { k: 'un', op: '-', e: c, t: 'I4' } : pair === '0,1' ? { k: 'un', op: '-', e: negate(c), t: 'I4' } : pair === '-1,0' ? c : pair === '0,-1' ? negate(c) : undefined;
    if (!e || c.t !== 'Bool' && !(c.k === 'bin' && NOT[c.op])) continue;
    if (before >= 0) b.s.splice(before, 1); else { gone.add(t); gone.add(f); }
    if (before >= 0) gone.add(by.get(t)?.t.k === 'go' && one(t) && T.to === one(t)!.to && t !== T.to ? t : f);
    b.s.push({ k: 'set', d: T.v, e, va: b.s.at(-1)?.va ?? 0 }); b.t = { k: 'go', to: T.to };
  }
  if (gone.size) L.blocks = L.blocks.filter(b => !gone.has(b.id));
}

/** A Currency number is compared half by half; the two tests are one. */
function halves(L: Lifted) {
  const by = new Map(L.blocks.map(b => [b.id, b])), gone = new Set<number>();
  const half = (b: Block, f: string, from?: Block) => {
    if (b.t.k !== 'if') return undefined;
    // the upper half may wait in a register until the lower one has been looked at
    const c = map(b.t.c, x => (from && x.k === 'var' ? held(from, x)?.e : undefined));
    if (c.k !== 'bin' || (c.op !== '=' && c.op !== '<>') || c.l.k !== 'call' || c.l.f !== f || c.r.k !== 'i') return undefined;
    return { v: c.l.a[0], n: c.r.v, yes: c.op === '=' ? b.t.t : b.t.f, no: c.op === '=' ? b.t.f : b.t.t };
  };
  const held = (b: Block, x: E) => b.s.find((s): s is Extract<S, { k: 'set' }> => s.k === 'set' && s.d.k === 'var' && x.k === 'var' && s.d.n === x.n && s.e.k === 'call' && s.e.f === '@hi');
  for (const b of L.blocks) {
    const a = half(b, '@lo'), z = a && by.get(a.yes), h = z && !z.s.length ? half(z, '@hi', b) : undefined;
    if (!a || !h || h.no !== a.no || show(h.v) !== show(a.v)) continue;
    b.s = b.s.filter(s => !(s.k === 'set' && s.e.k === 'call' && s.e.f === '@hi' && show(s.e.a[0]) === show(a.v)));
    const w = new DataView(new ArrayBuffer(8)); w.setInt32(0, a.n, true); w.setInt32(4, h.n, true);
    b.t = { k: 'if', c: BIN('=', a.v, { k: 'f', v: Number(w.getBigInt64(0, true)) / 10000, t: 'Cy' }, 'Bool'), t: h.yes, f: h.no };
    if (!L.blocks.some(q => q !== b && (q.t.k === 'if' ? q.t.t === z!.id || q.t.f === z!.id : 'to' in q.t && (Array.isArray(q.t.to) ? q.t.to.includes(z!.id) : q.t.to === z!.id)))) gone.add(z!.id);
  }
  if (gone.size) L.blocks = L.blocks.filter(b => !gone.has(b.id));
}

/** An index in which the lower bound of the array was taken off and added again is the plain index; a bound that stays is LBound. */
function bounds(e: E): E {
  const low = (x: E): x is Extract<E, { k: 'fld' }> => x.k === 'fld' && /^f_(14|1C|24|2C)$/.test(x.n) && !!(x as { org?: unknown }).org;
  const name = (x: E): E => map(x, y => (low(y) ? CALL('LBound', y.n === 'f_14' ? [y.o] : [y.o, I(0)], 'I4') : undefined));
  return map(e, x => {
    if (x.k !== 'ix' || !x.i.some(i => { let r = false; walk(i, y => { if (low(y)) r = true; }); return r; })) return undefined;
    return { ...x, a: bounds(x.a), i: x.i.map(i => {
      const t = terms(bounds(i)); if (!t) return name(i);
      let r: E | undefined; const all = [...t.t].sort((a, b) => Math.sign(b.c) - Math.sign(a.c));
      for (const q of all) { let v = q.f.reduce((a, b) => BIN('*', a, b, 'I4')); if (Math.abs(q.c) !== 1) v = BIN('*', v, I(Math.abs(q.c)), 'I4'); r = !r ? (q.c < 0 ? { k: 'un', op: '-', e: v, t: 'I4' } : v) : BIN(q.c < 0 ? '-' : '+', r, v, 'I4'); }
      if (t.k || !r) r = !r ? I(t.k) : BIN(t.k < 0 ? '-' : '+', r, I(Math.abs(t.k)), 'I4');
      return name(r);
    }) };
  });
}

/** A register that holds the place of one element: written as that element, as long as nothing on the way there changes which one it is. */
function elements(L: Lifted, n: NReader) {
  type V = Extract<E, { k: 'var' }>;
  const web = (x: E): x is V => x.k === 'var' && x.slot !== undefined && x.slot > 5000 && x.slot < 6000;
  const def = new Map<string, { b: Block; s: Extract<S, { k: 'set' }> }[]>(), by = new Map(L.blocks.map(b => [b.id, b]));
  for (const b of L.blocks) for (const s of b.s) if (s.k === 'set' && web(s.d)) (def.get(s.d.n) ?? def.set(s.d.n, []).get(s.d.n)!).push({ b, s });
  const next = (b: Block): Block[] => { const r: number[] = []; for (const [k, v] of Object.entries(b.t)) if (['to', 't', 'f', 'body', 'out'].includes(k)) r.push(...[v].flat().filter((x): x is number => typeof x === 'number')); return r.map(x => by.get(x)).filter(x => !!x); };
  for (const [name, list] of def) {
    const { b: home, s } = list[0], place = s.e.k === 'adr' && s.e.e.k === 'ix' ? s.e : undefined;
    if (!place) continue;
    const users = L.blocks.filter(b => { let u = false; each(b, e => { walk(e, x => { if (x.k === 'fld' && x.o.k === 'var' && x.o.n === name) u = true; }); return e; }); return u; });
    if (!users.length) continue;
    let ok = list.length === 1;
    const reads = new Set<string>(); walk(place.e, x => { if (x.k === 'var') reads.add(x.n); });
    const spoils = (q: S) => q.k === 'set' && q.d.k === 'var' && reads.has(q.d.n) || q.k === 'raw' && /^ReDim|^Erase/.test(q.t) && q.a.some(a => a.k === 'var' && reads.has(a.n));
    if (ok) {
      const after = new Set<Block>(), st = next(home); while (st.length) { const b = st.pop()!; if (b === home || after.has(b)) continue; after.add(b); st.push(...next(b)); }
      const back = new Map<Block, Block[]>(); for (const b of L.blocks) for (const z of next(b)) (back.get(z) ?? back.set(z, []).get(z)!).push(b);
      const before = new Set<Block>(), up = [...users]; while (up.length) { const b = up.pop()!; if (b === home || before.has(b)) continue; before.add(b); up.push(...(back.get(b) ?? [])); }
      if ([...after].some(b => before.has(b) && b.s.some(spoils)) || home.s.slice(home.s.indexOf(s) + 1).some(spoils)) ok = false;
    }
    if (!ok) { L.why.push(`${name} holds a place in an array while the index may change`); continue; }
    for (const b of L.blocks) each(b, e => map(e, x => (x.k === 'fld' && /^f_/.test(x.n) && x.o.k === 'var' && x.o.n === name ? n.at(place, parseInt(x.n.slice(2), 16), x.t) : undefined)));
    let left = 0; for (const b of L.blocks) each(b, e => { walk(e, x => { if (x.k === 'var' && x.n === name) left++; }); return e; });
    if (left === 1) home.s = home.s.filter(q => q !== s && !(q.k === 'set' && q.d.k === 'var' && q.d.n === name));
  }
}

/** A register that only ever holds an array is written as that array. */
function arrays(L: Lifted) {
  type V = Extract<E, { k: 'var' }>;
  const web = (x: E): x is V => x.k === 'var' && x.slot !== undefined && x.slot > 5000 && x.slot < 6000;
  const from = new Map<string, E[]>(), all = new Map<string, number>(), base = new Map<string, number>();
  const up = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const b of L.blocks) {
    each(b, e => { walk(e, x => { if (web(x)) up(all, x.n); if (x.k === 'ix' && web(x.a)) up(base, x.a.n); }); return e; });
    for (const s of b.s) if (s.k === 'set' && web(s.d)) (from.get(s.d.n) ?? from.set(s.d.n, []).get(s.d.n)!).push(s.e);
  }
  // a register that only ever holds the address of one variable: what it points to is that variable
  const deref = new Map<string, number>();
  for (const b of L.blocks) each(b, e => { walk(e, x => { if (x.k === 'fld' && x.n === 'f_0' && web(x.o)) up(deref, x.o.n); }); return e; });
  for (const [n, v] of from) {
    if (!v.every(x => x.k === 'adr' && x.e.k === 'var' && !web(x.e) && show(x) === show(v[0])) || !deref.get(n) || all.get(n) !== deref.get(n)! + v.length) continue;
    const e = (v[0] as Extract<E, { k: 'adr' }>).e;
    for (const b of L.blocks) { b.s = b.s.filter(s => !(s.k === 'set' && web(s.d) && s.d.n === n)); each(b, x => map(x, y => (y.k === 'fld' && y.o.k === 'var' && y.o.n === n ? { ...e, t: y.t || (e as V).t } as E : undefined))); }
  }
  for (const [n, v] of from) {
    const e = v[0].k === 'adr' ? v[0].e : v[0];
    if (e.k !== 'var' || web(e) || e.slot !== undefined && e.slot > 4000 || !v.every(x => show(x.k === 'adr' ? x.e : x) === show(e)) || !base.get(n) || all.get(n) !== base.get(n)! + v.length) continue;
    for (const b of L.blocks) { b.s = b.s.filter(s => !(s.k === 'set' && web(s.d) && s.d.n === n)); each(b, x => map(x, y => (y.k === 'var' && y.n === n ? e : undefined))); }
  }
}

/** An argument handed over by reference is written by its name; only a record keeps its fields. */
function plainArgs(L: Lifted, n: NReader) {
  type V = Extract<E, { k: 'var' }>;
  const isArg = (x: E): x is V => x.k === 'var' && x.slot !== undefined && x.slot >= 8 && x.slot < 4000 && n.byref.has(x.slot) && !(x.slot === 8 && n.isObj);
  const isWeb = (x: E): x is V => x.k === 'var' && x.slot !== undefined && x.slot > 5000 && x.slot < 6000;
  const record = new Set<number>(), written = new Set<number>(), from = new Map<number, E[]>();
  const all = (f: (e: E) => void) => { for (const b of L.blocks) { for (const s of b.s) if (s.k === 'set') { f(s.d); f(s.e); } else if (s.k === 'do') f(s.e); else if (s.k === 'raw') s.a.forEach(f); if (b.t.k === 'if') f(b.t.c); else if (b.t.k === 'on') f(b.t.e); else if (b.t.k === 'for') { f(b.t.ctr); b.t.a.forEach(f); } } };
  all(e => walk(e, x => { if (x.k === 'fld' && (isArg(x.o) || isWeb(x.o)) && (x.n !== 'f_0' || x.o.k === 'var' && x.o.t === 'Rec')) record.add((x.o as V).slot!); }));
  for (const b of L.blocks) for (const s of b.s) if (s.k === 'set') {
    if (isWeb(s.d)) (from.get(s.d.slot!) ?? from.set(s.d.slot!, []).get(s.d.slot!)!).push(s.e);
    const d = s.d.k === 'fld' ? s.d.o : s.d; if (isArg(d)) written.add(d.slot!);
  }
  // a value that is always one of the arguments themselves
  const ref = new Set([...from].map(([k, v]) => [k, v.map(e => (e.k === 'adr' ? e.e : e))] as const).filter(([k, v]) => !record.has(k) && v.every(e => isArg(e) && !record.has(e.slot!) && !written.has(e.slot!))).map(([k]) => k));
  for (const b of L.blocks) each(b, e => map(e, x => (x.k === 'fld' && x.n === 'f_0' && (isArg(x.o) && !record.has(x.o.slot!) || isWeb(x.o) && ref.has(x.o.slot!)) ? { ...x.o, t: x.t || x.o.t } as E : undefined)));
}

/** For Each, and For with a Variant or Currency counter: the runtime keeps these loops. */
function loops(L: Lifted) {
  const by = new Map(L.blocks.map(b => [b.id, b]));
  // "did the loop start or go on?" asked in one place for both: the question goes back to where it was answered
  for (const b of L.blocks) {
    if (b.t.k !== 'if' || b.s.length) continue;
    const t = b.t, vars = new Set<string>(); walk(t.c, x => { if (x.k === 'var') vars.add(x.n); });
    if (vars.size !== 1) continue;
    const [v] = vars, ways = L.blocks.filter(q => q.t.k === 'go' && q.t.to === b.id);
    const last = (q: Block) => { const s = q.s[q.s.length - 1]; return s?.k === 'set' && s.d.k === 'var' && s.d.n === v && s.e.k === 'call' && /^@(for|each|next)$/.test(s.e.f) ? s.e : undefined; };
    let reads = 0; for (const q of L.blocks) { if (q !== b) each(q, e => { walk(e, x => { if (x.k === 'var' && x.n === v) reads++; }); return e; }); }
    if (!ways.length || !ways.every(last) || reads !== ways.length || L.blocks.some(q => q !== b && !ways.includes(q) && 'to' in q.t && q.t.to === b.id)) continue;
    for (const q of ways) { const c = last(q)!; q.s.pop(); q.t = { k: 'if', c: map(t.c, x => (x.k === 'var' && x.n === v ? c : undefined)), t: t.t, f: t.f }; }
  }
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
