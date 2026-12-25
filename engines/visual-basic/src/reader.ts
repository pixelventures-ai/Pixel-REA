// What the P-code reader and the native reader have in common: the variables of a routine,
// the objects of the program and of the libraries it uses, and calls to their members.
import { BAD, BIN, CALL, I, W, some, show, walk } from './ir.ts';
import type { E, S, Ty } from './ir.ts';
import type { Member, Obj, Proc, Program } from './project.ts';
import { TY, hex, libType } from './project.ts';
import { COLL, ERR, RUNTIME_IFACE } from './rtc.ts';
import { VB_CLASSES_BY_NAME } from './vblens/data/vbclasses.ts';

export interface V { e: E; n: number }
export const WIDTH: Record<string, number> = { R8: 2, Cy: 2, Date: 2, Var: 4 };
export const CONV: Record<string, [string, Ty]> = { Str: ['CStr', 'Str'], I2: ['CInt', 'I2'], I4: ['CLng', 'I4'], UI1: ['CByte', 'UI1'], R4: ['CSng', 'R4'], R8: ['CDbl', 'R8'], Cy: ['CCur', 'Cy'], Bool: ['CBool', 'Bool'], Date: ['CDate', 'Date'], Var: ['CVar', 'Var'], Int: ['CInt', 'I2'], Lng: ['CLng', 'I4'], Byte: ['CByte', 'UI1'], Sng: ['CSng', 'R4'], Dbl: ['CDbl', 'R8'], Cur: ['CCur', 'Cy'] };

export abstract class Reader {
  P: Program; proc: Proc; own?: Obj; isObj = false;
  why: string[] = [];
  names = new Map<number, string>(); types = new Map<number, Ty>(); byref = new Set<number>();
  classes = new Map<number, string>(); decl: string[] = [];
  temps = new Set<number>(); sure = new Set<number>(); stores = new Map<number, number>(); given = new Set<number>();
  result?: number; isFunc = false; recs: Set<string>;
  st: V[] = []; fp: E[] = []; pr?: E; out: S[] = []; va = 0;
  sizes = new Map<number, number>();
  constructor(P: Program, proc: Proc, recs: Set<string>) { this.P = P; this.proc = proc; this.recs = recs; }
  /** One four-byte argument, or several. */
  abstract pop(): E;
  abstract take(bytes: number): E[];
  /** A Variant handed over by its address. */
  popVar(): E { return this.pop(); }
  abstract ownCall(q: Proc, o: E | undefined, mode: string): void;

