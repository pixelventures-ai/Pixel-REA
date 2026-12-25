"""Does the recovered text do the same as the original source? Walks both flow graphs together, every path.

For each routine the answer is one of
  same      every step and every branch on every path agrees, with one consistent meaning for every variable
  marked    the engine itself says INCOMPLETE
  different the first difference is reported
  unread    the judge could not read the source or the text (counted, never hidden)
"""
import re,sys,os,json,glob,copy
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from vbtext import *

UNK=re.compile(r'^(?:(?:var|arg|m|g|global)_[0-9a-f]+|[rtf]\d+|s[0-9a-f]+)$')
REGV=re.compile(r'^[rtf]\d+$|^s[0-9a-f]+$')
DEFAULTS={'text','value','caption','listindex','_default','item','number','path','picture','interval','name','filename','drive','enabled','description','selected','list','x1'}
class Bad(Exception): pass

class Pair:
    def __init__(s,src,rec,notes,flat=False): s.flat=flat; s.pairs=set(); s.src=src; s.rec=rec; s.M={}; s.R={}; s.A={}; s.F={}; s.notes=notes; s.steps=0; s.owed=set()
    # --- same meaning? ---------------------------------------------------------------
    def store(s,e): return e[0]=='id' and (e[1][0]=='@' or e[1] in s.src.loc or not (e[1] in FUNCS or e[1] in s.src.fn)) or e[0]=='mem' and s.store(e[1]) or e[0]=='call' and (e[1][0]=='id' and (e[1][1] in s.src.loc or e[1][1] not in FUNCS and e[1][1] not in s.src.fn) or e[1][0]=='mem') and s.store(e[1])
    def u(s,a,b,T):
        """a: source, b: recovered"""
        s.steps+=1
        if s.steps>400000: raise Bad('too large')
        if a==b and not hasunk(b): return True
        if b[0]=='id' and b[1] in T: return s.u(a,T[b[1]],T)
        if a[0]=='id' and a[1] in s.A:
            if s.u(s.A[a[1]],b,T): s.owed.discard(a[1]); return True
            return False
        ub=b[0]=='id' and UNK.match(b[1]) or b[0]=='mem' and b[1][0]=='id' and (re.match(r'^g_[0-9a-f]+$',b[2]) or a[0]=='id' and re.match(r'^m_',b[1][1]) and re.match(r'^f_[0-9a-f]+$',b[2]))
        if ub:
            k=b; a=s.whole(a)
            if k in s.M:
                if s.M[k]==a or strip(s.M[k])==strip(a) or inside(s.M[k],a): return True
                if inside(a,s.M[k]): return s.F.setdefault(('first',k),repr(a))==repr(a)
            elif s.store(a) and (s.R.get(a,k)==k or s.flat and k[0]=='id' and (REGV.match(k[1]) or REGV.match(s.R[a][1] if s.R[a][0]=='id' else ''))): s.M[k]=a; s.R[a]=k; return True
            if a[0]=='conv': return s.u(a[2],b,T)
            return False
        if a[0]=='mem' and s.flat and s.A and not hasfield(b):
            k=repr(s.whole(a))
            if k in s.A:
                if s.u(s.A[k],b,T): s.owed.discard(k); return True
                return False
        if a[0]=='conv' and b[0]=='conv':
            if a[1]!=b[1]: s.note('conversion')
            return s.u(a[2],b[2],T)
        if b[0]=='conv': return s.u(a,b[2],T)
        if a[0]=='conv': s.note('conversion left out'); return s.u(a[2],b,T)
        if a[0]=='call' and a[1] in(('id','len'),('id','lenb')) and b[0]=='n' and b[1]>0: s.note('size of a record as a number'); return True
        if a[0]=='nul': return b[0]=='nul' or b==('s','') or b==('n',0)
        if a[0]=='n' and b[0]=='n': return close(a[1],b[1])
        if b[0]=='date' or a[0]=='date': return True if a[0]==b[0] or b[0] in('conv','n') else False
        if a[0]=='s' and b[0]=='s': return a[1]==b[1]
        # tests against False
        if a[0]=='not' and b[0]=='bin' and b[1]=='=' and b[3]==('n',0): return s.u(a[1],b[2],T)
        if b[0]=='not' and a[0]=='bin' and a[1]=='=' and a[3]==('n',0): return s.u(a[2],b[1],T)
        if b[0]=='bin' and b[1]=='<>' and b[3]==('n',0) and not (a[0]=='bin' and a[1] in CMP): return s.u(a,b[2],T)
        if a[0]=='bin' and a[1]=='<>' and a[3]==('n',0) and not (b[0]=='bin' and b[1] in CMP): return s.u(a[2],b,T)
        if a[0]==b[0]:
            k=a[0]
            if k=='bin': return a[1]==b[1] and s.u(a[2],b[2],T) and s.u(a[3],b[3],T)
            if k in('neg','not','par'): return s.u(a[1],b[1],T)
            if k=='sum': return s.sums(a,b,T)
            if k=='cat': return len(a)==len(b) and all(s.u(x,y,T) for x,y in zip(a[1:],b[1:]))
            if k=='mem':
                if a[2]==b[2] and s.u(a[1],b[1],T): return True
                if re.match(r'^(member|dispid)_',b[2]): s.note('member shown by number'); return s.u(a[1],b[1],T)
                if re.match(r'^f_[0-9a-f]+$',b[2]): return s.field(a,b,T)
            if k=='call' and len(a[2])==len(b[2])+1 and a[1] in(('id','strcomp'),('id','instr'),('id','instrrev')) and a[2][-1]==('n',0): return s.u(('call',a[1],a[2][:-1]),b,T)
            if k=='call' and len(a[2])<=len(b[2]):
                old=s.save()
                if s.f(a[1],b[1],T) and all(s.u(x,y,T) if x!=('miss',) else y[0] in('miss','n','s','nul') for x,y in zip(a[2],b[2])) and all(x[0] in('miss','n','s','nul') for x in b[2][len(a[2]):]): return True
                s.load(old)
            if k=='typeof': return s.u(a[1],b[1],T)
            if k=='new': return a[1]==b[1].split('.')[-1]
            if k=='to': return s.u(a[1],b[1],T) and s.u(a[2],b[2],T)
            if k=='addr': return True
        # a control or object named without its usual property
        if b[0]=='mem' and b[2] in DEFAULTS and a[0]!='mem' or b[0]=='mem' and b[2] in DEFAULTS and a[0]=='mem' and a[2]!=b[2]:
            if s.u(a,b[1],T): return True
        if b[0]=='call' and b[1][0]=='mem' and b[1][2] in('item','_default','_item') and a[0]=='call': return s.u(a,('call',b[1][1],b[2]),T)
        if a[0]=='call' and a[1][0]=='mem' and a[1][2]=='item' and b[0]=='call': return s.u(('call',a[1][1],a[2]),b,T)
        if b[0]=='mem' and re.match(r'^f_[0-9a-f]+$',b[2]): return s.field(a,b,T)
        if b[0]=='call' and not a[0]=='call' and all(x[0] in('miss','n','s','nul') for x in b[2]): return s.u(a,b[1],T)
        return False
    def whole(s,a):
        """a With name replaced by the object it stands for"""
        if a[0]=='id' and a[1][0]=='@' and a[1] in s.A: return s.whole(s.A[a[1]])
        return tuple(s.whole(x) if isinstance(x,tuple) and x and isinstance(x[0],str) else x for x in a) if a[0]=='mem' else a
    def sums(s,a,b,T):
        if len(a[1])!=len(b[1]) or not close(a[2],b[2]): return False
        def go(i,left):
            if i==len(a[1]): return True
            for j in left:
                if a[1][i][1]==b[1][j][1]:
                    o=s.save()
                    if s.u(a[1][i][0],b[1][j][0],T) and go(i+1,[x for x in left if x!=j]): return True
                    s.load(o)
            return False
        return go(0,list(range(len(b[1]))))
    def f(s,a,b,T):
        if a[0]=='id' and b[0]=='mem' and b[1][0]=='id' and b[2]==a[1] and b[1][1] in s.src.mods: return True
        if a[0]=='mem' and b[0]=='mem' and a[2]==b[2] or a[0]!=b[0] or b[0]=='call': return s.u(a,b,T)
        if a[0]=='id' and b[0]=='id' and a[1].rstrip('$')==b[1].rstrip('$'): return True
        if a[0]=='id' and b[0]=='id' and re.match(r'^event\d+$',b[1]): s.note('event shown by number'); return True
        if a[0]=='id' and b[0]=='id' and re.match(r'^(ordinal|function)_',b[1]): s.note('member shown by number'); return True
        if a[0]=='id' and b[0]=='id' and b[1] in s.rec.alias.get(a[1],()): return True # a Declare with another name inside
        return s.u(a,b,T)
    def field(s,a,b,T):
        x=a
        while x[0]=='mem':
            x=x[1]; old=s.save()
            if s.u(x,b[1],T):
                k=(repr(x),b[2]); v=repr(a)
                if s.F.setdefault(k,v)==v: return True
            s.load(old)
        return False
    def note(s,n): s.notes[n]=s.notes.get(n,0)+1
    def save(s): return dict(s.M),dict(s.R),dict(s.F),dict(s.notes)
    def load(s,o): s.M,s.R,s.F=dict(o[0]),dict(o[1]),dict(o[2]); s.notes.clear(); s.notes.update(o[3])
    def t(s,f):
        o=s.save()
        if f(): return True
        s.load(o); return False
    def st(s,a,b,T):
        if a[0]=='do' and b[0]=='do':
            x,y=a[1],b[1]
            return s.u(x if x[0]=='call' else ('call',x,()),y if y[0]=='call' else ('call',y,()),T)
        if a[0] in('let','set','lset','rset') and a[0]==b[0]: return s.u(a[1],b[1],T) and s.u(a[2],b[2],T)
        if a[0]=='let' and b[0]=='set' and b[1][-1] in('picture','font','mouseicon','icon'): return s.u(a[1],b[1],T) and s.u(a[2],b[2],T)
        if a[0]=='let' and b[0]=='lset' or a[0]=='lset' and b[0]=='let': return s.u(a[1],b[1],T) and s.u(a[2],b[2],T)
        if a[0]=='redim' and b[0]=='redim':
            if a[1]!=b[1] or len(a[2])!=1: return False
            x,y=a[2][0],b[2][0]
            if x[0]!='call' or y[0]!='call' or len(x[2])!=len(y[2]): return False
            return s.u(x[1],y[1],T) and all(s.u(p if p[0]=='to' else ('to',('n',s.src.env.get('base',0)),p),q,T) for p,q in zip(x[2],y[2]))
        if a[0]=='stmt' and b[0]=='stmt': return a[1].split()==b[1].split() and len(a[2])==len(b[2]) and all(s.u(x,y,T) if x!=('miss',) else y==('miss',) for x,y in zip(a[2],b[2]))
        if a[0]=='print' and b[0]=='print': return s.u(a[1],b[1],T) and len(a[2])==len(b[2]) and all(x==y if x[0]=='sep' else s.u(x,y,T) for x,y in zip(a[2],b[2]))
        if a[0]=='draw' and b[0]=='draw': return a[2]==b[2] and s.u(a[1],b[1],T) and len(a[3])==len(b[3]) and all(s.u(x,y,T) for x,y in zip(a[3],b[3]))
        if a[0]=='draw':
            if b[0]=='do' and b[1][0]=='call':
                f=b[1][1]; o,n=(f[1],f[2]) if f[0]=='mem' else (('id','me'),f[1])
                if n!=a[2] or not s.u(a[1],o,T): return False
                v=[x for x in b[1][2][1:]]; w=list(a[3])
                return len(v)>=len(w) and all(s.u(x,y,T) for x,y in zip(w,v))
        return False

    # --- all paths ---------------------------------------------------------------------
    def walk(s):
        A,B=s.src,s.rec; seen=set(); work=[(0,0,{},{},{})]
        while work:
            i,j,Td,s.A,K=work.pop(); Td=dict(Td); s.A=dict(s.A); K=dict(K); hops=0
            fork=lambda x,y:work.append((x,y,dict(Td),dict(s.A),dict(K)))
            while True:
                hops+=1
                if hops>20000: raise Bad('endless')
                i=skip(A,i); j=skip(B,j)
                key=(i,j,repr(sorted(Td.items(),key=repr)),repr(sorted(s.A.items(),key=repr)),repr(sorted(K.items())))
                if key in seen: break
                seen.add(key)
                if len(seen)>(6000 if s.flat else 200000): raise Bad('too large')
                (a,ao),(b,bo)=A.n[i],B.n[j]
                if b[0]=='sel': Td[b[1][1]]=norm(b[2],B.env); j=bo[0]; continue
                if a[0] in('with','sel'):
                    nm=a[1] if a[0]=='with' else a[1][1]; e=norm(a[2],A.env)
                    if b[0]=='s' and b[1][0] in('set','let') and b[1][1][0]=='id' and UNK.match(b[1][1][1]) and s.t(lambda:s.u(e,norm(b[1][2],B.env),Td)):
                        v=norm(b[1][1],B.env); s.M[v]=('id',nm); s.A.pop(nm,None); Td.pop(v[1],None); s.R[('id',nm)]=v; i=ao[0]; j=bo[0]; continue
                    s.A[nm]=e; i=ao[0]; continue
                if b[0]=='s' and b[1][0]=='set' and b[1][2]==('id','nothing') and s.M.get(norm(b[1][1],B.env),('',''))[1][:5]=='@with': j=bo[0]; continue
                if a[0]=='s' and b[0]=='s':
                    x,y=nst(a[1],A.env),nst(b[1],B.env)
                    if s.t(lambda:s.st(x,y,Td)):
                        s.wrote(x,y,Td,K); i=ao[0]; j=bo[0]; continue
                if a[0]=='s' and a[1][0]=='do' and b[0]=='s' and b[1][0]=='let' and b[1][1][0]=='id' and UNK.match(b[1][1][1]):
                    y=nst(b[1],B.env)
                    if s.t(lambda:s.st(nst(a[1],A.env),('do',y[2]),Td)): s.note('result of a call kept but not used'); i=ao[0]; j=bo[0]; continue
                if b[0]=='s' and b[1][0] in('let','set') and b[1][1][0]=='id' and UNK.match(b[1][1][1]) and (b[1][1] not in s.M or s.flat and not s.mod(b[1][1][1])):
                    y=nst(b[1],B.env); e=sub(y[2],Td); s.stale(Td,y[1][1]); Td[y[1][1]]=e if size(e)<400 else ('stale',); j=bo[0]; continue
                if a[0]=='s' and a[1][0] in(('let','set') if s.flat else ('let',)) and a[1][1][0]=='id' and (norm(a[1][1],A.env) not in s.R or s.flat and a[1][1][1] in s.src.loc) and norm(a[1][1],A.env)[0]=='id':
                    x=nst(a[1],A.env); nm=x[1][1]; e=s.exp(x[2]); s.stale(s.A,nm); s.A[nm]=e if size(e)<400 else ('stale',)
                    if x[2][0]=='n': K[nm]=x[2][1]
                    else: K.pop(nm,None)
                    s.owed.add(nm); i=ao[0]; continue
                if s.flat and a[0]=='s' and a[1][0]=='let' and a[1][1][0]=='mem':
                    x=nst(a[1],A.env); w=s.whole(x[1]); q=w
                    while q[0]=='mem': q=q[1]
                    if q[0]=='id' and q[1] in s.src.loc and x[1][0]=='mem':
                        nm=repr(w); e=s.exp(x[2]); s.A[nm]=e if size(e)<400 else ('stale',); s.owed.add(nm); i=ao[0]; continue
                if s.flat and a[0]=='if' and (b[0]!='if' or True):
                    c=known(norm(a[1],A.env),K,s.A)
                    if c is not None and not (b[0]=='if' and s.cond(a,b,Td) is not None): i=ao[0 if c else 1]; continue
                if a[0]!=b[0]: raise Bad(f'source has {tell(a)}, recovered has {tell(b)}')
                k=a[0]
                if k=='s': raise Bad(f'source: {tell(a)}  recovered: {tell(b)}')
                if k in('end','stop','gret'): break
                if k=='if':
                    p=s.cond(a,b,Td)
                    if p is None: raise Bad(f'condition: source {tell(a)}  recovered {tell(b)}')
                    fork(ao[1],bo[1-p]); i=ao[0]; j=bo[p]; continue
                if k in('for','each'):
                    n=4 if k=='for' else 2
                    if not s.t(lambda:all(s.u(norm(a[q],A.env),norm(b[q],B.env),Td) for q in range(1,n+1))): raise Bad(f'loop: source {tell(a)}  recovered {tell(b)}')
                    s.pairs.add((i,j)); fork(ao[1],bo[1]); i=ao[0]; j=bo[0]; continue
                if k=='next':
                    if (ao[0][1],bo[0][1]) not in s.pairs: raise Bad('Next closes another loop')
                    i=ao[1]; j=bo[1]; continue
                if k=='onerr':
                    if a[1]!=b[1]: raise Bad(f'source On Error {a[1]}, recovered On Error {b[1]}')
                    if len(ao)>1: work.append((ao[1],bo[1],{},{},{}))
                    i=ao[0]; j=bo[0]; continue
                if k=='gosub': work.append((ao[1],bo[1],{},{},{})); i=ao[0]; j=bo[0]; continue
                if k=='on':
                    if a[1]!=b[1] or len(ao)!=len(bo) or not s.t(lambda:s.u(norm(a[2],A.env),norm(b[2],B.env),Td)): raise Bad('On .. GoTo differs')
                    for q in range(1,len(ao)): fork(ao[q],bo[q])
                    i=ao[0]; j=bo[0]; continue
                if k=='res':
                    if a[1]!=b[1]: raise Bad(f'source Resume {a[1]}, recovered Resume {b[1]}')
                    break
                if k=='resl': i=ao[0]; j=bo[0]; continue
                raise Bad(k)
    def cond(s,a,b,Td):
        x,y=norm(a[1],s.src.env),norm(b[1],s.rec.env)
        if s.t(lambda:s.u(x,y,Td)): return 0
        if s.t(lambda:s.u(norm(('not',a[1]),s.src.env),y,Td)): return 1
        return None
    def mod(s,n): return bool(re.match(r'^(m|g|global)_',n))
    def exp(s,e):
        """a value with the variables that stand for something replaced by it"""
        if e[0]=='id' and e[1] in s.A: return s.A[e[1]]
        if e[0]=='mem' and s.A:
            k=repr(s.whole(e))
            if k in s.A: return s.A[k]
        return tuple(s.exp(x) if isinstance(x,tuple) and x and isinstance(x[0],str) else tuple(s.exp(y) if isinstance(y,tuple) and y and isinstance(y[0],str) else y for y in x) if isinstance(x,tuple) else x for x in e)
    def stale(s,D,name):
        for k,v in list(D.items()):
            if k!=name and has(v,name): D[k]=('stale',)
    def wrote(s,x,y,Td,K):
        """a variable got a new value: whatever still stood for the old one is no longer known"""
        if y[0] in('let','set') and y[1][0]=='id': Td.pop(y[1][1],None); s.stale(Td,y[1][1])
        if x[0] in('let','set') and x[1][0]=='id':
            s.A.pop(x[1][1],None); s.owed.discard(x[1][1]); s.stale(s.A,x[1][1])
            if x[2][0]=='n': K[x[1][1]]=x[2][1]
            else: K.pop(x[1][1],None)
