import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

/**
 * Môi trường phản chiếu kiểu studio chụp ảnh thời trang: phòng xám ấm + các tấm softbox lớn
 * (chính, phụ, viền, trần). Dùng làm ánh sáng IBL cho da và vải thay cho RoomEnvironment mặc định.
 */
function createStudioEnvironmentScene() {
  const env = new THREE.Scene();
  const room = new THREE.Mesh(
    new THREE.BoxGeometry(12, 8, 12),
    new THREE.MeshBasicMaterial({ color: 0xb0a89c, side: THREE.BackSide })
  );
  room.position.y = 3;
  env.add(room);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(12, 12), new THREE.MeshBasicMaterial({ color: 0x8a7b68 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.95;
  env.add(floor);
  const box = (w, h, color, intensity, pos, lookAt = [0, 1, 0]) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide })
    );
    m.position.set(...pos);
    m.lookAt(...lookAt);
    env.add(m);
  };
  box(3.2, 4.2, 0xfff1dc, 6.0, [3.2, 2.6, 3.4]);      // softbox chính (trước-phải)
  box(3.6, 3.6, 0xe6eefa, 2.2, [-4.0, 1.8, 2.2]);     // tấm hắt sáng phụ (trái)
  box(1.4, 4.6, 0xfff4e6, 4.5, [-1.4, 2.4, -4.2]);    // đèn viền sau
  box(1.4, 4.6, 0xfff4e6, 3.2, [2.2, 2.4, -4.0]);
  box(5.0, 5.0, 0xffffff, 1.6, [0, 5.6, 0.6], [0, 0, 0.6]); // trần khuếch tán
  return env;
}

/** Máy yếu / điện thoại: tắt hậu kỳ để giữ mượt */
function preferLowQuality() {
  try {
    const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    const cores = navigator.hardwareConcurrency || 4;
    return coarse || cores <= 2;
  } catch { return false; }
}

const glbBufferCache = new Map();
const imageColorCache = new Map();
const compositeTextureCache = new Map();

function normalizeViText(str = '') {
  return String(str || '').toLowerCase().replace(/đ/g, 'd').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function calibrateTextileColorHex(hex) {
  if (!hex || typeof hex !== 'string') return '#F4F5F7';
  try {
    const c = new THREE.Color(hex);
    const hsl = { h: 0, s: 0, l: 0 };
    c.getHSL(hsl);
    // Soften overly neon CSS hexes into natural dyed cloth while keeping neutral/pastel/dark tones realistic
    if (hsl.s > 0.56) {
      hsl.s = 0.56 + (hsl.s - 0.56) * 0.28;
    }
    if (hsl.l < 0.06) {
      hsl.l = 0.06;
    } else if (hsl.l > 0.96) {
      hsl.l = 0.96;
    }
    c.setHSL(hsl.h, hsl.s, hsl.l);
    return `#${c.getHexString()}`;
  } catch {
    return hex;
  }
}

function inferColorHexFromProductName(name = '') {
  const n = normalizeViText(name);
  const rules = [
    ['xam sang', '#CBD1D9'], ['ghi sang', '#CBD1D9'], ['xam dam', '#4B5563'], ['xam', '#9CA3AF'], ['ghi', '#9CA3AF'],
    ['xanh navy', '#213552'], ['navy', '#213552'], ['xanh than', '#1E2C44'],
    ['xanh jean', '#44688F'], ['denim', '#44688F'], ['xanh duong', '#2E5A88'], ['xanh baby', '#8EB2D9'],
    ['xanh reu', '#3D4F2F'], ['olive', '#4B5D36'], ['xanh la nhat', '#7CA88A'], ['xanh mint', '#86B8A8'], ['xanh la', '#2D5A3C'],
    ['trang kem', '#F4EFE6'], ['trang', '#F4F5F7'], ['white', '#F4F5F7'],
    ['den', '#23252A'], ['black', '#23252A'],
    ['do do', '#78242A'], ['burgundy', '#78242A'], ['do', '#9E2A2B'],
    ['hong', '#C87A92'], ['nau bo', '#8E5830'], ['nau', '#63432B'],
    ['be', '#E3D6C0'], ['beige', '#E3D6C0'], ['kem', '#EBE1CE'],
    ['vang', '#C99A2E'], ['cam', '#C25928'], ['tim', '#5D4B7A']
  ];
  for (const [kw, hex] of rules) {
    if (n.includes(kw)) return hex;
  }
  return null;
}

async function sampleProductImageHex(imageUrl) {
  if (!imageUrl || imageUrl.includes('no-image.png')) return null;
  if (imageColorCache.has(imageUrl)) return imageColorCache.get(imageUrl);
  const promise = new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const w = 64, h = 64;
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, w, h);
        // Sample center garment bounding box (22%..78% X, 26%..76% Y)
        const data = ctx.getImageData(14, 16, 36, 32).data;
        const bins = new Map();
        const fallbackBins = new Map();
        const addBin = (map, r, g, b) => {
          const qr = Math.floor(r / 20), qg = Math.floor(g / 20), qb = Math.floor(b / 20);
          const key = `${qr},${qg},${qb}`;
          const cur = map.get(key) || { r: 0, g: 0, b: 0, n: 0 };
          cur.r += r; cur.g += g; cur.b += b; cur.n += 1;
          map.set(key, cur);
        };
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
          if (a < 180) continue;
          // Ignore near-pure-white studio backdrop only (preserve cream & light-heather gray fabrics!)
          const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
          if (r > 246 && g > 246 && b > 246) continue;
          if ((maxC - minC) < 6 && (r + g + b) / 3 > 238) continue;
          addBin(fallbackBins, r, g, b);
          // Skip warm human skin tones when possible so model arms/neck don't skew garment color
          const isSkin = r > 155 && g > 100 && b > 70 && r > g && g > b && (r - b) > 22 && (r - b) < 95;
          if (!isSkin) addBin(bins, r, g, b);
        }
        const active = bins.size > 0 ? bins : fallbackBins;
        let best = null;
        for (const bucket of active.values()) {
          if (!best || bucket.n > best.n) best = bucket;
        }
        if (!best || best.n < 8) { resolve(null); return; }
        const toHex = (v) => Math.min(255, Math.max(0, Math.round(v / best.n))).toString(16).padStart(2, '0');
        resolve(`#${toHex(best.r)}${toHex(best.g)}${toHex(best.b)}`);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = imageUrl;
  });
  const res = await promise;
  imageColorCache.set(imageUrl, res);
  return res;
}

