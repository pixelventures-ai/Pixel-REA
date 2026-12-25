// The program as a whole: its parts, its routines and what they are called.
// Names, argument lists and types come from records the compiler wrote for each
// form and class (a routine's record gives its own slot in the object's table), never
// from the order of a list. A routine the program gives no name for says so.

import { Image, hex } from './vblens/pe.ts';
import { parseVBProject } from './vblens/structures.ts';
import type { VBControl, VBObject, VBProject } from './vblens/structures.ts';
import { parseForm } from './vblens/forms.ts';
import type { ParsedForm } from './vblens/forms.ts';
import { runtimeOrdinalName } from './vblens/runtime.ts';
import { INTERFACES_BY_GUID, INTERFACES_BY_NAME, VB_CLASSES_BY_NAME, lookupMember } from './vblens/data/vbclasses.ts';
import type { IfaceInfo, IfaceMember } from './vblens/data/vbclasses.ts';
import type { Ty } from './ir.ts';

export interface Arg { n: string; t: string; ref: boolean; ary?: boolean; opt?: boolean; cls?: string }
export interface Proc {
  key: number; // native: address of the code. P-code: address of the routine's descriptor
  obj: number;
  name: string;
  known: boolean; // the program itself gives this name
  kind: 'event' | 'public' | 'private' | 'main';
  prop?: 'Get' | 'Let' | 'Set';
  args?: Arg[]; // from the compiler's record; undefined when there is none
  ret?: string;
  isFunc?: boolean;
  slot?: number; // offset in the object's table
  order: number;
}
export interface PubVar { n: string; off: number; t: string; cls?: string }
/** A fixed-size array: the size of an element and, for each dimension in the order of the source, its length and lower bound. */
export interface Shape { size: number; vt: string; dims: { n: number; lb: number }[] }
export interface Obj {
  fixed: Map<number, Shape>; // offset of a variable -> the shape of the fixed array that stands there
  o: VBObject;
  base: number; // offset of the first slot of its own table
  slots: Map<number, { proc?: Proc; field?: number; how?: 'get' | 'let' | 'set' }>;
  vars: Map<number, PubVar>;
  iface: string;
  form?: ParsedForm;
  ctl: Map<number, VBControl>; // accessor offset -> control
}

export const TYPES: Record<number, string> = { 3: 'Boolean', 5: 'Byte', 6: 'Integer', 8: 'Long', 0xa: 'Single', 0xb: 'Double', 0xc: 'Date', 0xd: 'Currency', 0xf: 'Variant', 0x10: 'String', 0x13: '@own', 0x1b: 'Object', 0x1c: '@com', 0x1d: '@com', 0x1e: 'Long' };
export const TY: Record<string, Ty> = { Boolean: 'Bool', Byte: 'UI1', Integer: 'I2', Long: 'I4', Single: 'R4', Double: 'R8', Date: 'Date', Currency: 'Cy', Variant: 'Var', String: 'Str', Object: 'Obj' };

const VT: Record<number, string> = { 2: 'Integer', 3: 'Long', 4: 'Single', 5: 'Double', 6: 'Currency', 7: 'Date', 8: 'String', 9: 'Object', 11: 'Boolean', 12: 'Variant', 13: 'Object', 17: 'Byte' };

export class Program {
  img: Image;
  p: VBProject;
  objs: Obj[] = [];
  procs = new Map<number, Proc>();
  notes: string[] = [];
  objByInfo = new Map<number, Obj>();
  objByIface = new Map<string, Obj>();
  globals = new Map<number, { n: string; cls?: string }>();
  declByStub = new Map<number, string>();
  declByEntry = new Map<number, string>();
  returns = new Map<number, Ty>(); // routines of modules that callers use as functions: only the callers show it