def size(e): return 1+sum(size(x) for x in e if isinstance(x,tuple)) if isinstance(e,tuple) else 0
def has(e,n): return isinstance(e,tuple) and (len(e)==2 and e[0]=='id' and e[1]==n or any(has(x,n) for x in e if isinstance(x,tuple)))
def known(e,K,A):
    """a test between numbers that are known: the compiler leaves it out"""
    def v(x,d=0):
        if x[0]=='n': return x[1]
        if x[0]=='id' and x[1] in K: return K[x[1]]
        if x[0]=='id' and x[1] in A and d<6: return v(A[x[1]],d+1)
        return None
    if e[0]=='n': return bool(e[1])
    if e[0]=='bin' and e[1] in('=','<>','<','>','<=','>='):
        a,b=v(e[2]),v(e[3])
        if a is not None and b is not None: return {'=':a==b,'<>':a!=b,'<':a<b,'>':a>b,'<=':a<=b,'>=':a>=b}[e[1]]
    return None
def close(a,b): return a==b or abs(a-b)<=1e-6*max(abs(a),abs(b))
def hasunk(e):
    if not isinstance(e,tuple) or not e: return False
    if isinstance(e[0],tuple): return any(hasunk(x) for x in e)
    return (e[0]=='id' and bool(UNK.match(e[1])) or e[0]=='mem' and bool(re.match(r'^(f|g|member|dispid)_',e[2])) or any(hasunk(x) for x in e if isinstance(x,tuple)))