function loadImageElement(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

// =====================================================================
// IN ẢNH SẢN PHẨM THẬT LÊN MẶT TRƯỚC ÁO/QUẦN 3D
// Tách nền ảnh chụp sản phẩm (ảnh trải phẳng/ma-nơ-canh), lấy đúng hình in, logo,
// túi, khóa kéo... rồi chiếu thẳng lên mặt trước khuôn 3D để đồ mặc giống ảnh nhất.
// =====================================================================
const productPrintCache = new Map();

function _colorDist(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

async function analyzeProductPhoto(imageUrl) {
  if (!imageUrl || imageUrl.includes('no-image.png')) return null;
  if (productPrintCache.has(imageUrl)) return productPrintCache.get(imageUrl);
  const job = (async () => {
    let img;
    try { img = await loadImageElement(imageUrl); } catch { return null; }
    const maxSide = 360;
    const sc = Math.min(1, maxSide / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
    const W = Math.max(16, Math.round((img.naturalWidth || img.width) * sc));
    const H = Math.max(16, Math.round((img.naturalHeight || img.height) * sc));
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, W, H);
    let data;
    try { data = ctx.getImageData(0, 0, W, H).data; } catch { return null; }
    const N = W * H;
    const R = new Uint8Array(N), G = new Uint8Array(N), B = new Uint8Array(N);
    for (let i = 0; i < N; i++) { R[i] = data[i * 4]; G[i] = data[i * 4 + 1]; B[i] = data[i * 4 + 2]; }

    // Màu nền = trung vị viền ảnh
    const border = [];
    for (let x = 0; x < W; x++) { border.push(x, (H - 1) * W + x); }
    for (let y = 0; y < H; y++) { border.push(y * W, y * W + W - 1); }
    const med = (arr) => { const a = arr.slice().sort((p, q) => p - q); return a[a.length >> 1]; };
    const bgR = med(border.map((i) => R[i])), bgG = med(border.map((i) => G[i])), bgB = med(border.map((i) => B[i]));
    const bgLum = (bgR + bgG + bgB) / 3;
    // Ảnh có nền tối/nhiễu (ảnh đường phố, người mẫu ngoài trời) -> chỉ lấy màu
    const borderNoise = border.reduce((acc, i) => acc + _colorDist(R[i], G[i], B[i], bgR, bgG, bgB), 0) / border.length;
    if (bgLum < 150 || borderNoise > 22) return { hex: null, texture: null, reason: 'busy-background' };

    // Tách nền: (1) tìm đường viền sản phẩm bằng độ chênh sáng, làm dày viền để bịt khe hở;
    // (2) loang nền từ mép ảnh không vượt qua viền; (3) đối xứng trái-phải để vá chỗ áo trắng trùng màu nền.
    const lum = new Float32Array(N);
    for (let i = 0; i < N; i++) lum[i] = (R[i] + G[i] + B[i]) / 3;
    let bar = new Uint8Array(N);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const gx = x < W - 1 ? Math.abs(lum[i + 1] - lum[i]) : 0;
        const gy = y < H - 1 ? Math.abs(lum[i + W] - lum[i]) : 0;
        if (gx > 2.5 || gy > 2.5) bar[i] = 1;
      }
    }
    const dilate = (src, iters) => {
      let cur = src;
      for (let k = 0; k < iters; k++) {
        const nx = new Uint8Array(N);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const i = y * W + x;
          if (cur[i] || (x > 0 && cur[i - 1]) || (x < W - 1 && cur[i + 1]) || (y > 0 && cur[i - W]) || (y < H - 1 && cur[i + W])) nx[i] = 1;
        }
        cur = nx;
      }
      return cur;
    };
    bar = dilate(bar, 3);
    const bgDist = new Float32Array(N);
    for (let i = 0; i < N; i++) bgDist[i] = _colorDist(R[i], G[i], B[i], bgR, bgG, bgB);
    const floodFromBorder = (passable) => {
      const out = new Uint8Array(N);
      const st = [];
      for (const i of border) if (passable(i) && !out[i]) { out[i] = 1; st.push(i); }
      while (st.length) {
        const i = st.pop();
        const x = i % W, y = (i / W) | 0;
        if (x > 0 && !out[i - 1] && passable(i - 1)) { out[i - 1] = 1; st.push(i - 1); }
        if (x < W - 1 && !out[i + 1] && passable(i + 1)) { out[i + 1] = 1; st.push(i + 1); }
        if (y > 0 && !out[i - W] && passable(i - W)) { out[i - W] = 1; st.push(i - W); }
        if (y < H - 1 && !out[i + W] && passable(i + W)) { out[i + W] = 1; st.push(i + W); }
      }
      return out;
    };
    let isBg = floodFromBorder((i) => !bar[i] && bgDist[i] < 60);
    const near = dilate(isBg, 3);
    for (let i = 0; i < N; i++) if (near[i] && bgDist[i] < 25) isBg[i] = 1;
    // đối xứng trái-phải quanh tâm sản phẩm
    {
      let sx = 0, sn = 0;
      for (let i = 0; i < N; i++) if (!isBg[i]) { sx += i % W; sn++; }
      if (sn > 0) {
        const cx2 = Math.round((2 * sx) / sn);
        const garment = new Uint8Array(N);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const i = y * W + x;
          if (!isBg[i]) { garment[i] = 1; const mx = cx2 - x; if (mx >= 0 && mx < W) garment[y * W + mx] = 1; }
        }
        isBg = floodFromBorder((i) => !garment[i]);   // lấp luôn lỗ hổng bên trong
      }
    }

    // Khung bao sản phẩm + kiểm tra ảnh có người mẫu (da người chiếm nhiều)
    let x0 = W, y0 = H, x1 = -1, y1 = -1, cnt = 0, skin = 0;
    const rowCnt = new Uint32Array(H), colCnt = new Uint32Array(W);
    for (let i = 0; i < N; i++) {
      if (isBg[i]) continue;
      const x = i % W, y = (i / W) | 0;
      rowCnt[y]++; colCnt[x]++; cnt++;
      const r = R[i], g = G[i], b = B[i];
      if (r > 95 && g > 40 && b > 20 && r > g && g > b && (r - b) > 25 && (r - g) > 12 && (r - b) < 120) skin++;
    }
    if (cnt < N * 0.06) return { hex: null, texture: null, reason: 'no-garment' };
    const minRow = W * 0.02, minCol = H * 0.02;
    for (let y = 0; y < H; y++) if (rowCnt[y] > minRow) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    for (let x = 0; x < W; x++) if (colCnt[x] > minCol) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
    if (x1 <= x0 || y1 <= y0) return null;

    // Màu chủ đạo của vải (bỏ da người & điểm quá sáng/tối như logo, bóng đổ)
    const bins = new Map();
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = y * W + x;
        if (isBg[i]) continue;
        const r = R[i], g = G[i], b = B[i];
        if (r > 95 && g > 40 && b > 20 && r > g && g > b && (r - b) > 25 && (r - g) > 12 && (r - b) < 120) continue;
        const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
        const cur = bins.get(key) || { r: 0, g: 0, b: 0, n: 0 };
        cur.r += r; cur.g += g; cur.b += b; cur.n++;
        bins.set(key, cur);
      }
    }
    let best = null;
    for (const v of bins.values()) if (!best || v.n > best.n) best = v;
    const toHex = (v) => Math.min(255, Math.max(0, Math.round(v / best.n))).toString(16).padStart(2, '0');
    const hex = best ? `#${toHex(best.r)}${toHex(best.g)}${toHex(best.b)}` : null;

    // Ảnh bị cắt khung (người mẫu mặc, ảnh cận chất liệu) -> sản phẩm chạm mép ảnh -> không in, chỉ lấy màu
    let edgeHits = 0;
    for (let x = 0; x < W; x++) { if (!isBg[x]) edgeHits++; if (!isBg[(H - 1) * W + x]) edgeHits++; }
    for (let y = 0; y < H; y++) { if (!isBg[y * W]) edgeHits++; if (!isBg[y * W + W - 1]) edgeHits++; }
    const touchesFrame = edgeHits > (W + H) * 2 * 0.03;
    const isModelPhoto = skin / cnt > 0.07 || touchesFrame;
    if (isModelPhoto) return { hex, texture: null, reason: 'model-photo' };

    // Ảnh in: cắt theo khung sản phẩm, nền -> trong suốt (mép mềm)
    const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
    const out = document.createElement('canvas');
    const upscale = Math.min(4, 1024 / Math.max(cw, ch));
    out.width = Math.round(cw * upscale); out.height = Math.round(ch * upscale);
    const octx = out.getContext('2d');
    octx.imageSmoothingQuality = 'high';
    // Vẽ từ ảnh gốc độ phân giải cao để giữ chữ/logo sắc nét
    const fx = (img.naturalWidth || img.width) / W, fy = (img.naturalHeight || img.height) / H;
    octx.drawImage(img, x0 * fx, y0 * fy, cw * fx, ch * fy, 0, 0, out.width, out.height);
    const maskCv = document.createElement('canvas');
    maskCv.width = cw; maskCv.height = ch;
    const mctx = maskCv.getContext('2d');
    const md = mctx.createImageData(cw, ch);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const i = (y + y0) * W + (x + x0);
        md.data[(y * cw + x) * 4 + 3] = isBg[i] ? 0 : 255;
      }
    }
    mctx.putImageData(md, 0, 0);
    // co viền mặt nạ 2px để không dính quầng sáng của nền ảnh vào áo
    {
      let er = new Uint8Array(cw * ch);
      for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) er[y * cw + x] = md.data[(y * cw + x) * 4 + 3] ? 1 : 0;
      for (let k = 0; k < 2; k++) {
        const nx = new Uint8Array(cw * ch);
        for (let y = 1; y < ch - 1; y++) for (let x = 1; x < cw - 1; x++) {
          const i = y * cw + x;
          nx[i] = er[i] && er[i - 1] && er[i + 1] && er[i - cw] && er[i + cw] ? 1 : 0;
        }
        er = nx;
      }
      for (let i = 0; i < cw * ch; i++) md.data[i * 4 + 3] = er[i] ? 255 : 0;
      mctx.putImageData(md, 0, 0);
    }
    octx.globalCompositeOperation = 'destination-in';
    octx.filter = 'blur(1.2px)';
    octx.drawImage(maskCv, 0, 0, out.width, out.height);
    octx.filter = 'none';
    octx.globalCompositeOperation = 'source-over';

    // Ước lượng bề ngang THÂN áo trong ảnh (bỏ phần tay áo hai bên) ở vùng dưới nách
    const runs = [];
    for (let y = Math.round(y0 + ch * 0.58); y <= Math.round(y0 + ch * 0.86); y += 2) {
      const cx = Math.round((x0 + x1) / 2);
      if (isBg[y * W + cx]) continue;
      let a = cx, b = cx;
      while (a > x0 && !isBg[y * W + a - 1]) a--;
      while (b < x1 && !isBg[y * W + b + 1]) b++;
      runs.push([(a - x0) / cw, (b - x0) / cw]);
    }
    let torsoU0 = 0, torsoU1 = 1;
    if (runs.length >= 4) {
      const l = runs.map((r) => r[0]).sort((p, q) => p - q), r = runs.map((r) => r[1]).sort((p, q) => p - q);
      torsoU0 = l[l.length >> 1]; torsoU1 = r[r.length >> 1];
      if (torsoU1 - torsoU0 < 0.25) { torsoU0 = 0; torsoU1 = 1; }
    }

    const tex = new THREE.CanvasTexture(out);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    return { hex, texture: tex, aspect: cw / ch, torsoU0, torsoU1, reason: 'ok' };
  })();
  productPrintCache.set(imageUrl, job);
  return job;
}

function hexDistance(a, b) {
  try {
    const ca = new THREE.Color(a), cb = new THREE.Color(b);
    return _colorDist(ca.r * 255, ca.g * 255, ca.b * 255, cb.r * 255, cb.g * 255, cb.b * 255);
  } catch { return 999; }
}

