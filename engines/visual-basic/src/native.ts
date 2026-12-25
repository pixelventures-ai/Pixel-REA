// Native code, second look: what each stretch of code computes, as VB statements.
// Registers, the stack and the floating point unit are followed exactly inside a block.
// A register that carries a value from one block to another becomes a variable (r1, r2, ..)
// unless every way in brings the same unchanging value. Before anything a pending value
// reads is overwritten, the value is put aside first. What is not understood is a `bad`
// value, and the routine is marked INCOMPLETE.

import { decode } from './vblens/decoder.ts';
import type { Insn, Operand } from './vblens/decoder.ts';
import { BAD, BIN, CALL, F, FLT, I, STR, W, kids, map, negate, show, some, walk } from './ir.ts';
import type { Block, E, S, T, Ty } from './ir.ts';
import type { Proc, Program, Shape } from './project.ts';
import { TY, extender, hex } from './project.ts';
import { RTC } from './rtc.ts';
import { CONV, Reader, WIDTH, classDisp, cmpMode } from './reader.ts';
import { ARGS, CDECL, R32, Tracer } from './flow.ts';
import type { Flow, NB } from './flow.ts';
import { simple } from './finish.ts';
import type { Lifted } from './pcode.ts';
import { printed } from './pcode.ts';

/** What is known about a loaded pointer: `ptr` = it was read from the start of this object, so it may be the object's table; `pv` = it is the data pointer of this array. */
/** What is known about where a number came from: the table of an object, the data of an array, or a part of an array's description. */
interface Fact { ptr?: E; pv?: E; sure?: boolean; org?: [E, number]; as?: E; exp?: E }
const facts = (v: unknown): Fact => { const f = v as Fact | undefined, r: Fact = {}; if (f?.ptr) r.ptr = f.ptr; if (f?.pv) { r.pv = f.pv; r.sure = f.sure; } if (f?.org) r.org = f.org; const a = f?.as ?? (isPlace(v) ? v as E : undefined); if (a) r.as = a; return r; };
const told = (f: (Fact & { cls?: string }) | undefined): string => (f ? [f.ptr && show(f.ptr), f.pv && show(f.pv), f.sure, f.org && show(f.org[0]) + f.org[1], f.as && show(f.as), f.cls].join('|') : '');
const none = (f: Fact) => !f.ptr && !f.pv && !f.org && !f.as;
/** A variable of the source, not a register or helper. */
const isPlace = (v: unknown): boolean => { const x = v as { k?: string; slot?: number; me?: number; ga?: number } | undefined; return x?.k === 'var' && (x.slot !== undefined ? x.slot !== 8 && x.slot < 4000 : x.me !== undefined || x.ga !== undefined); };
const real = (e: E): E => { const a = (e as Fact).as; if (!a) return e; const { as: _, ...r } = a as E & Fact; return r as E; };
type X = E | { k: 'sp'; x: number; t?: Ty } | { k: 'imp'; n: string; t?: Ty } | { k: 'fsw'; a?: E; b?: E; t?: Ty } | { k: 'b1'; c: E; t?: Ty } | { k: 'hr'; t?: Ty };
type Half = Extract<E, { k: 'call' }>;
const isHalf = (e: E): e is Half => e.k === 'call' && (e.f === '@lo' || e.f === '@hi');
type Raw = Extract<E, { k: 'bin' }>;
const RAW = (e: E): E => ({ k: 'bin', op: '@raw', l: e, r: I(0), t: 'Cy' });
const isRaw = (e: E): e is Raw => e.k === 'bin' && e.op === '@raw';
/** x * 10000 is x as Currency stands on the number stack. */
const asRaw = (e: E): E => (e.k === 'bin' && e.op === '*' && (e.r.k === 'f' || e.r.k === 'i') && e.r.v === 10000 ? isRaw(e.l) ? e.l : RAW(e.l) : e);
const BYTES: Record<string, number> = { UI1: 1, I2: 2, Bool: 2, I4: 4, R4: 4, Str: 4, Obj: 4, R8: 8, Cy: 8, Date: 8, Var: 16 };
const REGS = ['eax', 'ecx', 'edx', 'ebx', 'esi', 'edi', 'ebp'];
type Fl = { k: 'cmp'; a: E; b: E } | { k: 'test'; a: E; b: E } | { k: 'res'; e: E } | { k: 'neg'; e: E } | { k: 'fp'; a: E; b: E; mask: number } | { k: 'none' } | { k: 'hr' };
const CC: Record<string, string> = { e: '=', z: '=', ne: '<>', nz: '<>', l: '<', ge: '>=', le: '<=', g: '>', b: '<', ae: '>=', be: '<=', a: '>', s: '<', ns: '>=' };
const VOP: Record<string, string> = { Add: '+', Sub: '-', Mul: '*', Div: '/', Idiv: '\\', Mod: 'Mod', Pow: '^', And: 'And', Or: 'Or', Xor: 'Xor', Eqv: 'Eqv', Imp: 'Imp', Cat: '&', Like: 'Like', LikeVar: 'Like', CmpEq: '=', CmpNe: '<>', CmpLt: '<', CmpLe: '<=', CmpGt: '>', CmpGe: '>=' };

// ---- all routines of a native program -----------------------------------------------------------

export interface World { args: Map<number, number>; decl: Map<string, number>; starts: number[]; flows: Map<Proc, Flow>; fnRet: Map<number, Ty>; hidden: Map<number, boolean>; byref: Map<number, Set<number>>; maybe: Map<number, boolean>; sizes: Map<string, number>; result: Map<number, number> ; scalar: Set<string>; takes: Map<number, Map<number, Ty>> }
const worlds = new WeakMap<Program, World>();

export function routinesOf(P: Program): Map<Proc, Flow> {
  const { img, p } = P, lo = p.codeStart, hi = p.codeEnd;
  const w: World = { args: new Map(), decl: new Map(), starts: [], flows: new Map(), fnRet: new Map(), hidden: new Map(), byref: new Map(), maybe: new Map(), sizes: new Map(), result: new Map(), scalar: new Set(), takes: new Map() };
  worlds.set(P, w);
  const starts = new Set<number>([...P.procs.keys()].filter(k => k >= lo && k < hi));
  const inCode = (a: number) => a >= lo && a < hi && img.isMapped(a);
  const pad = (a: number) => img.u8(a) === 0x90 || img.u8(a) === 0xcc;
  // direct calls, and the next routine after the padding at the end of each one
  const sweep = (from: number) => { let va = from; const L = [...starts].filter(s => s > from); const end = L.length ? Math.min(...L) : hi; let guard = 0; while (va < end && img.isMapped(va) && guard++ < 2000000) { const i = decode(img.bytes, img.offsetOf(va), va); if (i.mn === 'call' && i.ops[0].t === 'j') { const t = i.ops[0].v!; if (inCode(t) && !P.importAt(t) && !P.declareAt(t) && !starts.has(t)) { starts.add(t); todo.push(t); } } va += i.len || 1; } };
  const todo = [...starts];
  while (todo.length) sweep(todo.pop()!);
  // Routines nothing calls directly: they stand between the end of one routine and the start of the next.
  const tables = new Set<number>();
  const reach = (s: number, end: number): number => { try { const f = new Tracer(P, s, end, () => 0, () => undefined, new Map()).run(); let m = s; for (const b of f.blocks.values()) for (const i of b.ins) m = Math.max(m, i.va + i.len); return m; } catch { return s + 1; } };
  // the exit code of a routine reads through the frame that routine set up; a routine of its own sets one up first
  const borrows = (s: number): boolean => { let va = s; for (let k = 0; k < 12 && img.isMapped(va); k++) { const i = decode(img.bytes, img.offsetOf(va), va), o = i.ops; if (i.bad || i.mn === 'push' && o[0].t === 'r' && R32[o[0].r!] === 'ebp') return false; if (o.some(x => x.t === 'm' && R32[x.base ?? ''] === 'ebp')) return true; if (o[0]?.t === 'r' && R32[o[0].r!] === 'ebp' || /^(ret|j|call)/.test(i.mn)) return false; va += i.len; } return false; };
  const trap = (s: number): boolean => { const i = decode(img.bytes, img.offsetOf(s), s), o = i.ops[0]; return i.mn === 'call' && /ErrorOverflow|GenerateBoundsError|FPException/.test((o?.t === 'm' && !o.base && P.importAt(o.disp! >>> 0)) || (o?.t === 'j' && P.importAt(o.v!)) || ''); };
  const sound = (s: number, end: number): boolean => { if (borrows(s) || trap(s)) return false; try { const f = new Tracer(P, s, end, () => 0, () => undefined, new Map()).run(); if (!f.framed && [...f.blocks.values()].some(b => b.ins.some(i => i.mn === 'mov' && i.ops[0].t === 'r' && R32[i.ops[0].r!] === 'esp' && i.ops[1].t === 'r' && R32[i.ops[1].r!] === 'ebp'))) return false; return !f.why.some(w => !w.startsWith('the stack')) && [...f.blocks.values()].some(b => b.end === 'ret' || b.end === 'dead') && f.blocks.size > 0; } catch { return false; } };
  let at = lo; const done = new Set<number>();
  while (at < hi) {
    const known = [...starts].filter(s => s >= at).sort((a, b) => a - b)[0] ?? hi;
    // the gap from `at` to the next known start
    let a = at, found = -1;
    while (a < known) {
      if (!inCode(a)) break;
      if (pad(a)) { a++; continue; }
      if (a & 15) { a++; continue; }
      const d = img.u32(a); if (d >= lo && d < hi || tables.has(a) || !d) { a += 4; continue; }
      const f = decode(img.bytes, img.offsetOf(a), a);
      if (!f.bad && /^(push|sub|mov|call|xor|fld|cmp|test|lea|ret|movsx|fild)$/.test(f.mn) && !P.declareAt(a) && !P.importAt(a) && sound(a, known)) { found = a; break; }
      a += 16;
    }
    const s = found >= 0 ? found : known;
    if (s >= hi) break;
    if (!starts.has(s)) { starts.add(s); todo.push(s); while (todo.length) sweep(todo.pop()!); }
    if (done.has(s)) { at = s + 1; continue; }
    done.add(s);
    const nx = [...starts].filter(x => x > s).sort((a, b) => a - b)[0] ?? hi;
    at = Math.max(s + 1, reach(s, nx));
  }
  w.starts = [...starts].sort((a, b) => a - b);
  w.starts = place(P, w.starts);
  const endOf = new Map(w.starts.map((s, k) => [s, w.starts[k + 1] ?? hi]));
  const argsOf = (t: number): number => {
    const have = w.args.get(t); if (have !== undefined) return have;
    let va = t, n = 0; const end = endOf.get(t) ?? hi;
    w.args.set(t, 0);
    while (va < end && img.isMapped(va)) { const i = decode(img.bytes, img.offsetOf(va), va); if (i.mn === 'ret') n = Math.max(n, i.ops[0]?.v ?? 0); va += i.len || 1; }
    w.args.set(t, n); return n;
  };
  // a Declare always takes the same number of arguments: the fewest that ever wait for it
  const seen = new Map<string, number[]>();
  const all = [...P.procs.values()].filter(q => inCode(q.key));
  const trace = (q: Proc, first: boolean): Flow => { try { return new Tracer(P, q.key, endOf.get(q.key) ?? hi, argsOf, n => w.decl.get(n), first ? seen : new Map()).run(); } catch (e) { return { blocks: new Map(), entry: q.key, why: [(e as Error).message], guard: new Map(), reserved: 0, framed: false, handlers: [], made: [], argBytes: 0, calls: new Map() }; } };
  for (const q of all) trace(q, true);
  for (const [n, L] of seen) w.decl.set(n, Math.min(...L));
  for (const q of all) w.flows.set(q, trace(q, false));
  return w.flows;
}

/** Routines of standard modules have no record that says whose they are; the parts of a program stand in order. */
function place(P: Program, starts: number[]): number[] {
  const { img } = P, drop = new Set<number>();
  // every address some instruction names: a call, or a routine handed to someone
  const named = new Set<number>(); for (let k = 0; k < starts.length; k++) { let va = starts[k]; const end = starts[k + 1] ?? P.p.codeEnd; while (va < end && img.isMapped(va)) { const x = decode(img.bytes, img.offsetOf(va), va); for (const o of x.ops) if ((o.t === 'j' && x.mn === 'call' || o.t === 'i') && o.v! !== starts[k]) named.add(o.v! >>> 0); va += x.len || 1; } }
  const framed = (s: number) => img.u8(s) === 0x55 && img.u16(s + 1) === 0xec8b;
  const byObj = (k: number) => P.procs.get(k)?.obj ?? -1;
  let i = 0;
  while (i < starts.length) {
    if (byObj(starts[i]) >= 0) { i++; continue; }
    let j = i;
    while (j < starts.length && byObj(starts[j]) < 0) j++;
    const before = i ? byObj(starts[i - 1]) : -1, after = j < starts.length ? byObj(starts[j]) : P.objs.length;
    let run = starts.slice(i, j);
    let mods = P.objs.filter(o => o.o.kind === 'Module' && o.o.index > before && o.o.index < after);
    if (!mods.length) mods = P.objs.filter(o => o.o.kind === 'Module');
    // code that belongs to a form or class but is reached only by its own calls stays with it
    if (!mods.length && before >= 0) mods = [P.objs[before]];
    const uses = run.map(s => { const r = new Map<number, number>(); let va = s; const end = starts[starts.indexOf(s) + 1] ?? P.p.codeEnd; while (va < end && P.img.isMapped(va)) { const x = decode(P.img.bytes, P.img.offsetOf(va), va); for (const o of x.ops) { const a = o.t === 'm' && !o.base ? (o.disp ?? 0) >>> 0 : o.t === 'i' ? o.v! : 0; for (const m of mods) if (m.o.modulePublicVA && a >= m.o.modulePublicVA && a < next(P, m.o.modulePublicVA)) r.set(m.o.index, (r.get(m.o.index) ?? 0) + 1); } va += x.len || 1; } return r; });
    // each module says how many routines it has, not counting the functions it declares from elsewhere
    const count = mods.map(m => Math.max(0, m.o.methodCount - m.o.pcodeMethodCount)), exact = count.reduce((x, y) => x + y, 0) === run.length;
    if (exact) { let k = 0; mods.forEach((m, q) => { for (let z = 0; z < count[q]; z++, k++) { const have = P.procs.get(run[k]); if (have) have.obj = m.o.index; else P.procs.set(run[k], { key: run[k], obj: m.o.index, name: '', known: false, kind: 'private', order: 0 }); } }); i = j; continue; }
    const most = count.reduce((x, y) => x + y, 0);
    if (most && run.length > most) { // more than the program says there are: the shortest pieces nobody calls are leftovers of the code around them
      const extra = run.filter(s => !named.has(s) && !framed(s)).sort((a, b) => ((starts[starts.indexOf(a) + 1] ?? P.p.codeEnd) - a) - ((starts[starts.indexOf(b) + 1] ?? P.p.codeEnd) - b)).slice(0, run.length - most);
      for (const s of extra) drop.add(s);
      run = run.filter(s => !drop.has(s));
      if (run.length === most) { let k = 0; mods.forEach((m, q) => { for (let z = 0; z < count[q]; z++, k++) { const have = P.procs.get(run[k]); if (have) have.obj = m.o.index; else P.procs.set(run[k], { key: run[k], obj: m.o.index, name: '', known: false, kind: 'private', order: 0 }); } }); i = j; continue; }
    }
    if (most && run.length <= most && mods.length > 1) { // routines nobody uses were left out when the program was linked: in order, no part may get more than it says it has
      const N = run.length, own = run.map(s => { const u = uses[starts.slice(i, j).indexOf(s)]; return mods.map(m => Math.min(3, u.get(m.o.index) ?? 0)); });
      // best[k] = the best score when the first k routines are placed, for the parts looked at so far
      let best = Array<number>(N + 1).fill(-Infinity); best[0] = 0; const from: number[][] = [];
      let sum = 0;
      mods.forEach((_, q) => {
        sum += count[q]; const next = Array<number>(N + 1).fill(-Infinity), back = Array<number>(N + 1).fill(0);
        for (let a = 0; a <= N; a++) { if (best[a] === -Infinity) continue; let v = best[a]; for (let n = 0; n <= count[q] && a + n <= N; n++) { if (n) v += own[a + n - 1][q]; const z = v - Math.abs((a + n) / N - sum / most) * 0.5; if (z > next[a + n]) { next[a + n] = z; back[a + n] = a; } } }
        best = next; from.push(back);
      });
      if (best[N] > -Infinity) {
        let b = N; for (let q = mods.length - 1; q >= 0; q--) { const a = from[q][b]; for (let k = a; k < b; k++) { const have = P.procs.get(run[k]); if (have) have.obj = mods[q].o.index; else P.procs.set(run[k], { key: run[k], obj: mods[q].o.index, name: '', known: false, kind: 'private', order: 0 }); (P.procs.get(run[k]) as { guessed?: boolean }).guessed = true; } b = a; }
        P.notes.push(`${most - N} routines that nothing uses were left out when the program was built. So which of ${mods.map(m => m.o.name).join(', ')} a routine without a name belongs to is worked out from its place and the data it uses, and may be wrong near the edges`);
        i = j; continue;
      }
    }
    if (mods.length > 1) P.notes.push(`which of ${mods.map(m => m.o.name).join(', ')} some routines belong to is worked out from the data they use`);
    let at = 0;
    run.forEach((s, k) => {
      if (mods.length > 1) for (let q = mods.length - 1; q > at; q--) { const own = uses[k].get(mods[q].o.index) ?? 0; if (own && own > (uses[k].get(mods[at].o.index) ?? 0) && !uses.slice(k + 1).some(u => (u.get(mods[at].o.index) ?? 0) > (u.get(mods[q].o.index) ?? 0))) { at = q; break; } }
      const obj = mods[at]?.o.index ?? -1, have = P.procs.get(s);
      if (have) have.obj = obj; else P.procs.set(s, { key: s, obj, name: '', known: false, kind: 'private', order: 0 });
      if (mods.length > 1) (P.procs.get(s) as { guessed?: boolean }).guessed = true;
    });
    i = j;
  }
  for (const o of [...P.objs.map(x => x.o), { index: -1, name: 'Program' }]) { let n = 0; for (const q of [...P.procs.values()].filter(q => q.obj === o.index).sort((a, b) => a.key - b.key)) { q.order = ++n; if (!q.known) q.name = `${o.name}_routine${n}`; } }
  return starts.filter(x => !drop.has(x));
}
function next(P: Program, a: number): number { let r = a + 0x10000; for (const o of P.objs) if (o.o.modulePublicVA > a) r = Math.min(r, o.o.modulePublicVA); return r; }

// ---- one routine --------------------------------------------------------------------------------------

export class NReader extends Reader {
  f: Flow; w: World; img: Program['img'];
  regs: Record<string, X | undefined> = {}; stk = new Map<number, X>(); esp = 4; low = 4; fl: Fl = { k: 'none' };
  argp = 0; cur!: NB; bid = 0;
  need = new Map<number, Set<string>>(); ends = new Map<number, Record<string, X | undefined>>(); web = new Map<string, string>();
  loose = new Map<number, Set<string>>(); // registers that differ between the ways into a block
  enter = new Map<number, Record<string, X | undefined>>();
  tn = 0; written = new Set<number>(); freed = new Set<number>(); lastCall?: S; wfl = 0; news = new Map<string, string>(); hiddenRet = 0; fpEnd = new Map<number, E[]>(); outs = new Set<number>();

  constructor(P: Program, proc: Proc, f: Flow, recs: Set<string>) {
    super(P, proc, recs);
    this.f = f; this.w = worlds.get(P)!; this.img = P.img;
    this.own = proc.obj >= 0 ? P.objs[proc.obj] : undefined;
    this.isObj = !!this.own && this.own.o.kind !== 'Module' && (proc.slot !== undefined || proc.kind === 'event' || proc.kind === 'public');
    this.setup();
  }