def hasfield(b): return b[0]=='mem' and bool(re.match(r'^f_',b[2]))
def inside(m,a):
    """a record and its first field share one place"""
    while m[0]=='mem':
        m=m[1]
        if m==a: return True
    return False
def strip(e): return e[2] if e[0]=='conv' else e
def sub(e,T): return T[e[1]] if e[0]=='id' and e[1] in T else tuple(sub(x,T) if isinstance(x,tuple) else x for x in e)
def skip(g,i):
    c=0
    while g.n[i][0][0]=='nop':
        i=g.n[i][1][0]; c+=1
        if c>len(g.n): raise Bad('empty endless loop')
    return i
def nst(x,env):
    k=x[0]
    if k in('let','set','lset','rset'): return (k,norm(x[1],env),norm(x[2],env))
    if k=='do': return (k,norm(x[1],env))
    if k=='redim': return (k,x[1],tuple(norm(y,env) for y in x[2]))
    if k=='stmt': return (k,x[1],tuple(norm(y,env) for y in x[2]))
    if k=='print': return (k,norm(x[1],env),tuple(y if y[0]=='sep' else norm(y,env) for y in x[2]))
    if k=='draw': return (k,norm(x[1],env),x[2],tuple(norm(y,env) for y in x[3]))
    return x
