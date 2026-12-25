// From "one step per instruction" to the statement a person wrote.
// A helper slot the compiler made for one value is replaced by that value, but only when
// that cannot change what the program does: the value is written once and read once in the
// same stretch of code, and nothing that runs in between is left behind between the two.
// Everything else stays visible as a variable.

import { calls, map, some, walk } from './ir.ts';
import type { Block, E, S } from './ir.ts';

const isVar = (e: E, slot: number) => e.k === 'var' && e.slot === slot;

function uses(s: S, slot: number): number {
  let n = 0;
  const f = (e: E) => walk(e, x => { if (isVar(x, slot)) n++; });
  if (s.k === 'set') { f(s.e); if (s.d.k !== 'var') f(s.d); } else if (s.k === 'do') f(s.e); else if (s.k === 'raw') s.a.forEach(f);
  return n;
}
function put(s: S, slot: number, v: E): S {
  const f = (e: E) => map(e, x => (x.k === 'adr' && isVar(x.e, slot) ? v : isVar(x, slot) ? v : undefined));
  if (s.k === 'set') return { ...s, e: f(s.e), d: s.d.k === 'var' ? s.d : f(s.d) };
  if (s.k === 'do') return { ...s, e: f(s.e) };
  if (s.k === 'raw') return { ...s, a: s.a.map(f) };
  return s;
}
const termExprs = (b: Block): E[] => (b.t.k === 'if' ? [b.t.c] : b.t.k === 'for' ? b.t.a : b.t.k === 'on' ? [b.t.e] : []);

/** Slots whose every write is read only inside the block that wrote it. */
function local(blocks: Block[], temps: Set<number>, sure: Set<number>): Set<number> {
  const ok = new Set(temps);
  // a variable handed to a routine by reference may come back changed: it is a variable, not a helper
  const passed = (e: E) => walk(e, x => { if (x.k === 'adr' && x.e.k === 'var' && x.e.slot !== undefined && !sure.has(x.e.slot)) ok.delete(x.e.slot); });
  for (const b of blocks) { for (const s of b.s) { if (s.k === 'set') { passed(s.e); passed(s.d); if (s.word && s.d.k === 'var' && s.d.slot !== undefined) ok.delete(s.d.slot); } else if (s.k === 'do') passed(s.e); else if (s.k === 'raw') s.a.forEach(passed); } termExprs(b).forEach(passed); }
  for (const b of blocks) {
    const live = new Set<number>();
    const read = (e: E, d = false) => walk(e, x => { if (x.k === 'var' && x.slot !== undefined && !live.has(x.slot) && !d) ok.delete(x.slot); });
    for (const s of b.s) {
      if (s.k === 'set') { read(s.e); if (s.d.k === 'var') { if (s.d.slot !== undefined) live.add(s.d.slot); } else read(s.d); }
      else if (s.k === 'do') read(s.e); else if (s.k === 'raw') s.a.forEach(x => read(x));
    }
    termExprs(b).forEach(x => read(x));
    if (b.t.k === 'for') read(b.t.ctr);
  }
  return ok;
}