  private setup() {
    const { f, proc } = this;
    for (const x of f.why) this.why.push(x);
    this.scan();
    this.byref = this.w.byref.get(proc.key) ?? new Set(); this.w.byref.set(proc.key, this.byref); // learned in the first pass
    this.result = this.w.result.get(proc.key); // where the routine keeps its result until it leaves
    const hidden = this.isObj ? (proc.isFunc ?? this.hasHidden()) : false;
    if (this.isObj && hidden) { this.isFunc = true; this.hiddenRet = 4 + f.argBytes; }
    if (!this.isObj && !this.w.fnRet.has(proc.key) && proc.kind !== 'main') { const t = this.leavesValue(); if (t !== undefined) this.w.fnRet.set(proc.key, t); }
    if (!this.isObj && this.w.fnRet.has(proc.key)) this.isFunc = true;
    let off = this.isObj ? 0xc : 8;
    const a = proc.args, end = 8 + f.argBytes - (this.hiddenRet ? 4 : 0);
    if (a) {
      const size = (L: NonNullable<typeof a>) => L.reduce((s, x) => s + (x.ref || x.ary ? 4 : 4 * (WIDTH[TY[x.t] ?? ''] ?? 1)), 0);
      if (proc.kind === 'event' && f.argBytes && off + size(a) + 4 === end && a[0]?.n !== 'Index') proc.args = [{ n: 'Index', t: 'Integer', ref: true }, ...a];
      for (const x of proc.args!) { this.names.set(off, x.n); if (x.ref || x.ary) this.byref.add(off); if (x.t !== 'Object') this.types.set(off, TY[x.t] ?? ''); if (x.cls) this.classes.set(off, x.cls); off += x.ref || x.ary ? 4 : 4 * (WIDTH[TY[x.t] ?? ''] ?? 1); }
      if (off !== end && f.argBytes) this.why.push('its argument list does not match the size of its arguments');
    } else for (; off < end; off += 4) this.names.set(off, `arg_${hex(off)}`);
    for (const m of f.made) {
      const c = this.P.classRef(m.cls), g = m.addr;
      if (!c) continue;
      if (g?.k === 'i') this.P.globals.set(g.v >>> 0, { n: c.cls === '@Global' ? '@Global' : c.own && c.own.o.kind !== 'Class' ? c.own.o.name : (this.global(g.v >>> 0, 'Obj') as { n: string }).n, cls: c.cls === '@Global' ? '_Global' : c.cls });
      else if (g?.k === 'sp') { this.autos.add(g.x); this.classes.set(g.x, c.cls); this.types.set(g.x, 'Obj'); this.auto(this.slot(g.x), c.cls); }
    }
  }
  /** A routine of a module that puts something in the result register on its way out, and does nothing else with it, is a function. */
  private leavesValue(): Ty | undefined {
    let t: Ty | undefined;
    for (const b of this.f.blocks.values()) {
      if (b.end !== 'ret') continue;
      let hit = false;
      for (let k = b.ins.length - 2; k >= 0 && !hit; k--) {
        const i = b.ins[k], d = i.ops[0], eax = (o: Operand) => o.t === 'r' && R32[o.r!] === 'eax' || o.t === 'm' && (R32[o.base ?? ''] === 'eax' || R32[o.idx ?? ''] === 'eax');
        if (/^(call|cdq|mul|div|idiv|cwd|cwde|fnstsw)$/.test(i.mn)) return undefined;
        if (/^(mov|movsx|movzx|lea|xor|or|sbb)$/.test(i.mn) && d.t === 'r' && R32[d.r!] === 'eax') { hit = true; t ??= d.sz === 2 ? 'I2' : d.sz === 1 ? 'UI1' : ''; } else if (i.ops.some(eax)) return undefined;
      }
      if (!hit) return undefined;
    }
    return t;
  }
  /** Something about the whole routine, not about one pass over it. */
  private odd(why: string) { if (!this.f.why.includes(why)) this.f.why.push(why); }
  private lentAt(x: number): boolean { for (const b of this.f.blocks.values()) for (const i of b.ins) if (i.mn === 'lea' && i.ops[1].disp === x && !i.ops[1].idx) return true; return false; }
  /** Every place on the frame that is written, and how. */
  private scan() {
    // a variable written in one piece and read byte by byte: which byte is which would be lost in the text
    const put = new Map<number, number>(), got = new Set<number>();
    for (const b of this.f.blocks.values()) for (const i of b.ins) i.ops.forEach((o, k) => {
      if (o.t !== 'm' || o.idx || R32[o.base ?? ''] !== 'ebp' && R32[o.base ?? ''] !== 'esp' || R32[o.base!] === 'ebp' && !this.ebp || false) return;
      const x = o.disp ?? 0, key = R32[o.base!] === 'esp' ? x + 0x100000 : x;
      if (R32[o.base!] === 'ebp' && x >= 0) return;
      if (k === 0 && /^mov$/.test(i.mn)) put.set(key, Math.max(put.get(key) ?? 0, o.sz || 4)); else if ((o.sz || 4) < 4 && i.mn !== 'lea') got.add(key);
    });
    // without a frame of its own the routine counts from a pointer that moves in fours
    const free = [...got].filter(x => x >= 0x80000), small = new Set([...put].filter(([x, n]) => x >= 0x80000 && (n < 4 || x % 4)).map(([x]) => x % 4));
    if (!this.ebp && free.some(x => x % 4 && !small.has(x % 4)) && [...put].some(([x, n]) => x >= 0x80000 && n === 4)) this.odd('a variable is written whole and read in parts');
    if ([...got].some(x => !put.has(x) && [1, 2, 3].some(k => (put.get(x - k) ?? 0) === 4 && !this.lentAt(x)))) this.odd('a variable is written whole and read in parts');
    for (const b of this.f.blocks.values()) for (const i of b.ins) {
      const o = i.ops[0];
      if (i.mn === 'lea' && this.ebp && R32[i.ops[1].base ?? ''] === 'ebp' && !i.ops[1].idx) this.lent.add(i.ops[1].disp ?? 0);
      if (this.ebp && o?.t === 'm' && R32[o.base ?? ''] === 'ebp' && !o.idx && !/^(cmp|test|push|fld|fcom|fild|fadd|fsub|fmul|fdiv|fi\w+)/.test(i.mn.replace(/^fist/, 'store')) && i.mn !== 'call') { this.written.add(o.disp ?? 0); this.stores.set(o.disp ?? 0, (this.stores.get(o.disp ?? 0) ?? 0) + 1); }
    }
  }
  /** The last argument is the address of the result when the code only ever stores through it. */
  private hasHidden(): boolean {
    const have = this.w.hidden.get(this.proc.key); if (have !== undefined) return have;
    const { f } = this, off = 4 + f.argBytes;
    let r = false;
    if (f.argBytes >= 8 && this.proc.kind !== 'event') {
      let w = 0, other = 0;
      for (const b of f.blocks.values()) { let sp: number | undefined = b.esp; b.ins.forEach((i, k) => {
        const at = sp;
        if (i.mn === 'push') sp = sp === undefined ? sp : sp - 4; else if (i.mn === 'pop') sp = sp === undefined ? sp : sp + 4; else if (i.mn === 'call' || i.ops[0]?.t === 'r' && R32[i.ops[0].r!] === 'esp') sp = i.mn === 'sub' && i.ops[1].t === 'i' && sp !== undefined ? sp - i.ops[1].v! : undefined;
        const s = i.ops.find((o, j) => o.t === 'm' && !o.idx && (R32[o.base ?? ''] === 'ebp' ? f.framed && o.disp === off : R32[o.base ?? ''] === 'esp' && at !== undefined && at + (o.disp ?? 0) === off) && !(j === 0 && i.mn === 'mov'));
        if (!s) return;
        if (i.mn !== 'mov' || i.ops[0].t !== 'r') { other++; return; }
        const g = R32[i.ops[0].r!]; let ok = false;
        for (let q = k + 1; q < Math.min(b.ins.length, k + 14); q++) { const n = b.ins[q]; if (n.ops[0]?.t === 'm' && R32[n.ops[0].base ?? ''] === g && !n.ops[0].idx && /^(mov|fstp?)$/.test(n.mn) && !(n.ops[1]?.t === 'r' && R32[n.ops[1].r!] === g)) { ok = true; break; } if (n.ops.some(o => o.t === 'r' && R32[o.r!] === g || o.t === 'm' && (R32[o.base ?? ''] === g || R32[o.idx ?? ''] === g))) break; }
        if (ok) w++; else other++;
      }); }
      r = w > 0 && !other;
      if (!w && !other && this.w.maybe.get(this.proc.key)) r = true; // never touched here, and every caller gives it a fresh place: a function that returns nothing
    }
    this.w.hidden.set(this.proc.key, r); return r;
  }

  // ---- blocks: values that cross from one to another --------------------------------------------------

  run(): Lifted {
    const { f } = this, ids = [...f.blocks.keys()];
    const pred = this.pred;
    for (const b of f.blocks.values()) for (const s of b.succ) (pred.get(s) ?? pred.set(s, []).get(s)!).push(b.id);
    const order: number[] = [], seen = new Set<number>();
    const go = (r: number) => { const st: [number, number][] = [[r, 0]]; seen.add(r); while (st.length) { const t = st[st.length - 1], b = f.blocks.get(t[0])!; if (t[1] < b.succ.length) { const s = b.succ[t[1]++]; if (!seen.has(s) && f.blocks.has(s)) { seen.add(s); st.push([s, 0]); } } else { order.push(t[0]); st.pop(); } } };
    const roots = [f.entry, ...f.handlers.filter(h => h && f.blocks.has(h))];
    for (const r of [...roots].reverse()) if (f.blocks.has(r) && !seen.has(r)) go(r);
    order.reverse(); void ids;
    const key = (v: X | undefined) => (v ? JSON.stringify(v) : '');
    let result: Block[] = [];
    const reset = () => { this.why = [...f.why]; this.tn = 0; this.temps = new Set(); this.sure = new Set(); this.freed = new Set(); this.tables = new Map(); this.outs = new Set(); this.taken = new Set(); this.given = new Set(); this.lastCall = undefined; };
    for (let round = 0; round < 30; round++) {
      reset(); this.need.clear(); this.ends.clear(); this.enter.clear();
      let changed = false; result = []; this.slotEnd.clear(); this.given_.clear(); const took: [number, string | number][] = [];
      for (const id of order) {
        const b = f.blocks.get(id)!, ps = pred.get(id) ?? [], tabs = new Map<string, Fact>(), e: Record<string, X | undefined> = {}, bad = this.loose.get(id) ?? this.loose.set(id, new Set()).get(id)!;
        for (const r of REGS) {
          const a = b.regs.get(r);
          if (a) { e[r] = a.k === 'imp' ? { k: 'imp', n: a.n } : a.k === 'sp' ? { k: 'sp', x: a.x } : I(a.v | 0); continue; }
          if (bad.has(r) || !ps.length || roots.includes(id)) continue;
          const vs = ps.filter(q => this.ends.has(q)).map(q => this.ends.get(q)![r]);
          if (vs.length && vs.every(v => v && key(v) === key(vs[0])) && this.steady(vs[0]!)) e[r] = vs[0];
          else if (vs.length) { const fact = this.only(id, r, this.shared(vs)); if (fact) { tabs.set(r, fact); if (vs.length < ps.length) took.push([id, r]); } }
        }
        const from = ps.filter(q => this.slotEnd.has(q)).map(q => this.slotEnd.get(q)!); this.tabIn = new Map();
        if (from.length && !roots.includes(id)) for (const x of from[0].keys()) { const f = this.only(id, x, this.shared(from.map(m => m.get(x) as X | undefined))); if (f) { this.tabIn.set(x, f); if (from.length < ps.length) took.push([id, x]); } }
        this.enter.set(id, e); this.tabs = tabs; this.given_.set(id, [tabs, this.tabIn]);
        result.push(this.block(b, { ...e }, ps));
      }
      // did what we took for granted at each entry hold for every way in?
      for (const id of order) for (const r of REGS) { const e = this.enter.get(id)![r]; if (!e || f.blocks.get(id)!.regs.get(r)) continue; for (const q of pred.get(id) ?? []) if (key(this.ends.get(q)?.[r]) !== key(e)) { this.loose.get(id)!.add(r); changed = true; break; } }
      for (const [id, x] of took) {
        const [tabs, slots] = this.given_.get(id)!, had = typeof x === 'string' ? tabs.get(x) : slots.get(x);
        const now = this.shared((pred.get(id) ?? []).map(q => (typeof x === 'string' ? this.ends.get(q)?.[x] : this.slotEnd.get(q)?.get(x) as X | undefined)));
        // what does not hold on every way in is given up; the rest stays
        for (const k of ['ptr', 'pv', 'org', 'as', 'cls', 'sure'] as const) if (had?.[k] && told({ [k]: now?.[k] }) !== told({ [k]: had[k] })) { (this.looseF.get(id) ?? this.looseF.set(id, new Set()).get(id)!).add(`${x}:${k}`); changed = true; }
      }
      if (!changed) break;
      if (round === 29) this.bad('its registers could not be followed');
    }
    // which registers does each block want from the ones before it?
    const live = new Map<number, Set<string>>(order.map(id => [id, new Set(this.need.get(id))]));
    const wrote = (id: number, r: string) => { const v = this.ends.get(id)![r]; return !(v && v.k === 'var' && v.n === `@${r}@${id}`); };
    for (let ch = true; ch;) { ch = false; for (const id of [...order].reverse()) for (const s of f.blocks.get(id)!.succ) for (const r of live.get(s) ?? []) { if (this.enter.get(s)?.[r]) continue; if (!wrote(id, r) && !live.get(id)!.has(r)) { live.get(id)!.add(r); ch = true; } } }
    // one name for every group of blocks that share a value
    const up = new Map<string, string>(); const find = (x: string): string => { let r = x; while (up.has(r)) r = up.get(r)!; return r; }; const join = (a: string, b: string) => { a = find(a); b = find(b); if (a !== b) up.set(a, b); };
    const wants = (s: number, r: string) => live.get(s)?.has(r) && !this.enter.get(s)?.[r];
    for (const id of order) for (const r of REGS) { const ss = f.blocks.get(id)!.succ.filter(s => wants(s, r)); for (const s of ss) { join(`${r}@${ss[0]}`, `${r}@${s}`); if (!wrote(id, r)) join(`${r}@${id}`, `${r}@${s}`); } }
    const names = new Map<string, number>(); const num = (x: string) => { const k = find(x); if (!names.has(k)) names.set(k, names.size + 1); return names.get(k)!; };
    const rv = (r: string, id: number, t: Ty = ''): E => { const n = num(`${r}@${id}`); return { k: 'var', n: `r${n}`, slot: 5000 + n, t }; };
    const fix = (e: E): E => map(e, x => { if (x.k !== 'var' || x.n[0] !== '@' || x.n.startsWith('@Global')) return undefined; const [, r, id] = x.n.split('@'); return { ...rv(r, Number(id), x.t), cls: x.cls } as E; });
    for (const b of result) {
      b.s = b.s.map(s => (s.k === 'set' ? { ...s, d: fix(s.d), e: fix(s.e) } : s.k === 'do' ? { ...s, e: fix(s.e) } : s.k === 'raw' ? { ...s, a: s.a.map(fix) } : s));
      if (b.t.k === 'if') b.t.c = fix(b.t.c); else if (b.t.k === 'on') b.t.e = fix(b.t.e);
      const out: { d: E; e: E }[] = [];
      for (const r of REGS) { const s = f.blocks.get(b.id)!.succ.find(s => wants(s, r)); if (s === undefined || !wrote(b.id, r)) continue; const v = this.ends.get(b.id)![r]; const e = v ? this.plain(v) : this.bad(`a value is lost before ${hex(s)}`); const d = rv(r, s, e.t); if (e.t && !this.types.get((d as { slot: number }).slot)) this.types.set((d as { slot: number }).slot, e.t); out.push({ d, e: fix(e) }); }
      // written one after the other, none may overwrite what a later one reads
      const reads = (e: E, d: E) => some(e, x => x.k === 'var' && d.k === 'var' && x.n === d.n);
      while (out.length) {
        let k = out.findIndex(a => !out.some(b2 => b2 !== a && reads(b2.e, a.d)));
        if (k < 0) { const a = out[0], t = this.tmp(a.e.t); b.s.push({ k: 'set', d: t, e: a.d, va: -1 }); for (const o of out) if (o !== a) o.e = map(o.e, x => (x.k === 'var' && a.d.k === 'var' && x.n === a.d.n ? t : undefined)); k = 0; }
        const [o] = out.splice(k, 1);
        if (show(o.d) !== show(o.e)) b.s.push({ k: 'set', d: o.d, e: o.e, va: -1 });
      }
      // the test at the end reads what was there before these were written
      if (b.t.k === 'if' || b.t.k === 'on') { const c = b.t.k === 'if' ? b.t.c : b.t.e; const late = b.s.filter(s => s.k === 'set' && s.va === -1 && s.d.k === 'var') as Extract<S, { k: 'set' }>[]; if (late.some(s => reads(c, s.d))) { const t = this.tmp(c.t), at = b.s.findIndex(s => s.k === 'set' && s.va === -1); b.s.splice(at, 0, { k: 'set', d: t, e: c, va: -2 }); if (b.t.k === 'if') b.t.c = t; else b.t.e = t; } }
    }
    for (const [k, t] of this.tables) this.tables.set(k, { ...t, e: fix(t.e) });
    this.untable(result);
    for (const g of this.given) if (!this.stores.get(g)) { this.temps.add(g); this.sure.add(g); }
    for (const g of this.freed) if (g < 0) { this.temps.add(g); this.sure.add(g); }
    for (const g of this.outs) { this.temps.add(g); this.sure.add(g); }
    const top = Math.max(-0x100000, ...[...this.freed, ...this.outs].filter(g => g < 0));
    const all = new Set<number>(); for (const b of result) for (const s of b.s) if (s.k === 'set' && s.d.k === 'var' && s.d.slot !== undefined && s.d.slot < top) all.add(s.d.slot);
    for (const g of all) { this.temps.add(g); if (!this.taken.has(g)) this.sure.add(g); }
    if (this.isObj && !this.hiddenRet && this.proc.isFunc === undefined && this.proc.kind !== 'event' && f.argBytes >= 8) {
      const last = 4 + f.argBytes; let put = 0, read = 0, late = !f.framed;
      const count = (e: E, d: boolean) => { if (d && (e.k === 'var' && e.slot === last || e.k === 'fld' && e.n === 'f_0' && e.o.k === 'var' && e.o.slot === last)) { put++; return; } walk(e, x => { if (x.k === 'var' && x.slot === last) read++; }); };
      for (const b of result) { for (const s of b.s) if (s.k === 'set') { const n = put; count(s.d, true); if (put > n && f.framed) { if (f.blocks.get(b.id)?.leaving) late = true; else if (!(b.id === f.entry && s.e.k === 'i' && s.e.v === 0)) read++; } count(s.e, false); } else if (s.k === 'do') count(s.e, false); else if (s.k === 'raw') s.a.forEach(e => count(e, false)); if (b.t.k === 'if') count(b.t.c, false); else if (b.t.k === 'on') count(b.t.e, false); }
      if (put && !read && late) this.w.hidden.set(this.proc.key, true);
    }
    { const m = new Map<number, Ty>(), from = this.isObj ? 0xc : 8; for (const [o, t] of this.types) if (o >= from && o < 4000 && t) m.set((o - from) / 4, t); this.w.takes.set(this.proc.key, m); }
    if (this.result !== undefined) { this.temps.delete(this.result); this.sure.delete(this.result); } // what the caller gets is never a helper
    return { blocks: result, entry: f.entry, why: this.why, result: this.result, names: this.names, types: this.types, decl: this.decl, temps: this.temps, sure: this.sure, handlers: roots.slice(1), isFunc: this.isFunc };
  }

  /** A value that nothing in the routine can change: worth carrying from block to block as it is. */
  private steady(v: X): boolean {
    if (v.k === 'sp' || v.k === 'imp') return true;
    if (v.k === 'fsw' || v.k === 'b1' || v.k === 'hr') return false;
    if (v.k === 'adr' && isPlace(v.e)) return true; // where a variable stands never changes, whatever is in it
    if ((v as { ptr?: E }).ptr?.k === 'var' && ((v as { ptr: { slot?: number } }).ptr.slot) === 8 && this.isObj) return true; // the table of the object itself never changes
    return !some(v.k === 'adr' && v.e.k === 'var' && v.e.slot !== undefined && v.e.slot >= 8 && v.e.slot < 4000 && !this.written.has(v.e.slot) ? I(0) : v, x => !(x.k === 'i' || x.k === 'f' || x.k === 's' || x.k === 'w' || x.k === 'var' && (x.slot === 8 && this.isObj || x.slot !== undefined && x.slot > 8 && x.slot < 4000 && !this.written.has(x.slot) && !this.byref.has(x.slot))));
  }

