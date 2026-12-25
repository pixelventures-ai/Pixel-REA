// The small language both readers (P-code and native) translate into.
// An expression is exactly what the program computes; nothing here is a guess.
// Anything a reader could not work out is a `bad` expression, and a routine that
// still holds one when it is printed is marked INCOMPLETE.

export type Ty = 'I1' | 'UI1' | 'I2' | 'I4' | 'R4' | 'R8' | 'Cy' | 'Date' | 'Bool' | 'Str' | 'Var' | 'Obj' | 'Rec' | 'Ary' | '';

export type E =
  | { k: 'i'; v: number; t?: Ty }
  | { k: 'f'; v: number; t?: Ty }
  | { k: 's'; v: string; t?: Ty }
  | { k: 'w'; v: string; t?: Ty } // a word of the language: Nothing, Null, Empty, True
  | { k: 'miss'; t?: Ty } // an argument left out
  | { k: 'var'; n: string; slot?: number; t?: Ty; cls?: string } // storage with a name
  | { k: 'fld'; o: E; n: string; t?: Ty; cls?: string }
  | { k: 'ix'; a: E; i: E[]; t?: Ty }
  | { k: 'mem'; o: E; n: string; a: E[]; g: 'get' | 'call'; t?: Ty; cls?: string }
  | { k: 'call'; f: string; a: E[]; t?: Ty; cls?: string }
  | { k: 'bin'; op: string; l: E; r: E; t?: Ty }
  | { k: 'un'; op: string; e: E; t?: Ty }
  | { k: 'adr'; e: E; t?: Ty } // the address of storage: an argument passed by reference
  | { k: 'new'; c: string; t?: Ty }
  | { k: 'is'; e: E; c: string; t?: Ty }
  | { k: 'bad'; why: string; t?: Ty };

export type S =
  | { k: 'set'; d: E; e: E; obj?: boolean; va: number; tmp?: boolean; word?: string; whole?: boolean; dbl?: boolean }
  | { k: 'do'; e: E; va: number; to?: number }
  | { k: 'raw'; t: string; a: E[]; va: number; end?: boolean } // a statement with its own form: Print #, ReDim, On Error
  | { k: 'free'; slots: number[]; va: number }
  | { k: 'line'; va: number }; // where a new line of the source begins, when the program keeps that

/** How a block ends. Block numbers are start addresses. */
export type T =
  | { k: 'go'; to: number }
  | { k: 'if'; c: E; t: number; f: number }
  | { k: 'for'; head: string; ctr: E; a: E[]; body: number; out: number; va: number }
  | { k: 'next'; body: number; out: number }
  | { k: 'on'; how: 'GoTo' | 'GoSub'; e: E; to: number[]; f: number }
  | { k: 'gosub'; to: number; f: number }
  | { k: 'ret' } // leaves the routine
  | { k: 'gret' } // Return from a GoSub
  | { k: 'stop' } // End, or a jump that never comes back
  | { k: 'res'; t: string; to?: number };

export interface Block { id: number; s: S[]; t: T; exits?: boolean }

export const I = (v: number, t: Ty = 'I4'): E => ({ k: 'i', v, t });
export const F = (v: number, t: Ty = 'R8'): E => ({ k: 'f', v, t });
/** Four bytes read as a Single. */
export const FLT = (bits: number): E => { const d = new DataView(new ArrayBuffer(4)); d.setInt32(0, bits | 0, true); return F(d.getFloat32(0, true), 'R4'); };
export const STR = (v: string): E => ({ k: 's', v });
export const W = (v: string): E => ({ k: 'w', v });
export const BAD = (why: string): E => ({ k: 'bad', why });
export const CALL = (f: string, a: E[], t: Ty = '', cls?: string): E => ({ k: 'call', f, a, t, cls });
export const BIN = (op: string, l: E, r: E, t: Ty = ''): E => {
  // True and False are stored as the numbers -1 and 0
  if (l.t === 'Bool' && r.k === 'i' && (r.v === 0 || r.v === -1)) r = { ...r, t: 'Bool' };
  if (r.t === 'Bool' && l.k === 'i' && (l.v === 0 || l.v === -1)) l = { ...l, t: 'Bool' };
  return { k: 'bin', op, l, r, t };
};

export function kids(e: E): E[] {
  switch (e.k) {
    case 'fld': return [e.o];
    case 'ix': return [e.a, ...e.i];
    case 'mem': return [e.o, ...e.a];
    case 'call': return e.a;
    case 'bin': return [e.l, e.r];
    case 'un': case 'adr': case 'is': return [e.e];
    default: return [];
  }
}

