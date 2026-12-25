// P-code -> statements. Each instruction of the P-code machine has one exact meaning;
// this file gives it. The machine keeps values on a stack, numbers with a decimal part on
// the floating point unit, and "the current object" in a register (`pr`).
// The reader checks itself: every jump must land on an instruction, the stack must be
// empty where a branch or a routine ends, and nothing may be taken from an empty stack.
// A failed check is reported in `why` and the routine is marked INCOMPLETE.

import table from './vblens/data/pcode-opcodes.json' with { type: 'json' };
import { BAD, BIN, CALL, F, I, STR, W, map, negate, show, walk } from './ir.ts';
import type { Block, E, S, T, Ty } from './ir.ts';
import type { Proc, Program } from './project.ts';
import { TY, extender, hex } from './project.ts';
import { RTC } from './rtc.ts';
import { CONV, Reader, WIDTH, classDisp, cmpMode } from './reader.ts';

type Row = [number, string, string, number, number, string, number];
const TABLE = table as unknown as Row[][];
export interface Ins { at: number; len: number; op: number; mn: string; w: number[] } // w: the operand words, unsigned 16-bit

/** Lengths the published table has wrong or leaves out (in bytes, after the opcode). */
const FIX: Record<string, number> = { NextEachVar: 4, NextEachCollVar: 4, NextEachCollAd: 4, LitVar_Null: 2, LitVarCy: 10, LitVarDate: 10 };
const VARLEN = /^(FFree(Str|Ad|Var)|OnGoto|OnGosub)$/;

export function decode(b: Uint8Array): { ins: Ins[]; bad?: string } {
  const ins: Ins[] = [];
  let p = 0, far = 0;
  while (p < b.length) {
    const at = p;
    let op = b[p++], t = 0;
    if (op >= 0xfb) { t = op - 0xfa; op = b[p++]; }
    const row = TABLE[t]?.[op];
    if (!row || row[1] === 'Unknown' || row[1] === 'InvalidExcode') return { ins, bad: `instruction ${t}:${hex(op)} at ${hex(at)} is not known` };
    const mn = row[1].replace('=', '');
    let n = FIX[mn] ?? (row[0] < 0 ? -1 : row[0] - 1);
    if (VARLEN.test(mn) || n < 0) n = 2 + (b[p] | b[p + 1] << 8);
    if (p + n > b.length) return { ins, bad: `the code ends inside an instruction at ${hex(at)}` };
    const w: number[] = [];
    if (n % 2 === 1) w.push(b[p]);
    for (let q = p + (n % 2); q < p + n; q += 2) w.push(b[q] | b[q + 1] << 8);
    p += n;
    ins.push({ at, len: p - at, op: t << 8 | op, mn, w });
    for (const x of jumps(ins[ins.length - 1])) far = Math.max(far, x);
    if (/^(ExitProc|Branch$|End$|Return$|Resume$)/.test(mn) && p > far && (b.length - p < 4 || !rest(b, p))) break;
  }
  return { ins };
}
/** Is there more code after p? Only padding (zero bytes) may follow the last instruction. */
function rest(b: Uint8Array, p: number): boolean { for (let q = p; q < b.length; q++) if (b[q]) return true; return false; }

export function jumps(i: Ins): number[] {
  if (/^(Branch|Gosub$)/.test(i.mn)) return [i.w[0]];
  if (/^(For|Next)/.test(i.mn) || /^ExitFor/.test(i.mn)) return [i.w[i.w.length - 1]];
  if (/^On(Goto|Gosub)$/.test(i.mn)) return i.w.slice(1);
  if (i.mn === 'OnErrorGoto') return i.w[0] && i.w[0] < 0xfffd ? [i.w[0]] : [];
  if (i.mn === 'Resume') return i.w[0] < 0xfffd ? [i.w[0]] : [];
  return [];
}
const s16 = (v: number) => (v << 16) >> 16;
const s32 = (lo: number, hi: number) => (lo | hi << 16) | 0;

export interface Lifted { blocks: Block[]; entry: number; why: string[]; result?: number; names: Map<number, string>; types: Map<number, Ty>; decl: string[]; temps: Set<number>; sure: Set<number>; handlers: number[]; isFunc: boolean }

const BINOP: [RegExp, string][] = [[/^Add/, '+'], [/^Sub/, '-'], [/^Mul/, '*'], [/^Div/, '/'], [/^IDv/, '\\'], [/^Mod/, 'Mod'], [/^Pwr/, '^'], [/^And/, 'And'], [/^Or/, 'Or'], [/^Xor/, 'Xor'], [/^Eqv/, 'Eqv'], [/^Imp(UI1|I2|I4|Var)/, 'Imp'], [/^Concat/, '&'],
  [/^Eq/, '='], [/^Ne(?!w|xt)/, '<>'], [/^Lt/, '<'], [/^Le/, '<='], [/^Gt/, '>'], [/^Ge(?!t)/, '>='], [/^Like/, 'Like']];

export class PReader extends Reader {
  code: Uint8Array; base: number; pool: number; ins: Ins[] = [];
  ptr = new Map<number, E>();

  constructor(P: Program, proc: Proc, recs: Set<string>) {
    super(P, proc, recs);
    const { img } = P;
    const d = proc.key, size = img.u16(d + 8);
    this.base = d - size; this.code = img.slice(this.base, size);
    this.pool = img.u32(img.u32(d) + 0x34);
    this.own = P.objByInfo.get(img.u32(d));
    this.isObj = !!this.own && this.own.o.kind !== 'Module';
    this.setup(img.u16(d + 4));
  }

  // ---- the frame --------------------------------------------------------------------