  private block(b: NB, regs: Record<string, X | undefined>, ps: number[]): Block {
    this.cur = b; this.bid = b.id; this.regs = regs; this.out = []; this.stk = new Map(); this.marks = []; this.ptrs_ = new Map(); this.tabSlot = new Map(this.tabIn); this.esp = b.esp; this.low = b.low; this.fp = []; this.need.set(b.id, new Set());
    this.fr = new Map(); for (const [x, v] of b.slots) if (v.k === 'imp') this.stk.set(x, { k: 'imp', n: v.n }); else if (v.k === 'i' && x >= b.low && x < 0 && this.stays(x, v.v | 0, b)) this.fr.set(x, I(v.v | 0));
    const ws = ps.map(q => this.waits.get(q)).filter(q => q) as Map<number, X>[];
    if (ws.length) for (const [x, v] of ws[0]) if (ws.every(w => w.has(x) && JSON.stringify(w.get(x)) === JSON.stringify(v))) this.stk.set(x, v);
    const fs = ps.map(q => this.fpEnd.get(q)).filter(q => q) as E[][];
    if (fs.length && fs.every(q => q.length === fs[0].length) && (ps.length === 1 || fs[0].every(e => e.k === 'var' && e.n[0] === 'f'))) this.fp = [...fs[0]];
    this.fl = ps.length === 1 && this.f.blocks.get(ps[0])!.end === 'cond' ? this.flEnd.get(ps[0]) ?? { k: 'none' } : { k: 'none' };
    let t: T = { k: 'ret' };
    const entry = b.id === this.f.entry;
    for (const i of b.ins) {
      this.va = i.va;
      try { this.step(i, entry); } catch (e) { this.bad(`${i.mn} at ${hex(i.va)}: ${(e as Error).message}`); }
    }
    for (const [x] of this.halfs.filter(h => !h[1])) if (!this.halfs.some(h => h[1] && h[0] === x)) this.bad('one half of a Currency number is stored alone');
    this.halfs = [];
    const last = b.ins[b.ins.length - 1];
    if (b.end === 'cond') t = { k: 'if', c: this.cond(last.mn.slice(1)), t: b.succ[0], f: b.succ[1] };
    else if (b.end === 'table') t = this.jumpTable(b, last);
    else if (b.end === 'ret') { t = { k: 'ret' }; this.leave(); }
    else if (b.end === 'dead') t = { k: 'stop' };
    else if (b.succ.length) t = { k: 'go', to: b.succ[0] };
    if (this.res) { t = this.res; this.res = undefined; }
    this.ends.set(b.id, { ...this.regs }); this.flEnd.set(b.id, this.fl); this.slotEnd.set(b.id, new Map(this.tabSlot));
    const wait = new Map<number, X>();
    const many = b.succ.some(s => (this.pred.get(s)?.length ?? 0) > 1);
    if (b.succ.length) for (const [x, v] of [...this.stk]) if (x >= this.esp && x < this.low && many && v.k !== 'sp' && v.k !== 'imp') { const d = { k: 'var', n: `s${hex(-x)}`, slot: 6000 - x } as E, e = this.plain(v, true); if (e.k === 'adr') wait.set(x, e); else { this.temps.add(6000 - x); this.out.push({ k: 'set', d, e, va: this.va }); wait.set(x, { ...d, ...((v as Fact).ptr ? { ptr: (v as Fact).ptr } : {}) } as E); } } else if (x >= this.esp && x < this.low && (v.k === 'sp' || v.k === 'imp' || v.k === 'i' || this.steady(v))) wait.set(x, v); else if (x >= this.esp && x < this.low) { const e = this.plain(v, true), tt = { ...this.tmp(e.t), cls: (e as { cls?: string }).cls, ...((v as { ptr?: E }).ptr ? { ptr: (v as { ptr?: E }).ptr } : {}) } as E; if (e.k === 'adr') { wait.set(x, e); continue; } this.out.push({ k: 'set', d: tt, e, va: this.va }); wait.set(x, tt); }
    this.waits.set(b.id, wait);
    if (this.fp.length && b.end !== 'ret') { if (many) this.fp = this.fp.map((e, k) => { const d = { k: 'var', n: `f${k + 1}`, slot: 6500 + k, t: 'R8' } as E; this.temps.add(6500 + k); if (show(d) !== show(e)) this.out.push({ k: 'set', d, e, va: this.va }); return d; }); if (b.succ.length) this.fpEnd.set(b.id, [...this.fp]); } else this.fpEnd.delete(b.id);
    for (const r of REGS) if (this.regs[r] === undefined && !this.gone.has(r)) this.ends.get(b.id)![r] = { k: 'var', n: `@${r}@${b.id}`, slot: 4000, ...(this.tabs.get(r) ?? {}) } as E; // passed along untouched, with all that is known about it
    this.gone.clear();
    if (!this.isFunc) while (this.out.length && false) this.out.pop();
    return { id: b.id, s: this.out, t };
  }
  pred = new Map<number, number[]>(); waits = new Map<number, Map<number, X>>(); flEnd = new Map<number, Fl>(); gone = new Set<string>(); res?: T;

  private leave() {
    if (process.env.DBG === this.proc.name) console.log(this.why);
    if (this.hiddenRet || !this.isFunc) return;
    const t = this.w.fnRet.get(this.proc.key);
    const v = t === 'R8' || t === 'R4' ? this.fp.pop() : this.regs.eax && this.plain(this.regs.eax);
    if (v?.k === 'var' && v.slot !== undefined && v.slot < 0 && v.slot > -4000) this.w.result.set(this.proc.key, v.slot);
    if (v) this.set({ k: 'var', n: this.proc.name, t: t || v.t }, v, { obj: v.t === 'Obj' });
  }
  tables = new Map<number, { e: E; to: number[] }>();
  /** A jump through a table is a choice between numbers: written as one test after the other, which Select Case then takes together. */
  private untable(result: Block[]) {
    const by = new Map(result.map(b => [b.id, b])); let n = 0;
    for (const [id, { e, to }] of this.tables) {
      const b = by.get(id); if (!b) continue;
      // the test before it: above the last number, go elsewhere
      const q = (this.pred.get(id) ?? []).map(p => by.get(p)!), p = q[0], last = p && this.f.blocks.get(p.id)!.ins.at(-1)?.mn;
      let other: number | undefined;
      if (q.length === 1 && p.t.k === 'if' && (last === 'ja' || last === 'jbe')) { other = last === 'ja' ? p.t.t : p.t.f; p.t = { k: 'go', to: id }; }
      if (other === undefined) { this.bad('the range of a jump table is not known'); other = to[0]; }
      const want = new Map<number, number[]>(); to.forEach((t, k) => { if (t !== other) (want.get(t) ?? want.set(t, []).get(t)!).push(k); });
      let cur = b; const list = [...want];
      list.forEach(([t, ks], k) => {
        const c = ks.map(v => simple(BIN('=', e, I(v), 'Bool'))).reduce((x, y) => BIN('Or', x, y, 'Bool'));
        let nx = other!; if (k + 1 < list.length) { nx = 0x70000000 + id % 0x1000000 * 64 + ++n; }
        cur.t = { k: 'if', c, t, f: nx };
        if (k + 1 < list.length) { const z: Block = { id: nx, s: [], t: { k: 'ret' } }; result.push(z); by.set(nx, z); cur = z; }
      });
      if (!list.length) b.t = { k: 'go', to: other };
    }
  }
  private jumpTable(b: NB, i: Insn): T {
    const T0 = b.table!, r = i.ops[0].idx!, v = this.num(this.get({ t: 'r', r, sz: 4 })), e = b.idx && v.t === 'UI1' && (v as { from?: E }).from ? (v as { from?: E }).from! : v;
    this.tables.set(b.id, { e, to: T0 });
    return { k: 'go', to: T0[0] };
  }

  /** In a standard module there is no object, so the first argument stands where the object would. */
  slot(o: number, t: Ty = ''): E { if (o === 8 && !this.isObj) { if (t && !this.types.get(8)) this.types.set(8, t); return { k: 'var', n: this.names.get(8) ?? 'arg_8', slot: 8, t: t || this.types.get(8), cls: this.classes.get(8) }; } return super.slot(o, t); }

  // ---- values --------------------------------------------------------------------------------------------

  tmp(t: Ty = ''): E { const n = ++this.tn; this.temps.add(9000 + n); this.sure.add(9000 + n); return { k: 'var', n: `t${n}`, slot: 9000 + n, t }; }
  reg(r: string): X {
    const v = this.regs[r];
    if (v) return v;
    if (this.gone.has(r)) return this.bad(`${r} is used at ${hex(this.va)} after a call changed it`);
    this.need.get(this.bid)!.add(r);
    const p = this.tabs.get(r);
    return this.regs[r] = { k: 'var', n: `@${r}@${this.bid}`, slot: 4000, ...(p ?? {}) } as E;
  }
  /** What is known about a number on every way in. */
  private shared(vs: (X | undefined)[]): Fact & { cls?: string } | undefined {
    const a = facts(vs[0]), f: Fact & { cls?: string } = {}, key = (x: E | [E, number] | undefined) => (!x ? '' : Array.isArray(x) ? show(x[0]) + x[1] : show(x)), kind = (v: X | undefined) => (v as { cls?: string } | undefined)?.cls;
    if (a.ptr && vs.every(v => key(facts(v).ptr) === key(a.ptr))) f.ptr = a.ptr;
    if (a.pv && vs.every(v => key(facts(v).pv) === key(a.pv))) { f.pv = a.pv; f.sure = vs.every(v => facts(v).sure); }
    if (a.org && vs.every(v => key(facts(v).org) === key(a.org))) f.org = a.org;
    if (a.as && vs.every(v => { const z = facts(v).as; return !!z && show(z) === show(a.as!); })) f.as = a.as;
    if (kind(vs[0]) && vs.every(v => kind(v) === kind(vs[0]))) f.cls = kind(vs[0]);
    return none(f) && !f.cls ? undefined : f;
  }
  private only(id: number, x: string | number, f: (Fact & { cls?: string }) | undefined): (Fact & { cls?: string }) | undefined {
    const no = this.looseF.get(id); if (!f || !no) return f;
    const r = { ...f }; for (const k of ['ptr', 'pv', 'org', 'as', 'cls', 'sure'] as const) if (no.has(`${x}:${k}`)) delete r[k];
    return none(r) && !r.cls ? undefined : r;
  }
  looseF = new Map<number, Set<string>>(); slotEnd = new Map<number, Map<number, Fact>>(); tabIn = new Map<number, Fact>(); given_ = new Map<number, [Map<string, Fact>, Map<number, Fact>]>();
  tabs = new Map<string, Fact>();
  /** A value as VB writes it: addresses become the storage they name, numbers that are texts become texts. */
  plain(v: X, arg = false): E {
    if (v.k === 'sp') { if (v.x < 0) { this.taken.add(v.x); this.fr.delete(v.x); } return v.x === 8 && this.isObj ? this.slot(8) : { k: 'adr', e: this.place(v.x) }; }
    if (v.k === 'imp') return W(`AddressOf ${v.n}`);
    if (v.k === 'fsw' || v.k === 'hr') return I(0);
    if (v.k === 'b1') return { ...v.c, t: 'Bool' } as E;
    if (v.k === 'i') { const s = this.text(v.v >>> 0); if (s) return s; if (arg) { const a = v.v >>> 0; if (a > this.img.imageBase + 0x1000 && (this.img.isMapped(a) || !!this.img.sectionOf(a) && this.writable(a))) { const q = this.P.procs.get(this.P.target(a)) ?? this.P.procs.get(a); return q ? W(`AddressOf ${q.name}`) : { k: 'adr', e: this.global(a, '') }; } } return v; }
    if (v.k === 'bin' && (v.op === '+' || v.op === '-')) { const l = this.lv(v, 4, true); if (l) return { k: 'adr', e: l }; }
    return v;
  }
  text(a: number): E | undefined {
    const { img } = this;
    if (a < img.imageBase + 0x1000 || !img.isMapped(a) || !img.isMapped(a - 4) || a & 3) return undefined;
    const sec = img.sectionOf(a); if (sec && sec.characteristics & 0x80000000) return undefined; // texts stand where nothing can write
    const n = img.u32(a - 4);
    if (n > 0x20000 || n & 1 || !img.isMapped(a + n) || img.u16(a + n) !== 0) return undefined;
    let s = '';
    for (let k = 0; k < n; k += 2) s += String.fromCharCode(img.u16(a + k));
    if (n && !/[\x20-\x7e\u00a0-\uffff\t\r\n]/.test(s) && n > 8) return undefined;
    if (!n && !this.zeroText(a)) return undefined;
    return STR(s);
  }
  private zeroText(a: number): boolean { return this.img.u32(a) === 0 || (this.img.u32(a) & 0xffff) === 0; }

  addr(o: Operand): X {
    if (!o.base && !o.idx) return I((o.disp ?? 0) | 0);
    let v: X | undefined;
    const add = (a: X | undefined, b: X, c = 1): X => { if (c !== 1) b = this.mul(this.num(b), c); if (!a) return b; if (a.k === 'sp' && b.k === 'i') return { k: 'sp', x: a.x + b.v }; if (b.k === 'sp' && a.k === 'i') return { k: 'sp', x: b.x + a.v }; if (a.k === 'i' && b.k === 'i') return I((a.v + b.v) | 0); return sum(this.num(a), this.num(b)); };
    if (o.base) { const r = R32[o.base]; v = r === 'esp' ? { k: 'sp', x: this.esp } : r === 'ebp' && this.ebp ? { k: 'sp', x: 0 } : this.reg(r); }
    if (o.idx) v = add(v, this.reg(R32[o.idx]), o.sc ?? 1);
    if (o.disp) v = add(v, I(o.disp));
    return v!;
  }
  get ebp(): boolean { return this.f.framed; }
  num(v: X): E { return v.k === 'sp' ? { k: 'adr', e: this.place(v.x) } : v.k === 'b1' || v.k === 'imp' || v.k === 'fsw' || v.k === 'hr' ? this.plain(v) : v; }
  mul(e: E, c: number): E { return e.k === 'i' ? I(Math.imul(e.v, c)) : { k: 'bin', op: '*', l: e, r: I(c), t: 'I4' }; }

  /** The storage at an address. `quiet`: only say so when it surely is an address. */
  lv(a: X, sz: number, quiet = false, t: Ty = ''): E | undefined {
    if (a.k === 'sp') return this.slot(a.x, t);
    if (a.k === 'i') return quiet ? undefined : this.global(a.v >>> 0, t);
    if (a.k === 'imp' || a.k === 'fsw' || a.k === 'b1' || a.k === 'hr') return this.bad(`an address at ${hex(this.va)} is not understood`);
    const el = this.element(a, sz, t);
    if (el) return el;
    const { b, c } = split(a);
    if (b) {
      if (b.k === 'adr') return this.at(b, c, t);
      const q = b as E & { ptr?: E };
      if (quiet && !(b.k === 'var' && b.slot === 8)) return undefined;
      if (b.k === 'var' && b.slot !== undefined && b.slot > 8 && b.slot < 4000 && c === 0 && !this.isValueArg(b.slot)) { this.byref.add(b.slot); return { ...b, t: t || b.t }; }
      void q;
      return this.at(b, c, t);
    }
    if (quiet) return undefined;
    if (process.env.DBG) console.log('ADDR', hex(this.va), show(a));
    return this.bad(`an address at ${hex(this.va)} is not understood`);
  }
  private isValueArg(s: number): boolean { return !!this.proc.args && !this.byref.has(s); }

  /** An element of an array: data pointer + (index - lower bound) * size. */
  element(a: E, sz: number, t: Ty): E | undefined {
    const ts = terms(a);
    if (!ts) return undefined;
    const isPart = (e: E, off: number) => (e as Fact).org?.[1] === off ? (e as Fact).org![0] : e.k === 'fld' && e.n === `f_${hex(off)}` && e.o.k !== 'ix' ? real(e.o) : e.k === 'var' && e.slot !== undefined && e.slot < 0 && this.arrays.has(e.slot - off) ? { k: 'var', n: `var_${hex(-(e.slot - off))}`, slot: e.slot - off } as E : undefined;
    let d: E | undefined; const rest: Term[] = [];
    const many = ts.t.filter(q => q.f.length).length > 1;
    // of several plain parts, the data pointer is the one read from a description of an array
    const plainParts = ts.t.filter(q => q.c === 1 && q.f.length === 1 && (q.f[0] as Fact).pv), chosen = plainParts.find(q => (q.f[0] as Fact).sure) ?? (plainParts.length === 1 ? plainParts[0] : plainParts.find(q => !this.isIndex(q.f[0])));
    for (const q of ts.t) { const D = !d && many && q === chosen ? (q.f[0] as Fact).pv : !d && q.c === 1 && q.f.length === 1 ? isPart(q.f[0], 0xc) : undefined; if (D) d = D; else rest.push(q); }
    if (!d) return undefined;
    const fixed = this.shapeOf(d);
    if (fixed) return this.fixedElement(d, fixed, rest, ts.k, t);
    const name = show(d), same = (e: E, off: number) => { const D = isPart(e, off); return !!D && show(D) === name; };
    // split by the lengths of the lower dimensions
    const dim = new Map<number, Term[]>();
    for (const q of rest) { let k = 0; const f = [...q.f]; for (let i = f.length - 1; i >= 0; i--) for (let z = 1; z < 8; z++) if (same(f[i], 0x10 + 8 * z)) { f.splice(i, 1); k++; break; } (dim.get(k) ?? dim.set(k, []).get(k)!).push({ c: q.c, f }); }
    const sizes = rest.filter(q => q.f.length).map(q => Math.abs(q.c));
    const g0 = sizes.length ? gcd(sizes) : sz || 4, known = this.elem(d), size = known || (g0 < (sz || 1) ? sz : g0);
    const ix: E[] = []; let field = ((ts.k % size) + size) % size;
    const n = Math.max(0, ...dim.keys()) + 1;
    for (let k = n - 1; k >= 0; k--) {
      let e: E | undefined, lows = 0;
      for (const q of dim.get(k) ?? []) {
        if (q.f.length === 1 && q.c < 0 && [0x14, 0x1c, 0x24, 0x2c].some(o => same(q.f[0], o) || (q.f[0] as Fact).org?.[1] === o || q.f[0].k === 'fld' && q.f[0].n === `f_${hex(o)}` && q.f[0].o.k === 'var')) { lows++; continue; }
        let c = q.c / size, v: E = q.f.length ? q.f.reduce((x, y) => BIN('*', x, y, 'I4')) : I(1);
        if (c % 1) { v = BIN('\\', Math.abs(q.c) === 1 ? v : BIN('*', v, I(Math.abs(q.c)), 'I4'), I(size), 'I4'); c = Math.sign(c); }
        if (Math.abs(c) !== 1) v = BIN('*', v, I(Math.abs(c)), 'I4');
        e = !e ? (c < 0 ? { k: 'un', op: '-', e: v } : v) : BIN(c < 0 ? '-' : '+', e, v, 'I4');
      }
      if (k === 0) { const c = Math.floor(ts.k / size); const lb = this.lbounds.get(name) ?? 0; const z = c + (lows ? 0 : lb); if (z || !e) e = !e ? I(z) : BIN(z < 0 ? '-' : '+', e, I(Math.abs(z)), 'I4'); }
      // no lower bound was taken off where this can see it: what stands here is a position, and the index is that much further on
      if (!lows && !this.lbounds.has(name)) { const o = 0x14 + 8 * (n - 1 - k), lb = { k: 'fld', o: this.val(d), n: `f_${hex(o)}`, t: 'I4', org: [d, o] } as E; e = !e || e.k === 'i' && !e.v ? lb : BIN('+', e, lb, 'I4'); }
      ix.push(e ?? I(0));
    }
    const arr = this.val(d), el: E = { k: 'ix', a: arr, i: ix.reverse(), t };
    if (field || !this.simple(d) && this.recs.has(show(arr))) { if (!this.simple(d)) this.recs.add(show(arr)); return { k: 'fld', o: el, n: `f_${hex(field)}`, t }; }
    field = 0; return el;
  }
  /** The shape of an array of fixed size. */
  private shapeOf(d: E): Shape | undefined {
    const z = (d.k === 'adr' ? d.e : d) as E & { me?: number; ga?: number; slot?: number };
    if (z.k !== 'var') return undefined;
    return z.me !== undefined ? this.own?.fixed.get(z.me) : z.ga !== undefined ? this.P.fixedAt.get(z.ga) : z.slot !== undefined ? this.shapes.get(z.slot) : undefined;
  }
  shapes = new Map<number, Shape>();
  /** The compiler has folded all indexes into one sum; the shape of the array says which part belongs to which index. */
  private fixedElement(d: E, q: Shape, rest: Term[], k: number, t: Ty): E | undefined {
    const S = q.size, step = [1]; for (const x of q.dims) step.push(step[step.length - 1] * x.n);
    const nd = q.dims.length, ix: (E | undefined)[] = q.dims.map(() => undefined), wide = (n: number) => ((n % S) + S) % S;
    for (const x of rest) {
      let c = x.c / S, v: E = x.f.length ? x.f.reduce((a, b) => BIN('*', a, b, 'I4')) : I(1);
      if (c % 1) { if (nd > 1) return undefined; v = BIN('\\', Math.abs(x.c) === 1 ? v : BIN('*', v, I(Math.abs(x.c)), 'I4'), I(S), 'I4'); c = Math.sign(c); }
      let j = nd - 1; while (j > 0 && c % step[j]) j--;
      c /= step[j]; if (Math.abs(c) !== 1) v = BIN('*', v, I(Math.abs(c)), 'I4');
      const o = ix[j]; ix[j] = !o ? (c < 0 ? { k: 'un', op: '-', e: v } : v) : BIN(c < 0 ? '-' : '+', o, v, 'I4');
    }
    const field = wide(k);
    // the constant part: the lower bounds and whatever number was added to an index
    let left = (k - field) / S + q.dims.reduce((a, x, j) => a + x.lb * step[j], 0);
    const add = q.dims.map((x, j) => {
      if (j === nd - 1) return left;
      let c = ((left % x.n) + x.n) % x.n;
      if (ix[j]) { if (c > x.n / 2) c -= x.n; } else if (c < x.lb) c += Math.ceil((x.lb - c) / x.n) * x.n;
      left = (left - c) / x.n; return c;
    });
    const i = ix.map((e, j) => (!e ? I(add[j]) : add[j] ? BIN(add[j] < 0 ? '-' : '+', e, I(Math.abs(add[j])), 'I4') : e));
    const arr = this.val(d), el: E = { k: 'ix', a: arr, i, t };
    if (field || !q.vt && this.recs.has(show(arr))) { if (!q.vt) this.recs.add(show(arr)); return { k: 'fld', o: el, n: `f_${hex(field)}`, t }; }
    return el;
  }
  /** A variable that is counted with somewhere in the routine is an index, not a pointer. */
  private isIndex(e: E): boolean { return e.t === 'I2' || e.t === 'UI1' || e.k === 'var' && (e as { me?: number }).me !== undefined && !!this.own?.vars.has((e as { me: number }).me); }
  /** The size of one element, when a ReDim, a fixed declaration or the argument list says it. */
  private elem(d: E): number {
    const a = d.k === 'adr' ? d.e : d, n = show(a), local = a.k === 'var' && a.slot !== undefined;
    const p = a.k === 'var' && a.slot !== undefined && a.slot >= 8 ? this.proc.args?.find(x => x.n === a.n && x.ary) : undefined;
    if (p && TY[p.t]) return BYTES[TY[p.t]] ?? 0;
    return this.w.sizes.get((local ? this.proc.key + ':' : '') + n) ?? 0;
  }
  private simple(d: E): boolean { const a = d.k === 'adr' ? d.e : d; return a.k === 'var' && (a.slot !== undefined && a.slot >= 8 && !!TY[this.proc.args?.find(x => x.n === a.n && x.ary)?.t ?? ''] || this.w.scalar.has((a.slot !== undefined ? this.proc.key + ':' : '') + show(a))); }
  private learn(d: E, n: number, scalar = false) { if (scalar) { const a = d.k === 'adr' ? d.e : d; this.w.scalar.add((a.k === 'var' && a.slot !== undefined ? this.proc.key + ':' : '') + show(a)); } const a = d.k === 'adr' ? d.e : d; if (n > 0 && n < 0x10000) this.w.sizes.set((a.k === 'var' && a.slot !== undefined ? this.proc.key + ':' : '') + show(a), n); }
  arrays = new Set<number>(); lbounds = new Map<string, number>();