export function map(e: E, f: (e: E) => E | undefined): E {
  const r = f(e);
  if (r) return r;
  switch (e.k) {
    case 'fld': return { ...e, o: map(e.o, f) };
    case 'ix': return { ...e, a: map(e.a, f), i: e.i.map(x => map(x, f)) };
    case 'mem': return { ...e, o: map(e.o, f), a: e.a.map(x => map(x, f)) };
    case 'call': return { ...e, a: e.a.map(x => map(x, f)) };
    case 'bin': return { ...e, l: map(e.l, f), r: map(e.r, f) };
    case 'un': case 'adr': case 'is': return { ...e, e: map(e.e, f) };
    default: return e;
  }
}

export function walk(e: E, f: (e: E) => void) { f(e); for (const x of kids(e)) walk(x, f); }
export function some(e: E, f: (e: E) => boolean): boolean { return f(e) || kids(e).some(x => some(x, f)); }

/** Does working this out do anything, or read anything that another statement could change? */
export const calls = (e: E) => some(e, x => x.k === 'mem' || x.k === 'call' && !PURE.has(x.f) && !((x as { key?: number }).key === undefined && PURE_TEXT.test(x.f)) || x.k === 'new');
export const fixed = (e: E) => !some(e, x => x.k !== 'i' && x.k !== 'f' && x.k !== 's' && x.k !== 'w' && x.k !== 'miss' && x.k !== 'bin' && x.k !== 'un' && x.k !== 'adr');
const PURE_TEXT = /^(Left|Right|Mid|Trim|LTrim|RTrim|UCase|LCase|Asc|AscW|Chr|ChrW|Str|Val|Hex|Oct|Space|String|InStr|InStrRev|StrComp|Replace|StrReverse|RGB|QBColor|VarType|TypeName|IsNull|IsEmpty|IsNumeric|IsDate|IsArray|IsObject|IsError|IsMissing|Sin|Cos|Tan|Atn|Exp|Log|Sqr)\$?$/;
const PURE = new Set(['CStr', 'CInt', 'CLng', 'CByte', 'CBool', 'CSng', 'CDbl', 'CCur', 'CDate', 'CVar', 'Len', 'LenB', 'Abs', 'Sgn', 'Int', 'Fix']);

export const NOT: Record<string, string> = { '=': '<>', '<>': '=', '<': '>=', '>=': '<', '>': '<=', '<=': '>' };
/** The opposite of a condition. A comparison is only turned round when neither side can be Null or not-a-number. */
export function negate(e: E): E {
  if (e.k === 'un' && e.op === 'Not') return e.e;
  if (e.k === 'w' && e.v === 'True') return W('False');
  if (e.k === 'w' && e.v === 'False') return W('True');
  if (e.k === 'bin' && NOT[e.op] && e.t !== 'Var') return { ...e, op: NOT[e.op] };
  return { k: 'un', op: 'Not', e, t: 'Bool' };
}

// ---- printing ---------------------------------------------------------------------

const PREC: Record<string, number> = { '^': 13, neg: 12, '*': 11, '/': 11, '\\': 10, Mod: 9, '+': 8, '-': 8, '&': 7, '=': 6, '<>': 6, '<': 6, '>': 6, '<=': 6, '>=': 6, Like: 6, Is: 6, Not: 5, And: 4, Or: 3, Xor: 2, Eqv: 1, Imp: 0 };

