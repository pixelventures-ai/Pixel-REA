"""Compare decompiled PowerScript with the original: both are reduced to one canonical form, statement by statement."""
import re,sys,os,collections,difflib
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from pblib import lib
TOK=re.compile(r'''\s+|(?P<s>"(?:~.|[^"~])*"|'(?:~.|[^'~])*')|(?P<n>\d+\.?\d*(?:e[+-]?\d+)?d?|\.\d+)|(?P<w>[a-z_$#%\x80-\uffff][\w$#%\x80-\uffff-]*!?)|(?P<o><>|<=|>=|::|\+\+|--|[+\-*/]=|.)''',re.I)
def toks(s):
    out=[]
    for m in TOK.finditer(s):
        if m.group('w'):
            w=m.group('w').lower()
            # a dash inside a word: PowerScript allows it, but compiled text always spaces its minus signs
            out.append(w)
        elif m.group('n'):
            v=m.group('n').lower().rstrip('d'); 
            try: v=repr(float(v)).removesuffix('.0')
            except ValueError: pass
            out.append(v)
        elif m.group('s'):
            t=m.group('s'); out.append('"'+t[1:-1].replace("~'","'").replace('~"','"')+'"')
        elif m.group('o'): out.append(m.group('o'))
    return out
class P:
    def __init__(s,t): s.t=t; s.i=0
    def pk(s): return s.t[s.i] if s.i<len(s.t) else None
    def nx(s): s.i+=1; return s.t[s.i-1]
    def bin(s,sub,ops):
        a=sub()
        while s.pk() in ops: o=s.nx(); a=f'({a} {o} {sub()})'
        return a
    def e(s): return s.bin(s.an,{'or'})
    def an(s): return s.bin(s.no,{'and'})
    def no(s):
        if s.pk()=='not': s.nx(); return f'(not {s.no()})'
        return s.cm()
    def cm(s): return s.bin(s.ad,{'=','<>','<','>','<=','>='})
    def ad(s): return s.bin(s.mu,{'+','-'})
    def mu(s): return s.bin(s.pw,{'*','/'})
    def pw(s): return s.bin(s.un,{'^'})
    def un(s):
        if s.pk()=='-':
            s.nx(); v=s.un(); return '-'+v if re.match(r'[\d.]',v) else f'(- {v})'
        if s.pk()=='+': s.nx(); return s.un()
        return s.po()
    def po(s):
        k=s.pk()
        if k is None: raise ValueError('end')
        if k=='(': s.nx(); a=s.e(); s.want(')')
        elif k=='{': a='{'+s.args('}')+'}'
        elif re.match(r'["\d.]',k): a=s.nx()
        elif k=='::': s.nx(); a=s.nx()
        elif re.match(r'[a-z_$#%\x80-\uffff]',k):
            a=s.nx()
            if a in('create',) and s.pk() not in(None,')',','):
                if s.pk()=='using': s.nx(); return f'create using {s.e()}'
                return 'create '+s.nx()
            while a in('post','trigger','event','function','static','dynamic') and s.pk() and re.match(r'[a-z_$]',s.pk()): b=s.nx(); a=b if a in('trigger','function','static') else a+' '+b
        else: raise ValueError('tok '+k)
        while True:
            k=s.pk()
            if k=='(' : a=a+'('+s.args(')')+')'
            elif k=='[': a=a+'['+s.args(']')+']'
            elif k in('.','::'):
                s.nx(); b=s.nx(); m=''
                while b in('post','trigger','event','function','static','dynamic') and s.pk() and re.match(r'[a-z_$]',s.pk()):
                    if b not in('trigger','function','static'): m+=b+' '
                    b=s.nx()
                a=f'{a}.{m}{b}'
            else: return a
    def want(s,c):
        if s.pk()!=c: raise ValueError(f'want {c} got {s.pk()}')
        s.nx()
    def args(s,end):
        s.nx(); r=[]
        while s.pk()!=end:
            if s.pk() is None: raise ValueError('args')
            if s.pk()=='ref': s.nx()
            if s.pk()==',': r.append(''); s.nx(); continue
            r.append(s.e())
            if s.pk()==',': s.nx()
        s.nx(); return ','.join(r)