  private setup(argBytes: number) {
    const { ins, bad } = decode(this.code);
    this.ins = ins;
    if (bad) this.why.push(bad);
    const cb = ins.filter(i => /^ExitProc(Frame)?Cb/.test(i.mn));
    this.isFunc = cb.length > 0 || ins.some(i => /^ExitProc(I2|I4|R4|R8|Cy|Str|Ad|Var|UI1)$/.test(i.mn));
    const fr = cb.find(i => /Frame/.test(i.mn));
    if (fr) { this.result = s16(fr.w[0]); this.frameRec = fr.w[1]; } // a function that returns a record
    else if (cb.length) {
      const i = cb[0], n = /Hresult/.test(i.mn) ? i.w[i.w.length - 1] : 16;
      if (n) this.result = -(0x84 + (n === 1 ? 2 : n));
    }
    // a routine of a module that no one calls by name: a value written to the place of a result and never read may be the result
    const back = this.P.returns.get(this.proc.key);
    if (!back && !this.isObj && !cb.length && this.proc.kind !== 'main') for (const [s, t] of [[-0x88, 'I4'], [-0x86, 'I2']] as [number, Ty][]) {
      const w = ins.filter(i => /^FSt/.test(i.mn) && s16(i.w[0]) === s), all = ins.filter(i => i.w.length && /^(F|ILd|IStr?|For|Next|LitVar|CVar|PopTmp)/.test(i.mn) && !/^FMem/.test(i.mn) && s16(i.w[0]) === s);
      if (w.length && w.length === all.length) this.guess = `var_${hex(-s)}`; void t;
    }
    if (back && this.result === undefined) { this.isFunc = true; this.result = -(0x84 + (back === 'I2' || back === 'UI1' ? 2 : back === 'R8' || back === 'Cy' ? 8 : 4)); this.types.set(this.result, back === 'I4' ? '' : back); }
    for (const i of ins) {
      if (/^(ILd|ISt)/.test(i.mn) && i.op !== 0x6c && s16(i.w[0]) > 8) this.byref.add(s16(i.w[0]));
      if (/^(FSt|FMove)/.test(i.mn)) this.stores.set(s16(i.w[0]), (this.stores.get(s16(i.w[0])) ?? 0) + 1);
      // slots only the compiler uses: made for one statement and freed at its end
      if (/^(LitVar|CVar|PopTmp|For|AryDescTemp|CStrVarVal|CVarUnk|LateMem.*LdVar|LateId.*LdVar|VarLate.*Ld|VarIndexLd)/.test(i.mn) && i.w.length && s16(i.w[0]) < 0) this.temps.add(s16(i.w[0]));
      if (/^FFree1/.test(i.mn)) this.temps.add(s16(i.w[0]));
      if (/^FFree(Str|Ad|Var)$/.test(i.mn)) for (const w of i.w.slice(1)) this.temps.add(s16(w));
    }
    // the compiler gives the routine's own variables the first slots and its helpers the rest
    // the result of a Declare waits in a helper while the error number is saved
    ins.forEach((i, k) => { if (/^FSt/.test(i.mn) && ins[k + 1]?.mn === 'GetLastError' && ins[k + 2]?.w[0] === i.w[0]) this.temps.add(s16(i.w[0])); });
    this.findRecords();
    // With on a record keeps its address in a helper, and clears it at the end
    const addr = new Set<number>(), other = new Set<number>(), zero: number[] = [];
    ins.forEach((i, k) => {
      if (!/^FSt(R4|I4|Ad)$/.test(i.mn)) return;
      const q = ins[k - 1], s = s16(i.w[0]);
      if (q && /^(FLdRf|Ary1?LdRf|AryInRecLdRf|F?MemLdRf|ImpAdLdRf)/.test(q.mn)) addr.add(s); else if (q?.mn === 'LitI4' && !q.w[0] && !q.w[1]) zero.push(i.at, s); else other.add(s);
    });
    for (const s of addr) if (!other.has(s)) this.ptrs.add(s);
    for (let k = 0; k < zero.length; k += 2) if (this.ptrs.has(zero[k + 1])) this.zeros.add(zero[k]);
    this.sure = new Set(this.temps);
    const own = [...this.temps].filter(t => t < 0);
    const top = own.length ? Math.max(...own) : -0x10000;
    this.stores.forEach((_, s) => { if (s < top) this.temps.add(s); });
    if (this.result !== undefined) this.temps.delete(this.result);
    // arguments
    let off = 0xc;
    const a = this.proc.args;
    if (!this.isObj && this.isFunc && cb.length) off += 4;
    if (a) for (const x of a) {
      this.names.set(off, x.n);
      if (x.ref || x.ary) this.byref.add(off);
      if (x.t !== 'Object') this.types.set(off, TY[x.t] ?? '');
      if (x.cls) this.classes.set(off, x.cls);
      off += x.ref || x.ary ? 4 : 4 * (WIDTH[TY[x.t] ?? ''] ?? 1);
    } else {
      const end = 8 + argBytes - (this.isFunc && cb.length && this.isObj ? 4 : 0);
      for (; off < end; off += 4) this.names.set(off, `arg_${hex(off)}`);
    }
    // an event of a control array hands over the element's number first
    if (a && this.proc.kind === 'event' && off + 4 === 8 + argBytes && a[0]?.n !== 'Index') { this.proc.args = [{ n: 'Index', t: 'Integer', ref: true }, ...a]; this.names.clear(); this.byref.clear(); return this.setup(argBytes); }
    if (a && off + (this.isFunc && this.isObj ? 4 : 0) !== 8 + argBytes) this.why.push('its argument list does not match the size of its arguments');
  }

  private findRecords() {
    if (this.frameRec) this.records.set(this.result!, this.frameRec);
    const { img } = this.P, ins = this.ins, made = new Set(ins.filter(i => /^Destruct(Ansi)?OFrame$/.test(i.mn)).map(i => s16(i.w[0])));
    ins.forEach((i, k) => {
      if (!/^(CRec|AssignRecord|DestructRecord|(Get|Put)RecOwn[34]|CopyBytes(Zero)?$)/.test(i.mn)) return;
      const c = this.cp(i.w[0]), size = /^CopyBytes/.test(i.mn) ? i.w[0] : img.isMapped(c) ? img.u16(c + 2) : 0;
      for (let q = k - 1; q >= k - 2 && q >= 0; q--) { if (ins[q].mn !== 'FLdRfVar') break; const s = s16(ins[q].w[0]); if (s < 0 && size > 0 && s + size <= -0x84 + 4 && !made.has(s)) this.records.set(s, Math.max(size, this.records.get(s) ?? 0)); }
    });
    this.records.forEach((n, s) => { for (const t of [...this.temps]) if (t >= s && t < s + n) this.temps.delete(t); });
  }
  pop(): E { const v = this.st.pop(); return v ? v.e : this.bad(`a value is missing at ${hex(this.va)}`); }
  fpop(): E {
    if (this.fp.length) return this.fp.pop()!;
    // a Declare that returns a number leaves it on the floating point unit
    const last = this.out[this.out.length - 1];
    if (last?.k === 'do' && (last.e.k === 'call' || last.e.k === 'mem')) { this.out.pop(); if (last.to) this.P.returns.set(last.to, 'R8'); return last.e; }
    return this.bad(`a number is missing at ${hex(this.va)}`);
  }
  take(bytes: number): E[] {
    const a: E[] = [];
    let n = bytes / 4;
    while (n > 0 && this.st.length) { const v = this.st.pop()!; a.push(v.e); n -= v.n; }
    if (n !== 0) this.bad(`the arguments of the call at ${hex(this.va)} do not add up`);
    return a;
  }
  cp(i: number): number { return this.P.img.u32(this.pool + 4 * i); }

  // ---- blocks -------------------------------------------------------------------------

  run(): Lifted {
    const { ins } = this;
    const starts = new Set<number>([0]), handlers: number[] = [];
    const at = new Map(ins.map((x, k) => [x.at, k]));
    for (const i of ins) {
      for (const j of jumps(i)) { starts.add(j); if (!at.has(j)) this.bad(`a jump goes to ${hex(j)}, which is not an instruction`); }
      if (i.mn === 'OnErrorGoto' && jumps(i).length) handlers.push(jumps(i)[0]);
      if (/^(Branch|ExitProc|End$|Return$|Resume$|For(?!Each.*$)|For|Next|Gosub|On(Goto|Gosub)|ExitFor)/.test(i.mn)) starts.add(i.at + i.len);
    }
    // statements that only tidy up belong to the statement before them
    const blocks: Block[] = [];
    let cur: Block | undefined, dead = false;
    for (let k = 0; k < ins.length; k++) {
      const i = ins[k];
      this.va = i.at;
      if (starts.has(i.at)) {
        if (cur) this.close(cur, { k: 'go', to: i.at });
        cur = { id: i.at, s: [], t: { k: 'ret' } };
        this.out = cur.s; blocks.push(cur); dead = false;
      }
      if (dead || !cur) { this.bad(`code at ${hex(i.at)} can never run`); continue; }
      const next = i.at + i.len;
      let t: T | undefined;
      try { t = this.step(i, next); } catch (e) { this.bad(`${i.mn} at ${hex(i.at)}: ${(e as Error).message}`); }
      if (t) { this.close(cur, t); cur = undefined; dead = !starts.has(next); if (dead && k + 1 < ins.length) starts.add(next); }
    }
    if (cur) { this.close(cur, { k: 'ret' }); this.bad('the code runs past its end'); }
    // a slot that only ever receives the results of calls is a helper too
    for (const g of this.given) if (!this.stores.get(g) && g !== this.result) { this.temps.add(g); this.sure.add(g); }
    // A text or Variant handed over by value is copied first: the copy is the argument itself.
    const seen = new Map<number, number>();
    const count = (e: E) => { const f = (x: E) => { if (x.k === 'var' && x.slot !== undefined && x.slot > 8) seen.set(x.slot, (seen.get(x.slot) ?? 0) + 1); }; walk(e, f); };
    for (const b of blocks) { for (const s of b.s) { if (s.k === 'set') { count(s.d); count(s.e); } else if (s.k === 'do') count(s.e); else if (s.k === 'raw') s.a.forEach(count); } if (b.t.k === 'if') count(b.t.c); else if (b.t.k === 'for') { b.t.a.forEach(count); count(b.t.ctr); } else if (b.t.k === 'on') count(b.t.e); }
    const first = blocks[0]?.s ?? [], same = new Map<number, string>();
    while (first[0]?.k === 'line') first.shift();
    for (;;) {
      const s = first.find(x => x.k !== 'line');
      if (s?.k !== 'set' || s.d.k !== 'var' || s.d.slot === undefined || s.d.slot >= 0 || s.e.k !== 'var' || (s.e.slot ?? 0) <= 8 || seen.get(s.e.slot!) !== 1 || same.has(s.d.slot) || starts.has(-1)) break;
      if (jumps(ins[0]).length) break;
      same.set(s.d.slot, s.e.n); if (s.d.t) this.types.set(s.e.slot!, s.d.t); this.temps.delete(s.d.slot); this.sure.delete(s.d.slot);
      first.splice(first.indexOf(s), 1);
    }
    if (same.size) {
      const f = (e: E) => map(e, x => (x.k === 'var' && x.slot !== undefined && same.has(x.slot) ? { ...x, n: same.get(x.slot)!, slot: 1000 - x.slot } : undefined));
      for (const b of blocks) { b.s = b.s.map(s => (s.k === 'set' ? { ...s, d: f(s.d), e: f(s.e) } : s.k === 'do' ? { ...s, e: f(s.e) } : s.k === 'raw' ? { ...s, a: s.a.map(f) } : s)); if (b.t.k === 'if') b.t.c = f(b.t.c); else if (b.t.k === 'for') { b.t.a = b.t.a.map(f); b.t.ctr = f(b.t.ctr); } else if (b.t.k === 'on') b.t.e = f(b.t.e); }
    }
    return { blocks, entry: 0, why: this.why, result: this.result, names: this.names, types: this.types, decl: this.decl, temps: this.temps, sure: this.sure, handlers, isFunc: this.isFunc };
  }
  private close(b: Block, t: T) {
    b.t = t;
    if (this.st.length || this.fp.length) { this.bad(`values are left over at ${hex(this.va)}`); if (process.env.DBG) console.log('LEFT', this.proc.name, hex(this.va), this.st.map(v => show(v.e)), this.fp.map(v => show(v))); this.st = []; this.fp = []; }
    this.pr = undefined;
  }

