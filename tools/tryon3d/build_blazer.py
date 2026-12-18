import sys, copy, numpy as np
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from glbio import *
from pygltflib import BufferView, Accessor, Mesh, Primitive, Attributes, Node, Material, PbrMetallicRoughness

def add_arr(g, blob, arr, target=None, minmax=False):
    arr=np.ascontiguousarray(arr)
    pad=(-len(blob))%4; blob+=b'\0'*pad
    off=len(blob); raw=arr.tobytes(); blob+=raw
    g.bufferViews.append(BufferView(buffer=0,byteOffset=off,byteLength=len(raw),target=target))
    ct={np.float32:5126,np.uint32:5125,np.uint16:5123}[arr.dtype.type]
    typ={1:'SCALAR',2:'VEC2',3:'VEC3',4:'VEC4'}[1 if arr.ndim==1 else arr.shape[1]]
    acc=Accessor(bufferView=len(g.bufferViews)-1,componentType=ct,count=arr.shape[0],type=typ)
    if minmax: acc.min=arr.min(0).tolist(); acc.max=arr.max(0).tolist()
    g.accessors.append(acc); return blob, len(g.accessors)-1

def prim_from(g, blob, P, N, UV, F, targets, mat):
    attrs={}
    blob,a=add_arr(g,blob,P.astype(np.float32),34962,True); attrs['POSITION']=a
    blob,a=add_arr(g,blob,N.astype(np.float32),34962); attrs['NORMAL']=a
    blob,a=add_arr(g,blob,UV.astype(np.float32),34962); attrs['TEXCOORD_0']=a
    blob,ia=add_arr(g,blob,F.astype(np.uint32).reshape(-1),34963)
    tg=[]
    for t in targets:
        blob,a=add_arr(g,blob,t.astype(np.float32),34962,True); tg.append({'POSITION':a})
    return blob, Primitive(attributes=Attributes(**attrs),indices=ia,material=mat,targets=tg)

def compact(P,N,UV,T,F):
    used=np.unique(F); remap=-np.ones(len(P),np.int64); remap[used]=np.arange(len(used))
    return P[used],N[used],UV[used],[t[used] for t in T],remap[F]

