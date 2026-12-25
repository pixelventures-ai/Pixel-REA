"""Do two versions of a function run the same steps on every path? Statements and conditions are compared by kind only."""
def tree(L):
    pos=0
    def block(stop):
        nonlocal pos; out=[]
        while pos<len(L):
            x=L[pos]; h=x.split(' ')[0]
            if x in stop or h in stop: return out
            pos+=1
            if h=='if':
                arms=[]; arms.append(block(('elseif','else','end'))); els=[]
                chain=[]
                while pos<len(L) and L[pos].startswith('elseif'): pos+=1; chain.append(block(('elseif','else','end')))
                if pos<len(L) and L[pos]=='else': pos+=1; els=block(('end',))
                need('end if')
                node=els
                for c in reversed(chain): node=[('if',c,node)]
                out.append(('if',arms[0],node))
            elif h=='for': b=block(('next',)); need('next'); out.append(('loop',b))
            elif h=='do': b=block(('loop',)); 
            elif h=='choose':
                arms=[];els=[]
                while pos<len(L) and L[pos].startswith('case'):
                    e=L[pos] in('case else','caseelse'); pos+=1; b=block(('case','caseelse','end') if True else ()); 
                    if e: els=b
                    else: arms.append(b)
                need('end choose'); node=els
                for c in reversed(arms): node=[('if',c,node)]
                out+=node
            elif h=='try':
                b=block(('catch','finally','end')); hs=[]
                while pos<len(L) and L[pos].startswith(('catch','finally')): pos+=1; hs.append(block(('catch','finally','end')))
                need('end try'); node=b
                out.append(('try',b,hs))
            elif h in('return','exit','continue'): out.append((h,))
            elif h in('end','else','elseif','next','loop','case','goto','throw','halt') and h not in('throw','halt') or x.startswith('?'): raise ValueError(x)
            else: out.append(('s',))
            if h=='do':
                if pos>=len(L): raise ValueError('loop')
                pos+=1; out.append(('loop',b))
        if stop: raise ValueError('open block')
        return out
    def need(w):
        nonlocal pos
        if pos>=len(L) or L[pos]!=w: raise ValueError('need '+w)
        pos+=1
    r=block(()); return r
class Big(Exception): pass
def traces(node,limit=4000):
    def run(ns):
        acc={((), 'n')}
        for n in ns:
            nxt=set()
            for t,st in acc:
                if st!='n': nxt.add((t,st)); continue
                k=n[0]
                if k=='s': nxt.add((t+('s',),'n'))
                elif k in('return','exit','continue'): nxt.add((t,k[0]))
                elif k=='if':
                    for u,s2 in run(n[1]): nxt.add((t+('+',)+u,s2))
                    for u,s2 in run(n[2]): nxt.add((t+('-',)+u,s2))
                elif k=='loop':
                    nxt.add((t+('0',),'n'))
                    for u,s2 in run(n[1]): nxt.add((t+('1',)+u+(('x',) if s2=='e' else ('o',) if s2 in'nc' else ()),'r' if s2=='r' else 'n'))
                elif k=='try':
                    for u,s2 in run(n[1]): nxt.add((t+('t',)+u,s2))
                    for i,h in enumerate(n[2]):
                        for u,s2 in run(h): nxt.add((t+('h%d'%i,)+u,s2))
            if len(nxt)>limit: raise Big
            acc=nxt
        return acc
    return {(t,'n' if s=='r' else s) for t,s in run(node)}
def same(a,b):
    """True, False, or None when it cannot be decided (too many paths)"""
    try: A=tree(a)
    except ValueError: return None
    try: B=tree(b)
    except ValueError: return False
    if A==B: return True
    try: return traces(A)==traces(B)
    except Big: return None