def expr(t):
    p=P(t); r=p.e()
    if p.i!=len(t): raise ValueError('left '+' '.join(t[p.i:p.i+3]))
    if r.startswith('(') and r.endswith(')'): pass
    return r
def strip(src):
    out=[];i=0;n=len(src);d=0
    while i<n:
        c=src[i]
        if d:
            if src.startswith('*/',i): d-=1;i+=2
            elif src.startswith('/*',i): d+=1;i+=2
            else:
                if c=='\n': pass
                i+=1
        elif c in'"\'':
            j=i+1
            while j<n and src[j]!=c:
                if src[j]=='~': j+=1
                j+=1
            out.append(src[i:j+1]); i=j+1
        elif src.startswith('//',i):
            j=src.find('\n',i); i=n if j<0 else j
        elif src.startswith('/*',i): d=1;i+=2
        else: out.append(c);i+=1
    return re.sub(r'&[ \t]*\n\s*',' ',''.join(out))
SQL=re.compile(r'^\s*(select|selectblob|insert|update|updateblob|delete|declare|open|close|fetch|commit|rollback|connect|disconnect|execute|prepare|describe)\b(?!\s*[.(=])',re.I)
TYPES=set('any blob boolean char character date datetime dec decimal double int integer long longlong real string time uint ulong unsignedint unsignedinteger unsignedlong powerobject'.split())
def stmts(body):
    body=strip(body); lines=[]; i=0
    parts=[]; cur='';q=None;sql=False
    for ch_line in body.split('\n'):
        if not cur.strip(): cur=''; sql=bool(SQL.match(ch_line))
        cur+=ch_line+'\n'
        if sql and ';' not in re.sub(r'"(?:~.|[^"~])*"|\'(?:~.|[^\'~])*\'','',cur): continue
        parts.append(cur); cur=''
    if cur.strip(): parts.append(cur)
    for x in parts:
        if SQL.match(x): lines.append(x)
        else:
            buf='';q=None;k=0
            while k<len(x):
                c=x[k]
                if q:
                    buf+=c
                    if c=='~': buf+=x[k+1:k+2];k+=1
                    elif c==q:q=None
                elif c in'"\'': q=c;buf+=c
                elif c==';': lines.append(buf);buf=''
                else: buf+=c
                k+=1
            lines.append(buf)
    return [l.strip() for l in lines if l.strip()]
