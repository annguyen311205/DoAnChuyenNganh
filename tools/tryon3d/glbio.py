import numpy as np, struct
from pygltflib import GLTF2
CT={5126:np.float32,5123:np.uint16,5125:np.uint32,5121:np.uint8}
NC={'SCALAR':1,'VEC2':2,'VEC3':3,'VEC4':4}
def read(g,ai):
    a=g.accessors[ai]; data=g.binary_blob()
    dt=CT[a.componentType]; n=NC[a.type]
    if a.bufferView is None:
        arr=np.zeros((a.count,n),dtype=dt)
    else:
        bv=g.bufferViews[a.bufferView]; off=(bv.byteOffset or 0)+(a.byteOffset or 0)
        arr=_dense(data,bv,off,dt,n,a.count)
    if a.sparse:
        sp=a.sparse; ib=g.bufferViews[sp.indices.bufferView]; vb=g.bufferViews[sp.values.bufferView]
        idx=np.frombuffer(data,dtype=CT[sp.indices.componentType],count=sp.count,offset=(ib.byteOffset or 0)+(sp.indices.byteOffset or 0))
        val=np.frombuffer(data,dtype=dt,count=sp.count*n,offset=(vb.byteOffset or 0)+(sp.values.byteOffset or 0)).reshape(sp.count,n)
        arr=arr.copy(); arr[idx]=val
    return arr.copy()
def _dense(data,bv,off,dt,n,count):
    if True:
        stride=bv.byteStride or (np.dtype(dt).itemsize*n)
    if stride==np.dtype(dt).itemsize*n:
        return np.frombuffer(data,dtype=dt,count=count*n,offset=off).reshape(count,n)
    return np.stack([np.frombuffer(data,dtype=dt,count=n,offset=off+i*stride) for i in range(count)])
def prim_data(g,pr):
    d={k:read(g,v) for k,v in pr.attributes.__dict__.items() if v is not None}
    d['indices']=read(g,pr.indices).reshape(-1,3)
    d['targets']=[{k:read(g,v) for k,v in t.items()} for t in (pr.targets or [])]
    return d