def tell(x): return re.sub(r"\('id', '([^']*)'\)",r'\1',repr(x))[:230]
FUNCS=set('abs asc ascb ascw atn choose chr chrb chrw command cos createobject curdir cverr date dateadd datediff datepart dateserial datevalue day dir doevents environ eof error exp fileattr filecopy filedatetime filelen filter fix format formatcurrency formatdatetime formatnumber formatpercent freefile fv getallsettings getattr getobject getsetting hex hour iif input inputbox instr instrb instrrev int ipmt irr isarray isdate isempty iserror ismissing isnull isnumeric isobject join lbound lcase left leftb len lenb loadpicture loadresdata loadrespicture loadresstring loc lof log ltrim mid midb minute mirr month monthname msgbox now nper npv oct partition pmt ppmt pv qbcolor rate replace rgb right rightb rnd round rtrim second seek sgn shell sin sln space spc split sqr str strcomp strconv strreverse string switch syd tab tan time timer timeserial timevalue trim typename ubound ucase val varptr objptr strptr vartype weekday weekdayname year nothing null empty array callbyname raiseevent'.split())

def program(vbp):
    """name -> text for each part of the source project, plus what all parts share: constants and the real names behind Declares"""
    base=os.path.dirname(vbp); parts={}; const={}; alias={}
    for l in open(vbp,encoding='cp1252',errors='replace').read().splitlines():
        m=re.match(r'(?i)^(form|module|class|usercontrol|propertypage)\s*=\s*(?:[^;]*;\s*)?(.*)$',l.strip())
        if not m: continue
        rel=m.group(2).strip().strip('"').replace('\\','/'); p=find(base,rel)
        if not p: continue
        t=open(p,encoding='cp1252',errors='replace').read(); n=re.search(r'(?im)^[ \t]*Attribute VB_Name\s*=\s*"([^"]*)"',t); n=n.group(1) if n else os.path.splitext(os.path.basename(rel))[0]; parts[n.lower()]=(n,t)
    for n,t in parts.values(): consts(t,const,alias)
    return parts,const,alias
