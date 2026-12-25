// Native code, first look: which instructions belong to a routine, where control goes, and
// which parts are only the checks the compiler adds (a failed call, a number too large, an
// index out of range). Those checks always end in an error, so the way into them is left out;
// what they say about the call they guard (which interface, which member) is kept.

import { decode } from './vblens/decoder.ts';
import type { Insn, Operand } from './vblens/decoder.ts';
import type { Program } from './project.ts';
import { hex, libType } from './project.ts';

/** What is known of a register or a slot without following values: an import, a number, a place on the stack. */
export type AV = { k: 'imp'; n: string } | { k: 'i'; v: number } | { k: 'sp'; x: number };
export interface NB { id: number; ins: Insn[]; succ: number[]; // in order: for a conditional jump [taken, not taken]
  regs: Map<string, AV>; slots: Map<number, AV>; esp: number; low: number; leaving: boolean; table?: number[]; idx?: number; end: 'jump' | 'cond' | 'ret' | 'dead' | 'table' | 'fall'; check?: 'trap' | 'pass' | 'new' | 'div' }
export interface Flow { blocks: Map<number, NB>; entry: number; why: string[]; guard: Map<number, { off: number; iid: string }>; reserved: number; framed: boolean; handlers: number[]; made: { addr: AV | undefined; reg?: string; disp?: number; cls: number }[]; argBytes: number; calls: Map<number, Map<number, number>> }

export const R32: Record<string, string> = { eax: 'eax', ax: 'eax', al: 'eax', ah: 'eax', ecx: 'ecx', cx: 'ecx', cl: 'ecx', ch: 'ecx', edx: 'edx', dx: 'edx', dl: 'edx', dh: 'edx', ebx: 'ebx', bx: 'ebx', bl: 'ebx', bh: 'ebx', esi: 'esi', si: 'esi', edi: 'edi', di: 'edi', ebp: 'ebp', bp: 'ebp', esp: 'esp', sp: 'esp' };
const TRAP = /^(__vbaErrorOverflow|__vbaGenerateBoundsError|__vbaFPException|__vbaFailedFriend)$/, PASS = /^__vbaHresultCheck(Obj)?$/;

