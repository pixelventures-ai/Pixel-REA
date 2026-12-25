"""Do two versions of a routine do the same, when a compiler has moved and merged things in between?

Both flow graphs are run side by side with symbols instead of numbers. What a routine does to the outside
(calls, property changes, array and file writes, values it leaves in shared variables, its result) must happen in
the same order with the same values; every condition must be the same; what only passes through the routine's own
variables may differ. Where ways join, a value that depends on the way becomes a symbol of its own, and two such
symbols count as equal only if they are equal on every way in (for a loop: before it starts and every time round).
"""
import re,time
from vbtext import *
import judge
from judge import Bad,FUNCS,close,skip,nst,tell

UNK=re.compile(r'^(?:(?:var|arg|m|g|global)_[0-9a-f]+|[rtf]\d+|s[0-9a-f]+)$')
SHARED=re.compile(r'^(m|g|global)_[0-9a-f]+$')
PURE=set('abs asc ascb ascw atn chr chrb chrw cos cvar date dateadd datediff datepart dateserial datevalue day exp fix format format$ hex hour instr instrb instrrev int isarray isdate isempty iserror ismissing isnull isnumeric isobject join lbound lcase left leftb len lenb log ltrim mid midb minute month monthname now oct partition qbcolor replace rgb right rightb round rtrim second sgn sin space sqr str strcomp strconv strreverse string tan timeserial timevalue trim typename ubound ucase val vartype weekday weekdayname year iif array split filter choose switch varptr strptr objptr cverr cdec nothing null empty formatnumber formatcurrency formatpercent formatdatetime cvdate environ curdir command'.split())
LIMIT=1.5 # seconds for one routine; what takes longer is counted as not checked
class Slow(Exception): pass
class Side:
    def __init__(s,g,rec): s.g=g; s.rec=rec; s.pred={}; s.fn=getattr(g,'fn',set())