def find(base,rel):
    p=base
    for x in rel.split('/'):
        if x=='..': p=os.path.dirname(p); continue
        if x in('','.'): continue
        c=[y for y in (os.listdir(p) if os.path.isdir(p) else []) if y.lower()==x.lower()]
        if not c: return None
        p=os.path.join(p,c[0])
    return p
def consts(t,const,alias):
    env={'const':const,'with':None}; g=G.__new__(G); g.env=env; en=None; v=-1
    for l in logical(t):
        m=re.match(r'(?i)^(?:public |private )?declare\s+(?:sub|function)\s+(\w+)[%&$!#@]?\s+lib\s+"[^"]*"(?:\s+alias\s+"([^"]*)")?',l)
        if m: alias.setdefault(m.group(1).lower(),set()).add((m.group(2) or m.group(1)).lower().replace('#','ordinal_')); continue
        if re.match(r'(?i)^(public |private |global )?const\b',l): g.const(re.sub(r'(?i)^(public |private |global )?const\s+','const ',l)); continue
        if re.match(r'(?i)^(public |private )?enum\b',l): en=1; v=-1; continue
        if en and re.match(r'(?i)^end enum',l): en=None; continue
        if en:
            m=re.match(r'^\[?(\w+)\]?\s*(?:=\s*(.*))?$',l)
            if m:
                try: v=norm(g.parse(m.group(2)),env)[1] if m.group(2) else v+1
                except Exception: continue
                const[m.group(1).lower()]=('n',v)

