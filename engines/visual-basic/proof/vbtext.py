"""Reads Visual Basic text into flow graphs. Written for the judge only: it shares nothing with the engine."""
import re

TOK=re.compile(r'''\s*(?:("(?:[^"]|"")*")|(#\s*\d+[/:-][^#\n]*#)|(&[Hh][0-9A-Fa-f]+&?|&[Oo][0-7]+&?)|((?:\d+\.?\d*|\.\d+)(?:[EeDd][+-]?\d+)?[%&!#@]?)|(\[[^\]\n]*\]|[A-Za-z_\u0080-\uffff@][\w\u0080-\uffff]*[$%&!#@]?)|(<>|<=|>=|:=|[-+*/\\^&=<>().,;:!#{}?']))''')
def toks(s):
    out=[]; i=0; s=s.rstrip()
    while i<len(s):
        if not s[i:].strip(): break
        m=TOK.match(s,i)
        if not m: raise ValueError('cannot read: '+s[i:i+30])
        a,d,h,n,w,o=m.groups()
        if a is not None: out.append(('s',a[1:-1].replace('""','"')))
        elif d is not None: out.append(('d',d))
        elif h is not None:
            t=h.rstrip('&'); v=int(t[2:],16 if t[1] in 'Hh' else 8)
            if not h.endswith('&') and v>0x7fff and v<=0xffff: v-=0x10000
            elif v>0x7fffffff: v-=1<<32
            out.append(('n',v))
        elif n is not None:
            t=n.rstrip('%&!#@').lower().replace('d','e'); v=float(t); out.append(('n',int(v) if v==int(v) and abs(v)<1e15 else v))
        elif w is not None:
            if w[-1] in '%&!#@' and w[:-1] and not (w[-1]=='&' and False):
                # a type mark, unless it is really the join sign with no space before it
                if w[-1] in '&!' and i+len(m.group(0))<len(s) and re.match(r'\s*["\w(]',s[m.end():]) and w[-1]=='&' : out+= [('w',w[:-1].lower()),('o','&')]; i=m.end(); continue
                if w[-1]=='!' and re.match(r'\w',s[m.end():]): out+=[('w',w[:-1].lower()),('o','.')]; i=m.end(); continue
                w=w[:-1]
            out.append(('w',w.strip('[]').rstrip('$').lower()))
        else: out.append(('o',o))
        i=m.end()
    return out

CONST=dict(vbkeyescape=27,vbkeyf5=116,vbkeydelete=46,vbexclamation=48,vbinformation=64,vbcritical=16,vbquestion=32,vbyesno=4,vbyesnocancel=3,vbokonly=0,vbokcancel=1,vbyes=6,vbno=7,vbcancel=2,vbok=1,
 vbleftbutton=1,vbrightbutton=2,vbhourglass=11,vbdefault=0,vbarrow=1,vbblack=0,vbred=255,vbgreen=0xff00,vbblue=0xff0000,vbwhite=0xffffff,vbyellow=0xffff,vbcyan=0xffff00,vbmagenta=0xff00ff,vbbinarycompare=0,vbtextcompare=1,
 vbtwips=1,vbpixels=3,vbsrccopy=0xcc0020,vbmergepaint=0xbb0226,vbsrcand=0x8800c6,vbsrcpaint=0xee0086,vbsrcinvert=0x660046,vbnotsrccopy=0x330008,vbdstinvert=0x550009,vbapplicationmodal=0,vbsystemmodal=4096,vbobjecterror=-2147221504,vbnormal=0,vbdirectory=16,vbhidden=2,vbreadonly=1,vbarchive=32,vbsystem=4,vbunicode=64,vbfromunicode=128,vbuppercase=1,vblowercase=2,vbpropercase=3,
 vbpicturetypebitmap=1,vbpicturetypeicon=3,vbformcontrolmenu=0,vbformcode=1,vbmethod=1,vbget=2,vblet=4,vbset=8,vbempty=0,vbnull=1,vbinteger=2,vblong=3,vbsingle=4,vbdouble=5,vbcurrency=6,vbdate=7,vbstring=8,vbobject=9,vberror=10,vbboolean=11,vbvariant=12,vbdataobject=13,vbdecimal=14,vbbyte=17,vbarray=8192,
 vbgeneraldate=0,vblongdate=1,vbshortdate=2,vblongtime=3,vbshorttime=4,vbsunday=1,vbmonday=2,vbusesystem=0,vbusesystemdayofweek=0,vbfirstjan1=1,vbfirstfourdays=2,vbfirstfullweek=3,vbtrue=-1,vbfalse=0,vbusedefault=-2,vbdefaultbutton2=256,vbdefaultbutton1=0,vbshiftmask=1,vbctrlmask=2,vbaltmask=4,
 vbkeyreturn=13,vbkeyback=8,vbkeytab=9,vbkeyspace=32,vbkeyup=38,vbkeydown=40,vbkeyleft=37,vbkeyright=39,vbkeyshift=16,vbkeycontrol=17,vbmodal=1,vbmodeless=0,vbnormalfocus=1,vbhide=0,vbminimizedfocus=2,vbmaximizedfocus=3,vbnormalnofocus=4,vbminimizednofocus=6,vbmaximized=2,vbminimized=1,vbmanual=0,vbautomatic=1,
 vbbuttonface=-2147483633,vbbuttontext=-2147483630,vbwindowbackground=-2147483643,vbwindowtext=-2147483640,vbhighlight=-2147483635,vbhighlighttext=-2147483634,vbcomboDropdown=0,vbunchecked=0,vbchecked=1,vbgrayed=2,vbcfbitmap=2,vbcftext=1,vbcfdib=8,vbcommandclick=1,vbkeya=65,vbkeyc=67,vbkeyx=88,vbkeyo=79,vbkeys=83,vbbf=0,vbmaximizebox=1,sckclosed=0,sckopen=1,scklistening=2,sckconnectionpending=3,sckconnecting=6,sckconnected=7,sckclosing=8,sckerror=9,scktcpprotocol=0,sckudpprotocol=1)
