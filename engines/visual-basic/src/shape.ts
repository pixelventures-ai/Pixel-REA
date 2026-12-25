// From blocks and jumps to If, Do, For and Select. The result is checked: the finished text
// is turned back into blocks and jumps and must match what went in, block by block. When it
// does not, the routine is written with plain labels and GoTo instead, which is always exact.

import { negate, show, asStatement, W } from './ir.ts';
import type { Block, E, S, T } from './ir.ts';

export type N =
  | { k: 'b'; b: Block } // the statements of one block
  | { k: 'if'; c: E; a: N[]; e: N[]; id: number }
  | { k: 'do'; n: N[]; pre?: E; post?: E; id: number }
  | { k: 'for'; f: Extract<T, { k: 'for' }>; n: N[]; id: number }
  | { k: 'jump'; to: number } // GoTo
  | { k: 'exit'; w: 'Do' | 'For' | 'Sub' }
  | { k: 'on'; t: Extract<T, { k: 'on' }>; }
  | { k: 'gosub'; to: number } | { k: 'gret' } | { k: 'res'; t: string; to?: number } | { k: 'stop' };

export const RET = -1;

function succ(t: T): number[] {
  switch (t.k) {
    case 'go': return [t.to];
    case 'if': return t.t === t.f ? [t.t] : [t.t, t.f];
    case 'for': return [t.body, t.out];
    case 'next': return [t.body, t.out];
    case 'on': return [...new Set([...t.to, t.f])];
    case 'gosub': return [t.f, t.to];
    case 'ret': return [RET];
    case 'res': return t.to !== undefined ? [t.to] : [];
    default: return [];
  }
}

export interface Shape { nodes: N[]; labels: Set<number>; plain: boolean }

export function shape(blocks: Block[], entry: number, extra: number[]): Shape | undefined {
  const by = new Map(blocks.map(b => [b.id, b]));
  // blocks that do nothing but leave are not worth a jump: jump out directly
  const real = (id: number): number => { const seen = new Set<number>(); for (;;) { const b = by.get(id); if (!b || seen.has(id) || extra.includes(id)) return id; seen.add(id); if (b.s.length) return id; if (b.t.k === 'ret') return RET; if (b.t.k === 'go') { id = b.t.to; continue; } return id; } };
  for (const b of blocks) {
    const t = b.t;
    if (t.k === 'go') t.to = real(t.to); else if (t.k === 'if') { t.t = real(t.t); t.f = real(t.f); } else if (t.k === 'for') t.out = real(t.out); else if (t.k === 'next') t.out = real(t.out); else if (t.k === 'on') { t.to = t.to.map(real); t.f = real(t.f); } else if (t.k === 'gosub') { t.f = real(t.f); t.to = real(t.to); }
    if (b.t.k === 'go' && b.t.to === RET) b.t = { k: 'ret' };
  }
  try {
    const s = new Shaper(by, entry, extra).run();
    if (same(s.nodes, by, entry, extra)) return s;
  } catch (e) { if (process.env.DBG) console.log('SHAPE', (e as Error).message); }
  try { return plain(by, entry, extra); } catch { return undefined; }
}

class Shaper {
  by: Map<number, Block>; entry: number; extra: number[];
  rpo: number[] = []; num = new Map<number, number>(); dom = new Map<number, number>(); kids = new Map<number, number[]>(); pred = new Map<number, number[]>();
  loops = new Map<number, Set<number>>(); labels = new Set<number>(); fors = new Map<number, number>();
  ctx: { k: 'Do' | 'For'; head: number; out: number }[] = [];

  constructor(by: Map<number, Block>, entry: number, extra: number[]) { this.by = by; this.entry = entry; this.extra = extra; }

  run(): Shape {
    const nodes: N[] = [];
    const roots = [this.entry, ...this.extra.filter(x => x !== this.entry)];
    this.order(roots);
    for (let k = 0; k < roots.length; k++) {
      if (k) this.labels.add(roots[k]);
      nodes.push(...this.tree(roots[k], k + 1 < roots.length ? undefined : RET));
    }
    return { nodes, labels: this.labels, plain: false };
  }