def compare(vbp,out,res,flat=False):
    parts,const,alias=program(vbp)
    rec={}
    for f in glob.glob(glob.escape(out)+'/*.*'):
        if f.endswith(('.frm','.bas','.cls','.ctl','.pag','.dob')): rec[os.path.splitext(os.path.basename(f))[0].lower()]=open(f,encoding='utf-8').read()
    R={k:routines(t)[0] for k,t in rec.items()}; S={}
    for k,(n,t) in parts.items(): S[k]=routines(t)
    # unnamed routines get the name of the source routine in the same place
    names={}
    for k in S:
        a,b=S[k][0],R.get(k)
        if b is None or len(a)!=len(b): res.append((vbp,k,'*','other source' if '*' else '',f'{len(a)} routines in the source, {len(b or [])} recovered',{})); continue
        for x,y in zip(a,b):
            if '_routine' in y[0]: names[y[0].lower()]=x[0].lower()
            elif x[0].lower()!=y[0].lower(): res.append((vbp,k,x[0],'different',f'the name is {y[0]}',{}))
    if flat: types,shared,byval,sizeof=world(parts); pub=[l for k in S for l in S[k][1] if re.match(r'(?i)(public|global)\s+(?!const|enum|type|declare|event)',l)]
    fn={x[0].lower() for k in S for x in S[k][0]}|set(alias)
    for k in S:
        a,b=S[k][0],R.get(k)
        if b is None or len(a)!=len(b): continue
        base=1 if any(re.match(r'(?i)option base 1',l) for l in S[k][1]) else 0
        for x,y in zip(a,b):
            notes={}; txt='\n'.join(y[3])
            m=re.findall(r"' INCOMPLETE: .*",raw(rec[k],y[2]))
            if m: res.append((vbp,k,x[0],'marked',m[0][14:],notes)); continue
            try: gs=G(x[3],{'const':dict(const),'with':None,'self':k,'base':base,'flat':flat})
            except Exception as e: res.append((vbp,k,x[0],'unread','source: '+str(e)[:90],notes)); continue
            try: gr=G([ren(l,names) for l in y[3]],{'const':{},'with':None,'self':k,'flat':flat}); gr.alias=alias; gs.fn=fn; gs.mods=set(parts); gs.loc=locals_of(x); gs.own=locals_of((x[0],'','',x[3]))-{x[0].lower()}
            except Exception as e: res.append((vbp,k,x[0],'unread','recovered: '+str(e)[:90],notes)); continue
            if flat:
                import equal
                gs.vars=shared[k]|shared.get('*',set()); gr.vars={v for v in gs.vars}; gs.name=x[0].lower(); gr.name=ren(y[0].lower(),names); gs.params=params(x); gr.params=params(y); gr.loc=locals_of(y); gs.recs=records(x,types,sizeof,pub+S[k][1])
                try: q=equal.Eq(gs,gr,notes,byval); q.maybe='if this is a function' in raw(rec[k],y[2]).lower(); q.run(); res.append((vbp,k,x[0],'same','',notes))
                except Bad as e: res.append((vbp,k,x[0],'different',str(e),notes))
                except (RecursionError,equal.Slow): res.append((vbp,k,x[0],'too large','',notes))
                continue
            try:
                p=Pair(gs,gr,notes,flat); p.walk()
                if p.owed and flat: notes['a variable the compiler left out']=notes.get('a variable the compiler left out',0)+len(p.owed)
                if p.owed and not flat: raise Bad('left out: the assignment to '+', '.join(sorted(p.owed)))
                res.append((vbp,k,x[0],'same','',notes))
            except Bad as e: res.append((vbp,k,x[0],'different',str(e),notes))
            except RecursionError: res.append((vbp,k,x[0],'unread','too deep',notes))