CONST={k.lower():v for k,v in CONST.items()}
STRC=dict(vbcrlf='\r\n',vbnewline='\r\n',vbcr='\r',vblf='\n',vbtab='\t',vbnullchar='\0',vbformfeed='\f',vbback='\b',vbverticaltab='\v')
CONV={'cstr','cint','clng','cdbl','csng','cbyte','cbool','ccur','cvar','cdate'}
CMP={'=','<>','<','>','<=','>=','like','is'}
NEG={'=':'<>','<>':'=','<':'>=','>=':'<','>':'<=','<=':'>'}

class P:
    """Expressions, as nested tuples."""
    def __init__(s,t,env): s.t=t; s.i=0; s.env=env
    def pk(s,k=0): return s.t[s.i+k] if s.i+k<len(s.t) else ('e','')
    def isop(s,*o): x=s.pk(); return x[0]=='o' and x[1] in o
    def isw(s,*o): x=s.pk(); return x[0]=='w' and x[1] in o
    def eat(s,v):
        if s.pk()[1]!=v: raise ValueError(f'expected {v}, found {s.pk()[1]!r}')
        s.i+=1
    LV=[[('w','imp')],[('w','eqv')],[('w','xor')],[('w','or')],[('w','and')],'not',[('o',x) for x in('=','<>','<','>','<=','>=')]+[('w','like'),('w','is')],[('o','&')],[('o','+'),('o','-')],[('w','mod')],[('o','\\')],[('o','*'),('o','/')],'neg',[('o','^')]]
    def expr(s,l=0):
        if l==len(s.LV): return s.post()
        L=s.LV[l]
        if L=='not':
            if s.isw('not'): s.i+=1; return ('not',s.expr(l))
            return s.expr(l+1)
        if L=='neg':
            if s.isop('-'): s.i+=1; return ('neg',s.expr(l))
            if s.isop('+'): s.i+=1; return s.expr(l)
            return s.expr(l+1)
        a=s.expr(l+1)
        while s.pk() in L:
            o=s.pk()[1]; s.i+=1
            if o=='^' and s.isop('-'): s.i+=1; b=('neg',s.expr(l+1))
            else: b=s.expr(l+1)
            a=('bin',o,a,b)
        return a
    def args(s):
        a=[]
        if s.isop(')'): s.i+=1; return a
        while True:
            if s.isop(',',')'): a.append(('miss',))
            else:
                if s.isw('byval','byref'): s.i+=1
                if s.pk()[0]=='w' and s.pk(1)==('o',':='): n=s.pk()[1]; s.i+=2; a.append(('named',n,s.expr()))
                else:
                    e=s.expr()
                    if s.isw('to'): s.i+=1; e=('to',e,s.expr())
                    a.append(e)
            if s.isop(','): s.i+=1; continue
            s.eat(')'); return a
    def post(s):
        k,v=s.pk()
        if k in 'sd': s.i+=1; return (k,v)
        if k=='n': s.i+=1; return ('n',v)
        if k=='o' and v=='#': s.i+=1; return s.post()
        if k=='o' and v=='(':
            s.i+=1; e=s.expr(); s.eat(')'); e=('par',e)
        elif k=='o' and v=='.':
            s.i+=1; n=s.pk()[1]; s.i+=1; e=('mem',('with',s.env.get('with')),n)
        elif k=='w':
            s.i+=1
            if v=='new': n=s.pk()[1]; s.i+=1
            if v=='new':
                while s.isop('.'): s.i+=1; n=s.pk()[1]; s.i+=1
                return ('new',n)
            if v=='typeof': e=s.expr(7); s.eat('is'); n=s.pk()[1]; s.i+=1; return ('typeof',e,n)
            if v=='addressof': n=s.pk()[1]; s.i+=1; return ('addr',n)
            e=('id',v)
        elif k=='o' and v=='?': s.i+=1; return ('unk',)
        else: raise ValueError(f'unexpected {v!r}')
        while True:
            if s.isop('.'): s.i+=1; n=s.pk()[1]; s.i+=1; e=('mem',e,n)
            elif s.isop('('): s.i+=1; e=('call',e,tuple(s.args()))
            else: return e