/** Helpers whose arguments the caller removes, and helpers that take theirs in registers or none at all. */
export const CDECL = /^__vba(FreeStrList|FreeObjList|FreeVarList|LateMemCall(Ld|LdRf|St)?|LateIdCall(Ld|St)?|LateMemNamedCall\w*|LateIdNamedCall\w*|VarLateMemCall\w*|VarIndex\w+|PrintFile|WriteFile|InputFile|PrintObj|Redim\w*|RaiseEvent|AryRebase1Var)$|^rtc(Switch|Array)$/;
export const ARGS: Record<string, number> = {};
for (const x of `StrMove0 StrCopy0 FreeStr0 FreeObj0 FreeVar0 FreeVarg0 VarMove0 VarCopy0 VarDup0 VarZero0 VargVarMove0 VargVarCopy0 VargVar0 VarVargNofree0 VarVargCopy0 VargVarRef0 VarSetObj2 VarSetObjAddref2 VarSetVar2 VarSetVarAddref2 VarSetUnk2 VarSetUnkAddref2 VargUnk0 VargUnkAddref0 VargObj0 VargObjAddref0 StrVarCopy1 StrVarMove1 StrErrVarCopy1 StrVarVal2 StrCat2 StrCmp2 StrTextCmp2 StrComp3 StrLike2 StrTextLike2 StrToAnsi2 StrToUnicode2 StrI21 StrI41 StrUI11 StrBool1 StrR41 StrR82 StrCy2 StrDate2 StrFixstr2 StrBstr0
 InStr4 InStrB4 InStrVar5 InStrVarB5 StrCompVar4 LenBstr1 LenBstrB1 LenVar2 LenVarB2 MidStmtBstr4 MidStmtBstrB4 MidStmtVar4 MidStmtVarB4 LsetFixstr3 LsetFixstrFree3 RsetFixstr3 RsetFixstrFree3 LsetFixstrB3 FixstrConstruct2
 ObjSet2 ObjSetAddref2 ObjIs2 ObjVar1 UnkVar1 New1 New22 CastObj2 CastObjVar2 HresultCheck1 HresultCheckObj4 FailedFriend1 CheckType2 CheckTypeVar2 ObjErrSet2
 VarAdd3 VarSub3 VarMul3 VarDiv3 VarIdiv3 VarMod3 VarPow3 VarAnd3 VarOr3 VarXor3 VarEqv3 VarImp3 VarCat3 VarLike3 VarTextLike3 VarLikeVar3 VarTextLikeVar3 VarNot2 VarNeg2 VarAbs2 VarInt2 VarFix2 VarSgn2 VarCmpEq3 VarCmpNe3 VarCmpLt3 VarCmpLe3 VarCmpGt3 VarCmpGe3 VarTextCmpEq3 VarTextCmpNe3 VarTextCmpLt3 VarTextCmpLe3 VarTextCmpGt3 VarTextCmpGe3
 VarTstEq2 VarTstNe2 VarTstLt2 VarTstLe2 VarTstGt2 VarTstGe2 VarTextTstEq2 VarTextTstNe2 VarTextTstLt2 VarTextTstLe2 VarTextTstGt2 VarTextTstGe2 VarErrI42 VarDateVar2 VarForInit6 VarForNext3 CyForInit7 CyForNext5
 I4Var1 I2Var1 UI1Var1 R8Var1 R4Var1 CyVar1 DateVar1 BoolVar1 BoolVarNull1 I4Str1 I2Str1 UI1Str1 R8Str1 R4Str1 CyStr1 DateStr1 BoolStr1 I4ErrVar1 I2ErrVar1 UI1ErrVar1 R8ErrVar1 R4ErrVar1 CyErrVar1 DateErrVar1 BoolErrVar1
 I2I40 UI1I20 UI1I40 I4Sgn1 I2Sgn1 I4Abs1 I2Abs1 CySgn2 CyAbs2 CyInt2 CyFix2 CyAdd4 CySub4 CyMul4 CyMulI23 CyI21 CyI41 CyUI11 CyR82 CyR41 I2Cy2 I4Cy2 UI1Cy2 BoolCy2 R8Cy2 R4Cy2 FpCmpCy2 FpCDblR80 FpCDblR40 FpCSngR80 FpCSngR40 FpCy0 FpI20 FpI40 FpUI10 FpR80 FpR40 FPInt0 FPFix0 R8Sgn2 R4Sgn1 R8IntI20 R8IntI40 R8FixI20 R8FixI40 R8ForNextCheck0 R4ForNextCheck0 DateR82 BoolR80 BoolR40 PowerR84 FpCyR80
 Ubound2 Lbound2 Erase2 EraseKeepData2 EraseNoPop2 AryLock2 AryUnlock1 AryConstruct2_3 AryConstruct2 AryDestruct2 AryMove2 AryCopy2 AryRecMove3 AryRecCopy3 AryVar2 AryVarVarg1 RefVarAry1 DerefAry12 DerefAry3 CopyBytes3 CopyBytesZero3 Var2Vec2 VarCopyBytes3 AryRecAssign3
 RecAssign3 RecDestruct2 RecDestructAnsi2 RecUniToAnsi3 RecAnsiToUni3 StrAryToAnsi2 StrAryToUnicode2 SetSystemError0 GetLastError0
 FileOpen4 FileClose1 FileCloseAll0 FileSeek2 FileLock4 NameFile2 LineInputStr2 LineInputVar2 Get33 Get44 Put33 Put44 GetOwner33 GetOwner44 PutOwner33 PutOwner44 GetOwn33 GetOwn44 PutOwn33 PutOwn44
 OnError1 Resume1 ExitProc0 End0 Stop0 StopExe0 Error1 LateMemSt6 LateMemStAd3 LateIdSt6 LateIdStAd3 VarLateMemSt6 VarLateMemStAd3 ForEachAry5 NextEachAry4 ExitEachAry1 ForEachCollObj4 NextEachCollObj3 ExitEachColl1 ForEachCollVar3 NextEachCollVar2 ForEachCollAd3 NextEachCollAd2 ForEachVar6 NextEachVar5 ExitEachVar1
 AptOffset1 Gosub1 OnGoCheck1 GosubReturn1 GosubFree1 GenerateBoundsError0 ErrorOverflow0 FPException0 Chkstk0 ExceptHandler0 VarTstEqX2 Nz1 UnkCopy2 DestructOFrame2 MidStmt4`.trim().split(/\s+/)) { const m = /^(.*?)(\d)$/.exec(x)!; ARGS['__vba' + m[1].replace(/_$/, '')] = Number(m[2]); }