  constructor(bytes: Uint8Array) {
    this.img = new Image(bytes);
    this.p = parseVBProject(this.img);
    for (const w of this.p.warnings) this.notes.push(w);
    if (this.img.sections.some(s => s.rawSize && s.rawOffset + s.rawSize > bytes.length)) this.notes.unshift('The file is cut short: it ends before its own headers say it should. Get a whole copy.');
    // where the code is said to stand is a claim of the file: keep it inside what the file really holds
    const sec = this.img.sectionOf(this.p.codeStart), top = sec ? sec.va + Math.min(sec.rawSize, sec.vsize || sec.rawSize) : 0;
    if (!sec || this.p.codeStart >= top) this.p.codeEnd = this.p.codeStart; else this.p.codeEnd = Math.min(Math.max(this.p.codeEnd, this.p.codeStart), top);
    for (const d of this.p.declares) if (d.type === 7) { // a function named by number has the number where the name's address would be
      const n = this.img.u32(d.entryVA + 4) ? 0 : this.img.u16(d.entryVA + 8);
      this.declByEntry.set(d.entryVA, n ? (/msvbvm/i.test(d.lib) && runtimeOrdinalName(d.lib, n)) || `Ordinal_${n}` : d.func || `Function_${hex(d.entryVA)}`);
    }
    for (const o of this.p.objects) this.objs.push(this.object(o));
    for (const o of this.objs) { this.objByInfo.set(o.o.infoVA, o); if (o.iface) this.objByIface.set(o.iface, o); }
    for (const o of this.objs) this.routines(o);
    if (this.p.subMainVA) {
      const k = this.p.isPCode ? this.descriptor(this.p.subMainVA) : this.p.subMainVA;
      const have = this.procs.get(k);
      if (have) { have.name = 'Main'; have.known = true; have.kind = 'main'; }
      else if (k) this.procs.set(k, { key: k, obj: -1, name: 'Main', known: true, kind: 'main', order: 0 });
    }
  }

  /** The description of a fixed array the program carries for the runtime. */
  shape(at: number): Shape | undefined {
    const { img } = this;
    if (!img.isMapped(at) || !img.isMapped(at + 15)) return undefined;
    const nd = img.u16(at), feat = img.u16(at + 2), size = img.u32(at + 4);
    if (!nd || nd > 60 || !(feat & 0x10) || !size || size > 0x100000 || img.u32(at + 8) || img.u32(at + 12) || !img.isMapped(at + 16 + 8 * nd - 1)) return undefined;
    const dims = Array.from({ length: nd }, (_, k) => ({ n: img.u32(at + 16 + 8 * k), lb: img.i32(at + 20 + 8 * k) })).reverse(); // the last dimension stands first
    // what no array can be: bounds outside a Long, or more bytes than a program can hold
    if (dims.some(d => !d.n || d.n > 0x7fffffff || d.lb + d.n - 1 > 0x7fffffff) || dims.reduce((x, d) => x * d.n, size) > 0x7fffffff) return undefined;
    const vt = feat & 0x80 && img.isMapped(at + 19 + 8 * nd) ? VT[img.u16(at + 16 + 8 * nd)] ?? '' : '';
    return { size, vt, dims };
  }
  private fixedArrays(r: Obj) {
    const { img } = this, t = r.o.publicBytesVA;
    if (!t || !img.isMapped(t) || !img.isMapped(t + 11)) return;
    const end = t + img.u16(t);
    for (let p = t + 12; p + 32 <= end && img.isMapped(p + 31); p += 2) {
      // offset, kind 5, then what the elements need when they are cleared away: nothing, a small code, or the description of a record
      const kind = img.u16(p + 2); if ((kind & 0xff) !== 5 || kind & 0xde00 || kind & 0x100) continue; // 0005 or 2005; with 0100 the array has no fixed size
      let at = p + 16, q = this.shape(at);
      for (let k = 8; !q && k <= 40; k += 2) q = this.shape(at = p + k); // what the elements need when they are cleared away may take more room
      if (!q) continue;
      r.fixed.set(img.u16(p), q);
      if (r.o.kind === 'Module' && r.o.modulePublicVA) this.fixedAt.set(r.o.modulePublicVA + img.u16(p), q);
      p = at + 16 + 8 * q.dims.length + (q.vt ? 4 : 0) - 2;
    }
  }
  fixedAt = new Map<number, Shape>(); // the same for the variables of standard modules, by address