def logical(text):
    """Whole statements: continued lines joined, comments gone."""
    text=text.replace('\r\n','\n').replace('\r','\n')
    text=re.sub(r'[ \t]_[ \t]*\n',' ',text)
    for n,l in enumerate(text.split('\n')):
        out=''; q=False; i=0
        while i<len(l):
            c=l[i]
            if c=='"': q=not q
            if c=="'" and not q: break
            out+=c; i+=1
        out=out.strip()
        if re.match(r'(?i)rem\b',out): continue
        if out: yield out
def split(l):
    """Statements separated by colons."""
    m=re.match(r'^\s*([A-Za-z_]\w*|\d+)\s*:(?!=)',l)
    if m and m.group(1).lower() not in('else','return','end','beep','stop','randomize','resume','doevents'): return [m.group(0).strip()]+([y for y in split(l[m.end():]) if y.strip()] if l[m.end():].strip() else [])
    r=[]; q=False; cur=''; d=0
    for i,c in enumerate(l):
        if c=='"': q=not q
        if not q and c=='#' : pass
        if c==':' and not q and l[i+1:i+2]!='=' and not re.search(r'#\d+$',cur): r.append(cur); cur=''; continue
        cur+=c
    r.append(cur); return [x.strip() for x in r if x.strip()] if len(r)>1 else [l]

HEAD=re.compile(r'(?i)^(?:(public|private|friend|static)\s+)*(sub|function|property\s+(?:get|let|set))\s+([A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)[$%&!#@]?\s*(\(.*)?$')
def routines(text):
    """[(name, kind, header line, body lines)] in file order, and the lines before the first one."""
    out=[]; cur=None; decl=[]; skip=0
    m=re.search(r'(?im)^[ \t]*Attribute VB_Name.*$',text)
    body=text[m.start():] if m else text
    for l in logical(body):
        if l.startswith('#'):
            k=l.lower()
            if re.match(r'#if\b',k): skip+=1 if not re.search(r'\bwin32\b|not ',k) else 0
            elif k.startswith('#else') and skip: skip=0
            elif k.startswith('#end'): skip=0
            continue
        if skip: continue
        if re.match(r'(?i)attribute\b',l): continue
        h=HEAD.match(l)
        if cur is None and h and not re.match(r'(?i)(public |private )?declare\b',l): cur=[h.group(3),re.sub(r'\s+',' ',h.group(2).lower()),l,[]]; continue
        if cur is not None and re.match(r'(?i)end\s+(sub|function|property)\b',l): out.append(tuple(cur)); cur=None; continue
        (cur[3] if cur is not None else decl).append(l)
    return out,decl