  // ---- calls ----------------------------------------------------------------------------

  ownCall(q: Proc, o: E | undefined, mode: string) {
    const { img } = this.P;
    const d = q.key, bytes = img.u16(d + 4) - 4; // without the object
    const target = this.P.objs[q.obj];
    const mod = !target || target.o.kind === 'Module';
    const known = this.P.returns.get(d);
    let a = this.take(bytes);
    const ends = decode(img.slice(d - img.u16(d + 8), img.u16(d + 8))).ins;
    const fn = ends.some(i => /^ExitProc(Frame)?Cb/.test(i.mn));
    let ret: E | undefined;
    if (fn) ret = mod ? a.shift() : a.pop();
    if (a.length) a = this.spread(a);
    a = a.map(x => this.arg(x));
    const other = q.obj !== this.proc.obj && !(o && o.k === 'var' && o.slot === 8);
    const e: E = o && !(o.k === 'var' && o.slot === 8) ? { k: 'mem', o, n: q.name, a, g: 'call', t: TY[q.ret ?? ''] ?? '' } : CALL((other && mod && target ? target.o.name + '.' : '') + q.name, a, TY[q.ret ?? ''] ?? '');
    if (q.prop && (q.prop === 'Let' || q.prop === 'Set')) { const v = a.pop()!; return void this.set({ k: 'mem', o: o ?? this.slot(8), n: q.name, a, g: 'get' }, v, { obj: q.prop === 'Set' }); }
    if (ret) return this.give(ret, e);
    { const m = /^ImpAdCall(I2|I4|Ad|UI1|Str|Cy|R4|R8)$/.exec(mode); if (m) return void this.push({ ...e, t: known ?? '' } as E, WIDTH[m[1]] ?? 1); }
    this.out.push({ k: 'do', e, va: this.va, to: mod ? d : undefined });
  }

  private import_(ci: number, bytes: number, mn: string) {
    const { P } = this;
    const a = this.cp(ci);
    const dec = P.declareAt(a), d = dec ? 0 : P.descriptor(a);
    if (d) { const q = P.procs.get(d); if (!q) return void this.bad(`a call at ${hex(this.va)} goes to an unknown routine`);
      const isMod = P.objs[q.obj]?.o.kind === 'Module' || q.obj < 0;
      if (!isMod) { const me = this.st.pop()?.e; return this.ownCall(q, me && this.val(me), mn); }
      return this.ownCall(q, undefined, mn); }
    const args = this.take(bytes);
    const res = (e: E) => { if (/FPR/.test(mn) || /Hresult|NonVirt|CbFrame/.test(mn)) this.out.push({ k: 'do', e, va: this.va }); else this.push(e, WIDTH[/(I2|I4|Ad|UI1|Str|Cy|R4|R8)$/.exec(mn)?.[1] ?? ''] ?? 1); };
    if (dec) return res(CALL(dec, args.map(x => this.arg(x)), /Str$/.test(mn) ? 'Str' : /I2$/.test(mn) ? 'I2' : 'I4'));
    const name = P.importAt(a);
    if (!name) return void res(this.bad(`a call at ${hex(this.va)} goes to an unknown address`));
    const r = RTC[name];
    if (name === 'rtDecFromVar') return this.give(args[1], CALL('CDec', [this.val(args[0])], 'Var'));
    if (name === 'VarPtr') { const x = args[0]; return res(CALL(x.k === 'adr' ? 'VarPtr' : x.t === 'Obj' ? 'ObjPtr' : 'StrPtr', [this.val(x)], 'I4')); }
    if (!r) { if (/^(rt|__vba)/.test(name)) this.bad(`the runtime function ${name} is not known`); return res(CALL(name, args.map(x => this.val(x)))); }
    let rest = args;
    if (/^rtc(Switch|Choose)$/.test(name)) { const list = this.array(args[args.length - 1]); return this.give(args[0], CALL(r.vb, [...args.slice(1, -1).map(x => this.val(x)), ...list], 'Var')); }
    if (r && r.how === 'r' && args.length === r.n + 1) return this.give(args[0], CALL(r.vb, this.tidy(name, args.slice(1)), r.t)); // the form that returns a Variant
    if (name === 'rtcArray') { const list = this.array(args[1] ?? args[0]); return this.give(args[0], CALL('Array', list, 'Var')); }
    if (name === 'rtcCallByName' && args.length > 4) { const list = this.array(args[4]); rest = [...args.slice(0, 4), ...list]; }
    if (r.how === 'd') { const d2 = rest[0]; return this.give(d2, CALL(r.vb, this.tidy(name, rest.slice(1)), 'Var')); }
    const e = CALL(r.vb, this.tidy(name, rest), r.t, r.cls);
    if (r.how === 'f') return void this.fp.push(e);
    if (r.how === 's') return void this.out.push(/=$/.test(r.vb) ? { k: 'raw', t: r.vb.replace('=', ' = $'), a: e.a, va: this.va } : { k: 'do', e, va: this.va });
    return res(e);
  }
  // ---- instructions -----------------------------------------------------------------------