def canon(K,body):
    out=[]; bad=0
    def ex(t):
        nonlocal bad
        try: return expr(t)
        except Exception: bad+=1; return '?'+' '.join(t)
    def one(s):
        t=toks(s)
        if K: t=[y for n,x in enumerate(t) for y in (K[x] if x in K and (n==0 or t[n-1] not in('.',)) and not(n and t[n-1]=='constant') else [x])]
        if not t: return
        k=t[0]
        if SQL.match(s):
            out.append('sql '+re.sub(r'\s*using sqlca$','',re.sub(r'\s+','',' '.join(t).rstrip(' ;')).replace('usingsqlca',''))); return
        if len(t)>1 and t[1]==':' and re.match(r'[a-z_]\w*$',k): one(s.split(':',1)[1]); return
        if k=='if':
            if 'then' in t:
                j=len(t)-1-t[::-1].index('then') if t[-1]=='then' else t.index('then')
                out.append('if '+ex(t[1:j])); r=t[j+1:]
                if r:
                    m=re.split(r'(?i)\bthen\b',s,maxsplit=1)[1]; depth=re.split(r'(?i)\belse\b(?=(?:[^"]*"[^"]*")*[^"]*$)',m,maxsplit=1)
                    one(depth[0]); 
                    if len(depth)>1: out.append('else'); one(depth[1])
                    out.append('end if')
                return
        if k=='elseif': out.append('elseif '+ex([x for x in t[1:] if x!='then'])); return
        if k=='else' and t[1:2]==['if']: out.append('elseif '+ex([x for x in t[2:] if x!='then'])); return
        if k in('else','loop','next','exit','continue','try','finally','halt') and len(t)==1 or (k=='end' and len(t)==2) or k=='halt': out.append(' '.join(t[:2]) if k=='end' else k); return
        if k in('end if','next'): out.append(k);return
        if k in('do','loop') and len(t)>1 and t[1] in('while','until'): out.append(f'{k} {t[1]} '+ex(t[2:])); return
        if k=='do': out.append('do');return
        if k=='for':
            try:
                a=t.index('=');b=t.index('to'); c=t.index('step') if 'step' in t else len(t); st=ex(t[c+1:]) if c<len(t) else '1'
                out.append(f'for {ex(t[1:a])} = {ex(t[a+1:b])} to {ex(t[b+1:c])} step {st}');return
            except ValueError: pass
        if k=='choose': out.append('choose '+ex(t[2:])); return
        if k=='case':
            if t[1:]==['else']: out.append('case else'); return
            out.append('case '+' '.join(t[1:])); return
        if k=='return': out.append('return'+(' '+ex(t[1:]) if len(t)>1 else '')); return
        if k=='destroy': out.append('destroy '+re.sub(r'^\((.*)\)$',r'\1',ex(t[1:]))); return
        if k=='throw': out.append('throw '+ex(t[1:]));return
        if k=='goto': out.append('goto');return
        if k=='call': out.append('call '+t[-1]); return
        if k in('constant','public','private','protected','readonly'): one(s.split(None,1)[1]); return
        # declarations: type name[, name = value]
        if len(t)>1 and re.match(r'[a-z_]\w*$',k) and re.match(r'[a-z_$#%][\w$#%-]*$',t[1]) and k not in('post','trigger','event','dynamic','create','not','super','this','parent','function'):
            i=1
            while i<len(t):
                nm=t[i]; i+=1; d=''
                if i<len(t) and t[i]=='[':
                    while i<len(t) and t[i]!=']': d+=t[i];i+=1
                    d+=']'; i+=1
                val=None
                if i<len(t) and t[i]=='=':
                    j=i+1;lv=0
                    while j<len(t) and not(t[j]==',' and lv==0): lv+=(t[j] in'([{')-(t[j] in')]}'); j+=1
                    val=ex(t[i+1:j]); i=j
                if val not in(None,'0','""','false'): out.append(f'{nm} = {val}')
                if i<len(t) and t[i]==',': i+=1
                else: break
            return
        lv=0
        for j,x in enumerate(t):
            lv+=(x in'([{')-(x in')]}')
            if lv==0 and x in('=','+=','-=','*=','/='):
                a=ex(t[:j]); b=ex(t[j+1:]); out.append(f'{a} = '+(b if x=='=' else f'({a} {x[0]} {b})')); return
            if lv==0 and x in('++','--') and j==len(t)-1: a=ex(t[:j]); out.append(f'{a} = ({a} {x[0]} 1)'); return
        out.append(ex(t))
    for s in stmts(body): one(s)
    while out and out[-1]=='return': out.pop()
    r=[]
    for x in out:
        x=re.sub(r'\b(this|parent)\.','',x).replace('[]','').replace('triggerevent(this,','triggerevent('); x=re.sub(r'^ancestorreturnvalue = ',"",x)
        m=re.match(r'\??call\s+(?:super|[\w$#%-]+)\s*(?:`\w+\s*)?::\s*(\w+)',x); x='call '+m.group(1) if m else x
        if x.startswith('call '): x='call '+x.split()[-1].split('::')[-1]
        if x.startswith('case '): x=x.replace(' , ','|').replace(' or ','|').replace(' ','')
        x=re.sub(r'\b(post|dynamic|event) (?=(?:post|dynamic|event|\w+\())','',x); x=re.sub(r'\b(?:post|dynamic|event) ','',x)
        m=re.match(r'^(show|hide|close|triggerevent|setfocus|open)\(([\w.\[\]]+)(?:,(.*))?\)$',x)
        if m and m.group(1) in('show','hide','setfocus'): x=f'{m.group(2)}.{m.group(1)}({m.group(3) or ""})'
        x=re.sub(r'\b(set|get)null',r'\1null',x)
        r.append(x)
    return r,bad