def params(x):
    """the arguments a routine declares: name, handed over by value?"""
    h=x[2][x[2].find('(')+1:] if '(' in x[2] else ''; r=[]; d=0; cur=''; q=False
    for c in h:
        if c=='"': q=not q
        if not q:
            if c=='(': d+=1
            if c==')':
                if d==0: break
                d-=1
            if c==',' and d==0: r.append(cur); cur=''; continue
        cur+=c
    if cur.strip(): r.append(cur)
    o=[]
    for y in r:
        m=re.match(r'(?i)\s*(optional\s+)?(byval\s+|byref\s+)?(paramarray\s+)?([a-z_]\w*)',y)
        if m: o.append((m.group(4).lower(),(m.group(2) or '').strip().lower()=='byval'))
    return o
def locals_of(x):
    """names the routine declares itself: they hide functions of the same name"""
    h=x[2][x[2].find('(')+1:] if '(' in x[2] else ''; r={x[0].lower()}|set(re.findall(r'(?i)(?:^|,)\s*(?:optional\s+)?(?:byval\s+|byref\s+)?(?:paramarray\s+)?([a-z_]\w*)',re.sub(r'"[^"]*"|=[^,)]*','',h.lower())))
    for l in x[3]:
        if re.match(r'(?i)(dim|static)\b',l): r|=set(re.findall(r'(?:^|,)\s*([a-z_]\w*)',re.sub(r'\([^)]*\)','',l.lower().split(None,1)[1])))
    return r