  /** Records whose size the program states where it copies or converts them. */
  frameRec = 0; guess = '';
  ptrs = new Set<number>(); zeros = new Set<number>();
  records = new Map<number, number>(); lists = new Set<number>(); // helper arrays that only carry a list of arguments
  helper(o: number) { this.temps.add(o); this.sure.add(o); }
  /** The storage an address names: the whole record when one starts there. */
  place(o: number, t: Ty = ''): E { return this.records.has(o) ? { k: 'var', n: o === this.result ? this.proc.name : `var_${hex(-o)}`, slot: o, t: 'Rec' } : this.slot(o, t); }
  slot(o: number, t: Ty = ''): E {
    if (o === 8) return { k: 'var', n: this.isObj ? 'Me' : '@module', slot: 8, t: 'Obj', cls: this.own?.o.name };
    for (const [b, size] of this.records) if (o >= b && o < b + size) return { k: 'fld', o: { k: 'var', n: b === this.result ? this.proc.name : `var_${hex(-b)}`, slot: b, t: 'Rec' }, n: `f_${hex(o - b)}`, t };
    if (o === this.result) return { k: 'var', n: this.proc.name, slot: o, t: this.types.get(o) ?? t };
    const n = this.names.get(o) ?? (o <= 0 ? `var_${hex(-o)}` : `arg_${hex(o)}`);
    if (t && (!this.types.get(o) || this.types.get(o) === 'I4' && t !== 'I4')) this.types.set(o, t);
    return { k: 'var', n, slot: o, t: t || this.types.get(o), cls: this.classes.get(o) };
  }
  bad(why: string): E { if (!this.why.includes(why)) this.why.push(why); return BAD(why); }
  push(e: E, n = 1) { this.st.push({ e, n }); }
  set(d: E, e: E, x: Partial<Extract<S, { k: 'set' }>> = {}) {
    if (d.k === 'bad') this.bad(d.why);
    this.out.push({ k: 'set', d, e: this.val(e), va: this.va, tmp: d.k === 'var' && d.slot !== undefined && this.temps.has(d.slot), ...x });
  }
  /** The value behind an address that is passed where VB writes the value itself. */
  val(e: E | undefined): E { return !e ? this.bad(`a value is missing at ${hex(this.va)}`) : e.k === 'adr' ? e.e : e; }
  /** Storage at an offset from an address. */
  at(p: E | undefined, off: number, t: Ty): E {
    if (!p) return this.bad(`no object is loaded at ${hex(this.va)}`);
    if (p.k === 'adr') {
      const x = p.e;
      if (x.k === 'var' && x.slot !== undefined && x.slot !== 8 && x.t !== 'Obj' && !this.byref.has(x.slot)) return this.slot(x.slot + off, t || (this.records.has(x.slot) ? 'I4' : ''));
      if (x.k === 'ix' && off === 0 && !this.recs.has(show(x.a))) return { ...x, t };
      if (x.k === 'ix') this.recs.add(show(x.a));
      if (x.k === 'var' && x.n.startsWith('@g')) return this.global(parseInt(x.n.slice(2), 16) + off, t);
      const z = x as E & { me?: number; ga?: number };
      if (x.k === 'var' && z.me !== undefined && !this.own?.fixed.has(z.me)) return off ? this.mine(z.me + off, t) : { ...x, t: t || x.t } as E;
      if (x.k === 'var' && z.ga !== undefined && !this.P.fixedAt.has(z.ga)) return off ? this.global(z.ga + off, t) : { ...x, t: t || x.t } as E;
      if (x.k === 'var' && x.slot === undefined && (x.n[0] !== '@' || x.n === '@Global') && !off && z.me === undefined && z.ga === undefined) return { ...x, t: t || x.t } as E; // a named variable
      if (x.k === 'fld' && /^f_/.test(x.n)) return { k: 'fld', o: x.o, n: `f_${hex(parseInt(x.n.slice(2), 16) + off)}`, t };
      return { k: 'fld', o: x, n: `f_${hex(off)}`, t };
    }
    if (p.k === 'var' && p.slot === 8) return this.mine(off, t);
    if (p.k === 'var' && p.cls) { const o = this.P.objs.find(q => q.o.name === p.cls); const v = o?.vars.get(off); if (v) return { k: 'fld', o: p, n: v.n, t: TY[v.t] ?? t, cls: v.cls }; }
    return { k: 'fld', o: p, n: `f_${hex(off)}`, t };
  }
  /** A variable of the form, class or module this routine belongs to. */
  mine(off: number, t: Ty): E {
    const own = this.own!;
    if (!this.isObj) return this.global(own.o.modulePublicVA + off, t);
    const v = own.vars.get(off);
    if (v) return { k: 'var', n: v.n, t: TY[v.t] ?? t, cls: v.cls };
    const c = own.o.controls.find(c => c.fieldOffset === off + 4 && c.ctlIndex === 0xffff && off);
    return { k: 'var', n: `m_${hex(off)}`, t, cls: c?.className, me: off } as E;
  }
  global(a: number, t: Ty): E {
    const g = this.P.globals.get(a);
    if (g) return { k: 'var', n: g.n, t, cls: g.cls };
    let best: Obj | undefined;
    for (const o of this.P.objs) if (o.o.kind === 'Module' && o.o.modulePublicVA && o.o.modulePublicVA <= a && (!best || o.o.modulePublicVA > best.o.modulePublicVA)) best = o;
    const n = best && a - best.o.modulePublicVA < 0x100000 ? `${best === this.own ? '' : best.o.name + '.'}g_${hex(a - best.o.modulePublicVA)}` : `global_${hex(a)}`;
    return { k: 'var', n, t, ga: a } as E;
  }