Object.assign(ARGS, { __vbaNew2: 2, __vbaNew: 1, __vbaAryConstruct2: 3, __vbaAryConstruct: 2, __vbaDerefAry1: 2, __vbaVarDiv: 3, _adj_fdiv_m64: 2, _adj_fdivr_m64: 2, _adj_fdiv_m32: 1, _adj_fdivr_m32: 1, _adj_fdiv_m32i: 1, _adj_fdivr_m32i: 1, _adj_fdiv_m16i: 1, _adj_fdivr_m16i: 1, _adj_fdiv_r: 0, _CIsin: 0, _CIcos: 0, _CItan: 0, _CIatan: 0, _CIexp: 0, _CIlog: 0, _CIsqrt: 0, _allmul: 4, _adj_fptan: 0, _adj_fpatan: 0, _adj_fprem: 0, _adj_fprem1: 0, DllFunctionCall: 1, VarPtr: 1,
  __vbaStrI2: 1, __vbaStrI4: 1, __vbaStrUI1: 1, __vbaI2I4: 0, __vbaUI1I2: 0, __vbaUI1I4: 0, __vbaFpI2: 0, __vbaFpI4: 0, __vbaFpUI1: 0, __vbaStrR4: 1, __vbaStrR8: 2, __vbaCyI2: 1, __vbaCyI4: 1, __vbaCyUI1: 1, __vbaCyR4: 1, __vbaCyR8: 2, __vbaCyMulI2: 3, __vbaFpCDblR4: 0, __vbaFpCDblR8: 0, __vbaFpCSngR4: 0, __vbaFpCSngR8: 0, __vbaR8IntI2: 0, __vbaR8IntI4: 0, __vbaR8FixI2: 0, __vbaR8FixI4: 0, __vbaVarErrI4: 2, __vbaPowerR8: 4, __vbaDateR8: 2, __vbaFpR4: 0, __vbaFpR8: 0, __vbaBoolR4: 0, __vbaBoolR8: 0,
  __vbaGet3: 3, __vbaGet4: 4, __vbaPut3: 3, __vbaPut4: 4, __vbaGetFxStr3: 3, __vbaGetFxStr4: 4, __vbaPutFxStr3: 3, __vbaPutFxStr4: 4, __vbaGetOwner3: 3, __vbaGetOwner4: 4, __vbaPutOwner3: 3, __vbaPutOwner4: 4, __vbaGetOwn3: 3, __vbaGetOwn4: 4, __vbaPutOwn3: 3, __vbaPutOwn4: 4 });

const eq = (a: AV | undefined, b: AV | undefined) => !!a && !!b && a.k === b.k && (a.k === 'imp' ? a.n === (b as { n: string }).n : a.k === 'i' ? a.v === (b as { v: number }).v : a.x === (b as { x: number }).x);
const PLAIN = new Set(['push', 'mov', 'lea', 'jmp', 'nop', 'int3', 'xor', 'call', 'fnclex', 'wait', 'movsx', 'movzx', 'add', 'sub']);
const SAVED = new Set(['ebx', 'esi', 'edi', 'ebp']);

export class Tracer {
  P: Program; entry: number; end: number; argsOf: (t: number) => number; declArgs: (n: string) => number | undefined;
  seen: Map<string, number[]>;
  constructor(P: Program, entry: number, end: number, argsOf: (t: number) => number, declArgs: (n: string) => number | undefined, seen: Map<string, number[]>) { this.P = P; this.entry = entry; this.end = end; this.argsOf = argsOf; this.declArgs = declArgs; this.seen = seen; }

  run(): Flow {
    const leaders = new Set<number>([this.entry]);
    for (let round = 0; round < 40; round++) { const n = leaders.size, k = this.lent.size, f = this.pass(leaders); if (leaders.size === n && this.lent.size === k) return f; }
    throw new Error('its jumps could not be followed');
  }

  /** Is the address just handed over the way back from a GoSub? */
  private gosub(va: number): boolean { const { P } = this, { img } = P; for (let k = 0; k < 4 && img.isMapped(va); k++) { const i = decode(img.bytes, img.offsetOf(va), va), o = i.ops[0]; if (i.mn === 'call') return o?.t === 'm' && !o.base && /go/i.test((img.importsByIat.has(o.disp! >>> 0) && P.importAt(o.disp! >>> 0)) || ''); if (/^(j|ret)/.test(i.mn) || !i.len) return false; va += i.len; } return false; }
  /** Places on the frame whose address the code works out: a routine called may fill them. */
  private lent = new Set<number>();
  private forget(slots: Map<number, AV>) { for (const x of this.lent) for (let k = 0; k < 16; k += 4) { const v = slots.get(x + k); if (v?.k === 'i' && (v.v >>> 0) !== 0x80020004 && !(v.v === 10 && (slots.get(x + k + 8) as { v?: number } | undefined)?.v === (0x80020004 | 0))) slots.delete(x + k); } }
  private inside(v: number): boolean { return v > this.entry && v < this.end && this.P.img.isMapped(v); }