  private step(i: Ins, next: number): T | undefined {
    const mn = i.mn, w = i.w, a = s16(w[0] ?? 0);
    const ty = (): Ty => { const m = /(UI1|I2|I4|R4|R8|Cy|Str|Ad|Var)(?=$|Rf|Copy|Func|NoPop|Tmp)/.exec(mn); return m ? (m[1] === 'Ad' ? 'Obj' : m[1] as Ty) : /FPR4/.test(mn) ? 'R4' : /FPR8/.test(mn) ? 'R8' : ''; };
    if (mn === 'LargeBos') return void this.out.push({ k: 'line', va: this.va });
    // ---- nothing happens
    if (/^(LargeBos|GetLastError|ZeroRetVal|ZeroRetValVar|AryLock|AryUnlock|HardType|CRec2Ansi|CRec2Uni|CRecAnsi2Uni|CRecUni2Ansi|DestructAnsiOFrame|DestructOFrame|DestructRecord|SetLastError|CheckType|CheckTypeVar|VerifyVarObj|VerifyPVarObj|AddRef|EraseNoPop|FreeStrNoPop|FreeVarNoPop|FreeAdNoPop)$/.test(mn)) {
      if (mn === 'AryLock') this.helper(a);
      if (/^CRec/.test(mn)) this.rec(mn);
      if (mn === 'DestructAnsiOFrame' || mn === 'DestructOFrame') this.helper(a);
      return;
    }
    if (/^FFree1/.test(mn)) return void this.out.push({ k: 'free', slots: [a], va: this.va });
    if (/^FFree(Str|Ad|Var)$/.test(mn)) return void this.out.push({ k: 'free', slots: w.slice(1).map(s16), va: this.va });
    // ---- constants
    if (mn === 'LitI2' || mn === 'LitI2_Byte') return void this.push(I(mn === 'LitI2' ? a : (w[0] << 24) >> 24, 'I2'));
    if (mn === 'LitI4') return void this.push(I(s32(w[0], w[1])));
    if (mn === 'LitStr') return void this.push(this.lit(w[0]));
    if (mn === 'LitNothing') return void this.push(W('Nothing'));
    if (mn === 'LitI2FP') return void this.fp.push(F(a, 'R4'));
    if (mn === 'LitR4FP') return void this.fp.push(F(this.f32(w), 'R4'));
    if (mn === 'LitDate' || mn === 'LitR8FP') return void this.fp.push(F(this.f64(w), 'R8'));
    if (mn === 'LitR8') return void this.push(F(this.f64(w), 'R8'), 2);
    if (mn === 'LitCy') return void this.push(this.eight(w), 2);
    if (mn === 'LitCy4') return void this.push(F(s32(w[0], w[1]) / 10000, 'Cy'), 2);
    if (/^LitVar/.test(mn)) {
      const r = w.slice(1);
      const v: E = /Missing/.test(mn) ? { k: 'miss' } : /TRUE/.test(mn) ? W('True') : /FALSE/.test(mn) ? W('False') : /Null/.test(mn) ? W('Null') : /Empty/.test(mn) ? W('Empty') : /Str/.test(mn) ? this.lit(r[0]) : /UI1/.test(mn) ? I(r[0] & 255, 'UI1') : /I2/.test(mn) ? I(s16(r[0]), 'I2') : /I4/.test(mn) ? I(s32(r[0], r[1])) : /R4/.test(mn) ? F(this.f32(r), 'R4') : /R8/.test(mn) ? F(this.f64(r), 'R8') : /Cy/.test(mn) ? F(this.cy(r), 'Cy') : /Date/.test(mn) ? F(this.f64(r), 'Date') : this.bad(`${mn} is not known`);
      this.set(this.slot(a, 'Var'), v);
      return void this.push({ k: 'adr', e: this.slot(a, 'Var') });
    }
    // ---- the current object
    if (mn === 'FLdPrThis') return void (this.pr = this.slot(8));
    if (mn === 'FLdPr') return void (this.pr = this.ptr.get(a) ?? this.slot(a));
    if (mn === 'ILdPr') return void (this.pr = this.slot(a));
    if (mn === 'ImpAdLdPr') return void (this.pr = this.global(this.cp(w[0]), 'Obj'));
    if (mn === 'MemLdPr') return void (this.pr = this.at(this.pr, w[0], 'Obj'));
    if (mn === 'FMemLdPr') return void (this.pr = this.at(this.fbase(a), w[1], 'Obj'));
    if (mn === 'LdPrVar') return void (this.pr = this.val(this.pop()));
    if (mn === 'LdPrUnkVar') return void (this.pr = this.val(this.pop()));
    if (/^NewIfNull(Pr|Ad|Rf)$/.test(mn)) {
      const v = this.val(this.pop()), c = this.P.classRef(this.cp(w[0]));
      let e: E = v;
      if (c?.cls === '@Global') e = { k: 'var', n: '@Global', t: 'Obj', cls: '_Global' };
      else if (c?.own && c.own.o.kind !== 'Class' && v.k === 'var' && v.slot === undefined) { const g = (v as { ga?: number }).ga; if (g) this.P.globals.set(g, { n: c.own.o.name, cls: c.own.o.name }); e = { k: 'var', n: c.own.o.name, t: 'Obj', cls: c.own.o.name }; }
      else if (c) {
        if (v.k === 'var') { e = { ...v, cls: c.cls }; if (v.slot !== undefined) { this.classes.set(v.slot, c.cls); this.types.set(v.slot, 'Obj'); this.names.set(v.slot, v.n); } this.auto(v, c.cls); }
      } else this.bad(`a new object at ${hex(this.va)} has an unknown class`);
      if (mn === 'NewIfNullPr') this.pr = e; else this.push(mn === 'NewIfNullRf' ? { k: 'adr', e } : e);
      return;
    }
    if (mn === 'New') { const c = this.P.classRef(this.cp(w[0])); return void this.push(c ? { k: 'new', c: c.cls } : this.bad(`a new object at ${hex(this.va)} has an unknown class`)); }
    if (/^CastAd(Var)?$/.test(mn)) return;
    // ---- frame
    if (/^FLdRf(Var)?$/.test(mn)) return void this.push({ k: 'adr', e: this.place(a) });
    if (mn === 'ILdRf') return void this.push(a > 8 && this.byref.has(a) ? { k: 'adr', e: this.slot(a) } : this.ptr.get(a) ?? this.slot(a));
    if (/^(ILdRfDarg)$/.test(mn)) return void this.push({ k: 'adr', e: this.slot(a, 'Var') });
    if (/^ILdDarg$/.test(mn)) return void this.push(this.slot(a, 'Var'), 4);
    if (/^FLdZeroA/.test(mn)) return void this.push(this.slot(a));
    if (/^FDup/.test(mn)) { this.helper(s16(w[1])); return void this.set(this.slot(s16(w[1])), this.slot(a), { tmp: true }); }
    if (/^[FI]LdFPR/.test(mn)) return void this.fp.push(this.slot(a, ty()));
    if (/^[FI]Ld/.test(mn)) { const t = ty(); return void this.push(this.slot(a, t === 'R4' || t === 'Obj' || t === 'I4' ? '' : t), WIDTH[t] ?? 1); }
    if (/^[FI]StFPR/.test(mn)) return void this.set(this.slot(a, ty()), this.fpop());
    if (/^(FSt|ISt)(I2|I4|R4|R8|Cy|UI1|Str|Ad|Var|Darg|VarAd|VarUnk|DargAd|DargUnk)/.test(mn)) {
      const noPop = /NoPop/.test(mn);
      const v = noPop ? this.st[this.st.length - 1]?.e ?? this.bad(`a value is missing at ${hex(this.va)}`) : /^FSt(R8|Cy)|^ISt(R8|Cy)/.test(mn) ? this.take(8)[0] : this.pop();
      const obj = /(Ad|Unk|Obj)(Func|NoPop|$)/.test(mn) && !/VarCopyObj/.test(mn);
      const t: Ty = /Str/.test(mn) ? 'Str' : /Var|Darg/.test(mn) ? 'Var' : obj ? 'Obj' : /R4|I4|R8|Cy/.test(mn) ? this.word(v) : ty();
      const d = this.slot(a, t);
      if (this.zeros.has(i.at)) return;
      if (this.ptrs.has(a) && v.k === 'adr') return void this.ptr.set(a, v);
      this.classOf(d, v);
      if (t === 'Str' && v.k === 'i' && v.v === 0) return void this.set(d, W('vbNullString'));
      this.set(d, v, { obj: obj || (/Var/.test(mn) && this.val(v).t === 'Obj') });
      if (noPop && this.st.length) this.st[this.st.length - 1].e = { ...d, t: this.val(v).t || t } as E; // the value now lives in the slot
      return;
    }
    if (mn === 'FStVarZero' || mn === 'FStVarNoPop') { if (mn === 'FStVarZero') this.set(this.slot(a, 'Var'), this.pop()); return; }
    // ---- fields
    if (/^F?MemLdRf(Var)?$/.test(mn)) { const f = mn[0] === 'F'; return void this.push({ k: 'adr', e: this.at(f ? this.fbase(a) : this.pr, f ? w[1] : w[0], '') }); }
    if (/^F?MemLd/.test(mn)) {
      const f = mn[0] === 'F', t = ty(), e = this.at(f ? this.fbase(a) : this.pr, f ? w[1] : w[0], t === 'R4' || t === 'I4' || t === 'Str' ? '' : t);
      return void (/FPR/.test(mn) ? this.fp.push(e) : this.push(e, WIDTH[t] ?? 1));
    }
    if (/^F?MemSt/.test(mn)) {
      const f = mn[0] === 'F', t = ty();
      const v = /FPR/.test(mn) ? this.fpop() : /(R8|Cy)$/.test(mn) ? this.take(8)[0] : this.pop();
      const obj = /(Ad|Unk)(Func)?$/.test(mn);
      return void this.set(this.at(f ? this.fbase(a) : this.pr, f ? w[1] : w[0], /R4|I4|R8|Cy/.test(mn) ? this.word(v) : obj ? 'Obj' : t), v, { obj });
    }
    // ---- variables of modules
    if (/^ImpAdLdRf$/.test(mn)) { const g = this.cp(w[0]); const q = !this.P.img.importsByIat.has(g) && this.P.descriptor(g) ? this.P.procs.get(this.P.descriptor(g)) : undefined; if (q) return void this.push(W(`AddressOf ${q.name}`)); return void this.push({ k: 'adr', e: { ...this.global(g, ''), ...(this.global(g, '') as { n: string }).n.startsWith('global_') ? {} : {} } as E }); }
    if (/^ImpAdLd/.test(mn)) { const t = ty(), e = this.global(this.cp(w[0]), t === 'I4' ? '' : t); return void (/FPR/.test(mn) ? this.fp.push(e) : this.push(e, WIDTH[t] ?? 1)); }
    if (/^ImpAdSt/.test(mn)) { const v = /FPR/.test(mn) ? this.fpop() : /(R8|Cy)$/.test(mn) ? this.take(8)[0] : this.pop(); return void this.set(this.global(this.cp(w[0]), ty()), v, { obj: /(Ad|Unk)(Func)?$/.test(mn) }); }
    // ---- arrays
    if (/^Ary1Ld.*Varg/.test(mn)) { const arr = this.val(this.pop()), ix = this.val(this.pop()), e: E = { k: 'ix', a: arr, i: [ix], t: 'Var' }; return void (/LdVarg$/.test(mn) ? this.push(e, 4) : this.push({ k: 'adr', e })); }
    if (/^Ary1StVarg/.test(mn)) { const arr = this.val(this.pop()), ix = this.val(this.pop()), v = /(Ad|Unk)(Func)?$/.test(mn) ? this.pop() : this.take(16)[0]; return void this.set({ k: 'ix', a: arr, i: [ix], t: 'Var' }, v, { obj: /(Ad|Unk)(Func)?$/.test(mn) }); }
    if (/^Ary1(Ld|St)/.test(mn)) {
      const arr = this.val(this.pop()), ix = this.val(this.pop()), t = ty();
      const e: E = { k: 'ix', a: arr, i: [ix], t };
      if (/LdPr$/.test(mn)) return void (this.pr = { k: 'adr', e });
      if (/LdRf(Var)?$/.test(mn)) return void this.push({ k: 'adr', e });
      if (/^Ary1Ld/.test(mn)) return void (/FPR/.test(mn) ? this.fp.push(e) : this.push(e, WIDTH[t] ?? 1));
      const v = /FPR/.test(mn) ? this.fpop() : /(R8|Cy)$/.test(mn) ? this.take(8)[0] : this.pop();
      return void this.set(e, v, { obj: /(Ad|Unk)(Func)?$/.test(mn) });
    }
    if (/^AryLd(Pr|Rf)$/.test(mn)) { const arr = this.val(this.pop()), ix: E[] = []; for (let k = 0; k < w[0]; k++) ix.push(this.val(this.pop())); const e: E = { k: 'adr', e: { k: 'ix', a: arr, i: ix.reverse() } }; return void (mn === 'AryLdPr' ? (this.pr = e) : this.push(e)); }
    if (/^AryInRecLd(Pr|Rf)$/.test(mn)) { const arr = this.val(this.pr && !this.st.length ? this.pr : this.pop()), ix: E[] = []; for (let k = 0; k < w[1]; k++) ix.push(this.val(this.pop())); const e: E = { k: 'adr', e: { k: 'ix', a: arr, i: ix.reverse() } }; return void (/Pr$/.test(mn) ? (this.pr = e) : this.push(e)); }
    if (/^Redim(Preserve)?$/.test(mn)) {
      const arr = this.val(this.pop()), b: E[] = [];
      const dims = Math.max(1, w[0]);
      for (let k = 0; k < dims; k++) { const hi = this.val(this.pop()), lo = this.val(this.pop()); b.unshift(lo, hi); }
      const el: Record<number, string> = { 2: 'Integer', 3: 'Long', 4: 'Single', 5: 'Double', 6: 'Currency', 7: 'Date', 8: 'String', 9: 'Object', 11: 'Boolean', 12: 'Variant', 17: 'Byte' };
      const as = w[3] & 0x80 ? el[w[1]] : w[3] & 0x800 ? 'Variant' : w[3] & 0x100 ? 'String' : w[3] & 0x600 ? 'Object' : undefined;
      return void this.out.push({ k: 'raw', t: `ReDim ${/Pres/.test(mn) ? 'Preserve ' : ''}$(${Array.from({ length: dims }, () => '$ To $').join(', ')})${as ? ` As ${as}` : ''}`, a: [arr, ...b], va: this.va });
    }
    if (/^Redim(Preserve)?Var/.test(mn)) {
      const arr = this.val(this.pop()), b: E[] = [], n = w[0];
      for (let k = 0; k < n; k++) { const hi = this.val(this.pop()), lo = this.val(this.pop()); b.unshift(lo, hi); }
      return void this.out.push({ k: 'raw', t: `ReDim ${/Pres/.test(mn) ? 'Preserve ' : ''}$(${Array.from({ length: n }, () => '$ To $').join(', ')})`, a: [arr, ...b], va: this.va });
    }
    if (/^Erase(Destruct|DestrKeepData)?$/.test(mn)) { const e = this.val(this.pop()); if (e.k === 'var' && e.slot !== undefined && this.lists.has(e.slot)) return; return void this.out.push({ k: 'raw', t: 'Erase $', a: [e], va: this.va }); }
    if (/^StAry(Move|Copy|RecMove|RecCopy)$/.test(mn)) { const d = this.val(this.pop()), v = this.val(this.pop()); return void this.set(d, v); }
    if (mn === 'StAryVar') return void this.push(this.val(this.pop()));
    if (/^Fn[LU]Bound$/.test(mn)) { const n = this.val(this.pop()), arr = this.val(this.pop()); return void this.push(CALL(mn.slice(2), n.k === 'i' && n.v === 1 ? [arr] : [arr, n], 'I4')); }
    if (/^(AryDescTemp|CVarAry.*|CRefVarAry|CStrAry2.*)$/.test(mn)) {
      if (mn === 'AryDescTemp') { this.helper(a); return void this.push({ k: 'adr', e: this.slot(a) }); }
      if (/^CVarAry/.test(mn)) { const v = this.pop(); this.set(this.slot(a, 'Var'), v); return void this.push({ k: 'adr', e: this.slot(a, 'Var') }); }
      return;
    }
    if (/^VarIndex/.test(mn)) {
      const n = w[w.length - 1];
      const st = /St/.test(mn);
      const v = this.val(this.pop()), ix: E[] = [], val = st ? this.take(16)[0] : undefined;
      for (let k = 0; k < n; k++) ix.unshift(this.val(this.take(16)[0]));
      const e: E = { k: 'ix', a: v, i: ix, t: 'Var' };
      if (st) return void this.set(e, val!, { obj: /Ad$/.test(mn) });
      if (/LdRf/.test(mn)) return void this.push({ k: 'adr', e });
      this.set(this.slot(a, 'Var'), e);
      return void this.push({ k: 'adr', e: this.slot(a, 'Var') });
    }
    // ---- records and fixed strings
    if (/^(CopyBytes|AssignRecord)$/.test(mn)) { const d = this.val(this.pop()), v = this.val(this.pop()); return void this.set(d, v, { word: mn === 'CopyBytes' ? `${w[0]} bytes` : 'the whole record' }); }
    if (mn === 'CopyBytesZero') { const d = this.val(this.pop()), v = this.val(this.pop()); return void this.set(d, v, { word: `${w[0]} bytes` }); }
    if (/^St(Lset)?FixedStr|^StLsetFixStr/.test(mn)) {
      const d = this.val(this.pop()), v = this.val(this.pop());
      if (/R(Free)?$/.test(mn)) return void this.out.push({ k: 'raw', t: 'RSet $ = $', a: [d, v], va: this.va });
      if (!w[0] || /Lset/.test(mn)) return void this.out.push({ k: 'raw', t: 'LSet $ = $', a: [d, v], va: this.va });
      if (d.k === 'var' && d.slot !== undefined && d.slot < 0) this.sizes.set(d.slot, w[0]);
      return void this.set(d, v);
    }
    if (mn === 'LdFixedStr') { const e = this.val(this.pop()); if (e.k === 'var' && e.slot !== undefined && e.slot < 0) this.sizes.set(e.slot, w[0]); return void this.push({ ...e, t: 'Str' } as E); }
    // ---- calls
    if (/^ImpAdCall/.test(mn)) return void this.import_(w[0], mn === 'ImpAdCallCbFrame' ? w[2] : w[1], mn);
    if (/^ThisVCall/.test(mn)) return void this.vcall(this.slot(8), w[mn === 'ThisVCallCbFrame' ? 1 : 0], undefined, /Hresult|Hidden|CbFrame/.test(mn) ? 'hr' : /Ad$/.test(mn) ? 'ad' : 'val', '');
    if (/^VCall/.test(mn)) {
      const o = this.pr; if (!o) return void this.bad(`no object is loaded at ${hex(this.va)}`);
      const g = /Hresult/.test(mn) ? this.cp(w[1]) : 0;
      return void this.vcall(this.val(o), w[0], g && this.P.img.isMapped(g) ? this.P.img.guid(g) : undefined, /Hresult/.test(mn) ? 'hr' : /FPR/.test(mn) ? 'fp' : /Ad$/.test(mn) ? 'ad' : 'val', '');
    }
    if (/^(Var)?LateMem|^LateId/.test(mn)) return void this.late(i);
    if (mn === 'RaiseEvent') { const n = w[w.length - 1]; const args = this.take(n * 16 / 4 * 1 <= 0 ? 0 : 4 * this.st.reduce((s, v) => s + v.n, 0)).map(x => this.arg(x)).reverse(); return void this.out.push({ k: 'do', e: CALL(`RaiseEvent Event${s32(w[0], w[1])}`, args), va: this.va }); }
    // ---- moving values
    if (/^PopTmpLdAd/.test(mn)) { const v = /FPR/.test(mn) ? this.fpop() : /8$/.test(mn) ? this.take(8)[0] : this.pop(); this.set(this.slot(a, ty()), v); return void this.push({ k: 'adr', e: this.slot(a) }); }
    if (/^PopFPR/.test(mn)) return void this.push(this.fpop(), mn === 'PopFPR8' ? 2 : 1);
    if (mn === 'PopAdLdVar') return void this.push(this.val(this.pop()), 4);
    if (mn === 'PopAdLd4') return void this.push(this.val(this.pop()));
    if (mn === 'PopAd') { const e = this.pop(); if (e.k === 'call' || e.k === 'mem') this.out.push({ k: 'do', e, va: this.va }); return; }
    if (mn === 'LdStkRf') return void this.bad(`${mn} at ${hex(this.va)} is not understood`);
    if (mn === 'LdFrameRf') return void this.push({ k: 'adr', e: this.slot(a) });
    // ---- changing type
    if (mn === 'CStr2Ansi') { // the text goes through a helper on its way to a Declare
      const d = this.pop(), v = this.pop(); return void this.set(this.val(d), v);
    }
    if (mn === 'CStr2Uni') { // and back again, if the function changed it
      const d = this.val(this.pop()), v = this.val(this.pop()); return void this.back(d, v);
    }
    if (/^CDargRef/.test(mn)) return void this.push(this.pop(), 4); // the Variant itself, holding the address
    if (/^CVarRef/.test(mn)) return;
    if (/^CVar(Ad|Unk)$/.test(mn)) { const v = this.pop(); this.classOf(this.slot(a), v); this.set(this.slot(a, 'Var'), v, { obj: true }); return void this.push({ k: 'adr', e: this.slot(a, 'Var') }); }
    if (/^CVar/.test(mn) && mn !== 'CVar2Vec') {
      const t = mn.slice(4);
      const v = /^(R4|R8)$/.test(t) || t === 'Date' ? this.fpop() : t === 'Cy' ? this.take(8)[0] : t === 'DateVar' ? this.pop() : this.pop();
      const e: E = t === 'ErrI4' ? CALL('CVErr', [v], 'Var') : t === 'BoolI2' && v.k === 'i' ? I(v.v, 'Bool') : t === 'Str' && v.k === 'i' && v.v === 0 ? W('vbNullString') : v;
      this.set(this.slot(a, 'Var'), e);
      return void this.push({ k: 'adr', e: this.slot(a, 'Var') });
    }
    if (mn === 'CAdVar' || mn === 'CUnkVar' || mn === 'CExtInstUnk') { const v = this.val(this.pop()); return void this.push({ ...v, t: 'Obj' } as E); }
    if (/^CStrVar(Tmp|Val)$/.test(mn)) { const v = this.val(this.pop()); return void this.push(this.conv('Str', 'Var', v)); }
    if (mn === 'CBoolVarNull') return void this.push(this.val(this.pop()));
    { const m = /^(?:Fn)?C(Str|I2|I4|UI1|R4|R8|Cy|Bool|Date|Int|Lng|Byte|Sng|Dbl|Cur)(Str|I2|I4|UI1|R4|R8|Cy|Bool|Date|Var)?$/.exec(mn);
      if (m) {
        const from = (m[2] ?? 'R8') as Ty, [f, to] = CONV[m[1]];
        const v = this.val(from === 'R4' || from === 'R8' || from === 'Date' ? this.fpop() : from === 'Cy' ? this.take(8)[0] : this.pop());
        const e = /^Fn/.test(mn) || mn === 'CSng' ? CALL(f, [v], to) : this.conv(m[1] as Ty, from, v);
        return void (to === 'R4' || to === 'R8' || to === 'Date' ? this.fp.push(e) : this.push(e, WIDTH[to] ?? 1));
      } }
    // ---- arithmetic and comparison
    if (mn === 'ObjIs') { const r = this.val(this.pop()), l = this.val(this.pop()); return void this.push(BIN('Is', l, r, 'Bool')); }
    if (/^Between/.test(mn)) {
      const fpn = /R4|R8/.test(mn), g = () => this.val(fpn ? this.fpop() : /Cy/.test(mn) ? this.take(8)[0] : this.pop());
      const hi = g(), lo = g(), v = g();
      return void this.push(BIN('And', BIN('>=', v, lo, 'Bool'), BIN('<=', v, hi, 'Bool'), 'Bool'));
    }
    { const b = BINOP.find(([re]) => re.test(mn));
      if (b) {
        const op = b[1], cmp = /^(=|<>|<|<=|>|>=|Like)$/.test(op), fl = /R4|R8/.test(mn) && !/CyR8|R8I2/.test(mn);
        let l: E, r: E;
        if (fl) { r = this.fpop(); l = this.fpop(); }
        else if (/CyR8$/.test(mn)) { r = this.fpop(); l = this.take(8)[0]; }
        else if (/PwrR8I2/.test(mn)) { r = this.pop(); l = this.fpop(); }
        else if (/CyI2$/.test(mn)) { r = this.pop(); l = this.take(8)[0]; }
        else if (/Cy$/.test(mn)) { r = this.take(8)[0]; l = this.take(8)[0]; }
        else { r = this.pop(); l = this.pop(); }
        l = this.val(l); r = this.val(r);
        const v = /Var$/.test(mn), t: Ty = cmp ? (v ? 'Var' : 'Bool') : op === '&' ? 'Str' : v ? 'Var' : fl || op === '^' || op === '/' ? 'R8' : /Cy/.test(mn) ? 'Cy' : /UI1/.test(mn) ? 'UI1' : /I2/.test(mn) ? 'I2' : 'I4';
        const isB = (x: E) => x.t === 'Bool';
        const e = BIN(op, l, r, !cmp && /^(And|Or|Xor|Eqv|Imp)$/.test(op) && isB(l) && isB(r) ? 'Bool' : t);
        if (v) { this.set(this.slot(a, 'Var'), e); this.helper(a); this.out[this.out.length - 1].k === 'set' && ((this.out[this.out.length - 1] as { tmp?: boolean }).tmp = true); return void this.push({ k: 'adr', e: this.slot(a, 'Var') }); }
        if (/VarBool$/.test(mn)) return void this.push({ ...e, t: 'Var' } as E);
        if (!cmp && (fl || op === '^' || /^Div/.test(mn))) return void this.fp.push(e);
        return void this.push(e, !cmp && /Cy/.test(mn) ? 2 : 1);
      } }
    if (/^Not/.test(mn)) {
      const v = this.val(this.pop());
      const e: E = /Var$/.test(mn) ? { k: 'un', op: 'Not', e: v, t: 'Var' } : v.t === 'Bool' ? negate(v) : { k: 'un', op: 'Not', e: v, t: v.t };
      if (/Var$/.test(mn)) { this.set(this.slot(a, 'Var'), e, { tmp: true }); this.helper(a); return void this.push({ k: 'adr', e: this.slot(a, 'Var') }); }
      return void this.push(e);
    }
    { const m = /^(UMi|FnAbs|FnFix|FnInt|FnSgn)(I2|I4|UI1|R4|R8|Cy|Var)$/.exec(mn);
      if (m) {
        const t = m[2] as Ty, fl = t === 'R4' || t === 'R8', v = this.val(fl ? this.fpop() : t === 'Cy' ? this.take(8)[0] : this.pop());
        const e: E = m[1] === 'UMi' ? { k: 'un', op: '-', e: v, t } : CALL(m[1].slice(2), [v], m[1] === 'FnSgn' ? 'I2' : t);
        if (t === 'Var') { this.set(this.slot(a, 'Var'), e, { tmp: true }); this.helper(a); return void this.push({ k: 'adr', e: this.slot(a, 'Var') }); }
        return void (m[1] === 'FnSgn' ? this.push(e) : fl ? this.fp.push(e) : this.push(e, WIDTH[t] ?? 1));
      } }
    if (/^FnLenB?(Str|Var)$/.test(mn)) {
      const e = CALL(/LenB/.test(mn) ? 'LenB' : 'Len', [this.val(this.pop())], 'I4');
      if (/Var$/.test(mn)) { this.set(this.slot(a, 'Var'), e, { tmp: true }); this.helper(a); return void this.push({ k: 'adr', e: this.slot(a, 'Var') }); }
      return void this.push(e);
    }
    { const m = /^Fn(InStrB?4|StrComp3)(Var)?$/.exec(mn);
      if (m) {
        const n = m[1] === 'StrComp3' ? 3 : 4, v = Array.from({ length: n }, () => this.val(this.pop()));
        const e = m[1] === 'StrComp3' ? CALL('StrComp', cmpMode([v[2], v[1]], v[0]), 'I2') : CALL(/B4/.test(m[1]) ? 'InStrB' : 'InStr', cmpMode([v[3], v[2], v[1]], v[0], 1), 'I4');
        if (m[2]) { this.set(this.slot(a, 'Var'), e, { tmp: true }); this.helper(a); return void this.push({ k: 'adr', e: this.slot(a, 'Var') }); }
        return void this.push(e);
      } }
    // ---- statements with their own form
    if (mn === 'OpenFile') {
      const rl = this.val(this.pop()), num = this.val(this.pop()), nm = this.val(this.pop()), m = w[0];
      const mode = { 1: 'Input', 2: 'Output', 4: 'Random', 8: 'Append', 0x20: 'Binary' }[m & 0x3f];
      if (!mode) this.bad(`Open at ${hex(this.va)} has an unknown mode`);
      const acc = { 1: ' Access Read', 2: ' Access Write', 3: '' }[m >> 8 & 3] ?? '', lock = { 1: ' Lock Read Write', 2: ' Lock Write', 3: ' Lock Read', 4: ' Shared' }[m >> 12 & 7] ?? '';
      const access = /Input|Output|Append/.test(mode ?? '') ? '' : acc;
      const none = rl.k === 'i' && rl.v === -1;
      return void this.out.push({ k: 'raw', t: `Open $ For ${mode}${access}${lock} As #$${none ? '' : ' Len = $'}`, a: none ? [nm, num] : [nm, num, rl], va: this.va });
    }
    if (mn === 'Close') return void this.out.push({ k: 'raw', t: 'Close #$', a: [this.val(this.pop())], va: this.va });
    if (mn === 'CloseAll') return void this.out.push({ k: 'raw', t: 'Close', a: [], va: this.va });
    if (mn === 'SeekFile') { const p = this.val(this.pop()), n = this.val(this.pop()); return void this.out.push({ k: 'raw', t: 'Seek #$, $', a: [n, p], va: this.va }); }
    if (mn === 'NameFile') { const to = this.val(this.pop()), fr = this.val(this.pop()); return void this.out.push({ k: 'raw', t: 'Name $ As $', a: [fr, to], va: this.va }); }
    if (/^LineInput(Str|Var)$/.test(mn)) { const d = this.val(this.pop()), n = this.val(this.pop()); return void this.out.push({ k: 'raw', t: 'Line Input #$, $', a: [n, d], va: this.va }); }
    { const m = /^(Get|Put)Rec(FxStr|Own|Owner)?(3|4)$/.exec(mn);
      if (m) {
        const len = m[2] === 'FxStr' || !m[2] ? this.val(this.pop()) : undefined;
        const v = this.val(this.pop()), rec = m[3] === '4' ? this.val(this.pop()) : undefined, n = this.val(this.pop());
        void len;
        return void this.out.push({ k: 'raw', t: `${m[1]} #$, ${rec ? '$' : ''}, $`, a: rec ? [n, rec, v] : [n, v], va: this.va });
      } }
    if (/^(PrintFile|WriteFile|InputFile|PrintObject)$/.test(mn)) return void this.print(mn, w[0], w[1]);
    if (mn === 'Error') return void this.out.push({ k: 'raw', t: 'Error $', a: [this.val(this.pop())], va: this.va });
    if (/^Mid(B)?(Str|Var|BStr|BVar|BStrB)$/.test(mn)) {
      const v = this.val(this.pop()), n = this.val(this.pop()), from = this.val(this.pop()), d = this.val(this.pop()), all = n.k === 'miss' || n.k === 'i' && n.v === 0x7fffffff;
      return void this.out.push({ k: 'raw', t: `Mid${/StrB$|BVar$/.test(mn) ? 'B' : ''}($, $${all ? '' : ', $'}) = $`, a: all ? [d, from, v] : [d, from, n, v], va: this.va });
    }
    if (mn === 'CVar2Vec' || mn === 'CStr2Vec') { this.helper(a); return void this.set(this.slot(a), this.pop(), { tmp: true }); }
    if (/^SetVarVar/.test(mn)) { const d = this.val(this.pop()), v = this.val(this.pop()); return void this.set(d, v, { obj: true }); }
    if (mn === 'OnErrorGoto') return void this.out.push({ k: 'raw', t: w[0] === 0xffff ? 'On Error Resume Next' : w[0] === 0 || w[0] === 0xfffe ? 'On Error GoTo 0' : `On Error GoTo @${w[0]}`, a: [], va: this.va });
    // ---- where to go next
    if (/^Branch[FT](Var|VarFree)?$/.test(mn)) { const c = this.val(this.pop()); return /^BranchF/.test(mn) ? { k: 'if', c, t: next, f: w[0] } : { k: 'if', c, t: w[0], f: next }; }
    if (mn === 'Branch' || /^ExitFor/.test(mn)) return { k: 'go', to: w[w.length - 1] };
    if (mn === 'Gosub') return { k: 'gosub', to: w[0], f: next };
    if (mn === 'Return') return { k: 'gret' };
    if (/^On(Goto|Gosub)$/.test(mn)) return { k: 'on', how: mn === 'OnGoto' ? 'GoTo' : 'GoSub', e: this.val(this.pop()), to: w.slice(1), f: next };
    if (mn === 'Resume') return w[0] === 0xffff ? { k: 'res', t: 'Resume Next' } : w[0] === 0xfffe || w[0] === 0 ? { k: 'res', t: 'Resume' } : { k: 'res', t: 'Resume', to: w[0] };
    if (mn === 'End') { this.out.push({ k: 'raw', t: 'End', a: [], va: this.va, end: true }); return { k: 'stop' }; }
    if (mn === 'Stop') return void this.out.push({ k: 'raw', t: 'Stop', a: [], va: this.va });
    if (/^ForEach/.test(mn)) {
      const item = this.val(this.pop()), coll = this.val(this.pop());
      return { k: 'for', head: 'Each', ctr: item, a: [coll], body: next, out: w[w.length - 1], va: this.va };
    }
    if (/^For/.test(mn)) {
      const step = /Step/.test(mn), fl = /(R4|R8)$/.test(mn), g = () => this.val(fl ? this.fpop() : /Cy$/.test(mn) ? this.take(8)[0] : this.pop());
      const st = step ? g() : undefined, to = g(), c = this.val(this.pop()), fr = g();
      return { k: 'for', head: '', ctr: c, a: st ? [fr, to, st] : [fr, to], body: next, out: w[w.length - 1], va: this.va };
    }
    if (/^Next/.test(mn)) { this.pop(); return { k: 'next', body: w[w.length - 1], out: next }; }
    if (/^ExitProc/.test(mn)) {
      const m = /^ExitProc(I2|I4|R4|R8|Cy|Str|Ad|Var|UI1)$/.exec(mn);
      if (m) {
        const v = this.val(/R4|R8/.test(m[1]) && this.fp.length ? this.fpop() : /Cy|R8/.test(m[1]) ? this.take(8)[0] : this.pop());
        this.set({ k: 'var', n: this.proc.name, t: ty() }, v, { obj: m[1] === 'Ad' });
      }
      return { k: 'ret' };
    }
    this.bad(`the instruction ${mn} at ${hex(this.va)} is not understood`);
    return;
  }