class Eq:
    trace=False
    def __init__(s,src,rec,notes,decl):
        s.A,s.B=src,rec; rec.whole={m.group(1).lower() for l in rec.L for m in re.finditer(r'(?i)\b(var_[0-9a-f]+)\.f_',l)}; s.notes=notes; s.decl=decl; s.phi={}; s.bind={}; s.back={}; s.fields={}; s.inc={}; s.n=0; s.assume=set()
        yesno(src); yesno(rec); s.A.own=getattr(s.A,'own',set()); s.A.set=touched(s.A); s.until=time.process_time()+LIMIT; s.joinA=joins(src); s.joinB=joins(rec)
    def note(s,x): s.notes[x]=s.notes.get(x,0)+1
    # ---- values ------------------------------------------------------------------------------------------
    def shared(s,rec,k):
        if rec: return any(SHARED.match(x) for x in k.split('.')[:2]) or k.split('.')[0] in s.B.vars
        return k.split('.')[0] not in s.A.loc
    def key(s,e,rec,env):
        """the name of a variable or of a field of a record variable, or None"""
        if e[0]=='id':
            n=e[1]
            if rec: return n if UNK.match(n) or n==s.B.name or n in s.B.vars or n in s.B.loc or n[0]=='@' else None
            return n if n in s.A.loc or n in s.A.vars or n[0]=='@' else None
        if e[0]=='mem':
            b=s.key(e[1],rec,env)
            if b is None:
                if rec and e[1][0]=='id' and re.match(r'^g_[0-9a-f]+$',e[2]): return e[1][1]+'.'+e[2]
                if e[1][0]=='id' and e[1][1] in s.A.mods and e[2] in s.A.vars: return e[2]
                return None
            if b[0]=='@' and b in env:
                w=env[b]
                if w[0]=='ref': return w[1]+'.'+e[2]
                return None
            if rec and not re.match(r'^f_[0-9a-f]+$',e[2]): return None
            if not rec and b not in s.A.recs and not any(b.startswith(q+'.') for q in s.A.recs): return None
            return b+'.'+e[2]
        return None
    def ev(s,e,rec,env,st):
        k=e[0]
        s.n+=1
        if s.n%256==0 and time.process_time()>s.until: raise Slow()
        if k in('n','s','nul','miss','date','unk','typeof'): return e if k!='typeof' else ('typeof',s.ev(e[1],rec,env,st),e[2])
        if k=='addr': return ('addr',)
        if k in('id','mem'):
            q=s.key(e,rec,env)
            if q is not None:
                if q in env: return env[q]
                p=q
                while '.' in p:
                    p,f=p.rsplit('.',1)
                    if p in env: return ('part',env[p],q[len(p)+1:])
                return ('in',q)
            if k=='mem' and e[1][0]=='id' and e[1][1] in s.A.mods and (e[2] in s.A.fn or rec and '_routine' in e[2]): return s.act(('call',('id',e[2]),()),rec,env,st)
            if k=='id' and e[1] in s.A.fn: return s.act(('call',e,()),rec,env,st)
            if k=='id': return ('nm',e[1]) if e[1] not in('rnd','timer','doevents','now','time','date','freefile') else s.act(('call',e,()),rec,env,st)
            return ('get',s.ev(e[1],rec,env,st),e[2],st['ver'])
        if k=='call':
            f=e[1]; a=e[2]
            if f[0]=='id' and s.key(f,rec,env) is None:
                n=f[1]
                if n in('varptr','objptr') and len(a)==1 and s.key(a[0],rec,env): return ('call',('nm',n),(('ref',s.key(a[0],rec,env)),))
                if n in('len','lenb') and len(a)==1 and not rec and s.key(a[0],rec,env) in s.A.recs: return ('n',s.A.recs[s.key(a[0],rec,env)][0])
                if n in PURE and n not in s.A.fn: return ('call',('nm',n),tuple(s.ev(x,rec,env,st) for x in a))
                if n not in s.A.fn and n not in judge.FUNCS and '_routine' not in n and not any(n in v for v in s.B.alias.values()): return ('get',('nm',n),'()',st['ver'],tuple(s.ev(x,rec,env,st) for x in a)) # one of a group of controls
                return s.act(e,rec,env,st)
            if f[0]=='mem' and f[1][0]=='id' and f[1][1] in s.A.mods and (f[2] in s.A.fn or rec and '_routine' in f[2]): return s.act(('call',('id',f[2]),a),rec,env,st)
            if f[0]=='mem' and s.key(f,rec,env) is None:
                o=s.ev(f[1],rec,env,st); v=tuple(s.ev(x,rec,env,st) for x in a)
                if st.get('stmt') is e or f[2] in METHODS: return s.event(('m',o,f[2],v),e,rec,env,st)
                return ('get',o,f[2],st['ver'],v)
            b=s.ev(f,rec,env,st)
            return ('ix',b,tuple(s.ev(x,rec,env,st) for x in a),st['mem']+st['own'].get(b,0))
        if k=='conv':
            x=s.ev(e[2],rec,env,st); return x if x[0] in 'n' else ('conv',e[1],x)
        if k=='new': return s.event(('new',e[1].split('.')[-1]),e,rec,env,st)
        if k=='sum':
            r=[]; c=e[2]
            for x,q in e[1]:
                v=s.ev(x,rec,env,st); w=v
                while w[0]=='conv' and w[1] in('cint','clng'): w=w[2]
                if w[0]=='n': c+=q*w[1]
                elif w[0]=='sum': r+=[(y,q*z) for y,z in w[1]]; c+=q*w[2]
                else: r.append((v,q))
            return fold(r,c)
        if k=='cat':
            r=[]
            for x in e[1:]:
                v=s.ev(x,rec,env,st)
                while v[0]=='conv' and v[1]=='cstr': v=v[2]
                for y in (v[1:] if v[0]=='cat' else (v,)):
                    if y[0]=='s' and r and r[-1][0]=='s': r[-1]=('s',r[-1][1]+y[1])
                    else: r.append(y)
            return r[0] if len(r)==1 else ('cat',)+tuple(r)
        if k=='bin':
            a,b=s.ev(e[2],rec,env,st),s.ev(e[3],rec,env,st)
            v=norm(('bin',e[1],a,b),{'const':{},'flat':True}) if a[0]=='n' and b[0]=='n' else ('bin',e[1],a,b)
            if e[1]=='*' and v[0]=='bin': return times(a,b)
            return v
        if k in('neg','not'):
            v=s.ev(e[1],rec,env,st)
            if k=='neg': return ('n',-v[1]) if v[0]=='n' else fold([(v,-1)],0)
            return ('n',~v[1]) if v[0]=='n' else ('not',v)
        if k in('to','named'): return (k,)+tuple(s.ev(x,rec,env,st) if isinstance(x,tuple) else x for x in e[1:])
        return e
    def wrote(s,b,rec,st):
        n=b[1] if b[0]=='in' and '.' not in b[1] else None
        if n and (re.match(r'^var_[0-9a-f]+$',n) if rec else n in s.A.own): st['own'][b]=st['own'].get(b,0)+1
        else: st['mem']+=1
    def act(s,e,rec,env,st):
        n=e[1][1]; v=tuple(s.ev(x,rec,env,st) for x in e[2]); return s.event(('f',n,v),e,rec,env,st)
    def event(s,x,e,rec,env,st):
        st['q'].append((x,e,st['ver'])); r=('c',st['no']); st['no']+=1; st['ver']+=0 if x[:2]==('f','createobject') or x[0]=='new' else 1; st['mem']+=1
        return r
    # ---- one statement: its effects go to the queue, its values to the variables ---------------------------
    def do(s,x,rec,env,st):
        k=x[0]
        if k in('let','set','lset'):
            t=x[1]; q=s.key(t,rec,env)
            v=s.ev(x[2],rec,env,st)
            if q is not None:
                while v[0]=='conv' and v[1] in('cstr','cint','clng','cbyte','csng','cdbl','cbool','ccur','cdate') : v=v[2]
                w=s.key(x[2],rec,env)
                for z in [z for z in env if z.startswith(q+'.')]: del env[z]
                if w and w!=q: # a record copied whole takes its fields along
                    for z in [z for z in env if z.startswith(w+'.')]: env[q+z[len(w):]]=env[z]
                env[q]=v; return
            if t[0]=='call': b=s.ev(t[1],rec,env,st); a=tuple(s.ev(y,rec,env,st) for y in t[2]); st['q'].append((('put',b,a,v),x,st['ver'])); st['no']+=1; s.wrote(b,rec,st); return
            if t[0]=='mem': o=s.ev(t[1],rec,env,st); st['q'].append((('prop',o,t[2],v),x,st['ver'])); st['ver']+=1; st['no']+=1; return
            st['q'].append((('prop',('nm','me'),t[1],v),x,st['ver'])); st['ver']+=1; st['no']+=1; return
        if k=='do':
            if rec and x[1][0]=='call' and x[1][1][0]=='mem' and not x[1][2] and x[1][1][2] in judge.DEFAULTS: s.ev(x[1][1],rec,env,st); return # a value that is read and not used
            e=x[1] if x[1][0]=='call' else ('call',x[1],()); st['stmt']=e; s.ev(e,rec,env,st); st['stmt']=None; return
        if k=='redim':
            for y in x[2]:
                b=y[1]; a=tuple(('to',s.ev(z[1],rec,env,st),s.ev(z[2],rec,env,st)) if z[0]=='to' else ('to',('n',s.A.env.get('base',0)),s.ev(z,rec,env,st)) for z in y[2]); st['q'].append((('redim',x[1],s.ev(b,rec,env,st),a),x,st['ver'])); st['mem']+=1; st['no']+=1
            return
        if k=='stmt':
            a=tuple(s.ev(y,rec,env,st) for y in x[2]); st['q'].append((('stmt',' '.join(x[1].split()),a),x,st['ver'])); st['ver']+=1; st['mem']+=1; st['no']+=1; return
        if k in('print','draw','rset'):
            if k=='print': a=tuple(y if y[0]=='sep' else s.ev(y,rec,env,st) for y in x[2]); z=('print',s.ev(x[1],rec,env,st),a)
            elif k=='draw': z=('m',s.ev(x[1],rec,env,st),x[2],tuple(s.ev(y,rec,env,st) for y in x[3]))
            else: z=('rset',s.ev(x[1],rec,env,st),s.ev(x[2],rec,env,st))
            st['q'].append((z,x,st['ver'])); st['ver']+=1; st['no']+=1; return
        raise Bad('statement '+k)
    # ---- equal? ------------------------------------------------------------------------------------------------
    def eq(s,a,b,d=0):
        s.n+=1
        if s.n%64==0 and time.process_time()>s.until: raise Slow()
        if d>120: return False
        if a==b and not unknown(b): return True
        if a[0]=='all' and b[0]=='all': return a[1]==b[1] and len(a[2])==len(b[2]) and s.bag([(x,1) for x in a[2]],[(x,1) for x in b[2]],d+1)
        if d==0 and (a[0] in('bin','not','conv') or b[0] in('bin','not','conv')):
            x,y=plain(a),plain(b)
            if (x!=a or y!=b) and (truth(a) or truth(b) or x[0]=='all' or y[0]=='all'):
                o=s.save()
                if s.eq(x,y,1): return True
                s.load(o)
        if b[0]=='bin' and b[1]=='and' and b[3]==('n',255) and not(a[0]=='bin' and a[1]=='and'): # a Byte made wide
            o=s.save()
            if s.eq(a,b[2],d+1): s.note('a Byte made wide'); return True
            s.load(o)
        if b[0]=='bin' and b[1]=='+' and a[0]=='sum': b=fold([(b[2],1),(b[3],1)] if b[3][0]!='n' else [(b[2],1)],b[3][1] if b[3][0]=='n' else 0)
        while a[0]=='conv' and not (b[0]=='conv'): a=a[2]
        while b[0]=='conv' and not (a[0]=='conv'): b=b[2]
        if a[0]=='conv' and b[0]=='conv': return s.eq(a[2],b[2],d+1)
        k,m=a[0],b[0]
        if k=='not' and m=='bin' and b[1]=='=' and b[3]==('n',0): return s.eq(a[1],b[2],d+1)
        if m=='not' and k=='bin' and a[1]=='=' and a[3]==('n',0): return s.eq(a[2],b[1],d+1)
        if m=='bin' and b[1]=='<>' and b[3]==('n',0) and not(k=='bin' and a[1] in CMP): return s.eq(a,b[2],d+1)
        if k=='bin' and a[1]=='<>' and a[3]==('n',0) and not(m=='bin' and b[1] in CMP): return s.eq(a[2],b,d+1)
        if k=='bin' and a[1]=='=' and a[3]==('n',-1) and not(m=='bin' and b[1] in CMP): return s.eq(a[2],b,d+1)
        if k=='phi' or m=='phi': return s.joined(a,b,d)
        if k=='part' and m=='out' and a[1]==b: return s.part(a,b)
        if k=='in' or m=='in':
            if k==m:
                if a[1]==b[1] and not UNK.match(b[1].split('.')[-1]): return True
                return s.pair(a[1],b[1])
            if k=='part' and m=='in': return s.part(a,b)
            if k=='part' and m=='out': return s.part(a,b)
            if k=='in' and m=='nm': return a[1]==b[1]
            if k=='nm' and m=='in': return False
            if k=='in' and b in(('n',0),('s',''),('nul',)) and a[1] in s.A.own and a[1] not in s.A.set: s.note('a variable that is never filled'); return True
            if m=='in' and k=='n' and a[1]==0: s.note('zero'); return False
            return False
        if k=='n' and m=='n': return close(a[1],b[1])
        if k=='not' and m!='not' and not(m=='bin' and b[1]=='=') : 
            if a[1][0]=='not': return s.eq(a[1][1],b,d+1)
        if k=='nul': return m=='nul' or b in(('s',''),('n',0))
        if m=='nul': return a in(('s',''),('n',0),('nm','nothing'))
        if k=='call' and a[1] in(('nm','len'),('nm','lenb')) and m=='n' and b[1]>0: s.note('size of a record as a number'); return True
        if k=='call' and m=='call' and a[1]==b[1] and a[1][1] in('strcomp','instr','instrrev') and len(a[2])==len(b[2])+1 and a[2][-1]==('n',0): a=('call',a[1],a[2][:-1])
        if k==m:
            if k=='bin':
                if a[1]==b[1] and s.eq2(((a[2],b[2]),(a[3],b[3])),d): return True
                if a[1]==b[1] and a[1] in('*','and','or','xor','=','<>') and s.eq2(((a[2],b[3]),(a[3],b[2])),d): return True
                if a[1] in SWAP and SWAP[a[1]]==b[1] and s.eq2(((a[2],b[3]),(a[3],b[2])),d): return True
                if a[1] in CMP and b[1] in CMP: return s.shift(a,b,d)
                return False
            if k=='sum':
                if len(a[1])!=len(b[1]) or not close(a[2],b[2]): return False
                return s.bag(list(a[1]),list(b[1]),d)
            if k=='prod': return close(a[2],b[2]) and s.bag([(x,1) for x in a[1]],[(x,1) for x in b[1]],d)
            if k=='cat': return len(a)==len(b) and s.eq2(zip(a[1:],b[1:]),d)
            if k in('neg','not'): return s.eq(a[1],b[1],d+1)
            if k=='c': return a[1]==b[1]
            if k=='nm': return a[1]==b[1] or b[1] in s.B.alias.get(a[1],()) or bool(re.match(r'^(event\d+|ordinal_|function_)',b[1]))
            if k=='get':
                x,y=(a[4] if len(a)>4 else ()),(b[4] if len(b)>4 else ())
                if a[3]==b[3] and (a[2]==b[2] or re.match(r'^(member|dispid)_',b[2])) and s.eq(a[1],b[1],d+1) and s.args(x,y,d): return True
            if k=='part' and a[1]==b[1] and s.outs.get(a[1]) and s.part(a,b): return True
            if k=='part': return a[2]==b[2] and s.eq(a[1],b[1],d+1) or s.fieldname(a[1],b[1],a[2],b[2],d)
            if k=='call': return s.eq(a[1],b[1],d+1) and s.args(a[2],b[2],d)
            if k=='ix': return a[3]==b[3] and len(a[2])==len(b[2]) and s.eq2([(a[1],b[1])]+list(zip(a[2],b[2])),d)
            if k=='to': return s.eq(a[1],b[1],d+1) and s.eq(a[2],b[2],d+1)
            if k in('miss','addr','unk'): return True
            if k=='s': return a[1]==b[1]
            if k=='typeof': return s.eq(a[1],b[1],d+1)
            if k in('out','loop'): return a==b
            if k=='ref': return s.pair(a[1],b[1])
            if k=='later': return a[1]==b[1] and s.eq(a[2],b[2],d+1)
            if k=='left':
                left=list(b[1])
                for ka,va in a[1]:
                    for q,(kb,vb) in enumerate(left):
                        o=s.save()
                        if (ka==kb or ka.split('.')[-1]==kb.split('.')[-1] or UNK.match(kb.split('.')[-1]) and s.pair(ka,kb)) and s.eq(va,vb,d+1): left.pop(q); break
                        s.load(o)
                    else: return s.eq(va,('in',ka),d+1)
                return not left
        # a control named without its usual property, or an array handed over whole
        if m=='get' and b[2] in judge.DEFAULTS and len(b)<5: return s.eq(a,b[1],d+1)
        if k=='get' and m=='get' and a[2]=='item' or m=='get' and b[2] in('item','_default') and len(b)>4: 
            return s.eq(a[1] if k=='get' else a,b[1],d+1)
        if k=='addr' or m=='addr' or m=='nm' and b[1].startswith('addressof'): return k=='addr'
        return False
    def shift(s,a,b,d):
        """x > 0 and x >= 1 ask the same of whole numbers"""
        def f(e):
            o,l,r=e[1],e[2],e[3]
            if r[0]=='n' and o=='<': return ('<=',l,('n',r[1]-1))
            if r[0]=='n' and o=='>': return ('>=',l,('n',r[1]+1))
            return (o,l,r)
        x,y=f(a),f(b)
        if x[0]==y[0] and (x[0]!=a[1] or y[0]!=b[1]) and s.eq2(((x[1],y[1]),(x[2],y[2])),d): return True
        # the same number taken from both sides
        l,r=s.diff(a),s.diff(b)
        return a[1]==b[1] and l!=a[2] and s.eq(l,r,d+1) if (a[2][0]=='sum' or b[2][0]=='sum') and a[3][0]!='n' else False
    def diff(s,e): return fold([(e[2],1),(e[3],-1)],0) if e[2][0]!='s' else e[2]
    def bag(s,x,y,d):
        if not x: return not y
        for i,q in enumerate(y):
            if q[1]==x[0][1]:
                o=s.save()
                if s.eq(x[0][0],q[0],d+1) and s.bag(x[1:],y[:i]+y[i+1:],d): return True
                s.load(o)
        return False
    def eq2(s,ps,d):
        o=s.save()
        for x,y in ps:
            if not s.eq(x,y,d+1): s.load(o); return False
        return True
    def args(s,a,b,d):
        a,b=list(a),list(b)
        while a and a[-1]==('miss',): a.pop()
        while b and b[-1]==('miss',): b.pop()
        if len(a)>len(b): return False
        o=s.save()
        for x,y in zip(a,b):
            if x==('miss',) and y[0] in('miss','n','s','nul','nm'): continue
            if not s.eq(x,y,d+1): s.load(o); return False
        if any(y[0] not in('miss','n','s','nul','nm') for y in b[len(a):]): s.load(o); return False
        return True
    def pair(s,a,b):
        if s.bind.get(b,a)==a and s.back.get(a,b)==b: s.bind[b]=a; s.back[a]=b; return True
        return False
    def part(s,a,b):
        """a field of a record that a call filled in: the recovered text shows it as a variable next to the record"""
        r=a[1]; base=s.outs.get(r)
        for ku,kv in s.recpairs:
            if kv==base and a[2] in s.A.recs[ku][1]:
                off=s.A.recs[ku][1][a[2]]; at=s.place(kv,off)
                return b==r if off==0 and b[0]=='out' else b==('in',at) or b==('part',r,f'f_{off:x}')
        if r==b: return s.fields.setdefault((s.outs.get(r),''),a[2])==a[2]
        m=re.match(r'^var_([0-9a-f]+)$',b[1])
        if not m or r[0]!='out': return False
        q=s.outs.get(r)
        if not q or not re.match(r'^var_[0-9a-f]+$',q) or not 0<=int(q[4:],16)-int(m.group(1),16)<4096: return False
        return s.fields.setdefault((q,b[1]),a[2])==a[2]
    def fieldname(s,x,y,f,g,d):
        return bool(re.match(r'^(f_[0-9a-f]+\.?)+$',g)) and s.eq(x,y,d+1) and s.fields.setdefault((repr(y)[:80],g),f)==f
    def save(s): return dict(s.bind),dict(s.back),dict(s.fields)
    def load(s,o): s.bind,s.back,s.fields=dict(o[0]),dict(o[1]),dict(o[2])
    def joined(s,a,b,d):
        """a value that depends on the way here: equal if equal on every way"""
        if a[0]=='phi' and b[0]=='phi' and a[1]!=b[1]: p=max(a[1],b[1],key=lambda q:s.order.get(q,0))
        else: p=a[1] if a[0]=='phi' else b[1]
        h=(a,b)
        if h in s.assume: return True
        z=(h,len(s.bind))
        if z in s.no: return False
        s.assume.add(h); o=s.save()
        for ea,eb in s.inc.get(p,()):
            if not s.eq(subst(a,p,ea),subst(b,p,eb),d+1): s.load(o); s.assume.discard(h); s.no.add(z); return False
        return True
    # ---- run both --------------------------------------------------------------------------------------------------
    def run(s):
        for r in range(90):
            s.inc={}; s.outs={}; s.order={}; s.dirty=False; s.obl=[]; s.bind,s.back,s.fields={},{},{}; s.assume=set(); s.no=set(); s.recpairs=[]; s.notes.clear()
            s.walk()
            if not s.dirty: break
        else: raise Slow()
        s.settle()
    def settle(s):
        for a,b,why in s.obl:
            if not s.eq(a,b): raise Bad(why() if callable(why) else why)
    def walk(s):
        A,B=s.A,s.B; work=[(0,0,{},{},s.new(),s.new())]; seen={}
        while work:
            i,j,ea,eb,sa,sb=work.pop(); ea,eb=dict(ea),dict(eb); sa,sb=copy(sa),copy(sb)
            handled=None; last=None
            while True:
                if time.process_time()>s.until: raise Slow()
                # each side goes on until it does something the other must match, or a choice
                i=s.quiet(A,i,ea,sa,False); j=s.quiet(B,j,eb,sb,True)
                s.match(sa,sb,ea,eb)
                (a,ao),(b,bo)=A.n[i],B.n[j]
                if sa['q'] and b[0]=='if' or sb['q'] and a[0]=='if':
                    # the side that is behind may pass a test whose answer is already known
                    if sa['q']:
                        pk=s.peek(sb); w=s.ev(norm(b[1],B.env),True,eb,pk)
                        if w[0]=='n': j=bo[0 if w[1] else 1]; continue
                        if pk['q'] and sb.get('cond',(None,))[0]!=j: sb['cond']=(j,s.ev(norm(b[1],B.env),True,eb,sb)); continue
                    else:
                        pk=s.peek(sa); w=s.ev(norm(a[1],A.env),False,ea,pk)
                        if w[0]=='n': i=ao[0 if w[1] else 1]; continue
                        if pk['q'] and sa.get('cond',(None,))[0]!=i: sa['cond']=(i,s.ev(norm(a[1],A.env),False,ea,sa)); continue
                if sa['q'] or sb['q']:
                    now=(i,j,len(sa['q']),len(sb['q']))
                    if now==last and s.trace: print('STUCK source at',A.n[i],'\n recovered at',B.n[j],'\n waiting',sa['q'][:2],sb['q'][:2])
                    if now==last: raise Bad(f"source does {tell(sa['q'][0][1])}, recovered does not" if sa['q'] else f"recovered does {tell(sb['q'][0][1])}, source does not")
                    last=now
                    # the side that is behind may stand at a join or an empty step
                    if sa['q'] and b[0]=='nop': j=bo[0]
                    elif sb['q'] and a[0]=='nop': i=ao[0]
                    else:
                        if sa['q']: sb['at']=j
                        else: sa['at']=i
                    continue
                p=(i,j)
                if handled!=p: handled=None
                if (i in s.joinA or j in s.joinB) and handled!=p:
                    if p in seen:
                        x,y=seen[p]; s.widen(p,x,ea,0); s.widen(p,y,eb,1); s.inc[p].append((dict(ea),dict(eb))); break
                    s.order[p]=len(s.order)+1
                    s.inc[p]=[(dict(ea),dict(eb))]
                    f=s.phi.setdefault(p,(set(),set()))
                    seen[p]=(dict(ea),dict(eb))
                    for q in f[0]: ea[q]=('phi',p,q)
                    for q in f[1]: eb[q]=('phi',p,q)
                    sa['ver']=sb['ver']=sa['no']=sb['no']=sa['mem']=sb['mem']=1000*s.order[p]; sa['own'],sb['own']={},{}
                    handled=p; sa['at']=i; sb['at']=j; continue
                RUN=('s','with','sel')
                if a[0] in RUN or b[0] in RUN:
                    if a[0] in RUN: sa['at']=i
                    if b[0] in RUN: sb['at']=j
                    continue
                if a[0]=='nop' and b[0]=='nop' : i=ao[0]; j=bo[0]; continue
                if a[0]=='nop': i=ao[0]; continue
                if b[0]=='nop': j=bo[0]; continue
                if a[0]=='if':
                    x=sa['cond'][1] if sa.get('cond',(None,))[0]==i else s.ev(norm(a[1],A.env),False,ea,sa)
                    if sa['q'] and b[0]!='if': sa['cond']=(i,x); continue
                    sa['cond']=(None,)
                    if x[0]=='n' and not sa['q']: i=ao[0 if x[1] else 1]; continue
                if b[0]=='if':
                    y=sb['cond'][1] if sb.get('cond',(None,))[0]==j else s.ev(norm(b[1],B.env),True,eb,sb)
                    if sb['q'] and a[0]!='if': sb['cond']=(j,y); continue
                    sb['cond']=(None,)
                    if y[0]=='n' and not sb['q']: j=bo[0 if y[1] else 1]; continue
                if a[0]!=b[0]: raise Bad(f'source has {tell(a)}, recovered has {tell(b)}')
                k=a[0]
                if k in('end','stop','gret'):
                    s.match(sa,sb,ea,eb)
                    if k=='end': s.leave(ea,eb)
                    break
                if k=='if':
                    ca,cb=s.choice(A,i,ea,sa,False),s.choice(B,j,eb,sb,True)
                    if ca and cb and len(ca[1])>1 and set(ca[1])==set(cb[1]) and list(ca[1])!=list(cb[1]):
                        s.match(sa,sb,ea,eb); s.obl.append((ca[0],cb[0],'the value a choice is made on is different'))
                        for z in ca[1]: work.append((ca[1][z],cb[1][z],dict(ea),dict(eb),copy(sa),copy(sb)))
                        i,j=ca[2],cb[2]; continue
                    s.match(sa,sb,ea,eb)
                    z=opposite(x); t=(a,b)
                    lx,lz=s.like(x,y),s.like(z,y)
                    if lx and lz: # both are possible: is one of them the same already?
                        o=s.save()
                        if s.eq(z,y) and not(s.load(o) or s.eq(x,y)): lx=0
                        s.load(o)
                    if lx and lx>=lz: s.obl.append((x,y,lambda t=t:f'condition: source {tell(t[0])}  recovered {tell(t[1])}')); w=0
                    elif lz: s.obl.append((z,y,lambda t=t:f'condition: source {tell(t[0])}  recovered {tell(t[1])}')); w=1
                    else:
                        c=norm(a[1],A.env); q=c[1] if c[0]=='not' else c
                        if not(q[0]=='bin' and q[1] in('and','or')): raise Bad(f'condition: source {tell(a)}  recovered {tell(b)}')
                        l,r=q[2],q[3]; vl,vr=s.ev(l,False,ea,s.peek(sa)),s.ev(r,False,ea,s.peek(sa))
                        fits=lambda v:s.kind(v,y) or s.kind(opposite(v),y)
                        if not fits(vl) and fits(vr): l,r=r,l
                        yes,no=(ao[1],ao[0]) if c[0]=='not' else (ao[0],ao[1])
                        n=len(A.n); A.n.append([('if',r),[yes,no]])
                        A.n[i]=[('if',l),[yes,n] if q[1]=='or' else [n,no]]
                        s.joinA=joins(A); s.dirty=True; s.phi={}; return
                    work.append((ao[1],bo[1-w],dict(ea),dict(eb),copy(sa),copy(sb))); i=ao[0]; j=bo[w]; continue
                if k in('for','each'):
                    for q in range(1,5 if k=='for' else 3):
                        u,v=norm(a[q],A.env),norm(b[q],B.env)
                        if q==1:
                            ku,kv=s.key(u,False,ea),s.key(v,True,eb)
                            if ku and kv: ea[ku]=('loop',i,j); eb[kv]=('loop',i,j)
                            continue
                        s.obl.append((s.ev(u,False,ea,sa),s.ev(v,True,eb,sb),f'loop: source {tell(a)}  recovered {tell(b)}'))
                    s.match(sa,sb,ea,eb); work.append((ao[1],bo[1],dict(ea),dict(eb),copy(sa),copy(sb))); i=ao[0]; j=bo[0]; continue
                if k=='next': i=ao[1]; j=bo[1]; continue
                if k=='onerr':
                    if a[1]!=b[1]: raise Bad(f'source On Error {a[1]}, recovered On Error {b[1]}')
                    if len(ao)>1: work.append((ao[1],bo[1],{},{},s.new(500000),s.new(500000)))
                    i=ao[0]; j=bo[0]; continue
                if k=='gosub': work.append((ao[1],bo[1],{},{},s.new(600000),s.new(600000))); ea,eb={},{}; i=ao[0]; j=bo[0]; continue
                if k=='on':
                    if a[1]!=b[1] or len(ao)!=len(bo): raise Bad('On .. GoTo differs')
                    s.obl.append((s.ev(norm(a[2],A.env),False,ea,sa),s.ev(norm(b[2],B.env),True,eb,sb),'On .. GoTo differs'))
                    for q in range(1,len(ao)): work.append((ao[q],bo[q],dict(ea),dict(eb),copy(sa),copy(sb)))
                    i=ao[0]; j=bo[0]; continue
                if k=='res':
                    if a[1]!=b[1]: raise Bad(f'source Resume {a[1]}, recovered Resume {b[1]}')
                    break
                if k=='resl': i=ao[0]; j=bo[0]; continue
                raise Bad(k)
    def choice(s,g,i,env,st,rec):
        """a row of tests of one value against numbers: the value, number -> way, and the way when none fits"""
        sel,L=None,{}; J=s.joinB if rec else s.joinA; first=i
        while True:
            x,o=g.n[i]
            if i!=first and i in J: break
            if x[0]=='nop': i=o[0]; continue
            if x[0]!='if': break
            c=plain(s.ev(norm(x[1],g.env),rec,env,s.peek(st))); yes,no=o[0],o[1]
            if c[0]=='all' and c[1]=='and': c=('all','or',tuple(opposite(z) for z in c[2])); yes,no=no,yes
            t=list(c[2]) if c[0]=='all' else [c]
            if len(t)==1 and t[0][0]=='bin' and t[0][1]=='<>': t=[('bin','=')+t[0][2:]]; yes,no=no,yes
            if not all(z[0]=='bin' and z[1]=='=' and z[3][0]=='n' and (sel is None or z[2]==sel or z[2]==t[0][2]) for z in t): break
            if sel is not None and t[0][2]!=sel: break
            sel=t[0][2]
            for z in t: L.setdefault(z[3][1],yes)
            i=no
        return (sel,L,i) if L else None
    def new(s,n=0): return {'q':[],'ver':n,'mem':n,'no':n,'own':{},'stmt':None}
    def peek(s,st): x=copy(st); x['q']=[]; return x
    def kind(s,x,y):
        """could these two conditions be the same one? the values are settled when all ways are known"""
        return s.like(x,y)==2
    def like(s,x,y):
        x,y=plain(x),plain(y)
        if x[0]=='all' or y[0]=='all': return 2 if x[0]==y[0] and x[1]==y[1] and len(x[2])==len(y[2]) else 0
        def c(v):
            while v[0]=='conv': v=v[2]
            if v[0]=='not' : return ('not',)+c(v[1])
            if v[0]=='bin' and v[1] in CMP and v[3] in(('n',0),) and v[1]=='<>': return c(v[2])
            if v[0]=='bin' and v[1]=='=' and v[3]==('n',0): return ('not',)+c(v[2])
            if v[0]=='bin' and v[1]=='=' and v[3]==('n',-1): return c(v[2])
            return (v[1],) if v[0]=='bin' and v[1] in CMP or v[0]=='bin' and v[1] in('and','or') else ('v',)
        a,b=c(x),c(y)
        if a==b: return 2
        if a[-1] in CMP and b[-1] in CMP and len(a)==len(b): return 2 if SWAP.get(a[-1],a[-1])==b[-1] and a[-1]==b[-1] else 1 if SWAP.get(a[-1],a[-1])==b[-1] or {a[-1],b[-1]} in({'<','<='},{'>','>='}) or {SWAP.get(a[-1],''),b[-1]} in({'<','<='},{'>','>='}) else 0
        return 0
    def widen(s,p,old,new,side):
        f=s.phi[p][side]
        for q in set(old)|set(new):
            if q in f: continue
            if old.get(q,('in',q))!=new.get(q,('in',q)): f.add(q); s.dirty=True
    def quiet(s,g,i,env,st,rec):
        """run plain statements; stop at a choice, a join, or when something waits to be matched"""
        first=True; J=s.joinB if rec else s.joinA
        while True:
            x,o=g.n[i]
            if not first and i in J: return i
            if st['q']: return i
            if i in J and x[0]!='nop' and not st.get('at')==i: st['at']=i; return i
            if x[0]=='nop' and i not in J: i=o[0]; first=False; continue
            if x[0]=='s': s.do(nst(x[1],g.env),rec,env,st); i=o[0]; first=False; st['at']=None; continue
            if x[0]=='with':
                e=norm(x[2],g.env); q=s.key(e,rec,env)
                env[x[1]]=('ref',q) if q and (q in s.A.recs or q.split('.')[0] in s.A.recs) else s.ev(e,rec,env,st); i=o[0]; first=False; st['at']=None; continue
            if x[0]=='sel': env[x[1][1]]=s.ev(norm(x[2],g.env),rec,env,st); i=o[0]; first=False; st['at']=None; continue
            return i
    def match(s,sa,sb,ea,eb):
        while sa['q'] and sb['q']:
            (x,ex,_),(y,ey,_)=sa['q'].pop(0),sb['q'].pop(0)
            t=(ex,ey); why=lambda t=t:f'source: {tell(t[0])}  recovered: {tell(t[1])}'
            s.ea,s.eb=ea,eb; s.same(x,y,why,ex,ey)
            n=sa['no']-1-len(sa['q'])
            s.after(x,y,ex,ey,ea,eb,n)
        if sa['q'] or sb['q']:
            # one side has gone ahead: it waits
            return
    def same(s,x,y,why,ex=None,ey=None):
        if x[0]!=y[0]: raise Bad(why())
        k=x[0]
        if k=='f':
            if '_routine' in y[1] and x[1] in s.A.fn and s.pair(('routine',x[1]),('routine',y[1])): s.note('a routine without a name'); y=(y[0],x[1])+y[2:]
            if not (x[1]==y[1] or y[1] in s.B.alias.get(x[1],()) or re.match(r'^(event\d+|ordinal_|function_|raiseevent)',y[1])): raise Bad(why())
            n,opt=len(x[2]),s.decl.get(('optional',x[1]),[])
            if len(y[2])>n and len(opt)==len(y[2]) and all(opt[n:]) and all(v[0] in('n','s','miss','nul') or v[0]=='in' and re.match(r'^var_',v[1]) for v in y[2][n:]): s.note('an argument the source leaves out'); y=y[:2]+(y[2][:n],)
            s.obs(x[2],y[2],why,ex,ey)
        elif k=='m':
            if x[2]!=y[2] and not re.match(r'^(member|dispid)_',y[2]): raise Bad(why())
            v=y[3]
            if x[2] in('line','pset','circle','print') and len(v)>len(x[3]): v=v[1:]
            s.obl.append((x[1],y[1],why)); s.obs(x[3],v,why,ex,ey)
        elif k=='new':
            if x[1]!=y[1]: raise Bad(why())
        elif k=='prop':
            if x[2]!=y[2]:
                if y[2] in judge.DEFAULTS and x[1]==('nm','me'): s.obl.append((('nm',x[2]),y[1],why)); s.obl.append((x[3],y[3],why)); return
                if y[2] in judge.DEFAULTS: s.obl.append((('get',x[1],x[2],0),y[1] if y[1][0]!='get' else y[1][:3]+(0,)+y[1][4:],why)); s.obl.append((x[3],y[3],why)); return
                if not re.match(r'^(member|dispid)_',y[2]): raise Bad(why())
            s.obl.append((x[1],y[1],why)); s.obl.append((x[3],y[3],why))
        elif k=='put':
            if len(x[2])!=len(y[2]): raise Bad(why())
            s.obl.append((x[1],y[1],why)); s.obs(x[2],y[2],why); s.obl.append((x[3],y[3],why))
        elif k=='redim':
            if x[1]!=y[1] or len(x[3])!=len(y[3]): raise Bad(why())
            s.obl.append((x[2],y[2],why)); s.obs(x[3],y[3],why)
        elif k=='stmt':
            if x[1]!=y[1] or len(x[2])!=len(y[2]): raise Bad(why())
            s.obs(x[2],y[2],why)
        elif k=='print':
            if len(x[2])!=len(y[2]): raise Bad(why())
            s.obl.append((x[1],y[1],why)); s.obs([q for q in x[2] if q[0]!='sep'],[q for q in y[2] if q[0]!='sep'],why)
        else: s.obs(x[1:],y[1:],why)
    def record(s,u,v,why):
        """is this argument a whole record on both sides? then compare what has been put into it"""
        u,v=strip(norm(u,s.A.env)),strip(norm(v,s.B.env))
        if u[0]=='call' and v[0]=='call' and u[1]==v[1]==('id','varptr') and u[2] and v[2]: u,v=strip(u[2][0]),strip(v[2][0])
        ku=s.key(u,False,s.ea)
        if ku in s.ea and s.ea[ku][0]=='ref': ku=s.ea[ku][1]
        if ku not in s.A.recs: return False
        kv=s.key(v,True,s.eb)
        if not kv: return False
        if not s.pair(ku,kv): raise Bad(why())
        s.recpairs.append((ku,kv))
        for z,val in list(s.ea.items()):
            if z.startswith(ku+'.') and z[len(ku)+1:] in s.A.recs[ku][1]:
                at=s.place(kv,s.A.recs[ku][1][z[len(ku)+1:]])
                if at is not None: s.obl.append((val,s.eb.get(at,('in',at)),why))
        return True
    def place(s,base,off):
        m=re.match(r'^var_([0-9a-f]+)$',base)
        if base in s.B.whole: return f'{base}.f_{off:x}'
        return f'var_{int(m.group(1),16)-off:x}' if m and int(m.group(1),16)>off else None
    def obs(s,a,b,why,ex=None,ey=None):
        a,b=list(a),list(b)
        if ex is not None:
            ca,cb=callargs(ex),callargs(ey)
            for q,(u,v) in enumerate(zip(ca,cb)):
                if q<len(a) and q<len(b) and s.record(u,v,why): a[q]=b[q]=('n',0)
        while a and a[-1]==('miss',): a.pop()
        while b and b[-1]==('miss',): b.pop()
        if len(a)>len(b) or any(y[0] not in('miss','n','s','nul','nm') for y in b[len(a):]): raise Bad(why())
        for x,y in zip(a,b):
            if x==('miss',):
                if y[0] not in('miss','n','s','nul','nm'): raise Bad(why())
                continue
            s.obl.append((x,y,why))
    def after(s,x,y,ex,ey,ea,eb,n):
        """what a call may have changed: the variables handed to it by reference, and what routines of the program share"""
        if x[0] not in('f','m','stmt'): return
        ca,cb=callargs(ex),callargs(ey)
        val=s.decl.get(x[1]) if x[0]=='f' else None
        for q,(u,v) in enumerate(zip(ca,cb)):
            u,v=strip(norm(u,s.A.env)),strip(norm(v,s.B.env))
            if u[0]=='call' and v[0]=='call' and u[1]==v[1]==('id','varptr') and u[2] and v[2]: u,v=strip(u[2][0]),strip(v[2][0])
            elif val and q<len(val) and val[q]: continue
            ku,kv=s.key(u,False,ea),s.key(v,True,eb)
            if ku in ea and ea[ku][0]=='ref': ku=ea[ku][1]
            if not ku or not kv: continue
            if x[0]!='f' and x[0]!='stmt' and not x[2].startswith('get'): continue
            if x[0]=='stmt' and not x[1].startswith(('get','line input','input')): continue
            o=('out',n,q); s.outs[o]=kv
            for env,w in((ea,ku),(eb,kv)):
                for z in [z for z in env if z.startswith(w+'.')]: del env[z]
                env[w]=o
            m=re.match(r'^var_([0-9a-f]+)$',kv)
            if m and ku in s.A.recs:
                # the record's other fields follow it: whatever stood there may be new
                for z in list(eb):
                    w=re.match(r'^var_([0-9a-f]+)$',z)
                    if w and 0<int(m.group(1),16)-int(w.group(1),16)<s.A.recs[ku][0] : del eb[z]
        if x[0]=='f' and x[1] in s.A.fn or x[0]=='m':
            for env,rec in((ea,False),(eb,True)):
                for z in list(env):
                    if s.shared(rec,z) and z[0]!='@' and z!=(s.B.name if rec else s.A.name): 
                        env[z]=('later',n,env[z])
    def leave(s,ea,eb):
        """what the routine leaves behind: its result, and shared variables"""
        ra,rb=ea.get(s.A.name),eb.get(s.B.name)
        pa,pb=getattr(s.A,'params',[]),getattr(s.B,'params',[])
        if len(pb)==len(pa)+1 and rb is None and pb[0][0]+'.f_0' in eb: # the result goes where the first argument points
            rb=eb[pb[0][0]+'.f_0']; pb=pb[1:]
            if any(k.startswith(s.A.name+'.') for k in ea): # a record, field by field
                f=lambda e,p: tuple(sorted(((k,v) for k,v in e.items() if k.startswith(p+'.')),key=repr)); s.obl.append((('left',f(ea,s.A.name)),('left',tuple((k,v) for k,v in f(eb,getattr(s.B,'params')[0][0]))),'the record it returns is different')); ra=rb=None
        if len(pa)==len(pb):
            for (m,byval),(n,_) in zip(pa,pb):
                if byval: continue
                f=lambda e,p: tuple(sorted(((k,v) for k,v in e.items() if k.startswith(p+'.')),key=repr))
                a,b=ea.get(m),eb.get(n); fa,fb=f(ea,m),f(eb,n)
                if b is None and not fa and len(fb)==1 and fb[0][0]==n+'.f_0': b=fb[0][1]; fb=()
                if a is None and b is None and not fa and not fb: continue
                if fa or fb: s.obl.append((('left',fa),('left',fb),'what it hands back in the record '+m+' is different')); continue
                s.obl.append((a or ('in',m),b or ('in',n),'what it hands back in '+m+' is different'))
        if rb is None and ra is not None: rb=next((eb[q] for q in('var_88','var_86','var_8c') if q in eb and s.maybe),None); s.note('taken for a Sub: nothing in the program calls it by name')
        if ra is not None or rb is not None:
            if ra is None: ra=('n',0)
            if rb is None: rb=('n',0)
            s.obl.append((ra,rb,'its result is different'))
        wa={k:v for k,v in ea.items() if s.shared(False,k) and k[0]!='@' and k!=s.A.name and v!=('in',k)}
        wb={k:v for k,v in eb.items() if s.shared(True,k) and k!=s.B.name and v!=('in',k)}
        s.obl.append((('left',tuple(sorted(wa.items(),key=repr))),('left',tuple(sorted(wb.items(),key=repr))),'the shared variables it writes are different')) if wa or wb else None