/** `temps` may be helpers; only those in `sure` can be dropped when nothing reads them. */
export function tidy(blocks: Block[], temps: Set<number>, sure: Set<number>): void {
  const ok = local(blocks, temps, sure);
  for (const b of blocks) {
    // the end of the block reads values too: treat it as one more statement
    const tail: S = { k: 'raw', t: '', a: termExprs(b), va: -1 };
    let L: S[] = [...b.s, tail];
    for (let k = 0; k < L.length; k++) {
      const s = L[k];
      if (s.k !== 'set' || s.d.k !== 'var' || s.d.slot === undefined || !ok.has(s.d.slot)) continue;
      const slot = s.d.slot;
      // every read of this value, up to the next write of the slot
      let n = 0, at = -1, last = L.length;
      for (let j = k + 1; j < L.length; j++) {
        const u = uses(L[j], slot);
        if (u) { n += u; at = j; }
        const x = L[j];
        if (x.k === 'set' && x.d.k === 'var' && x.d.slot === slot) { last = j; break; }
      }
      void last;
      // two lines of the source: what passes between them is a variable
      if (n && !sure.has(slot) && (!impure(s.e) || s.e.t === 'Str' || s.e.t === 'Obj' || s.obj || at === L.length - 1 && b.t.k === 'for')) continue; // most likely a variable of the source
      if (n && !sure.has(slot) && L.slice(k + 1, at).some(x => x.k === 'line')) continue;
      if (n === 0) {
        if (!sure.has(slot)) continue;
        if (!impure(s.e)) { L.splice(k, 1); k--; } else if (s.e.k === 'call' || s.e.k === 'mem') L[k] = { k: 'do', e: s.e, va: s.va }; // the result is not used
        continue;
      }
      const simple = s.e.k === 'i' || s.e.k === 'f' || s.e.k === 's' || s.e.k === 'w' || s.e.k === 'miss' || s.e.k === 'var' && !changed(L, k, at, s.e);
      if (simple) { for (let j = k + 1; j <= at; j++) L[j] = put(L[j], slot, s.e); L.splice(k, 1); k--; continue; }
      if (n !== 1) continue;
      // may the value be worked out later, where it is used?
      if (!movable(L, k, at, s.e, ok)) continue;
      L[at] = put(L[at], slot, s.e);
      L.splice(k, 1); k--;
    }
    const t = L.pop() as Extract<S, { k: 'raw' }>;
    b.s = L.filter(s => s.k !== 'free' && s.k !== 'line' && !(s.k === 'set' && !s.word && s.d.k === 'var' && s.e.k === 'var' && s.d.n === s.e.n));
    if (b.t.k === 'if') b.t.c = t.a[0]; else if (b.t.k === 'for') b.t.a = t.a; else if (b.t.k === 'on') b.t.e = t.a[0];
  }
}

const impure = calls;

/** Is storage that this value reads written between two statements? */
function changed(L: S[], from: number, to: number, e: E): boolean {
  const reads = new Set<string>();
  walk(e, x => { if (x.k === 'var') reads.add(x.n); });
  for (let j = from + 1; j < to; j++) { const s = L[j]; if (s.k === 'set' && some(s.d, x => x.k === 'var' && reads.has(x.n)) && (s.d.k !== 'var' || reads.has(s.d.n))) return true; }
  return false;
}
/** Where a helper's value ends up: the first statement that is not a helper itself, or -1 when it is read more than once. */
function lands(L: S[], k: number, ok: Set<number>): number {
  for (let guard = 0; guard < 500; guard++) {
    const s = L[k];
    if (s.k !== 'set' || s.d.k !== 'var' || s.d.slot === undefined || !ok.has(s.d.slot)) return k;
    const slot = s.d.slot;
    let n = 0, at = -1;
    for (let j = k + 1; j < L.length; j++) { const u = uses(L[j], slot); if (u) { n += u; if (at < 0) at = j; } const x = L[j]; if (x.k === 'set' && x.d.k === 'var' && x.d.slot === slot) break; }
    if (n === 0) return k;
    if (n > 1) return -1;
    k = at;
  }
  return -1;
}
function movable(L: S[], from: number, to: number, e: E, ok: Set<number>): boolean {
  if (changed(L, from, to, e)) return false;
  const act = calls(e), reads = some(e, x => x.k === 'fld' || x.k === 'ix' || x.k === 'var');
  const home = lands(L, to, ok);
  // What stands in between either changes nothing, or was made for the same source statement and ends up in it too.
  for (let j = from + 1; j < to; j++) {
    const s = L[j];
    if (s.k === 'free' || s.k === 'line') continue;
    const does = s.k !== 'set' || calls(s.e) || calls(s.d);
    if (s.k === 'set' && s.d.k === 'var' && s.d.slot !== undefined && ok.has(s.d.slot)) { if (does && (home < 0 || lands(L, j, ok) !== home)) return false; continue; }
    if (act || does && reads) return false;
  }
  return true;
}
