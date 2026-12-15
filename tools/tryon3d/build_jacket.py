import os
import sys, copy, numpy as np
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from glbio import *
from build_blazer import add_arr, prim_from, compact
from pygltflib import Mesh, Node, Material, PbrMetallicRoughness
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
def build(path,out,name='Top_Jacket',zipper=True):
    g=GLTF2().load(path); blob=bytearray(g.binary_blob())
    byname={n.name:n for n in g.nodes}
    if name in byname: return
    hood=g.meshes[byname['Top_Hoodie'].mesh]
    d=prim_data(g,hood.primitives[0]); P=d['POSITION'].astype(np.float64); N=d['NORMAL'].astype(np.float64); UV=d['TEXCOORD_0']; F=d['indices']
    T=[t['POSITION'].astype(np.float64) for t in d['targets']]
    V=len(P); r=np.concatenate([F[:,0],F[:,1],F[:,2]]); c=np.concatenate([F[:,1],F[:,2],F[:,0]])
    nc,lab=connected_components(coo_matrix((np.ones(len(r)),(r,c)),shape=(V,V)),directed=False)
    drop=set()
    for k in range(nc):
        s=lab==k; n_=s.sum()
        if 500<n_<800 and P[s,2].min()<-0.17 and P[s,1].min()>1.38: drop.add(k)   # mũ trùm
        if 100<n_<300 and P[s,2].min()>0.06 and P[s,1].max()<1.2 and np.abs(P[s,0]).max()<0.12: drop.add(k)
        if n_<=8 and P[s,2].min()>0.075 and P[s,1].max()<1.14 and np.abs(P[s,0]).max()<0.118: drop.add(k)   # đường may viền túi  # túi kangaroo
    Fk=F[~np.isin(lab[F[:,0]],list(drop))]
    P=P+N*0.002
    base=[i for i,m in enumerate(g.materials) if m.name=='M_Top_Hoodie'][0]
    mj=copy.deepcopy(g.materials[base]); mj.name='M_'+name; mj.doubleSided=True
    mz=Material(name='Trim_Zipper',doubleSided=True,pbrMetallicRoughness=PbrMetallicRoughness(baseColorFactor=[0.10,0.10,0.11,1],metallicFactor=0.45,roughnessFactor=0.55))
    # texture riêng: xóa dây rút & túi kangaroo vẽ sẵn của áo hoodie, thêm đường may khóa kéo
    import io, cv2
    from PIL import Image
    from pygltflib import Image as GImage, BufferView
    def get_img(ti):
        t=g.textures[ti]; src=t.extensions['EXT_texture_webp']['source']; bv=g.bufferViews[g.images[src].bufferView]
        return np.array(Image.open(io.BytesIO(bytes(blob[bv.byteOffset:bv.byteOffset+bv.byteLength]))).convert('RGB'))
    def add_tex(ti, arr):
        nonlocal blob
        buf=io.BytesIO(); Image.fromarray(arr).save(buf,'WEBP',quality=90); raw=buf.getvalue()
        pad=(-len(blob))%4; blob+=b'\0'*pad; off=len(blob); blob+=raw
        g.bufferViews.append(BufferView(buffer=0,byteOffset=off,byteLength=len(raw)))
        g.images.append(GImage(bufferView=len(g.bufferViews)-1,mimeType='image/webp'))
        t=copy.deepcopy(g.textures[ti]); t.source=None; t.extensions={'EXT_texture_webp':{'source':len(g.images)-1}}
        g.textures.append(t); return len(g.textures)-1
    boxes=[(470,690,180,340),(740,950,110,420)]   # (y0,y1,x0,x1) theo ảnh 1024
    def clean(arr, is_normal):
        sc=arr.shape[0]/1024; mask=np.zeros(arr.shape[:2],np.uint8)
        for y0,y1,x0,x1 in boxes:
            sub=arr[int(y0*sc):int(y1*sc),int(x0*sc):int(x1*sc)]
            mm=(np.abs(sub.astype(int)-[128,128,255]).sum(2)>10) if is_normal else (cv2.cvtColor(sub,cv2.COLOR_RGB2GRAY)<205)
            mask[int(y0*sc):int(y1*sc),int(x0*sc):int(x1*sc)]=mm.astype(np.uint8)*255
        mask=cv2.dilate(mask,np.ones((9,9),np.uint8))
        return cv2.inpaint(arr,mask,9,cv2.INPAINT_TELEA)
    bc=g.materials[base].pbrMetallicRoughness.baseColorTexture.index; nt=g.materials[base].normalTexture.index
    mj.pbrMetallicRoughness.baseColorTexture.index=add_tex(bc,clean(get_img(bc),False))
    mj.normalTexture.index=add_tex(nt,clean(get_img(nt),True))
    orm=g.materials[base].pbrMetallicRoughness.metallicRoughnessTexture.index
    def clean_orm(arr):
        sc=arr.shape[0]/1024; mask=np.zeros(arr.shape[:2],np.uint8)
        for y0,y1,x0,x1 in boxes:
            sub=arr[int(y0*sc):int(y1*sc),int(x0*sc):int(x1*sc),0].astype(int)
            mask[int(y0*sc):int(y1*sc),int(x0*sc):int(x1*sc)]=((sub<np.median(sub)-12)).astype(np.uint8)*255
        mask=cv2.dilate(mask,np.ones((9,9),np.uint8))
        return cv2.inpaint(arr,mask,9,cv2.INPAINT_TELEA)
    nidx=add_tex(orm,clean_orm(get_img(orm)))
    mj.pbrMetallicRoughness.metallicRoughnessTexture.index=nidx
    if mj.occlusionTexture: mj.occlusionTexture.index=nidx
    g.materials+= [mj,mz]; ij,iz=len(g.materials)-2,len(g.materials)-1
    prims=[]
    a=compact(P,N,UV,T,Fk); blob,pr=prim_from(g,blob,*a[:3],a[4],a[3],ij); prims.append(pr)
    if not zipper:
        return finish(g,blob,hood,T,name,prims,out,drop)
    # khóa kéo giữa thân trước
    used=np.unique(Fk); front=used[(np.abs(P[used,0])<0.012)&(P[used,2]>0.03)]
    ys=np.linspace(P[front,1].min()+0.01, P[front,1].max()-0.005, 60)
    zp=[];zn=[];zt=[[] for _ in T]
    for y in ys:
        cand=front[np.abs(P[front,1]-y)<0.02]
        if len(cand)==0: continue
        j=cand[np.argmin(np.abs(P[cand,0])+np.abs(P[cand,1]-y)*0.5)]
        n=N[j]/np.linalg.norm(N[j]); cpos=np.array([0.0,y,P[j,2]])+n*0.0045
        for sx in (-0.0055,0.0055):
            zp.append(cpos+[sx,0,0]); zn.append(n)
            for ti,t in enumerate(T): zt[ti].append(t[j])
    zp=np.array(zp); m=len(zp)//2
    zf=[]
    for i in range(m-1):
        a0,a1,b0,b1=2*i,2*i+1,2*i+2,2*i+3
        zf+= [[a0,b0,a1],[a1,b0,b1]]
    blob,pr=prim_from(g,blob,zp,np.array(zn),np.zeros((len(zp),2)),np.array(zf),[np.array(x) for x in zt],iz); prims.append(pr)
    return finish(g,blob,hood,T,name,prims,out,drop)

def finish(g,blob,hood,T,name,prims,out,drop):
    g.meshes.append(Mesh(name=name,primitives=prims,extras=copy.deepcopy(hood.extras),weights=[0]*len(T)))
    g.nodes.append(Node(name=name,mesh=len(g.meshes)-1)); g.scenes[0].nodes.append(len(g.nodes)-1)
    pad=(-len(blob))%4; blob+=b'\0'*pad
    g.buffers[0].byteLength=len(blob); g.set_binary_blob(bytes(blob)); g.save_binary(out)
    print(out,name,'dropped comps',drop)
if __name__=='__main__':
    tmp=sys.argv[2]+'.tmp.glb'
    build(sys.argv[1],tmp,'Top_Jacket',True)
    build(tmp,sys.argv[2],'Top_Sweater',False)
    os.remove(tmp)