  /** Does a number written to the frame in an earlier block still stand there? Not if a routine was given the address. */
  private stays(x: number, v: number, b: NB): boolean {
    const near = (o: number) => { const q = b.slots.get(o); return q?.k === 'i' ? q.v | 0 : undefined; };
    if (v === (0x80020004 | 0) || v === 10 && near(x + 8) === (0x80020004 | 0)) return true; // an argument left out: no one writes to it
    for (let k = 0; k < 16; k += 4) if (this.lent.has(x - k)) return false;
    return true;
  }
  lent = new Set<number>(); autos = new Set<number>();
  /** What the frame is known to hold: constants stored in this block, or on every way into it. */
  tabSlot = new Map<number, Fact>(); fr = new Map<number, E>(); taken = new Set<number>();
  load(o: Operand, t: Ty): X {
    const sz = o.sz || 4;
    if (o.seg === 'fs') return I(0);
    const a = this.addr(o);
    if (a.k === 'sp') {
      if (a.x < 0 && this.f.reserved && a.x >= this.f.reserved) return this.stk.get(a.x) ?? I(0);
      const v = this.stk.get(a.x);
      if (v && (a.x < this.low || v.k === 'imp' || v.k === 'sp')) return v;
      if (a.x === 8 && this.isObj) return this.slot(8);
      if (a.x >= 8 && sz === 4 && this.byref.has(a.x) && !(a.x === 8 && this.isObj)) return { k: 'adr', e: this.slot(a.x) };
      const c = this.autos.has(a.x) ? undefined : this.fr.get(a.x); if (c && sz === 4 && a.x < 0) return c; // an object declared As New is never the nothing it starts as
      if (this.hiddenRet && a.x === this.hiddenRet) return { k: 'adr', e: { k: 'var', n: this.proc.name, t: '' } };
      const q = sz === 4 ? this.tabSlot.get(a.x) : undefined;
      const w = this.slot(a.x, sz === 4 ? '' : t); return q ? { ...w, ...q } as E : a.x < 0 && sz === 4 && this.arrays.has(a.x - 0xc) ? { ...w, pv: this.slot(a.x - 0xc), sure: true } as E : w;
    }
    if (a.k === 'i') {
      const n = this.img.importsByIat.has(a.v >>> 0) ? this.P.importAt(a.v >>> 0) : undefined;
      if (n) return { k: 'imp', n };
      if ((t === 'R4' || t === 'R8') && !this.writable(a.v >>> 0)) return t === 'R4' ? F(this.img.f32(a.v >>> 0), 'R4') : F(this.img.f64(a.v >>> 0), 'R8');
    }
    const e = this.lv(a, sz, false, sz === 4 && t === 'I4' ? '' : t)!;
    const { b, c } = a.k === 'i' ? { b: undefined, c: 1 } : split(a as E);
    if (b && c === 0 && sz === 4 && e.k !== 'bad') (e as Fact).ptr = b.k === 'adr' ? b.e : b; // it may turn out to be the table of an object
    if (sz === 4 && e.k !== 'bad') { const z = e as E & { me?: number; ga?: number }; const head = e.k === 'fld' && e.n === 'f_C' && e.o.k !== 'ix'; if (head) (e as Fact).sure = true; if (e.k === 'fld' && e.o.k !== 'ix' && /^f_(1[048C]|2[048C]|3[048C])$/.test(e.n)) (e as Fact).org = [real(e.o), parseInt(e.n.slice(2), 16)]; const D = head ? real((e as Extract<E, { k: 'fld' }>).o) : z.me !== undefined && this.own?.fixed.has(z.me - 0xc) ? this.mine(z.me - 0xc, '') : z.ga !== undefined && this.P.fixedAt.has(z.ga - 0xc) ? this.global(z.ga - 0xc, '') : undefined; if (D && e.k === 'var') (e as Fact).sure = true; if (D) (e as Fact).pv = D; }
    return e;
  }
  writable(a: number): boolean { const s = this.img.sectionOf(a); return !s || !!(s.characteristics & 0x80000000); }

  val(e: E | undefined): E { return super.val(e); }
  /** The storage a helper routine writes to: the address may wait in a register. */
  arg(e: E): E { return super.arg(this.boxed(e)); }
  into(e: E, t: Ty): E { if (e.k === 'i' && this.img.inImage(e.v) && this.writable(e.v >>> 0)) return this.global(e.v >>> 0, t); return e.k === 'var' && (e.slot === 4000 || e.slot !== undefined && e.slot > 9000) ? this.at(e, 0, t) : this.val(e); }
  at(p: E | undefined, off: number, t: Ty): E {
    // a few bytes further on from an element of plain values: another element
    if (p?.k === 'adr' && p.e.k === 'ix' && this.simple(p.e.a)) { const n = this.elem(p.e.a); if (n && off % n === 0) return { ...p.e, i: [off ? sum(p.e.i[0], I(off / n)) : p.e.i[0], ...p.e.i.slice(1)], t }; }
    // in a standard module the first argument stands where the object of a form would
    if (p?.k === 'var' && p.slot === 8 && !this.isObj) return { k: 'fld', o: p, n: `f_${hex(off)}`, t };
    const r = super.at(p, off, t), c = p?.k === 'adr' && !off ? (p.e as { cls?: string }).cls : undefined;
    return c && r.k === 'fld' && r.n === 'f_0' ? { ...r, cls: c } as E : r;
  }
  get(o: Operand, t?: Ty): X {
    if (o.t === 'i') return I(o.sz === 4 ? o.v! | 0 : o.sz === 2 ? (o.v! << 16) >> 16 : (o.v! << 24) >> 24, o.sz === 4 ? 'I4' : o.sz === 2 ? 'I2' : 'UI1');
    if (o.t === 'm') return this.load(o, t ?? (o.sz === 1 ? 'UI1' : o.sz === 2 ? 'I2' : 'I4'));
    const r = R32[o.r!];
    if (r === 'esp') return { k: 'sp', x: this.esp };
    if (r === 'ebp' && this.ebp) return { k: 'sp', x: 0 };
    return this.reg(r);
  }

  /** Before storage is written: values still waiting that read it are put aside. */
  guard(d: E | undefined) {
    if (d?.k === 'var' && d.slot !== undefined) this.fr.delete(d.slot); else if (d && d.k !== 'mem') { const r = root(d); if (r) for (const x of [...this.fr.keys()]) if (`var_${hex(-x)}` === r) this.fr.delete(x); }
    if (d) for (const [x, q] of [...this.tabSlot]) if (q.ptr && some(q.ptr, y => clash(y, d)) || q.pv && some(q.pv, y => moves(y, d)) || q.org && some(q.org[0], y => moves(y, d)) || q.as && some(q.as, y => moves(y, d))) this.tabSlot.delete(x);
    if (d) for (const r of REGS) { const v = this.regs[r] as Fact | undefined; if (v?.ptr && some(v.ptr, x => clash(x, d))) delete v.ptr; if (v?.pv && some(v.pv, x => moves(x, d))) delete v.pv; if (v?.org && some(v.org[0], x => moves(x, d))) delete v.org; if (v?.as && some(v.as, x => moves(x, d))) delete v.as; }
    const hits = (e: E): boolean => !d ? some(e, x => x.k === 'fld' || x.k === 'ix' || x.k === 'var' && x.slot === undefined || x.k === 'var' && x.slot! > 8 && x.slot! < 4000 && this.byref.has(x.slot!)) : some(e, x => clash(x, d));
    const done = new Map<string, E>();
    const keep = (v: X | undefined): X | undefined => {
      if (!v || v.k === 'sp' || v.k === 'imp' || v.k === 'fsw' || v.k === 'hr') return v;
      const e = v.k === 'b1' ? v.c : v;
      if (e.k === 'i' || e.k === 'f' || e.k === 's' || e.k === 'w' || !hits(e.k === 'adr' ? { k: 'w', v: '' } : e)) return v;
      if (isHalf(e)) return { ...e, a: [keep(e.a[0]) as E] };
      const k = show(e) + (e.t ?? ''); let t = done.get(k);
      const fact = facts(v);
      if (!t) { t = { ...this.tmp(e.t), cls: (e as { cls?: string }).cls } as E; done.set(k, t); this.out.push({ k: 'set', d: t, e, va: this.va }); }
      if (e.k === 'bin' && some(e, x => !!(x as Fact).org)) fact.exp = e; // part of the way to an element of an array
      return v.k === 'b1' ? { k: 'b1', c: t } : { ...t, ...fact } as E;
    };
    for (const r of REGS) if (this.regs[r]) this.regs[r] = keep(this.regs[r]);
    for (const [x, v] of this.stk) if (x < this.low) this.stk.set(x, keep(v)!);
    this.fp = this.fp.map(e => keep(e) as E);
    if (this.fl.k === 'cmp' || this.fl.k === 'test') this.fl = { ...this.fl, a: keep(this.fl.a) as E, b: keep(this.fl.b) as E }; else if (this.fl.k === 'fp') this.fl = { ...this.fl, a: keep(this.fl.a) as E, b: keep(this.fl.b) as E };
  }
  set(d: E, e: E, x: Partial<Extract<S, { k: 'set' }>> = {}) {
    if (d.k === 'bad') this.bad(d.why);
    e = this.val(e);
    this.guard(d);
    if (d.k === 'var' && d.slot !== undefined && e.t && d.slot < 5000 && !this.types.get(d.slot)) this.types.set(d.slot, e.t);
    this.out.push({ k: 'set', d, e, va: this.va, ...x });
    // whoever still holds the value now reads the variable
    if (e.k !== 'i' && e.k !== 'f' && e.k !== 's' && e.k !== 'w' && e.k !== 'var') { const k = show(e); for (const r of REGS) { const v = this.regs[r]; if (v && v.k !== 'sp' && v.k !== 'imp' && v.k !== 'fsw' && v.k !== 'hr' && v.k !== 'b1') { if (isHalf(v) && show(v.a[0]) === k) this.regs[r] = { ...v, a: [{ ...d, t: 'Cy' } as E] }; else if (v.k === e.k && show(v) === k) this.regs[r] = { ...d, t: e.t || d.t } as E; } } }
  }
  store(o: Operand, v: X, t: Ty, entry: boolean) {
    if (o.seg === 'fs') return;
    const a = this.addr(o), sz = o.sz || 4;
    if (a.k === 'sp') {
      if (a.x < 0 && this.f.reserved && a.x >= this.f.reserved) { if (a.x === -4 && v.k === 'i' && this.f.reserved <= -0x18) this.out.push({ k: 'line', va: this.va }); this.stk.set(a.x, v); return; }
      if (a.x < this.low || v.k === 'imp') { this.stk.set(a.x, v); if (sz === 8) this.stk.delete(a.x + 4); return; }
      if (v.k === 'sp' || v.k === 'adr') { const w = this.plain(v, true); this.ptrs_.set(a.x, w); if (v.k === 'sp') { this.stk.set(a.x, v); this.fr.delete(a.x); return; } } else this.ptrs_.delete(a.x);
      if (a.x === 8 && this.isObj) return;
      if (entry && v.k === 'i' && v.v === 0 && !this.out.some(s => s.k !== 'line')) return; // variables start at zero anyway
    }
    let e = this.plain(v, true);
    if (isHalf(e)) { this.halfs.push([show(e.a[0]), e.f === '@lo']); if (e.f === '@hi') return; e = e.a[0]; t = 'Cy'; }
    if (sz === 1 && e.k === 'i' && e.v < 0) e = I(e.v & 255, 'UI1');
    const d = this.lv(a, sz, false, t && !(sz === 4 && t === 'I4') ? t : e.t === 'Obj' || e.t === 'Str' || e.t === 'R4' ? e.t : '')!;
    if (d.k === 'var' && d.n === this.proc.name && d.slot === undefined) { this.retStore(e, a, sz); return; }
    if (d.k === 'fld' && d.o.k === 'var' && d.o.n === this.proc.name && d.o.slot === undefined) return this.retPart(e, parseInt(d.n.slice(2), 16), sz);
    if (sz === 4 && e.k === 'i' && this.halves(d, e.v | 0)) { if (a.k === 'sp') { this.fr.delete(a.x); this.tabSlot.delete(a.x); } return; }
    this.set(d, d.t === 'R4' ? this.as(e, 'R4') : e, { obj: e.t === 'Obj' });
    if (a.k === 'sp') { const f = facts(v); if (!none(f) && sz === 4) this.tabSlot.set(a.x, f); else this.tabSlot.delete(a.x); }
    if (a.k === 'sp' && sz === 4 && (e as { cls?: string }).cls && e.t === 'Obj') this.classes.set(a.x, (e as { cls: string }).cls);
    if (a.k === 'sp' && a.x < 0) { if (e.k === 'i' && sz === 4) this.fr.set(a.x, e); else this.fr.delete(a.x); }
  }
  /** Where storage begins, as a name and an offset. */
  private spot(d: E): [string, number] | undefined {
    const z = d as E & { me?: number; ga?: number };
    if (d.k === 'var') return d.slot !== undefined ? (d.slot < 4000 ? ['frame', d.slot] : undefined) : z.me !== undefined ? ['me', z.me] : z.ga !== undefined ? ['', z.ga] : undefined;
    if (d.k === 'fld' && /^f_/.test(d.n)) return [show(d.o), parseInt(d.n.slice(2), 16) | 0];
    return d.k === 'ix' ? [show(d), 0] : undefined;
  }
  /** Two halves of a Double constant, written one after the other, are one number. */
  private halves(d: E, v: number): boolean {
    const at = this.spot(d); if (!at) return false;
    const big = (h: number) => { const x = (h >>> 20) & 0x7ff; return x > 0x3c0 && x < 0x440; }; // about 1E-19 to 1E+19
    for (let k = this.out.length - 1, n = 0; k >= 0 && n < 14; k--, n++) {
      const s = this.out[k]; if (s.k !== 'set' || s.e.k !== 'i' && s.e.k !== 'f') { if (s.k === 'line') continue; break; }
      if (s.e.k !== 'i' || s.dbl) continue;
      const o = this.spot(s.d); if (!o || o[0] !== at[0] || Math.abs(o[1] - at[1]) !== 4) continue;
      const lowFirst = o[1] < at[1], hi = lowFirst ? v : s.e.v | 0, lo = lowFirst ? s.e.v | 0 : v;
      if (!big(hi) || lo && lo > -65536 && lo < 65536) continue; // two ordinary numbers next to each other
      const w = new DataView(new ArrayBuffer(8)); w.setInt32(0, lo, true); w.setInt32(4, hi, true);
      const at0 = lowFirst ? s.d : d; if (at0.k === 'var' && at0.slot !== undefined) this.types.set(at0.slot, 'R8');
      if (at0.k === 'var' && at0.slot !== undefined) { this.fr.delete(at0.slot); this.fr.delete(at0.slot + 4); }
      this.out[k] = { ...s, d: { ...at0, t: 'R8' } as E, e: F(w.getFloat64(0, true), 'R8'), dbl: true } as S;
      return true;
    }
    return false;
  }
  /** A result of more than four bytes is handed over in pieces. */
  private retPart(e: E, off: number, sz: number) {
    if (off && e.k === 'var' && e.slot !== undefined && e.slot < 0) { const w = this.out.find(s => s.k === 'set' && s.d.k === 'var' && s.d.n === this.proc.name && s.e.k === 'var' && s.e.slot === (e.slot as number) - off) as Extract<S, { k: 'set' }> | undefined; if (w || off === 4) { if (off === 12 && w) w.e = { ...w.e, t: 'Var' } as E; return; } }
    if (e.k === 'i' && e.v === 0 && !this.out.some(s => s.k !== 'line')) return;
    if (!off) return this.retStore(e, I(0), sz);
    if (e.k === 'i' && off === 4) return;
    this.set({ k: 'fld', o: { k: 'var', n: this.proc.name }, n: `f_${hex(off)}` }, e);
  }
  private retStore(e: E, a: X, sz: number) { if (e.k === 'var' && e.slot !== undefined && e.slot < 0 && e.slot > -4000 && !this.byref.has(e.slot)) this.w.result.set(this.proc.key, e.slot); void a; void sz; this.isFunc = true; if (e.t && !this.types.get(-9999)) this.types.set(-9999, e.t); this.set({ k: 'var', n: this.proc.name, t: e.t }, e, { obj: e.t === 'Obj' }); }
  put(o: Operand, v: X | undefined) {
    const r = R32[o.r!]; if (!r) return;
    if (r === 'esp') { if (v?.k === 'sp') this.esp = v.x; else this.bad(`the stack is changed in an unknown way at ${hex(this.va)}`); if (this.esp > this.low) this.low = this.esp; return; }
    if (r === 'ebp' && this.ebp) return;
    this.gone.delete(r);
    if (o.r!.length === 2 && 'ah bh ch dh'.includes(o.r!) && v) { this.regs[r] = this.bad(`half a register is written at ${hex(this.va)}`); return; }
    this.regs[r] = v;
  }

  // ---- arguments ------------------------------------------------------------------------------------------

  private top(): X | undefined { const v = this.stk.get(this.argp); return v; }
  pop(): E { const v = this.top(); this.stk.delete(this.argp); this.argp += 4; return v ? this.plain(v, true) : this.bad(`an argument of the call at ${hex(this.va)} is missing`); }
  popVar(): E { return this.variant(this.raw()); }
  raw(): X { const v = this.top(); this.stk.delete(this.argp); this.argp += 4; return v ?? this.bad(`an argument of the call at ${hex(this.va)} is missing`); }
  take(bytes: number): E[] {
    if (bytes === 8) { const a = this.top(), hi = this.stk.get(this.argp + 4); this.stk.delete(this.argp); this.stk.delete(this.argp + 4); this.argp += 8; return [this.pair(a, hi)]; }
    if (bytes === 16) { const at = this.argp; this.argp += 16; const v = this.variant({ k: 'sp', x: at }); for (let k = 0; k < 16; k += 4) this.stk.delete(at + k); return [v]; }
    const r: E[] = []; for (let k = 0; k < bytes; k += 4) r.push(this.pop()); return r;
  }
  /** Two halves of an eight-byte number. */
  pair(a: X | undefined, hi: X | undefined): E {
    if (!a) return this.bad(`an argument of the call at ${hex(this.va)} is missing`);
    if (a.k === 'i' && hi?.k === 'i') { const d = new DataView(new ArrayBuffer(8)); d.setInt32(0, a.v, true); d.setInt32(4, hi.v, true); const c = Number(d.getBigInt64(0, true)) / 10000, f = d.getFloat64(0, true), m = Math.abs(f); return Math.abs(c) > 1e11 && m > 1e-250 && m < 1e250 ? F(f, 'R8') : F(c, 'Cy'); }
    const e = this.plain(a);
    if (isHalf(e)) return e.f === '@lo' ? e.a[0] : this.bad(`the halves of a number at ${hex(this.va)} are the wrong way round`);
    if (!hi) return e; // written in one piece
    return e.k === 'var' && e.slot !== undefined ? { ...e, t: this.types.get(e.slot) === 'Cy' ? 'Cy' : e.t === 'Cy' ? 'Cy' : 'R8' } : { ...e, t: e.t || 'R8' } as E;
  }

