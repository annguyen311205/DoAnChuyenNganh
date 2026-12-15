"""Làm phẳng vết lõm rốn/ngực (do lưới áo bám theo cơ thể) ở mặt trước thân áo."""
import os, sys, numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from glbio import *
from build_blazer import add_arr

def run(path, out, names, iters=25):
    g = GLTF2().load(path); blob = bytearray(g.binary_blob())
    for n in g.nodes:
        if n.name not in names or n.mesh is None: continue
        pr = g.meshes[n.mesh].primitives[0]
        P = read(g, pr.attributes.POSITION).astype(np.float64); N = read(g, pr.attributes.NORMAL).astype(np.float64)
        F = read(g, pr.indices).reshape(-1, 3)
        key = np.round(P / 2e-5).astype(np.int64); uk, wid = np.unique(key, axis=0, return_inverse=True); wid = wid.ravel()
        W = len(uk); Q = np.zeros((W, 3)); np.add.at(Q, wid, P); Q /= np.bincount(wid, minlength=W)[:, None]
        WF = wid[F]
        nb = [set() for _ in range(W)]
        for a, b, c in WF:
            nb[a].update((b, c)); nb[b].update((a, c)); nb[c].update((a, b))
        hem = Q[np.abs(Q[:, 0]) < 0.12, 1].min()
        cz = np.median(Q[(np.abs(Q[:, 0]) < 0.1) & (np.abs(Q[:, 1] - 1.15) < 0.05), 2])
        # trọng số vùng: mặt trước thân áo, mờ dần ra biên
        wy = np.clip((Q[:, 1] - (hem + 0.03)) / 0.04, 0, 1) * np.clip((1.36 - Q[:, 1]) / 0.05, 0, 1)
        wx = np.clip((0.165 - np.abs(Q[:, 0])) / 0.04, 0, 1)
        wz = np.clip((Q[:, 2] - (cz - 0.06)) / 0.05, 0, 1)
        w = wy * wx * wz
        idx = np.where(w > 0)[0]
        nbl = {i: np.array(sorted(nb[i])) for i in idx}
        X = Q.copy()
        for it in range(iters):
            for lam in (0.5, -0.53):
                L = np.zeros_like(X)
                for i in idx:
                    L[i] = X[nbl[i]].mean(0) - X[i]
                X[idx] += lam * w[idx, None] * L[idx]
        newP = X[wid]
        # pháp tuyến mới
        fn = np.cross(X[WF[:, 1]] - X[WF[:, 0]], X[WF[:, 2]] - X[WF[:, 0]])
        VN = np.zeros((W, 3)); [np.add.at(VN, WF[:, k], fn) for k in range(3)]
        VN /= np.linalg.norm(VN, axis=1, keepdims=True) + 1e-12
        newN = N.copy(); ch = w[wid] > 0
        blend = w[wid][:, None]
        newN[ch] = (N[ch] * (1 - blend[ch]) + VN[wid][ch] * blend[ch])
        newN /= np.linalg.norm(newN, axis=1, keepdims=True) + 1e-12
        blob, a = add_arr(g, blob, newP.astype(np.float32), 34962, True); pr.attributes.POSITION = a
        blob, a = add_arr(g, blob, newN.astype(np.float32), 34962); pr.attributes.NORMAL = a
        print(path, n.name, 'smoothed verts', len(idx), 'max move mm', round(np.abs(X - Q).max() * 1000, 1))
    blob += b'\0' * ((-len(blob)) % 4)
    g.buffers[0].byteLength = len(blob); g.set_binary_blob(bytes(blob)); g.save_binary(out)

if __name__ == '__main__':
    run(sys.argv[1], sys.argv[2], set(sys.argv[3].split(',')))