  private object(o: VBObject): Obj {
    const { img } = this;
    const r: Obj = { o, base: 0, slots: new Map(), vars: new Map(), fixed: new Map(), iface: '', ctl: new Map() };
    this.fixedArrays(r);
    if (!o.optInfoVA) return r;
    const op = o.optInfoVA;
    r.base = (7 + img.u16(op + 0x2a)) * 4;
    if (r.base > 0x2000) r.base = o.vtableBase;
    const g = img.u32(op + 0x1c);
    if (img.u32(op + 0x10) && img.isMapped(g) && img.isMapped(img.u32(g))) r.iface = img.guid(img.u32(g));
    if (o.formDataVA) {
      try { r.form = parseForm(img, this.p, o); } catch (e) { this.notes.push(`${o.name}: its design could not be read (${(e as Error).message})`); }
      for (const e of r.form?.errors ?? []) this.notes.push(`${o.name}: design: ${e}`);
    }
    const size = o.kind === 'UserControl' ? 0x7a4 - 0x400 : 0x2f8;
    if (o.kind !== 'Class') for (const c of o.controls) if (c.ctlIndex !== 0xffff && c.ctlIndex !== undefined && !['Form', 'MDIForm', 'UserControl', 'PropertyPage', 'UserDocument'].includes(c.className)) r.ctl.set((o.kind === 'UserControl' ? USERCONTROL_CTL : o.kind === 'PropertyPage' ? PROPPAGE_CTL : size) + c.ctlIndex * 4, c);
    return r;
  }

  /** P-code: the descriptor a stub loads. */
  descriptor(stub: number): number {
    const { img } = this;
    if (!img.isMapped(stub)) return 0;
    for (const at of [0, 2, 9]) if (img.u8(stub + at) === 0xba) {
      const d = img.u32(stub + at + 1);
      if (this.isDescriptor(d)) return d;
    }
    return this.isDescriptor(stub) ? stub : 0;
  }
  isDescriptor(d: number): boolean {
    const { img } = this;
    if (!img.isMapped(d) || !img.isMapped(d + 0xb)) return false;
    const size = img.u16(d + 8);
    return size > 0 && img.isMapped(d - size) && this.p.objects.some(o => o.infoVA === img.u32(d));
  }

  /** Native: where a table entry's little jump goes. */
  target(stub: number): number {
    const { img } = this;
    let va = stub;
    for (let k = 0; k < 4 && img.isMapped(va); k++) {
      const b = img.u8(va);
      if (b === 0xe9) return (va + 5 + img.i32(va + 1)) >>> 0;
      if (b === 0xeb) { va = (va + 2 + ((img.u8(va + 1) << 24) >> 24)) >>> 0; continue; }
      if (b === 0x81 && img.u8(va + 1) === 0x6c) { va += 8; continue; }
      if (b === 0x83 && img.u8(va + 1) === 0x6c) { va += 5; continue; }
      break;
    }
    return 0;
  }