  order(roots: number[]) {
    const seen = new Set<number>(), post: number[] = [];
    const go = (r: number) => {
      const st: [number, number[]][] = [[r, []]];
      seen.add(r); st[0][1] = this.next(r).reverse();
      while (st.length) { const [n, q] = st[st.length - 1]; const x = q.pop(); if (x === undefined) { post.push(n); st.pop(); } else if (!seen.has(x) && this.by.has(x)) { seen.add(x); st.push([x, this.next(x).reverse()]); } }
    };
    for (const r of [...roots].reverse()) if (!seen.has(r)) go(r);
    this.rpo = post.reverse(); this.rpo.forEach((x, k) => this.num.set(x, k));
    for (const n of this.rpo) for (const x of this.next(n)) if (this.num.has(x)) (this.pred.get(x) ?? this.pred.set(x, []).get(x)!).push(n);
    // immediate dominators (a virtual start leads to every root)
    const START = -2, idom = this.dom;
    for (const r of roots) idom.set(r, START);
    let ch = true;
    const inter = (a: number, b: number) => { while (a !== b) { while (a !== START && (b === START || this.num.get(a)! > this.num.get(b)!)) a = idom.get(a)!; while (b !== START && (a === START || this.num.get(b)! > this.num.get(a)!)) b = idom.get(b)!; } return a; };
    while (ch) { ch = false; for (const n of this.rpo) { if (roots.includes(n)) continue; let d: number | undefined; for (const q of this.pred.get(n) ?? []) if (idom.has(q)) d = d === undefined ? q : inter(q, d); if (d !== undefined && idom.get(n) !== d) { idom.set(n, d); ch = true; } } }
    for (const n of this.rpo) { const d = idom.get(n)!; (this.kids.get(d) ?? this.kids.set(d, []).get(d)!).push(n); }
    // loops: every block that can get back to the head without leaving it
    for (const n of this.rpo) for (const x of this.next(n)) if (this.num.has(x) && this.dominates(x, n)) {
      const L = this.loops.get(x) ?? this.loops.set(x, new Set([x])).get(x)!;
      const st = [n];
      while (st.length) { const q = st.pop()!; if (L.has(q)) continue; L.add(q); st.push(...(this.pred.get(q) ?? [])); }
    }
    for (const n of this.rpo) { const t = this.by.get(n)!.t; if (t.k === 'for' && (this.pred.get(t.body) ?? []).filter(q => !(this.by.get(q)!.t.k === 'next')).length === 1) this.fors.set(t.body, n); }
  }
  next(n: number): number[] { return succ(this.by.get(n)!.t).filter(x => x !== RET); }
  dominates(a: number, b: number): boolean { let x: number | undefined = b; for (let g = 0; x !== undefined && x !== -2 && g < 100000; g++) { if (x === a) return true; x = this.dom.get(x); } return false; }

  /** Everything that only block n leads to. `fall` is where control goes when this text ends. */
  tree(n: number, fall: number | undefined): N[] {
    const kids = (this.kids.get(n) ?? []).slice().sort((a, b) => this.num.get(a)! - this.num.get(b)!);
    const L = this.loops.get(n);
    if (L && !(this.fors.has(n) && this.by.get(this.fors.get(n)!)!.t.k === 'for' && this.ctx[this.ctx.length - 1]?.head === n)) {
      const inside = kids.filter(k => L.has(k)), after = kids.filter(k => !L.has(k));
      const leaves = [...L].flatMap(q => succ(this.by.get(q)!.t)).filter(x => !L.has(x));
      // what follows the loop: the first block after it, or wherever leaving it leads
      const out = after.length ? this.pick(after, leaves) : leaves.includes(fall ?? -9) ? fall! : leaves.length ? leaves.sort((a, b) => leaves.filter(x => x === b).length - leaves.filter(x => x === a).length)[0] : -9;
      const order = after.length ? [out, ...after.filter(k => k !== out)] : [];
      this.ctx.push({ k: 'Do', head: n, out });
      const body = this.chain(n, inside, n);
      this.ctx.pop();
      const res: N[] = [{ k: 'do', n: body, id: n }];
      if (!order.length) { if (out !== fall) res.push(...this.jump(out, fall)); return res; }
      return [...res, ...this.seq(order, fall)];
    }
    return this.chain(n, kids, fall);
  }
  private pick(after: number[], leaves: number[]): number { const c = after.filter(k => leaves.includes(k)); return (c.length ? c : after)[0]; }