class G:
    """One routine as a graph. Nodes: ('s',stmt) ('if',cond) ('for',..) ... with their ways out."""
    def __init__(g,lines,env):
        g.n=[]; g.env=env; g.lab={}; g.fix=[]; g.withs=0; g.sel=0
        g.L=[]
        for l in lines:
            for q in ([l] if re.match(r'(?i)(if|elseif)\b.*\bthen\b.+',l) else split(l)): g.L.append(q)
        g.p=0; g.loops=[]
        e=g.block(set())
        g.end=g.add(('end',)); g.link(e,g.end)
        for at,k,l in g.fix:
            if l not in g.lab: raise ValueError('no label '+l)
            g.n[at][1][k]=g.lab[l]
    def add(g,x,outs=1): g.n.append([x,[None]*outs]); return len(g.n)-1
    # "open ends" are (node, way) pairs waiting for the next node
    def link(g,ends,to):
        for a,k in ends: g.n[a][1][k]=to
    def parse(g,t):
        p=P(toks(t) if isinstance(t,str) else t,g.env); e=p.expr()
        if p.i!=len(p.t): raise ValueError('left over: '+str(p.t[p.i:p.i+3]))
        return e
    def head(g):  # where the next statement will be
        return len(g.n)
    def block(g,stop,ends=None):
        """ends: open ways into this block; returns the open ways out of it"""
        ends=ends if ends is not None else g.start()
        while g.p<len(g.L):
            l=g.L[g.p]; w=l.lower(); k=re.match(r'[a-z]+',w); k=k.group(0) if k else ''
            if (k in stop) or (k=='end' and 'end '+w[3:].strip().split(' ')[0] in stop): return ends
            g.p+=1; ends=g.stmt(l,w,k,ends)
        return ends
    def start(g): s=g.add(('nop',)); return [(s,0)]
    def label(g,name,ends):
        x=g.add(('nop',)); g.link(ends,x); g.lab[name]=x; return [(x,0)]
    def put(g,x,ends,outs=1): i=g.add(x,outs); g.link(ends,i); return i
    def goto(g,l,ends): i=g.put(('nop',),ends); g.fix.append((i,0,l)); return []
    def stmt(g,l,w,k,ends):
        m=re.match(r'^([a-z_][\w]*|\d+)\s*:\s*(.*)$',w)
        if m and k not in('else',) and not re.match(r'^(default|resume|end|beep|return|stop|randomize)$',m.group(1)) :
            ends=g.label(m.group(1),ends); rest=l[m.start(2):].strip()
            if not rest: return ends
            l=rest; w=l.lower(); k=(re.match(r'[a-z]+',w) or re.match('','')).group(0)
        m=re.match(r'^(\d+)\s+(?=[a-z])',w)
        if m: ends=g.label(m.group(1),ends); l=l[m.end():]; w=l.lower(); k=re.match(r'[a-z]+',w).group(0)
        if k in('dim','const','static','option') or k in('private','public') or (k=='declare') or k=='rem': 
            if k in('const',): g.const(l)
            return ends
        if k=='debug': return ends
        if k=='if':
            m=re.match(r'(?is)^if\s+(.*?)\s*\bthen\b\s*(.*)$',mask(l)); c=l[m.start(1):m.end(1)]; rest=l[m.start(2):m.end(2)]
            i=g.put(('if',g.parse(c)),ends,2)
            if rest:
                parts=elseat(rest); a=g.inline(parts[0],[(i,0)]); b=g.inline(parts[1],[(i,1)]) if len(parts)>1 else [(i,1)]
                return a+b
            out=g.block({'elseif','else','end if'},[(i,0)]); no=[(i,1)]
            while g.p<len(g.L) and re.match(r'(?i)elseif\b',g.L[g.p]):
                l=g.L[g.p]; g.p+=1; m=re.match(r'(?is)^elseif\s+(.*?)\s*\bthen\b\s*(.*)$',mask(l)); i=g.put(('if',g.parse(l[m.start(1):m.end(1)])),no,2); rest=l[m.start(2):m.end(2)]
                a=[(i,0)]
                if rest: a=g.inline(rest,a)
                out+=g.block({'elseif','else','end if'},a); no=[(i,1)]
            if g.p<len(g.L) and re.match(r'(?i)else\b',g.L[g.p]):
                l=g.L[g.p]; g.p+=1; r=l[4:].strip(' :')
                if r: no=g.inline(r,no)
                no=g.block({'end if'},no)
            g.need('end if'); return out+no
        if k=='select':
            e=g.parse(re.sub(r'(?i)^select\s+case\s+','',l)); g.sel+=1; s=('id',f'@sel{g.sel}')
            i=g.put(('sel',s,e),ends); no=[(i,0)]; out=[]
            while g.p<len(g.L) and re.match(r'(?i)case\b',g.L[g.p]):
                c=g.L[g.p][4:].strip(); g.p+=1
                if c.lower()=='else': out+=g.block({'case','end select'},no); no=[]; continue
                cond=None
                for x in commas(toks(c)):
                    if x and x[0]==('w','is'): q=('bin',x[1][1],s,g.parse(x[2:]))
                    else:
                        t=[n for n,y in enumerate(x) if y==('w','to')]
                        q=('bin','and',('bin','>=',s,g.parse(x[:t[0]])),('bin','<=',s,g.parse(x[t[0]+1:]))) if t else ('bin','=',s,g.parse(x))
                    cond=q if cond is None else ('bin','or',cond,q)
                i=g.put(('if',cond),no,2); out+=g.block({'case','end select'},[(i,0)]); no=[(i,1)]
            g.need('end select'); return out+no
        if k=='do':
            m=re.match(r'(?i)^do\s+(while|until)\s+(.*)$',l); h=g.put(('nop',),ends); brk=[]; g.loops.append(('do',brk))
            if m: c=g.put(('if',g.parse(l[m.start(2):])),[(h,0)],2); t=m.group(1).lower()=='while'; into=[(c,0 if t else 1)]; brk.append((c,1 if t else 0))
            else: into=[(h,0)]
            b=g.block({'loop'},into); g.loops.pop()
            l=g.L[g.p]; g.p+=1; m=re.match(r'(?i)^loop\s+(while|until)\s+(.*)$',l)
            if m: c=g.put(('if',g.parse(l[m.start(2):])),b,2); t=m.group(1).lower()=='while'; g.link([(c,0 if t else 1)],h); brk.append((c,1 if t else 0))
            else: g.link(b,h)
            return brk
        if k=='while':
            h=g.put(('nop',),ends); c=g.put(('if',g.parse(l[5:])),[(h,0)],2); b=g.block({'wend'},[(c,0)]); g.need('wend'); g.link(b,h); return [(c,1)]
        if k=='for':
            m=re.match(r'(?i)^for\s+each\s+(.+?)\s+in\s+(.*)$',l); brk=[]
            if m: i=g.put(('each',g.parse(m.group(1)),g.parse(m.group(2))),ends,2)
            else:
                t=toks(l)[1:]; q=t.index(('o','=')); z=t.index(('w','to')); st=[n for n,x in enumerate(t) if x==('w','step')]
                i=g.put(('for',g.parse(t[:q]),g.parse(t[q+1:z]),g.parse(t[z+1:st[0]] if st else t[z+1:]),g.parse(t[st[0]+1:]) if st else ('n',1)),ends,2)
            flat=g.env.get('flat') and not m and g.n[i][0][4][0] in 'n' or g.env.get('flat') and not m and g.n[i][0][4][0]=='neg'
            if flat:
                _,ctr,fr,to,st=g.n[i][0]; g.fors=getattr(g,'fors',0)+1; lim=('id',f'@lim{g.fors}')
                g.n[i][0]=('s',('let',ctr,fr)); w=g.put(('with',lim[1],to),[(i,0)]); up=not (st[0]=='neg' or st[0]=='n' and st[1]<0)
                c=g.put(('if',('bin','<=' if up else '>=',ctr,lim)),[(w,0)],2); g.loops.append(('for',brk)); b=g.block({'next'},[(c,0)]); g.loops.pop()
                nx=g.L[g.p]; names=[x for x in nx[4:].split(',')]
                if len(names)>1: g.L[g.p]='Next '+','.join(names[1:])
                else: g.p+=1
                z=g.put(('s',('let',ctr,('bin','+',ctr,st))),b); g.link([(z,0)],c)
                return [(c,1)]+brk
            g.loops.append(('for',brk)); b=g.block({'next'},[(i,0)]); g.loops.pop()
            nx=g.L[g.p]; names=[x for x in nx[4:].split(',')]
            if len(names)>1: g.L[g.p]='Next '+','.join(names[1:]) # one Next for several loops
            else: g.p+=1
            j=g.put(('next',i),b,2); g.link([(j,0)],None); g.n[j][1][0]=('body',i)
            return [(i,1),(j,1)]+brk
        if k=='with':
            g.withs+=1; s=f'@with{g.withs}'; e=g.parse(l[4:]); i=g.put(('with',s,e),ends); old=g.env.get('with'); g.env['with']=s; b=g.block({'end with'},[(i,0)]); g.need('end with'); g.env['with']=old; return b
        if k=='exit':
            t=w.split()[1]
            if t in('sub','function','property'): g.exits=getattr(g,'exits',[]); i=g.put(('end',),ends); return []
            for q,b in reversed(g.loops):
                if q==t: i=g.put(('nop',),ends); b.append((i,0)); return []
            raise ValueError(l)
        if k=='goto': return g.goto(w[4:].strip(),ends)
        if k=='gosub': i=g.put(('gosub',),ends,2); g.fix.append((i,1,w[5:].strip())); return [(i,0)]
        if k=='return': g.put(('gret',),ends); return []
        if k=='resume':
            t=w[6:].strip()
            if t in('','next','0'): g.put(('res',t if t!='0' else ''),ends); return []
            i=g.put(('resl',),ends); g.fix.append((i,0,t)); return []
        if k=='on' and w.startswith('on error'):
            t=re.sub(r'^on error\s+','',w)
            if t=='resume next' or t=='goto 0': i=g.put(('onerr',t),ends); return [(i,0)]
            i=g.put(('onerr','to'),ends,2); g.fix.append((i,1,t.split()[1])); return [(i,0)]
        if k=='on':
            m=re.match(r'(?i)^on\s+(.*?)\s+(goto|gosub)\s+(.*)$',l); t=[x.strip().lower() for x in m.group(3).split(',')]; i=g.put(('on',m.group(2).lower(),g.parse(m.group(1))),ends,1+len(t))
            for q,x in enumerate(t): g.fix.append((i,q+1,x))
            return [(i,0)]
        if w=='end': g.put(('stop',),ends); return []
        x=g.simple(l,w,k)
        if x is None: return ends
        i=g.put(('s',x),ends); return [(i,0)]
    def need(g,w):
        l=g.L[g.p].lower() if g.p<len(g.L) else ''
        if re.sub(r'\s+',' ',l)!=w and not l.startswith(w): raise ValueError(f'expected {w}, found {l[:30]}')
        g.p+=1
    def inline(g,t,ends):
        if re.fullmatch(r'\d+',t.strip()): return g.goto(t.strip(),ends)
        for q in ([t] if re.match(r'(?i)if\b',t) else split(t)):
            w=q.lower(); k=re.match(r'[a-z]+',w); ends=g.stmt(q,w,k.group(0) if k else '',ends)
        return ends
    def const(g,l):
        for c in l.split(',') if '"' not in l else [l]:
            m=re.match(r'(?i)^\s*(?:(?:private|public|global)\s+)?(?:const\s+)?(\w+)[$%&!#@]?(?:\s+as\s+\w+)?\s*=\s*(.*)$',c)
            if m:
                try: g.env['const'][m.group(1).lower()]=norm(g.parse(m.group(2)),g.env)
                except ValueError: pass
    def simple(g,l,w,k):
        t=toks(l)
        if k=='call': t=t[1:]; e=g.parse(t); return ('do',e if e[0]=='call' else ('call',e,()))
        if k=='set': p=P(t[1:],g.env); d=p.post(); p.eat('='); return ('set',d,g.parse(t[1+p.i:]))
        if k=='let': t=t[1:]
        if k=='redim':
            t=t[1:]; pre=t[0]==('w','preserve'); t=t[1:] if pre else t; r=[]
            for x in commas(t):
                a=[n for n,y in enumerate(x) if y==('w','as')]; r.append(g.parse(x[:a[0]] if a else x))
            return ('redim',pre,tuple(r))
        if k=='erase': return ('stmt','erase',tuple(g.parse(x) for x in commas(t[1:])))
        if k in('lset','rset'): p=P(t[1:],g.env); d=p.post(); p.eat('='); return (k,d,g.parse(t[1+p.i:]))
        if k=='open':
            m=re.match(r'(?is)^open\s+(.*?)\s+for\s+(\w+)((?:\s+access\s+(?:read\s+write|read|write))?(?:\s+(?:shared|lock\s+(?:read\s+write|read|write)))?)\s+as\s+(#?\s*.*?)(?:\s+len\s*=\s*(.*))?$',mask(l)); q=lambda n:l[m.start(n):m.end(n)]
            return ('stmt','open '+m.group(2).lower()+' '+re.sub(r'\s+',' ',m.group(3).lower().strip()).replace('access read write',''),(g.parse(q(1)),g.parse(q(4)))+((g.parse(q(5)),) if m.group(5) else ()))
        if k in('close','reset'): return ('stmt',k,tuple(g.parse(x) for x in commas(t[1:]) if x))
        if k in('get','put','seek','line','input','width') and (len(t)>1 and (t[1]==('o','#') or t[1]==('w','input'))) or k in('get','put','seek') and len(t)>2:
            if k=='line': t=t[1:]
            return ('stmt',{'line':'line input'}.get(k,k),tuple(g.parse(x) if x else ('miss',) for x in commas(t[1:])))
        if k in('print','write') and len(t)>1 and t[1]==('o','#'):
            c=[n for n,x in enumerate(t) if x==('o',',')]; f=g.parse(t[2:c[0]] if c else t[2:]); return ('stmt',k,(f,)+g.items(t[c[0]+1:] if c else []))
        if k=='name' and ('w','as') in t: a=t.index(('w','as')); return ('stmt','name',(g.parse(t[1:a]),g.parse(t[a+1:])))
        if k=='error' and len(t)>1: return ('stmt','error',(g.parse(t[1:]),))
        if k=='raiseevent': e=g.parse(t[1:]); return ('do',('call',('id','raiseevent'),(e,) if e[0]!='call' else e[2]))
        if k=='stop' and len(t)==1: return ('stmt','stop',())
        if k in('mid','midb') and t[1]==('o','('):
            p=P(t,g.env); d=p.post(); p.eat('='); return ('stmt',k,tuple(d[2])+(g.parse(t[p.i:]),))
        # .Print, .Line, .PSet, .Circle have forms of their own
        dots=[n for n,x in enumerate(t) if x[0]=='w' and x[1] in('print','line','pset','circle') and (n==0 or t[n-1]==('o','.'))]
        if dots and not (len(t)>dots[0]+1 and t[dots[0]+1]==('o','=')):
            n=dots[0]; o=g.parse(t[:n-1]) if n>1 else ('with',g.env.get('with')) if n==1 else ('id','me'); rest=t[n+1:]
            if t[n][1]=='print': return ('print',o,g.items(rest))
            if rest and rest[0] in(('o','('),('w','step'),('o','-')) and not(rest[0]==('n',0)): return ('draw',o,t[n][1],g.draw(rest))
        p=P(t,g.env); d=p.post()
        if p.isop('='): return ('let',d,g.parse(t[p.i+1:]))
        rest=t[p.i:]
        if rest and d[0]=='call' and (rest[0][0]=='o' or rest[0][1] in('and','or','like','is','mod')): # Name (first) = value, second
            q=0
            while t[q]!=('o','('): q+=1
            d=g.parse(t[:q]); rest=t[q:]
        if not rest: return ('do',d if d[0]=='call' else ('call',d,()))
        if d[0]=='par': raise ValueError(l)
        a=P(rest+[('o',')')],g.env).args()
        return ('do',('call',d,tuple(a)))
    def items(g,t):
        r=[]; cur=[]; d=0
        for x in t:
            if x==('o','('): d+=1
            if x==('o',')'): d-=1
            if d==0 and x in(('o',';'),('o',',')):
                if cur: r.append(g.parse(cur)); cur=[]
                r.append(('sep',x[1])); continue
            cur.append(x)
        if cur: r.append(g.parse(cur))
        z=[]; 
        for i,x in enumerate(r):
            if x==('sep',';') and i<len(r)-1: continue
            z.append(x)
        return tuple(z)
    def draw(g,t):
        """(x, y)-(x2, y2), colour, BF : the points and the values in order, then how they were written"""
        r=[]; i=0; how=[]; k=[n for n,x in enumerate(t) if x==('w','step')]
        dash=next((n for n,x in enumerate(t) if x==('o','-') and (n==0 or t[n-1]==('o',')')) and n+1<len(t) and t[n+1] in(('o','('),('w','step'))),None)
        if dash==0: how.append(('s','%no first point'))
        for n in k: how.append(('s','%step second' if dash is not None and n>dash else '%step first'))
        t=[x for x in t if x!=('w','step')]
        def group(i):
            d=0
            for q in range(i,len(t)):
                d+=(t[q]==('o','('))-(t[q]==('o',')'))
                if d==0: return q
            raise ValueError('brackets')
        while i<len(t) and t[i] in(('o','('),('o','-')):
            if t[i]==('o','-'): i+=1; continue
            q=group(i); r+=[g.parse(y) for y in commas(t[i+1:q])]; i=q+1
        r+=[g.parse(y) if y else ('miss',) for y in commas(t[i+1:])] if i<len(t) else []
        how+=[('s','%'+x[1]) for x in r if x[0]=='id' and x[1] in('b','bf')]
        return tuple(x for x in r if x[0]!='id' or x[1] not in('b','bf'))+tuple(how)