// Gắn shader chiếu ảnh sản phẩm vào vật liệu vải (giữ nếp gấp, bóng đổ của vải 3D)
function installPrintProjection(material) {
  if (material.userData.printUniforms) return material.userData.printUniforms;
  const uniforms = {
    uPrintMap: { value: null },
    uPrintRect: { value: new THREE.Vector4(0, 0, 1, 1) },
    uPrintOn: { value: 0 },
    uPrintClipX: { value: 10 },
    uMapStrength: { value: 1 }
  };
  material.userData.printUniforms = uniforms;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPrintPos;\nvarying vec3 vPrintN;')
      .replace('#include <morphtarget_vertex>', '#include <morphtarget_vertex>\nvPrintPos = transformed;\nvPrintN = objectNormal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uPrintMap;\nuniform vec4 uPrintRect;\nuniform float uPrintOn;\nuniform float uPrintClipX;\nuniform float uMapStrength;\nvarying vec3 vPrintPos;\nvarying vec3 vPrintN;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        #ifdef USE_MAP
          // Giảm vết bẩn/AO nướng sẵn trong texture để vải màu sáng trông sạch như vải thật
          diffuseColor.rgb = diffuse * mix(vec3(0.9), sampledDiffuseColor.rgb, uMapStrength);
        #endif
        if (uPrintOn > 0.5) {
          vec2 puv = (vPrintPos.xy - uPrintRect.xy) / uPrintRect.zw;
          float clipX = 1.0 - smoothstep(uPrintClipX * 0.96, uPrintClipX * 1.06, abs(vPrintPos.x));
          float insideRect = step(0.0, puv.x) * step(puv.x, 1.0) * step(0.0, puv.y) * step(puv.y, 1.0);
          float facing = smoothstep(-0.05, 0.30, normalize(vPrintN).z) * (gl_FrontFacing ? 1.0 : 0.0);
          vec4 pc = texture2D(uPrintMap, clamp(puv, 0.0, 1.0));
          float shade = 1.0;
          #ifdef USE_MAP
            shade = clamp(dot(mix(vec3(0.9), sampledDiffuseColor.rgb, uMapStrength), vec3(0.3333)) / 0.86, 0.45, 1.06);
          #endif
          float a = smoothstep(0.35, 0.9, pc.a) * clipX * insideRect * facing;
          diffuseColor.rgb = mix(diffuseColor.rgb, pc.rgb * shade, a);
        }`);
  };
  material.customProgramCacheKey = () => 'print-projection-v3';
  material.needsUpdate = true;
  return uniforms;
}

async function createCompositedFabricTexture(intrinsicMap, patternUrl, repeatCount = 4) {
  const key = `${intrinsicMap?.uuid || 'none'}::${patternUrl}::${repeatCount}`;
  if (compositeTextureCache.has(key)) return compositeTextureCache.get(key);
  const patImg = await loadImageElement(patternUrl);
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  // Layer 1: real CLO3D folds, seams & pocket shading (intrinsicMap)
  ctx.fillStyle = '#EAEAEA';
  ctx.fillRect(0, 0, size, size);
  const baseImg = intrinsicMap?.image;
  if (baseImg && (baseImg.width || baseImg.naturalWidth)) {
    ctx.drawImage(baseImg, 0, 0, size, size);
  }

  // Layer 2: multiply-blend tiled fabric pattern cleanly onto CLO3D folds
  const tile = Math.max(32, Math.round(size / repeatCount));
  const patCanvas = document.createElement('canvas');
  patCanvas.width = tile;
  patCanvas.height = tile;
  patCanvas.getContext('2d').drawImage(patImg, 0, 0, tile, tile);

  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.globalAlpha = 0.62;
  const pat = ctx.createPattern(patCanvas, 'repeat');
  if (pat) {
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, size, size);
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  compositeTextureCache.set(key, tex);
  return tex;
}

const FABRIC_PBR = {
  cotton:  { roughness: 0.86, metalness: 0.00, bumpScale: 0.0045 },
  denim:   { roughness: 0.92, metalness: 0.00, bumpScale: 0.0075 },
  wool:    { roughness: 0.95, metalness: 0.00, bumpScale: 0.0095 },
  silk:    { roughness: 0.28, metalness: 0.06, bumpScale: 0.0018 },
  leather: { roughness: 0.40, metalness: 0.08, bumpScale: 0.0065 }
};

function createProceduralFabricBumpTexture(fabricType = 'cotton') {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);

  if (fabricType === 'denim') {
    ctx.strokeStyle = '#d4d4d4';
    ctx.lineWidth = 3;
    for (let i = -size; i < size * 2; i += 8) {
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + size, size); ctx.stroke();
    }
    ctx.strokeStyle = '#3f3f3f';
    ctx.lineWidth = 1.5;
    for (let i = -size; i < size * 2; i += 8) {
      ctx.beginPath(); ctx.moveTo(i + 4, 0); ctx.lineTo(i + size + 4, size); ctx.stroke();
    }
  } else if (fabricType === 'wool') {
    ctx.lineWidth = 2.5;
    for (let y = 0; y < size; y += 10) {
      for (let x = 0; x < size; x += 12) {
        ctx.strokeStyle = '#e5e5e5';
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 6, y + 8); ctx.lineTo(x + 12, y); ctx.stroke();
        ctx.strokeStyle = '#404040';
        ctx.beginPath(); ctx.moveTo(x, y + 3); ctx.lineTo(x + 6, y + 11); ctx.lineTo(x + 12, y + 3); ctx.stroke();
      }
    }
  } else if (fabricType === 'leather') {
    for (let y = 0; y < size; y += 8) {
      for (let x = 0; x < size; x += 8) {
        const jx = ((x * 17 + y * 31) % 5) - 2;
        const jy = ((x * 29 + y * 13) % 5) - 2;
        const grad = ctx.createRadialGradient(x + 4 + jx, y + 4 + jy, 0.5, x + 4 + jx, y + 4 + jy, 4.2);
        grad.addColorStop(0, '#dfdfdf');
        grad.addColorStop(1, '#4a4a4a');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(x + 4 + jx, y + 4 + jy, 4.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (fabricType === 'silk') {
    for (let y = 0; y < size; y += 2) {
      ctx.fillStyle = (y % 4 === 0) ? '#9a9a9a' : '#747474';
      ctx.fillRect(0, y, size, 1);
    }
  } else {
    // cotton plain weave
    for (let y = 0; y < size; y += 4) {
      for (let x = 0; x < size; x += 4) {
        const alt = ((x + y) / 4) % 2 === 0;
        ctx.fillStyle = alt ? '#b8b8b8' : '#585858';
        ctx.fillRect(x, y, 3, 3);
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(16, 16);
  tex.needsUpdate = true;
  return tex;
}

function createSkinMicroPoreNormalTexture() {
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  // Deterministic procedural micro-pore skin heightfield -> tangent-space normal map
  const h = new Float32Array(size * size);
  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < size * size; i++) {
    const r = rand();
    // Subtle pores + micro grain
    h[i] = (r < 0.08 ? -0.65 : (r - 0.5) * 0.35);
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const ym = (y - 1 + size) % size;
      const yp = (y + 1) % size;
      const dx = (h[y * size + xp] - h[y * size + xm]) * 0.65;
      const dy = (h[yp * size + x] - h[ym * size + x]) * 0.65;
      const len = Math.hypot(-dx, -dy, 1.0) || 1.0;
      const nx = (-dx / len) * 0.5 + 0.5;
      const ny = (-dy / len) * 0.5 + 0.5;
      const nz = (1.0 / len) * 0.5 + 0.5;
      const idx = (y * size + x) * 4;
      data[idx] = Math.round(nx * 255);
      data[idx + 1] = Math.round(ny * 255);
      data[idx + 2] = Math.round(nz * 255);
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(28, 28);
  tex.needsUpdate = true;
  return tex;
}

function createRadialStudioBackdropTexture(centerHex = '#EAD9C2', edgeHex = '#D2B793') {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(size * 0.5, size * 0.42, size * 0.08, size * 0.5, size * 0.5, size * 0.76);
  grad.addColorStop(0, centerHex);
  grad.addColorStop(1, edgeHex);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createSunlitStudioWallTexture(dark = false) {
  const w = 1536, h = 640;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  // Warm sunlit beige plaster (light) or refined charcoal gallery plaster (dark)
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  if (dark) {
    bg.addColorStop(0, '#323640');
    bg.addColorStop(0.65, '#252932');
    bg.addColorStop(1, '#1B1E25');
  } else {
    bg.addColorStop(0, '#F0DFC8');
    bg.addColorStop(0.58, '#E4CCB0');
    bg.addColorStop(1, '#D3B693');
  }
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle plaster troweling warmth patches
  let seed = dark ? 911 : 407;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 65; i++) {
    const x = rand() * w, y = rand() * h, r = 55 + rand() * 140;
    const g = ctx.createRadialGradient(x, y, 4, x, y, r);
    const lightPatch = rand() > 0.5;
    const col = dark
      ? (lightPatch ? 'rgba(255,255,255,0.018)' : 'rgba(0,0,0,0.035)')
      : (lightPatch ? 'rgba(255,248,236,0.09)' : 'rgba(148,108,68,0.045)');
    g.addColorStop(0, col);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  // Soft blurred diagonal windowpane & botanical leaf gobo shadows (matching lookbook reference studio)
  ctx.save();
  ctx.filter = 'blur(11px)';
  ctx.strokeStyle = dark ? 'rgba(8,10,16,0.34)' : 'rgba(134,102,72,0.29)';
  ctx.fillStyle = dark ? 'rgba(8,10,16,0.30)' : 'rgba(134,102,72,0.25)';
  for (const offset of [0, 768]) {
    ctx.lineWidth = 17;
    for (const x0 of [75, 225, 375]) {
      ctx.beginPath();
      ctx.moveTo(offset + x0, -20);
      ctx.lineTo(offset + x0 + 95, h + 20);
      ctx.stroke();
    }
    ctx.lineWidth = 14;
    for (const y0 of [110, 295]) {
      ctx.beginPath();
      ctx.moveTo(offset - 20, y0);
      ctx.lineTo(offset + 790, y0 + 112);
      ctx.stroke();
    }
    // Delicate dappled branch foliage in upper quadrant
    ctx.lineWidth = 13;
    ctx.beginPath();
    ctx.moveTo(offset + 455, -10);
    ctx.quadraticCurveTo(offset + 585, 115, offset + 715, 260);
    ctx.stroke();
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(offset + 545, 78);
    ctx.lineTo(offset + 745, 58);
    ctx.moveTo(offset + 575, 118);
    ctx.lineTo(offset + 662, 312);
    ctx.stroke();
    for (let i = 0; i < 32; i++) {
      const lx = offset + 465 + rand() * 285;
      const ly = 5 + rand() * 290;
      const rx = 18 + rand() * 34;
      const ry = 8 + rand() * 16;
      const ang = (rand() - 0.5) * 1.8;
      ctx.beginPath();
      ctx.ellipse(lx, ly, rx, ry, ang, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();

  // Gentle vertical vignette near baseboard
  const baseShade = ctx.createLinearGradient(0, h * 0.80, 0, h);
  baseShade.addColorStop(0, 'rgba(0,0,0,0)');
  baseShade.addColorStop(1, dark ? 'rgba(0,0,0,0.34)' : 'rgba(116,84,54,0.20)');
  ctx.fillStyle = baseShade;
  ctx.fillRect(0, h * 0.80, w, h * 0.20);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createHardwoodFloorTexture(dark = false) {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const plankH = 64;
  let seed = dark ? 733 : 2026;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

  for (let row = 0; row < size / plankH; row++) {
    const y = row * plankH;
    const tone = (rand() - 0.5) * 16;
    const r = Math.round((dark ? 54 : 213) + tone);
    const g = Math.round((dark ? 42 : 165) + tone * 0.82);
    const b = Math.round((dark ? 34 : 114) + tone * 0.62);
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(0, y, size, plankH);

    // Organic fine woodgrain lines along plank
    for (let i = 0; i < 18; i++) {
      const gy = y + rand() * plankH;
      const alpha = 0.04 + rand() * 0.07;
      ctx.strokeStyle = rand() > 0.45
        ? `rgba(${Math.max(0, r - 38)},${Math.max(0, g - 34)},${Math.max(0, b - 28)},${alpha})`
        : `rgba(${Math.min(255, r + 26)},${Math.min(255, g + 22)},${Math.min(255, b + 16)},${alpha * 0.7})`;
      ctx.lineWidth = 0.8 + rand() * 2.2;
      ctx.beginPath();
      const phase = rand() * Math.PI * 2;
      ctx.moveTo(0, gy);
      for (let x = 64; x <= size; x += 64) {
        ctx.lineTo(x, gy + Math.sin(x * 0.008 + phase) * 2.8);
      }
      ctx.stroke();
    }

    // Horizontal beveled seam & staggered vertical plank joint
    ctx.fillStyle = dark ? 'rgba(0,0,0,0.42)' : 'rgba(104,70,38,0.22)';
    ctx.fillRect(0, y, size, 1.5);
    const jx = Math.floor(((row * 347) % (size - 160)) + 80);
    ctx.fillRect(jx, y, 1.5, plankH);
  }

  // Diagonal soft sunlit window reflection & botanical floor cast in light theme
  if (!dark) {
    ctx.save();
    ctx.filter = 'blur(18px)';
    ctx.strokeStyle = 'rgba(116,80,46,0.18)';
    ctx.lineWidth = 28;
    for (let i = -2; i < 6; i++) {
      ctx.beginPath();
      ctx.moveTo(i * 230, 0);
      ctx.lineTo(i * 230 + 380, size);
      ctx.stroke();
    }
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3.2, 3.2);
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function createWalnutWoodTexture() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#3B2112';
  ctx.fillRect(0, 0, size, size);
  let seed = 512;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 120; i++) {
    const y = (i / 120) * size;
    ctx.strokeStyle = rand() > 0.5 ? 'rgba(20,9,4,0.34)' : 'rgba(112,68,38,0.22)';
    ctx.lineWidth = 1.4 + rand() * 3.8;
    ctx.beginPath();
    const ph = rand() * Math.PI * 2;
    ctx.moveTo(0, y);
    for (let x = 32; x <= size; x += 32) {
      ctx.lineTo(x, y + Math.sin(x * 0.014 + ph) * 4.5);
    }
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createShoeContactShadowTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(size * 0.5, size * 0.5, size * 0.06, size * 0.5, size * 0.5, size * 0.48);
  g.addColorStop(0, 'rgba(12,7,3,0.68)');
  g.addColorStop(0.52, 'rgba(12,7,3,0.30)');
  g.addColorStop(1, 'rgba(12,7,3,0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export class FittingRoom3D {
  constructor(containerEl) {
    this.container = containerEl;
    this.scene = new THREE.Scene();
    this.studioTheme = 'light';
    this.lightBackdropTex = createRadialStudioBackdropTexture('#EFE0CA', '#D4B794');
    this.darkBackdropTex = createRadialStudioBackdropTexture('#2D323D', '#1A1D24');
    this.lightWallTex = createSunlitStudioWallTexture(false);
    this.darkWallTex = createSunlitStudioWallTexture(true);
    this.lightFloorTex = createHardwoodFloorTexture(false);
    this.darkFloorTex = createHardwoodFloorTexture(true);
    this.walnutTex = createWalnutWoodTexture();
    this.contactShadowTex = createShoeContactShadowTexture();
    this.scene.background = this.lightBackdropTex;

    const initW = Math.max(300, containerEl.clientWidth || 480);
    const initH = Math.max(380, containerEl.clientHeight || 560);

    // Portrait telephoto focal length (~78 mm eq.) frames full head + dark-walnut brass pedestal with editorial margin
    this.camera = new THREE.PerspectiveCamera(27, initW / initH, 0.1, 40);
    this.camera.position.set(0, 0.94, 4.35);

    containerEl.innerHTML = '';
    if (getComputedStyle(containerEl).position === 'static') {
      containerEl.style.position = 'relative';
    }

    const probeCanvas = document.createElement('canvas');
    const hasGl = Boolean(
      window.WebGLRenderingContext &&
      (probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl') || probeCanvas.getContext('experimental-webgl'))
    );

    this.webglSupported = false;
    this._contextLost = false;
    this.renderer = null;
    if (hasGl) {
      try {
        this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
        this.webglSupported = true;
      } catch {
        this.renderer = null;
        this.webglSupported = false;
      }
    }

    this.errorOverlay = document.createElement('div');
    this.errorOverlay.style.cssText = 'position:absolute;inset:0;display:none;flex-direction:column;align-items:center;justify-content:center;padding:20px;text-align:center;background:rgba(248,250,252,0.95);z-index:30;';
    containerEl.appendChild(this.errorOverlay);

    if (!this.webglSupported || !this.renderer) {
      this._disposed = false;
      this.slotMeshes = {
        top: ['Top_TShirt', 'Top_Polo', 'Top_Shirt', 'Top_Hoodie', 'Top_Blazer', 'Top_Jacket', 'Top_Sweater'],
        bottom: ['Bottom_Jeans', 'Bottom_Trousers', 'Bottom_Shorts'],
        full_body: ['Full_Dress']
      };
      this.customMeshes = new Map();
      this.originalStyles = new Map();
      this.bumpTextures = new Map();
      this._showWebGLError(
        'Trình duyệt chưa hỗ trợ hoặc đang tắt tăng tốc đồ họa WebGL.',
        'Vui lòng bật Hardware Acceleration trong cài đặt trình duyệt hoặc bấm tải lại khung 3D.'
      );
      return;
    }

    this.renderer.setSize(initW, initH);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.98;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this._contextLost = true;
      this._showWebGLError(
        'Kết nối đồ họa 3D tạm thời bị gián đoạn (WebGL Context Lost).',
        'Bấm nút bên dưới để khôi phục Ma-nơ-canh 3D.'
      );
    });
    this.renderer.domElement.addEventListener('webglcontextrestored', () => {
      this._contextLost = false;
      this._hideWebGLError();
    });
    containerEl.appendChild(this.renderer.domElement);

    this.loadingOverlay = document.createElement('div');
    this.loadingOverlay.style.cssText = 'position:absolute;inset:0;display:none;flex-direction:column;align-items:center;justify-content:center;background:rgba(241,245,249,0.82);backdrop-filter:blur(4px);z-index:20;pointer-events:none;transition:opacity 0.25s ease;';
    this.loadingOverlay.innerHTML = `
      <div style="width:220px;max-width:80%;text-align:center;background:#fff;padding:14px 16px;border-radius:14px;box-shadow:0 10px 25px rgba(15,23,42,0.12);border:1px solid #e2e8f0;">
        <div class="d-flex justify-content-between align-items-center mb-2" style="font-size:11.5px;font-weight:700;color:#0f172a;">
          <span data-load-label>Đang tải Ma-nơ-canh 3D...</span>
          <span data-load-pct>0%</span>
        </div>
        <div style="width:100%;height:7px;background:#e2e8f0;border-radius:99px;overflow:hidden;">
          <div data-load-bar style="width:0%;height:100%;background:linear-gradient(90deg,#0f172a,#3b82f6);transition:width 0.12s linear;"></div>
        </div>
      </div>
    `;
    containerEl.appendChild(this.loadingOverlay);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.pmrem = pmrem;
    // Môi trường studio softbox (đẹp hơn RoomEnvironment cho da & vải)
    const studioEnv = createStudioEnvironmentScene();
    this.scene.environment = pmrem.fromScene(studioEnv, 0.035).texture;
    studioEnv.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    // Keep IBL restrained so baked Cycles crease AO & golden sunlight directional shading stay deeply sculptural
    this.scene.environmentIntensity = 0.45;

    // Warm sunlit late-afternoon editorial studio rig (inspired by reference turntable videos)
    const ambientLight = new THREE.AmbientLight(0xFFF6EA, 0.09);

    const keyLight = new THREE.DirectionalLight(0xFFF0D6, 2.40);
    keyLight.position.set(1.55, 4.3, 2.55);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 10;
    keyLight.shadow.camera.left = -1.45;
    keyLight.shadow.camera.right = 1.45;
    keyLight.shadow.camera.top = 2.15;
    keyLight.shadow.camera.bottom = -1.2;
    keyLight.shadow.bias = -0.00025;
    keyLight.shadow.normalBias = 0.008;

    const fillLight = new THREE.DirectionalLight(0xD6E2F0, 0.38);
    fillLight.position.set(-2.5, 1.75, 1.9);

    const rimLight = new THREE.DirectionalLight(0xFFEBD2, 0.65);
    rimLight.position.set(-0.4, 2.45, -2.6);

    const hemiLight = new THREE.HemisphereLight(0xFFF9F0, 0x7A5C40, 0.36);
    this.scene.add(ambientLight, keyLight, fillLight, rimLight, hemiLight);

    // Seamless sunlit 360° studio wall cyclorama + honey-oak hardwood plank floor
    const floorGeo = new THREE.CircleGeometry(6.4, 64);
    floorGeo.rotateX(-Math.PI / 2);
    this.studioFloorMat = new THREE.MeshStandardMaterial({
      map: this.lightFloorTex,
      roughness: 0.48,
      metalness: 0.02
    });
    const studioFloor = new THREE.Mesh(floorGeo, this.studioFloorMat);
    studioFloor.position.y = -0.118;
    studioFloor.receiveShadow = true;
    this.scene.add(studioFloor);

    const wallGeo = new THREE.CylinderGeometry(5.6, 5.6, 5.4, 64, 1, true);
    this.studioWallMat = new THREE.MeshBasicMaterial({
      map: this.lightWallTex,
      side: THREE.BackSide
    });
    const studioWall = new THREE.Mesh(wallGeo, this.studioWallMat);
    studioWall.position.y = 2.42;
    this.scene.add(studioWall);

    // Glossy 2-tier profiled dark-walnut wooden turntable pedestal with gleaming brushed-brass collar
    this.pedestalMat = new THREE.MeshPhysicalMaterial({
      map: this.walnutTex,
      color: 0xffffff,
      roughness: 0.25,
      metalness: 0.04,
      clearcoat: 0.72,
      clearcoatRoughness: 0.16,
      envMapIntensity: 0.95
    });
    const walnutPts = [
      new THREE.Vector2(0.0, -0.118),
      new THREE.Vector2(0.51, -0.118),
      new THREE.Vector2(0.515, -0.102),
      new THREE.Vector2(0.494, -0.088),
      new THREE.Vector2(0.456, -0.072),
      new THREE.Vector2(0.432, -0.055),
      new THREE.Vector2(0.415, -0.054),
      new THREE.Vector2(0.415, -0.026),
      new THREE.Vector2(0.432, -0.022),
      new THREE.Vector2(0.436, -0.012),
      new THREE.Vector2(0.422, -0.002),
      new THREE.Vector2(0.405, 0.0),
      new THREE.Vector2(0.0, 0.0)
    ];
    const pedestal = new THREE.Mesh(new THREE.LatheGeometry(walnutPts, 72), this.pedestalMat);
    pedestal.castShadow = true;
    pedestal.receiveShadow = true;
    this.scene.add(pedestal);

    const brassPts = [
      new THREE.Vector2(0.417, -0.055),
      new THREE.Vector2(0.427, -0.051),
      new THREE.Vector2(0.425, -0.028),
      new THREE.Vector2(0.417, -0.025)
    ];
    this.ringMat = new THREE.MeshStandardMaterial({
      color: 0xD2AC58,
      roughness: 0.22,
      metalness: 0.94,
      envMapIntensity: 1.55
    });
    const brassBand = new THREE.Mesh(new THREE.LatheGeometry(brassPts, 72), this.ringMat);
    this.scene.add(brassBand);

    // Subtle dark contact AO shadow underneath the pedestal on the hardwood floor
    const pedShadowGeo = new THREE.PlaneGeometry(1.36, 1.36);
    pedShadowGeo.rotateX(-Math.PI / 2);
    const pedShadow = new THREE.Mesh(pedShadowGeo, new THREE.MeshBasicMaterial({
      map: this.contactShadowTex,
      transparent: true,
      opacity: 0.58,
      depthWrite: false
    }));
    pedShadow.position.y = -0.116;
    this.scene.add(pedShadow);

    // Grounded soft contact shadows tucked beneath left & right shoes
    const shoeShadowGeo = new THREE.PlaneGeometry(0.20, 0.36);
    shoeShadowGeo.rotateX(-Math.PI / 2);
    const shoeShadowMat = new THREE.MeshBasicMaterial({
      map: this.contactShadowTex,
      transparent: true,
      opacity: 0.72,
      depthWrite: false
    });
    this.shoeShadowL = new THREE.Mesh(shoeShadowGeo, shoeShadowMat);
    this.shoeShadowR = new THREE.Mesh(shoeShadowGeo, shoeShadowMat);
    this.shoeShadowL.position.set(0.125, 0.0018, 0.015);
    this.shoeShadowR.position.set(-0.125, 0.0018, 0.015);
    this.scene.add(this.shoeShadowL, this.shoeShadowR);

    this.skinPoreNormalMap = createSkinMicroPoreNormalTexture();

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 0.85, 0);
    this.controls.enablePan = false;
    this.controls.maxPolarAngle = Math.PI * 0.51;
    this.controls.minDistance = 1.35;
    this.controls.maxDistance = 4.6;
    this.controls.update();

    this.gltfLoader = new GLTFLoader();
    this.texLoader = new THREE.TextureLoader();
    this.bumpTextures = new Map();
    this.avatarRoot = null;
    this.currentGender = null;
    this.mannequinMode = 'skin'; // 'skin' | 'porcelain'
    this.heatmapEnabled = false;
    this.autoRotate = false;
    this.originalStyles = new Map();
    this.customMeshes = new Map();
    this.lastBodyProfile = { heightCm: 170, morphTargets: {}, skinHex: '#E5B89B' };
    this.clock = new THREE.Clock();

    this.slotMeshes = {
      top: ['Top_TShirt', 'Top_Polo', 'Top_Shirt', 'Top_Hoodie', 'Top_Blazer', 'Top_Jacket', 'Top_Sweater'],
      bottom: ['Bottom_Jeans', 'Bottom_Trousers', 'Bottom_Shorts'],
      full_body: ['Full_Dress']
    };

    // Tự động co giãn Canvas ngay khi Bootstrap Modal mở ra (từ 0px -> kích thước thật)
    this.resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 20 && height > 20) {
          this.camera.aspect = width / height;
          this.camera.updateProjectionMatrix();
          this.renderer.setSize(width, height);
          this.composer?.setSize(width, height);
        }
      }
    });
    this.resizeObserver.observe(containerEl);
    this._setupPostProcessing(initW, initH);
    this._disposed = false;
    this._tick();
  }

  /**
   * Hậu kỳ: bóng đổ tiếp xúc (GTAO) ở nếp gấp vải, nách, cổ áo, giữa hai chân + khử răng cưa MSAA.
   * Tự tắt trên máy yếu hoặc khi khung hình bị giật.
   */
  _setupPostProcessing(w, h) {
    this.composer = null;
    this.postFxEnabled = false;
    if (preferLowQuality() || !this.renderer.capabilities.isWebGL2) return;
    try {
      const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
      const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
      const composer = new EffectComposer(this.renderer, target);
      composer.setPixelRatio(this.renderer.getPixelRatio());
      composer.setSize(w, h);
      composer.addPass(new RenderPass(this.scene, this.camera));
      const gtao = new GTAOPass(this.scene, this.camera, w, h);
      gtao.updateGtaoMaterial({ radius: 0.22, distanceExponent: 1.6, thickness: 1.4, scale: 1.0, samples: 12 });
      gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
      gtao.blendIntensity = 0.55;
      composer.addPass(gtao);
      composer.addPass(new OutputPass());
      this.composer = composer;
      this.gtaoPass = gtao;
      this.postFxEnabled = true;
      this._fpsProbe = { frames: 0, start: performance.now(), done: false };
    } catch (err) {
      console.warn('[3D] Tắt hậu kỳ:', err);
      this.composer = null;
      this.postFxEnabled = false;
    }
  }

  /** Bật/tắt hậu kỳ (dùng cho nút chất lượng nếu cần) */
  setHighQuality(enabled) {
    this.postFxEnabled = Boolean(enabled && this.composer);
  }

  _renderFrame() {
    if (this.postFxEnabled && this.composer) {
      this.composer.render();
      // Sau ~90 khung hình đầu: nếu trung bình chậm hơn ~28 fps thì tắt GTAO để giữ mượt
      const probe = this._fpsProbe;
      if (probe && !probe.done && ++probe.frames >= 90) {
        probe.done = true;
        const ms = (performance.now() - probe.start) / probe.frames;
        if (ms > 36) {
          console.info('[3D] Máy chạy chậm (' + ms.toFixed(1) + ' ms/khung), tắt bóng GTAO.');
          this.postFxEnabled = false;
        }
      }
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  _showWebGLError(title, detail = '') {
    if (!this.errorOverlay) return;
    this.errorOverlay.style.display = 'flex';
    this.errorOverlay.innerHTML = `
      <div style="max-width:340px;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:18px;box-shadow:0 10px 25px rgba(15,23,42,0.08);">
        <div class="fw-bold text-dark mb-1" style="font-size:13.5px;"><i class="fas fa-exclamation-triangle text-warning me-1"></i>${title}</div>
        ${detail ? `<div class="text-muted mb-3" style="font-size:12px;">${detail}</div>` : ''}
        <button type="button" data-webgl-reload class="btn btn-dark btn-sm fw-bold px-3">
          <i class="fas fa-rotate-right me-1"></i>Tải lại khung 3D
        </button>
      </div>
    `;
    this.errorOverlay.querySelector('[data-webgl-reload]')?.addEventListener('click', () => {
      window.location.reload();
    });
  }

  _hideWebGLError() {
    if (this.errorOverlay) {
      this.errorOverlay.style.display = 'none';
    }
  }

  _getBumpTexture(fabricType) {
    const key = FABRIC_PBR[fabricType] ? fabricType : 'cotton';
    if (!this.bumpTextures.has(key)) {
      this.bumpTextures.set(key, createProceduralFabricBumpTexture(key));
    }
    return this.bumpTextures.get(key);
  }

  _forEachMesh(root, fn) {
    if (!root) return;
    if (root.isMesh) {
      fn(root);
      return;
    }
    root.traverse((obj) => {
      if (obj.isMesh) fn(obj);
    });
  }

  _isUntintedTrim(obj) {
    const mn = obj?.material?.name || '';
    return mn.startsWith('Trim_') || mn.startsWith('Shoe_');
  }

  _isPermNode(obj) {
    let cur = obj;
    while (cur) {
      if (cur.name && cur.name.startsWith('Perm_')) return cur.name;
      cur = cur.parent;
    }
    return null;
  }

  _applyHumanBodyMaterial(skinHex) {
    if (!this.avatarRoot) return;
    const bodyNode = this.avatarRoot.getObjectByName('Human_Body');
    if (!bodyNode) return;

    const defaultSkin = this.currentGender === 'female' ? '#E8B89A' : '#DBA88A';
    const skinMeshes = [];
    this._forEachMesh(bodyNode, (obj) => {
      const matName = (obj.material?.name || '').toLowerCase();
      if (matName.includes('eye')) {
        return;
      }
      skinMeshes.push(obj);
    });

    for (const mesh of skinMeshes) {
      if (!mesh.material || !mesh.material.isMeshPhysicalMaterial) {
        const oldMat = mesh.material;
        const phys = new THREE.MeshPhysicalMaterial({
          name: oldMat?.name || 'Human_Skin_Mat',
          map: mesh.userData.intrinsicMap || oldMat?.map || null,
          normalMap: oldMat?.normalMap || null,
          roughnessMap: oldMat?.roughnessMap || null
        });
        mesh.material = phys;
      }
      const mat = mesh.material;
      const intrinsicMap = mesh.userData.intrinsicMap || null;
      if (this.mannequinMode === 'porcelain') {
        mat.map = null;
        mat.normalMap = null;
        mat.color.set('#F3F4F6');
        mat.roughness = 0.24;
        mat.metalness = 0.04;
        mat.clearcoat = 0.62;
        mat.clearcoatRoughness = 0.18;
        mat.sheen = 0.10;
        mat.sheenColor.set('#ffffff');
      } else {
        mat.map = intrinsicMap;
        if (mesh.userData.intrinsicNormalMap) {
          mat.normalMap = mesh.userData.intrinsicNormalMap;
          if (mesh.userData.intrinsicNormalScale && mat.normalScale) {
            mat.normalScale.copy(mesh.userData.intrinsicNormalScale);
          }
        } else {
          mat.normalMap = this.skinPoreNormalMap;
          mat.normalScale.set(0.12, 0.12);
        }
        if (mesh.userData.intrinsicRoughnessMap) {
          mat.roughnessMap = mesh.userData.intrinsicRoughnessMap;
        }
        if (intrinsicMap) {
          const targetCol = new THREE.Color(skinHex || defaultSkin);
          mat.color.set('#ffffff').lerp(targetCol, 0.13);
        } else {
          mat.color.set(skinHex || defaultSkin);
        }
        // Natural velvety matte human skin (avoids waxy clearcoat/neon-salmon plastic look)
        mat.roughness = 0.64;
        mat.metalness = 0.00;
        mat.clearcoat = 0.02;
        mat.clearcoatRoughness = 0.58;
        mat.sheen = 0.08;
        mat.sheenRoughness = 0.74;
        mat.sheenColor.set('#E4A488');
        mat.envMapIntensity = 0.44;
      }
      mat.side = THREE.FrontSide;
      mat.needsUpdate = true;
    }
  }

  setStudioTheme(theme = 'light') {
    this.studioTheme = theme === 'dark' ? 'dark' : 'light';
    if (this.studioTheme === 'dark') {
      this.scene.background = this.darkBackdropTex;
      if (this.studioWallMat) { this.studioWallMat.map = this.darkWallTex; this.studioWallMat.needsUpdate = true; }
      if (this.studioFloorMat) { this.studioFloorMat.map = this.darkFloorTex; this.studioFloorMat.needsUpdate = true; }
      this.pedestalMat.color.set('#9E8E82');
      this.ringMat.color.set('#C9A452');
    } else {
      this.scene.background = this.lightBackdropTex;
      if (this.studioWallMat) { this.studioWallMat.map = this.lightWallTex; this.studioWallMat.needsUpdate = true; }
      if (this.studioFloorMat) { this.studioFloorMat.map = this.lightFloorTex; this.studioFloorMat.needsUpdate = true; }
      this.pedestalMat.color.set('#FFFFFF');
      this.ringMat.color.set('#D2AC58');
    }
  }

  setMannequinMode(mode = 'skin') {
    this.mannequinMode = mode === 'porcelain' ? 'porcelain' : 'skin';
    this._applyHumanBodyMaterial(this.lastBodyProfile?.skinHex);
  }

  _setLoadingProgress(visible, pct = 0, label = 'Đang tải Ma-nơ-canh 3D...') {
    if (!this.loadingOverlay) return;
    if (!visible) {
      this.loadingOverlay.style.display = 'none';
      return;
    }
    this.loadingOverlay.style.display = 'flex';
    const clampPct = Math.min(100, Math.max(0, Math.round(pct)));
    const lblEl = this.loadingOverlay.querySelector('[data-load-label]');
    const pctEl = this.loadingOverlay.querySelector('[data-load-pct]');
    const barEl = this.loadingOverlay.querySelector('[data-load-bar]');
    if (lblEl) lblEl.textContent = label;
    if (pctEl) pctEl.textContent = `${clampPct}%`;
    if (barEl) barEl.style.width = `${clampPct}%`;
  }

  _disposeObject3D(root) {
    if (!root) return;
    root.traverse((obj) => {
      if (obj.geometry) {
        obj.geometry.dispose();
      }
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (!m) continue;
          for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap']) {
            const t = m[key];
            if (t && t !== this.skinPoreNormalMap && !this._isSharedBumpTexture(t) && typeof t.dispose === 'function') {
              t.dispose();
            }
          }
          m.dispose();
        }
      }
    });
  }

  _isSharedBumpTexture(tex) {
    for (const bt of this.bumpTextures.values()) {
      if (bt === tex) return true;
    }
    for (const ct of compositeTextureCache.values()) {
      if (ct === tex) return true;
    }
    return false;
  }

  async _fetchGlbBufferWithProgress(url, onProgress) {
    if (glbBufferCache.has(url)) {
      onProgress?.(100);
      return glbBufferCache.get(url);
    }
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status} loading ${url}`);
    const total = Number(resp.headers.get('content-length')) || 0;
    if (!resp.body || !total) {
      const buf = await resp.arrayBuffer();
      glbBufferCache.set(url, buf);
      onProgress?.(100);
      return buf;
    }
    const reader = resp.body.getReader();
    const chunks = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      onProgress?.(Math.min(96, (received / total) * 96));
    }
    const full = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      full.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const buf = full.buffer;
    glbBufferCache.set(url, buf);
    onProgress?.(98);
    return buf;
  }

  async loadAvatar(gender = 'male') {
    if (!this.webglSupported || !this.renderer) return;
    const normGender = (gender === 'female' || gender === 'Nữ' || gender === 'Nu') ? 'female' : 'male';
    if (this.currentGender === normGender && this.avatarRoot) return;
    if (this.avatarRoot) {
      this.scene.remove(this.avatarRoot);
      this._disposeObject3D(this.avatarRoot);
      this.avatarRoot = null;
    }
    this.customMeshes.forEach((cg) => this._disposeObject3D(cg));
    this.customMeshes.clear();
    this.originalStyles.clear();
    this.currentGender = normGender;

    const url = `/models/avatar_${normGender}.glb?v=release_v10`;
    const genderLabel = normGender === 'female' ? 'Nữ' : 'Nam';
    this._setLoadingProgress(true, glbBufferCache.has(url) ? 95 : 5, `Đang tải Ma-nơ-canh ${genderLabel}...`);
    let gltf;
    try {
      const buf = await this._fetchGlbBufferWithProgress(url, (pct) => {
        this._setLoadingProgress(true, pct, `Đang tải Ma-nơ-canh ${genderLabel}...`);
      });
      this._setLoadingProgress(true, 99, 'Đang dựng khung xương & vải 3D...');
      gltf = await this.gltfLoader.parseAsync(buf.slice(0), '/models/');
    } finally {
      this._setLoadingProgress(false);
    }
    this.avatarRoot = gltf.scene;
    this.avatarRoot.traverse((obj) => {
      if (obj.name && obj.name.startsWith('Perm_')) {
        obj.visible = true;
      }
      if (obj.isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        if (obj.material) {
          obj.material = obj.material.clone();
          obj.userData.intrinsicMap = obj.material.map || null;
          obj.userData.intrinsicNormalMap = obj.material.normalMap || null;
          obj.userData.intrinsicNormalScale = obj.material.normalScale ? obj.material.normalScale.clone() : new THREE.Vector2(1, 1);
          obj.userData.intrinsicRoughnessMap = obj.material.roughnessMap || null;
          obj.userData.intrinsicMetalnessMap = obj.material.metalnessMap || null;
          obj.userData.intrinsicAoMap = obj.material.aoMap || null;
          if (obj.material.aoMap) obj.material.aoMapIntensity = 0.76;
          obj.userData.intrinsicColor = obj.material.color ? obj.material.color.clone() : new THREE.Color(0xffffff);
        } else {
          obj.userData.intrinsicMap = null;
          obj.userData.intrinsicNormalMap = null;
          obj.userData.intrinsicNormalScale = new THREE.Vector2(1, 1);
          obj.userData.intrinsicRoughnessMap = null;
          obj.userData.intrinsicMetalnessMap = null;
          obj.userData.intrinsicAoMap = null;
          obj.userData.intrinsicColor = new THREE.Color(0xffffff);
        }
        const permName = this._isPermNode(obj);
        if (permName && obj.material) {
          obj.visible = true;
          const oldM = obj.material;
          if (permName === 'Perm_Eyes') {
            obj.material = new THREE.MeshPhysicalMaterial({
              name: oldM.name || 'Perm_Eyes_Mat',
              map: obj.userData.intrinsicMap,
              transparent: true,
              alphaTest: 0.02,
              depthWrite: true,
              roughness: 0.03,
              metalness: 0.0,
              clearcoat: 1.0,
              clearcoatRoughness: 0.02,
              ior: 1.45,
              envMapIntensity: 1.8
            });
          } else if (permName === 'Perm_Hair') {
            obj.material = new THREE.MeshPhysicalMaterial({
              name: oldM.name || 'Perm_Hair_Mat',
              map: obj.userData.intrinsicMap,
              normalMap: oldM.normalMap || null,
              transparent: true,
              alphaTest: 0.12,
              depthWrite: true,
              side: THREE.DoubleSide,
              roughness: 0.48,
              metalness: 0.0,
              anisotropy: 0.35,
              sheen: 0.22,
              sheenRoughness: 0.55,
              sheenColor: new THREE.Color('#8B5E3C')
            });
          } else if (permName === 'Perm_Eyebrows' || permName === 'Perm_Eyelashes') {
            if (obj.userData.intrinsicMap) {
              oldM.transparent = true;
              oldM.alphaTest = 0.12;
              oldM.depthWrite = true;
              oldM.side = THREE.DoubleSide;
              oldM.needsUpdate = true;
            }
          }
        }
      }
    });
    this._applyHumanBodyMaterial(this.lastBodyProfile?.skinHex);
    if (this.shoeShadowL && this.shoeShadowR) {
      const sx = normGender === 'female' ? 0.072 : 0.128;
      const sz = normGender === 'female' ? 0.068 : -0.008;
      const sw = normGender === 'female' ? 0.14 : 0.19;
      const sl = normGender === 'female' ? 0.27 : 0.35;
      this.shoeShadowL.position.set(sx, 0.0018, sz);
      this.shoeShadowR.position.set(-sx, 0.0018, sz);
      this.shoeShadowL.scale.set(sw / 0.20, 1, sl / 0.36);
      this.shoeShadowR.scale.set(sw / 0.20, 1, sl / 0.36);
    }
    this.scene.add(this.avatarRoot);
    this.equipGarment({ slot: 'top', baseMeshCode: 'Top_Shirt', colorHex: '#F2EFE9', fabricType: 'cotton' });
    this.equipGarment({
      slot: 'bottom',
      baseMeshCode: 'Bottom_Jeans',
      colorHex: normGender === 'female' ? '#7EA3C2' : '#3B5672',
      fabricType: 'denim'
    });
    this.applyBodyProfile(this.lastBodyProfile);
  }

  applyBodyProfile({ heightCm = 170, morphTargets = {}, skinHex = '#E5B89B' }) {
    this.lastBodyProfile = { heightCm, morphTargets, skinHex };
    if (!this.avatarRoot) return;
    const hScale = heightCm / 170;
    this.avatarRoot.scale.set(hScale * 0.985, hScale, hScale * 0.985);
    this.avatarRoot.position.y = 0;

    this._applyHumanBodyMaterial(skinHex);

    this.avatarRoot.traverse((obj) => {
      if (!obj.isMesh) return;
      if (obj.morphTargetDictionary && obj.morphTargetInfluences) {
        for (const [k, val] of Object.entries(morphTargets)) {
          const idx = obj.morphTargetDictionary[k];
          if (idx !== undefined) obj.morphTargetInfluences[idx] = Number(val) || 0;
        }
      }
    });
  }

  _syncUnderwearVisibility() {
    if (!this.avatarRoot) return;
    const uw = this.avatarRoot.getObjectByName('Perm_Underwear');
    if (!uw) return;
    let hasGarment = this.customMeshes.size > 0;
    if (!hasGarment) {
      for (const names of Object.values(this.slotMeshes)) {
        for (const name of names) {
          const m = this.avatarRoot.getObjectByName(name);
          if (m && m.visible) {
            hasGarment = true;
            break;
          }
        }
        if (hasGarment) break;
      }
    }
    uw.visible = !hasGarment;
  }

  async equipGarment({
    slot = 'top',
    baseMeshCode = 'Top_TShirt',
    colorHex = '#F4F5F7',
    colorName = '',
    productName = '',
    productImageUrl = null,
    textureUrl = null,
    fabricType = 'cotton',
    customGlbUrl = null,
    _skipClear = false
  }) {
    if (!this.avatarRoot) return;
    // Mỗi lần chọn đồ mới sẽ hủy kết quả của lần chọn trước còn đang tải (tránh mặc nhầm món cũ khi bấm nhanh)
    this._equipSeq = this._equipSeq || {};
    const seq = _skipClear ? (this._equipSeq[slot] || 0) : ((this._equipSeq[slot] || 0) + 1);
    this._equipSeq[slot] = seq;
    const isStale = () => this._equipSeq[slot] !== seq;
    // Only allow genuine patterned prints (plaid_check / silk_floral) or custom admin image uploads;
    // block cartoony vector weave SVGs (wool_knit zig-zags, polo_pique, denim_*, cotton_weave, streetwear_graphic) so real CLO3D cloth folds shine!
    if (textureUrl && textureUrl.includes('/textures/fabrics/')) {
      const keepPrint = textureUrl.endsWith('/plaid_check.svg') || textureUrl.endsWith('/silk_floral.svg');
      if (!keepPrint) textureUrl = null;
    }

    const clearSlots = _skipClear ? [] : (slot === 'full_body' ? ['top', 'bottom', 'full_body'] : [slot, 'full_body']);
    for (const s of clearSlots) {
      for (const name of (this.slotMeshes[s] || [])) {
        const m = this.avatarRoot.getObjectByName(name);
        if (m) m.visible = false;
      }
      const prevCustom = this.customMeshes.get(s);
      if (prevCustom) {
        this.avatarRoot.remove(prevCustom);
        this._disposeObject3D(prevCustom);
        this.customMeshes.delete(s);
      }
    }

    // Hút màu thật từ tên sản phẩm hoặc ảnh đại diện khi biến thể là "Mặc định" / màu placeholder #CBD5E1
    let resolvedColor = colorHex;
    const normColName = normalizeViText(colorName);
    const isGenericColor = !resolvedColor || resolvedColor.toUpperCase() === '#CBD5E1' || normColName === '' || normColName === 'mac dinh' || normColName === 'default' || normColName === 'tieu chuan';
    if (isGenericColor) {
      const byName = inferColorHexFromProductName(productName);
      if (byName) {
        resolvedColor = byName;
      } else if (productImageUrl) {
        const byImg = await sampleProductImageHex(productImageUrl);
        if (isStale()) return;
        if (byImg) resolvedColor = byImg;
      }
    }
    const targetColor = calibrateTextileColorHex(resolvedColor || '#F4F5F7');

    const pbr = FABRIC_PBR[fabricType] || FABRIC_PBR.cotton;
    const bumpTex = this._getBumpTexture(fabricType);

    if (customGlbUrl) {
      try {
        const customGltf = await this.gltfLoader.loadAsync(customGlbUrl);
        if (isStale()) return;
        const customGroup = customGltf.scene;
        customGroup.traverse((obj) => {
          if (obj.isMesh && obj.material) {
            obj.castShadow = true;
            obj.receiveShadow = true;
            obj.material = obj.material.clone();
            obj.material.roughness = pbr.roughness;
            obj.material.metalness = pbr.metalness;
            obj.material.bumpMap = obj.material.normalMap ? null : bumpTex;
            obj.material.bumpScale = pbr.bumpScale;
            obj.material.color.set(targetColor);
            this.originalStyles.set(obj.uuid, {
              colorHex: targetColor,
              map: obj.material.map || null,
              normalMap: obj.material.normalMap || null,
              roughnessMap: obj.material.roughnessMap || null,
              bumpMap: obj.material.bumpMap || null,
              bumpScale: pbr.bumpScale,
              vertexColors: Boolean(obj.material.vertexColors)
            });
          }
        });
        this.avatarRoot.add(customGroup);
        this.customMeshes.set(slot, customGroup);
        this._syncUnderwearVisibility();
        this.applyBodyProfile(this.lastBodyProfile);
        return;
      } catch (err) {
        console.warn('Custom GLB fallback to baseMeshCode:', err);
      }
    }

    const garmentNode = this.avatarRoot.getObjectByName(baseMeshCode);
    if (!garmentNode) {
      this._syncUnderwearVisibility();
      return;
    }
    garmentNode.visible = true;
    this._syncUnderwearVisibility();


    const patternRepeat = (textureUrl && (textureUrl.includes('plaid_check') || textureUrl.includes('silk_floral'))) ? 6 : 4;
    this._forEachMesh(garmentNode, (mesh) => {
      if (!mesh.material) return;
      // Preserve authentic espresso leather belts, brushed brass buckles/rivets, silver aglets, and pearl buttons untinted
      if (this._isUntintedTrim(mesh)) {
        return;
      }
      if ((mesh.material.name || '').startsWith('M_Jeans_Cuff_Inside')) {
        const cuffCol = new THREE.Color(targetColor).lerp(new THREE.Color('#ECEEF1'), 0.50);
        mesh.material.color.copy(cuffCol);
        mesh.material.roughness = 0.92;
        mesh.material.metalness = 0.0;
        mesh.material.needsUpdate = true;
        this.originalStyles.set(mesh.uuid, {
          colorHex: `#${cuffCol.getHexString()}`,
          map: mesh.material.map || null,
          normalMap: mesh.material.normalMap || null,
          roughnessMap: mesh.material.roughnessMap || null,
          bumpMap: null,
          bumpScale: 0,
          vertexColors: false
        });
        return;
      }
      const hasIntrinsicNormal = Boolean(mesh.userData.intrinsicNormalMap);
      mesh.material.roughness = pbr.roughness;
      // Preserve per-texel metalnessMask (0 on matte fabric, 0.88 on metal details)
      mesh.material.metalness = mesh.userData.intrinsicMetalnessMap ? 1.0 : pbr.metalness;
      if (mesh.userData.intrinsicMetalnessMap) {
        mesh.material.metalnessMap = mesh.userData.intrinsicMetalnessMap;
      }
      if (mesh.userData.intrinsicAoMap) {
        mesh.material.aoMap = mesh.userData.intrinsicAoMap;
        mesh.material.aoMapIntensity = 0.76;
      }
      if (hasIntrinsicNormal) {
        mesh.material.normalMap = mesh.userData.intrinsicNormalMap;
        if (mesh.userData.intrinsicNormalScale && mesh.material.normalScale) {
          mesh.material.normalScale.copy(mesh.userData.intrinsicNormalScale);
        }
        mesh.material.bumpMap = null;
      } else {
        mesh.material.bumpMap = bumpTex;
        mesh.material.bumpScale = pbr.bumpScale;
      }
      if (mesh.userData.intrinsicRoughnessMap) {
        mesh.material.roughnessMap = mesh.userData.intrinsicRoughnessMap;
      }
      mesh.material.vertexColors = false;
      mesh.material.color.set(targetColor);
      // Ve áo blazer: tông đậm hơn thân áo một chút để nhìn rõ đường ve như áo thật
      if ((mesh.material.name || '') === 'M_Top_Blazer_Lapel') {
        mesh.material.color.multiplyScalar(0.84);
        mesh.material.roughness = Math.max(0.35, pbr.roughness - 0.18);
      }

      const intrinsicMap = mesh.userData.intrinsicMap || null;
      mesh.material.map = intrinsicMap;
      // Vải sáng màu: làm dịu texture & AO nướng sẵn (vết bẩn), vải tối giữ nguyên chiều sâu nếp gấp
      {
        const lum = (() => { const c = new THREE.Color(targetColor); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; })();
        const t = Math.min(1, Math.max(0, (lum - 0.08) / 0.55));
        const u = installPrintProjection(mesh.material);
        u.uMapStrength.value = textureUrl ? 1 : 0.85 - 0.4 * t;
        if (mesh.material.aoMap) mesh.material.aoMapIntensity = 0.76 - 0.26 * t;
      }
      mesh.material.needsUpdate = true;
      this.originalStyles.set(mesh.uuid, {
        colorHex: targetColor,
        map: intrinsicMap,
        normalMap: mesh.material.normalMap || null,
        roughnessMap: mesh.material.roughnessMap || null,
        bumpMap: mesh.material.bumpMap || null,
        bumpScale: pbr.bumpScale,
        vertexColors: false
      });

      if (textureUrl) {
        const reqToken = `${baseMeshCode}::${targetColor}::${textureUrl}::${Date.now()}`;
        mesh.userData._texReqToken = reqToken;
        createCompositedFabricTexture(intrinsicMap, textureUrl, patternRepeat)
          .then((tex) => {
            if (mesh.userData._texReqToken !== reqToken || !mesh.material) return;
            mesh.material.map = tex;
            mesh.material.needsUpdate = true;
            this.originalStyles.set(mesh.uuid, {
              colorHex: targetColor,
              map: tex,
              normalMap: mesh.material.normalMap || null,
              roughnessMap: mesh.material.roughnessMap || null,
              bumpMap: mesh.material.bumpMap || null,
              bumpScale: pbr.bumpScale,
              vertexColors: false
            });
            if (this.heatmapEnabled && this._lastHeatmapConfig) {
              this.setFitHeatmap(true, this._lastHeatmapConfig);
            }
          })
          .catch(() => {
            // Keep intrinsicMap gracefully if pattern fails to load
          });
      }
    });

    await this._applyProductPrint(garmentNode, { productImageUrl, colorHex: resolvedColor, isGenericColor, hasPattern: Boolean(textureUrl), isStale });
  }

  /**
   * In ảnh sản phẩm thật lên mặt trước của khuôn 3D (logo, họa tiết, túi, khóa kéo...).
   * Mặt sau/hai bên dùng màu chủ đạo lấy từ chính ảnh để đồng bộ.
   */
  async _applyProductPrint(garmentNode, { productImageUrl, colorHex, isGenericColor, hasPattern, isStale }) {
    const meshes = [];
    this._forEachMesh(garmentNode, (m) => {
      if (!m.material || this._isUntintedTrim(m)) return;
      const mn = m.material.name || '';
      if (mn.startsWith('M_Jeans_Cuff_Inside')) return;
      meshes.push(m);
    });
    const disable = () => meshes.forEach((m) => {
      const u = m.material.userData.printUniforms;
      if (u) u.uPrintOn.value = 0;
    });
    // Quần: ảnh chụp ống quần trải phẳng không khớp dáng chân 3D -> chỉ lấy màu, không in ảnh
    const isBottom = garmentNode.name.startsWith('Bottom_');
    if (!productImageUrl || hasPattern || this.printDisabled) { disable(); return; }

    const info = await analyzeProductPhoto(productImageUrl);
    if (isStale && isStale()) return;
    if (!info) { disable(); return; }

    // Biến thể có màu riêng khác hẳn màu ảnh -> chỉ đổi màu, không in ảnh (tránh in sai màu)
    const variantFar = !isGenericColor && info.hex && colorHex && hexDistance(info.hex, colorHex) > 95;
    if (isGenericColor && info.hex) {
      const c = calibrateTextileColorHex(info.hex);
      meshes.forEach((m) => {
        if ((m.material.name || '') === 'M_Top_Blazer_Lapel') { m.material.color.set(c).multiplyScalar(0.84); }
        else m.material.color.set(c);
        const st = this.originalStyles.get(m.uuid);
        if (st) st.colorHex = `#${m.material.color.getHexString()}`;
      });
    }
    if (!info.texture || variantFar || isBottom) { disable(); return; }

    // Khung chiếu = hình bao mặt trước của khuôn (tính trên lưới gốc, không đổi khi chỉnh số đo)
    if (!garmentNode.userData.printRect) {
      const box = new THREE.Box3();
      const v = new THREE.Vector3();
      meshes.forEach((m) => {
        const pos = m.geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i); box.expandByPoint(v); }
      });
      garmentNode.userData.printRect = box;
    }
    const box = garmentNode.userData.printRect;
    const h = box.max.y - box.min.y;
    const isTop = garmentNode.name.startsWith('Top_') || garmentNode.name.startsWith('Full_');
    if (isTop && garmentNode.userData.torsoHalfW === undefined) {
      // Nửa bề ngang thân áo 3D ở vùng eo/hông (không tính tay áo)
      const xs = [];
      const v = new THREE.Vector3();
      meshes.forEach((m) => {
        const pos = m.geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i);
          if (v.y > box.min.y + h * 0.04 && v.y < box.min.y + h * 0.22 && Math.abs(v.x) < 0.24) xs.push(Math.abs(v.x));
        }
      });
      xs.sort((p, q) => p - q);
      garmentNode.userData.torsoHalfW = xs.length ? xs[Math.floor(xs.length * 0.97)] : (box.max.x - box.min.x) / 2;
    }
    let rx = box.min.x, rw = box.max.x - box.min.x, clipX = 10;
    if (isTop && info.torsoU1 - info.torsoU0 < 0.98) {
      const hw = garmentNode.userData.torsoHalfW;
      rw = (2 * hw) / (info.torsoU1 - info.torsoU0);
      rx = -hw - info.torsoU0 * rw;
      clipX = hw;
    }
    meshes.forEach((m) => {
      const u = installPrintProjection(m.material);
      u.uPrintMap.value = info.texture;
      u.uPrintRect.value.set(rx, box.min.y, rw, h);
      u.uPrintClipX.value = clipX;
      u.uPrintOn.value = this.heatmapEnabled ? 0 : 1;
    });
  }

  _paintZoneHeatmapOnMesh(mesh, fitEval, fallbackHex = '#10B981') {
    const pos = mesh.geometry?.getAttribute('position');
    if (!pos) return;
    const zones = fitEval?.zoneDetails || [];
    const findColor = (k) => zones.find((z) => z.key === k)?.color;
    const overall = fitEval?.overallColor || fallbackHex;
    const cChest = new THREE.Color(findColor('chest') || overall);
    const cWaist = new THREE.Color(findColor('waist') || overall);
    const cHip = new THREE.Color(findColor('hip') || findColor('waist') || overall);

    const colors = new Float32Array(pos.count * 3);
    const tmp = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (y >= 1.15) {
        tmp.copy(cChest);
      } else if (y >= 1.05) {
        const t = (y - 1.05) / 0.10;
        tmp.copy(cWaist).lerp(cChest, t);
      } else if (y >= 0.92) {
        tmp.copy(cWaist);
      } else if (y >= 0.84) {
        const t = (y - 0.84) / 0.08;
        tmp.copy(cHip).lerp(cWaist, t);
      } else {
        tmp.copy(cHip);
      }
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }
    mesh.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }

  setFitHeatmap(enabled, statusOrSlotMap = '#10B981') {
    this.heatmapEnabled = enabled;
    this._lastHeatmapConfig = statusOrSlotMap;
    if (!this.avatarRoot) return;

    const getSlotEval = (slotKey) => {
      if (typeof statusOrSlotMap === 'string') return { overallColor: statusOrSlotMap, zoneDetails: [] };
      if (statusOrSlotMap && statusOrSlotMap[slotKey]) return statusOrSlotMap[slotKey];
      if (statusOrSlotMap && statusOrSlotMap.overallColor) return statusOrSlotMap;
      return { overallColor: '#10B981', zoneDetails: [] };
    };

    const applyToMesh = (m, slotKey) => {
      if (this._isPermNode(m) || this._isUntintedTrim(m) || !m.material) return;
      const pu = m.material.userData.printUniforms;
      if (pu) {
        if (enabled) { pu._wasOn = pu.uPrintOn.value; pu.uPrintOn.value = 0; }
        else if (pu._wasOn !== undefined) { pu.uPrintOn.value = pu._wasOn; }
      }
      if (enabled) {
        const evalObj = getSlotEval(slotKey);
        this._paintZoneHeatmapOnMesh(m, evalObj);
        m.material.map = null;
        m.material.normalMap = null;
        m.material.bumpMap = null;
        m.material.roughnessMap = null;
        m.material.metalnessMap = null;
        m.material.aoMap = null;
        m.material.metalness = 0.0;
        m.material.vertexColors = true;
        m.material.color.set('#ffffff');
      } else {
        const orig = this.originalStyles.get(m.uuid);
        if (orig) {
          m.material.vertexColors = Boolean(orig.vertexColors);
          m.material.color.set(orig.colorHex);
          m.material.map = orig.map;
          m.material.normalMap = orig.normalMap || null;
          m.material.roughnessMap = orig.roughnessMap || null;
          m.material.metalnessMap = m.userData.intrinsicMetalnessMap || null;
          m.material.metalness = m.userData.intrinsicMetalnessMap ? 1.0 : 0.0;
          m.material.aoMap = m.userData.intrinsicAoMap || null;
          if (m.material.aoMap) m.material.aoMapIntensity = 0.76;
          m.material.bumpMap = orig.bumpMap;
          m.material.bumpScale = orig.bumpScale;
        } else {
          m.material.vertexColors = false;
        }
      }
      m.material.needsUpdate = true;
    };

    for (const slotKey of ['top', 'bottom', 'full_body']) {
      for (const name of (this.slotMeshes[slotKey] || [])) {
        const node = this.avatarRoot.getObjectByName(name);
        if (!node || !node.visible) continue;
        this._forEachMesh(node, (m) => applyToMesh(m, slotKey));
      }
      const custom = this.customMeshes.get(slotKey);
      if (custom) {
        this._forEachMesh(custom, (m) => applyToMesh(m, slotKey));
      }
    }
  }

  setAutoRotate(enabled) {
    this.autoRotate = Boolean(enabled);
  }

  setCameraPreset(preset = 'full') {
    if (!this.webglSupported || !this.controls) return;
    if (preset === 'upper') { this.camera.position.set(0, 1.24, 2.08); this.controls.target.set(0, 1.18, 0); }
    else if (preset === 'side') { this.camera.position.set(2.70, 0.98, 3.05); this.controls.target.set(0, 0.82, 0); }
    else { this.camera.position.set(0, 0.94, 4.35); this.controls.target.set(0, 0.82, 0); }
    this.controls.update();
  }

  downloadScreenshot(filename = 'outfit-3d.png', meta = null) {
    if (!this.webglSupported || !this.renderer || this._contextLost) {
      alert('Khung 3D chưa sẵn sàng để chụp ảnh.');
      return;
    }
    this._renderFrame();
    const srcCanvas = this.renderer.domElement;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = srcCanvas.width;
    outCanvas.height = srcCanvas.height;
    const ctx = outCanvas.getContext('2d');
    ctx.drawImage(srcCanvas, 0, 0);

    // Watermark nhỏ chuyên nghiệp góc dưới phải
    const title = meta?.title || 'Phối Đồ 3D Studio';
    const priceText = meta?.priceText || '';
    const pad = Math.round(outCanvas.width * 0.025);
    const boxW = Math.min(outCanvas.width - pad * 2, Math.max(260, Math.round(outCanvas.width * 0.42)));
    const boxH = priceText ? 58 : 42;
    const bx = outCanvas.width - boxW - pad;
    const by = outCanvas.height - boxH - pad;

    ctx.save();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(bx, by, boxW, boxH, 10);
    else ctx.rect(bx, by, boxW, boxH);
    ctx.fill();

    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 10px Inter, Arial, sans-serif';
    ctx.fillText('FASHION 3D STUDIO', bx + 14, by + 16);

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 12px Inter, Arial, sans-serif';
    const clippedTitle = title.length > 38 ? `${title.slice(0, 35)}...` : title;
    ctx.fillText(clippedTitle, bx + 14, by + 33);

    if (priceText) {
      ctx.fillStyle = '#fbbf24';
      ctx.font = 'bold 12px Inter, Arial, sans-serif';
      ctx.fillText(priceText, bx + 14, by + 49);
    }
    ctx.restore();

    const a = document.createElement('a');
    a.href = outCanvas.toDataURL('image/png');
    a.download = filename;
    a.click();
  }

  _tick() {
    if (this._disposed || !this.webglSupported || !this.renderer) return;
    requestAnimationFrame(() => this._tick());
    if (this._contextLost) return;
    const t = this.clock.getElapsedTime();
    if (this.avatarRoot) {
      this.avatarRoot.rotation.y += this.autoRotate ? 0.005 : 0;
      const breath = 1 + Math.sin(t * 2.1) * 0.003;
      this.avatarRoot.scale.x = (this.avatarRoot.scale.y * 0.985) * breath;
    }
    this.controls?.update();
    this._renderFrame();
  }

  dispose() {
    this._disposed = true;
    this.resizeObserver?.disconnect();
    if (this.avatarRoot) {
      this.scene.remove(this.avatarRoot);
      this._disposeObject3D(this.avatarRoot);
      this.avatarRoot = null;
    }
    this.customMeshes.forEach((cg) => this._disposeObject3D(cg));
    this.customMeshes.clear();
    this.originalStyles.clear();
    this.scene.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => m?.dispose());
      }
    });
    this.lightBackdropTex?.dispose();
    this.darkBackdropTex?.dispose();
    this.lightWallTex?.dispose();
    this.darkWallTex?.dispose();
    this.lightFloorTex?.dispose();
    this.darkFloorTex?.dispose();
    this.walnutTex?.dispose();
    this.contactShadowTex?.dispose();
    this.skinPoreNormalMap?.dispose();
    this.scene.environment?.dispose();
    this.pmrem?.dispose();
    this.bumpTextures.forEach((tex) => tex.dispose());
    this.bumpTextures.clear();
    this.controls?.dispose();
    this.gtaoPass?.dispose?.();
    this.composer?.dispose?.();
    this.renderer?.dispose();
  }
}