  /** The value of a Variant that the code has put together at an address: a type word and a value. */
  variant(p: X): E {
    if (p.k !== 'sp') { const e = this.val(this.plain(p, true)); return e.k === 'fld' && e.n === 'f_0' ? e.o : e; }
    const x = p.x;
    if (x < this.low && x >= this.esp - 64 && this.stk.has(x)) {
      const t = this.stk.get(x)!, v = this.stk.get(x + 8);
      if (t.k === 'i') return this.typed(t.v, v, this.stk.get(x + 12));
      const e = this.plain(t);
      if (e.k === 'var' && e.slot !== undefined && e.slot < 4000) return e.slot >= 8 ? { ...e, t: 'Var' } : this.variant({ k: 'sp', x: e.slot });
      if (e.k === 'fld' && e.n === 'f_0') return { ...e.o, t: 'Var' } as E;
      return { ...e, t: 'Var' } as E;
    }
    const vt = this.fr.get(x);
    if (!vt || vt.k !== 'i') return this.whole(x);
    for (let k = 0; k < 16; k += 4) this.outs.add(x + k);
    const t = vt.v & 0xffff, c = this.fr.get(x + 8), h = this.fr.get(x + 12);
    if (t < 2 || t === 10 && !c && !this.stores.get(x + 8)) return this.typed(vt.v, c, h);
    // the value is read where the Variant is used, so it is the one in the slot now
    return this.typed(vt.v, c ?? this.slotOf(x + 8), h);
  }
  private slotOf(x: number): E { for (let k = this.out.length - 1; k >= 0; k--) { const s = this.out[k]; if (s.k === 'set' && s.d.k === 'var' && s.d.slot === x) return { ...s.d, t: s.e.t || s.d.t } as E; } return this.slot(x); }
  whole(x: number): E { if (x >= 0) this.types.set(x, 'Var'); return { ...this.slot(x, 'Var'), t: 'Var' } as E; }
  private typed(vt: number, v: X | undefined, hi: X | undefined): E {
    const t = vt & 0xffff;
    if (t === 0) return W('Empty'); if (t === 1) return W('Null');
    if (t === 10) return !v || v.k === 'i' && (v.v >>> 0) === 0x80020004 ? { k: 'miss' } : CALL('CVErr', [this.plain(v)], 'Var');
    if (!v) return this.bad(`a Variant at ${hex(this.va)} was put together somewhere else`);
    if (t & 0x4000) { if (v.k === 'var' && v.slot !== undefined) { const w = this.ptrs_.get(v.slot); if (w) return w; } const e = this.plain(v, true); return e; }
    const e = this.plain(v);
    if (t === 11) return e.k === 'i' ? { ...e, t: 'Bool' } : { ...e, t: 'Bool' } as E;
    if (t === 5 || t === 7 || t === 6) return v.k === 'i' && hi?.k === 'i' ? { ...this.pair(v, hi), ...(t === 6 ? {} : {}) } : { ...e, t: t === 5 ? 'R8' : t === 6 ? 'Cy' : 'Date' } as E;
    if (t === 8 && v.k === 'i' && v.v === 0) return W('vbNullString');
    if (t === 4 && v.k === 'i') { const d = new DataView(new ArrayBuffer(4)); d.setInt32(0, v.v, true); return F(d.getFloat32(0, true), 'R4'); }
    return { ...e, t: ({ 2: 'I2', 3: 'I4', 4: 'R4', 8: 'Str', 9: 'Obj', 13: 'Obj', 17: 'UI1' } as Record<number, Ty>)[t] ?? 'Var' } as E;
  }

  // ---- instructions -------------------------------------------------------------------------------------------

  private step(i: Insn, entry: boolean) {
    const mn = i.mn, [p, q] = i.ops;
    if (i.pfx === 'rep' || i.pfx === 'repne') return void this.string(i);
    switch (mn) {
      case 'nop': case 'wait': case 'fnclex': case 'jmp': case 'int3': case 'fninit': case 'cld': case 'fldcw': case 'fnstcw': return;
      case 'push': { if (p.t === 'r' && !this.regs[R32[p.r!]] && this.gone.has(R32[p.r!])) { this.esp -= 4; this.stk.delete(this.esp); return; } // only makes room
        const v = p.t === 'r' && !this.regs[R32[p.r!]] && ['ebx', 'esi', 'edi', 'ebp', 'ecx', 'eax'].includes(R32[p.r!]) && this.saving(i, entry) ? undefined : this.get(p); this.esp -= 4; if (v) this.stk.set(this.esp, v); if (!v) this.low = this.esp; return; }
      case 'pop': { const v = this.stk.get(this.esp); this.esp += 4; if (this.esp > this.low) { this.low = this.esp; if (p.t === 'r' && ['ebx', 'esi', 'edi', 'ebp'].includes(R32[p.r!])) return; } if (p.t === 'r') this.put(p, v ?? undefined); return; }
      case 'leave': this.esp = 4; this.low = 4; return;
      case 'ret': return;
      case 'mov': {
        if (p.t === 'r') { if (this.ebp && R32[p.r!] === 'ebp' && q.t === 'r' && R32[q.r!] === 'esp') { this.low = this.esp; return; } const v = this.get(q); this.put(p, p.sz < 4 ? this.part(p, v) : v); if (R32[p.r!] === 'esp') this.low = this.esp; return; }
        if (q.t === 'r' && R32[q.r!] === 'esp') { const a = this.addr(p); if (a.k === 'sp' && a.x < 0 && this.f.reserved) return; }
        return this.store(p, this.get(q), p.sz === 2 ? 'I2' : p.sz === 1 ? 'UI1' : 'I4', entry);
      }
      case 'movsx': case 'movzx': { const v = this.get(q); return this.put(p, v.k === 'i' && mn === 'movzx' ? I(q.sz === 1 ? v.v & 255 : v.v & 0xffff) : v); }
      case 'lea': {
        const a = this.addr(q);
        if (a.k === 'sp' || a.k === 'i') return this.put(p, a);
        const e = this.lv(a, 0, true);
        return this.put(p, e ? { k: 'adr', e } : a);
      }
      case 'xchg': { const a = this.get(p), b = this.get(q); if (p.t === 'r') this.put(p, b); if (q.t === 'r') this.put(q, a); return; }
      case 'cmp': this.fl = { k: 'cmp', a: this.cv(p, q), b: this.cv(q, p) }; return;
      case 'test': {
        const a = this.get(p);
        if (a.k === 'fsw' && q.t === 'i') { const m = p.r === 'ah' ? q.v! : q.v! >> 8; this.fl = a.a && m ? { k: 'fp', a: a.a, b: a.b!, mask: m } : { k: 'hr' }; return; }
        if (a.k === 'hr') { this.fl = { k: 'hr' }; return; }
        if (a.k === 'b1' || a.k === 'imp' || a.k === 'sp') { const b = this.get(q); this.fl = { k: 'test', a: this.num(a), b: this.num(b) }; return; }
        this.fl = { k: 'test', a: this.cv(p, q), b: this.cv(q, p) }; return;
      }
      case 'xor': case 'sub': case 'sbb': case 'add': case 'adc': case 'and': case 'or': case 'imul': case 'shl': case 'sal': case 'shr': case 'sar': return this.arith(i, entry);
      case 'inc': case 'dec': case 'neg': case 'not': return this.one(i, entry);
      case 'modp': { const a = this.num(this.get(p)); this.put(p, BIN('Mod', a, I(q.v!), p.sz === 2 ? 'I2' : 'I4')); this.fl = { k: 'res', e: this.num(this.get(p)) }; return; }
      case 'cdq': case 'cwd': this.gone.delete('edx'); this.regs.edx = { k: 'call', f: '@high', a: [this.num(this.reg('eax'))], t: 'I4' }; return;
      case 'cwde': case 'cbw': return;
      case 'idiv': case 'div': { const d = this.num(this.get(p)), a = this.num(this.reg('eax')); this.gone.delete('edx'); const t: Ty = p.sz === 2 ? 'I2' : 'I4'; this.regs.edx = BIN('Mod', a, d, t); this.regs.eax = BIN('\\', a, d, t); return; }
      case 'mul': { const d = this.num(this.get(p)), a = this.num(this.reg('eax')); this.regs.edx = { k: 'call', f: '@mulhi', a: [a, d], t: 'I4' }; this.regs.eax = BIN('*', a, d, 'I4'); this.gone.delete('edx'); return; }
      case 'sahf': { const a = this.reg('eax'); if (a.k === 'fsw' && a.a) this.fl = { k: 'fp', a: a.a, b: a.b!, mask: -1 }; else this.bad(`the test at ${hex(i.va)} is not understood`); return; }
      case 'call': return this.call(i);
      case 'setalc': break;
    }
    if (mn.startsWith('set')) { const c = this.cond(mn.slice(3)); return p.t === 'r' ? this.put(p, { k: 'b1', c }) : this.store(p, { k: 'b1', c }, 'UI1', entry); }
    if (mn[0] === 'j') return;
    if (mn[0] === 'f') return this.fpu(i, entry);
    if (mn === 'stosd' || mn === 'movsd' || mn === 'stosb' || mn === 'movsb' || mn === 'movsw' || mn === 'stosw') return void this.string(i);
    this.bad(`the instruction ${mn} at ${hex(i.va)} is not understood`);
  }
  private saving(i: Insn, entry: boolean): boolean { void i; return entry && !this.out.some(s => s.k !== 'line') || this.esp === this.low && this.need.get(this.bid)!.size === 0 && !this.cur.regs.size; }
  /** Writing the low part of a register: the rest is either zero already or never looked at. */
  private part(p: Operand, v: X): X { void p; return v; }
  /** An operand of a comparison, read in the size of the comparison. */
  private cv(o: Operand, other: Operand): E { const v = this.get(o, o.t === 'm' ? undefined : undefined); void other; return this.num(v.k === 'i' && this.text(v.v >>> 0) ? this.text(v.v >>> 0)! : v); }

  private string(i: Insn) {
    const n = i.pfx ? this.reg('ecx') : I(1), w = i.mn.endsWith('d') ? 4 : i.mn.endsWith('w') ? 2 : 1, di = this.reg('edi');
    const bytes = n.k === 'i' ? n.v * w : undefined;
    if (i.mn.startsWith('stos')) {
      const v = this.reg('eax');
      if (di.k === 'sp' && v.k === 'i' && v.v === 0) { if (this.bid !== this.f.entry || this.out.some(s => s.k !== 'line')) this.out.push({ k: 'raw', t: `$ = 0  ' ${bytes ?? '?'} bytes`, a: [this.place(di.x)], va: this.va }); }
      else this.bad(`the fill at ${hex(i.va)} is not understood`);
    } else {
      const s = this.reg('esi'), from = this.val(this.plain(s, true)), to = this.val(this.plain(di, true));
      if (bytes === undefined) this.bad(`the copy at ${hex(i.va)} is not understood`); else this.set(to, from, { word: `${bytes} bytes` });
    }
    if (i.pfx) { this.regs.ecx = I(0); this.regs.edi = this.bad2('edi'); if (i.mn.startsWith('movs')) this.regs.esi = this.bad2('esi'); } else { this.regs.edi = di.k === 'sp' ? { k: 'sp', x: di.x + w } : this.bad2('edi'); if (i.mn.startsWith('movs')) { const s = this.reg('esi'); this.regs.esi = s.k === 'sp' ? { k: 'sp', x: s.x + w } : s.k === 'i' ? I(s.v + w) : this.bad2('esi'); } }
  }
  private bad2(r: string): undefined { this.gone.add(r); return undefined; }

  private arith(i: Insn, entry: boolean) {
    const [p, q, z] = i.ops, mn = i.mn, sz = p.sz;
    const save = (v: X, fl = true) => { if (fl) this.fl = { k: 'res', e: this.num(v) }; if (p.t === 'r') this.put(p, v); else this.store(p, v, sz === 2 ? 'I2' : sz === 1 ? 'UI1' : 'I4', entry); };
    if (p.t === 'r' && q?.t === 'r' && p.r === q.r) {
      if (mn === 'xor' || mn === 'sub') return save(I(0));
      if (mn === 'sbb') { const f = this.fl; const c = f.k === 'neg' ? BIN('<>', f.e, I(0), 'Bool') : f.k === 'cmp' ? BIN('<', f.a, f.b, 'Bool') : this.bad(`the test at ${hex(i.va)} is not understood`); return save({ ...c, t: 'Bool' } as E); }
    }
    if (mn === 'and' && p.t === 'r' && R32[p.r!] === 'esp') { this.esp -= 0x1000; this.low = this.esp; return; }
    if (p.t === 'r' && R32[p.r!] === 'esp') { const v = this.get(q); if (v.k !== 'i') return void this.bad(`the stack is changed in an unknown way at ${hex(i.va)}`); const d = mn === 'add' ? v.v : mn === 'sub' ? -v.v : 0; if (d > 0) for (let x = this.esp; x < this.esp + d; x += 4) this.stk.delete(x); const fresh = d < 0 && entry && !this.out.some(s => s.k !== 'line') && this.esp === this.low; this.esp += d; if (fresh || this.esp > this.low) this.low = this.esp; while (this.marks.length && this.esp > this.marks[this.marks.length - 1]) this.marks.pop(); return; }
    if (mn === 'imul' && !q) { const d = this.num(this.get(p)), a = this.num(this.reg('eax')); this.gone.delete('edx'); this.regs.edx = d.k === 'i' ? { k: 'call', f: '@mulhi', a: [a, d], t: 'I4' } : a.k === 'i' ? { k: 'call', f: '@mulhi', a: [d, a], t: 'I4' } : { k: 'call', f: '@mulhi', a: [a, d], t: 'I4' }; this.regs.eax = BIN('*', a, d, 'I4'); return; }
    const A = z ? this.get(q) : this.get(p), B = z ? this.get(z) : this.get(q), t: Ty = sz === 2 ? 'I2' : sz === 1 ? 'UI1' : 'I4';
    // addresses
    if ((mn === 'add' || mn === 'sub') && A.k === 'sp' && B.k === 'i') return save({ k: 'sp', x: A.x + (mn === 'add' ? B.v : -B.v) });
    if (mn === 'add' && B.k === 'sp' && A.k === 'i') return save({ k: 'sp', x: B.x + A.v });
    // the object a routine belongs to carries a mark in its lowest bit
    const me = (v: X) => v.k === 'var' && v.slot === 8 && this.isObj;
    if (mn === 'and' && me(A) && B.k === 'i') return save((B.v & 1) && sz === 4 && B.v === 1 ? I(0) : A);
    const a = this.num(A), b = this.num(B);
    if (a.k === 'i' && b.k === 'i') { const x = a.v, y = b.v; const r = { add: x + y, sub: x - y, and: x & y, or: x | y, xor: x ^ y, imul: Math.imul(x, y), shl: x << y, sal: x << y, shr: x >>> y, sar: x >> y, adc: NaN, sbb: NaN }[mn as 'add']; if (Number.isNaN(r)) return save(this.bad(`${mn} at ${hex(i.va)} is not understood`)); return save(I(r | 0, t)); }
    if (b.k === 'i' && b.v === 0 && /^(add|sub|or|xor)$/.test(mn)) return save(A);
    const bool = (v: X) => v.k === 'b1' || v.t === 'Bool';
    if (/^(and|or|xor)$/.test(mn)) {
      const op = { and: 'And', or: 'Or', xor: 'Xor' }[mn as 'and'];
      if (A.k === 'b1' && B.k === 'b1') return save({ k: 'b1', c: BIN(op, A.c, B.c, 'Bool') });
      if (mn === 'or' && b.k === 'i' && b.v === -1) return save(I(-1, t));
      return save(BIN(op, a, b, bool(A) && bool(B) ? 'Bool' : t));
    }
    if (mn === 'sbb' && b.k === 'i' && b.v === -1 && this.fl.k === 'neg') return save({ k: 'b1', c: BIN('=', this.fl.e, I(0), 'Bool') });
    if (mn === 'add' || mn === 'sub') {
      // (cdq; sub eax,edx; sar eax,1) and (sign bits added before a shift) are division
      if (b.k === 'call' && b.f === '@high' && show(b.a[0]) === show(a)) return save({ k: 'call', f: '@half', a: [a], t: 'I4' });
      if (b.k === 'bin' && b.op === 'And' && b.l.k === 'call' && b.l.f === '@high' && b.r.k === 'i') return save({ k: 'call', f: '@bias', a: [a, b.r], t: 'I4' });
      if (b.k === 'call' && b.f === '@sign') return save(b.a[0]);
      if (mn === 'sub' && b.k === 'bin' && b.op === '*' && b.r.k === 'i' && a.k === 'bin' && a.op === '*' && a.r.k === 'i' && show(a.l) === show(b.l)) return save(BIN('*', a.l, I(a.r.v - b.r.v), t));
      return save(mn === 'add' ? sum(a, b, t) : sum(a, b.k === 'i' ? I(-b.v, t) : b, t, b.k !== 'i'));
    }
    if (mn === 'imul') return save(BIN('*', a, b, t));
    if (mn === 'shl' || mn === 'sal') return save(b.k === 'i' ? this.mul(a, 1 << b.v) : this.bad(`a shift at ${hex(i.va)} is not understood`));
    if (mn === 'sar' && b.k === 'i') {
      if (a.k === 'call' && a.f === '@half' && b.v === 1) return save(BIN('\\', a.a[0], I(2), 'I4'));
      if (a.k === 'call' && a.f === '@bias') return save(BIN('\\', a.a[0], I(1 << b.v), 'I4'));
      const d = this.divided(a, b.v); if (d) return save(d);
      return save({ k: 'call', f: '@sar', a: [a, b], t: 'I4' });
    }
    if (mn === 'shr' && b.k === 'i') {
      if (b.v === 31) return save({ k: 'call', f: '@sign', a: [this.divided(a, 0) ?? a], t: 'I4' }); // the sign bit, added back after a division by a constant
      const d = this.divided(a, b.v); if (d) return save(d);
      return save({ k: 'call', f: '@shr', a: [a, b], t: 'I4' });
    }
    save(this.bad(`${mn} at ${hex(i.va)} is not understood`));
  }
  /** x * M >> (32 + s) is a division by a constant. */
  private divided(a: E, s: number): E | undefined {
    if (a.k === 'bin' && a.op === '\\') return s ? undefined : a;
    let e = a, plus = false;
    if (e.k === 'bin' && e.op === '+' && e.l.k === 'call' && e.l.f === '@mulhi') { if (show(e.r) !== show(e.l.a[0])) return undefined; plus = true; e = e.l; }
    if (e.k !== 'call' || e.f !== '@mulhi' || e.a[1].k !== 'i') return undefined;
    let M = e.a[1].v; if (plus) M += 2 ** 32; const d = 2 ** (32 + s) / M, n = Math.round(d);
    if (Math.abs(n) < 2 || Math.abs(d - n) > Math.abs(n) * 1e-6) return undefined;
    return BIN('\\', e.a[0], I(n), 'I4');
  }

  private one(i: Insn, entry: boolean) {
    const [p] = i.ops, mn = i.mn, A = this.get(p), t: Ty = p.sz === 2 ? 'I2' : p.sz === 1 ? 'UI1' : 'I4';
    let v: X;
    if (A.k === 'b1') v = mn === 'neg' ? { ...A.c, t: 'Bool' } as E : mn === 'dec' ? { ...negate(A.c), t: 'Bool' } as E : this.bad(`${mn} at ${hex(i.va)} is not understood`);
    else if (A.k !== 'sp' && A.k !== 'imp' && A.k !== 'fsw' && A.k !== 'hr' && A.t === 'Bool' && A.k !== 'i') v = mn === 'inc' ? { k: 'b1', c: negate(A) } : mn === 'neg' ? { k: 'b1', c: A } : mn === 'not' ? { ...negate(A), t: 'Bool' } as E : BIN('-', A, I(1), t);
    else {
      const a = this.num(A);
      if (a.k === 'i') v = I(mn === 'inc' ? a.v + 1 : mn === 'dec' ? a.v - 1 : mn === 'neg' ? -a.v : ~a.v, t);
      else v = mn === 'inc' ? BIN('+', a, I(1, t), t) : mn === 'dec' ? BIN('-', a, I(1, t), t) : mn === 'neg' ? { k: 'un', op: '-', e: a, t } : { k: 'un', op: 'Not', e: a, t };
    }
    this.fl = mn === 'neg' ? { k: 'neg', e: this.num(A) } : { k: 'res', e: this.num(v) };
    if (p.t === 'r') this.put(p, v); else this.store(p, v, t, entry);
  }

  cond(cc: string): E {
    const f = this.fl, op = CC[cc];
    if (f.k === 'hr') return W('@ok');
    if (f.k === 'fp') {
      const a = f.a, b = f.b, m = f.mask, z = cc === 'e' || cc === 'z', nz = cc === 'ne' || cc === 'nz', np = cc === 'np' || cc === 'jnp' || cc === 'po', pp = cc === 'p' || cc === 'pe';
      const B = (o: string) => BIN(o, a, b, 'Bool');
      if (m === -1 && op) return B(op);
      if (z || nz) { const o = m === 1 || m === 5 ? '<' : m === 0x40 || m === 0x44 ? '=' : m === 0x41 || m === 0x45 ? '<=' : ''; if (o) return nz ? B(o) : B({ '<': '>=', '=': '<>', '<=': '>' }[o]!); }
      if ((np || pp) && (m === 0x44 || m === 0x40)) return np ? B('=') : B('<>');
      if ((np || pp) && (m === 5 || m === 1)) return np ? B('<') : B('>=');
      if ((np || pp) && m === 0x41) return np ? B('<=') : B('>');
      return this.bad(`the test at ${hex(this.va)} is not understood`);
    }
    if (!op) return this.bad(`the test at ${hex(this.va)} is not understood`);
    if (f.k === 'cmp') return this.rel(op, f.a, f.b);
    if (f.k === 'test') { const same = show(f.a) === show(f.b); if (!same && op !== '=' && op !== '<>') return this.bad(`the test at ${hex(this.va)} is not understood`); return this.rel(op, same ? f.a : BIN('And', f.a, f.b, f.a.t), I(0)); }
    if (f.k === 'res') return this.rel(op, f.e, I(0));
    if (f.k === 'neg') return op === '=' || op === '<>' ? this.rel(op, f.e, I(0)) : cc === 'b' ? this.rel('<>', f.e, I(0)) : this.bad(`the test at ${hex(this.va)} is not understood`);
    return this.bad(`the test at ${hex(this.va)} has nothing to test`);
  }
  rel(op: string, a: E, b: E): E {
    if (a.t === 'Bool' && a.k !== 'i' && b.k === 'i' && (op === '=' || op === '<>')) { if (b.v === 0) return op === '<>' ? a : negate(a); if (b.v === -1) return op === '=' ? a : negate(a); }
    if (a.t === 'UI1' && b.k === 'i' && b.v < 0 && b.v >= -128) b = I(b.v & 255, 'UI1');
    if (a.t === 'R4' && b.k === 'i') b = this.as(b, 'R4'); else if (b.t === 'R4' && a.k === 'i') a = this.as(a, 'R4');
    return BIN(op, a, b, 'Bool');
  }