  // ---- helpers of the above ------------------------------------------------------------------

  private fbase(a: number): E { return a === 8 ? this.slot(8) : this.ptr.get(a) ?? this.slot(a); }
  lit(i: number): E {
    const { img } = this.P, a = this.cp(i);
    if (!a) return W('vbNullString');
    if (!img.isMapped(a)) return this.bad(`text at ${hex(this.va)} could not be found`);
    const n = img.u32(a - 4);
    if (n > 0x100000 || n % 2) { if (n > 0x100000) return this.bad(`text at ${hex(this.va)} could not be read`); return CALL('StrConv', [STR(String.fromCharCode(...img.slice(a, n))), I(64)], 'Str'); }
    let s = '';
    for (let k = 0; k < n; k += 2) s += String.fromCharCode(img.u16(a + k));
    return STR(s);
  }
  private dv(w: number[]) { const d = new DataView(new ArrayBuffer(8)); w.slice(0, 4).forEach((x, k) => d.setUint16(2 * k, x, true)); return d; }
  f32(w: number[]) { return this.dv(w).getFloat32(0, true); }
  f64(w: number[]) { return this.dv(w).getFloat64(0, true); }
  /** Eight bytes that are a Currency, a Double or a Date: one instruction loads all three. Read as a Double, a Currency of ordinary size
   *  is a number smaller than any program uses, and a Double read as a Currency is near the largest there is. */
  eight(w: number[]): E {
    const c = this.cy(w), d = this.f64(w), a = Math.abs(d);
    return Math.abs(c) > 1e11 && a > 1e-250 && a < 1e250 ? F(d, 'R8') : F(c, 'Cy');
  }
  cy(w: number[]) { return Number(this.dv(w).getBigInt64(0, true)) / 10000; }
  private rec(mn: string) { if (/Ansi$/.test(mn)) { /* the record goes through a helper on its way to a Declare */ } const d = this.pop(), v = this.pop(); if (/2Ansi$/.test(mn)) { this.set(this.val(d), v); } else this.back(this.val(d), this.val(v)); void mn; }
  /** After a Declare the helper is copied back; VB does this for every text it passes. */
  private back(d: E, v: E) {
    if (d.k === 'var' && d.slot !== undefined && this.temps.has(d.slot)) return;
    void v;
  }