  private pass(leaders: Set<number>): Flow {
    const { P } = this, { img } = P;
    const f: Flow = { blocks: new Map(), entry: this.entry, why: [], guard: new Map(), reserved: 0, framed: false, handlers: [], made: [], argBytes: 0, calls: new Map() };
    const work: { at: number; regs: Map<string, AV>; slots: Map<number, AV>; esp: number; low: number; leaving: boolean }[] = [{ at: this.entry, regs: new Map(), slots: new Map(), esp: 4, low: 4, leaving: false }];
    let steps = 0; const deep = new Set<number>();
    while (work.length) {
      const w = work.pop()!;
      if (++steps > 60000) throw new Error('its jumps could not be followed');
      const old = f.blocks.get(w.at);
      if (old) {
        // what two ways into a block agree on
        let ch = false;
        for (const [r, v] of [...old.regs]) if (!eq(v, w.regs.get(r))) { old.regs.delete(r); ch = true; }
        for (const [x, v] of [...old.slots]) if (!eq(v, w.slots.get(x))) { old.slots.delete(x); ch = true; }
        if (old.esp !== w.esp) deep.add(w.at);
        if (!ch) continue;
        w.regs = new Map(old.regs); w.slots = new Map(old.slots); w.esp = old.esp; w.low = old.low; w.leaving = old.leaving;
      }
      const b: NB = { id: w.at, ins: [], succ: [], regs: new Map(w.regs), slots: new Map(w.slots), esp: w.esp, low: w.low, leaving: w.leaving, end: 'fall' };
      f.blocks.set(w.at, b);
      const regs = new Map(w.regs), slots = new Map(w.slots), wrote = new Set<string>();
      const marks: number[] = []; const floor = () => (marks.length ? marks[marks.length - 1] : low);
      let esp = w.esp, low = w.low, leaving = w.leaving, va = w.at, trap = false;
      const get = (o: Operand): AV | undefined => {
        if (o.t === 'i') return { k: 'i', v: o.v! };
        if (o.t === 'r') { const r = R32[o.r!]; return r === 'esp' ? { k: 'sp', x: esp } : o.sz === 4 ? regs.get(r) : undefined; }
        if (o.t === 'm') { const a = addr(o); if (a?.k === 'sp') return slots.get(a.x); if (a?.k === 'i') { const n = img.importsByIat.has(a.v >>> 0) ? P.importAt(a.v >>> 0) : undefined; if (n) return { k: 'imp', n }; } }
        return undefined;
      };
      const addr = (o: Operand): AV | undefined => {
        if (o.idx || o.seg === 'fs') return undefined;
        if (!o.base) return { k: 'i', v: o.disp ?? 0 };
        const q = R32[o.base] === 'esp' ? { k: 'sp', x: esp } as AV : regs.get(R32[o.base]);
        return q?.k === 'sp' ? { k: 'sp', x: q.x + (o.disp ?? 0) } : q?.k === 'i' ? { k: 'i', v: q.v + (o.disp ?? 0) } : undefined;
      };
      const put = (o: Operand, v: AV | undefined) => {
        if (o.t === 'r') { const r = R32[o.r!]; if (!r) return; wrote.add(r); if (r === 'esp') { if (v?.k === 'sp') esp = v.x; return; } if (v && o.sz === 4) regs.set(r, v); else regs.delete(r); }
        else if (o.t === 'm') { const a = addr(o); if (a?.k === 'sp') { if (v && o.sz === 4) slots.set(a.x, v); else slots.delete(a.x); } }
      };
      for (;;) {
        if (va !== w.at && leaders.has(va)) { b.succ = [va]; b.end = 'fall'; break; }
        if (!img.isMapped(va)) { f.why.push(`the code runs out at ${hex(va)}`); b.end = 'dead'; break; }
        const i = decode(img.bytes, img.offsetOf(va), va);
        if (i.bad) { f.why.push(`the instruction at ${hex(va)} is not known`); b.end = 'dead'; break; }
        b.ins.push(i); va += i.len;
        const [p, q] = i.ops;
        if (i.mn === 'push') {
          const r = p.t === 'r' ? R32[p.r!] : '';
          const v = get(p);
          esp -= 4;
          if (v) slots.set(esp, v); else slots.delete(esp);
          if (p.t === 'i' && this.inside(p.v! >>> 0) && !this.gosub(i.va + i.len)) leaving = true; // where to go once everything is cleaned up
          // a register put aside before the routine uses it is not an argument
          if (r && SAVED.has(r) && !regs.has('!' + r) && low === esp + 4) { regs.set('!' + r, { k: 'i', v: 1 }); low = esp; }
          else if (low === esp + 4 && (p.seg === 'fs' || r === 'ecx' && b.ins.length === 1 && w.at === this.entry || r === 'eax' && b.ins.length > 1 && b.ins[b.ins.length - 2].ops[1]?.seg === 'fs')) low = esp;
          else if (v?.k === 'imp' && /ExceptHandler/.test(v.n) || v?.k === 'i' && P.importAt(v.v) === '__vbaExceptHandler') low = esp;
          continue;
        }
        if (i.mn === 'pop') { const v = slots.get(esp); esp += 4; put(p, v); if (esp > low) low = esp; continue; }
        if (i.mn === 'mov') { const v = get(q); if (q.t === 'r' && R32[q.r!] === 'esp' && p.t === 'm') { const a = addr(p); if (a?.k === 'sp' && a.x < 0 && !f.reserved && w.at === this.entry) f.reserved = a.x; } if (w.at === this.entry && p.t === 'r' && R32[p.r!] === 'ebp' && q.t === 'r' && R32[q.r!] === 'esp') f.framed = true; put(p, v); if (p.t === 'r' && R32[p.r!] === 'esp') low = esp; if (p.t === 'r' && SAVED.has(R32[p.r!])) regs.set('!' + R32[p.r!], { k: 'i', v: 1 }); continue; }
        if (i.mn === 'lea') { const a = addr(q); if (a?.k === 'sp' && a.x < low + 0x100000) this.lent.add(a.x); put(p, a); if (p.t === 'r' && SAVED.has(R32[p.r!])) regs.set('!' + R32[p.r!], { k: 'i', v: 1 }); if (p.t === 'r' && R32[p.r!] === 'esp') low = esp; continue; }
        if (i.mn === 'xor' && p.t === 'r' && q.t === 'r' && p.r === q.r && p.sz === 4) { put(p, { k: 'i', v: 0 }); if (SAVED.has(R32[p.r!])) regs.set('!' + R32[p.r!], { k: 'i', v: 1 }); continue; }
        if ((i.mn === 'add' || i.mn === 'sub') && p.t === 'r' && R32[p.r!] === 'esp') { const v = get(q); if (v?.k === 'i') { const d = i.mn === 'add' ? v.v | 0 : -(v.v | 0); const atLow = esp === low; esp += d; if (d < 0 && atLow && !b.ins.slice(0, -1).some(x => x.mn === 'call') && w.at === this.entry) low = esp; if (esp > low) low = esp; while (marks.length && esp > marks[marks.length - 1]) marks.pop(); } else f.why.push(`the stack moves by an unknown amount at ${hex(i.va)}`); continue; }
        if (i.mn === 'leave') { esp = 4; low = 4; continue; }
        if (i.mn === 'jmp') {
          if (p.t === 'j') {
            const imp = P.importAt(p.v!);
            if (imp) { if (TRAP.test(imp)) b.check = 'trap'; else f.why.push(`the jump to ${imp} at ${hex(i.va)} is not understood`); b.end = 'dead'; break; }
            b.end = 'jump'; b.succ = [p.v!]; break;
          }
          const t = this.table(b, p, regs);
          if (t) { b.end = 'table'; b.table = t; b.succ = [...new Set(t)]; break; }
          f.why.push(`a jump at ${hex(i.va)} goes to an unknown place`); b.end = 'dead'; break;
        }
        if (i.mn[0] === 'j') { b.end = 'cond'; b.succ = [p.v!, va]; if (i.mn === 'jo') { b.end = 'fall'; b.succ = [va]; } break; }
        if (i.mn === 'ret') {
          const v = slots.get(esp);
          if (v?.k === 'i' && this.inside(v.v)) { esp += 4; b.end = 'jump'; b.succ = [v.v]; leaving = true; break; } // "push where; ... ret" is a jump
          f.argBytes = Math.max(f.argBytes, p?.v ?? 0); b.end = 'ret'; break;
        }
        if (i.mn === 'int3') { b.end = 'dead'; break; }
        if (i.mn === 'call') {
          const v = p.t === 'j' ? undefined : get(p);
          let n: number | undefined, nm = v?.k === 'imp' ? v.n : undefined;
          if (p.t === 'j') {
            const t = p.v!, imp = P.importAt(t), dec = P.declareAt(t);
            if (imp) nm = imp;
            else if (dec) { const have = Math.max(0, (floor() - esp) / 4); (this.seen.get(dec) ?? this.seen.set(dec, []).get(dec)!).push(have); n = Math.min(have, this.declArgs(dec) ?? have); }
            else n = this.argsOf(t) / 4;
          }
          if (nm) {
            if (nm === '__vbaChkstk') { const a = regs.get('eax'); if (a?.k === 'i') { const first = w.at === this.entry && b.ins.filter(x => x.mn === 'call').length === 1; esp -= a.v; if (first) low = esp; } else f.why.push('its frame has an unknown size'); n = 0; }
            else if (CDECL.test(nm)) { n = 0; marks.push(esp); } // the caller takes these away later, often several calls' worth at once
            else { n = ARGS[nm]; if (n === undefined) { const k = RTCN(nm); n = k; } if (n === undefined && !/^(__vba|_adj|_CI)/.test(nm)) n = (floor() - esp) / 4; if (n === undefined) { f.why.push(`the helper ${nm} is not known`); n = (floor() - esp) / 4; } }
            if (TRAP.test(nm)) { b.check = 'trap'; trap = true; }
            else if (PASS.test(nm)) b.check = 'pass';
            else if (nm === '__vbaNew2') { b.check = 'new'; const at = b.ins.filter(x => x.mn === 'push'); const c = slots.get(esp), g = slots.get(esp + 4), src = at[at.length - 2]; let d: { reg?: string; disp?: number } = {}; if (!g && src?.ops[0].t === 'r') { const l = [...b.ins].reverse().find(x => x.mn === 'lea' && x.ops[0].r === src.ops[0].r); if (l && l.ops[1].base) d = { reg: l.ops[1].base, disp: l.ops[1].disp ?? 0 }; } if (c?.k === 'i') f.made.push({ addr: g, cls: c.v, ...d }); }
            else if (/^_adj_fdiv/.test(nm)) b.check = 'div';
          } else if (n === undefined && p.t === 'm' && (n = this.known(p.disp ?? 0, va)) !== undefined) { /* the member says how many it takes */ }
          else if (n === undefined) n = Math.max(0, (floor() - esp) / 4); // a member of an object: everything waiting is for it
          if (n % 1 || n < 0) { f.why.push(`the stack does not add up at ${hex(i.va)}`); n = 0; }
          esp += 4 * n;
          if (esp > low) low = esp;
          for (const r of ['eax', 'ecx', 'edx']) regs.delete(r);
          this.forget(slots);
          if (nm === '__vbaAptOffset') regs.set('eax', { k: 'i', v: 0 }); // how far this thread's copy of the shared variables is away: for reading, nowhere
          if (trap) { b.end = 'dead'; break; }
          if (nm === '__vbaEnd' || nm === '__vbaStopExe') { b.end = 'dead'; break; }
          if (nm === '__vbaOnError') { /* the handler's address is in the table the routine points to */ }
          continue;
        }
        if (i.mn === 'and' && p.t === 'r' && R32[p.r!] === 'esp') { esp -= 0x1000; low = esp; continue; } // rounded down: the places below get names of their own
        // anything else: the register or slot it writes is no longer known
        if (p?.t === 'r' && !/^(cmp|test|push|fld|fcom|fnst)/.test(i.mn)) { const r = R32[p.r!]; if (r) { regs.delete(r); if (SAVED.has(r)) regs.set('!' + r, { k: 'i', v: 1 }); if (r === 'esp') f.why.push(`the stack is changed in an unknown way at ${hex(i.va)}`); } }
        else if (p?.t === 'm' && !/^(cmp|test|push|fld|fcom|fadd|fsub|fmul|fdiv|fild|fi(add|sub|mul|div|com))/.test(i.mn)) { const a = addr(p); if (a?.k === 'sp') slots.delete(a.x); }
        if (/^(cdq|mul|imul|div|idiv)$/.test(i.mn) && i.ops.length < 2) { regs.delete('eax'); regs.delete('edx'); }
        if (/^(cwde|cbw)$/.test(i.mn)) regs.delete('eax');
        if (i.pfx) { regs.delete('ecx'); regs.delete('esi'); regs.delete('edi'); }
      }
      for (const s of b.succ) {
        if (s < this.entry || s >= this.end || !img.isMapped(s)) { f.why.push(`a jump goes outside the routine, to ${hex(s)}`); continue; }
        leaders.add(s);
        work.push({ at: s, regs: new Map(regs), slots: new Map(slots), esp, low, leaving });
      }
      // the error handlers of the routine
      if (!f.handlers.length && f.reserved) for (const [x, v] of slots) if (v.k === 'i' && x < 0 && x > f.reserved && img.isMapped(v.v) && img.u16(v.v + 2) >= 4 && img.u16(v.v + 2) <= 0x40 && img.isMapped(v.v + 0x13) && [4, 8, 0xc].some(k => this.inside(img.u32(v.v + k))) && [4, 8, 0xc].every(k => !img.u32(v.v + k) || this.inside(img.u32(v.v + k)))) {
        const h = img.u32(v.v + 0x10);
        if (img.isMapped(h) && img.u32(h + 4) < 200) { const list: number[] = []; for (let k = 0; k < img.u32(h + 4); k++) list.push(img.u32(h + 8 + 4 * k)); if (list.length && list.every(a => a === 0 || this.inside(a))) { f.handlers = list; for (const a of list) if (a) { leaders.add(a); const base = [...slots].filter(([, z]) => z.k === 'i' && false); void base; work.push({ at: a, regs: new Map([['ebp', regs.get('ebp')!]].filter(z => z[1]) as [string, AV][]), slots: new Map(), esp: low, low, leaving: false }); } } }
      }
    }
    this.simplify(f);
    // the ways into a failed check do not matter; anywhere else the stack must be the same whichever way it was reached
    const at = [...deep].find(d => [...f.blocks.values()].some(b => b.id === d || (b as { parts?: number[] }).parts?.includes(d)));
    if (at !== undefined) f.why.push(`the stack has two different depths at ${hex(at)}`);
    return f;
  }