def build(path, out):
    g=GLTF2().load(path); blob=bytearray(g.binary_blob())
    byname={n.name:n for n in g.nodes}
    if 'Top_Blazer' in byname: print('already'); return
    shirt=g.meshes[byname['Top_Shirt'].mesh]
    d=prim_data(g,shirt.primitives[0])
    P=d['POSITION'].astype(np.float64); N=d['NORMAL'].astype(np.float64); UV=d['TEXCOORD_0']; F=d['indices']
    T=[t['POSITION'].astype(np.float64) for t in d['targets']]
    # body envelope (body + trousers + jeans)
    env=[]
    for nm in ['Human_Body','Bottom_Trousers','Bottom_Jeans']:
        env.append(prim_data(g,g.meshes[byname[nm].mesh].primitives[0])['POSITION'])
    E_=np.concatenate(env).astype(np.float64)
    hem=P[np.abs(P[:,0])<0.12,1].min()
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    V=len(P); r=np.concatenate([F[:,0],F[:,1],F[:,2]]); c=np.concatenate([F[:,1],F[:,2],F[:,0]])
    nc,lab=connected_components(coo_matrix((np.ones(len(r)),(r,c)),shape=(V,V)),directed=False)
    torso=np.zeros(V,bool)
    sizes=np.bincount(lab)
    big=np.argmax(sizes)
    collar_like=[k for k in range(nc) if P[lab==k,1].mean()>1.34 and (lab==k).sum()>100 and k!=big]
    for k in range(nc):
        s=lab==k; cx=np.abs(P[s,0]).mean(); cy=P[s,1].mean(); xmax=np.abs(P[s,0]).max()
        # thân áo, nẹp, túi, gấu áo: các mảnh nằm giữa thân và không vươn ra tay áo
        if k==big or (xmax<0.20 and cy<1.345):
            torso|=s
    comp_info={}
    for k in range(nc):
        s=lab==k
        comp_info[k]=(s.sum(),np.abs(P[s,0]).mean(),P[s,1].mean(),np.abs(P[s,0]).max(),np.abs(P[s,0]).min())
    drop_outer=set(); drop_inner=set(); collar=set()
    for k,(n_,ax,cy,xmax,xmin) in comp_info.items():
        if k==big: continue
        if cy>1.34 and xmax<0.2 and n_>100: drop_outer.add(k); collar.add(k)   # cổ áo sơ mi -> thuộc áo sơ mi bên trong
        if 1.18<cy<1.34 and xmax<0.12 and xmin>0.01 and n_<200: drop_outer.add(k); drop_inner.add(k)  # túi ngực sơ mi
        if cy<hem+0.07 and xmax>0.14 and n_>100: drop_outer.add(k); drop_inner.add(k)  # gấu gập
    MODE=globals().get('COLLAR_MODE','drop')
    if MODE=='keep':
        drop_outer={k for k in drop_outer if not (comp_info[k][2]>1.34)}
    # identify arm vertices: far from torso center at low y
    split=hem+0.15
    # 1) inflate
    P=P+N*0.0075
    # 2) lengthen torso below split
    newhem=hem-0.105
    k=(split-newhem)/(split-hem)
    m=torso&(P[:,1]<split)
    t01=np.clip((split-P[:,1])/(split-hem),0,1)  # 0 at split,1 at hem
    P[m,1]=split-(split-P[m,1])*k
    # 3) clearance from envelope + hem flare
    cz=np.median(E_[(np.abs(E_[:,1]-1.0)<0.05)&(np.abs(E_[:,0])<0.15),2])
    for i in np.where(m|(torso&(P[:,1]<split+0.08)))[0]:
        x,y,z=P[i]
        s=E_[np.abs(E_[:,1]-y)<0.012]
        s=s[np.abs(s[:,0])<0.178]
        if len(s)==0: continue
        dv=np.array([x,z-cz]); r=np.linalg.norm(dv)+1e-9; u=dv/r
        se=np.stack([s[:,0],s[:,2]-cz],1); rs=np.linalg.norm(se,axis=1)
        cosang=(se@u)/(rs+1e-9)
        sel=rs[cosang>0.985]
        if len(sel)==0: continue
        need=sel.max()+0.011
        flare=1.0+0.035*t01[i]*(m[i])
        rr=min(max(r*flare,need), r*flare+0.035)
        P[i,0]=u[0]*rr; P[i,2]=cz+u[1]*rr
    # 3b) tay áo blazer may gọn: kéo vải tay áo về sát cánh tay (giữ khoảng hở tối thiểu)
    from scipy.spatial import cKDTree
    bodyP=prim_data(g,g.meshes[byname['Human_Body'].mesh].primitives[0])['POSITION'].astype(np.float64)
    armP=bodyP[(np.abs(bodyP[:,0])>0.15)&(bodyP[:,1]>0.85)&(bodyP[:,1]<1.45)]
    tree=cKDTree(armP)
    sleeve=~torso
    for k in collar_like: sleeve&=(lab!=k)
    idx=np.where(sleeve)[0]
    dd,ii=tree.query(P[idx])
    q=armP[ii]; vec=P[idx]-q
    tgt=np.maximum(0.013, dd*0.70)
    sc=np.where(dd>0.013, tgt/np.maximum(dd,1e-9), 1.0)
    # vùng nách/vai (gần thân) co ít hơn để không rách đường nối
    blend=np.clip((np.abs(P[idx,0])-0.16)/0.06,0,1)
    sc=1+(sc-1)*blend
    P[idx]=q+vec*sc[:,None]
    # 4) V opening
    cen=lambda FF: P[FF].mean(1)
    C=cen(F)
    y0=hem+0.20  # V bottom (button stance)
    y1=1.405 if hem>0.85 else 1.38
    def w(y): return np.clip((y-y0)/(y1-y0),0,1)*0.088 + (y>y1)*0.03
    front=C[:,2]>cz+0.02
    flab=lab[F[:,0]]
    dout=np.isin(flab,list(drop_outer)); din=np.isin(flab,list(drop_inner))
    ax=np.abs(C[:,0])
    VX=np.abs(P[:,0]); VY=P[:,1]
    fvx=VX[F]; fvy=VY[F]
    wv=w(fvy)
    fr=front
    def L(y):
        t=np.clip((y-y0)/(y1+0.02-y0),0,1)
        return 0.008+0.042*np.sin(np.pi*np.clip(t*1.15,0,1))**0.7
    inV=(fvx<wv)&(fvy>y0)                   # đỉnh nằm trong vùng chữ V
    cut=fr&inV.all(1)
    keep=~cut&~dout
    Fm=F[keep]
    inner=(fr&(ax<w(C[:,1])+0.03)&(C[:,1]>y0-0.03)&~din)|np.isin(flab,list(collar))
    Fin=F[inner]
    # mép chữ V mượt: kéo đỉnh lọt vào vùng V ra đúng đường V (bản sao riêng cho thân áo)
    Pout=P.copy()
    vm=np.unique(F[keep&fr])
    yy=Pout[vm,1]; ww=w(yy); sx=np.sign(Pout[vm,0]); sx[sx==0]=1
    bad=(np.abs(Pout[vm,0])<ww)&(yy>y0)
    Pout[vm[bad],0]=sx[bad]*ww[bad]
    # ve áo: dải bám theo mép V, bề rộng thon dần, mép ngoài thẳng
    band=fr&keep&(fvx.min(1)<w(C[:,1])+L(C[:,1]))&(C[:,1]>y0-0.004)&(C[:,1]<y1+0.025)&~dout
    Fl=F[band]
    Pl=Pout.copy()
    vl=np.unique(Fl)
    yy=Pl[vl,1]; lo=w(yy); hi=lo+L(yy); sx=np.sign(Pl[vl,0]); sx[sx==0]=1
    Pl[vl,0]=sx*np.clip(np.abs(Pl[vl,0]),lo,hi)
    Pl=Pl+N*0.0055
    print('lapel faces',len(Fl))
    mats=g.materials
    base=[i for i,mm in enumerate(mats) if mm.name=='M_Top_Shirt'][0]
    mb=copy.deepcopy(mats[base]); mb.name='M_Top_Blazer'; mb.doubleSided=True
    ml=copy.deepcopy(mats[base]); ml.name='M_Top_Blazer_Lapel'; ml.doubleSided=True
    mi=copy.deepcopy(mats[base]); mi.name='Trim_ShirtInner'; mi.pbrMetallicRoughness.baseColorFactor=[0.93,0.93,0.91,1]
    mh=Material(name='Trim_Horn',pbrMetallicRoughness=PbrMetallicRoughness(baseColorFactor=[0.09,0.07,0.06,1],metallicFactor=0.0,roughnessFactor=0.32))
    # texture riêng (đã xóa vết túi ngực của áo sơ mi)
    import io
    from PIL import Image
    from pygltflib import Image as GImage, Texture
    def add_tex(src_tex_idx, pil):
        nonlocal blob
        buf=io.BytesIO(); pil.save(buf,'WEBP',quality=90); raw=buf.getvalue()
        pad=(-len(blob))%4; blob+=b'\0'*pad; off=len(blob); blob+=raw
        g.bufferViews.append(BufferView(buffer=0,byteOffset=off,byteLength=len(raw)))
        g.images.append(GImage(bufferView=len(g.bufferViews)-1,mimeType='image/webp'))
        t=copy.deepcopy(g.textures[src_tex_idx]); t.source=None
        t.extensions={'EXT_texture_webp':{'source':len(g.images)-1}}
        g.textures.append(t); return len(g.textures)-1
    def get_img(tex_idx):
        t=g.textures[tex_idx]; src=t.extensions['EXT_texture_webp']['source']; bv=g.bufferViews[g.images[src].bufferView]
        return Image.open(io.BytesIO(bytes(blob[bv.byteOffset:bv.byteOffset+bv.byteLength]))).convert('RGB')
    import cv2
    def inpaint_pocket(pil, thr_fn):
        im=np.array(pil); Wd=im.shape[1]; sc=Wd/1024
        mask=np.zeros(im.shape[:2],np.uint8)
        by=slice(int(590*sc),int(710*sc)); bx=slice(int(130*sc),int(250*sc))
        mask[by,bx]=thr_fn(im[by,bx]).astype(np.uint8)*255
        mask=cv2.dilate(mask,np.ones((7,7),np.uint8))
        return Image.fromarray(cv2.inpaint(im,mask,9,cv2.INPAINT_TELEA))
    bc=mats[base].pbrMetallicRoughness.baseColorTexture.index
    nt=mats[base].normalTexture.index
    nbc=add_tex(bc, inpaint_pocket(get_img(bc), lambda a: cv2.cvtColor(a,cv2.COLOR_RGB2GRAY)<170))
    nnt=add_tex(nt, inpaint_pocket(get_img(nt), lambda a: np.abs(a.astype(int)-[128,128,255]).sum(2)>28))
    ormi=mats[base].pbrMetallicRoughness.metallicRoughnessTexture.index
    def orm_thr(a):
        r=a[:,:,0].astype(int); return r<np.median(r)-12
    norm=add_tex(ormi, inpaint_pocket(get_img(ormi), orm_thr))
    for mm in (mb,ml,mi):
        mm.pbrMetallicRoughness.baseColorTexture.index=nbc; mm.normalTexture.index=nnt
        mm.pbrMetallicRoughness.metallicRoughnessTexture.index=norm
        if mm.occlusionTexture: mm.occlusionTexture.index=norm
    mats+= [mb,ml,mh,mi]; ib,il,ih,ii=len(mats)-4,len(mats)-3,len(mats)-2,len(mats)-1
    prims=[]
    a=compact(Pout,N,UV,T,Fm); blob,pr=prim_from(g,blob,*a[:3],a[4],a[3],ib); prims.append(pr)
    a=compact(Pl,N,UV,T,Fl); blob,pr=prim_from(g,blob,*a[:3],a[4],a[3],il); prims.append(pr)
    Pin=P-N*0.0042
    a=compact(Pin,N,UV,T,Fin); blob,pr=prim_from(g,blob,*a[:3],a[4],a[3],ii); prims.append(pr)
    # buttons
    bp=[];bn=[];bu=[];bf=[];bt=[[] for _ in T]
    mainv=np.unique(Fm)
    for by in (y0-0.012, y0-0.085):
        cand=mainv[(np.abs(P[mainv,1]-by)<0.012)&(P[mainv,2]>cz)]
        j=cand[np.argmin(np.abs(P[cand,0]))]
        c=P[j]+N[j]*0.0035; n=N[j]/np.linalg.norm(N[j])
        a1=np.cross(n,[0,1,0]); a1/=np.linalg.norm(a1); a2=np.cross(n,a1)
        base_i=len(bp); R=0.0085; seg=16
        ring=[c+R*(np.cos(t)*a1+np.sin(t)*a2) for t in np.linspace(0,2*np.pi,seg,endpoint=False)]
        bp+= [c+n*0.0018]+ring; bn+=[n]*(seg+1); bu+=[[0,0]]*(seg+1)
        for s in range(seg): bf.append([base_i,base_i+1+s,base_i+1+(s+1)%seg])
        for ti,t in enumerate(T): bt[ti]+=[t[j]]*(seg+1)
    blob,pr=prim_from(g,blob,np.array(bp),np.array(bn),np.array(bu),np.array(bf),[np.array(x) for x in bt],ih); prims.append(pr)
    g.meshes.append(Mesh(name='Top_Blazer',primitives=prims,extras=copy.deepcopy(shirt.extras),weights=[0]*len(T)))
    g.nodes.append(Node(name='Top_Blazer',mesh=len(g.meshes)-1))
    g.scenes[0].nodes.append(len(g.nodes)-1)
    pad=(-len(blob))%4; blob+=b'\0'*pad
    g.buffers[0].byteLength=len(blob); g.set_binary_blob(bytes(blob))
    g.save_binary(out)
if __name__=='__main__':
    build(sys.argv[1],sys.argv[2])
