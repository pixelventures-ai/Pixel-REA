import struct,re
def lib(path):
    """entries of a PBL/PBD (or one appended to an EXE/DLL): dict(unicode, format, entries=[(name, comment, bytes)])"""
    d=open(path,'rb').read(); at=-1
    pos=0
    while True:
        pos=d.find(b'HDR*',pos)
        if pos<0: return None
        if d[pos+4:pos+16]==b'PowerBuilder': uni=False; at=pos; ver=d[pos+18:pos+22]; break
        if d[pos+4:pos+28]=='PowerBuilder'.encode('utf-16le'): uni=True; at=pos; ver=d[pos+32:pos+40].decode('utf-16le').encode(); break
        pos+=4
    w=2 if uni else 1; first=at+(1536 if uni else 1024); out=[]; seen=set(); todo=[first]
    while todo:
        n=todo.pop()
        if n in seen or d[n:n+4]!=b'NOD*': continue
        seen.add(n); left,_,right=struct.unpack_from('<III',d,n+4); count=struct.unpack_from('<H',d,n+20)[0]; p=n+32
        for _ in range(count):
            if d[p:p+4]!=b'ENT*': break
            q=p+4+4*w; start,size=struct.unpack_from('<II',d,q); nl=struct.unpack_from('<H',d,q+14)[0]; clen=struct.unpack_from('<H',d,q+12)[0]
            name=d[q+16:q+16+nl-w].decode('utf-16le' if uni else 'cp1252','replace'); p=q+16+nl
            body=b''; a=start; hops=0
            while a and len(body)<size and d[a:a+4]==b'DAT*' and hops<200000:
                nxt,ln=struct.unpack_from('<IH',d,a+4); body+=d[a+10:a+10+ln]; a=nxt; hops+=1
            out.append((name,clen,body[:size]))
        for x in (left,right):
            if x: todo.append(x)
    return dict(unicode=uni,format=ver,offset=at,entries=out)
