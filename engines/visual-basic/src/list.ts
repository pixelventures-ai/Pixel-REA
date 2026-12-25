// The instructions of one routine as they stand in the program: what the recovered text is checked against.
import { decode as x86 } from './vblens/decoder.ts';
import type { Operand } from './vblens/decoder.ts';
import { decode as pcode } from './pcode.ts';
import { routinesOf } from './native.ts';
import type { Proc, Program } from './project.ts';

const MOST = 20000; // lines; the longest routine seen in any test program has under 9,000
const hx = (v: number, n = 0) => (v >>> 0).toString(16).padStart(n, '0');

/** `name` as the recovered files write it, in the part called `part`; a property has more than one. */
export function instructions(P: Program, part: string, name: string): string {
  const flows = P.p.isPCode ? undefined : routinesOf(P);
  const plain = (n: string) => n.replace(/[^\p{L}\p{N}_-]/gu, '_').toLowerCase(); // as the name of its file is written
  const o = P.objs.find(x => plain(x.o.name) === plain(part));
  const found = [...P.procs.values()].filter(q => q.obj === (o?.o.index ?? -1) && q.name.toLowerCase() === name.toLowerCase()).sort((a, b) => a.order - b.order);
  const starts = flows ? [...P.procs.values()].map(q => q.key).sort((a, b) => a - b) : [];
  return found.map(q => `' ${part}.${q.name}${q.prop ? ` (Property ${q.prop})` : ''}\n` + (flows ? native(P, q, starts) : packed(P, q))).join('\n\n');
}

function native(P: Program, q: Proc, starts: number[]): string {
  const { img } = P, end = Math.min(starts.find(s => s > q.key) ?? P.p.codeEnd, P.p.codeEnd), out: string[] = [];
  const text = (a: number) => { const s = img.isMapped(a) && img.isMapped(a - 4) && a > img.imageBase + 0x1000 && img.u32(a - 4) < 0x4000 && !(img.u32(a - 4) & 1) ? img.wstr(a, 120) : ''; return s && /^[\x20-\x7e\u00a0-\uffff]+$/.test(s) && s.length * 2 === Math.min(img.u32(a - 4), 240) ? `   ' "${s}"` : ''; };
  const one = (o: Operand): string => {
    if (o.t === 'r') return o.r!;
    if (o.t === 'i') return hx(o.v!);
    if (o.t === 'j') return P.importAt(o.v!) ?? P.declareAt(o.v!) ?? P.procs.get(o.v!)?.name ?? hx(o.v!);
    const imp = !o.base && !o.idx ? P.importAt((o.disp ?? 0) >>> 0) : undefined; if (imp) return `[${imp}]`;
    const d = o.disp ?? 0, r = [o.base, o.idx && o.idx + ((o.sc ?? 1) > 1 ? `*${o.sc}` : '')].filter(Boolean).join('+');
    return `${{ 1: 'byte ', 2: 'word ', 8: 'qword ' }[o.sz as 1] ?? ''}[${o.seg ? o.seg + ':' : ''}${r}${d || !r ? (r ? (d < 0 ? '-' : '+') : '') + hx(r ? Math.abs(d) : d) : ''}]`;
  };
  for (let va = q.key; va < end && img.isMapped(va) && out.length < MOST;) {
    const i = x86(img.bytes, img.offsetOf(va), va);
    if (i.bad || !i.len) { out.push(`${hx(va, 8)}  ?`); break; }
    out.push(`${hx(va, 8)}  ${i.pfx ? i.pfx + ' ' : ''}${i.mn} ${i.ops.map(one).join(', ')}${i.ops.map(o => (o.t === 'i' ? text(o.v! >>> 0) : '')).join('')}`.trimEnd());
    va += i.len;
  }
  while (/  (nop|int3)$/.test(out[out.length - 1] ?? '')) out.pop(); // the filling between two routines
  return out.join('\n');
}

function packed(P: Program, q: Proc): string {
  const size = P.img.u16(q.key + 8), r = pcode(P.img.slice(q.key - size, size));
  return r.ins.slice(0, MOST).map(i => `${hx(i.at, 4)}  ${i.mn} ${i.w.map(x => hx(x)).join(' ')}`.trimEnd()).join('\n') + (r.bad ? `\n' ${r.bad}` : '');
}