export function str(s: string): string {
  if (s === '') return '""';
  const out: string[] = [];
  let run = '';
  const flush = () => { if (run) { out.push('"' + run.replace(/"/g, '""') + '"'); run = ''; } };
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 13 && s.charCodeAt(i + 1) === 10) { flush(); out.push('vbCrLf'); i++; continue; }
    if (c < 32 || c === 0x7f) {
      flush();
      out.push(c === 9 ? 'vbTab' : c === 13 ? 'vbCr' : c === 10 ? 'vbLf' : c === 0 ? 'vbNullChar' : `Chr$(${c})`);
      continue;
    }
    if (c >= 0xd800 && c < 0xe000 && !(c < 0xdc00 && s.charCodeAt(i + 1) >= 0xdc00) && !(c >= 0xdc00 && s.charCodeAt(i - 1) >= 0xd800 && s.charCodeAt(i - 1) < 0xdc00) || c === 0xfeff || c === 0x2028 || c === 0x2029 || (c >= 0x80 && c < 0xa0)) {
      flush(); out.push(`ChrW$(&H${c.toString(16).toUpperCase()})`); continue;
    }
    run += s[i];
  }
  flush();
  return out.length === 1 ? out[0] : out.join(' & ');
}

export const hx = (v: number) => (v >>> 0).toString(16).toUpperCase();

function int(v: number, t?: Ty): string {
  if (t === 'Bool') return v === 0 ? 'False' : v === -1 ? 'True' : `CBool(${v})`;
  if (v === -2147483648) return '&H80000000';
  if (Math.abs(v) >= 0x10000 && (v & 0xfff) === 0 || v < -65536) return `&H${hx(v)}`;
  return String(v);
}

function float(v: number, t?: Ty): string {
  if (Number.isNaN(v)) return '(0# / 0#)';
  if (v === Infinity) return '(1# / 0#)';
  if (v === -Infinity) return '(-1# / 0#)';
  if (t === 'Date') return `CDate(${v})`;
  let s = t === 'R4' ? String(Number(v.toPrecision(7))) : t === 'Cy' ? String(v) : String(v);
  if (t === 'R4' && Math.fround(Number(s)) !== v) s = String(Number(v.toPrecision(9)));
  s = s.replace('e+', 'E+').replace('e-', 'E-');
  return s + (t === 'Cy' ? '@' : t === 'R4' ? '!' : /[.E]/.test(s) ? '' : '#');
}

export function show(e: E, p = -1): string {
  const paren = (q: number, s: string) => (q < p ? `(${s})` : s);
  switch (e.k) {
    case 'i': return e.v < 0 && !(e.t === 'Bool') ? paren(12, int(e.v, e.t)) : int(e.v, e.t);
    case 'f': return e.v < 0 ? paren(12, float(e.v, e.t)) : float(e.v, e.t);
    case 's': { const s = str(e.v); return / & /.test(s) && s[0] !== '"' || /" & | & "/.test(s) ? paren(7, s) : s; }
    case 'w': return e.v;
    case 'miss': return '';
    case 'var': return e.n;
    case 'fld': return `${show(e.o, 20)}.${e.n}`;
    case 'ix': return `${show(e.a, 20)}(${e.i.map(x => show(x)).join(', ')})`;
    case 'mem': if (e.o.k === 'var' && e.o.n === '@Global') return `${e.n}${args(e.a)}`; return `${show(e.o, 20)}${e.n ? '.' + e.n : ''}${args(e.a)}`;
    case 'call': return `${e.f}${args(e.a)}`;
    case 'bin': { const q = PREC[e.op] ?? 6; return paren(q, `${show(e.l, q)} ${e.op} ${show(e.r, q + 1)}`); }
    case 'un': return e.op === 'Not' ? paren(5, `Not ${show(e.e, 5)}`) : paren(12, `-${show(e.e, 12)}`);
    case 'adr': return show(e.e, p);
    case 'new': return `New ${e.c}`;
    case 'is': return paren(6, `TypeOf ${show(e.e, 20)} Is ${e.c}`);
    case 'bad': return `[? ${e.why}]`;
  }
}

/** Arguments, with trailing omitted ones dropped. */
export function trim(a: E[]): E[] { let n = a.length; while (n && a[n - 1].k === 'miss') n--; return a.slice(0, n); }
function args(a: E[]): string { const t = trim(a); return t.length ? `(${t.map(x => show(x)).join(', ')})` : ''; }

/** A call written as a statement: no brackets round the arguments. */
/** Line, Circle and PSet have a syntax of their own; the first argument says which parts the source gave. */
function drawing(e: Extract<E, { k: 'mem' }>): string | undefined {
  const f = e.a[0], at = (x: E, y: E) => `(${show(x)}, ${show(y)})`, who = `${show(e.o, 20)}.${e.n} `;
  if (f?.k !== 'i') return undefined;
  if (e.n === 'Line' && e.a.length === 6 && !(f.v & ~0x2e)) return `${who}${f.v & 4 ? at(e.a[1], e.a[2]) : ''}-${f.v & 8 ? 'Step' : ''}${at(e.a[3], e.a[4])}${f.v & 2 ? ', ' + show(e.a[5]) : f.v & 0x20 ? ', ' : ''}${f.v & 0x20 ? ', BF' : ''}`;
  const none = (x: E) => x.k === 'miss' || (x.k === 'i' || x.k === 'f') && x.v === 0;
  if (e.n === 'Circle' && e.a.length === 8 && !(f.v & ~2) && e.a.slice(5).every(none)) return `${who}${at(e.a[1], e.a[2])}, ${show(e.a[3])}${f.v & 2 ? ', ' + show(e.a[4]) : ''}`;
  if (e.n === 'PSet' && e.a.length === 4 && !(f.v & ~2)) return `${who}${at(e.a[1], e.a[2])}${f.v & 2 ? ', ' + show(e.a[3]) : ''}`;
  return undefined;
}
export function asStatement(e: E): string {
  if (e.k === 'adr') return asStatement(e.e);
  if (e.k === 'call' && /^RaiseEvent /.test(e.f)) return show(e);
  if (e.k === 'call') { const t = trim(e.a); return e.f + (t.length ? ' ' + t.map(x => show(x)).join(', ') : ''); }
  const pic = e.k === 'mem' ? drawing(e) : undefined; if (pic) return pic;
  if (e.k === 'mem') { const t = trim(e.a); return `${e.o.k === 'var' && e.o.n === '@Global' ? '' : show(e.o, 20) + '.'}${e.n}` + (t.length ? ' ' + t.map(x => show(x)).join(', ') : ''); }
  return `Call ${show(e)}`;
}