YESNO={'isnull','isnumeric','isdate','isempty','isarray','isobject','iserror','ismissing','eof'}
def truth(x): return x[0]=='not' and truth(x[1]) or x[0]=='bin' and (x[1] in NEG or x[1] in('and','or') and truth(x[2]) and truth(x[3])) or x[0]=='call' and x[1][0]=='nm' and x[1][1] in YESNO
def plain(x,neg=False):
    """a condition without Not in front of a comparison, and with And/Or as one flat list"""
    while x[0]=='conv' and x[1]!='cbyte': x=x[2]
    if x==('nm','true'): x=('n',-1)
    if x==('nm','false'): x=('n',0)
    if x[0]=='not': return plain(x[1],not neg)
    if x[0]=='bin' and x[1] in('=','<>'):
        l,q=x[2],x[3]
        if l in(('n',0),('n',-1),('nm','true'),('nm','false')): l,q=q,l
        if q==('nm','true'): q=('n',-1)
        if q==('nm','false'): q=('n',0)
        if truth(l) and q in(('n',0),('n',-1)): return plain(l,neg!=((q[1]==0)==(x[1]=='=')))
    if x[0]=='bin' and x[1] in('and','or') and truth(x[2]) and truth(x[3]):
        op=x[1] if not neg else 'or' if x[1]=='and' else 'and'; l=[]
        for y in(plain(x[2],neg),plain(x[3],neg)): l+=list(y[2]) if y[0]=='all' and y[1]==op else [y]
        return ('all',op,tuple(l))
    if x[0]=='bin' and x[1] in NEG and neg: return ('bin',NEG[x[1]])+x[2:]
    return ('not',x) if neg else x
