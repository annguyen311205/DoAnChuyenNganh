"""Xóa các vết lõm (rốn, ngực) bị nướng sẵn vào texture áo và vùng túi kangaroo còn sót."""
import os, sys, io, copy, numpy as np, cv2
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from glbio import *
from PIL import Image
from pygltflib import BufferView, Image as GImage

def spot_mask(gray, k=31, thr=30, max_area=900):
    H = gray.shape[0]
    # chỉ xét vùng thân áo (nửa dưới texture), tránh mép nách/cổ tối sẵn
    dark = (gray < 150).astype(np.uint8)
    n0, l0, s0, _ = cv2.connectedComponentsWithStats(dark, 8)
    big = np.zeros_like(dark)
    for i in range(1, n0):
        if s0[i][4] > (H / 1024) ** 2 * 2500: big[l0 == i] = 1
    excl = cv2.dilate(big, np.ones((int(18 * H / 1024) | 1,) * 2, np.uint8)) > 0
    bh = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))
    m = ((bh > thr) & ~excl).astype(np.uint8)
    m[:int(H * 0.46)] = 0
    m[int(H * 0.925):] = 0
    n, lab, st, _ = cv2.connectedComponentsWithStats(m, 8)
    out = np.zeros_like(m)
    for i in range(1, n):
        x, y, w, h, a = st[i]
        if 6 <= a <= max_area and w < k * 1.6 and h < k * 1.6:
            out[lab == i] = 255
    return cv2.dilate(out, np.ones((5, 5), np.uint8))

def run(path, out, mats, pocket_box=None):
    g = GLTF2().load(path); blob = bytearray(g.binary_blob())
    def get(ti):
        t = g.textures[ti]; src = t.extensions['EXT_texture_webp']['source']; bv = g.bufferViews[g.images[src].bufferView]
        return np.array(Image.open(io.BytesIO(bytes(blob[bv.byteOffset:bv.byteOffset + bv.byteLength]))).convert('RGB'))
    def add(ti, arr):
        nonlocal blob
        b = io.BytesIO(); Image.fromarray(arr).save(b, 'WEBP', quality=90); raw = b.getvalue()
        blob += b'\0' * ((-len(blob)) % 4); off = len(blob); blob += raw
        g.bufferViews.append(BufferView(buffer=0, byteOffset=off, byteLength=len(raw)))
        g.images.append(GImage(bufferView=len(g.bufferViews) - 1, mimeType='image/webp'))
        t = copy.deepcopy(g.textures[ti]); t.source = None; t.extensions = {'EXT_texture_webp': {'source': len(g.images) - 1}}
        g.textures.append(t); return len(g.textures) - 1
    done = {}
    for m in g.materials:
        if m.name not in mats: continue
        pb = m.pbrMetallicRoughness
        bc, orm, nt = pb.baseColorTexture.index, pb.metallicRoughnessTexture.index, m.normalTexture.index
        key = (bc, orm, nt)
        if key not in done:
            B, O, Nn = get(bc), get(orm), get(nt)
            sb = B.shape[0] / 1024
            mb = spot_mask(cv2.cvtColor(B, cv2.COLOR_RGB2GRAY), int(31 * sb) | 1)
            mo = cv2.resize(spot_mask(O[:, :, 0], int(31 * O.shape[0] / 1024) | 1), (B.shape[1], B.shape[0]), interpolation=cv2.INTER_NEAREST)
            mask = cv2.bitwise_or(mb, mo)
            if pocket_box and m.name in pocket_box:
                y0, y1, x0, x1 = pocket_box[m.name]
                mask[int(y0 * sb):int(y1 * sb), int(x0 * sb):int(x1 * sb)] = 255
            def fix(arr):
                mm = cv2.resize(mask, (arr.shape[1], arr.shape[0]), interpolation=cv2.INTER_NEAREST)
                return cv2.inpaint(arr, mm, 7, cv2.INPAINT_TELEA)
            nN = Nn.copy()
            mmN = cv2.resize(mask, (Nn.shape[1], Nn.shape[0]), interpolation=cv2.INTER_NEAREST) > 0
            flat = cv2.GaussianBlur(Nn, (0, 0), 6)
            nN[mmN] = flat[mmN]
            done[key] = (add(bc, fix(B)), add(orm, fix(O)), add(nt, nN))
            print(path, m.name, 'spots px', int((mask > 0).sum()))
        nb, no, nn = done[key]
        pb.baseColorTexture.index = nb; pb.metallicRoughnessTexture.index = no
        if m.occlusionTexture: m.occlusionTexture.index = no
        m.normalTexture.index = nn
    blob += b'\0' * ((-len(blob)) % 4)
    g.buffers[0].byteLength = len(blob); g.set_binary_blob(bytes(blob)); g.save_binary(out)

if __name__ == '__main__':
    pb = {'M_Top_Sweater': (740, 950, 110, 420), 'M_Top_Jacket': (740, 950, 110, 420)}
    run(sys.argv[1], sys.argv[2], {'M_Top_Sweater', 'M_Top_Jacket', 'M_Top_TShirt', 'M_Top_Polo'}, pb)