  /** How many arguments the member at this place of an object's table takes, when that can be told. */
  private known(off: number, after: number): number | undefined {
    const { img } = this.P;
    if (off === 4 || off === 8) return 1;
    if (off >= 0x2f8 && off < 0x6f8) return 1; // a form handing over one of its controls
    // the check that follows names the interface: push offset; push interface; push object; push result
    let va = after, seen = false;
    for (let k = 0; k < 16; k++) {
      const i = decode(img.bytes, img.offsetOf(va), va);
      va += i.len;
      if (i.mn === 'call' || i.mn === 'ret' || i.mn === 'jmp') return undefined;
      if (i.mn !== 'push' || i.ops[0].t !== 'i') continue;
      const v = i.ops[0].v! >>> 0;
      if (!seen) { if (v !== off) return undefined; seen = true; continue; }
      if (!img.isMapped(v)) return undefined;
      const m = this.P.member(undefined, img.guid(v), off);
      if (m?.ctl) return 1;
      if (m?.proc) return this.argsOf(m.proc.key) / 4;
      if (m?.pars) return 1 + m.pars.reduce((s, q) => s + libType(q.t).dw, 0);
      if (m) return 2;
      return undefined;
    }
    return undefined;
  }

  /** jmp [index*4 + table], after a test that the index is not above n */
  private table(b: NB, o: Operand, regs: Map<string, AV>): number[] | undefined {
    const { img } = this.P;
    void regs;
    if (o.t !== 'm' || o.sc !== 4 || o.base || o.disp === undefined) return undefined;
    const T = o.disp >>> 0;
    // a second table of bytes can stand between the index and the addresses
    const byte = [...b.ins].reverse().find(x => (x.mn === 'mov' || x.mn === 'movzx') && x.ops[0].t === 'r' && R32[x.ops[0].r!] === o.idx && x.ops[1].t === 'm' && x.ops[1].sz === 1 && x.ops[1].disp);
    const addr: number[] = [];
    for (let k = 0; k < 4096; k++) { const a = img.u32(T + 4 * k); if (!this.inside(a) || a >= T && a < T + 4 * k + 4) break; addr.push(a); if (byte && T + 4 * k + 4 >= (byte.ops[1].disp! >>> 0) && T < (byte.ops[1].disp! >>> 0)) break; }
    if (!addr.length) return undefined;
    b.idx = 0;
    if (!byte) return addr;
    const B = byte.ops[1].disp! >>> 0, r: number[] = [];
    for (let k = 0; k < 4096; k++) { const q = img.u8(B + k); if (q >= addr.length) break; r.push(addr[q]); }
    b.idx = 1;
    return r;
  }