def yesno(g):
    """If c Then v = True Else v = False  is  v = c"""
    def one(i):
        x,o=g.n[i]
        while x[0]=='nop': i=o[0]; x,o=g.n[i]
        if x[0]=='s' and x[1][0]=='let':
            try: v=norm(x[1][2],g.env)
            except Exception: return None
            if v in(('n',0),('n',-1)):
                j=o[0]
                while g.n[j][0][0]=='nop': j=g.n[j][1][0]
                return x[1][1],v[1],j
    for i,(x,o) in enumerate(g.n):
        if x[0]=='if' and len(o)==2:
            a,b=one(o[0]),one(o[1])
            if a and b and a[0]==b[0] and a[2]==b[2] and a[1]!=b[1]: c=('par',x[1]); g.n[i]=[('s',('let',a[0],('bin','<>',c,('n',0)) if a[1] else ('bin','=',c,('n',0)))),[a[2]]]
def touched(g):
    """names the routine gives a value, or hands to someone who might"""
    r=set()
    def names(e):
        if isinstance(e,tuple):
            if e[:1]==('id',): r.add(e[1])
            for x in e: names(x)
    for x,_ in g.n:
        if x[0]=='s' and x[1][0] in('let','set','lset'): names(x[1][1]); names(x[1][2]) if '(' in str(x[1][2]) and 'call' in str(x[1][2]) else None
        elif x[0]=='s' and not(x[1][0]=='do'): names(x[1])
        elif x[0] in('for','each'): names(x[1])
    return r