  /** Blocks one after the other: each falls into the next. */
  private seq(list: number[], fall: number | undefined): N[] {
    const r: N[] = [];
    list.forEach((k, i) => r.push(...this.tree(k, i + 1 < list.length ? list[i + 1] : fall)));
    return r;
  }

  private merges(k: number): boolean { return (this.pred.get(k) ?? []).filter(q => !this.dominates(k, q)).length > 1; }

  private chain(n: number, kids: number[], fall: number | undefined): N[] {
    const b = this.by.get(n)!, t = b.t;
    const join = kids.filter(k => this.merges(k));
    const only = new Set(kids.filter(k => !this.merges(k)));
    if (t.k === 'for') {
      const after = kids.filter(k => k !== t.body);
      const first = after.includes(t.out) ? [t.out, ...after.filter(k => k !== t.out)] : after;
      const r: N[] = [{ k: 'b', b }];
      this.ctx.push({ k: 'For', head: t.body, out: t.out });
      r.push({ k: 'for', f: t, n: this.tree(t.body, t.body), id: n });
      this.ctx.pop();
      if (first[0] !== t.out) r.push(...this.jump(t.out, first.length ? first[0] : fall));
      return [...r, ...this.seq(first, fall)];
    }
    const f1 = join.length ? join[0] : fall;
    const go = (x: number, f: number | undefined): N[] => (only.has(x) && this.dom.get(x) === n ? this.tree(x, f) : this.jump(x, f));
    const r: N[] = [{ k: 'b', b }];
    switch (t.k) {
      case 'go': r.push(...go(t.to, f1)); break;
      case 'if': {
        // a test with nothing behind it, such as an empty Case: it changes nothing, but it was in the program
        if (t.t === t.f) { r.push({ k: 'if', c: t.c, a: [], e: [], id: n }, ...go(t.t, f1)); break; }
        // both ways lead to blocks of their own: keep the shorter way out first
        const a = go(t.t, f1), e = go(t.f, f1);
        if (!a.length) { r.push({ k: 'if', c: negate(t.c), a: e, e: [], id: n }); break; }
        if (!e.length) { r.push({ k: 'if', c: t.c, a, e: [], id: n }); break; }
        // a way that always leaves needs no Else
        if (leaves(a) && !leaves(e) || leaves(a) && size(e) > size(a)) r.push({ k: 'if', c: t.c, a, e: [], id: n }, ...e);
        else if (leaves(e) && size(e) <= 1) r.push({ k: 'if', c: negate(t.c), a: e, e: [], id: n }, ...a);
        else r.push({ k: 'if', c: t.c, a, e, id: n });
        break;
      }
      case 'next': { const l = this.ctx[this.ctx.length - 1]; if (!l || l.k !== 'For' || l.head !== t.body || fall !== t.body && f1 !== t.body) throw new Error('Next outside its For'); break; }
      case 'on': { r.push({ k: 'on', t }); for (const x of t.to) this.labels.add(x); r.push(...go(t.f, f1)); break; }
      case 'gosub': { r.push({ k: 'gosub', to: t.to }); this.labels.add(t.to); r.push(...go(t.f, f1)); break; }
      case 'ret': r.push(...this.jump(RET, f1)); break;
      case 'gret': r.push({ k: 'gret' }); break;
      case 'stop': r.push({ k: 'stop' }); break;
      case 'res': r.push({ k: 'res', t: t.t, to: t.to }); if (t.to !== undefined) this.labels.add(t.to); break;
    }
    // blocks reached only by a label (On .. GoTo, GoSub) that this one leads to
    const done = new Set<number>(); const scan = (x: N[]) => { for (const q of x) { if (q.k === 'b') done.add(q.b.id); else if (q.k === 'if') { scan(q.a); scan(q.e); } else if (q.k === 'do' || q.k === 'for') scan(q.n); } };
    scan(r);
    const rest = [...only].filter(k => !done.has(k));
    const list = [...join, ...rest].sort((a, b) => this.num.get(a)! - this.num.get(b)!);
    if (list.length && list[0] !== f1 && !join.length) r.push(...(f1 === undefined ? [] : []));
    return [...r, ...this.seq(list, fall)];
  }