def truth(src):
    """(owner, kind, name, nparams) -> [body]"""
    src=src.replace('\r\n','\n').replace('\r','\n'); res=collections.defaultdict(list); owner=''; lines=src.split('\n'); i=0; main=None
    cont=re.compile(r'&\s*$')
    while i<len(lines):
        l=lines[i]; m=re.match(r'\s*(?:global\s+)?type\s+([\w$#%-]+)\s+from\s+',l,re.I)
        if m:
            if l.lower().lstrip().startswith('global'): main=m.group(1).lower(); owner=''
            else: owner=m.group(1).lower()
        m=re.match(r'\s*(?:global\s+|public\s+|private\s+|protected\s+|privatewrite\s+)*(function|subroutine|event|on)\b(.*)$',l,re.I)
        if m and not re.search(r'\blibrary\s+"',l,re.I) and not (m.group(1).lower() in('function','subroutine','event') and ';' not in l):
            kind=m.group(1).lower(); head,_,first=m.group(2).partition(';'); 
            if kind=='on' and not re.match(r'\s*[\w.$#%-]+\s*;?\s*$',head+(';' if first else '')): i+=1; continue
            endw={'function':'end function','subroutine':'end subroutine','event':'end event','on':'end on'}[kind]; body=[first]; i+=1
            while i<len(lines) and not lines[i].lower().strip().startswith(endw): body.append(lines[i]); i+=1
            head=re.sub(r'\bthrows\b.*','',head,flags=re.I); pm=re.search(r'\((.*)\)',head); pr=pm.group(1).strip() if pm else ''; n=len(pr.split(',')) if pr else 0
            nm=re.sub(r'\(.*','',head).split(); nm=nm[-1].lower() if nm else ''
            own=owner
            if kind=='on' and '.' in nm: own,nm=nm.split('.',1); 
            if own==main: own=''
            if '::' in nm: own,nm=nm.split('::')
            res[(own,'event' if kind in('event','on') else 'function',nm)].append((n,'\n'.join(body)))
        i+=1
    return res
EXT={'win':'srw','udo':'sru','fun':'srf','men':'srm','apl':'sra'}
def final(folder):
    """entry -> the same shape, from the files the finished reader writes"""
    import glob
    res={}
    for f in glob.glob(folder+'/*.txt'):
        ent=os.path.basename(f)[:-4].lower()
        if ent.rsplit('.',1)[-1] not in EXT: continue
        cur=collections.defaultdict(list)
        for m in re.finditer(r'^//# (\S+)\n(.*)\n((?:.*\n)*?)end (event|function|subroutine)$',open(f).read(),re.M):
            own,_,nm=m.group(1).rpartition('.'); pm=re.search(r'\((.*)\)',m.group(2)); pr=pm.group(1).strip() if pm else ''
            cur[(own.lower(),'event' if m.group(4)=='event' else 'function',nm.lower())].append((len(pr.split(',')) if pr else 0,m.group(3)))
        res[ent]=cur
    return res
def compare(pbl,text):
    L=lib(pbl); src={}
    if L is None: return []
    enc='utf-16le' if L['unicode'] else 'cp1252'
    for n,c,b in L['entries']:
        if n.rsplit('.',1)[-1].lower() in EXT.values(): src[n.lower()]=b.decode(enc,'replace')
    K={}
    for t in src.values():
        for m in re.finditer(r'(?im)^\s*(?:(?:public|private|protected)\s+)?constant\s+[\w{}]+\s+(.*)$',strip(t)):
            for d in re.finditer(r'([a-z_$#%][\w$#%-]*)\s*=\s*("(?:~.|[^"~])*"|\'[^\']*\'|-?[\w.]+)',m.group(1),re.I): K[d.group(1).lower()]=toks(d.group(2))
    rows=[]
    for ent,funcs in final(text).items():
        s,_,x=ent.rpartition('.')
        t=src.get(f'{s}.{EXT.get(x)}')
        if t is None: continue
        T=truth(t)
        for k,v in funcs.items():
            for n,code in v:
                c=[b for m,b in T.get(k,[]) if m==n] or [b for _,b in T.get(k,[])]
                if not c: rows.append((ent,k,None,None,None,code)); continue
                a,_=canon(K,c[0] if len(c)==1 else max(c,key=lambda q: difflib.SequenceMatcher(None,q,code).quick_ratio())); d,bad=canon({},code); rows.append((ent,k,a,d,bad,code))
    return rows