  private routines(r: Obj) {
    const { img, p } = this;
    const o = r.o;
    const key = (stub: number) => (p.isPCode ? this.descriptor(stub) : this.target(stub));
    const add = (k: number, q: Omit<Proc, 'key' | 'obj' | 'order'>): Proc => {
      const have = this.procs.get(k);
      if (have) { if (q.known && !have.known) Object.assign(have, q); else if (q.slot !== undefined) have.slot = q.slot; return have; }
      const n: Proc = { key: k, obj: o.index, order: 0, ...q };
      this.procs.set(k, n);
      return n;
    };
    // the object's own table
    const inCode = (t: number) => t >= p.codeStart && t < p.codeEnd;
    if (o.methodTableVA && o.methodTableCount < 20000) for (let k = 0; k < o.methodTableCount; k++) {
      const stub = img.u32(o.methodTableVA + 4 * k), off = r.base + 4 * k;
      if (!stub || !img.isMapped(stub)) continue;
      const acc = this.accessor(stub);
      if (acc) { r.slots.set(off, acc); continue; }
      const t = key(stub);
      if (!t || !p.isPCode && !inCode(t)) continue;
      r.slots.set(off, { proc: add(t, { name: '', known: false, kind: 'private', slot: off }) });
    }
    // records of the public routines: name, slot, arguments
    const priv = img.u32(o.infoVA + 0x0c);
    const recs = img.isMapped(priv) ? img.u32(priv + 0x18) : 0;
    if (img.isMapped(recs)) for (let k = 0; k < o.methodCount && k < 20000; k++) {
      const rec = img.u32(recs + 4 * k), name = o.methodNames[k];
      if (!rec || !img.isMapped(rec) || img.u16(rec + 4) !== 0xffff) continue;
      const off = img.u16(rec + 2) & ~3;
      const s = r.slots.get(off);
      const sig = this.signature(rec);
      if (!s?.proc || !name) continue;
      Object.assign(s.proc, { name, known: true, kind: 'public', ...sig });
    }
    // public variables
    const nv = img.isMapped(priv) ? img.u16(priv + 0x10) : 0, vars = img.isMapped(priv) ? img.u32(priv + 0x20) : 0;
    if (img.isMapped(vars)) for (let k = 0; k < nv + 64; k++) {
      const v = img.u32(vars + 4 * k);
      if (!v || !img.isMapped(v)) { if (k >= nv) break; continue; }
      const nm = img.isMapped(img.u32(v)) ? img.cstr(img.u32(v), 256) : '';
      if ((img.u32(v + 0xc) >>> 16) !== 0x4003 || !/^[A-Za-z][\w]*$/.test(nm)) { if (k >= nv) break; continue; }
      const code = img.u32(v + 0x18), base = TYPES[code & 0x1f] ?? 'Variant';
      r.vars.set(img.u32(v + 0x14), { n: nm, off: img.u32(v + 0x14), t: base[0] === '@' ? 'Object' : base, cls: this.className(code & 0x1f, img.u32(v + 0x1c)) });
    }
    // event handlers: the control's own event table names them
    for (const c of o.controls) for (const e of c.events) {
      const t = key(e.stubVA);
      if (!t || !p.isPCode && !inCode(t)) continue;
      const self = ['Form', 'MDIForm', 'UserControl', 'PropertyPage', 'UserDocument', 'Class'].includes(c.className);
      const cls = VB_CLASSES_BY_NAME[c.className];
      // a control from a library file has nine events of the form itself before its own
      if (/^Event\d+$/.test(e.name) && cls && cls.lib !== 'VB' && c.eventCount === cls.events.length + 9 && e.slot >= 9) e.name = cls.events[e.slot - 9];
      const known = !/^Event\d+$/.test(e.name);
      const pars = cls?.eventParams[cls.events.indexOf(e.name)];
      const args: Arg[] | undefined = known && pars ? [...(c.isArray ? [{ n: 'Index', t: 'Integer', ref: true }] : []), ...pars.map((q, i) => { const m = /^(\w+)?\s*As\s+(.+?)(\*)?$/.exec(q); return { n: m?.[1] || `arg${i + 1}`, t: m?.[2] ?? 'Variant', ref: !!m?.[3] }; })] : undefined;
      add(t, { name: `${self ? c.className : c.name}_${e.name}`, known, kind: 'event', args });
      const q = this.procs.get(t)!;
      if (q.kind !== 'event') Object.assign(q, { name: `${self ? c.className : c.name}_${e.name}`, known, kind: 'event', args });
    }
    // P-code: the list of all routines, in the order of the source file
    if (p.isPCode && img.isMapped(o.pcodeMethodsVA)) {
      let n = 0;
      for (let k = 0; k < o.pcodeMethodCount && k < 20000; k++) {
        const d = this.descriptor(img.u32(o.pcodeMethodsVA + 4 * k));
        if (!d) continue;
        const q = add(d, { name: '', known: false, kind: 'private' });
        if (!q.known && o.methodNames[k]) Object.assign(q, { name: o.methodNames[k], known: true, kind: 'public' });
        q.order = ++n;
      }
    }
    let n = 0;
    for (const q of [...this.procs.values()].filter(q => q.obj === o.index).sort((a, b) => a.order - b.order || a.key - b.key)) { q.order = ++n; if (!q.name) q.name = `${o.name}_routine${n}`; }
  }