  jump(x: number, fall: number | undefined): N[] {
    if (x === fall) return [];
    if (x === RET) return [{ k: 'exit', w: 'Sub' }];
    let seenDo = false, seenFor = false;
    for (let k = this.ctx.length - 1; k >= 0; k--) {
      const l = this.ctx[k];
      if (l.out === x && !(l.k === 'Do' ? seenDo : seenFor)) return [{ k: 'exit', w: l.k }];
      if (l.k === 'Do') seenDo = true; else seenFor = true;
    }
    this.labels.add(x);
    return [{ k: 'jump', to: x }];
  }
}

function leaves(n: N[]): boolean {
  const l = n[n.length - 1];
  if (!l) return false;
  if (l.k === 'jump' || l.k === 'exit' || l.k === 'gret' || l.k === 'stop' || l.k === 'res') return true;
  if (l.k === 'if') return !!l.e.length && leaves(l.a) && leaves(l.e);
  return false;
}
function size(n: N[]): number { return n.reduce((s, x) => s + (x.k === 'b' ? x.b.s.length : x.k === 'if' ? 1 + size(x.a) + size(x.e) : x.k === 'do' || x.k === 'for' ? 1 + size(x.n) : 1), 0); }

function plain(by: Map<number, Block>, entry: number, extra: number[]): Shape {
  const nodes: N[] = [], labels = new Set<number>(extra);
  const ids = [...by.keys()].sort((a, b) => a - b);
  const reach = new Set<number>(), st = [entry, ...extra];
  while (st.length) { const x = st.pop()!; if (x === RET || reach.has(x) || !by.has(x)) continue; reach.add(x); st.push(...succ(by.get(x)!.t)); }
  const list = [entry, ...ids.filter(x => x !== entry && reach.has(x))];
  list.forEach((id, k) => {
    const b = by.get(id)!, t = b.t, nx = list[k + 1];
    nodes.push({ k: 'b', b });
    const go = (x: number): N[] => { if (x === nx) return []; if (x === RET) return [{ k: 'exit', w: 'Sub' }]; labels.add(x); return [{ k: 'jump', to: x }]; };
    if (t.k === 'go') nodes.push(...go(t.to));
    else if (t.k === 'if') { const a = t.t === nx ? undefined : go(t.t); if (a) { nodes.push({ k: 'if', c: t.c, a, e: [], id }, ...go(t.f)); } else nodes.push({ k: 'if', c: negate(t.c), a: go(t.f).length ? go(t.f) : [], e: [], id }); }
    else if (t.k === 'for') { labels.add(t.body); nodes.push({ k: 'for', f: t, n: go(t.body), id }); if (t.out !== nx) nodes.push(...go(t.out)); throw new Error('a For that does not close'); }
    else if (t.k === 'next') throw new Error('a Next that does not close');
    else if (t.k === 'on') { for (const x of t.to) labels.add(x); nodes.push({ k: 'on', t }, ...go(t.f)); }
    else if (t.k === 'gosub') { labels.add(t.to); nodes.push({ k: 'gosub', to: t.to }, ...go(t.f)); }
    else if (t.k === 'ret') nodes.push({ k: 'exit', w: 'Sub' });
    else if (t.k === 'gret') nodes.push({ k: 'gret' }); else if (t.k === 'stop') nodes.push({ k: 'stop' }); else if (t.k === 'res') { if (t.to !== undefined) labels.add(t.to); nodes.push({ k: 'res', t: t.t, to: t.to }); }
  });
  return { nodes, labels, plain: true };
}