  // ---- floating point --------------------------------------------------------------------------------------------

  fpop(): E {
    if (this.fp.length) return this.fp.pop()!;
    const l = this.lastFn;
    if (l) { this.lastFn = undefined; this.w.fnRet.set(l.key, 'R8'); return { ...l.e, t: 'R8' } as E; }
    return this.bad(`a number is missing at ${hex(this.va)}`);
  }
  lastFn?: { key: number; e: E };
  private fpu(i: Insn, entry: boolean) {
    const mn = i.mn, [p, q] = i.ops, st = (o: Operand) => this.fp.length - 1 - Number(/\d/.exec(o.r!)?.[0] ?? 0);
    const mem = (o: Operand, int: boolean): E => {
      if (int && o.sz === 8) return RAW(this.num(this.load(o, 'Cy')));
      return this.num(this.load(o, int ? (o.sz === 2 ? 'I2' : 'I4') : o.sz === 4 ? 'R4' : 'R8'));
    };
    const m = /^f(i?)(add|sub|subr|mul|div|divr)(p?)$/.exec(mn);
    if (m) {
      const op = { add: '+', sub: '-', subr: '-', mul: '*', div: '/', divr: '/' }[m[2] as 'add'], rev = m[2].endsWith('r') && m[2] !== 'subr' ? true : m[2] === 'subr';
      const make = (a: E, b: E) => (rev ? this.scaled(op, b, a) : this.scaled(op, a, b));
      if (p?.t === 'm') { const b = mem(p, !!m[1]), a = this.fpop(); this.fp.push(make(a, b)); return; }
      if (!this.fp.length) this.fp.push(this.fpop());
      const d = p ? st(p) : this.fp.length - 2, s = q ? st(q) : p ? this.fp.length - 1 : this.fp.length - 1;
      if (d < 0 || s < 0) return void this.bad(`a number is missing at ${hex(i.va)}`);
      this.fp[d] = make(this.fp[d], this.fp[s]);
      if (m[3] || !p) this.fp.pop();
      return;
    }
    switch (mn) {
      case 'fld': if (p.t === 'r') { const k = st(p); this.fp.push(k >= 0 ? this.fp[k] : this.fpop()); } else this.fp.push(mem(p, false)); return;
      case 'fild': this.fp.push(mem(p, true)); return;
      case 'fld1': this.fp.push(F(1)); return; case 'fldz': this.fp.push(F(0)); return; case 'fldpi': this.fp.push(F(Math.PI)); return;
      case 'fst': case 'fstp': {
        if (!this.fp.length) this.fp.push(this.fpop());
        const v = this.fp[this.fp.length - 1];
        if (p.t === 'r') { const k = st(p); if (mn === 'fstp') this.fp.pop(); if (k < this.fp.length && k >= 0) this.fp[k] = v; return; }
        if (mn === 'fstp') this.fp.pop();
        const t: Ty = p.sz === 4 ? 'R4' : 'R8';
        return this.store(p, v.t === 'Cy' || v.t === 'Date' ? v : { ...v, t } as E, t, entry);
      }
      case 'fistp': case 'fist': { const v = mn === 'fistp' ? this.fpop() : this.fp[this.fp.length - 1]; const t: Ty = p.sz === 2 ? 'I2' : p.sz === 8 ? 'Cy' : 'I4'; return this.store(p, p.sz === 8 ? this.unscale(v) : this.conv(t, 'R8', v), t, entry); }
      case 'fchs': this.fp.push({ k: 'un', op: '-', e: this.fpop(), t: 'R8' }); return;
      case 'fabs': this.fp.push(CALL('Abs', [this.fpop()], 'R8')); return;
      case 'fsqrt': this.fp.push(CALL('Sqr', [this.fpop()], 'R8')); return;
      case 'fxch': { const k = p ? st(p) : this.fp.length - 2, z = this.fp.length - 1; if (k < 0) return void this.bad(`a number is missing at ${hex(i.va)}`); [this.fp[k], this.fp[z]] = [this.fp[z], this.fp[k]]; return; }
      case 'fcom': case 'fcomp': case 'fcompp': case 'fucom': case 'fucomp': case 'fucompp': case 'ficom': case 'ficomp': {
        if (!this.fp.length) this.fp.push(this.fpop());
        const o = i.ops[i.ops.length - 1], b = !o ? this.fp[this.fp.length - 2] : o.t === 'm' ? mem(o, mn[1] === 'i') : this.fp[st(o)], a = this.fp[this.fp.length - 1];
        if (!b) return void this.bad(`a number is missing at ${hex(i.va)}`);
        const [x, y] = this.level(a, b); this.fsw = { k: 'fsw', a: x, b: y };
        if (mn.endsWith('pp')) { this.fp.pop(); this.fp.pop(); } else if (mn.endsWith('p')) this.fp.pop();
        return;
      }
      case 'ftst': { const [x, y] = this.level(this.fp[this.fp.length - 1], F(0)); this.fsw = { k: 'fsw', a: x, b: y }; return; }
      case 'fnstsw': case 'fstsw': this.gone.delete('eax'); this.regs.eax = this.fsw ?? { k: 'fsw' }; this.fsw = undefined; return;
      case 'ffree': this.fp.splice(st(p), 1); return;
      case 'fldln2': case 'fldlg2': case 'fldl2e': case 'fldl2t': this.fp.push({ k: 'w', v: '@' + mn, t: 'R8' }); return;
      case 'fyl2x': { const x = this.fpop(), y = this.fpop(); if (y.k === 'w' && y.v === '@fldln2') this.fp.push(CALL('Log', [x], 'R8')); else this.fp.push(this.bad(`${mn} at ${hex(i.va)} is not understood`)); return; }
      case 'fsin': this.fp.push(CALL('Sin', [this.fpop()], 'R8')); return; case 'fcos': this.fp.push(CALL('Cos', [this.fpop()], 'R8')); return;
      case 'fpatan': { const x = this.fpop(), y = this.fpop(); this.fp.push(x.k === 'f' && x.v === 1 ? CALL('Atn', [y], 'R8') : CALL('Atn', [BIN('/', y, x, 'R8')], 'R8')); return; }
      case 'fptan': this.fp.push(CALL('Tan', [this.fpop()], 'R8'), F(1)); return;
      case 'frndint': this.fp.push(CALL('CLng', [this.fpop()], 'R8')); return;
    }
    this.bad(`the instruction ${mn} at ${hex(i.va)} is not understood`);
  }
  fsw?: X;
  /** Sums, products and quotients with Currency: the factor of 10,000 has to come out even. */
  private scaled(op: string, a: E, b: E): E {
    a = asRaw(a); b = asRaw(b);
    const A = isRaw(a), B = isRaw(b);
    if (!A && !B) return BIN(op, a, b, 'R8');
    if (op === '+' || op === '-') {
      if (A && B) return RAW(BIN(op, a.l, b.l, 'Cy'));
      if (A && b.k === 'f') return RAW(BIN(op, a.l, F(b.v / 10000, 'Cy'), 'Cy'));
      if (B && a.k === 'f') return RAW(BIN(op, F(a.v / 10000, 'Cy'), b.l, 'Cy'));
    }
    if (op === '*') {
      if (A && B) return BIN('*', RAW(BIN('*', a.l, b.l, 'Cy')), F(10000), 'R8');
      const [x, y] = A ? [a, b] : [b as typeof a & { l: E }, a];
      if (y.k === 'f' && Math.abs(y.v - 0.0001) < 1e-12) return { ...x.l, t: 'Cy' } as E;
      return RAW(BIN('*', x.l, y, 'Cy'));
    }
    if (op === '/') {
      if (A && B) return BIN('/', a.l, b.l, 'R8');
      if (A) return b.k === 'f' && b.v === 10000 ? { ...a.l, t: 'Cy' } as E : RAW(BIN('/', a.l, b, 'Cy'));
    }
    return this.bad(`the arithmetic with Currency at ${hex(this.va)} is not understood`);
  }
  private level(a: E, b: E): [E, E] {
    a = asRaw(a); b = asRaw(b);
    if (isRaw(a) && isRaw(b)) return [a.l, b.l];
    if (isRaw(a) && b.k === 'f') return [a.l, F(b.v / 10000, 'Cy')];
    if (isRaw(b) && a.k === 'f') return [F(a.v / 10000, 'Cy'), b.l];
    return [a, b];
  }
  private unscale(v: E): E { v = asRaw(v); return isRaw(v) ? { ...v.l, t: 'Cy' } as E : v.k === 'f' ? F(v.v / 10000, 'Cy') : BIN('/', v, F(10000), 'Cy'); }
  /** Eight bytes come back in two registers. */
  private inTwo(v: E) { this.regs.eax = CALL('@lo', [v], 'Cy'); this.regs.edx = CALL('@hi', [v], 'Cy'); this.gone.delete('eax'); this.gone.delete('edx'); }
  halfs: [string, boolean][] = [];

  // ---- calls ---------------------------------------------------------------------------------------------------------

  /** A call that does something: its result waits in a helper so that it happens once, here. */
  act(e: E): E { this.guard(undefined); const t = { ...this.tmp(e.t), cls: (e as { cls?: string }).cls } as E; this.out.push({ k: 'set', d: t, e, va: this.va }); return t; }
  private done(v?: X) { for (const r of ['eax', 'ecx', 'edx']) { this.regs[r] = undefined; this.gone.add(r); } if (v) { this.regs.eax = v; this.gone.delete('eax'); } this.fl = { k: 'none' }; }

  private call(i: Insn) {
    const [p] = i.ops, { P } = this;
    this.argp = this.esp; this.lastFn = undefined;
    const fin = () => { this.esp = this.argp; if (this.esp > this.low) this.low = this.esp; };
    if (p.t === 'j') {
      const t = p.v!, n = P.importAt(t), d = P.declareAt(t);
      if (n) return this.helper_(n, i);
      if (d) { const c = Math.min(this.w.decl.get(d) ?? 99, Math.max(0, (this.floor - this.esp) / 4)); const a: E[] = []; for (let k = 0; k < c; k++) a.push(this.arg(this.pop())); fin(); const e = this.act(CALL(d, a, 'I4')); this.done(e); this.fromDll = e; return; }
      const q = P.procs.get(t);
      if (!q) { this.done(); return void this.bad(`the call at ${hex(i.va)} goes to an unknown routine`); }
      this.done(); this.ownCall(q, undefined, ''); fin(); return;
    }
    const f = this.get(p);
    if (f.k === 'imp') return this.helper_(f.n, i);
    // a member of an object: the address stands in the object's table
    const e = f as E & { ptr?: E }, off = p.t === 'm' ? p.disp ?? 0 : 0;
    const tab = p.t === 'm' && p.base ? this.reg(R32[p.base]) as E & { ptr?: E } : undefined;
    void e;
    const o = tab?.ptr;
    if (!o) { if (process.env.DBG) console.log('TAB', hex(i.va), JSON.stringify(tab)?.slice(0, 300)); this.done(); this.esp = this.floor; return void this.bad(`the call at ${hex(i.va)} goes to an unknown place`); }
    if (off === 4 || off === 8) { this.argp += 4; this.done(); fin(); return; }
    this.raw();
    const g = this.f.guard.get(i.va), at = this.argp, low = this.floor;
    // the arguments that wait are the arguments of this call
    this.st = []; for (let x = low - 4; x >= at; x -= 4) { const me = this; this.st.push({ get e() { const v = me.stk.get(x); return v ? me.plain(v, true) : me.bad(`an argument of the call at ${hex(i.va)} is missing`); }, n: 1 }); }
    this.done({ k: 'hr' });
    const obj = this.val(o);
    this.callAt = i.va;
    this.vcall({ ...obj } as E, off, g?.iid || undefined, 'hr', '');
    if (this.made_) { this.regs.eax = this.made_; this.made_ = undefined; }
    if (this.argp !== low && this.unknownMember) this.argp = low;
    this.unknownMember = false; this.st = [];
    if (this.argp > low) this.argp = low;
    fin();
  }
  fromDll?: E; callAt = 0; unknownMember = false; made_?: E;
  // the shared code asks for waiting values through `st`: for native code they stand on the stack
  isOut(e: E): boolean {
    if (e.k !== 'adr' || e.e.k !== 'var' || e.e.slot === undefined || e.e.slot >= 0) return false;
    const s = e.e.slot;
    if (this.records.has(s)) return false;
    for (let k = this.out.length - 1; k >= 0; k--) { const x = this.out[k]; if (x.k === 'free' && x.slots.includes(s)) return true; if (x.k === 'set' && x.d.k === 'var' && x.d.slot === s) return this.used(s, k); }
    return !this.stores.get(s) || this.stores.get(s) === this.zeroed.get(s);
  }
  zeroed = new Map<number, number>(); ptrs_ = new Map<number, E>();
  push(e: E) { if (e.k !== 'mem' || e.g !== 'get' || e.t === 'Obj' || e.t === 'Ary') this.made_ = e; else this.made_ = e; }

  ownCall(q: Proc, o: E | undefined, mode: string) {
    const { P } = this, target = P.objs[q.obj], obj = !!target && target.o.kind !== 'Module' && (q.slot !== undefined || q.kind === 'event' || q.kind === 'public');
    const fl = this.w.flows.get(q), bytes = fl?.argBytes || this.w.args.get(q.key) || 0;
    let me = o;
    if (obj && !me) me = this.val(this.pop());
    const n = bytes - (obj ? 4 : 0);
    let a: E[] = [];
    if (q.args) { for (const x of q.args) a.push(x.ary ? this.sized(this.pop(), x.t) : x.ref ? this.pop() : this.take(4 * (WIDTH[TY[x.t] ?? ''] ?? 1))[0]); const used = q.args.reduce((s, x) => s + (x.ref || x.ary ? 4 : 4 * (WIDTH[TY[x.t] ?? ''] ?? 1)), 0); for (let k = used; k < n; k += 4) a.push(this.pop()); }
    else for (let k = 0; k < n; k += 4) a.push(this.pop());
    let ret: E | undefined;
    const fn = obj ? q.isFunc ?? this.hiddenOf(q) : a.length > 0 && this.isOut(a[0]) && !q.args && this.firstIsResult(q);
    if (obj && !q.isFunc && q.kind !== 'event' && a.length) this.w.maybe.set(q.key, (this.w.maybe.get(q.key) ?? true) && this.isOut(a[a.length - 1]));
    if (fn) ret = obj ? a.pop() : a.shift();
    if (a.length) a = this.spread(this.joinVariants(a));
    // raw bits handed over where the routine works with a Single
    const takes = this.w.takes.get(q.key); if (takes && !q.args) a = a.map((x, k) => (takes.get(k) === 'R4' ? this.asSingle(x) : x)); else if (q.args) a = a.map((x, k) => (q.args![k]?.t === 'Single' ? this.asSingle(x) : x));
    a = a.map(x => this.arg(x));
    const mine = !me || me.k === 'var' && me.slot === 8, other = q.obj !== this.proc.obj;
    const t = TY[q.ret ?? ''] ?? '';
    const e: E = me && !mine ? { k: 'mem', o: me, n: q.name, a, g: 'call', t } : CALL((other && !obj && target ? target.o.name + '.' : '') + q.name, a, t);
    void mode;
    this.guard(undefined);
    if (q.prop === 'Let' || q.prop === 'Set') { const v = a.pop()!; return void this.set({ k: 'mem', o: me ?? this.slot(8), n: q.name, a, g: 'get' }, v, { obj: q.prop === 'Set' }); }
    if (ret) { this.give(ret, e); this.regs.eax = obj ? { k: 'hr' } : ret; this.gone.delete('eax'); return; }
    if (obj) { this.out.push({ k: 'do', e, va: this.va }); return; }
    const r = this.act({ ...e, t: this.w.fnRet.get(q.key) ?? '', key: q.key } as E); this.regs.eax = r; this.gone.delete('eax'); this.lastFn = { key: q.key, e: r }; this.watch = { key: q.key, n: (r as { n: string }).n };
  }
  watch?: { key: number; n: string };
  /** Native code holds a Single constant as raw bits. */
  as(e: E, t: Ty): E { return t === 'R4' && e.k === 'i' && e.t !== 'R4' ? FLT(e.v) : e; }
  /** A Variant handed over by value goes in four pieces: four neighbours on the frame are one variable. */
  private joinVariants(a: E[]): E[] {
    const r: E[] = [], at = (e: E | undefined) => (e?.k === 'var' && e.slot !== undefined && e.slot < 4000 && e.slot !== 8 ? e.slot : undefined);
    for (let k = 0; k < a.length; k++) {
      const s = at(a[k]);
      if (s !== undefined && [1, 2, 3].every(q => at(a[k + q]) === s + 4 * q)) { r.push(s < 0 ? this.variant({ k: 'sp', x: s }) : this.whole(s)); k += 3; } else r.push(a[k]);
    }
    return r;
  }
  private asSingle(x: E): E { const v = x.k === 'adr' && x.e.k === 'var' && x.e.slot !== undefined ? this.fr.get(x.e.slot) : x; return v?.k === 'i' ? this.as(v, 'R4') : x; }
  /** The address of a Variant the code has just put together: a type word, nothing in the next four bytes, and the value after that. */
  private boxed(x: E): E {
    if (x.k !== 'adr' || x.e.k !== 'var' || x.e.slot === undefined || x.e.slot >= 0) return x;
    const o = x.e.slot, t = [...this.out].reverse().find((s): s is Extract<S, { k: 'set' }> => s.k === 'set' && s.d.k === 'var' && s.d.slot === o)?.e;
    if (t?.k !== 'i' || !(t.v >= 2 && t.v <= 11 || t.v === 17) || this.stores.get(o + 4) || !this.stores.get(o + 8)) return x;
    for (let k = this.out.length - 1, n = 0; k >= 0 && n < 40; k--, n++) { const s = this.out[k]; if (s.k === 'free' && s.slots.includes(o)) break; if (s.k === 'set' && s.d.k === 'var' && s.d.slot === o + 8) { this.fr.set(o, t); return this.variant({ k: 'sp', x: o }); } }
    return x;
  }
  private sized(a: E, t: string): E { const w = BYTES[TY[t] ?? '']; if (w) { const d = a.k === 'adr' ? a.e : a; if (d.k === 'var') this.learn(d, w, true); } return a; }
  private hiddenOf(q: Proc): boolean { const f = this.w.flows.get(q); if (!f) return false; const h = this.w.hidden.get(q.key); if (h !== undefined) return h; const r = new NReader(this.P, q, f, this.recs); return this.w.hidden.get(q.key) ?? r.isFunc; }
  private firstIsResult(q: Proc): boolean { return this.w.fnRet.get(q.key) === 'Var'; }

  // the shared vcall reads its arguments with pop/take; results that go nowhere are left alone
  give(d: E, e: E) { this.guard(undefined); super.give(d, e); const s = this.out[this.out.length - 1]; if (s?.k === 'set') s.whole = true; if (d.k === 'adr' && d.e.k === 'var' && d.e.slot !== undefined) this.regs.eax ??= { k: 'hr' }; }

  private free(v: X | undefined) { const e = v && this.plain(v); if (e?.k === 'adr' && e.e.k === 'var' && e.e.slot !== undefined) { this.out.push({ k: 'free', slots: [e.e.slot], va: this.va }); if (!this.cur.leaving) this.freed.add(e.e.slot); } }