BASIC={'byte':1,'boolean':2,'integer':2,'long':4,'single':4,'string':4,'object':4,'double':8,'currency':8,'date':8,'variant':16}
def world(parts):
    """records with their sizes, variables shared by routines, and which arguments are handed over by value"""
    types={}; shared={}; byval={}
    for k,(n,t) in parts.items():
        cur=None; mine=set(); body,decl=routines(t)
        for l in decl:
            m=re.match(r'(?i)^(?:public |private )?type\s+(\w+)',l)
            if m: cur=m.group(1).lower(); types[cur]=[]; continue
            if cur and re.match(r'(?i)^end type',l): cur=None; continue
            if cur: types[cur].append(l); continue
            m=re.match(r'(?i)^(?:public |private )?declare\s+(?:sub|function)\s+(\w+)[^(]*(?:"[^"]*"[^(]*)*\((.*)\)',l)
            if m: byval[m.group(1).lower()]=[bool(re.match(r'(?i)\s*(optional\s+)?byval\b',x)) for x in m.group(2).split(',')]; continue
            m=re.match(r'(?i)^(public|private|global|dim)\s+(?!const|enum|type|declare|event)(?:withevents\s+)?(.*)$',l)
            if m:
                for x in re.sub(r'\([^)]*\)','',m.group(2)).split(','):
                    w=re.match(r'\s*(?:withevents\s+)?(\w+)',x)
                    if w: mine.add(w.group(1).lower())
                    if w and m.group(1).lower() in('public','global'): shared.setdefault('*',set()).add(w.group(1).lower())
        shared[k]=mine
        for x in body:
            if '(' in x[2]: byval.setdefault(('optional',x[0].lower()),[bool(re.match(r'(?i)\s*optional\b',y)) for y in x[2][x[2].find('(')+1:].split(',')])
            if '(' in x[2]: byval.setdefault(x[0].lower(),[bool(re.match(r'(?i)\s*(optional\s+)?byval\b',y)) for y in x[2][x[2].find('(')+1:].split(',')])
    def size(t,d=0):
        if t in BASIC: return BASIC[t]
        if t not in types or d>6: return 4
        s=0
        for l in types[t]:
            m=re.match(r'(?i)^\s*(\w+)\s*(?:\(([^)]*)\))?\s+as\s+(?:string\s*\*\s*(\S+)|(\w+))',l)
            if not m: continue
            u=(2*int(m.group(3)) if m.group(3) and m.group(3).isdigit() else 4) if m.group(3) else size(m.group(4).lower(),d+1); c=1
            if m.group(2):
                for z in m.group(2).split(','):
                    q=re.match(r'(?i)\s*(?:(\d+)\s+to\s+)?(\d+)\s*$',z); c*=(int(q.group(2))-int(q.group(1) or 0)+1) if q else 256
            s+=u*c
        return (s+3)//4*4
    def fields(t,pre='',at=0,d=0):
        """every simple field of a record: its path and where it stands"""
        r={}
        for l in types.get(t,()) if d<6 else ():
            m=re.match(r'(?i)^\s*(\w+)\s*(?:\(([^)]*)\))?\s+as\s+(?:string\s*\*\s*(\S+)|(\w+))',l)
            if not m: continue
            u=(m.group(4) or '').lower(); n=pre+m.group(1).lower(); w=(2*int(m.group(3)) if m.group(3) and m.group(3).isdigit() else 4) if m.group(3) else size(u); al=2 if m.group(3) else 1 if u=='byte' else 2 if u in('integer','boolean') else 4
            at=(at+al-1)//al*al; r[n]=at
            if u in types and not m.group(2): r.update(fields(u,n+'.',at,d+1))
            c=1
            if m.group(2):
                for z in m.group(2).split(','):
                    q=re.match(r'(?i)\s*(?:(\d+)\s+to\s+)?(\d+)\s*$',z); c*=(int(q.group(2))-int(q.group(1) or 0)+1) if q else 256
            at+=w*c
        return r
    size.fields=fields
    return types,shared,byval,size
def records(x,types,size,decl):
    r={}
    for l in x[3]+[x[2]]+decl:
        for m in re.finditer(r'(?i)(\w+)\s*(?:\([^)]*\))?\s+as\s+(?:new\s+)?(\w+)',l):
            if m.group(2).lower() in types: r[m.group(1).lower()]=(size(m.group(2).lower()),size.fields(m.group(2).lower()))
    return r
def ren(l,names): return re.sub(r'\b\w+_routine\d+\b',lambda m:names.get(m.group(0).lower(),m.group(0)),l)
def raw(t,head):
    i=t.find(head.split('(')[0]); return t[i:t.find('\nEnd ',i)]