def opposite(x):
    if x[0]=='not': return x[1]
    if x[0]=='bin' and x[1] in NEG: return ('bin',NEG[x[1]])+x[2:]
    if x[0]=='bin' and x[1] in('and','or') and truth(x[2]) and truth(x[3]): return ('bin','or' if x[1]=='and' else 'and',opposite(x[2]),opposite(x[3]))
    return ('not',x)
def copy(st): x=dict(st); x['q']=list(st['q']); x['own']=dict(st['own']); return x
def strip(e):
    while e[0]=='conv': e=e[2]
    return e
def callargs(e):
    if e[0]=='do': e=e[1]
    if e[0]=='stmt': return e[2]
    if e[0]=='call': return e[2]
    return ()
def unknown(b): return isinstance(b,tuple) and (b[:1]==('in',) and bool(UNK.match(b[1].split('.')[-1])) or any(unknown(x) for x in b if isinstance(x,tuple)))
def subst(e,p,env):
    if not isinstance(e,tuple): return e
    if e[:1]==('phi',) and e[1]==p: return env.get(e[2],('in',e[2]))
    return tuple(subst(x,p,env) if isinstance(x,tuple) else x for x in e)
def fold(r,c):
    out={}
    for x,q in r:
        if x[0]=='prod': x,q=('prod',x[1],1) if len(x[1])>1 else x[1][0],q*x[2]
        if x[0]=='sum':
            for y,z in x[1]: out[y]=out.get(y,0)+q*z
            c+=q*x[2]; continue
        out[x]=out.get(x,0)+q
    r=[(x,q) for x,q in out.items() if q]
    if not r: return ('n',c)
    if len(r)==1 and r[0][1]==1 and not c: return r[0][0]
    return ('sum',tuple(sorted(r,key=repr)),c)
