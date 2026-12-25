// The functions of the VB runtime that a program calls by name, as VB writes them.
// how: d = the first argument is where a Variant result goes; r = returns a value;
// f = returns a number on the floating point unit; s = a statement with no result.
import type { Ty } from './ir.ts';
export interface Rtc { vb: string; how: 'd' | 'r' | 'f' | 's'; t: Ty; n: number; cls?: string }
const T: Record<string, Rtc> = {};
const put = (how: Rtc['how'], t: Ty, list: string) => { for (const x of list.trim().split(/\s+/)) { const [k, vb, n] = x.split(':'); T['rtc' + k] = { vb, how, t, n: Number(n) }; } };
put('d', 'Var', `LeftVar:Left:3 RightVar:Right:3 LowerCaseVar:LCase:2 TrimVar:Trim:2 LeftTrimVar:LTrim:2 RightTrimVar:RTrim:2 SpaceVar:Space:2 UpperCaseVar:UCase:2
 PackDate:DateSerial:4 PackTime:TimeSerial:4 GetDateValue:DateValue:2 GetTimeValue:TimeValue:2 GetPresentDate:Now:1 InputCountVar:Input:3 HexVarFromVar:Hex:2 OctVarFromVar:Oct:2
 FileDateTime:FileDateTime:2 StringVar:String:3 VarBstrFromAnsi:Chr:2 GetDateVar:Date:1 GetTimeVar:Time:1 VarStrFromVar:Str:2 LeftCharVar:Left:3 RightCharVar:Right:3
 InputCharCountVar:Input:3 StrConvVar:StrConv:3 StrConvVar2:StrConv:4 MidVar:Mid:4 MidCharVar:Mid:4 CurrentDir:CurDir:2 LenCharVar:Len:2 LenVar:LenB:2 FixVar:Fix:2 AbsVar:Abs:2 IntVar:Int:2 SgnVar:Sgn:2
 VarFromFormatVar:Format:5 DateAdd:DateAdd:5 DateDiff:DateDiff:6 DatePart:DatePart:5 Partition:Partition:5 Choose:Choose:3 EnvironVar:Environ:2 Switch:Switch:2 CommandVar:Command:1 ImmediateIf:IIf:4
 CVErrFromVar:CVErr:2 VarFromError:Error:2 VarDateFromVar:CVDate:2 VarFromVar:CVar:2 DateFromVar:CDate:2 GetAllSettings:GetAllSettings:3 VarBstrFromByte:ChrB:2 VarBstrFromChar:ChrW:2
 Filter:Filter:5 Split:Split:5 Round:Round:3 CallByName:CallByName:6 Array:Array:2 CreateObject:CreateObject:2 CreateObject2:CreateObject:3 LoadResData:LoadResData:3`);
put('r', 'Str', `LeftBstr:Left$:2 RightBstr:Right$:2 LowerCaseBstr:LCase$:1 TrimBstr:Trim$:1 LeftTrimBstr:LTrim$:1 RightTrimBstr:RTrim$:1 SpaceBstr:Space$:1 UpperCaseBstr:UCase$:1 StrFromVar:Str$:1
 BstrFromAnsi:Chr$:1 InputCount:Input$:2 HexBstrFromVar:Hex$:1 OctBstrFromVar:Oct$:1 TypeName:TypeName:1 StringBstr:String$:2 GetDateBstr:Date$:0 GetTimeBstr:Time$:0 LeftCharBstr:Left$:2 RightCharBstr:Right$:2
 InputCharCount:Input$:2 MidBstr:Mid$:3 MidCharBstr:Mid$:3 Dir:Dir:2 CurrentDirBstr:CurDir$:1 BstrFromFormatVar:Format$:4 BstrFromError:Error$:1 EnvironBstr:Environ$:1 CommandBstr:Command$:0
 GetSetting:GetSetting:4 BstrFromByte:ChrB$:1 BstrFromChar:ChrW$:1 FormatNumber:FormatNumber:5 FormatCurrency:FormatCurrency:5 FormatPercent:FormatPercent:5 FormatDateTime:FormatDateTime:2
 WeekdayName:WeekdayName:3 MonthName:MonthName:2 Join:Join:2 Replace:Replace:6 StrReverse:StrReverse:1 InputBox:InputBox:7`);