  /** Where an argument address holds a result: a helper slot nothing has written yet. */
  isOut(e: E): boolean {
    if (e.k !== 'adr' || e.e.k !== 'var' || e.e.slot === undefined || e.e.slot >= 0) return false;
    if (!this.temps.has(e.e.slot) && (this.stores.has(e.e.slot) || this.records.has(e.e.slot))) return false;
    for (let k = this.out.length - 1; k >= 0; k--) {
      const s = this.out[k];
      if (s.k === 'free' && s.slots.includes(e.e.slot)) return true;
      if (s.k === 'set' && s.d.k === 'var' && s.d.slot === e.e.slot) return this.used(e.e.slot, k);
    }
    return true;
  }
  /** Has the value written by statement k been read since? Then the slot is free for a new result. */
  used(slot: number, k: number): boolean {
    const hit = (e: E): boolean => (e.k === 'var' && e.slot === slot) || ('e' in e && typeof e.e === 'object' && hit(e.e)) || (e.k === 'fld' && hit(e.o)) || (e.k === 'ix' && (hit(e.a) || e.i.some(hit))) || (e.k === 'mem' && (hit(e.o) || e.a.some(hit))) || (e.k === 'call' && e.a.some(hit)) || (e.k === 'bin' && (hit(e.l) || hit(e.r)));
    for (let q = k + 1; q < this.out.length; q++) { const s = this.out[q]; if (s.k === 'set' && (hit(s.e) || s.d.k !== 'var' && hit(s.d)) || s.k === 'do' && hit(s.e) || s.k === 'raw' && s.a.some(hit)) return true; }
    return false;
  }