  private print(mn: string, ci: number, bytes: number) {
    const { img } = this.P, f = this.cp(ci);
    const p = printed(k => img.u8(f + k));
    const args = this.take(bytes - 4).map(x => this.val(x));
    const to = mn === 'PrintObject' ? args.shift() : args.shift();
    if (!p || !to) return void this.bad(`${mn} at ${hex(this.va)} [${Buffer.from(img.slice(f, 8)).toString('hex')}] is not understood`);
    if (p.length !== args.length) return void this.bad(`${mn} at ${hex(this.va)}: the values do not match its format`);
    const items = p.map(x => '$' + (x === 'nl' ? '' : ';')).join(' ');
    this.out.push({ k: 'raw', t: (mn === 'PrintObject' ? '$.Print ' : mn === 'PrintFile' ? 'Print #$, ' : mn === 'WriteFile' ? 'Write #$, ' : 'Input #$, ') + items, a: [to, ...args], va: this.va });
  }

  private late(i: Ins) {
    const mn = i.mn, w = i.w, { img } = this.P;
    const v = /^Var/.test(mn), id = /^LateId/.test(mn), res = /Ld(Rf)?Var$/.test(mn), call = /Call/.test(mn);
    let k = 0;
    const d = res ? s16(w[k++]) : 0;
    let name: string;
    const o = v ? this.val(this.pop()) : this.pr && this.val(this.pr);
    if (!o) return void this.bad(`no object is loaded at ${hex(this.va)}`);
    if (id) {
      const disp = s32(w[k], w[k + 1]); k += 2;
      const cls = 'cls' in o ? o.cls : undefined;
      const c = cls ? this.P.iface(cls) && classDisp(cls, disp) : undefined;
      name = c ?? (disp === 0 ? '' : extender(disp));
      if (!c && disp) this.note('some members of library objects are shown by number (DispID_..), because the library\'s own file is needed for the names');
    } else name = img.wstr(this.cp(w[k++]), 256);
    const n = call ? w[k++] : 0;
    const st = /St(Ad)?$/.test(mn);
    const args: E[] = [];
    const val = st ? this.val(this.take(16)[0]) : undefined;
    for (let q = 0; q < n; q++) args.unshift(this.val(this.take(16)[0] ?? BAD('missing')));
    if (/Named/.test(mn)) this.bad(`a call with named arguments at ${hex(this.va)} is not understood`);
    const e: E = { k: 'mem', o, n: name, a: args, g: res ? 'get' : 'call', t: 'Var' };
    if (st) return void this.set(e, val!, { obj: /Ad$/.test(mn) });
    if (res) { this.helper(d); this.set(this.slot(d, 'Var'), e, { tmp: true }); return void this.push({ k: 'adr', e: this.slot(d, 'Var') }); }
    this.out.push({ k: 'do', e, va: this.va });
  }
}