/** Turn the text back into jumps and compare with what the program does. */
export function same(nodes: N[], by: Map<number, Block>, entry: number, extra: number[]): boolean {
  // a small machine: after block b, which block is reached for each outcome of its ending?
  type K = () => number; // continuation: the next block, or RET, or a special
  const got = new Map<number, string>();
  const want = (b: Block): string => {
    const t = b.t, f = (x: number) => String(final(x));
    switch (t.k) { case 'go': return f(t.to); case 'if': return f(t.t) + '|' + f(t.f); case 'for': return 'for' + f(t.body) + '|' + f(t.out); case 'next': return 'next' + f(t.body); case 'on': return 'on' + t.to.map(f) + '|' + f(t.f); case 'gosub': return 'gs' + f(t.to) + '|' + f(t.f); case 'ret': return String(RET); case 'res': return 'res' + t.t + (t.to ?? ''); default: return t.k; }
  };
  const final = (x: number): number => { const s = new Set<number>(); while (by.has(x) && !s.has(x)) { s.add(x); const b = by.get(x)!; if (b.s.length || b.t.k !== 'go') return x; x = b.t.to; } return x; };
  const first = new Map<N[], Map<number, number>>(); void first;
  // where does running list n from position i arrive?
  const at = (n: N[], i: number, k: K, br: { Do?: K; For?: K; next?: number }, dep = 0): number => {
    if (dep > 5000) throw new Error('deep');
    if (i >= n.length) return k();
    const x = n[i];
    switch (x.k) {
      case 'b': return final(x.b.id) === x.b.id || !by.has(final(x.b.id)) ? x.b.id : final(x.b.id);
      case 'do': return at(x.n, 0, () => NaN, br, dep + 1);
      case 'jump': return final(x.to);
      case 'exit': return x.w === 'Sub' ? RET : br[x.w]!();
      default: return -100 - i;
    }
  };
  const seen = new Set<number>();
  const visit = (n: N[], k: K, br: { Do?: K; For?: K; next?: number }) => {
    for (let i = 0; i < n.length; i++) {
      const x = n[i];
      const rest: K = () => at(n, i + 1, k, br);
      if (x.k === 'b') {
        if (seen.has(x.b.id)) throw new Error('twice'); seen.add(x.b.id);
        const y = n[i + 1], after: K = () => at(n, i + 2, k, br), t = x.b.t;
        let g: string;
        if (t.k === 'if' && t.t !== t.f) {
          if (y?.k === 'if' && y.id === x.b.id) { const A = at(y.a, 0, after, br), B = at(y.e, 0, after, br); g = show(y.c) === show(t.c) ? A + '|' + B : B + '|' + A; } else g = '?';
        } else if (t.k === 'for') g = y?.k === 'for' ? 'for' + at(y.n, 0, () => NaN, br) + '|' + after() : '?';
        else if (t.k === 'next') { const e = rest(); g = Number.isNaN(e) && br.next !== undefined ? 'next' + final(br.next) : '?' + e; }
        else if (t.k === 'on') g = y?.k === 'on' ? 'on' + t.to.map(final) + '|' + after() : '?';
        else if (t.k === 'gosub') g = y?.k === 'gosub' ? 'gs' + final(y.to) + '|' + after() : '?';
        else if (t.k === 'gret' || t.k === 'stop') g = y?.k === t.k ? t.k : '?';
        else if (t.k === 'res') g = y?.k === 'res' ? 'res' + y.t + (y.to ?? '') : '?';
        else g = String(rest());
        got.set(x.b.id, g);
      } else if (x.k === 'if') { visit(x.a, rest, br); visit(x.e, rest, br); }
      else if (x.k === 'do') { const head = at(x.n, 0, () => NaN, br); visit(x.n, () => head, { ...br, Do: rest }); }
      else if (x.k === 'for') visit(x.n, () => NaN, { ...br, For: rest, next: x.f.body });
    }
  };
  if (at(nodes, 0, () => RET, {}) !== final(entry) && by.has(final(entry))) return false;
  visit(nodes, () => RET, {});
  // every block the program can reach must be there and must lead to the same places
  const st = [entry, ...extra], done = new Set<number>();
  while (st.length) {
    const id = st.pop()!;
    if (id === RET || done.has(id) || !by.has(id)) continue;
    done.add(id);
    const b = by.get(id)!;
    if (!b.s.length && b.t.k === 'go') { st.push(b.t.to); continue; }
    if (got.get(id) !== want(b)) { if (process.env.DBG) console.log('SHAPE', id.toString(16), got.get(id), want(b)); return false; }
    st.push(...succ(b.t));
  }
  return true;
}
export { W, asStatement };
export type { S };