  vcall(o: E, off: number, iid: string | undefined, mode: 'hr' | 'val' | 'ad' | 'fp', t: Ty) {
    const { P } = this;
    const cls = 'cls' in o ? o.cls : undefined;
    const ary = o.k === 'mem' && o.t === 'Ary' || iid === '{00000000-0000-0000-0000-000000000000}' && off >= 0x40 && off <= 0x4c;
    const deref: E = o;
    if (ary) { // the object behind a control array
      if (off === 0x40) { const i = this.pop(), d = this.pop(); return this.give(d, { k: 'mem', o, n: '', a: [this.val(i)], g: 'get', t: 'Obj', cls }); }
      const n = { 0x44: 'LBound', 0x48: 'UBound', 0x4c: 'Count' }[off];
      if (n) return this.give(this.pop(), { k: 'mem', o, n, a: [], g: 'get', t: 'I2' });
    }
    let m: Member | undefined = P.member(iid ? undefined : cls, iid, off) ?? (P.foreign(iid, cls) && !RUNTIME_IFACE[iid!] ? undefined : P.member(cls, undefined, off));
    const rt = (iid && RUNTIME_IFACE[iid]) || (cls === '_ErrObject' || o.k === 'call' && o.f === 'Err' ? ERR : cls === 'Collection' ? COLL : undefined);
    if (!m && rt?.[off]) {
      const [n, g, c] = rt[off];
      const a: E[] = [];
      for (let k = 0; k < c; k++) a.push(g === 'call' && !(n === 'Raise' && !k) || n === 'Item' && k < c - 1 ? this.popVar() : this.pop());
      if (g === 'get') { const d = a.pop()!; return this.give(d, { k: 'mem', o: deref, n, a: a.map(x => this.val(x)), g, t: n === 'Number' || n === 'Count' ? 'I4' : n === 'Item' ? 'Var' : 'Str' }); }
      if (g === 'let') return void this.set({ k: 'mem', o: deref, n, a: [], g: 'get' }, a[0]);
      return void this.out.push({ k: 'do', e: { k: 'mem', o: deref, n, a: a.map(x => this.val(x)), g: 'call' }, va: this.va });
    }
    if (!m && o.k === 'var' && o.n === '@Global') m = P.member('_Global', undefined, off);
    if (m?.ctl) return void this.push({ k: 'mem', o: deref, n: m.n, a: [], g: 'get', t: m.ctl.isArray ? 'Ary' : 'Obj', cls: m.cls });
    if (m?.proc) return this.ownCall(m.proc, deref, mode);
    if (m && m.g !== 'call' && !m.pars) { // a public variable of another form or class
      const x: E = { k: 'mem', o: deref, n: m.n, a: [], g: 'get', t: TY[m.t ?? ''] ?? '', cls: m.cls };
      if (m.g === 'get') return this.give(this.pop(), x);
      return void this.set(x, this.pop(), { obj: m.g === 'set' });
    }
    if (m?.pars) {
      const a: E[] = [];
      let ret: E | undefined, rt2: Ty = '', rc: string | undefined;
      m.pars.forEach((q, k) => {
        const L = libType(q.t);
        const v = L.dw === 1 ? this.pop() : this.take(4 * L.dw)[0];
        if (k === m!.pars!.length - 1 && L.out && (m!.g === 'get' || q.n === 'retval' || this.isOut(v))) { ret = v; rt2 = L.ty; rc = L.cls; } else a.push(this.arg(this.strip(L.out ? v : this.as(v, L.ty))));
      });
      if (m.g === 'let' || m.g === 'set') { const v = a.pop()!; return void this.set({ k: 'mem', o: deref, n: m.n, a, g: 'get', t: libType(m.pars[m.pars.length - 1].t).ty }, v, { obj: m.g === 'set' }); }
      const x: E = { k: 'mem', o: deref, n: m.n, a, g: m.g === 'get' ? 'get' : 'call', t: rt2, cls: rc };
      return ret ? this.give(ret, x) : void this.out.push({ k: 'do', e: x, va: this.va });
    }
    // an object of a library this reader has no description of
    const a: E[] = [];
    let ret: E | undefined;
    while (this.st.length) { const v = this.st.pop()!; if (this.isOut(v.e)) { ret = v.e; break; } a.push(this.val(v.e)); }
    const n = `Member_${hex(off)}`;
    this.note(`${iid && iid !== '{00000000-0000-0000-0000-000000000000}' ? `library object ${iid}` : 'an object of a library'}: members are shown by their position (Member_..), because the library's own file is needed for the names`);
    const x: E = { k: 'mem', o: deref, n, a, g: 'call', cls: undefined };
    if (ret) return this.give(ret, x);
    if (mode === 'val' || mode === 'ad') return void this.push(x);
        this.out.push({ k: 'do', e: x, va: this.va });
  }
  note(s: string) { if (!this.P.notes.includes(s)) this.P.notes.push(s); }
  /** An argument: the variable itself when its address is passed, because the routine called may change it. */
  arg(e: E): E { return e.k === 'adr' && e.e.k === 'var' && !(e.e.slot !== undefined && this.sure.has(e.e.slot)) ? e : this.val(e); }
  /** Conversions the compiler adds only to hand a value over. */
  strip(e: E): E { return e; }
  /** A number read as the type it is handed over as. P-code already holds the number itself. */
  as(e: E, t: Ty): E { void t; return e; }

  give(d: E, e: E) {
    if (d.k === 'adr') { if (d.e.k === 'var' && d.e.slot !== undefined && d.e.slot < 0) this.given.add(d.e.slot); this.classOf(d.e, e); this.set(d.e, e, { obj: e.t === 'Obj' }); } else this.bad(`the result of a call at ${hex(this.va)} goes to an unknown place`);
  }
  classOf(d: E, e: E) {
    const c = 'cls' in e ? e.cls : undefined;
    if (d.k === 'var' && d.slot !== undefined && c) this.classes.set(d.slot, c); else if (d.k === 'var' && d.slot !== undefined && this.temps.has(d.slot)) this.classes.delete(d.slot);
  }