  /** add dword [esp+4], field ; mov ecx, thunk ; jmp ecx : reads or writes a public variable */
  private accessor(st: number): { field: number; how: 'get' | 'let' | 'set' } | undefined {
    const { img } = this;
    let field = -1, q = 0;
    if (img.u32(st) === 0x24048158 && img.u8(st + 19) === 0xb9) { // a variable declared WithEvents
      const w = /^(Get|Put|Set)MemEvent$/.exec(this.importAt(img.u32(st + 20)) ?? '');
      return w ? { field: img.u32(st + 4), how: w[1] === 'Get' ? 'get' : w[1] === 'Put' ? 'let' : 'set' } : undefined;
    }
    if (img.u32(st) === 0x04244481) { field = img.u32(st + 4); q = st + 8; }
    else if (img.u32(st) === 0x04244483) { field = img.u8(st + 4); q = st + 5; }
    if (field < 0 || img.u8(q) !== 0xb9) return undefined;
    const m = /^(Get|Put|Set)Mem/.exec(this.importAt(img.u32(q + 1)) ?? '');
    return m ? { field, how: m[1] === 'Get' ? 'get' : m[1] === 'Put' ? 'let' : 'set' } : undefined;
  }

  signature(rec: number): { args: Arg[]; ret?: string; isFunc: boolean; prop?: 'Get' | 'Let' | 'Set' } {
    const { img } = this;
    const size = img.u8(rec), isFunc = !!(img.u8(rec + 1) & 1), n = size >> 2, names = img.u32(rec + 0x10);
    const kind = size & 3, prop = kind === 1 ? 'Get' : kind === 2 ? 'Let' : kind === 3 ? 'Set' : undefined;
    const ent: Arg[] = [];
    let at = rec + 0x21;
    for (let k = 0; k < n; k++) {
      let guard = 0;
      while (img.u8(at) === 0 && guard++ < 8) at++;
      const b = img.u8(at++);
      const t = TYPES[b & 0x1f] ?? 'Variant';
      let cls: string | undefined;
      if ([0x13, 0x1c, 0x1d].includes(b & 0x1f)) { at = (at + 3) & ~3; cls = this.className(b & 0x1f, img.u32(at)); at += 4; }
      ent.push({ n: '', t: t[0] === '@' ? 'Object' : t, ref: !!(b & 0x20), ary: !!(b & 0x40), opt: !!(b & 0x80), cls });
    }
    const ret = isFunc ? ent.pop() : undefined;
    ent.forEach((a, k) => { const q = img.isMapped(names) ? img.u32(names + 4 * k) : 0; a.n = q && img.isMapped(q) ? img.cstr(q, 128) : `arg${k + 1}`; });
    return { args: ent, ret: ret && (ret.t + (ret.ary ? '()' : '')), isFunc, prop };
  }

  className(code: number, ref: number): string | undefined {
    const { img } = this;
    if (code === 0x13) return this.p.objects.find(o => o.infoVA === ref)?.name;
    if ((code === 0x1c || code === 0x1d) && img.isMapped(ref)) {
      const g = img.u32(ref + 4);
      return img.isMapped(g) ? INTERFACES_BY_GUID[img.guid(g)]?.name : undefined;
    }
    return undefined;
  }

  /** The runtime function or Declare behind an address: an import slot, a jump to one, or a Declare stub. */
  importAt(a: number): string | undefined {
    const { img } = this;
    const name = (slot: number) => { const i = img.importsByIat.get(slot); return i ? i.name ?? (i.ordinal !== null ? runtimeOrdinalName(i.dll, i.ordinal) ?? `${i.dll}#${i.ordinal}` : undefined) : undefined; };
    if (img.importsByIat.has(a)) return name(a);
    if (img.u8(a) === 0xff && img.u8(a + 1) === 0x25) return name(img.u32(a + 2));
    return undefined;
  }
  declareAt(a: number): string | undefined {
    const { img } = this;
    if (img.u8(a) === 0xa1 && img.u8(a + 5) === 0x0b && img.u8(a + 11) === 0x68) return this.declByEntry.get(img.u32(a + 12));
    return undefined;
  }