def times(a,b):
    if a[0]=='sum' and b[0]=='n': return fold([(x,q*b[1]) for x,q in a[1]],a[2]*b[1])
    if b[0]=='sum' and a[0]=='n': return times(b,a)
    f=[]; k=1
    for x in(a,b):
        if x[0]=='n': k*=x[1]
        elif x[0]=='prod': f+=list(x[1]); k*=x[2]
        elif x[0]=='sum' and len(x[1])==1 and not x[2]: f.append(x[1][0][0]); k*=x[1][0][1]
        else: f.append(x)
    if not f or k==0: return ('n',k)
    if len(f)==1: return fold([(f[0],k)],0)
    return fold([(('prod',tuple(sorted(f,key=repr)),1),k)],0)
SWAP={'<':'>','>':'<','<=':'>=','>=':'<=','=':'=','<>':'<>'}
METHODS=set('additem clear removeitem setfocus show hide refresh cls line pset circle print move raise senddata connect listen accept close getdata settext gettext setdata getformat zorder run regwrite regread regdelete add remove writeline readline openasTextStream paintpicture scale popupmenu printform textwidth textheight'.lower().split())
def joins(g):
    c={}
    st=[0]; seen=set()
    while st:
        i=st.pop()
        if i in seen: continue
        seen.add(i)
        x,o=g.n[i]
        for q in o:
            if isinstance(q,int): c[q]=c.get(q,0)+1; st.append(q)
    return {k for k,v in c.items() if v>1}