  private helper_(n: string, i: Insn) {
    const cdecl = CDECL.test(n), start = this.argp;
    this.name = n;
    const r = n.startsWith('__vba') ? n.slice(5) : n;
    const fast = /^(StrMove|StrCopy|Free(Str|Obj|Var|Varg)|(Var|Varg)(Var)?(Move|Copy|Dup|Zero)|Varg\w+|VarVarg\w+|I2I4|UI1I2|UI1I4)$/.test(n.replace('__vba', '')), two = fast && !/^__vba(Free|I2I4|UI1I|VarZero)/.test(n);
    const ecx = fast ? this.reg('ecx') : undefined, edx = two ? this.reg('edx') : undefined, eax = this.regs.eax;
    const pure = (e: E) => { this.done(e); };
    const V = (x: X) => this.variant(x);
    const lval = (x: X): E => this.into(this.plain(x, true), '');
    const fin = () => { if (cdecl) { this.argp = start; this.marks.push(start); } this.esp = this.argp; if (this.esp > this.low) this.low = this.esp; };
    const adrOf = (x: X | undefined): X => x ?? this.bad(`an argument of the call at ${hex(i.va)} is missing`);
    let m: RegExpExecArray | null;
    if (r === 'StrMove' || r === 'StrCopy') { const d = lval(adrOf(ecx)), s = adrOf(edx), v = s.k === 'i' && s.v === 0 ? W('vbNullString') : { ...this.val(this.plain(s)), t: 'Str' } as E; this.retOr(d, v, 'Str'); this.done({ ...d, t: 'Str' } as E); return fin(); }
    if (/^Free(Str|Obj|Var|Varg)$/.test(r)) { this.free(ecx); this.done(); return fin(); }
    if (/^Free(Str|Obj|Var)List$/.test(r)) { const c = this.raw(); if (c.k === 'i') for (let k = 0; k < c.v; k++) this.free(this.stk.get(start + 4 + 4 * k)); this.done(); return fin(); }
    if (r === 'StrCat') { const b = this.pop(), a = this.pop(); pure(BIN('&', a, b, 'Str')); return fin(); }
    if (r === 'StrCmp' || r === 'StrTextCmp') { const b = this.pop(), a = this.pop(); pure(CALL(r === 'StrCmp' ? '@cmp' : '@cmpt', [this.nul(a), this.nul(b)], 'I4')); return fin(); }
    if (r === 'StrLike' || r === 'StrTextLike') { const b = this.pop(), a = this.pop(); pure(BIN('Like', a, b, 'Bool')); return fin(); }
    if (r === 'StrComp') { const c = this.pop(), b = this.pop(), a = this.pop(); pure(CALL('StrComp', cmpMode([a, b], c), 'I2')); return fin(); }
    if (r === 'StrCompVar') { const d = this.pop(), c = this.pop(), b = V(this.raw()), a = V(this.raw()); this.give(d, CALL('StrComp', cmpMode([a, b], c), 'I2')); this.done(d); return fin(); }
    if (r === 'StrToAnsi' || r === 'StrToUnicode') { const d = this.pop(), s = this.pop(); if (r === 'StrToAnsi') { const v = s.k === 'i' && s.v === 0 ? W('vbNullString') : s; this.set(this.val(d), v); if (d.k === 'adr' && d.e.k === 'var' && d.e.slot !== undefined) { this.outs.add(d.e.slot); this.ansi.set(d.e.slot, this.val(v)); } this.done({ ...this.val(d), t: 'Str' } as E); } else this.done(d); return fin(); }
    if (r === 'SetSystemError' || r === 'ExitProc' || r === 'FpR8' || r === 'FpR4' || r === 'Nz' || r === 'AryUnlock' && this.pop() || r === 'GetLastError') { const k = this.regs.eax; this.done(k); return fin(); }
    if (r === 'HresultCheckObj' || r === 'HresultCheck' || r === 'FailedFriend' || r === 'GenerateBoundsError' || r === 'ErrorOverflow' || r === 'FPException') { this.done({ k: 'hr' }); this.argp = this.low; return fin(); }
    if ((m = /^(Str)(I2|I4|UI1|Bool|R4|R8|Cy|Date)$/.exec(r))) { const t = m[2] as Ty, v = WIDTH[t] ? this.take(8)[0] : this.pop(); pure(this.conv('Str', t, { ...this.r4(v, t), t } as E)); return fin(); }
    if ((m = /^(I2|I4|UI1|Bool|R4|R8|Cy|Date)(Str|Var|ErrVar)$/.exec(r)) || (m = /^(Bool)(VarNull)$/.exec(r))) { const v = m[2] === 'Str' ? this.pop() : V(this.raw()), t = m[1] as Ty, e = m[2] === 'VarNull' ? { ...v, t: 'Bool' } as E : this.conv(t, m[2] === 'Str' ? 'Str' : 'Var', v); if (t === 'R4' || t === 'R8' || t === 'Date' || t === 'Cy' && false) { this.done(); this.fp.push(e); } else if (t === 'Cy') { this.done(e); this.regs.edx = I(0); this.gone.delete('edx'); } else pure(e); return fin(); }
    if (/^Str(Var(Copy|Move)|ErrVarCopy)$/.test(r)) { pure(this.conv('Str', 'Var', V(this.raw()))); return fin(); }
    if (r === 'StrVarVal') { const d = this.pop(), v = this.conv('Str', 'Var', V(this.raw())); this.set(this.val(d), v); if (d.k === 'adr' && d.e.k === 'var' && d.e.slot !== undefined) this.outs.add(d.e.slot); this.done({ ...this.val(d), t: 'Str' } as E); return fin(); }
    if (r === 'StrFixstr') { const c = this.pop(), a = this.val(this.pop()); if (a.k === 'var' && a.slot !== undefined && c.k === 'i') this.sizes.set(a.slot, c.v); pure({ ...a, t: 'Str' } as E); return fin(); }
    if ((m = /^(L|R)setFixstr(Free|B)?$/.exec(r))) { const c = this.pop(), d = this.val(this.pop()), v = this.nul(this.pop()); if (m[1] === 'R') { this.guard(d); this.out.push({ k: 'raw', t: 'RSet $ = $', a: [d, v], va: this.va }); } else if (c.k === 'i' && !c.v) { this.guard(d); this.out.push({ k: 'raw', t: 'LSet $ = $', a: [d, v], va: this.va }); } else { if (d.k === 'var' && d.slot !== undefined && c.k === 'i') this.sizes.set(d.slot, c.v); this.set(d, v); } this.done(); return fin(); }
    if (r === 'FixstrConstruct') { this.pop(); this.pop(); this.done(); return fin(); }
    if (r === 'LenBstr' || r === 'LenBstrB') { pure(CALL(r === 'LenBstr' ? 'Len' : 'LenB', [this.pop()], 'I4')); return fin(); }
    if (r === 'LenVar' || r === 'LenVarB') { const d = this.pop(); this.give(d, CALL(r === 'LenVar' ? 'Len' : 'LenB', [V(this.raw())], 'I4')); this.done(this.spOf(d)); return fin(); }
    if (r === 'InStr' || r === 'InStrB') { const c = this.pop(), f = this.pop(), s = this.pop(), at = this.pop(); pure(CALL(r, cmpMode([at, s, f], c, 1), 'I4')); return fin(); }
    if (r === 'InStrVar' || r === 'InStrVarB') { const d = this.pop(), c = this.pop(), f = V(this.raw()), s = V(this.raw()); const e2 = this.raw(); this.give(d, CALL(r === 'InStrVar' ? 'InStr' : 'InStrB', cmpMode([e2.k === 'i' ? e2 : V(e2), s, f], c, 1), 'I4')); this.done(this.spOf(d)); return fin(); }
    if ((m = /^MidStmt(Bstr|Var)(B)?$/.exec(r))) { const v = m[1] === 'Var' ? V(this.raw()) : this.pop(), n2 = this.pop(), at = this.pop(), d = this.val(this.pop()); this.guard(d); this.out.push({ k: 'raw', t: `Mid${m[2] ?? ''}($, $, $) = $`, a: [d, at, n2, v], va: this.va }); this.done(); return fin(); }
    if (/^Var(g?)(Move|Copy|Dup|Zero)$/.test(r) || r === 'VargVarMove' || r === 'VargVarCopy') { const d = adrOf(ecx), v = V(adrOf(edx)); this.retOr(lval(d), v, 'Var', v.t === 'Obj'); this.mark(d); this.done(d); return fin(); }
    if (/^VarSet(Obj|Var|Unk)(Addref)?$/.test(r) || /^Varg(Obj|Unk)(Addref)?$/.test(r)) { const two = r.startsWith('VarSet'), d = two ? this.raw() : adrOf(ecx), sx = two ? this.raw() : adrOf(edx), v = /Var$|VarAddref/.test(r) ? V(sx) : this.val(this.plain(sx)); this.retOr(lval(d), v, 'Var', true); this.mark(d); this.done(d); return fin(); }
    if (/^Var(g?)Var(g?)(Nofree|Ref)?$/.test(r) || r === 'VargVar' || r === 'VarVargNofree' || r === 'VargVarRef') { const v = adrOf(edx); this.done(v); return fin(); }
    if ((m = /^Var(Text)?(Add|Sub|Mul|Div|Idiv|Mod|Pow|And|Or|Xor|Eqv|Imp|Cat|LikeVar|Like|Cmp(?:Eq|Ne|Lt|Le|Gt|Ge))$/.exec(r))) { const d = this.pop(), b = V(this.raw()), a = V(this.raw()), op = VOP[m[2]]; const e: E = m[1] ? this.textCmp(op, a, b) : BIN(op, a, b, 'Var'); this.giveV(d, m[2] === 'Like' ? BIN('Like', a, b, 'Bool') : e); this.done(this.spOf(d)); return fin(); }
    if ((m = /^Var(Text)?Tst(Eq|Ne|Lt|Le|Gt|Ge)$/.exec(r))) { const b = V(this.raw()), a = V(this.raw()), op = VOP['Cmp' + m[2]]; pure({ ...(m[1] ? this.textCmp(op, a, b) : BIN(op, a, b, 'Bool')), t: 'Bool' } as E); return fin(); }
    if ((m = /^Var(Not|Neg|Abs|Int|Fix|Sgn)$/.exec(r))) { const d = this.pop(), v = V(this.raw()); this.giveV(d, m[1] === 'Not' ? { k: 'un', op: 'Not', e: v, t: 'Var' } : m[1] === 'Neg' ? { k: 'un', op: '-', e: v, t: 'Var' } : CALL(m[1], [v], 'Var')); this.done(this.spOf(d)); return fin(); }
    if (r === 'VarErrI4') { const d = this.pop(), v = this.pop(); this.giveV(d, CALL('CVErr', [v], 'Var')); this.done(this.spOf(d)); return fin(); }
    if (r === 'VarDateVar') { const d = this.pop(), v = V(this.raw()); this.giveV(d, CALL('CDate', [v], 'Var')); this.done(this.spOf(d)); return fin(); }
    if (r === 'ObjSet' || r === 'ObjSetAddref') { const d = this.pop(), s = this.pop(), v: E = s.k === 'i' && s.v === 0 ? W('Nothing') : { ...this.val(s), t: 'Obj' } as E; const L = this.into(d, 'Obj'); this.classOf(L, v); this.retOr(L, v, 'Obj', true); this.done({ ...L, t: 'Obj', cls: (v as { cls?: string }).cls ?? (L as { cls?: string }).cls } as E); return fin(); }
    if (r === 'ObjIs') { const b = this.pop(), a = this.pop(); const z = (x: E): E => (x.k === 'i' && x.v === 0 ? W('Nothing') : x); pure(BIN('Is', z(b), z(a), 'Bool')); return fin(); }
    if (r === 'ObjVar' || r === 'UnkVar') { pure({ ...V(this.raw()), t: 'Obj' } as E); return fin(); }
    if (r === 'New') { const c = this.raw(), k = c.k === 'i' ? this.P.classRef(c.v >>> 0) : undefined; this.done(this.act(k ? { k: 'new', c: k.cls, t: 'Obj' } : this.bad(`a new object at ${hex(i.va)} has an unknown class`))); return fin(); }
    if (r === 'New2') { const c = this.raw(), k = c.k === 'i' ? this.P.classRef(c.v >>> 0) : undefined; this.raw(); if (!k) this.bad(`a new object at ${hex(i.va)} has an unknown class`); this.done(); return fin(); } // only made for variables declared As New, and says so there
    if (r === 'CastObj' || r === 'CastObjVar') { const v = r === 'CastObj' ? this.pop() : V(this.raw()); this.raw(); pure({ ...v, t: 'Obj' } as E); return fin(); }
    if (r === 'CheckType') { this.raw(); this.raw(); this.done(this.bad(`TypeOf at ${hex(i.va)} is not understood`)); return fin(); }
    if (/^(I2I4|UI1I2|UI1I4)$/.test(r)) { const v = this.num(adrOf(ecx)); pure(this.conv(r.startsWith('I2') ? 'I2' : 'UI1', r.endsWith('I4') ? 'I4' : 'I2', v)); return fin(); }
    if ((m = /^(I2|I4)(Sgn|Abs)$/.exec(r))) { pure(CALL(m[2], [this.pop()], m[1] as Ty)); return fin(); }
    if ((m = /^Fp(I2|I4|UI1|Cy)$/.exec(r))) { const v = this.conv(m[1], 'R8', this.fpop()); this.done(v); if (m[1] === 'Cy') this.inTwo(v); return fin(); }
    if ((m = /^R8(Int|Fix)(I2|I4)$/.exec(r))) { const v = this.conv(m[2], 'R8', CALL(m[1], [this.fpop()], 'R8')); pure(v); return fin(); }
    if (r === 'FPInt' || r === 'FPFix') { const v = this.fpop(); this.done(); this.fp.push(CALL(r.slice(2), [v], 'R8')); return fin(); }
    if (r === 'R8Sgn' || r === 'R4Sgn') { pure(CALL('Sgn', [r === 'R8Sgn' ? this.take(8)[0] : this.r4(this.pop(), 'R4')], 'I2')); return fin(); }
    if ((m = /^FpC(Dbl|Sng)R(4|8)$/.exec(r))) { const v = this.fpop(); this.done(); this.fp.push(CALL(m[1] === 'Dbl' ? 'CDbl' : 'CSng', [v], m[1] === 'Dbl' ? 'R8' : 'R4')); return fin(); }
    if (r === 'DateR8') { const v = this.take(8)[0]; this.done(); this.fp.push({ ...v, t: 'Date' } as E); return fin(); }
    if (r === 'PowerR8') { const b = this.take(8)[0], e2 = this.take(8)[0]; this.done(); this.fp.push(BIN('^', b, e2, 'R8')); return fin(); }
    if ((m = /^_CI(sin|cos|tan|atan|exp|log|sqrt)$/.exec(r))) { const v = this.fpop(); this.done(); this.fp.push(CALL({ sin: 'Sin', cos: 'Cos', tan: 'Tan', atan: 'Atn', exp: 'Exp', log: 'Log', sqrt: 'Sqr' }[m[1] as 'sin'], [v], 'R8')); return fin(); }
    if ((m = /^Cy(Add|Sub|Mul|MulI2|Int|Fix|Abs|Sgn|I2|I4|UI1|R8|R4)$/.exec(r))) { const k = m[1]; const a = /^(I2|I4|UI1|R4)$/.test(k) ? this.pop() : this.take(8)[0]; const b = /^(Add|Sub|Mul)$/.test(k) ? this.take(8)[0] : k === 'MulI2' ? this.pop() : undefined; const e: E = b ? BIN({ Add: '+', Sub: '-', Mul: '*', MulI2: '*' }[k as 'Add'], a, b, 'Cy') : /^(I2|I4|UI1|R8|R4)$/.test(k) ? { k: 'call', f: 'CCur', a: [k === 'R4' ? this.r4(a, 'R4') : a], t: 'Cy', cls: 'implicit' } : CALL(k, [a], 'Cy'); this.done(); this.inTwo(e); return fin(); }
    if ((m = /^(I2|I4|UI1|Bool|R8|R4)Cy$/.exec(r))) { const v = this.take(8)[0], e = this.conv(m[1], 'Cy', { ...v, t: 'Cy' } as E); this.done(); if (m[1][0] === 'R') this.fp.push(e); else { this.regs.eax = e; this.gone.delete('eax'); } return fin(); }
    if (r === 'FpCmpCy') { const v = this.take(8)[0]; pure(CALL('@cmp', [this.fpop(), v], 'I4')); return fin(); }
    if (r === '_allmul') { const a = this.take(8)[0], b = this.take(8)[0]; this.done(BIN('*', a, b, 'I4')); return fin(); }
    if ((m = /^_adj_fdiv(r?)_(m64|m32|m32i|m16i|r)$/.exec(r))) { this.bad(`the division at ${hex(i.va)} is not understood`); this.done(); return fin(); }
    if (/^[LU]bound$/.test(r)) { const k = this.pop(), a = this.val(this.pop()); pure(CALL(r === 'Lbound' ? 'LBound' : 'UBound', k.k === 'i' && k.v === 1 ? [a] : [a, k], 'I4')); return fin(); }
    if (/^Redim(Preserve)?(Var2?)?$/.test(r)) {
      const fe = this.raw(), sz = this.raw(), arr = this.val(this.pop()), vt = this.raw(), nd = this.raw(), b: E[] = [], c = nd.k === 'i' ? nd.v : 0; if (sz.k === 'i') this.learn(arr, sz.v, fe.k === 'i' && !!(fe.v & 0x80) && vt.k === 'i' && vt.v > 1 && vt.v !== 36);
      if (!c || c > 60) this.bad(`the ReDim at ${hex(i.va)} is not understood`);
      for (let k = 0; k < c; k++) { const hi = this.pop(), lo = this.pop(); b.unshift(lo, hi); }
      const el: Record<number, string> = { 2: 'Integer', 3: 'Long', 4: 'Single', 5: 'Double', 6: 'Currency', 7: 'Date', 8: 'String', 9: 'Object', 11: 'Boolean', 12: 'Variant', 17: 'Byte' };
      const f = fe.k === 'i' ? fe.v : 0, as = f & 0x80 && vt.k === 'i' ? el[vt.v] : f & 0x800 ? 'Variant' : f & 0x100 ? 'String' : f & 0x600 ? 'Object' : undefined;
      this.guard(arr);
      this.out.push({ k: 'raw', t: `ReDim ${/Pres/.test(r) ? 'Preserve ' : ''}$(${Array.from({ length: c }, () => '$ To $').join(', ')})${as && !/Var/.test(r) ? ` As ${as}` : ''}`, a: [arr, ...b], va: this.va });
      this.done(); return fin();
    }
    if (/^Erase(KeepData|NoPop)?$/.test(r)) { this.raw(); const a = this.val(this.pop()); if (!(a.k === 'var' && a.slot !== undefined && this.lists.has(a.slot))) { this.guard(a); this.out.push({ k: 'raw', t: 'Erase $', a: [a], va: this.va }); } this.done(); return fin(); }
    if (r === 'AryLock') { const d = this.pop(), a = this.val(this.pop()); const L = this.val(d); if (L.k === 'var' && L.slot !== undefined) { this.outs.add(L.slot); this.set(L, a, {}); this.locked.set(L.slot, a); } this.done(); return fin(); }
    if (r === 'AptOffset') { this.raw(); this.done(I(0)); return fin(); }
    if (/^AryDestruct$|^RecDestruct(Ansi)?$|^AryConstruct2?$/.test(r)) { if (/^AryCon/.test(r)) { const d = this.raw(), D = this.raw(); this.construct(d, D); if (r === 'AryConstruct2') this.raw(); this.done(); } else { this.raw(); const d = this.raw(); this.done(r === 'AryDestruct' ? undefined : d); } return fin(); }
    if (r === 'AryMove' || r === 'AryCopy') { const d = this.val(this.pop()), s = this.val(this.pop()); this.set(d, s); this.done(); return fin(); }
    if (r === 'AryRecMove' || r === 'AryRecCopy') { this.raw(); const d = this.val(this.pop()), s = this.val(this.pop()); this.set(d, s); this.done(); return fin(); }
    if (r === 'AryVar') { this.raw(); pure(V(this.raw())); return fin(); }
    if (r === 'RefVarAry') { const v = V(this.raw()); pure({ k: 'adr', e: v }); return fin(); }
    if (r === 'Var2Vec') { const d = this.pop(), v = V(this.raw()); this.set(this.into(d, ''), v); this.done(); return fin(); }
    if (r === 'DerefAry1') { const a = this.val(this.pop()), ix = this.pop(); pure({ k: 'adr', e: { k: 'ix', a, i: [ix] } }); return fin(); }
    if (r === 'CopyBytes' || r === 'CopyBytesZero' || r === 'RecAssign') { const c = this.raw(), d = this.val(this.pop()), s = this.val(this.pop()); this.set(d, s, { word: r === 'RecAssign' ? 'the whole record' : c.k === 'i' ? `${c.v} bytes` : 'its bytes' }); this.done(); return fin(); }
    if (r === 'RecUniToAnsi') { this.raw(); const d = this.pop(), s = this.val(this.pop()); if (d.k === 'adr' && d.e.k === 'var' && d.e.slot !== undefined) this.outs.add(d.e.slot); this.set(this.val(d), s, { word: 'the whole record' }); this.ansiRec = { d: show(this.val(d)), s }; this.done({ k: 'adr', e: s }); return fin(); }
    if (r === 'RecAnsiToUni') { this.raw(); this.raw(); this.raw(); this.done(); return fin(); }
    if (r === 'FileOpen') { const md = this.raw(), rl = this.pop(), num = this.pop(), nm = this.pop(); this.open(md, rl, num, nm, i); this.done(); return fin(); }
    if (r === 'FileClose') { this.guard(undefined); this.out.push({ k: 'raw', t: 'Close #$', a: [this.pop()], va: this.va }); this.done(); return fin(); }
    if (r === 'FileCloseAll') { this.out.push({ k: 'raw', t: 'Close', a: [], va: this.va }); this.done(); return fin(); }
    if (r === 'FileSeek') { const at = this.pop(), f = this.pop(); this.out.push({ k: 'raw', t: 'Seek #$, $', a: [f, at], va: this.va }); this.done(); return fin(); }
    if (r === 'NameFile') { const to = this.pop(), fr = this.pop(); this.guard(undefined); this.out.push({ k: 'raw', t: 'Name $ As $', a: [fr, to], va: this.va }); this.done(); return fin(); }
    if (r === 'LineInputStr' || r === 'LineInputVar') { const d = this.val(this.pop()), f = this.pop(); this.guard(undefined); this.out.push({ k: 'raw', t: 'Line Input #$, $', a: [f, d], va: this.va }); this.done(); return fin(); }
    if ((m = /^(Get|Put)(FxStr|Owner|Own)?(3|4)$/.exec(r))) { this.raw(); const v = this.val(this.pop()), rec = m[3] === '4' ? this.pop() : undefined, f = this.pop(); this.recordIo(m[1], f, rec, v); this.done(); return fin(); }
    if (/^(PrintFile|WriteFile|PrintObj|InputFile)$/.test(r)) { this.print(r); this.done(); return fin(); }
    if (r === 'OnError') { const k = this.raw(), h = k.k === 'i' && k.v > 0 ? this.f.handlers[k.v - 1] : 0; this.guard(undefined); this.out.push({ k: 'raw', t: k.k !== 'i' ? `On Error GoTo [? ${this.bad('an unknown error handler')}]` : k.v === -1 ? 'On Error Resume Next' : k.v === 0 ? 'On Error GoTo 0' : h ? `On Error GoTo @${h}` : 'On Error GoTo [?]', a: k.k === 'i' && k.v > 0 && !h ? [this.bad('the error handler was not found')] : [], va: this.va }); this.done(); return fin(); }
    if (r === 'Resume') { const k = this.raw(); this.res = { k: 'res', t: k.k === 'i' && k.v === -1 ? 'Resume Next' : k.k === 'i' && k.v === 0 ? 'Resume' : 'Resume' }; if (k.k === 'i' && k.v > 0) this.res = this.resumeAt(k.v, i); this.done(); return fin(); }
    if (r === 'Gosub') { this.raw(); this.done(CALL('@gosub', [], 'I4')); return fin(); }
    if (r === 'GosubReturn') { this.raw(); this.res = { k: 'gret' }; this.done(); return fin(); }
    if (r === 'GosubFree') { this.raw(); this.done(); return fin(); }
    if (r === 'OnGoCheck') { pure(this.pop()); return fin(); }
    if (r === 'End') { this.out.push({ k: 'raw', t: 'End', a: [], va: this.va, end: true }); this.done(); return fin(); }
    if (r === 'StopExe' || r === 'Stop') { this.out.push({ k: 'raw', t: 'Stop', a: [], va: this.va }); this.done(); return fin(); }
    if (r === 'Error') { this.out.push({ k: 'raw', t: 'Error $', a: [this.pop()], va: this.va }); this.done(); return fin(); }
    if (/^(Var)?Late(Mem|Id)/.test(r)) { this.late(r); return fin(); }
    if (r === 'VarIndexLoad' || r === 'VarIndexLoadRef' || r === 'VarIndexLoadRefLock') { const d = this.pop(), a = V(this.raw()), c = this.raw(), ix: E[] = []; if (c.k === 'i') for (let k = 0; k < c.v; k++) ix.push(this.take(16)[0]); this.giveV(d, { k: 'ix', a, i: ix, t: 'Var' }); this.done(this.spOf(d)); return fin(); }
    if (r === 'VarIndexStore' || r === 'VarIndexStoreObj') { const a = V(this.raw()), c = this.raw(), ix: E[] = []; const v = this.take(16)[0]; if (c.k === 'i') for (let k = 0; k < c.v; k++) ix.push(this.take(16)[0]); this.set({ k: 'ix', a, i: ix, t: 'Var' }, v, { obj: /Obj$/.test(r) }); this.done(); return fin(); }
    if (r === 'RaiseEvent') { this.raw(); const id = this.raw(), c = this.raw(), a: E[] = []; if (c.k === 'i') for (let k = 0; k < c.v; k++) a.push(this.take(16)[0]); this.guard(undefined); this.out.push({ k: 'do', e: CALL(`RaiseEvent Event${id.k === 'i' ? id.v : '?'}`, a.reverse()), va: this.va }); this.done(); return fin(); }
    if ((m = /^(Var|Cy)For(Init|Next)$/.exec(r)) || (m = /^(ForEach|NextEach|ExitEach)(Ary|CollObj|Coll|CollVar|CollAd|Var)$/.exec(r))) { this.loop(r); return fin(); }
    if (r === 'VarPtr') { const x = this.pop(); const el = x.k !== 'adr' && facts(x).pv ? this.lv(x, 4, true) : undefined; pure(CALL(x.k === 'adr' || el ? 'VarPtr' : x.t === 'Obj' ? 'ObjPtr' : 'StrPtr', [el ?? this.val(x)], 'I4')); return fin(); }
    if (r === 'Chkstk') { if (eax?.k === 'i') { const first = this.bid === this.f.entry && this.cur.ins.findIndex(x => x.mn === 'call') === this.cur.ins.indexOf(i); this.esp -= eax.v; if (first) this.low = this.esp; } this.argp = this.esp; this.done(); return; }
    if (r.startsWith('rtc') || r === 'rtDecFromVar') { this.rtc(r, start); return fin(); }
    this.bad(`the helper ${n} at ${hex(i.va)} is not understood`);
    this.argp = cdecl ? start : this.floor; this.done(); fin();
  }
  marks: number[] = []; get floor(): number { return this.marks.length ? this.marks[this.marks.length - 1] : this.low; }
  name = ''; ansi = new Map<number, E>(); ansiRec?: { d: string; s: E }; locked = new Map<number, E>();
  r4(v: E, t: Ty): E { if (t === 'R4' && v.k === 'i') { const d = new DataView(new ArrayBuffer(4)); d.setInt32(0, v.v, true); return F(d.getFloat32(0, true), 'R4'); } return v; }
  nul(e: E): E { return e.k === 'i' && e.v === 0 ? W('vbNullString') : e; }
  /** eax holds the address a helper just filled. */
  spOf(d: E): X { return d.k === 'adr' && d.e.k === 'var' && d.e.slot !== undefined && d.e.slot < 4000 ? { k: 'sp', x: d.e.slot } : d; }
  mark(d: X) { const s = this.out[this.out.length - 1]; if (s?.k === 'set') s.whole = true; void d; }
  giveV(d: E, e: E) { this.give(d, e); if (d.k === 'adr' && d.e.k === 'var' && d.e.slot !== undefined) this.outs.add(d.e.slot); }
  retOr(d: E, v: E, t: Ty, obj = false) { if (d.k === 'var' && d.n === this.proc.name && d.slot === undefined) { this.isFunc = true; if (!this.types.get(-9999)) this.types.set(-9999, t); } this.set({ ...d, t: d.t || t } as E, v, { obj }); }
  textCmp(op: string, a: E, b: E): E { return BIN(op, CALL('StrComp', [a, b, I(1)], 'I2'), I(0), 'Bool'); }
  resumeAt(k: number, i: Insn): T { void k; this.bad(`the Resume at ${hex(i.va)} goes to a label that was not found`); return { k: 'res', t: 'Resume' }; }
  recordIo(w: string, f: E, rec: E | undefined, v: E) { this.guard(undefined); this.out.push({ k: 'raw', t: `${w} #$, ${rec ? '$' : ''}, $`, a: rec ? [f, rec, v] : [f, v], va: this.va }); }
  open(md: X, rl: E, num: E, nm: E, i: Insn) {
    const m = md.k === 'i' ? md.v : 0, mode = { 1: 'Input', 2: 'Output', 4: 'Random', 8: 'Append', 0x20: 'Binary' }[m & 0x3f];
    if (!mode) this.bad(`Open at ${hex(i.va)} has an unknown mode`);
    const acc = { 1: ' Access Read', 2: ' Access Write', 3: '' }[m >> 8 & 3] ?? '', lock = { 1: ' Lock Read Write', 2: ' Lock Write', 3: ' Lock Read', 4: ' Shared' }[m >> 12 & 7] ?? '';
    const none = rl.k === 'i' && rl.v === -1;
    this.guard(undefined);
    this.out.push({ k: 'raw', t: `Open $ For ${mode}${/Input|Output|Append/.test(mode ?? '') ? '' : acc}${lock} As #$${none ? '' : ' Len = $'}`, a: none ? [nm, num] : [nm, num, rl], va: this.va });
  }
  print(r: string) {
    const fm = this.raw(), to = this.pop(), fmt = fm.k === 'i' ? printed(k => this.img.u8((fm.v >>> 0) + k)) : undefined;
    const f = fm.k === 'i' ? this.img.u8((fm.v >>> 0) + 2) & 0x0f : 0;
    if (!fmt || r === 'PrintObj' && false) { return void this.bad(`${r} at ${hex(this.va)} is not understood`); }
    const a = fmt.map(() => (f === 0xc ? this.take(16)[0] : f === 5 || f === 6 || f === 7 ? this.take(8)[0] : this.pop()));
    this.guard(undefined);
    this.out.push({ k: 'raw', t: (r === 'PrintObj' ? '$.Print ' : r === 'PrintFile' ? 'Print #$, ' : r === 'WriteFile' ? 'Write #$, ' : 'Input #$, ') + fmt.map(x => '$' + (x === 'nl' ? '' : ';')).join(' '), a: [to, ...a], va: this.va });
  }
  /** Fixed arrays: the lower bound and the size stand in a description the program carries. */
  construct(d: X, D: X) {
    if (d.k !== 'sp' || D.k !== 'i') { if (d.k === 'sp') this.arrays.add(d.x); return; }
    this.arrays.add(d.x);
    const at = D.v >>> 0, nd = this.img.u16(at);
    this.learn(this.slot(d.x), this.img.u32(at + 4));
    if (nd === 1) this.lbounds.set(show(this.slot(d.x)), this.img.i32(at + 0x14));
    const q = this.P.shape(at); if (q) this.shapes.set(d.x, q);
  }
  rtc(n: string, start: number) {
    if (n === 'rtDecFromVar') { const v = this.variant(this.raw()), d = this.pop(); this.giveV(d, CALL('CDec', [v], 'Var')); return this.done(); }
    if (n === 'rtcArray' || n === 'rtcSwitch') { const d = this.pop(), a = this.array(this.pop()); this.giveV(d, CALL(n === 'rtcArray' ? 'Array' : 'Switch', a, 'Var')); this.done(this.spOf(d)); this.argp = start; return; }
    if (n === 'rtcChoose') { const d = this.pop(), k = this.pop(), a = this.array(this.pop()); this.giveV(d, CALL('Choose', [k, ...a], 'Var')); this.done(this.spOf(d)); return; }
    const r = RTC[n];
    if (!r) { this.bad(`the runtime function ${n} is not known`); this.argp = this.floor; return this.done(); }
    if (n === 'rtcErrObj') return this.done(CALL('Err', [], 'Obj', '_ErrObject'));
    const waiting = (this.floor - start) / 4;
    let d: E | undefined, c = r.n;
    if (r.how === 'd') { d = this.pop(); c--; } else if (/^(Day|Month|Year|Hour|Minute|Second|Weekday)$/.test(r.vb) && waiting >= r.n + 1) d = this.pop();
    const a: E[] = [];
    const eights = /^(Sin|Cos|Tan|Atn|Exp|Log|Sqr)$/.test(r.vb) ? [0] : n === 'rtcDateAdd' ? [1] : /^(SLN|SYD|DDB|IPmt|PPmt|Pmt|PV|FV|NPer|Rate)$/.test(r.vb) ? [0, 1, 2, 3, 4] : [];
    for (let k = 0, w = 0; w < c; k++) { if (eights.includes(k) && w + 2 <= c) { a.push(this.take(8)[0]); w += 2; } else { const x = this.raw(); a.push(this.kindOf(n, k, x)); w++; } }
    const args = this.tidy(n, a), e = CALL(r.vb, args, r.t, r.cls);
    if (d) { this.giveV(d, { ...e, t: r.t } as E); return this.done(this.spOf(d)); }
    if (r.how === 'f') { const t = PUREF.test(r.vb) ? e : this.act(e); this.done(); this.fp.push(t); return; }
    if (r.how === 's') { this.guard(undefined); this.out.push(/=$/.test(r.vb) ? { k: 'raw', t: r.vb.replace('=', ' = $'), a: e.a, va: this.va } : { k: 'do', e, va: this.va }); return this.done(); }
    this.done(PUREF.test(r.vb) ? e : this.act(e));
  }
  /** Runtime functions take most arguments as Variants by address, and texts and numbers as they are. */
  kindOf(n: string, k: number, x: X): E {
    if (x.k === 'sp' || x.k === 'adr' || x.k === 'bin') { const v = this.variant(x); return v; }
    if (x.k === 'i') { const s = this.text(x.v >>> 0); if (s) return s; if ((x.v >>> 0) > this.img.imageBase + 0x1000 && this.img.isMapped(x.v >>> 0)) return this.global(x.v >>> 0, 'Var'); void n; void k; return x; }
    return this.val(this.plain(x, true));
  }
  late(r: string) {
    const cd = CDECL.test('__vba' + r), res = /Ld(Rf)?$/.test(r), st = /St(Ad)?$/.test(r), id = /LateId/.test(r), vr = /^Var/.test(r);
    const d = res ? this.pop() : undefined;
    const ox = this.raw(), o = vr ? this.variant(ox) : this.val(this.plain(ox, true));
    const mx = this.raw();
    let name = '?';
    if (id) { const disp = mx.k === 'i' ? mx.v : NaN, cls = 'cls' in o ? o.cls : undefined, c = cls ? classDisp(cls, disp) : undefined; name = c ?? (disp === 0 ? '' : extender(disp)); if (!c && disp) this.note('some members of library objects are shown by number (DispID_..), because the library\'s own file is needed for the names'); }
    else if (mx.k === 'i') name = this.img.wstr(mx.v >>> 0, 256); else this.bad(`a member at ${hex(this.va)} has no name`);
    const c = cd ? this.raw() : I(0), n = c.k === 'i' ? c.v : 0, a: E[] = [];
    if (/Named/.test(r)) this.bad(`a call with named arguments at ${hex(this.va)} is not understood`);
    let v: E | undefined;
    // when a member with an index is set, the value lies on top
    if (st && cd) { v = this.take(16)[0]; for (let k = 0; k < n; k++) a.unshift(this.take(16)[0]); } else if (st) v = /Ad$/.test(r) ? this.pop() : this.take(16)[0]; else for (let k = 0; k < n; k++) a.unshift(this.take(16)[0]);
    const e: E = { k: 'mem', o, n: name, a, g: res ? 'get' : 'call', t: 'Var' };
    if (st) this.set({ ...e, g: 'get' } as E, v!, { obj: /Ad$/.test(r) });
    else if (d) { this.giveV(d, e); return this.done(this.spOf(d)); }
    else { this.guard(undefined); this.out.push({ k: 'do', e, va: this.va }); }
    this.done();
  }
  loop(r: string) {
    this.guard(undefined);
    const lv = () => this.val(this.pop());
    if (r === 'VarForInit') { const c = lv(), t1 = this.raw(), t2 = this.raw(), st = this.variant(this.raw()), to = this.variant(this.raw()), fr = this.variant(this.raw()); void t1; void t2; return this.done(CALL('@for', [c, fr, to, st], 'Bool')); }
    if (r === 'VarForNext') { const c = lv(); this.raw(); this.raw(); return this.done(CALL('@next', [c], 'Bool')); }
    if (r === 'CyForInit') { const c = lv(), fr = this.take(8)[0], to = this.take(8)[0], st = this.take(8)[0]; return this.done(CALL('@for', [c, fr, to, st], 'Bool')); }
    if (r === 'CyForNext') { const c = lv(); this.take(8); this.take(8); return this.done(CALL('@next', [c], 'Bool')); }
    // the last two arguments are the item and what is gone through; the others belong to the helper
    if (/^(For|Next)Each/.test(r)) { const n = ARGS['__vba' + r], a: X[] = []; for (let k = 0; k < n; k++) a.push(this.raw()); const it = a.slice(r[0] === 'F' ? -2 : -1).map(x => (r.endsWith('Var') && !r.endsWith('CollVar') ? this.variant(x) : this.val(this.plain(x, true)))); return this.done(CALL(r[0] === 'F' ? '@each' : '@next', it, 'Bool')); }
    this.raw(); this.done();
  }
}