  /** The runtime takes some arguments in another order or as numbers that mean "left out". */
  tidy(name: string, a: E[]): E[] {
    a = a.map(x => this.val(x));
    if (name === 'rtcInStrChar' || name === 'rtcInStr') { const [c, s, f, p] = a; a = [p, s, f, c]; }
    return a;
  }
  /** A ParamArray: the compiler puts the values in a helper array first. */
  spread(a: E[]): E[] {
    const z = this.val(a[a.length - 1]);
    if (z.k !== 'var' || z.slot === undefined) return a;
    const made = this.out.some(s => s.k === 'raw' && /^ReDim \$/.test(s.t) && s.a[0].k === 'var' && (s.a[0] as { slot?: number }).slot === z.slot) && this.stores.get(z.slot) === undefined;
    return made ? [...a.slice(0, -1), ...this.array(z)] : a;
  }
  /** The values put one by one into a helper array for Array(...). */
  array(e: E): E[] {
    const arr = this.val(e), name = show(arr), got: E[] = [];
    if (arr.k === 'var' && arr.slot !== undefined) this.lists.add(arr.slot);
    for (let k = this.out.length - 1; k >= 0; k--) {
      const s = this.out[k];
      if (s.k === 'set' && s.d.k === 'ix' && show(s.d.a) === name) { got.unshift(s.e); this.out.splice(k, 1); continue; }
      if (s.k === 'raw' && /^ReDim/.test(s.t) && show(s.a[0]) === name) { this.out.splice(k, 1); break; }
    }
    return got;
  }

  word(v: E): Ty { v = this.val(v); const t = v.t; return t === 'R4' || t === 'Obj' || t === 'Str' || t === 'R8' || t === 'Cy' || t === 'Date' ? t : v.k === 's' ? 'Str' : v.k === 'new' || v.k === 'w' && v.v === 'Nothing' ? 'Obj' : t === 'I2' || t === 'Bool' || t === 'UI1' || !t ? '' : t; }
  auto(v: E, cls: string) { const s = show(v); const d = `${s} As New ${cls}`; if (v.k === 'var' && v.slot !== undefined && v.slot < 0 && !this.decl.includes(d)) this.decl.push(d); }
  conv(to: string, from: Ty, v: E): E {
    const [f, t] = CONV[to];
    // turning a number into a wider kind of number changes nothing
    const wide = (t === 'I4' && (from === 'I2' || from === 'UI1' || from === 'Bool')) || (t === 'I2' && (from === 'UI1' || from === 'Bool')) || ((t === 'R8' || t === 'R4' || t === 'Cy') && /^(I2|I4|UI1|R4|R8)$/.test(from) && !(t === 'R4' && (from === 'R8' || from === 'I4')) && !(t === 'Cy' && /R/.test(from)));
    if (to === 'I4' && from === 'UI1' && v.t === 'Bool') return v;
    if (wide || t === from) return v;
    return { k: 'call', f, a: [v], t, cls: 'implicit' };
  }
}

export function classDisp(cls: string, d: number): string | undefined { const k = VB_CLASSES_BY_NAME[cls] ?? VB_CLASSES_BY_NAME[cls.split('.').pop()!]; return k?.dispids[String(d)]?.name; }
/** Text comparison is only written when it is not the usual one. */
export function cmpMode(a: E[], mode: E, first = 0): E[] { return mode.k === 'i' && mode.v === 0 ? (first && a[0].k === 'i' && a[0].v === 1 ? a.slice(1) : a) : [...a, mode]; }
export { BAD, BIN, CALL, I, W };