  /** A class reference: an ObjectInfo of this program, or {2, class id, interface id}. */
  classRef(a: number): { cls: string; own?: Obj; iid?: string } | undefined {
    const { img } = this;
    const own = this.objByInfo.get(a);
    if (own) return { cls: own.o.name, own };
    const n = img.u32(a);
    if (n <= 3 && img.isMapped(img.u32(a + 4)) && img.isMapped(img.u32(a + 8))) {
      const cid = img.guid(img.u32(a + 4)), iid = img.guid(img.u32(a + 8));
      const i = INTERFACES_BY_GUID[iid];
      const k = Object.values(VB_CLASSES_BY_NAME).find(c => c.clsid === cid);
      if (cid === '{FCFB3D23-A0FA-1068-A738-08002B3371B5}') return { cls: '@Global', iid };
      return { cls: k ? (k.lib === 'VB' ? k.name : `${k.lib}.${k.name}`.replace(/^(\w+)\.\1\./, '$1.')) : KNOWN_CLASS[cid] ?? i?.name?.replace(/^_/, '') ?? `[Class ${cid}]`, iid };
    }
    return undefined;
  }

  /** What an object's table holds at an offset. `cls` is a class of this program or an interface name. */
  member(cls: string | undefined, iid: string | undefined, off: number): Member | undefined {
    const own = (iid ? this.objByIface.get(iid) : undefined) ?? (cls ? this.objs.find(o => o.o.name === cls && o.o.kind !== 'Module') : undefined);
    if (own) {
      const s = own.slots.get(off);
      if (s?.proc) return { proc: s.proc, n: s.proc.name, g: 'call' };
      if (s?.how) { const v = own.vars.get(s.field!); const w = own.o.controls.find(c => c.fieldOffset === s.field! + 4); return { n: v?.n ?? w?.name ?? `field_${hex(s.field!)}`, g: s.how, t: v?.t ?? 'Object', cls: v?.cls ?? w?.className }; }
      const c = own.ctl.get(off);
      if (c) return { n: c.name, g: 'get', ctl: c, cls: c.className };
      const at = own.o.kind === 'UserControl' ? USERCONTROL_CTL : own.o.kind === 'PropertyPage' ? PROPPAGE_CTL : 0x2f8;
      const d = own.form && off >= at && off < own.base ? own.form.byId.get((off - at) / 4) : undefined; // lines, shapes and others that have no events
      if (d) { const cls = d.className.replace(/^VB\./, ''); return { n: d.name, g: 'get', cls, ctl: { className: cls, name: d.name, isArray: d.arrayIndex !== undefined } as VBControl }; }
      const b = own.o.kind === 'Form' ? '_Form' : own.o.kind === 'MDIForm' ? '_MDIForm' : own.o.kind === 'UserControl' ? '_UserControl' : own.o.kind === 'PropertyPage' ? '_PropertyPage' : own.o.kind === 'UserDocument' ? '_UserDocument' : '';
      const m = b ? lookupMember(b, off) : undefined;
      return m && this.lib(m);
    }
    const bag = /^_?PropertyBag$/.test(cls ?? '') ? BAG[off] : undefined; if (bag) return bag;
    const i = this.iface(cls, iid);
    const m = i && lookupMember(i, off);
    return m && this.lib(m);
  }
  /** An interface of a library nobody here has a description of: the class that was assumed for the object says nothing about it. */
  foreign(iid: string | undefined, cls: string | undefined): boolean { return !!iid && iid !== '{00000000-0000-0000-0000-000000000000}' && !this.objByIface.get(iid) && !INTERFACES_BY_GUID[iid] && !/^_?PropertyBag$/.test(cls ?? '') && !this.objs.some(o => o.o.name === cls); }
  iface(cls?: string, iid?: string): IfaceInfo | undefined {
    if (iid && INTERFACES_BY_GUID[iid]) return INTERFACES_BY_GUID[iid];
    if (!cls) return undefined;
    const k = VB_CLASSES_BY_NAME[cls] ?? VB_CLASSES_BY_NAME[cls.split('.').pop()!];
    if (k && INTERFACES_BY_NAME[`${k.lib}::${k.iface}`]) return INTERFACES_BY_NAME[`${k.lib}::${k.iface}`];
    return (k && INTERFACES_BY_NAME[k.iface]) ?? INTERFACES_BY_NAME[cls] ?? INTERFACES_BY_NAME['_' + cls];
  }
  private lib(m: IfaceMember): Member {
    const pars = m.params.map(q => { const i = q.indexOf(':'); return { n: q.slice(0, i), t: q.slice(i + 1) }; });
    return { n: m.name, g: m.kind === 'method' ? 'call' : m.kind, pars };
  }
}