const PUREF = /^(Left|Right|Mid|Trim|LTrim|RTrim|UCase|LCase|Len|LenB|Asc|AscW|Chr|ChrW|Str|Val|Hex|Oct|Space|String|IsNull|IsEmpty|IsNumeric|IsDate|IsArray|IsObject|IsError|IsMissing|VarType|TypeName|RGB|QBColor|InStr|InStrRev|StrComp|Abs|Sgn|Int|Fix|Sin|Cos|Tan|Atn|Exp|Log|Sqr|Day|Month|Year|Hour|Minute|Second|Weekday|Replace|StrReverse|Join|Erl)\$?$/;

/** a + b, or a - b, with equal parts taken together: x + x * 2 is x * 3. */
function sum(a: E, b: E, t: Ty = 'I4', minus = false): E {
  if (b.k === 'i') { if (minus) b = I(-b.v, b.t); if (a.k === 'bin' && (a.op === '+' || a.op === '-') && a.r.k === 'i') { const c = (a.op === '+' ? a.r.v : -a.r.v) + b.v; return c ? BIN(c < 0 ? '-' : '+', a.l, I(Math.abs(c), a.r.t), t) : a.l; } return b.v < 0 && b.v !== -2147483648 ? BIN('-', a, I(-b.v, b.t), t) : b.v ? BIN('+', a, b, t) : a; }
  if (a.k === 'i' && !minus) return sum(b, a, t);
  const one = (e: E): [E, number] => (e.k === 'bin' && e.op === '*' && e.r.k === 'i' ? [e.l, e.r.v] : [e, 1]);
  const [x, p] = one(a), [y, q] = one(b);
  if (show(x) === show(y) && x.k !== 'i' && (p !== 1 || q !== 1 || !minus)) { const c = p + (minus ? -q : q); if (c > 0) return c === 1 ? x : BIN('*', x, I(c), t); }
  return BIN(minus ? '-' : '+', a, b, t);
}
interface Term { c: number; f: E[] }
/** An address as a sum of products: { terms, constant } */
export function terms(e: E): { t: Term[]; k: number } | undefined {
  if (e.k === 'i') return { t: [], k: e.v };
  const exp = (e as Fact).exp; if (exp) return terms(exp);
  if (e.k === 'bin' && (e.op === '+' || e.op === '-')) { const a = terms(e.l), b = terms(e.r); if (!a || !b) return undefined; const s = e.op === '+' ? 1 : -1; return { t: merge([...a.t, ...b.t.map(x => ({ c: s * x.c, f: x.f }))]), k: a.k + s * b.k }; }
  if (e.k === 'bin' && e.op === '*') { const a = terms(e.l), b = terms(e.r); if (!a || !b || a.t.length * b.t.length > 40) return { t: [{ c: 1, f: [e] }], k: 0 }; const r: Term[] = []; for (const x of a.t) { for (const y of b.t) r.push({ c: x.c * y.c, f: [...x.f, ...y.f] }); if (b.k) r.push({ c: x.c * b.k, f: x.f }); } if (a.k) for (const y of b.t) r.push({ c: a.k * y.c, f: y.f }); return { t: merge(r), k: a.k * b.k }; }
  if (e.k === 'un' && e.op === '-') { const a = terms(e.e); return a && { t: a.t.map(x => ({ c: -x.c, f: x.f })), k: -a.k }; }
  return { t: [{ c: 1, f: [e] }], k: 0 };
}
function merge(t: Term[]): Term[] { const m = new Map<string, Term>(); for (const x of t) { const k = x.f.map(y => show(y)).sort().join('*'); const h = m.get(k); if (h) h.c += x.c; else m.set(k, { ...x }); } return [...m.values()].filter(x => x.c); }
function gcd(a: number[]): number { let g = 0; for (let x of a) { x = Math.abs(x); while (x) [g, x] = [x, g % x]; } return g || 1; }
/** base + constant */
function split(a: E): { b?: E; c: number } { const t = terms(a); if (!t || t.t.length !== 1 || t.t[0].c !== 1 || t.t[0].f.length !== 1) return { c: 0 }; return { b: t.t[0].f[0], c: t.k }; }
/** Does writing d make the variable x hold another array or object? Writing into an element or a field does not. */
const moves = (x: E, d: E): boolean => x.k === 'var' && d.k === 'var' && x.n === d.n;
/** Could writing d change what x reads? */
function clash(x: E, d: E): boolean {
  if (x.k === 'var' && d.k === 'var') return x.n === d.n;
  if (d.k === 'fld' || d.k === 'ix') { const r = root(d); if (x.k === 'var') return !!r && x.n === r; return x.k === 'fld' || x.k === 'ix'; }
  if (d.k === 'mem') return false;
  return false;
}
function root(e: E): string | undefined { while (e.k === 'fld' || e.k === 'ix') e = e.k === 'fld' ? e.o : e.a; return e.k === 'var' && e.slot !== 8 ? e.n : undefined; }
export { kids, walk, BAD, CONV };