def commas(t):
    r=[]; cur=[]; d=0
    for x in t:
        if x[0]=='o' and x[1]=='(': d+=1
        if x[0]=='o' and x[1]==')': d-=1
        if d==0 and x==('o',','): r.append(cur); cur=[]
        else: cur.append(x)
    r.append(cur); return r
def mask(l): return re.sub(r'"(?:[^"]|"")*"',lambda m:'"'+'x'*(len(m.group(0))-2)+'"',l)
def elseat(t):
    m=mask(t); d=0
    for x in re.finditer(r'(?i)\b(if|else)\b',m):
        if x.group(1).lower()=='if': d+=1
        elif d: d-=1
        else: return [t[:x.start()].strip().rstrip(':'),t[x.end():].strip()]
    return [t]

def norm(e,env):
    """One form for what VB lets you write in several."""
    k=e[0]
    if k=='id':
        n=e[1]
        if n in env['const'] and n not in env.get('local',()): return env['const'][n]
        if n in CONST: return ('n',CONST[n])
        if n in STRC: return ('s',STRC[n])
        if n=='vbnullstring': return ('nul',)
        if n=='true': return ('n',-1)
        if n=='false': return ('n',0)
        return e
    if k=='par': return norm(e[1],env)
    if k=='with': return ('id',e[1])
    if k=='mem':
        o=norm(e[1],env)
        if o in(('id','me'),('id','vba'),('id','@global')): return norm(('id',e[2]),env) if ('id',e[2])!=o else ('id',e[2])
        if o==('id',env.get('self')) : return ('id',e[2])
        return ('mem',o,e[2])
    if k=='call':
        f=norm(e[1],env); a=[norm(x,env) for x in e[2]]
        while a and a[-1]==('miss',): a.pop()
        if f[0]=='id' and f[1] in CONV and len(a)==1: return ('conv',f[1],a[0]) if a[0][0] not in 'n' else a[0]
        if f in(('id','int'),('id','fix')) and len(a)==1 and a[0][0]=='bin' and a[0][1]=='\\': return a[0]
        if f==('id','chr') and len(a)==1 and a[0][0]=='n' and a[0][1]<128: return ('s',chr(a[0][1]))
        if f==('id','chrw') and len(a)==1 and a[0][0]=='n': return ('s',chr(a[0][1]&0xffff))
        if f==('id','rgb') and all(x[0]=='n' for x in a): return ('call',f,tuple(a))
        if f[0]=='id' and f[1] in('instr','instrb') and len(a)>2 and a[0]==('n',1): a=a[1:]
        if not a: return f
        if f[0]=='call' and f[1][0]=='mem' and False: pass
        return ('call',f,tuple(a))
    if k=='neg':
        x=norm(e[1],env); return ('n',-x[1]) if x[0]=='n' else ('neg',x)
    if k=='not':
        x=norm(e[1],env)
        if x[0]=='bin' and x[1] in NEG: return ('bin',NEG[x[1]])+x[2:]
        if x[0]=='not': return x[1]
        if x[0]=='n': return ('n',~x[1])
        return ('not',x)
    if k=='bin':
        o=e[1]; a=norm(e[2],env); b=norm(e[3],env)
        if a[0]=='n' and b[0]=='n':
            x,y=a[1],b[1]
            try: 
                if o in CMP: return ('n',-1 if {'=':x==y,'<>':x!=y,'<':x<y,'>':x>y,'<=':x<=y,'>=':x>=y}[o] else 0)
                v={'+':lambda:x+y,'-':lambda:x-y,'*':lambda:x*y,'/':lambda:x/y,'\\':lambda:int(x/y),'and':lambda:x&y,'or':lambda:x|y,'xor':lambda:x^y,'^':lambda:x**y,'mod':lambda:int(x-y*int(x/y))}[o](); return ('n',int(v) if v==int(v) else v)
            except (KeyError,TypeError,ZeroDivisionError,OverflowError): pass
        if o=='&':
            r=[]
            for x in((a[1:] if a[0]=='cat' else (a,))+(b[1:] if b[0]=='cat' else (b,))):
                if x[0]=='conv' and x[1]=='cstr': x=x[2]
                if x[0]=='s' and r and r[-1][0]=='s': r[-1]=('s',r[-1][1]+x[1])
                elif x[0]=='cat': r+=list(x[1:])
                else: r.append(x)
            return r[0] if len(r)==1 else ('cat',)+tuple(r)
        if env.get('flat') and o in('+','-'):
            t=[]; k=0
            def add(x,sg):
                nonlocal k
                if x[0]=='sum':
                    for q,c in x[1]: t.append((q,sg*c))
                    k+=sg*x[2]
                elif x[0]=='n': k+=sg*x[1]
                elif x[0]=='neg': add(x[1],-sg)
                else: t.append((x,sg))
            if not(a[0]=='s' or b[0]=='s'):
                add(a,1); add(b,1 if o=='+' else -1)
                t.sort(key=lambda q:(q[1]<0,)) 
                if len(t)==1 and not k and t[0][1]==1: return t[0][0]
                if not t: return ('n',k)
                return ('sum',tuple(t),k)
        if env.get('flat') and o in('*','and','or') and a[0]=='n': a,b=b,a
        return ('bin',o,a,b)
    if k in('named','to'): return (k,)+tuple(norm(x,env) if isinstance(x,tuple) else x for x in e[1:])
    if k=='typeof': return ('typeof',norm(e[1],env),e[2])
    if k=='d': return ('date',e[1])
    return e