/** The format of a Print: a count, then one byte for each value: its type, and 0x80 when a new line follows or 0x40 for ";". */
export function printed(at: (k: number) => number): ('nl' | 'semi')[] | undefined {
  const n = at(0) | at(1) << 8, r: ('nl' | 'semi')[] = [];
  if (n !== 1) return undefined;
  for (let k = 0; k < n; k++) { const b = at(2 + k); if ((b & 0x30) || !(b & 0xc0) || (b & 0xc0) === 0xc0) return undefined; r.push(b & 0x80 ? 'nl' : 'semi'); }
  return at(2 + n) === 0 ? r : undefined;
}



/** Which routines of standard modules are functions: only the instruction that calls them shows it. */
export function findFunctions(P: Program) {
  const { img } = P;
  for (const q of P.procs.values()) {
    const d = q.key, n = img.u16(d + 8), pool = img.u32(img.u32(d) + 0x34);
    for (const i of decode(img.slice(d - n, n)).ins) {
      const m = /^ImpAdCall(I2|I4|Ad|UI1|Str|Cy|R4|R8)$/.exec(i.mn);
      if (!m) continue;
      const t = P.descriptor(img.u32(pool + 4 * i.w[0]));
      if (t && P.procs.has(t) && !P.declareAt(img.u32(pool + 4 * i.w[0]))) P.returns.set(t, m[1] === 'Ad' ? 'Obj' : m[1] as Ty);
    }
  }
}