put('r', 'I2', `AnsiValueBstr:Asc:1 GetDayOfMonth:Day:1 GetHourOfDay:Hour:1 GetMinuteOfHour:Minute:1 GetMonthOfYear:Month:1 GetSecondOfMinute:Second:1 GetDayOfWeek:Weekday:2 GetYear:Year:1 VarType:VarType:1
 FreeFile:FreeFile:1 GetFileAttr:GetAttr:1 DoEvents:DoEvents:0 IMEStatus:IMEStatus:0 CompareBstr:StrComp:3 ByteValueBstr:AscB:1 CharValueBstr:AscW:1 GetCurrentCalendar:Calendar:0`);
put('r', 'Bool', 'IsArray:IsArray:1 IsDate:IsDate:1 IsEmpty:IsEmpty:1 IsError:IsError:1 IsNull:IsNull:1 IsNumeric:IsNumeric:1 IsObject:IsObject:1 EndOfFile:EOF:1 IsMissing:IsMissing:1');
put('r', 'I4', 'FileAttributes:FileAttr:2 FileSeek:Seek:1 FileLocation:Loc:1 FileLength:LOF:1 FileLen:FileLen:1 Rgb:RGB:3 QBColor:QBColor:1 MsgBox:MsgBox:5 GetErl:Erl:0 InStr:InStrB:4 InStrChar:InStr:4 GetHostLCID:GetHostLCID:0 InStrRev:InStrRev:4');
put('f', 'R8', 'R8ValFromBstr:Val:1 Sin:Sin:2 Cos:Cos:2 Tan:Tan:2 Atn:Atn:2 Exp:Exp:2 Log:Log:2 Sqr:Sqr:2 Shell:Shell:2 SLN:SLN:6 SYD:SYD:8 DDB:DDB:9 IPMT:IPmt:10 PPMT:PPmt:10 PMT:Pmt:8 PV:PV:8 FV:FV:8 NPer:NPer:8 Rate:Rate:9 IRR:IRR:2 MIRR:MIRR:5 NPV:NPV:3');
put('f', 'R4', 'GetTimer:Timer:0 RandomNext:Rnd:1');
put('s', '', `KillFiles:Kill:1 ChangeDir:ChDir:1 MakeDir:MkDir:1 RemoveDir:RmDir:1 ChangeDrive:ChDrive:1 Beep:Beep:0 SetDateVar:Date=:1 SetDateBstr:Date$=:1 SetTimeVar:Time=:1 SetTimeBstr:Time$=:1 FileReset:Reset:0
 FileWidth:Width:2 FileCopy:FileCopy:2 SetFileAttr:SetAttr:2 Randomize:Randomize:1 AppActivate:AppActivate:2 SendKeys:SendKeys:2 SaveSetting:SaveSetting:4 DeleteSetting:DeleteSetting:3 SetCurrentCalendar:Calendar=:1`);
T.rtDecFromVar = { vb: 'CDec', how: 'd', t: 'Var', n: 2 };
T.rtcErrObj = { vb: 'Err', how: 'r', t: 'Obj', n: 0, cls: '_ErrObject' };
T.rtcGetObject = { vb: 'GetObject', how: 'd', t: 'Var', n: 3 };
export const RTC = T;

/** Members of the runtime's own objects, which no library file lists. */
type M = [string, 'get' | 'let' | 'set' | 'call', number];
const tbl = (s: string): Record<number, M> => Object.fromEntries(s.trim().split(/\s+/).map(x => { const [o, n, g, c] = x.split(':'); return [parseInt(o, 16), [n, g as M[1], Number(c)] as M]; }));
export const ERR = tbl('1c:Number:get:1 20:Number:let:1 24:Source:get:1 28:Source:let:1 2c:Description:get:1 30:Description:let:1 34:HelpFile:get:1 38:HelpFile:let:1 3c:HelpContext:get:1 40:HelpContext:let:1 44:Raise:call:5 48:Clear:call:0 4c:LastDllError:get:1');
export const COLL = tbl('1c:Item:get:2 20:Add:call:4 24:Count:get:1 28:Remove:call:1 2c:_NewEnum:get:1');
export const RUNTIME_IFACE: Record<string, Record<number, M>> = {
  '{A4C466B8-499F-101B-BB78-00AA00383CBB}': ERR, '{A4C46780-499F-101B-BB78-00AA00383CBB}': COLL,
};