/** The bag a control keeps its settings in. */
const BAG: Record<number, Member> = {
  0x1c: { n: 'ReadProperty', g: 'call', pars: [{ n: 'Name', t: 'String' }, { n: 'DefaultValue', t: 'Variant?' }, { n: 'retval', t: 'Variant*' }] },
  0x20: { n: 'WriteProperty', g: 'call', pars: [{ n: 'Name', t: 'String' }, { n: 'Value', t: 'Variant' }, { n: 'DefaultValue', t: 'Variant?' }] },
};
export interface Member { n: string; g: 'get' | 'let' | 'set' | 'call'; proc?: Proc; pars?: { n: string; t: string }[]; t?: string; cls?: string; ctl?: VBControl }

const USERCONTROL_CTL = 0x39c, PROPPAGE_CTL = 0x2f0;
const KNOWN_CLASS: Record<string, string> = {
  '{A4C4671C-499F-101B-BB78-00AA00383CBB}': 'Collection', '{EE09B103-97E0-11CF-978F-00A02463E06F}': 'Scripting.Dictionary', '{0D43FE01-F093-11CF-8940-00A0C9054228}': 'Scripting.FileSystemObject',
  '{00000514-0000-0010-8000-00AA006D2EA4}': 'ADODB.Connection', '{00000507-0000-0010-8000-00AA006D2EA4}': 'ADODB.Command', '{00000535-0000-0010-8000-00AA006D2EA4}': 'ADODB.Recordset', '{00000566-0000-0010-8000-00AA006D2EA4}': 'ADODB.Stream',
  '{72C24DD5-D70A-438B-8A42-98424B88AFB8}': 'WScript.Shell',
};

/** Words a library type is written with -> width on the stack and type. */
export function libType(t: string): { ty: Ty; out: boolean; dw: number; cls?: string } {
  t = t.replace(/\?$/, ''); // may be left out
  const out = /\*$/.test(t);
  const b = t.replace(/\*+$/, '');
  const stars = t.length - b.length;
  const ty = TY[b] ?? (b === 'Unknown' || b === 'Dispatch' || stars >= 2 || /^(Imported|_|I[A-Z])/.test(b) ? 'Obj' : 'I4');
  if (ty === 'Obj') return { ty, out: stars >= 2, dw: 1, cls: b === 'Imported' ? undefined : b };
  return { ty, out, dw: out ? 1 : ty === 'Var' ? 4 : ty === 'R8' || ty === 'Cy' || ty === 'Date' ? 2 : 1 };
}
/** What every control has from the form it stands on, whatever library it comes from (the numbers are Windows' own, in olectl.h). */
const EXTENDER: Record<number, string> = { 0: 'Name', 1: 'Index', 3: 'Left', 4: 'Top', 5: 'Width', 6: 'Height', 7: 'Visible', 8: 'Parent', 9: 'DragMode', 0xa: 'DragIcon', 0xb: 'Tag', 0xe: 'TabStop', 0xf: 'TabIndex', 0x32: 'HelpContextID', 0x37: 'Default', 0x38: 'Cancel', 0x45: 'ToolTipText' };
export const extender = (disp: number): string => ((disp >>> 0) - 0x80010000 >= 0 && EXTENDER[(disp >>> 0) - 0x80010000]) || `DispID_${hex(disp >>> 0)}`;
export { hex };