  /** Take out the ways that lead only to a check that fails. */
  private simplify(f: Flow) {
    const noise = new Set<number>();
    const quiet = (b: NB) => b.ins.every(i => PLAIN.has(i.mn) && !(i.mn === 'call' && b.ins.indexOf(i) !== b.ins.findIndex(x => x.mn === 'call')) && !(/^(add|sub)$/.test(i.mn) && R32[i.ops[0].r ?? ''] !== 'esp'));
    for (const b of f.blocks.values()) if (b.check && quiet(b) && b.id !== f.entry) noise.add(b.id);
    for (let ch = true; ch;) { ch = false; for (const b of f.blocks.values()) if (!noise.has(b.id) && b.id !== f.entry && b.succ.length === 1 && noise.has(b.succ[0]) && b.ins.length < 12 && b.ins.every(i => /^(push|mov|lea|jmp|nop)$/.test(i.mn))) { const only = [...f.blocks.values()].filter(q => q.succ.includes(b.id)); if (only.some(q => q.end === 'cond')) { noise.add(b.id); ch = true; } } }
    const { img } = this.P;
    for (const b of f.blocks.values()) {
      if (b.end !== 'cond') continue;
      const bad = b.succ.filter(s => noise.has(s));
      if (bad.length !== 1) continue;
      // which member the guarded call was: "push offset; push interface; push object; push result"
      const x = f.blocks.get(bad[0])!;
      const pu = x.ins.filter(i => i.mn === 'push' && i.ops[0].t === 'i').map(i => i.ops[0].v! >>> 0);
      if (pu.length) {
        const off = pu[0], g = pu.find(v => v > 0x10000 && img.isMapped(v));
        for (let k = b.ins.length - 1; k >= 0; k--) { const i = b.ins[k]; if (i.mn === 'call' && i.ops[0].t === 'm' && i.ops[0].base) { if ((i.ops[0].disp ?? 0) === off) f.guard.set(i.va, { off, iid: g ? img.guid(g) : '' }); break; } }
      }
      b.succ = b.succ.filter(s => !noise.has(s));
      b.end = 'fall';
    }
    // x Mod 2^n: and x, 800000nn ; jns over ; dec x ; or x, FFFFFFmm ; inc x
    for (const b of f.blocks.values()) {
      if (b.end !== 'cond' || b.ins[b.ins.length - 1].mn !== 'jns') continue;
      // other instructions may stand between, as long as they leave the register and the flags alone
      let q = b.ins.length - 2; const reg = f.blocks.get(b.succ[1])?.ins[0]?.ops[0]; while (q > 0 && b.ins[q].mn === 'mov' && reg?.t === 'r' && !b.ins[q].ops.some(x => [x.r, x.base, x.idx].some(z => z && R32[z] === R32[reg.r!]))) q--;
      const n = f.blocks.get(b.succ[1]), a = b.ins[q], [d, o, u] = n?.ins ?? [];
      if (!n || !a || a.mn !== 'and' || a.ops[1].t !== 'i' || !(n.ins.length === 3 || n.ins.length === 4 && n.ins[3].mn === 'jmp') || d.mn !== 'dec' || o.mn !== 'or' || u.mn !== 'inc' || n.succ[0] !== b.succ[0]) continue;
      const sz = a.ops[0].sz, top = sz === 2 ? 0x8000 : 0x80000000, k = (a.ops[1].v! - top) + 1;
      if (k < 2 || k & (k - 1) || [d, o, u].some(i => i.ops[0].r !== a.ops[0].r)) continue;
      b.ins.pop(); b.ins.splice(q, 1, { ...a, mn: 'modp', ops: [a.ops[0], { ...a.ops[1], v: k }] });
      b.succ = [b.succ[0]]; b.end = 'fall';
    }
    // only what can still be reached
    const keep = new Set<number>(), st = [f.entry, ...f.handlers.filter(h => h)];
    while (st.length) { const x = st.pop()!; if (keep.has(x) || !f.blocks.has(x)) continue; keep.add(x); st.push(...f.blocks.get(x)!.succ); }
    for (const k of [...f.blocks.keys()]) if (!keep.has(k)) f.blocks.delete(k);
    // join a block to the only one that leads to it
    for (let ch = true; ch;) {
      ch = false;
      const pred = new Map<number, number[]>();
      for (const b of f.blocks.values()) for (const s of b.succ) (pred.get(s) ?? pred.set(s, []).get(s)!).push(b.id);
      for (const b of f.blocks.values()) {
        if (b.succ.length !== 1 || b.end !== 'fall' && b.end !== 'jump') continue;
        const s = b.succ[0], n = f.blocks.get(s);
        if (!n || s === b.id || s === f.entry || f.handlers.includes(s) || pred.get(s)!.length !== 1) continue;
        b.ins = [...b.ins, ...n.ins]; b.succ = n.succ; b.end = n.end; b.table = n.table; b.idx = n.idx; if (n.leaving) b.leaving = b.leaving || false;
        (b as { parts?: number[] }).parts = [...((b as { parts?: number[] }).parts ?? []), s, ...((n as { parts?: number[] }).parts ?? [])];
        f.blocks.delete(s); ch = true; break;
      }
    }
  }
}

import { RTC } from './rtc.ts';
/** How many four-byte arguments a runtime function takes. */
export function RTCN(n: string): number | undefined { const r = RTC[n]; return n === 'rtDecFromVar' ? 2 : r?.n; }
