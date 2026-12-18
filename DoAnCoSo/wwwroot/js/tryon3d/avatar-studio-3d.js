import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  FABRIC_ARCHETYPES,
  applyAAAFabricShader,
  applyAAASkinShader,
  createAAACorneaMaterial,
  createAAAEyeAOMaterial,
  createAAAEyeMaterial,
  createAAAHairMaterial,
  createAAATearlineMaterial,
  createRealisticFabricDetailTexture,
  createRealisticSkinDetailNormalTexture,
  loadStudioHdrEnvironment,
  resolveFabricArchetype
} from '/js/tryon3d/pbr-shaders.js?v=blender53_real3d_v23';
import { StudioPostPipeline } from '/js/tryon3d/studio-postfx.js?v=blender53_real3d_v23';

const glbBufferCache = new Map();
const imageColorCache = new Map();
const compositeTextureCache = new Map();
const garmentPatternCache = new Map();

function normalizeViText(str = '') {
  return String(str || '').toLowerCase().replace(/đ/g, 'd').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function padViTokens(norm = '') {
  return ` ${String(norm || '').replace(/[^a-z0-9]+/g, ' ').trim()} `;
}

function calibrateTextileColorHex(hex) {
  if (!hex || typeof hex !== 'string') return '#F4F5F7';
  try {
    const c = new THREE.Color(hex);
    const hsl = { h: 0, s: 0, l: 0 };
    c.getHSL(hsl);
    // Preserve rich reds, navies, emeralds, cobalts & pastels accurately; only tame ultra-neon s > 0.72 CSS hexes
    if (hsl.s > 0.72) {
      hsl.s = 0.72 + (hsl.s - 0.72) * 0.35;
    }
    if (hsl.l < 0.055) {
      hsl.l = 0.055;
    } else if (hsl.l > 0.975) {
      hsl.l = 0.975;
    }
    c.setHSL(hsl.h, hsl.s, hsl.l);
    return `#${c.getHexString()}`;
  } catch {
    return hex;
  }
}

const FASHION_COLOR_RULES = [
  // Whites / Creams / Ivories
  ['trang kem', '#F4EFE6'], ['trang sua', '#F7F3EB'], ['trang nga', '#F5F0E4'], ['trang tinh', '#F7F8FA'],
  ['off white', '#F4F1EA'], ['ivory', '#F5F0E4'], ['kem bo', '#F2E5C8'], ['kem sua', '#F4ECDC'],
  ['kem sang', '#F3EDE1'], ['ecru', '#EAE2D3'], ['oatmeal', '#DFD7C8'],
  // Beiges / Sands / Camel / Taupe
  ['be cat', '#DFC9AC'], ['be sang', '#EAE0D0'], ['be dam', '#C7B296'], ['be kem', '#EAE0CE'],
  ['vang cat', '#DEC6A1'], ['taupe', '#8B7D70'], ['camel', '#C19564'], ['khaki', '#C3B091'],
  // Browns / Mocha / Espresso / Coffee
  ['nau hat de', '#6E422B'], ['nau socola', '#4A2E20'], ['chocolate', '#4A2E20'], ['espresso', '#3B261D'],
  ['mocha', '#7A5A46'], ['ca phe', '#6B4C38'], ['coffee', '#6B4C38'], ['nau cafe', '#6B4C38'],
  ['nau bo', '#945D34'], ['nau tay', '#7D4E32'], ['nau dat', '#6B4835'], ['nau reu', '#5C503C'],
  ['nau sang', '#9E7858'], ['nau dam', '#472E20'], ['cognac', '#8F4F2B'], ['caramel', '#A86B3A'],
  // Blacks / Charcoals / Greys / Heather
  ['than chi', '#363A42'], ['charcoal', '#363A42'], ['den nham', '#26282E'], ['den tuyen', '#1D1F24'],
  ['xam tieu', '#8C929C'], ['xam khoi', '#7A818C'], ['xam tro', '#757B84'], ['xam long chuot', '#5A6069'],
  ['xam chi', '#494F58'], ['xam dam', '#4B5563'], ['ghi dam', '#525864'], ['ghi sang', '#CBD1D9'],
  ['xam sang', '#CBD1D9'], ['xam nhat', '#D5D9E0'], ['xam bac', '#C4CAD2'], ['silver', '#C4CAD2'],
  ['heather', '#9CA3AF'],
  // Blues / Navies / Denims / Pastels
  ['xanh navy', '#1F324D'], ['navy', '#1F324D'], ['xanh than', '#1D2B42'], ['xanh den', '#192336'],
  ['xanh coban', '#1D4ED8'], ['cobalt', '#1D4ED8'], ['xanh hoang gia', '#21469E'],
  ['xanh jean nhat', '#7C9EC0'], ['xanh jean dam', '#2D4764'], ['xanh jean', '#44688F'],
  ['xanh denim', '#44688F'], ['indigo', '#2B4263'], ['denim', '#44688F'],
  ['xanh da troi', '#639CD9'], ['sky blue', '#6DA5DF'], ['xanh baby', '#93B7DC'], ['baby blue', '#93B7DC'],
  ['xanh pastel', '#A3C4E0'], ['xanh bang', '#B5CDE0'], ['xanh co vit', '#1F5E6B'], ['teal', '#1F5E6B'],
  ['xanh ngoc luc bao', '#1D6B52'], ['xanh luc bao', '#1D6B52'], ['xanh ngoc', '#3A948E'],
  ['xanh dam', '#1E3A5F'], ['xanh nhat', '#84A9CF'], ['xanh duong', '#2C598A'],
  // Greens / Sage / Mint / Olive / Emerald
  ['xanh sage', '#8FA38E'], ['sage', '#8FA38E'], ['xanh mint', '#8CC2B0'], ['xanh bac ha', '#8CC2B0'],
  ['mint', '#8CC2B0'], ['xanh reu', '#425434'], ['xanh oliu', '#52623B'], ['olive', '#52623B'],
  ['xanh quan doi', '#4A5638'], ['emerald', '#1D6B52'], ['xanh la nhat', '#80AE8E'],
  ['xanh bo', '#76945A'], ['xanh la', '#2D5E40'],
  // Reds / Burgundy / Wine / Terracotta
  ['do ruou', '#6E1F2A'], ['do vang', '#6E1F2A'], ['do man', '#6B2232'], ['do do', '#78242A'],
  ['burgundy', '#73222C'], ['maroon', '#691F27'], ['wine', '#6E1F2A'], ['do dat', '#9C3D32'],
  ['terracotta', '#B2533E'], ['do tuoi', '#B8292B'], ['do cam', '#C44229'],
  // Pinks / Blush / Dusty Rose / Coral
  ['hong phan', '#E8BFC8'], ['hong pastel', '#EBC7D1'], ['hong nhat', '#EAC4CE'], ['hong baby', '#ECC5D0'],
  ['hong dat', '#B87A82'], ['hong ruoc', '#C4848C'], ['dusty rose', '#B87A82'], ['blush', '#E5B8C0'],
  ['hong dao', '#E6A59C'], ['hong san ho', '#D97773'], ['hong sen', '#BA4A78'],
  // Purples / Lavender / Lilac / Dusty Plum
  ['tim khoi', '#847691'], ['tim pastel', '#C2B3D6'], ['tim nhat', '#C2B3D6'], ['tim hoa ca', '#B49FCC'],
  ['lavender', '#B3A2CE'], ['lilac', '#BEA9D6'], ['tim than', '#3D2E54'], ['tim man', '#5E3254'],
  ['plum', '#5E3254'],
  // Yellows / Butter / Mustard / Oranges
  ['vang bo', '#F0DF9E'], ['butter', '#F0DF9E'], ['vang pastel', '#F2E4AD'], ['vang nhat', '#EFE0A6'],
  ['vang chanh', '#E2C844'], ['vang nghe', '#C98D26'], ['mustard', '#C69228'], ['vang dong', '#B58938'],
  ['cam dat', '#BA5B38'], ['cam chay', '#B8522A'], ['cam dao', '#E29578'], ['cam san ho', '#DC6D55'],
  // Single-word core base colors (evaluated last on word boundaries so compound shades always win)
  ['trang', '#F4F5F7'], ['white', '#F4F5F7'],
  ['den', '#23252A'], ['black', '#23252A'],
  ['beige', '#E3D6C0'], ['kem', '#EBE1CE'], ['be', '#E3D6C0'],
  ['nau', '#63432B'], ['brown', '#63432B'],
  ['xam', '#949BA6'], ['ghi', '#949BA6'], ['grey', '#949BA6'], ['gray', '#949BA6'],
  ['blue', '#2C598A'], ['green', '#2D5E40'],
  ['do', '#A3292B'], ['red', '#A3292B'],
  ['hong', '#CD7E95'], ['pink', '#D992A7'],
  ['tim', '#614D80'], ['purple', '#614D80'],
  ['vang', '#CFA032'], ['yellow', '#CFA032'],
  ['cam', '#C65D2B'], ['orange', '#C65D2B']
];

const COARSE_LEGACY_HEXES = new Set([
  '#CBD5E1', '#15803D', '#DC2626', '#2563EB',
  '#9CA3AF', '#63432B', '#E3D6C0', '#EBE1CE', '#F4F5F7',
  '#2E5A88', '#2D5A3C', '#9E2A2B', '#C87A92', '#5D4B7A', '#C99A2E', '#C25928'
]);

function inferColorHexFromProductName(name = '', colorName = '') {
  const cNorm = normalizeViText(colorName).trim();
  if (cNorm && cNorm !== 'mac dinh' && cNorm !== 'default' && cNorm !== 'tieu chuan') {
    const paddedC = padViTokens(cNorm);
    for (const [kw, hex] of FASHION_COLOR_RULES) {
      if (paddedC.includes(` ${kw} `)) return hex;
    }
  }
  const cleanProd = normalizeViText(name)
    .replace(/\b(co be|be trai|be gai|bo do|do bo|do the thao|do lot|do ngu|do boi|tu do|cam giac|cam ket)\b/g, ' ');
  const paddedP = padViTokens(cleanProd);
  if (paddedP.trim()) {
    for (const [kw, hex] of FASHION_COLOR_RULES) {
      if (paddedP.includes(` ${kw} `)) return hex;
    }
  }
  return null;
}

function isWarmEarthGarmentHint(productName = '', colorName = '') {
  const combined = padViTokens(`${normalizeViText(productName)} ${normalizeViText(colorName)}`);
  return /\b(be|beige|kem|khaki|kaki|camel|taupe|nau|brown|mocha|ca phe|coffee|cognac|caramel|cam|orange|hong|pink|dao|blush|terracotta|do dat|vang cat|oatmeal|ecru)\b/.test(combined);
}

function isLikelyHumanSkinRgb(r, g, b) {
  return r > 145 && g > 92 && b > 64 && r > g && g > b && (r - b) > 24 && (r - g) > 11 && (r - b) < 105;
}

async function sampleProductImageHex(imageUrl, slot = 'top', allowWarmEarth = false) {
  if (!imageUrl || imageUrl.includes('no-image.png')) return null;
  const cacheKey = `${slot}::${allowWarmEarth ? 'warm' : 'std'}::${imageUrl}`;
  if (imageColorCache.has(cacheKey)) return imageColorCache.get(cacheKey);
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
        const full = ctx.getImageData(0, 0, w, h).data;
        const bins = new Map();
        const fallbackBins = new Map();
        const addBin = (map, r, g, b) => {
          const qr = Math.floor(r / 18), qg = Math.floor(g / 18), qb = Math.floor(b / 18);
          const key = `${qr},${qg},${qb}`;
          const cur = map.get(key) || { r: 0, g: 0, b: 0, n: 0 };
          cur.r += r; cur.g += g; cur.b += b; cur.n += 1;
          map.set(key, cur);
        };
        const samplePixel = (x, y) => {
          const idx = (y * w + x) * 4;
          const r = full[idx], g = full[idx + 1], b = full[idx + 2], a = full[idx + 3];
          if (a < 180) return;
          const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
          if (r > 246 && g > 246 && b > 246) return;
          if ((maxC - minC) < 6 && (r + g + b) / 3 > 238) return;
          addBin(fallbackBins, r, g, b);
          if (allowWarmEarth || !isLikelyHumanSkinRgb(r, g, b)) {
            addBin(bins, r, g, b);
          }
        };

        if (slot === 'bottom') {
          // Sample upper hip band + left & right thigh zones, explicitly skipping the center gap between legs!
          for (let y = 12; y <= 22; y++) {
            for (let x = 19; x <= 45; x++) samplePixel(x, y);
          }
          for (let y = 23; y <= 48; y++) {
            for (let x = 14; x <= 27; x++) samplePixel(x, y);
            for (let x = 37; x <= 50; x++) samplePixel(x, y);
          }
        } else {
          // Sample clean central torso swatch (x: 0.34..0.66, y: 0.34..0.66)
          for (let y = 21; y <= 43; y++) {
            for (let x = 21; x <= 43; x++) samplePixel(x, y);
          }
        }

        const active = bins.size > 0 ? bins : fallbackBins;
        let best = null;
        for (const bucket of active.values()) {
          if (!best || bucket.n > best.n) best = bucket;
        }
        if (!best || best.n < 6) { resolve(null); return; }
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
  imageColorCache.set(cacheKey, res);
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
// PHÂN TÍCH MÀU VẢI THẬT & TÁCH RIÊNG HỌA TIẾT IN NGỰC TRÊN ÁO THUN/HOODIE 3D
// - Không bao giờ dán nguyên tấm ảnh chụp áo sơ mi/blazer/áo khoác/polo trơn đè lên cổ & ve áo 3D.
// - Chỉ tách phần hình in/logo nằm gọn trong vùng ngực áo thun/hoodie (nền vải -> trong suốt).
// =====================================================================
const productPrintCache = new Map();

function _colorDist(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function _smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-5, e1 - e0)));
  return t * t * (3 - 2 * t);
}

async function analyzeProductPhoto(imageUrl, slot = 'top') {
  if (!imageUrl || imageUrl.includes('no-image.png')) return null;
  const cacheKey = `${slot}::${imageUrl}`;
  if (productPrintCache.has(cacheKey)) return productPrintCache.get(cacheKey);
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
    const borderNoise = border.reduce((acc, i) => acc + _colorDist(R[i], G[i], B[i], bgR, bgG, bgB), 0) / border.length;
    if (bgLum < 150 || borderNoise > 22) return { hex: null, texture: null, hasChestGraphic: false, reason: 'busy-background' };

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
    // Đối xứng trái-phải chỉ áp dụng cho thân áo (tránh lấp khoảng trống giữa 2 ống quần!)
    if (slot !== 'bottom') {
      let sx = 0, sn = 0;
      for (let i = 0; i < N; i++) if (!isBg[i]) { sx += i % W; sn++; }
      if (sn > 0) {
        const cx2 = Math.round((2 * sx) / sn);
        const garment = new Uint8Array(N);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const i = y * W + x;
          if (!isBg[i]) { garment[i] = 1; const mx = cx2 - x; if (mx >= 0 && mx < W) garment[y * W + mx] = 1; }
        }
        isBg = floodFromBorder((i) => !garment[i]);
      }
    }

    let x0 = W, y0 = H, x1 = -1, y1 = -1, cnt = 0, skin = 0;
    const rowCnt = new Uint32Array(H), colCnt = new Uint32Array(W);
    for (let i = 0; i < N; i++) {
      if (isBg[i]) continue;
      const x = i % W, y = (i / W) | 0;
      rowCnt[y]++; colCnt[x]++; cnt++;
      const r = R[i], g = G[i], b = B[i];
      if (isLikelyHumanSkinRgb(r, g, b)) skin++;
    }
    if (cnt < N * 0.06) return { hex: null, texture: null, hasChestGraphic: false, reason: 'no-garment' };
    const minRow = W * 0.02, minCol = H * 0.02;
    for (let y = 0; y < H; y++) if (rowCnt[y] > minRow) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    for (let x = 0; x < W; x++) if (colCnt[x] > minCol) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
    if (x1 <= x0 || y1 <= y0) return null;

    const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
    const isWarmGarmentOverall = (skin / Math.max(1, cnt)) > 0.40;

    // Màu chủ đạo của vải: áo lấy vùng trung tâm thân; quần lấy vùng hông trên + hai ống đùi trái/phải (tránh khe hở giữa 2 ống quần)
    const zoneBins = new Map();
    const allBins = new Map();
    const warmFallbackBins = new Map();
    const addColorBin = (map, r, g, b) => {
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const cur = map.get(key) || { r: 0, g: 0, b: 0, n: 0 };
      cur.r += r; cur.g += g; cur.b += b; cur.n++;
      map.set(key, cur);
    };
    for (let y = y0; y <= y1; y++) {
      const ry = (y - y0) / Math.max(1, ch);
      for (let x = x0; x <= x1; x++) {
        const i = y * W + x;
        if (isBg[i]) continue;
        const r = R[i], g = G[i], b = B[i];
        // Bỏ điểm trùng sát màu nền lọt vào giữa 2 ống quần
        if (slot === 'bottom' && bgDist[i] < 16) continue;
        addColorBin(warmFallbackBins, r, g, b);
        if (!isWarmGarmentOverall && isLikelyHumanSkinRgb(r, g, b)) continue;
        addColorBin(allBins, r, g, b);
        const rx = (x - x0) / Math.max(1, cw);
        const inPreferredZone = slot === 'bottom'
          ? ((ry >= 0.08 && ry <= 0.34 && rx >= 0.22 && rx <= 0.78) || (ry > 0.30 && ry <= 0.80 && ((rx >= 0.10 && rx <= 0.43) || (rx >= 0.57 && rx <= 0.90))))
          : (rx >= 0.24 && rx <= 0.76 && ry >= 0.22 && ry <= 0.82);
        if (inPreferredZone) addColorBin(zoneBins, r, g, b);
      }
    }
    const chosenBins = zoneBins.size >= 3 ? zoneBins : (allBins.size > 0 ? allBins : warmFallbackBins);
    let best = null;
    for (const v of chosenBins.values()) if (!best || v.n > best.n) best = v;
    if (!best) return { hex: null, texture: null, hasChestGraphic: false, reason: 'no-cloth-bin' };
    const baseR = best.r / best.n, baseG = best.g / best.n, baseB = best.b / best.n;
    const toHex = (v) => Math.min(255, Math.max(0, Math.round(v))).toString(16).padStart(2, '0');
    const hex = `#${toHex(baseR)}${toHex(baseG)}${toHex(baseB)}`;

    if (slot === 'bottom') {
      return { hex, texture: null, hasChestGraphic: false, reason: 'bottom-color-only' };
    }

    let edgeHits = 0;
    for (let x = 0; x < W; x++) { if (!isBg[x]) edgeHits++; if (!isBg[(H - 1) * W + x]) edgeHits++; }
    for (let y = 0; y < H; y++) { if (!isBg[y * W]) edgeHits++; if (!isBg[y * W + W - 1]) edgeHits++; }
    const touchesFrame = edgeHits > (W + H) * 2 * 0.03;
    const skinRatio = skin / Math.max(1, cnt);
    const isModelPhoto = (skinRatio > 0.07 && !isWarmGarmentOverall) || touchesFrame;
    if (isModelPhoto) return { hex, texture: null, hasChestGraphic: false, reason: 'model-photo' };

    // Ước lượng bề ngang THÂN áo trong ảnh (bỏ phần tay áo hai bên) ở vùng dưới nách
    const runs = [];
    for (let y = Math.round(y0 + ch * 0.56); y <= Math.round(y0 + ch * 0.86); y += 2) {
      const cx = Math.round((x0 + x1) / 2);
      if (y < 0 || y >= H || isBg[y * W + cx]) continue;
      let a = cx, b = cx;
      while (a > x0 && !isBg[y * W + a - 1]) a--;
      while (b < x1 && !isBg[y * W + b + 1]) b++;
      runs.push([(a - x0) / cw, (b - x0) / cw]);
    }
    let torsoU0 = 0.16, torsoU1 = 0.84;
    if (runs.length >= 4) {
      const l = runs.map((r) => r[0]).sort((p, q) => p - q), r = runs.map((r) => r[1]).sort((p, q) => p - q);
      torsoU0 = l[l.length >> 1]; torsoU1 = r[r.length >> 1];
      if (torsoU1 - torsoU0 < 0.25) { torsoU0 = 0.16; torsoU1 = 0.84; }
    }

    // Kiểm tra cụm hình in/logo thực sự bên trong vùng ngực (tách biệt hoàn toàn khỏi cổ áo, vai, gấu áo!)
    const uChest0 = Math.min(0.42, torsoU0 + (torsoU1 - torsoU0) * 0.14);
    const uChest1 = Math.max(0.58, torsoU1 - (torsoU1 - torsoU0) * 0.14);
    const vChest0 = 0.21;
    const vChest1 = 0.76;

    let chestTotal = 0;
    let chestGraphicPx = 0;
    let chestDistSum = 0;
    let perimTotal = 0;
    let perimHighPx = 0;

    for (let y = y0 + 2; y <= y1 - 2; y++) {
      const v = (y - y0) / ch;
      for (let x = x0 + 2; x <= x1 - 2; x++) {
        const i = y * W + x;
        if (isBg[i] || isBg[i - 1] || isBg[i + 1] || isBg[i - W] || isBg[i + W]) continue;
        const u = (x - x0) / cw;
        const dBase = _colorDist(R[i], G[i], B[i], baseR, baseG, baseB);
        const edgeGrad = Math.max(Math.abs(lum[i + 1] - lum[i - 1]), Math.abs(lum[i + W] - lum[i - W]));
        const isInk = dBase > 46 && (dBase > 64 || edgeGrad > 11);

        if (u >= uChest0 && u <= uChest1 && v >= vChest0 && v <= vChest1) {
          chestTotal++;
          if (isInk) {
            chestGraphicPx++;
            chestDistSum += dBase;
          }
        } else if ((v >= 0.08 && v < 0.17 && u >= 0.30 && u <= 0.70) || (v > 0.83 && v <= 0.94 && u >= uChest0 && u <= uChest1)) {
          perimTotal++;
          if (isInk) perimHighPx++;
        }
      }
    }

    const chestRatio = chestTotal > 40 ? (chestGraphicPx / chestTotal) : 0;
    const perimRatio = perimTotal > 20 ? (perimHighPx / perimTotal) : 0;
    const meanInkDist = chestGraphicPx > 0 ? (chestDistSum / chestGraphicPx) : 0;
    const hasChestGraphic = chestGraphicPx >= 18
      && chestRatio >= 0.014
      && chestRatio <= 0.56
      && meanInkDist >= 56
      && chestRatio > perimRatio * 1.45;

    if (!hasChestGraphic) {
      return { hex, texture: null, hasChestGraphic: false, aspect: cw / ch, torsoU0, torsoU1, reason: 'plain-garment' };
    }

    // Tách RIÊNG lớp mực hình in/logo vùng ngực (nền vải trơn, cổ áo, tay áo, gấu áo -> alpha = 0 hoàn toàn!)
    const out = document.createElement('canvas');
    const upscale = Math.min(3.5, 896 / Math.max(cw, ch));
    out.width = Math.max(32, Math.round(cw * upscale));
    out.height = Math.max(32, Math.round(ch * upscale));
    const octx = out.getContext('2d', { willReadFrequently: true });
    octx.imageSmoothingQuality = 'high';
    const fx = (img.naturalWidth || img.width) / W, fy = (img.naturalHeight || img.height) / H;
    octx.drawImage(img, x0 * fx, y0 * fy, cw * fx, ch * fy, 0, 0, out.width, out.height);

    const maskCv = document.createElement('canvas');
    maskCv.width = cw; maskCv.height = ch;
    const mctx = maskCv.getContext('2d');
    const md = mctx.createImageData(cw, ch);

    const safeU0 = torsoU0 + (torsoU1 - torsoU0) * 0.10;
    const safeU1 = torsoU1 - (torsoU1 - torsoU0) * 0.10;
    const safeV0 = 0.19;
    const safeV1 = 0.78;

    for (let y = 0; y < ch; y++) {
      const v = y / Math.max(1, ch);
      const winV = _smoothstep(safeV0, safeV0 + 0.045, v) * (1.0 - _smoothstep(safeV1 - 0.045, safeV1, v));
      for (let x = 0; x < cw; x++) {
        const u = x / Math.max(1, cw);
        const winU = _smoothstep(safeU0, safeU0 + 0.045, u) * (1.0 - _smoothstep(safeU1 - 0.045, safeU1, u));
        const win = winU * winV;
        const idx = (y + y0) * W + (x + x0);
        let alpha = 0;
        if (win > 0.005 && !isBg[idx]) {
          const dBase = _colorDist(R[idx], G[idx], B[idx], baseR, baseG, baseB);
          const inkMask = _smoothstep(32, 56, dBase);
          alpha = Math.round(255 * win * inkMask);
        }
        md.data[(y * cw + x) * 4 + 3] = alpha;
      }
    }
    mctx.putImageData(md, 0, 0);

    octx.globalCompositeOperation = 'destination-in';
    octx.filter = 'blur(0.9px)';
    octx.drawImage(maskCv, 0, 0, out.width, out.height);
    octx.filter = 'none';
    octx.globalCompositeOperation = 'source-over';

    // Color-decontaminate semi-transparent ink boundary pixels so dark/colored tee cloth never fringes onto graphic ink
    try {
      const outImg = octx.getImageData(0, 0, out.width, out.height);
      const od = outImg.data;
      for (let p = 0; p < od.length; p += 4) {
        const aByte = od[p + 3];
        if (aByte > 6 && aByte < 245) {
          const a = aByte / 255;
          const denom = Math.max(0.24, a);
          const ur = Math.min(255, Math.max(0, (od[p] - (1 - a) * baseR) / denom));
          const ug = Math.min(255, Math.max(0, (od[p + 1] - (1 - a) * baseG) / denom));
          const ub = Math.min(255, Math.max(0, (od[p + 2] - (1 - a) * baseB) / denom));
          const wUnmix = 1.0 - _smoothstep(0.45, 0.94, a);
          od[p] = Math.round(od[p] + (ur - od[p]) * wUnmix);
          od[p + 1] = Math.round(od[p + 1] + (ug - od[p + 1]) * wUnmix);
          od[p + 2] = Math.round(od[p + 2] + (ub - od[p + 2]) * wUnmix);
        }
      }
      octx.putImageData(outImg, 0, 0);
    } catch { /* ignore readback issue */ }

    const tex = new THREE.CanvasTexture(out);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    return { hex, texture: tex, hasChestGraphic: true, aspect: cw / ch, torsoU0, torsoU1, reason: 'chest-graphic' };
  })();
  productPrintCache.set(cacheKey, job);
  return job;
}

// =====================================================================
// OFFSCREEN CANVAS GARMENT SWATCH & SEAMLESS 512x512 PATTERN EXTRACTOR
// - Trích xuất trực tiếp họa tiết sọc dọc, kẻ ngang, caro, wash jean,
//   dệt kim xám tiêu/melange, dạ tweed/bouclé từ ảnh sản phẩm thật.
// - Loại bỏ ánh sáng flash phẳng & biên nối (mirror-blend / toroidal cross-fade)
//   để ánh sáng 3D PBR của Three.js tạo khối tự nhiên.
// =====================================================================
function detectKeywordPatternKind(productName = '', materialName = '', baseMeshCode = '') {
  const norm = padViTokens(`${normalizeViText(productName)} ${normalizeViText(materialName)}`);
  const bm = String(baseMeshCode || '');

  if (/\b(caro|ca ro|ke o|plaid|check|checked|gingham|tartan|flannel)\b/.test(norm)) {
    return 'plaid_check';
  }
  if (/\b(soc doc|ke doc|det soc doc|pinstripe|soc tam)\b/.test(norm)) {
    return 'stripe_vertical';
  }
  if (/\b(ke ngang|soc ngang|ke soc ngang|breton)\b/.test(norm)) {
    return 'stripe_horizontal';
  }
  if (/\b(ke soc|phoi soc|det soc|striped|stripe)\b/.test(norm)) {
    return 'stripe_auto';
  }
  if (/\b(tweed|boucle|xam tieu|muoi tieu|melange|heather|xuong ca|herringbone|jacquard|van noi|det kim hoa tiet)\b/.test(norm)) {
    return 'tweed_melange';
  }
  if (/\b(hoa nhi|in hoa|vay hoa|dam hoa|floral|cham bi|polka)\b/.test(norm)) {
    return 'allover_print';
  }
  // Note: Bottom_Jeans & Bottom_Jeans_Wide already carry dedicated 1024x1024 UV-mapped 3D vintage wash + 3x1 twill weave detail maps;
  // never tile 2D e-commerce trousers photographs across 3D jeans legs!
  return null;
}

function boxBlur2DFloat(src, w, h, radius) {
  const r = Math.max(1, Math.min(Math.floor(Math.min(w, h) / 2) - 1, Math.round(radius)));
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const inv = 1 / (2 * r + 1);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let dx = -r; dx <= r; dx++) {
      const cx = Math.max(0, Math.min(w - 1, dx));
      sum += src[row + cx];
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum * inv;
      const xOut = Math.max(0, x - r);
      const xIn = Math.min(w - 1, x + r + 1);
      sum += src[row + xIn] - src[row + xOut];
    }
  }

  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let dy = -r; dy <= r; dy++) {
      const cy = Math.max(0, Math.min(h - 1, dy));
      sum += tmp[cy * w + x];
    }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum * inv;
      const yOut = Math.max(0, y - r);
      const yIn = Math.min(h - 1, y + r + 1);
      sum += tmp[yIn * w + x] - tmp[yOut * w + x];
    }
  }
  return out;
}

function countZeroCrossings(profile, deadband = 1.15) {
  let crossings = 0;
  let prevSign = 0;
  for (let i = 0; i < profile.length; i++) {
    const v = profile[i];
    const sign = v > deadband ? 1 : (v < -deadband ? -1 : 0);
    if (sign !== 0) {
      if (prevSign !== 0 && sign !== prevSign) crossings++;
      prevSign = sign;
    }
  }
  return crossings;
}

function synthesizeSeamless512Texture(patchR, patchG, patchB, S, patternKind, maxAniso = 8) {
  const outSize = 512;
  const isGeometric = patternKind === 'stripe_vertical' || patternKind === 'stripe_horizontal' || patternKind === 'plaid_check';

  const sampleBilinear = (buf, fx, fy) => {
    const cx = Math.max(0, Math.min(S - 1.001, fx));
    const cy = Math.max(0, Math.min(S - 1.001, fy));
    const x0 = cx | 0, y0 = cy | 0;
    const x1 = Math.min(S - 1, x0 + 1), y1 = Math.min(S - 1, y0 + 1);
    const tx = cx - x0, ty = cy - y0;
    const a = buf[y0 * S + x0] * (1 - tx) + buf[y0 * S + x1] * tx;
    const b = buf[y1 * S + x0] * (1 - tx) + buf[y1 * S + x1] * tx;
    return a * (1 - ty) + b * ty;
  };

  const outCv = document.createElement('canvas');
  outCv.width = outSize;
  outCv.height = outSize;
  const octx = outCv.getContext('2d');
  const imgData = octx.createImageData(outSize, outSize);
  const dst = imgData.data;

  if (patternKind === 'stripe_vertical' || patternKind === 'stripe_horizontal') {
    // 1D median-filtered stripe synthesis: preserves exact vertical/horizontal pinstripe spacing & colors
    // while mathematically erasing localized chest badges/numbers/collars (e.g. "26" emblems) from tiling onto sleeves!
    const margin = Math.max(2, Math.round(0.06 * S));
    const inner = Math.max(8, S - 2 * margin);
    const profR = new Float32Array(inner);
    const profG = new Float32Array(inner);
    const profB = new Float32Array(inner);
    const tmpR = new Float32Array(inner);
    const tmpG = new Float32Array(inner);
    const tmpB = new Float32Array(inner);
    const midIdx = inner >> 1;
    for (let i = 0; i < inner; i++) {
      for (let j = 0; j < inner; j++) {
        const idx = patternKind === 'stripe_vertical'
          ? ((margin + j) * S + (margin + i))
          : ((margin + i) * S + (margin + j));
        tmpR[j] = patchR[idx];
        tmpG[j] = patchG[idx];
        tmpB[j] = patchB[idx];
      }
      tmpR.sort();
      tmpG.sort();
      tmpB.sort();
      profR[i] = tmpR[midIdx];
      profG[i] = tmpG[midIdx];
      profB[i] = tmpB[midIdx];
    }
    const sample1D = (arr, f) => {
      const cf = Math.max(0, Math.min(inner - 1.001, f));
      const i0 = cf | 0;
      const i1 = Math.min(inner - 1, i0 + 1);
      const t = cf - i0;
      return arr[i0] * (1 - t) + arr[i1] * t;
    };
    for (let y = 0; y < outSize; y++) {
      const v2 = (y / outSize) * 2.0;
      const my = v2 <= 1.0 ? v2 : (2.0 - v2);
      for (let x = 0; x < outSize; x++) {
        const u2 = (x / outSize) * 2.0;
        const mx = u2 <= 1.0 ? u2 : (2.0 - u2);
        const fCoord = (patternKind === 'stripe_vertical' ? mx : my) * (inner - 1);
        const di = (y * outSize + x) * 4;
        dst[di] = Math.min(255, Math.max(0, Math.round(sample1D(profR, fCoord))));
        dst[di + 1] = Math.min(255, Math.max(0, Math.round(sample1D(profG, fCoord))));
        dst[di + 2] = Math.min(255, Math.max(0, Math.round(sample1D(profB, fCoord))));
        dst[di + 3] = 255;
      }
    }
  } else if (isGeometric) {
    // 2x2 symmetric mirror-folded seamless tile with soft edge feathering: keeps plaid checks 100% straight
    const margin = 0.045 * (S - 1);
    const span = (S - 1) - 2 * margin;
    for (let y = 0; y < outSize; y++) {
      const v2 = (y / outSize) * 2.0;
      const my = v2 <= 1.0 ? v2 : (2.0 - v2);
      const sy = margin + my * span;
      for (let x = 0; x < outSize; x++) {
        const u2 = (x / outSize) * 2.0;
        const mx = u2 <= 1.0 ? u2 : (2.0 - u2);
        const sx = margin + mx * span;
        const di = (y * outSize + x) * 4;
        dst[di] = Math.min(255, Math.max(0, Math.round(sampleBilinear(patchR, sx, sy))));
        dst[di + 1] = Math.min(255, Math.max(0, Math.round(sampleBilinear(patchG, sx, sy))));
        dst[di + 2] = Math.min(255, Math.max(0, Math.round(sampleBilinear(patchB, sx, sy))));
        dst[di + 3] = 255;
      }
    }
  } else {
    // Toroidal C^1 raised-cosine 4-offset cross-fade quilting (2x2 cycles across 512x512): zero seams, zero mirror Rorschach
    const TAU = Math.PI * 2;
    const cycles = 2.0;
    const innerSpan = S - 2;
    const sampleWrap = (buf, u, v) => {
      const uu = u - Math.floor(u);
      const vv = v - Math.floor(v);
      return sampleBilinear(buf, 1 + uu * innerSpan, 1 + vv * innerSpan);
    };

    for (let y = 0; y < outSize; y++) {
      const v = ((y / outSize) * cycles) % 1.0;
      const wy = 0.5 - 0.5 * Math.cos(TAU * v);
      const vShift = (v + 0.5) % 1.0;
      for (let x = 0; x < outSize; x++) {
        const u = ((x / outSize) * cycles) % 1.0;
        const wx = 0.5 - 0.5 * Math.cos(TAU * u);
        const uShift = (u + 0.5) % 1.0;

        const w00 = (1 - wx) * (1 - wy);
        const w10 = wx * (1 - wy);
        const w01 = (1 - wx) * wy;
        const w11 = wx * wy;

        const r = sampleWrap(patchR, uShift, vShift) * w00
          + sampleWrap(patchR, u, vShift) * w10
          + sampleWrap(patchR, uShift, v) * w01
          + sampleWrap(patchR, u, v) * w11;
        const g = sampleWrap(patchG, uShift, vShift) * w00
          + sampleWrap(patchG, u, vShift) * w10
          + sampleWrap(patchG, uShift, v) * w01
          + sampleWrap(patchG, u, v) * w11;
        const b = sampleWrap(patchB, uShift, vShift) * w00
          + sampleWrap(patchB, u, vShift) * w10
          + sampleWrap(patchB, uShift, v) * w01
          + sampleWrap(patchB, u, v) * w11;

        const di = (y * outSize + x) * 4;
        dst[di] = Math.min(255, Math.max(0, Math.round(r)));
        dst[di + 1] = Math.min(255, Math.max(0, Math.round(g)));
        dst[di + 2] = Math.min(255, Math.max(0, Math.round(b)));
        dst[di + 3] = 255;
      }
    }
  }

  octx.putImageData(imgData, 0, 0);
  const tex = new THREE.CanvasTexture(outCv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.flipY = false;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

async function extractGarmentSwatchAndPattern(imageUrl, {
  slot = 'top',
  baseMeshCode = 'Top_TShirt',
  productName = '',
  materialName = '',
  colorName = '',
  isGraphicEligibleTop = false,
  hasChestGraphic = false,
  maxAniso = 8
} = {}) {
  if (!imageUrl || imageUrl.includes('no-image.png')) return null;
  const keywordKind = detectKeywordPatternKind(productName, materialName, baseMeshCode);
  const allowWarmEarth = isWarmEarthGarmentHint(productName, colorName);
  const cacheKey = `${slot}::${baseMeshCode}::${keywordKind || 'auto'}::${allowWarmEarth ? 'w' : 's'}::${hasChestGraphic ? 'g1' : 'g0'}::${imageUrl}`;
  if (garmentPatternCache.has(cacheKey)) return garmentPatternCache.get(cacheKey);

  const job = (async () => {
    let img;
    try { img = await loadImageElement(imageUrl); } catch { return null; }
    const natW = img.naturalWidth || img.width || 0;
    const natH = img.naturalHeight || img.height || 0;
    if (natW < 48 || natH < 48) return null;

    // Step 1: Coarse 256px pass to estimate border background RGB & select cleanest swatch rectangle
    const cW = Math.min(280, natW);
    const cH = Math.max(32, Math.round((natH / natW) * cW));
    const coarseCv = document.createElement('canvas');
    coarseCv.width = cW;
    coarseCv.height = cH;
    const cctx = coarseCv.getContext('2d', { willReadFrequently: true });
    cctx.drawImage(img, 0, 0, cW, cH);
    let cData;
    try { cData = cctx.getImageData(0, 0, cW, cH).data; } catch { return null; }

    const borderR = [], borderG = [], borderB = [];
    for (let x = 0; x < cW; x += 2) {
      const iTop = x * 4, iBot = ((cH - 1) * cW + x) * 4;
      borderR.push(cData[iTop], cData[iBot]);
      borderG.push(cData[iTop + 1], cData[iBot + 1]);
      borderB.push(cData[iTop + 2], cData[iBot + 2]);
    }
    for (let y = 0; y < cH; y += 2) {
      const iL = (y * cW) * 4, iR = (y * cW + cW - 1) * 4;
      borderR.push(cData[iL], cData[iR]);
      borderG.push(cData[iL + 1], cData[iR + 1]);
      borderB.push(cData[iL + 2], cData[iR + 2]);
    }
    const medianOf = (arr) => { const s = arr.slice().sort((a, b) => a - b); return s[s.length >> 1] || 245; };
    const bgR = medianOf(borderR), bgG = medianOf(borderG), bgB = medianOf(borderB);
    let borderSpread = 0;
    for (let i = 0; i < borderR.length; i++) {
      borderSpread += _colorDist(borderR[i], borderG[i], borderB[i], bgR, bgG, bgB);
    }
    borderSpread /= Math.max(1, borderR.length);
    const hasUniformBg = borderSpread < 26 && ((bgR + bgG + bgB) / 3) > 165;

    // Candidate normalized swatch rectangles avoiding collar tags, skin, background & inner-leg gap
    const normName = normalizeViText(productName);
    const isSkirt = slot === 'bottom' && (baseMeshCode === 'Bottom_Skirt' || normName.includes('chan vay') || normName.includes('skirt'));
    const isOpenFrontOuter = slot === 'top' && (
      baseMeshCode === 'Top_Blazer' || baseMeshCode === 'Top_Jacket' ||
      /\b(blazer|vest|cardigan|khoac|jacket|bomber|trench|mang to)\b/.test(normName)
    );

    let candidates;
    if (slot === 'bottom' && !isSkirt) {
      // Single-leg patch (left thigh x: 0.30..0.46, y: 0.32..0.62; right thigh mirror x: 0.54..0.70, y: 0.32..0.62)
      candidates = [
        { x0: 0.30, x1: 0.46, y0: 0.32, y1: 0.62 },
        { x0: 0.54, x1: 0.70, y0: 0.32, y1: 0.62 }
      ];
    } else if (isOpenFrontOuter) {
      // Quarter-chest panel patches avoiding center lapel V-opening / inner shirt / zipper
      candidates = [
        { x0: 0.33, x1: 0.45, y0: 0.38, y1: 0.62 },
        { x0: 0.55, x1: 0.67, y0: 0.38, y1: 0.62 },
        { x0: 0.36, x1: 0.64, y0: 0.36, y1: 0.62 }
      ];
    } else {
      // Clean central torso / skirt / dress fabric swatch patch (x: 0.36..0.64, y: 0.36..0.62)
      candidates = [
        { x0: 0.36, x1: 0.64, y0: 0.36, y1: 0.62 }
      ];
    }

    const scoreCandidate = (rect) => {
      const px0 = Math.max(0, Math.floor(rect.x0 * cW));
      const px1 = Math.min(cW - 1, Math.ceil(rect.x1 * cW));
      const py0 = Math.max(0, Math.floor(rect.y0 * cH));
      const py1 = Math.min(cH - 1, Math.ceil(rect.y1 * cH));
      let total = 0, valid = 0, warmSkinHits = 0;
      for (let y = py0; y <= py1; y++) {
        for (let x = px0; x <= px1; x++) {
          total++;
          const idx = (y * cW + x) * 4;
          const r = cData[idx], g = cData[idx + 1], b = cData[idx + 2], a = cData[idx + 3];
          if (a < 180) continue;
          if (hasUniformBg && _colorDist(r, g, b, bgR, bgG, bgB) < 17 && (r + g + b) / 3 > 228) continue;
          if (isLikelyHumanSkinRgb(r, g, b)) warmSkinHits++;
          valid++;
        }
      }
      const warmIsCloth = allowWarmEarth || (warmSkinHits / Math.max(1, valid)) > 0.46;
      const cleanValid = warmIsCloth ? valid : Math.max(0, valid - warmSkinHits);
      return { rect, validRatio: cleanValid / Math.max(1, total), warmIsCloth };
    };

    let bestCand = scoreCandidate(candidates[0]);
    for (let i = 1; i < candidates.length; i++) {
      const sc = scoreCandidate(candidates[i]);
      if (sc.validRatio > bestCand.validRatio + 0.04) bestCand = sc;
    }
    if (bestCand.validRatio < 0.38) return null;

    // Step 2: Sample high-resolution SxS (144x144) swatch directly from original full-res image
    const S = 144;
    const patchCv = document.createElement('canvas');
    patchCv.width = S;
    patchCv.height = S;
    const pctx = patchCv.getContext('2d', { willReadFrequently: true });
    pctx.imageSmoothingEnabled = true;
    pctx.imageSmoothingQuality = 'high';
    const sx0 = bestCand.rect.x0 * natW;
    const sy0 = bestCand.rect.y0 * natH;
    const sw = Math.max(16, (bestCand.rect.x1 - bestCand.rect.x0) * natW);
    const sh = Math.max(16, (bestCand.rect.y1 - bestCand.rect.y0) * natH);
    pctx.drawImage(img, sx0, sy0, sw, sh, 0, 0, S, S);
    let pData;
    try { pData = pctx.getImageData(0, 0, S, S).data; } catch { return null; }

    const N = S * S;
    const pR = new Float32Array(N);
    const pG = new Float32Array(N);
    const pB = new Float32Array(N);
    const validMask = new Uint8Array(N);
    const rList = [], gList = [], bList = [];

    for (let i = 0; i < N; i++) {
      const r = pData[i * 4], g = pData[i * 4 + 1], b = pData[i * 4 + 2], a = pData[i * 4 + 3];
      pR[i] = r; pG[i] = g; pB[i] = b;
      if (a < 180) continue;
      if (hasUniformBg && _colorDist(r, g, b, bgR, bgG, bgB) < 16 && (r + g + b) / 3 > 232) continue;
      if (!bestCand.warmIsCloth && isLikelyHumanSkinRgb(r, g, b)) continue;
      validMask[i] = 1;
      if ((i & 3) === 0) { rList.push(r); gList.push(g); bList.push(b); }
    }
    if (rList.length < 40) return null;
    const medR = medianOf(rList), medG = medianOf(gList), medB = medianOf(bList);

    // Inpaint any excluded background/skin/specular-tag pixels along column/row neighbors
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const i = y * S + x;
        if (validMask[i]) continue;
        let sr = 0, sg = 0, sb = 0, wn = 0;
        for (let d = 1; d <= 14; d++) {
          if (y >= d && validMask[(y - d) * S + x]) {
            const j = (y - d) * S + x; sr += pR[j]; sg += pG[j]; sb += pB[j]; wn++;
          }
          if (y + d < S && validMask[(y + d) * S + x]) {
            const j = (y + d) * S + x; sr += pR[j]; sg += pG[j]; sb += pB[j]; wn++;
          }
          if (wn >= 2) break;
        }
        if (wn > 0) {
          pR[i] = sr / wn; pG[i] = sg / wn; pB[i] = sb / wn;
        } else {
          pR[i] = medR; pG[i] = medG; pB[i] = medB;
        }
      }
    }

    // Step 3: Macro illumination normalization (de-light studio flash hotspot while preserving stripes/checks/wash/knit)
    const lum = new Float32Array(N);
    let sumR = 0, sumG = 0, sumB = 0, sumLum = 0;
    for (let i = 0; i < N; i++) {
      const l = 0.2126 * pR[i] + 0.7152 * pG[i] + 0.0722 * pB[i];
      lum[i] = l;
      sumR += pR[i]; sumG += pG[i]; sumB += pB[i]; sumLum += l;
    }
    const meanR = sumR / N, meanG = sumG / N, meanB = sumB / N;
    const meanLum = Math.max(8, sumLum / N);
    const toHex = (v) => Math.min(255, Math.max(0, Math.round(v))).toString(16).padStart(2, '0');
    const swatchHex = `#${toHex(meanR)}${toHex(meanG)}${toHex(meanB)}`;

    const isDenimMesh = baseMeshCode === 'Bottom_Jeans' || baseMeshCode === 'Bottom_Jeans_Wide' || /\b(jean|denim|quan bo)\b/.test(normName);
    const blurRadius = (keywordKind === 'denim_wash' || isDenimMesh) ? 44 : 26;
    const lowLum = boxBlur2DFloat(lum, S, S, blurRadius);
    const resLum = new Float32Array(N);
    const resChroma = new Float32Array(N);

    for (let i = 0; i < N; i++) {
      const scale = Math.min(1.48, Math.max(0.66, meanLum / Math.max(12, lowLum[i])));
      pR[i] = Math.min(255, Math.max(0, pR[i] * scale));
      pG[i] = Math.min(255, Math.max(0, pG[i] * scale));
      pB[i] = Math.min(255, Math.max(0, pB[i] * scale));
      const nl = 0.2126 * pR[i] + 0.7152 * pG[i] + 0.0722 * pB[i];
      resLum[i] = nl - meanLum;
      resChroma[i] = Math.hypot(pR[i] - meanR, pG[i] - meanG, pB[i] - meanB);
    }

    // Step 4: Directional & quadrant variance analysis inside central 84% core of swatch
    const m0 = Math.floor(S * 0.08), m1 = Math.ceil(S * 0.92);
    const span = Math.max(8, m1 - m0);
    const colProf = new Float32Array(span);
    const rowProf = new Float32Array(span);
    const quadVar = [0, 0, 0, 0];
    const quadCnt = [0, 0, 0, 0];
    const mid = (m0 + m1) >> 1;
    let totalResVar = 0, totalChromaSum = 0, coreCnt = 0;

    for (let y = m0; y < m1; y++) {
      const qy = y < mid ? 0 : 2;
      for (let x = m0; x < m1; x++) {
        const i = y * S + x;
        const rl = resLum[i];
        const rc = resChroma[i];
        const energy = rl * rl + 0.32 * rc * rc;
        colProf[x - m0] += rl;
        rowProf[y - m0] += rl;
        const qi = qy + (x < mid ? 0 : 1);
        quadVar[qi] += energy;
        quadCnt[qi]++;
        totalResVar += rl * rl;
        totalChromaSum += rc;
        coreCnt++;
      }
    }

    let colVar = 0, rowVar = 0;
    for (let k = 0; k < span; k++) {
      colProf[k] /= span;
      rowProf[k] /= span;
      colVar += colProf[k] * colProf[k];
      rowVar += rowProf[k] * rowProf[k];
    }
    const colStd = Math.sqrt(colVar / span);
    const rowStd = Math.sqrt(rowVar / span);
    const resStd = Math.sqrt(totalResVar / Math.max(1, coreCnt));
    const meanChromaDev = totalChromaSum / Math.max(1, coreCnt);
    const quadStds = quadVar.map((v, idx) => Math.sqrt(v / Math.max(1, quadCnt[idx])));
    const minQuadStd = Math.min(...quadStds);
    const maxQuadStd = Math.max(...quadStds);
    const colCrossings = countZeroCrossings(colProf, Math.max(0.9, colStd * 0.28));
    const rowCrossings = countZeroCrossings(rowProf, Math.max(0.9, rowStd * 0.28));

    // Resolve final pattern classification (combining explicit Vietnamese/English garment keywords + measured spectral features)
    let patternKind = keywordKind;
    if (patternKind === 'stripe_auto') {
      patternKind = colStd >= rowStd * 0.92 ? 'stripe_vertical' : 'stripe_horizontal';
    }

    if (!patternKind) {
      // Never mistake a localized T-shirt/Hoodie chest graphic for an all-over tiled fabric pattern!
      const blockedByChestGraphic = isGraphicEligibleTop && (hasChestGraphic || maxQuadStd > minQuadStd * 2.45);
      const explicitlyPlain = /\b(tron|basic|essential|minimal)\b/.test(normName)
        && !/\b(soc|ke|caro|wash|tweed|xam tieu|melange|heather|hoa tiet)\b/.test(normName);

      if (!blockedByChestGraphic && !explicitlyPlain) {
        if (colStd >= 4.2 && colStd > rowStd * 1.48 && colCrossings >= 5 && minQuadStd >= 3.2) {
          patternKind = 'stripe_vertical';
        } else if (rowStd >= 4.2 && rowStd > colStd * 1.48 && rowCrossings >= 5 && minQuadStd >= 3.2) {
          patternKind = 'stripe_horizontal';
        } else if (colStd >= 3.8 && rowStd >= 3.8 && colCrossings >= 4 && rowCrossings >= 4 && minQuadStd >= 4.0) {
          patternKind = 'plaid_check';
        } else if (!isGraphicEligibleTop && !isDenimMesh && minQuadStd >= 6.8 && maxQuadStd <= minQuadStd * 2.25 && (resStd >= 6.0 || meanChromaDev >= 8.5)) {
          patternKind = 'tweed_melange';
        }
      }
    }

    if (!patternKind) {
      return {
        isPatterned: false,
        patternKind: null,
        swatchHex,
        texture: null,
        repeat: 1,
        baseLinearColor: new THREE.Color(swatchHex)
      };
    }

    // Subtle micro-contrast preservation for tone-on-tone knit pinstripes (e.g. black-on-black ribbed striped Polos)
    if ((patternKind === 'stripe_vertical' || patternKind === 'stripe_horizontal' || patternKind === 'plaid_check' || patternKind === 'tweed_melange') && resStd < 9.0) {
      const boost = Math.min(1.85, Math.max(1.14, 8.8 / Math.max(2.4, resStd)));
      const darkFloorLift = meanLum < 42 ? 6.0 : 0.0;
      for (let i = 0; i < N; i++) {
        pR[i] = Math.min(255, Math.max(0, (meanR + darkFloorLift) + (pR[i] - meanR) * boost));
        pG[i] = Math.min(255, Math.max(0, (meanG + darkFloorLift) + (pG[i] - meanG) * boost));
        pB[i] = Math.min(255, Math.max(0, (meanB + darkFloorLift) + (pB[i] - meanB) * boost));
      }
    }

    const texture = synthesizeSeamless512Texture(pR, pG, pB, S, patternKind, maxAniso);
    const repeat = (patternKind === 'stripe_vertical' || patternKind === 'stripe_horizontal') ? 3.0
      : patternKind === 'plaid_check' ? 3.2
      : patternKind === 'denim_wash' ? 3.4
      : patternKind === 'tweed_melange' ? 4.4
      : 3.6;

    return {
      isPatterned: true,
      patternKind,
      swatchHex,
      texture,
      repeat,
      baseLinearColor: new THREE.Color(swatchHex)
    };
  })();

  garmentPatternCache.set(cacheKey, job);
  return job;
}

function hexDistance(a, b) {
  try {
    const ca = new THREE.Color(a), cb = new THREE.Color(b);
    return _colorDist(ca.r * 255, ca.g * 255, ca.b * 255, cb.r * 255, cb.g * 255, cb.b * 255);
  } catch { return 999; }
}

// Gắn shader chuẩn hóa điểm trắng vải + họa tiết vải thật 512x512 (uFabricTex) + hình in ngực (uPrintTex) nối tiếp AAA Fabric Shader
function installPrintProjection(material) {
  if (material.userData.printUniforms) return material.userData.printUniforms;
  material.defines = { ...(material.defines || {}), USE_UV: '' };
  const sharedPrintTex = { value: null };
  const uniforms = {
    uPrintTex: sharedPrintTex,
    uPrintMap: sharedPrintTex,
    uPrintRect: { value: new THREE.Vector4(0, 0, 1, 1) },
    uPrintOn: { value: 0 },
    uPrintClipX: { value: 10 },
    uMapStrength: { value: 0.55 },
    uIsPatternMap: { value: 0 },
    uFabricTex: { value: null },
    uFabricOn: { value: 0 },
    uFabricRepeat: { value: new THREE.Vector2(3.2, 3.2) },
    uFabricBaseColor: { value: new THREE.Color(1, 1, 1) },
    uFabricRetint: { value: 0 }
  };
  material.userData.printUniforms = uniforms;
  const prevCompile = material.onBeforeCompile;
  const prevCacheKey = material.customProgramCacheKey;
  material.onBeforeCompile = (shader, renderer) => {
    if (typeof prevCompile === 'function') {
      prevCompile.call(material, shader, renderer);
    }
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPrintPos;\nvarying vec3 vPrintN;')
      .replace('#include <morphtarget_vertex>', '#include <morphtarget_vertex>\nvPrintPos = transformed;\nvPrintN = objectNormal;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform sampler2D uPrintTex;\nuniform vec4 uPrintRect;\nuniform float uPrintOn;\nuniform float uPrintClipX;\nuniform float uMapStrength;\nuniform float uIsPatternMap;\nuniform sampler2D uFabricTex;\nuniform float uFabricOn;\nuniform vec2 uFabricRepeat;\nuniform vec3 uFabricBaseColor;\nuniform float uFabricRetint;\nvarying vec3 vPrintPos;\nvarying vec3 vPrintN;'
      )
      .replace('#include <map_fragment>', `#include <map_fragment>
        vec3 clothFoldFactor_aaa = vec3( 1.0 );
        #ifdef USE_MAP
          // Normalize baked neutral cloth (~0.75 linear = 0.885 sRGB) preserving deep fold valleys & vintage denim stone-wash highlights
          float mapWhiteRef_aaa = ( uIsPatternMap > 0.5 ) ? 0.84 : 0.75;
          float mapMinClamp_aaa = ( uIsPatternMap > 0.5 ) ? 0.04 : 0.32;
          vec3 normSample_aaa = clamp( sampledDiffuseColor.rgb / mapWhiteRef_aaa, mapMinClamp_aaa, 1.36 );
          clothFoldFactor_aaa = mix( vec3( 1.0 ), normSample_aaa, uMapStrength );
          diffuseColor.rgb = diffuse * clothFoldFactor_aaa;
          // Preserve warm tobacco-gold contrast denim topstitching (R > B + 0.20 in linear space) over blue/dark denim washes!
          float goldStitch_aaa = ( uIsPatternMap < 0.5 ) ? smoothstep( 0.18, 0.42, sampledDiffuseColor.r - sampledDiffuseColor.b ) : 0.0;
          diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.68, 0.40, 0.11 ), goldStitch_aaa * 0.80 );
        #endif
        if ( uFabricOn > 0.5 ) {
          vec3 fabCol_aaa = texture2D( uFabricTex, vUv * uFabricRepeat ).rgb;
          if ( uFabricRetint > 0.5 ) {
            vec3 delta_aaa = fabCol_aaa - uFabricBaseColor;
            float contrastMask_aaa = clamp( length( delta_aaa ) * 2.4, 0.0, 0.88 );
            vec3 ratioTint_aaa = diffuse * clamp( fabCol_aaa / max( uFabricBaseColor, vec3( 0.045 ) ), 0.18, 3.2 );
            fabCol_aaa = clamp( mix( ratioTint_aaa, clamp( diffuse + delta_aaa, 0.015, 0.98 ), contrastMask_aaa ), 0.012, 0.985 );
          }
          diffuseColor.rgb = fabCol_aaa * clothFoldFactor_aaa;
        }
        if ( uPrintOn > 0.5 ) {
          vec2 puv = ( vPrintPos.xy - uPrintRect.xy ) / uPrintRect.zw;
          float clipX = 1.0 - smoothstep( uPrintClipX * 0.94, uPrintClipX * 1.04, abs( vPrintPos.x ) );
          float insideRect = step( 0.0, puv.x ) * step( puv.x, 1.0 ) * step( 0.0, puv.y ) * step( puv.y, 1.0 );
          float facing = smoothstep( 0.02, 0.34, normalize( vPrintN ).z ) * ( gl_FrontFacing ? 1.0 : 0.0 );
          vec4 pc = texture2D( uPrintTex, clamp( puv, 0.0, 1.0 ) );
          float inkFoldShade = clamp( mix( 1.0, dot( clothFoldFactor_aaa, vec3( 0.3333 ) ), 0.42 ), 0.78, 1.04 );
          float a = smoothstep( 0.14, 0.84, pc.a ) * clipX * insideRect * facing;
          diffuseColor.rgb = mix( diffuseColor.rgb, pc.rgb * inkFoldShade, a );
        }`);
  };
  material.customProgramCacheKey = () => {
    const base = typeof prevCacheKey === 'function' ? prevCacheKey.call(material) : '';
    return base ? `${base}+fabric-pattern-print-v7` : 'fabric-pattern-print-v7';
  };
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

  // Airy sunlit warm-white plaster loft wall (matching Vietnamese studio reference photos) or charcoal gallery plaster (dark)
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  if (dark) {
    bg.addColorStop(0, '#323640');
    bg.addColorStop(0.65, '#252932');
    bg.addColorStop(1, '#1B1E25');
  } else {
    bg.addColorStop(0, '#F7F3EB');
    bg.addColorStop(0.58, '#EFE8DC');
    bg.addColorStop(1, '#E4DACB');
  }
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle architectural plaster troweling texture
  let seed = dark ? 911 : 407;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 55; i++) {
    const x = rand() * w, y = rand() * h, r = 55 + rand() * 140;
    const g = ctx.createRadialGradient(x, y, 4, x, y, r);
    const lightPatch = rand() > 0.5;
    const col = dark
      ? (lightPatch ? 'rgba(255,255,255,0.018)' : 'rgba(0,0,0,0.035)')
      : (lightPatch ? 'rgba(255,253,248,0.12)' : 'rgba(168,146,118,0.035)');
    g.addColorStop(0, col);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  // Soft architectural industrial loft window-mullion sunlight & shadow bands (matching Reference Photos 1 & 2!)
  ctx.save();
  ctx.filter = 'blur(12px)';
  ctx.strokeStyle = dark ? 'rgba(8,10,16,0.32)' : 'rgba(176,158,136,0.20)';
  for (const offset of [0, 768]) {
    ctx.lineWidth = 18;
    for (const x0 of [95, 255, 415]) {
      ctx.beginPath();
      ctx.moveTo(offset + x0, -20);
      ctx.lineTo(offset + x0 + 130, h + 20);
      ctx.stroke();
    }
    ctx.lineWidth = 14;
    for (const y0 of [125, 315]) {
      ctx.beginPath();
      ctx.moveTo(offset - 20, y0);
      ctx.lineTo(offset + 790, y0 + 120);
      ctx.stroke();
    }
  }
  ctx.restore();

  // Clean architectural baseboard trim & soft floor-junction vignette
  const baseShade = ctx.createLinearGradient(0, h * 0.84, 0, h);
  baseShade.addColorStop(0, 'rgba(0,0,0,0)');
  baseShade.addColorStop(1, dark ? 'rgba(0,0,0,0.34)' : 'rgba(148,124,96,0.12)');
  ctx.fillStyle = baseShade;
  ctx.fillRect(0, h * 0.84, w, h * 0.16);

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
  // Subtle matte warm-ivory architectural plaster / micro-cement podium texture (matching Reference Photos 1 & 2!)
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#F2EDE3';
  ctx.fillRect(0, 0, size, size);
  let seed = 512;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 240; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 10 + rand() * 36;
    const g = ctx.createRadialGradient(x, y, 1, x, y, r);
    g.addColorStop(0, rand() > 0.5 ? 'rgba(255,253,249,0.22)' : 'rgba(196,184,166,0.14)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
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
    this.lightBackdropTex = createRadialStudioBackdropTexture('#F6F1E8', '#E4DACB');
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
        top: ['Top_TShirt', 'Top_TShirt_Oversize', 'Top_Polo', 'Top_Shirt', 'Top_Sweater', 'Top_Hoodie', 'Top_Jacket', 'Top_Blazer', 'Top_Tank'],
        bottom: ['Bottom_Jeans', 'Bottom_Jeans_Wide', 'Bottom_Trousers', 'Bottom_Pants', 'Bottom_Jogger', 'Bottom_Shorts', 'Bottom_Skirt'],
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
    this.renderer.toneMapping = THREE.AgXToneMapping ?? THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.01;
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
    const fallbackEnvTex = pmrem.fromScene(new RoomEnvironment(), 0.045).texture;
    this.scene.environment = fallbackEnvTex;
    this.scene.environmentIntensity = 0.46;
    loadStudioHdrEnvironment(pmrem, '/textures/env/studio_small_1k.hdr')
      .then((hdrEnvTex) => {
        if (this._disposed || !hdrEnvTex) {
          hdrEnvTex?.dispose();
          return;
        }
        if (this.scene.environment === fallbackEnvTex) {
          fallbackEnvTex.dispose();
        }
        this.scene.environment = hdrEnvTex;
        this.scene.environmentIntensity = 0.54;
      })
      .catch(() => {
        // Keep RoomEnvironment synchronously if HDRI fetch fails
      });

    // Sunlit architectural loft lighting (matching Vietnamese Reference Photos 1 & 2:
    // sculpts crisp 3D highlights & valley shadows across real cloth-simulated cotton & denim folds while keeping faces soft & luminous!)
    const ambientLight = new THREE.AmbientLight(0xFFF8F0, 0.18);

    const keyLight = new THREE.DirectionalLight(0xFFF4E4, 1.98);
    keyLight.position.set(3.05, 2.18, 1.88);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 10;
    keyLight.shadow.camera.left = -0.82;
    keyLight.shadow.camera.right = 0.82;
    keyLight.shadow.camera.top = 1.94;
    keyLight.shadow.camera.bottom = -0.18;
    keyLight.shadow.bias = -0.00022;
    keyLight.shadow.normalBias = 0.0075;

    const fillLight = new THREE.DirectionalLight(0xE6EFFA, 0.56);
    fillLight.position.set(-2.65, 1.62, 2.10);

    const rimLight = new THREE.DirectionalLight(0xFFEEDB, 0.62);
    rimLight.position.set(-0.85, 2.25, -2.55);

    const bounceLight = new THREE.DirectionalLight(0xFFF6EC, 0.25);
    bounceLight.position.set(0.0, 0.95, 2.65);

    const hemiLight = new THREE.HemisphereLight(0xFFFAF2, 0xA38A70, 0.30);
    this.scene.add(ambientLight, keyLight, fillLight, rimLight, bounceLight, hemiLight);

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

    // Clean minimalist matte warm-ivory / off-white cylindrical architectural studio podium (matching Reference Photos 1 & 2!)
    this.pedestalMat = new THREE.MeshPhysicalMaterial({
      map: this.walnutTex,
      color: 0xffffff,
      roughness: 0.78,
      metalness: 0.0,
      clearcoat: 0.04,
      clearcoatRoughness: 0.55,
      envMapIntensity: 0.52
    });
    const podiumPts = [
      new THREE.Vector2(0.0, -0.118),
      new THREE.Vector2(0.468, -0.118),
      new THREE.Vector2(0.470, -0.114),
      new THREE.Vector2(0.470, -0.0045),
      new THREE.Vector2(0.4655, 0.0),
      new THREE.Vector2(0.0, 0.0)
    ];
    const pedestal = new THREE.Mesh(new THREE.LatheGeometry(podiumPts, 80), this.pedestalMat);
    pedestal.castShadow = true;
    pedestal.receiveShadow = true;
    this.scene.add(pedestal);

    // Subtle recessed shadow-reveal base ring where podium meets hardwood floor
    const revealPts = [
      new THREE.Vector2(0.466, -0.118),
      new THREE.Vector2(0.469, -0.116),
      new THREE.Vector2(0.469, -0.113),
      new THREE.Vector2(0.466, -0.112)
    ];
    this.ringMat = new THREE.MeshStandardMaterial({
      color: 0xD4CBBF,
      roughness: 0.78,
      metalness: 0.0,
      envMapIntensity: 0.45
    });
    const brassBand = new THREE.Mesh(new THREE.LatheGeometry(revealPts, 80), this.ringMat);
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

    // Grounded soft contact shadows tucked beneath left & right shoes + broad stance ambient shadow disc
    const shoeShadowGeo = new THREE.PlaneGeometry(0.20, 0.36);
    shoeShadowGeo.rotateX(-Math.PI / 2);
    const shoeShadowMat = new THREE.MeshBasicMaterial({
      map: this.contactShadowTex,
      transparent: true,
      opacity: 0.74,
      depthWrite: false
    });
    this.shoeShadowL = new THREE.Mesh(shoeShadowGeo, shoeShadowMat);
    this.shoeShadowR = new THREE.Mesh(shoeShadowGeo, shoeShadowMat);
    this.shoeShadowL.position.set(0.125, 0.0018, 0.015);
    this.shoeShadowR.position.set(-0.125, 0.0018, 0.015);

    const stanceShadowGeo = new THREE.PlaneGeometry(0.56, 0.44);
    stanceShadowGeo.rotateX(-Math.PI / 2);
    this.stanceShadow = new THREE.Mesh(stanceShadowGeo, new THREE.MeshBasicMaterial({
      map: this.contactShadowTex,
      transparent: true,
      opacity: 0.30,
      depthWrite: false
    }));
    this.stanceShadow.position.set(0, 0.0011, 0.01);
    this._baseFootShadowCfg = { sx: 0.125, sz: 0.015, sw: 0.19, sl: 0.35 };
    this.scene.add(this.stanceShadow, this.shoeShadowL, this.shoeShadowR);

    this.skinDetailNormalMap = createRealisticSkinDetailNormalTexture();
    this.fabricDetailTextures = new Map();

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 0.85, 0);
    this.controls.enablePan = false;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.51;
    this.controls.minDistance = 1.35;
    this.controls.maxDistance = 4.6;
    this.controls.update();
    this._camTransition = null;
    this.controls.addEventListener('start', () => {
      this._camTransition = null;
    });

    this.postPipeline = new StudioPostPipeline(this.renderer, this.scene, this.camera, {
      excludeFromAO: [studioWall, pedShadow, this.stanceShadow, this.shoeShadowL, this.shoeShadowR]
    });
    this.postPipeline.setSize(initW, initH, this.renderer.getPixelRatio());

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
    this.eyePivotNodes = [];
    this.blinkMeshes = [];
    this.breathMeshes = [];
    this.bodyMaskMeshes = [];
    this._microLife = {
      breathPhase: 0.0,
      blinkTimer: 1.6,
      blinkElapsed: -1,
      blinkDuration: 0.18,
      pendingDoubleBlink: false,
      saccadeTimer: 0.9,
      saccadeYaw: 0.0,
      saccadePitch: 0.0,
      curEyeYaw: 0.0,
      curEyePitch: 0.0,
      headLocalPos: new THREE.Vector3(0, 1.59, 0.06)
    };
    this._tmpCamLocal = new THREE.Vector3();
    this._tmpEyeEuler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._tmpEyeQuat = new THREE.Quaternion();

    this.slotMeshes = {
      top: ['Top_TShirt', 'Top_TShirt_Oversize', 'Top_Polo', 'Top_Shirt', 'Top_Sweater', 'Top_Hoodie', 'Top_Jacket', 'Top_Blazer', 'Top_Tank'],
      bottom: ['Bottom_Jeans', 'Bottom_Jeans_Wide', 'Bottom_Trousers', 'Bottom_Pants', 'Bottom_Jogger', 'Bottom_Shorts', 'Bottom_Skirt'],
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
          this.postPipeline?.setSize(width, height, this.renderer.getPixelRatio());
        }
      }
    });
    this.resizeObserver.observe(containerEl);
    this._disposed = false;
    this._tick();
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

  _getFabricDetailTexture(archetype = 'cotton') {
    const key = FABRIC_ARCHETYPES[archetype] ? archetype : 'cotton';
    if (!this.fabricDetailTextures) this.fabricDetailTextures = new Map();
    if (!this.fabricDetailTextures.has(key)) {
      this.fabricDetailTextures.set(key, createRealisticFabricDetailTexture(key));
    }
    return this.fabricDetailTextures.get(key);
  }

  _renderFrame() {
    if (!this.webglSupported || !this.renderer || this._contextLost) return;
    if (this.postPipeline?.enabled) {
      this.postPipeline.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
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
    return mn.startsWith('Trim_') || mn.startsWith('Shoe_') || /\b(button|zipper|buckle|rivet|innershirt|shirtinner)\b/i.test(mn);
  }

  _getBodyNode() {
    if (!this.avatarRoot) return null;
    return this.avatarRoot.getObjectByName('Human_Body')
      || this.avatarRoot.getObjectByName('Body')
      || this.avatarRoot.getObjectByName('Perm_Body')
      || null;
  }

  _isPermNode(obj) {
    let cur = obj;
    while (cur) {
      if (cur.name && cur.name.startsWith('Perm_')) return cur.name;
      cur = cur.parent;
    }
    return null;
  }

  _isGarmentSlotChildNode(obj) {
    let cur = obj?.parent || null;
    while (cur && cur !== this.avatarRoot) {
      const nm = cur.name || '';
      if (nm.startsWith('Top_') || nm.startsWith('Bottom_') || nm.startsWith('Full_')) {
        return true;
      }
      cur = cur.parent;
    }
    return false;
  }

  _setGarmentNodeVisible(node, visible) {
    if (!node) return;
    const vis = Boolean(visible);
    node.visible = vis;
    if (vis) {
      node.traverse((child) => {
        child.visible = true;
      });
    }
  }

  _applyHumanBodyMaterial(skinHex) {
    if (!this.avatarRoot) return;
    const bodyNode = this._getBodyNode();
    if (!bodyNode) return;

    const defaultSkin = this.currentGender === 'female' ? '#E8BEA2' : '#E2B496';
    const skinMeshes = [];
    this._forEachMesh(bodyNode, (obj) => {
      const matName = (obj.material?.name || '').toLowerCase();
      if (matName.includes('eye') || matName.includes('olho')) {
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
      const matLower = (mat.name || '').toLowerCase();
      const isNail = matLower.includes('nail');
      const intrinsicMap = mesh.userData.intrinsicMap || null;

      applyAAASkinShader(mat, this.skinDetailNormalMap);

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
        if (mat.userData?.aaaSkinUniforms) {
          mat.userData.aaaSkinUniforms.uSssIntensity.value = 0.0;
          mat.userData.aaaSkinUniforms.uDetailNormalScale.value = 0.0;
        }
      } else {
        mat.map = intrinsicMap;
        if (mesh.userData.intrinsicNormalMap) {
          mat.normalMap = mesh.userData.intrinsicNormalMap;
          if (mesh.userData.intrinsicNormalScale && mat.normalScale) {
            mat.normalScale.copy(mesh.userData.intrinsicNormalScale);
          }
        } else {
          mat.normalMap = null;
        }
        if (mesh.userData.intrinsicRoughnessMap) {
          mat.roughnessMap = mesh.userData.intrinsicRoughnessMap;
        }
        if (intrinsicMap) {
          const targetCol = new THREE.Color(skinHex || defaultSkin);
          mat.color.set('#ffffff').lerp(targetCol, 0.09);
        } else {
          mat.color.set(skinHex || defaultSkin);
        }

        if (isNail) {
          mat.roughness = 0.22;
          mat.metalness = 0.0;
          mat.clearcoat = 0.65;
          mat.clearcoatRoughness = 0.14;
          mat.sheen = 0.0;
          mat.ior = 1.48;
          mat.envMapIntensity = 0.85;
          if (mat.userData?.aaaSkinUniforms) {
            mat.userData.aaaSkinUniforms.uSssIntensity.value = 0.20;
            mat.userData.aaaSkinUniforms.uDetailNormalScale.value = 0.0;
          }
        } else {
          mat.roughness = 0.68;
          mat.metalness = 0.0;
          mat.clearcoat = 0.0;
          mat.clearcoatRoughness = 0.65;
          mat.sheen = 0.16;
          mat.sheenRoughness = 0.78;
          mat.sheenColor.set('#F4C4AE');
          mat.ior = 1.40;
          mat.envMapIntensity = 0.40;
          if (mat.userData?.aaaSkinUniforms) {
            mat.userData.aaaSkinUniforms.uSssIntensity.value = 0.64;
            mat.userData.aaaSkinUniforms.uDetailNormalScale.value = 0.08;
          }
        }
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
      this.pedestalMat.color.set('#3A3E48');
      this.ringMat.color.set('#262930');
    } else {
      this.scene.background = this.lightBackdropTex;
      if (this.studioWallMat) { this.studioWallMat.map = this.lightWallTex; this.studioWallMat.needsUpdate = true; }
      if (this.studioFloorMat) { this.studioFloorMat.map = this.lightFloorTex; this.studioFloorMat.needsUpdate = true; }
      this.pedestalMat.color.set('#FFFFFF');
      this.ringMat.color.set('#D4CBBF');
    }
  }

  setMannequinMode(mode = 'skin') {
    this.mannequinMode = mode === 'porcelain' ? 'porcelain' : 'skin';
    this._applyHumanBodyMaterial(this.lastBodyProfile?.skinHex);
    this._initBodyRegionTriangles();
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
            if (t && t !== this.skinDetailNormalMap && !this._isSharedBumpTexture(t) && typeof t.dispose === 'function') {
              t.dispose();
            }
          }
          m.dispose();
        }
      }
    });
  }

  _isSharedBumpTexture(tex) {
    for (const bt of (this.bumpTextures?.values() || [])) {
      if (bt === tex) return true;
    }
    for (const dt of (this.fabricDetailTextures?.values() || [])) {
      if (dt === tex) return true;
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

  async loadAvatar(gender = 'male', { skipDefaultOutfit = false } = {}) {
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
    this.eyePivotNodes = [];
    this.blinkMeshes = [];
    this.breathMeshes = [];
    this.bodyMaskMeshes = [];
    this.armPoseBones = [];
    this.slotMeshes = {
      top: ['Top_TShirt', 'Top_TShirt_Oversize', 'Top_Polo', 'Top_Shirt', 'Top_Sweater', 'Top_Hoodie', 'Top_Jacket', 'Top_Blazer', 'Top_Tank'],
      bottom: ['Bottom_Jeans', 'Bottom_Jeans_Wide', 'Bottom_Trousers', 'Bottom_Pants', 'Bottom_Jogger', 'Bottom_Shorts', 'Bottom_Skirt'],
      full_body: ['Full_Dress']
    };
    this.currentGender = normGender;

    const url = `/models/avatar_${normGender}.glb?v=blender53_real3d_v26`;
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
      if (obj.name) {
        if (obj.name.startsWith('Perm_') || this._isPermNode(obj)) {
          obj.visible = true;
        } else if (!this._isGarmentSlotChildNode(obj)) {
          if (obj.name.startsWith('Top_') && !this.slotMeshes.top.includes(obj.name)) {
            this.slotMeshes.top.push(obj.name);
          } else if (obj.name.startsWith('Bottom_') && !this.slotMeshes.bottom.includes(obj.name)) {
            this.slotMeshes.bottom.push(obj.name);
          } else if (obj.name.startsWith('Full_') && !this.slotMeshes.full_body.includes(obj.name)) {
            this.slotMeshes.full_body.push(obj.name);
          }
        }
      }
      if (obj.isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        if (obj.material) {
          obj.material = obj.material.clone();
          const origMetalFactor = typeof obj.material.metalness === 'number' ? obj.material.metalness : 0;
          obj.userData.intrinsicMap = obj.material.map || null;
          obj.userData.intrinsicNormalMap = obj.material.normalMap || null;
          obj.userData.intrinsicNormalScale = obj.material.normalScale ? obj.material.normalScale.clone() : new THREE.Vector2(1, 1);
          obj.userData.intrinsicRoughnessMap = obj.material.roughnessMap || null;
          obj.userData.intrinsicMetalnessMap = (origMetalFactor > 0.001 && obj.material.metalnessMap) ? obj.material.metalnessMap : null;
          obj.userData.intrinsicMetalness = origMetalFactor;
          if (!obj.userData.intrinsicMetalnessMap) {
            obj.material.metalnessMap = null;
          }
          obj.userData.intrinsicAoMap = obj.material.aoMap || null;
          if (obj.material.aoMap) obj.material.aoMapIntensity = 0.76;
          obj.userData.intrinsicColor = obj.material.color ? obj.material.color.clone() : new THREE.Color(0xffffff);
        } else {
          obj.userData.intrinsicMap = null;
          obj.userData.intrinsicNormalMap = null;
          obj.userData.intrinsicNormalScale = new THREE.Vector2(1, 1);
          obj.userData.intrinsicRoughnessMap = null;
          obj.userData.intrinsicMetalnessMap = null;
          obj.userData.intrinsicMetalness = 0;
          obj.userData.intrinsicAoMap = null;
          obj.userData.intrinsicColor = new THREE.Color(0xffffff);
        }
        const permName = this._isPermNode(obj);
        if (permName && obj.material) {
          obj.visible = true;
          const oldM = obj.material;
          const isWebGL2 = Boolean(this.renderer?.capabilities?.isWebGL2);
          if (permName === 'Perm_Eyes' || permName === 'Perm_Eye_L' || permName === 'Perm_Eye_R') {
            obj.material = createAAAEyeMaterial(oldM, obj.userData.intrinsicMap, obj.userData.intrinsicNormalMap);
            obj.castShadow = false;
          } else if (permName === 'Perm_EyeCornea_L' || permName === 'Perm_EyeCornea_R') {
            obj.material = createAAACorneaMaterial(oldM);
            obj.castShadow = false;
            obj.receiveShadow = false;
            obj.renderOrder = 2;
          } else if (permName === 'Perm_EyeTearline') {
            obj.material = createAAATearlineMaterial(oldM);
            obj.castShadow = false;
            obj.receiveShadow = false;
            obj.renderOrder = 3;
          } else if (permName === 'Perm_EyeAO') {
            obj.material = createAAAEyeAOMaterial(oldM, obj.userData.intrinsicMap);
            obj.castShadow = false;
            obj.receiveShadow = false;
            obj.renderOrder = 4;
          } else if (permName === 'Perm_Hair') {
            const matLower = (oldM.name || '').toLowerCase();
            const isScalp = matLower.includes('scalp') && !matLower.includes('transparency');
            obj.material = createAAAHairMaterial(oldM, obj.userData.intrinsicMap, obj.userData.intrinsicNormalMap, isWebGL2, isScalp);
            // Prevent front hair card bangs from casting harsh directional shadow bands across eyes & cheeks!
            obj.castShadow = false;
            if (matLower.includes('scalp') && matLower.includes('transparency')) {
              obj.material.alphaTest = 0.06;
              obj.material.sheen = 0.0;
              obj.material.envMapIntensity = 0.16;
              obj.material.roughness = 0.74;
            }
          } else if (permName === 'Perm_Eyebrows' || permName === 'Perm_Eyelashes') {
            obj.material = createAAAHairMaterial(oldM, obj.userData.intrinsicMap, obj.userData.intrinsicNormalMap, isWebGL2, false);
            obj.castShadow = false;
          } else if (permName === 'Perm_Mouth') {
            obj.material = new THREE.MeshPhysicalMaterial({
              name: oldM.name || 'AAA_Mouth_Mat',
              map: obj.userData.intrinsicMap,
              normalMap: obj.userData.intrinsicNormalMap,
              roughness: 0.18,
              metalness: 0.0,
              clearcoat: 0.72,
              clearcoatRoughness: 0.12,
              ior: 1.44,
              envMapIntensity: 0.9
            });
          }
        }
        if (obj.name === 'Perm_Eye_L' || obj.name === 'Perm_Eye_R' || obj.name === 'Perm_EyeCornea_L' || obj.name === 'Perm_EyeCornea_R') {
          this.eyePivotNodes.push({ node: obj, restQuat: obj.quaternion.clone() });
          if (obj.position.y > 1.2) {
            this._microLife.headLocalPos.set(0, obj.position.y, obj.position.z);
          }
        }
        if (obj.morphTargetDictionary && obj.morphTargetInfluences) {
          if (obj.morphTargetDictionary.EyeBlink !== undefined) {
            this.blinkMeshes.push({ mesh: obj, idx: obj.morphTargetDictionary.EyeBlink });
          }
          if (obj.morphTargetDictionary.BreathChest !== undefined) {
            this.breathMeshes.push({ mesh: obj, idx: obj.morphTargetDictionary.BreathChest });
          }
        }
      }
    });
    // Ensure every built-in garment mesh starts hidden cleanly before equipping default or selected outfit
    for (const slotNames of Object.values(this.slotMeshes)) {
      for (const gName of slotNames) {
        const gNode = this.avatarRoot.getObjectByName(gName);
        if (gNode) this._setGarmentNodeVisible(gNode, false);
      }
    }
    this._applyHumanBodyMaterial(this.lastBodyProfile?.skinHex);
    this._initBodyRegionTriangles();
    this._calibrateFootContactShadows(normGender);
    this.scene.add(this.avatarRoot);
    this._applyNaturalStandingPose(normGender);
    if (!skipDefaultOutfit) {
      await this.equipGarment({ slot: 'top', baseMeshCode: 'Top_TShirt', colorHex: '#F5F6F8', fabricType: 'cotton' });
      await this.equipGarment({
        slot: 'bottom',
        baseMeshCode: 'Bottom_Jeans',
        colorHex: normGender === 'female' ? '#486F96' : '#42688F',
        fabricType: 'denim'
      });
    } else {
      this._syncUnderwearVisibility();
    }
    this.applyBodyProfile(this.lastBodyProfile);
  }

  _applyNaturalStandingPose(normGender = 'male') {
    this.armPoseBones = [];
    if (!this.avatarRoot) return;
    this.avatarRoot.updateMatrixWorld(true);

    const bones = {};
    this.avatarRoot.traverse((obj) => {
      if (obj.isBone && obj.name) {
        bones[obj.name] = obj;
      }
    });

    const qRoot = new THREE.Quaternion();
    this.avatarRoot.getWorldQuaternion(qRoot);
    const qParent = new THREE.Quaternion();
    const qParentInv = new THREE.Quaternion();
    const qDeltaWorld = new THREE.Quaternion();

    const rotateBoneInRootSpace = (bone, rootAxis, angleRad) => {
      if (!bone || !bone.parent || Math.abs(angleRad) < 1e-6) return;
      bone.parent.updateWorldMatrix(true, false);
      bone.parent.getWorldQuaternion(qParent);
      qParentInv.copy(qParent).invert();
      const worldAxis = rootAxis.clone().applyQuaternion(qRoot).normalize();
      qDeltaWorld.setFromAxisAngle(worldAxis, angleRad);
      const qNew = bone.quaternion.clone()
        .premultiply(qParent)
        .premultiply(qDeltaWorld)
        .premultiply(qParentInv);
      bone.quaternion.copy(qNew);
      bone.updateMatrixWorld(true);
    };

    const axisX = new THREE.Vector3(1, 0, 0);
    const axisZ = new THREE.Vector3(0, 0, 1);
    const isFem = normGender === 'female';

    // Distribute natural arm relaxation anatomically across Collarbone (Shoulder_L/R) & UpperArm_L/R:
    // Female's rest rig is a wider 16-deg A-pose, whereas Male's rest mesh is already sculpted in a relaxed 11-deg hang!
    const shoulderSlope = isFem ? 0.068 : 0.008;
    const upperAdduct = isFem ? 0.082 : 0.020;
    const elbowFlexFwd = isFem ? -0.072 : -0.012;
    const lowerInward = isFem ? 0.028 : 0.016;
    const wristRelax = isFem ? 0.048 : 0.036;

    rotateBoneInRootSpace(bones.Shoulder_L, axisZ, -shoulderSlope);
    rotateBoneInRootSpace(bones.Shoulder_R, axisZ, shoulderSlope);

    rotateBoneInRootSpace(bones.UpperArm_L, axisZ, -upperAdduct);
    rotateBoneInRootSpace(bones.UpperArm_R, axisZ, upperAdduct);

    rotateBoneInRootSpace(bones.LowerArm_L, axisX, elbowFlexFwd);
    rotateBoneInRootSpace(bones.LowerArm_L, axisZ, -lowerInward);
    rotateBoneInRootSpace(bones.LowerArm_R, axisX, elbowFlexFwd);
    rotateBoneInRootSpace(bones.LowerArm_R, axisZ, lowerInward);

    rotateBoneInRootSpace(bones.Hand_L, axisZ, -wristRelax);
    rotateBoneInRootSpace(bones.Hand_R, axisZ, wristRelax);

    // Cache posed quaternions & local Z-sway axes for subtle breathing micro-life
    for (const [bName, sideSign] of [['UpperArm_L', 1], ['UpperArm_R', -1]]) {
      const b = bones[bName];
      if (!b) continue;
      b.updateWorldMatrix(true, false);
      const qBoneWorld = new THREE.Quaternion();
      b.getWorldQuaternion(qBoneWorld);
      const localAxisZ = axisZ.clone().applyQuaternion(qRoot).applyQuaternion(qBoneWorld.invert()).normalize();
      this.armPoseBones.push({
        bone: b,
        baseQuat: b.quaternion.clone(),
        localAxisZ,
        sideSign
      });
    }
  }

  _calibrateFootContactShadows(normGender = 'male') {
    let sx = normGender === 'female' ? 0.074 : 0.126;
    let sz = normGender === 'female' ? 0.055 : -0.005;
    let sw = normGender === 'female' ? 0.145 : 0.190;
    let sl = normGender === 'female' ? 0.275 : 0.350;

    if (this.avatarRoot) {
      const shoeNode = this.avatarRoot.getObjectByName('Perm_Shoes') || this._getBodyNode();
      if (shoeNode) {
        this.avatarRoot.updateMatrixWorld(true);
        const rootInv = new THREE.Matrix4().copy(this.avatarRoot.matrixWorld).invert();
        const toRoot = new THREE.Matrix4();
        const v = new THREE.Vector3();
        let minLX = Infinity, maxLX = -Infinity, minLZ = Infinity, maxLZ = -Infinity, cntL = 0;
        this._forEachMesh(shoeNode, (m) => {
          const pos = m.geometry?.getAttribute('position');
          if (!pos) return;
          toRoot.multiplyMatrices(rootInv, m.matrixWorld);
          for (let i = 0; i < pos.count; i += 2) {
            v.fromBufferAttribute(pos, i).applyMatrix4(toRoot);
            if (v.y <= 0.085 && v.x > 0.012 && v.x < 0.32) {
              if (v.x < minLX) minLX = v.x;
              if (v.x > maxLX) maxLX = v.x;
              if (v.z < minLZ) minLZ = v.z;
              if (v.z > maxLZ) maxLZ = v.z;
              cntL++;
            }
          }
        });
        if (cntL >= 16) {
          sx = (minLX + maxLX) * 0.5;
          sz = (minLZ + maxLZ) * 0.5;
          sw = Math.max(0.12, Math.min(0.24, (maxLX - minLX) * 1.28));
          sl = Math.max(0.22, Math.min(0.42, (maxLZ - minLZ) * 1.22));
        }
      }
    }

    this._baseFootShadowCfg = { sx, sz, sw, sl };
    this._updateFootContactShadowsScale(1.0);
  }

  _updateFootContactShadowsScale(hScale = 1.0) {
    const cfg = this._baseFootShadowCfg || { sx: 0.125, sz: 0.015, sw: 0.19, sl: 0.35 };
    const xzScale = hScale * 0.985;
    if (this.shoeShadowL && this.shoeShadowR) {
      this.shoeShadowL.position.set(cfg.sx * xzScale, 0.0018, cfg.sz * xzScale);
      this.shoeShadowR.position.set(-cfg.sx * xzScale, 0.0018, cfg.sz * xzScale);
      this.shoeShadowL.scale.set((cfg.sw * xzScale) / 0.20, 1, (cfg.sl * xzScale) / 0.36);
      this.shoeShadowR.scale.set((cfg.sw * xzScale) / 0.20, 1, (cfg.sl * xzScale) / 0.36);
    }
    if (this.stanceShadow) {
      this.stanceShadow.position.set(0, 0.0011, cfg.sz * xzScale);
      const spanW = Math.max(0.42, (cfg.sx * 2 + cfg.sw * 1.15) * xzScale);
      const spanL = Math.max(0.34, cfg.sl * 1.25 * xzScale);
      this.stanceShadow.scale.set(spanW / 0.56, 1, spanL / 0.44);
    }
  }

  applyBodyProfile({ heightCm = 170, morphTargets = {}, skinHex = '#E5B89B' }) {
    this.lastBodyProfile = { heightCm, morphTargets, skinHex };
    if (!this.avatarRoot) return;
    const hScale = heightCm / 170;
    this.avatarRoot.scale.set(hScale * 0.985, hScale, hScale * 0.985);
    this.avatarRoot.position.y = 0;
    this._updateFootContactShadowsScale(hScale);

    this._applyHumanBodyMaterial(skinHex);

    this.avatarRoot.traverse((obj) => {
      if (!obj.isMesh) return;
      if (obj.morphTargetDictionary && obj.morphTargetInfluences) {
        for (const [k, val] of Object.entries(morphTargets)) {
          const idx = obj.morphTargetDictionary[k];
          if (idx !== undefined) {
            const rawVal = Number(val) || 0;
            // Tame legacy sharp acromion block delta on ShoulderWidth so shoulders widen smoothly without boxy corners
            obj.morphTargetInfluences[idx] = k === 'ShoulderWidth' ? rawVal * 0.22 : rawVal;
          }
        }
      }
    });

    this._syncSkinPokeProtection();
  }

  _initBodyRegionTriangles() {
    this.bodyMaskMeshes = [];
    this.bodySkinTransformMeshes = [];
    if (!this.avatarRoot) return;
    const bodyNode = this._getBodyNode();
    if (!bodyNode) return;

    this.avatarRoot.updateMatrixWorld(true);
    const rootInv = new THREE.Matrix4().copy(this.avatarRoot.matrixWorld).invert();
    const localToRoot = new THREE.Matrix4();
    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const vC = new THREE.Vector3();

    this._forEachMesh(bodyNode, (mesh) => {
      const matName = (mesh.material?.name || '').toLowerCase();
      if (matName.includes('eye') || matName.includes('olho') || matName.includes('nail')) {
        return;
      }
      localToRoot.multiplyMatrices(rootInv, mesh.matrixWorld);
      const skinToRoot = localToRoot.clone();
      const rootToSkin = localToRoot.clone().invert();
      this.bodySkinTransformMeshes.push({ mesh, skinToRoot, rootToSkin });

      if (matName.includes('head')) {
        return;
      }
      const geom = mesh.geometry;
      const pos = geom?.getAttribute('position');
      const idxAttr = geom?.getIndex();
      if (!pos || !idxAttr) return;

      const origIndices = idxAttr.array.slice();
      const origIndexAttr = new THREE.BufferAttribute(origIndices, 1);
      const triCount = Math.floor(origIndices.length / 3);
      const centroids = new Float32Array(triCount * 3);

      for (let t = 0; t < triCount; t++) {
        const i0 = origIndices[t * 3];
        const i1 = origIndices[t * 3 + 1];
        const i2 = origIndices[t * 3 + 2];
        vA.fromBufferAttribute(pos, i0).applyMatrix4(localToRoot);
        vB.fromBufferAttribute(pos, i1).applyMatrix4(localToRoot);
        vC.fromBufferAttribute(pos, i2).applyMatrix4(localToRoot);
        centroids[t * 3] = (vA.x + vB.x + vC.x) / 3;
        centroids[t * 3 + 1] = (vA.y + vB.y + vC.y) / 3;
        centroids[t * 3 + 2] = (vA.z + vB.z + vC.z) / 3;
      }

      this.bodyMaskMeshes.push({
        mesh,
        origIndexAttr,
        origIndices,
        triCount,
        centroids,
        IndexCtor: origIndices.constructor,
        lastKey: 'none'
      });
    });
  }

  _findActiveSlotMeshName(slotKey) {
    if (!this.avatarRoot || this.customMeshes.has(slotKey)) return null;
    for (const name of (this.slotMeshes[slotKey] || [])) {
      const m = this.avatarRoot.getObjectByName(name);
      if (m && m.visible) return name;
    }
    return null;
  }

  _syncSkinPokeProtection() {
    if (!this.avatarRoot || !this.bodySkinTransformMeshes?.length) return;
    const activeTop = this._findActiveSlotMeshName('top');
    const activeBottom = this._findActiveSlotMeshName('bottom');
    const activeFull = this._findActiveSlotMeshName('full_body');
    const isTopCropped = Boolean(activeTop && this._activeTopIsCropped);
    const hasAnyGarment = Boolean(activeTop || activeBottom || activeFull || this.customMeshes.size > 0);

    let coverTopCode = 0.0;
    if (activeTop === 'Top_Shirt' || activeTop === 'Top_Sweater' || activeTop === 'Top_Hoodie' || activeTop === 'Top_Jacket' || activeTop === 'Top_Blazer') {
      coverTopCode = 3.0; // Long sleeve
    } else if (activeTop === 'Top_TShirt_Oversize') {
      coverTopCode = 2.0; // Half/elbow sleeve
    } else if (activeTop) {
      coverTopCode = 1.0; // Short sleeve / tank
    }

    let botMinY = 99.0;
    if (activeBottom === 'Bottom_Trousers' || activeBottom === 'Bottom_Pants' || activeBottom === 'Bottom_Jeans_Wide' || activeBottom === 'Bottom_Jeans') {
      botMinY = 0.135;
    } else if (activeBottom === 'Bottom_Jogger') {
      botMinY = 0.155;
    } else if (activeBottom === 'Bottom_Shorts') {
      botMinY = 0.635;
    } else if (activeBottom === 'Bottom_Skirt') {
      botMinY = 0.700;
    }
    const botMaxY = (activeTop && !isTopCropped) ? 1.010 : 0.985;

    const mt = this.lastBodyProfile?.morphTargets || {};
    const fatW = Math.max(0, Number(mt.Fat) || 0);
    const chestW = Math.max(0, Number(mt.ChestSize) || 0);
    const waistW = Math.max(0, Number(mt.WaistWidth) || 0);
    const hipW = Math.max(0, Number(mt.HipWidth) || 0);
    const shoulderW = Math.max(0, Number(mt.ShoulderWidth) || 0);
    const extremeStack = Math.max(fatW, (chestW + waistW + hipW) / 3) + 0.45 * Math.max(chestW, waistW, hipW) + 0.20 * shoulderW;
    const retractMeters = hasAnyGarment ? Math.min(0.0118, 0.0042 + extremeStack * 0.0048) : 0.0;

    for (const entry of this.bodySkinTransformMeshes) {
      const mat = entry.mesh.material;
      if (!mat) continue;
      mat.polygonOffset = hasAnyGarment;
      mat.polygonOffsetFactor = hasAnyGarment ? 1 : 0;
      mat.polygonOffsetUnits = hasAnyGarment ? 2 : 0;
      const u = mat.userData?.aaaSkinUniforms;
      if (u) {
        u.uSkinToRoot.value.copy(entry.skinToRoot);
        u.uRootToSkin.value.copy(entry.rootToSkin);
        u.uCoverTop.value = coverTopCode;
        u.uCoverTopMinY.value = isTopCropped ? 1.010 : 0.955;
        u.uCoverBotMinY.value = botMinY;
        u.uCoverBotMaxY.value = botMaxY;
        u.uCoverFull.value = activeFull ? 1.0 : 0.0;
        u.uBodyRetractMeters.value = retractMeters;
      }
    }
  }

  _syncHiddenBodyFaces() {
    if (!this.avatarRoot) return;
    this._syncSkinPokeProtection();
    if (!this.bodyMaskMeshes?.length) return;

    const activeTop = this._findActiveSlotMeshName('top');
    const activeBottom = this._findActiveSlotMeshName('bottom');
    const activeFull = this._findActiveSlotMeshName('full_body');
    const isTopCropped = Boolean(activeTop && this._activeTopIsCropped);
    const maskKey = `${activeTop || '-'}|${isTopCropped ? 'crop' : 'std'}|${activeBottom || '-'}|${activeFull || '-'}`;

    if (!activeTop && !activeBottom && !activeFull) {
      for (const entry of this.bodyMaskMeshes) {
        if (entry.lastKey !== 'none') {
          entry.mesh.geometry.setIndex(entry.origIndexAttr);
          entry.lastKey = 'none';
        }
      }
      return;
    }

    let topArmMinY = 999;
    if (activeTop === 'Top_Shirt' || activeTop === 'Top_Sweater' || activeTop === 'Top_Hoodie' || activeTop === 'Top_Jacket' || activeTop === 'Top_Blazer') {
      topArmMinY = 0.975; // Leave >= 7cm wrist & hand completely visible
    } else if (activeTop === 'Top_TShirt_Oversize') {
      topArmMinY = 1.205; // Elbow half-sleeve safety margin
    } else if (activeTop === 'Top_TShirt' || activeTop === 'Top_Polo') {
      topArmMinY = 1.295; // Short sleeve bicep safety margin
    }
    const topTorsoMinY = isTopCropped ? 1.005 : 0.955;

    let botMinY = 999;
    if (activeBottom === 'Bottom_Trousers' || activeBottom === 'Bottom_Pants' || activeBottom === 'Bottom_Jeans_Wide' || activeBottom === 'Bottom_Jeans') {
      botMinY = 0.135;
    } else if (activeBottom === 'Bottom_Jogger') {
      botMinY = 0.155;
    } else if (activeBottom === 'Bottom_Shorts') {
      botMinY = 0.640;
    } else if (activeBottom === 'Bottom_Skirt') {
      botMinY = 0.720; // Keep mid/lower thighs 100% intact below skirt hem while culling covered pelvis
    }
    const botMaxY = (activeTop && !isTopCropped) ? 1.010 : 0.985;

    for (const entry of this.bodyMaskMeshes) {
      if (entry.lastKey === maskKey) continue;
      const { origIndices, triCount, centroids, IndexCtor } = entry;
      const temp = new IndexCtor(origIndices.length);
      let writePos = 0;

      for (let t = 0; t < triCount; t++) {
        const cx = centroids[t * 3];
        const cy = centroids[t * 3 + 1];
        const absX = Math.abs(cx);

        const hideTorso = Boolean(activeTop) && absX < 0.162 && cy >= topTorsoMinY && cy <= 1.285;
        const hideArms = Boolean(activeTop) && cy >= topArmMinY && cy <= 1.395 && absX >= 0.158 && (cy > 1.04 || absX < 0.285);
        // Guard absX < 0.184 above y=0.70 so hanging hands/fingers (|x| >= 0.21) are never masked by pants!
        const hideLegs = Boolean(activeBottom) && cy >= botMinY && cy <= botMaxY && (cy < 0.70 || absX < 0.184);
        const hideDress = Boolean(activeFull) && absX < 0.165 && cy >= 0.62 && cy <= 1.26;

        if (!(hideTorso || hideArms || hideLegs || hideDress)) {
          temp[writePos++] = origIndices[t * 3];
          temp[writePos++] = origIndices[t * 3 + 1];
          temp[writePos++] = origIndices[t * 3 + 2];
        }
      }

      const trimmed = temp.subarray(0, writePos);
      entry.mesh.geometry.setIndex(new THREE.BufferAttribute(new IndexCtor(trimmed), 1));
      entry.lastKey = maskKey;
    }
  }

  _resolveAvailableMeshWithFallback(desiredCode) {
    if (!this.avatarRoot || !desiredCode) return desiredCode;
    if (this.avatarRoot.getObjectByName(desiredCode)) return desiredCode;

    const FALLBACKS = {
      Bottom_Trousers: ['Bottom_Pants', 'Bottom_Jeans_Wide', 'Bottom_Jeans'],
      Bottom_Pants: ['Bottom_Trousers', 'Bottom_Jeans'],
      Bottom_Jogger: ['Bottom_Pants', 'Bottom_Trousers', 'Bottom_Jeans'],
      Bottom_Skirt: ['Bottom_Shorts', 'Bottom_Trousers', 'Bottom_Pants'],
      Bottom_Jeans_Wide: ['Bottom_Jeans', 'Bottom_Trousers', 'Bottom_Pants'],
      Bottom_Jeans: ['Bottom_Trousers', 'Bottom_Pants'],
      Bottom_Shorts: ['Bottom_Trousers', 'Bottom_Pants'],
      Top_TShirt_Oversize: ['Top_TShirt'],
      Top_TShirt: ['Top_TShirt_Oversize'],
      Top_Polo: ['Top_Shirt', 'Top_TShirt'],
      Top_Shirt: ['Top_Polo', 'Top_TShirt'],
      Top_Sweater: ['Top_Hoodie', 'Top_Shirt', 'Top_TShirt_Oversize'],
      Top_Hoodie: ['Top_Sweater', 'Top_Jacket'],
      Top_Jacket: ['Top_Blazer', 'Top_Hoodie', 'Top_Shirt'],
      Top_Blazer: ['Top_Jacket', 'Top_Shirt'],
      Top_Tank: ['Top_TShirt'],
      Full_Dress: ['Bottom_Skirt', 'Bottom_Shorts']
    };

    for (const alt of (FALLBACKS[desiredCode] || [])) {
      if (this.avatarRoot.getObjectByName(alt)) return alt;
    }
    return desiredCode;
  }

  _resolveTailoredMeshCode(slot, baseMeshCode, productName = '', fitType = '', formDang = '', kieuCoAo = '') {
    if (!this.avatarRoot) return baseMeshCode;
    const rawName = String(productName || '').toLowerCase();
    const pn = normalizeViText(productName);
    const fit = normalizeViText(`${fitType || ''} ${formDang || ''}`).trim();
    const collar = normalizeViText(kieuCoAo);
    const full = `${pn} ${fit} ${collar}`.trim();
    let candidate = baseMeshCode;

    const isWoolDa = /\b(áo|khoác|vải|chân váy|váy|đầm)\s+dạ\b/.test(rawName) || rawName.includes('dạ tweed') || rawName.includes('dạ ép');
    const isOversize = full.includes('oversize') || full.includes('form rong') || full.includes('phom rong') || full.includes('dang rong') || full.includes('boxy') || full.includes('baggy');
    const isSlim = !isOversize && (full.includes('slim') || full.includes('form om') || full.includes('phom om') || full.includes('om sat') || full.includes('body') || full.includes('skinny') || full.includes('baby tee'));
    const isCroptop = full.includes('croptop') || full.includes('crop top') || full.includes('crop-top') || full.includes('baby tee');

    if (slot === 'full_body') {
      candidate = 'Full_Dress';
    } else if (slot === 'top' && (pn || fit || collar)) {
      const hasHood = pn.includes('hoodie') || full.includes('co mu') || full.includes('mu trum');
      const isStructuredCoat = pn.includes('blazer') || pn.includes('vest') || pn.includes('com le') || pn.includes('suit') || pn.includes('trench') || pn.includes('mang to') || isWoolDa || collar.includes('co vest') || collar.includes('hai ve');
      const isKnitwear = !hasHood && (pn.includes('cardigan') || pn.includes('ao len') || pn.includes('sweater') || pn.includes('sweatshirt') || pn.includes('pullover') || pn.includes('gile len') || pn.includes('ao ni'));

      if (isStructuredCoat) {
        candidate = 'Top_Blazer';
      } else if (hasHood) {
        candidate = 'Top_Hoodie';
      } else if (isKnitwear) {
        candidate = 'Top_Sweater';
      } else if (pn.includes('jacket') || pn.includes('bomber') || pn.includes('varsity') || pn.includes('windbreaker') || pn.includes('khoac gio') || pn.includes('ao khoac')) {
        candidate = 'Top_Jacket';
      } else if (pn.includes('so mi') || collar.includes('co duc')) {
        candidate = 'Top_Shirt';
      } else if (pn.includes('polo') || (candidate === 'Top_TShirt' && (collar.includes('co be') || collar.includes('co polo')))) {
        candidate = 'Top_Polo';
      } else if (pn.includes('ba lo') || pn.includes('hai day') || pn.includes('tank')) {
        candidate = 'Top_Tank';
      } else if (candidate === 'Top_TShirt' && isOversize && !isCroptop) {
        candidate = 'Top_TShirt_Oversize';
      } else if (candidate === 'Top_TShirt_Oversize' && (isSlim || isCroptop)) {
        candidate = 'Top_TShirt';
      }
    } else if (slot === 'bottom') {
      const isSkirt = candidate === 'Bottom_Skirt' || pn.includes('chan vay') || pn.includes('quan gia vay') || pn.includes('skirt');
      const isWideLeg = isOversize || full.includes('ong rong') || full.includes('ong suong') || full.includes('wide') || full.includes('straight') || full.includes('culottes') || full.includes('relaxed');
      const isDenimBottom = candidate === 'Bottom_Jeans' || candidate === 'Bottom_Jeans_Wide' || pn.includes('jean') || pn.includes('denim') || pn.includes('quan bo');
      if (isSkirt) {
        candidate = 'Bottom_Skirt';
      } else if (pn.includes('quan short') || pn.includes('quan dui') || pn.includes('quan ngo') || pn.includes('sooc') || pn.includes('bermuda')) {
        candidate = 'Bottom_Shorts';
      } else if (candidate === 'Bottom_Jogger' || pn.includes('jogger') || pn.includes('quan ni') || pn.includes('sweatpant') || pn.includes('track') || pn.includes('bo gau')) {
        candidate = 'Bottom_Jogger';
      } else if (isDenimBottom) {
        candidate = (isWideLeg && !isSlim) ? 'Bottom_Jeans_Wide' : 'Bottom_Jeans';
      } else if (candidate === 'Bottom_Pants' || candidate === 'Bottom_Trousers' || pn.includes('quan tay') || pn.includes('quan au') || pn.includes('kaki') || pn.includes('khaki') || pn.includes('chino') || pn.includes('trousers') || pn.includes('culottes') || pn.includes('slacks')) {
        candidate = 'Bottom_Trousers';
      }
    }

    return this._resolveAvailableMeshWithFallback(candidate) || this._resolveAvailableMeshWithFallback(baseMeshCode);
  }

  /**
   * Non-destructive garment silhouette & cut modifier:
   * Caches original `position` buffer once in `mesh.userData.restPositions`, then smoothly adapts
   * ease width (slim/ôm vs regular vs oversize/boxy/ống rộng/chân váy) and hem length
   * (croptop/dáng ngắn vs dáng dài/trench/midi) while anchoring collar, shoulders, and waistband.
   */
  _applyGarmentSilhouetteModifiers(garmentNode, {
    slot = 'top',
    baseMeshCode = 'Top_TShirt',
    productName = '',
    fitType = '',
    formDang = '',
    kieuCoAo = ''
  } = {}) {
    if (!garmentNode) return;
    const pn = normalizeViText(productName);
    const fit = normalizeViText(`${fitType || ''} ${formDang || ''}`).trim();
    const collar = normalizeViText(kieuCoAo);
    const full = `${pn} ${fit} ${collar}`.trim();

    const meshes = [];
    this._forEachMesh(garmentNode, (mesh) => {
      const pos = mesh.geometry?.getAttribute('position');
      if (!pos) return;
      if (!mesh.userData.restPositions) {
        mesh.userData.restPositions = new Float32Array(pos.array);
      }
      meshes.push(mesh);
    });
    if (!meshes.length) return;

    if (!garmentNode.userData.restBounds) {
      let minX = Infinity, maxX = -Infinity;
      let minY = Infinity, maxY = -Infinity;
      let minZ = Infinity, maxZ = -Infinity;
      for (const mesh of meshes) {
        const rp = mesh.userData.restPositions;
        for (let i = 0; i < rp.length; i += 3) {
          const x = rp[i], y = rp[i + 1], z = rp[i + 2];
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
        }
      }
      garmentNode.userData.restBounds = { minX, maxX, minY, maxY, minZ, maxZ };
    }

    const b = garmentNode.userData.restBounds;
    const H = Math.max(0.05, b.maxY - b.minY);
    const centerZ = (b.minZ + b.maxZ) * 0.5;

    const isSkirt = slot === 'bottom' && (baseMeshCode === 'Bottom_Skirt' || pn.includes('chan vay') || pn.includes('quan gia vay') || pn.includes('skirt'));
    const isNativeSkirtMesh = baseMeshCode === 'Bottom_Skirt';
    const isLongSkirt = isSkirt && (full.includes('midi') || full.includes('maxi') || full.includes('dang dai') || pn.includes('chan vay dai'));
    const isCroptop = slot === 'top' && (full.includes('croptop') || full.includes('crop top') || full.includes('crop-top') || full.includes('baby tee') || full.includes('dang ngan'));
    const isLongCoat = slot === 'top' && (pn.includes('trench') || pn.includes('mang to') || full.includes('dang dai') || full.includes('longline') || full.includes('overcoat'));
    const isLongDress = slot === 'full_body' && (full.includes('maxi') || full.includes('midi') || full.includes('dang dai'));
    const isShortDress = slot === 'full_body' && !isLongDress && (full.includes('dang ngan') || full.includes('mini'));
    const isFlaredDress = slot === 'full_body' && (full.includes('dang xoe') || full.includes('chu a') || full.includes('babydoll') || full.includes('xep ly'));
    const isWideLeg = slot === 'bottom' && !isSkirt && (full.includes('ong rong') || full.includes('ong suong') || full.includes('wide') || full.includes('baggy') || full.includes('culottes') || full.includes('palazzo'));
    const isBoxyOrOversize = full.includes('oversize') || full.includes('boxy') || full.includes('form rong') || full.includes('phom rong') || full.includes('dang rong') || full.includes('baggy') || full.includes('relaxed');
    const isSlim = !isBoxyOrOversize && !isWideLeg && !isSkirt && (full.includes('slim') || full.includes('om sat') || full.includes('form om') || full.includes('phom om') || full.includes('dang om') || full.includes('body') || full.includes('skinny') || full.includes('baby tee'));
    const isHighNeck = slot === 'top' && (collar.includes('co lo') || collar.includes('co cao') || full.includes('co lo') || full.includes('turtleneck'));

    if (slot === 'top') {
      this._activeTopIsCropped = isCroptop;
    }

    // Ease offset in meters (native Bottom_Skirt already has sculpted A-line flare; fallback Bottom_Shorts gets full skirt flare)
    let easeMeters = 0.0;
    if (isSkirt) {
      easeMeters = isNativeSkirtMesh
        ? ((full.includes('xoe') || full.includes('xep ly') || full.includes('chu a')) ? 0.005 : 0.0)
        : 0.015;
    } else if (isWideLeg) {
      easeMeters = baseMeshCode === 'Bottom_Jeans_Wide' ? 0.004 : 0.013;
    } else if (isBoxyOrOversize) {
      easeMeters = (baseMeshCode === 'Top_TShirt_Oversize' || baseMeshCode === 'Bottom_Jeans_Wide') ? 0.004 : 0.009;
    } else if (isSlim) {
      easeMeters = -0.0032;
    }

    let hemDeltaY = 0.0;
    if (isCroptop) {
      hemDeltaY = (full.includes('croptop') || full.includes('crop top') || full.includes('crop-top')) ? 0.048 : 0.026;
    } else if (isLongCoat) {
      hemDeltaY = (pn.includes('trench') || pn.includes('mang to')) ? -0.064 : -0.040;
    } else if (isLongDress) {
      hemDeltaY = -0.070;
    } else if (isShortDress) {
      hemDeltaY = 0.040;
    } else if (isLongSkirt) {
      hemDeltaY = -0.105;
    } else if (slot === 'bottom' && baseMeshCode === 'Bottom_Shorts' && !isSkirt) {
      if (pn.includes('quan ngo') || full.includes('bermuda') || full.includes('dang dai')) hemDeltaY = -0.042;
      else if (full.includes('dang ngan')) hemDeltaY = 0.022;
    }

    const maleBeltClearMeters = 0.0;
    const isIdentity = Math.abs(easeMeters) < 1e-4 && Math.abs(hemDeltaY) < 1e-4 && maleBeltClearMeters < 1e-4 && !isFlaredDress && !isHighNeck;
    for (const mesh of meshes) {
      const pos = mesh.geometry.getAttribute('position');
      const rp = mesh.userData.restPositions;
      if (isIdentity) {
        pos.array.set(rp);
        pos.needsUpdate = true;
        mesh.geometry.computeBoundingBox();
        continue;
      }

      const out = pos.array;
      const legAxisX = this.currentGender === 'female' ? 0.088 : 0.098;

      for (let i = 0; i < rp.length; i += 3) {
        const x = rp[i];
        const y = rp[i + 1];
        const z = rp[i + 2];
        const absX = Math.abs(x);
        const yNorm = Math.max(0, Math.min(1, (y - b.minY) / H));

        let nx = x;
        let ny = y;
        let nz = z;

        if (slot === 'top') {
          // Keep collar, shoulders (yNorm > 0.78) anchored; apply torso ease smoothly below armpits
          const shoulderAnchor = 1.0 - _smoothstep(0.68, 0.86, yNorm);
          const torsoMask = 1.0 - _smoothstep(0.165, 0.225, absX);
          // For slim negative ease, zero out near bottom hem (yNorm < 0.14) and sleeves so cloth never clips waistband/arms!
          const hemClearanceGuard = easeMeters < 0 ? (_smoothstep(0.10, 0.26, yNorm) * torsoMask) : 1.0;
          let localEase = easeMeters * shoulderAnchor * hemClearanceGuard;

          // Ensure Male tops smoothly clear Bottom_Jeans / Bottom_Trousers belt buckle & belt loops at yNorm < 0.22
          if (maleBeltClearMeters > 0) {
            localEase += maleBeltClearMeters * (1.0 - _smoothstep(0.0, 0.22, yNorm)) * torsoMask;
          }
          const lowerHemW = Math.pow(1.0 - _smoothstep(0.0, 0.54, yNorm), 1.35);
          if (hemDeltaY < 0) {
            localEase += Math.abs(hemDeltaY) * 0.14 * lowerHemW * torsoMask;
          }

          if (Math.abs(localEase) > 1e-5) {
            const dz = z - centerZ;
            const rad = Math.hypot(x, dz) || 1e-4;
            nx += (x / rad) * localEase * (0.35 + 0.65 * torsoMask);
            nz += (dz / rad) * localEase;
          }

          if (Math.abs(hemDeltaY) > 1e-5) {
            ny += hemDeltaY * lowerHemW * torsoMask;
          }
          if (isHighNeck && yNorm > 0.90 && absX < 0.095) {
            ny += 0.008 * _smoothstep(0.90, 0.99, yNorm);
          }
        } else if (slot === 'bottom') {
          // Keep waistband & belt (yNorm > 0.84) snugly anchored on the avatar waist
          const waistAnchor = 1.0 - _smoothstep(0.76, 0.91, yNorm);
          const ankleGuard = easeMeters < 0 ? _smoothstep(0.04, 0.16, yNorm) : 1.0;
          const skirtFlareW = isSkirt ? (0.45 + 0.85 * (1.0 - yNorm)) : (0.55 + 0.45 * (1.0 - yNorm));
          const localEase = easeMeters * waistAnchor * ankleGuard * skirtFlareW;

          if (Math.abs(localEase) > 1e-5) {
            // Below crotch, expand/taper each trouser leg around its own leg bone axis so inner thigh never pokes through!
            const crotchSplit = isSkirt ? 0.0 : (1.0 - _smoothstep(0.46, 0.68, yNorm));
            const cx = Math.tanh(x / 0.035) * legAxisX * crotchSplit;
            const dx = x - cx;
            const dz = z - centerZ;
            const rad = Math.hypot(dx, dz) || 1e-4;
            nx += (dx / rad) * localEase;
            nz += (dz / rad) * localEase;
          }

          if (Math.abs(hemDeltaY) > 1e-5) {
            const lowerLegW = Math.pow(1.0 - _smoothstep(0.0, 0.55, yNorm), 1.3);
            ny += hemDeltaY * lowerLegW;
          }
        } else if (slot === 'full_body') {
          const bodiceAnchor = 1.0 - _smoothstep(0.72, 0.90, yNorm);
          const skirtW = Math.pow(1.0 - _smoothstep(0.0, 0.62, yNorm), 1.25);
          const flareAdd = (isFlaredDress ? 0.018 : 0.0) * skirtW + (hemDeltaY < 0 ? 0.010 * skirtW : 0.0);
          const hemGuard = easeMeters < 0 ? _smoothstep(0.12, 0.30, yNorm) : 1.0;
          const localEase = easeMeters * bodiceAnchor * hemGuard + flareAdd;

          if (Math.abs(localEase) > 1e-5) {
            const dz = z - centerZ;
            const rad = Math.hypot(x, dz) || 1e-4;
            nx += (x / rad) * localEase;
            nz += (dz / rad) * localEase;
          }
          if (Math.abs(hemDeltaY) > 1e-5) {
            ny += hemDeltaY * skirtW;
          }
        }

        out[i] = nx;
        out[i + 1] = ny;
        out[i + 2] = nz;
      }

      pos.needsUpdate = true;
      mesh.geometry.computeBoundingBox();
    }

    garmentNode.userData.printRect = null;
    garmentNode.userData.torsoHalfW = undefined;
  }

  _syncUnderwearVisibility() {
    if (!this.avatarRoot) return;
    const uw = this.avatarRoot.getObjectByName('Perm_Underwear');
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
    if (uw) uw.visible = !hasGarment;
    this._syncHiddenBodyFaces();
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
    fitType = '',
    materialName = '',
    formDang = '',
    kieuCoAo = '',
    customGlbUrl = null,
    _skipClear = false
  }) {
    if (!this.avatarRoot) return;
    baseMeshCode = this._resolveTailoredMeshCode(slot, baseMeshCode, productName, fitType, formDang, kieuCoAo);
    // Mỗi lần chọn đồ mới sẽ hủy kết quả của lần chọn trước còn đang tải (tránh mặc nhầm món cũ khi bấm nhanh)
    this._equipSeq = this._equipSeq || {};
    const seq = _skipClear ? (this._equipSeq[slot] || 0) : ((this._equipSeq[slot] || 0) + 1);
    this._equipSeq[slot] = seq;
    const isStale = () => this._equipSeq[slot] !== seq;

    // Prioritize real-photo Offscreen Canvas Garment Swatch & Pattern Extraction over generic built-in SVG placeholders;
    // keep plaid_check.svg / silk_floral.svg only as fallback if no productImageUrl is available or CORS blocks canvas readback.
    let fallbackSvgPatternUrl = null;
    if (textureUrl && textureUrl.includes('/textures/fabrics/')) {
      const keepPrint = textureUrl.endsWith('/plaid_check.svg') || textureUrl.endsWith('/silk_floral.svg');
      if (keepPrint) fallbackSvgPatternUrl = textureUrl;
      textureUrl = null;
    }

    const clearSlots = _skipClear ? [] : (slot === 'full_body' ? ['top', 'bottom', 'full_body'] : [slot, 'full_body']);
    for (const s of clearSlots) {
      if (s === 'top') this._activeTopIsCropped = false;
      for (const name of (this.slotMeshes[s] || [])) {
        const m = this.avatarRoot.getObjectByName(name);
        if (m) this._setGarmentNodeVisible(m, false);
      }
      const prevCustom = this.customMeshes.get(s);
      if (prevCustom) {
        this.avatarRoot.remove(prevCustom);
        this._disposeObject3D(prevCustom);
        this.customMeshes.delete(s);
      }
    }

    // Hút sắc độ chính xác từ bảng 60+ màu thời trang Việt/Anh hoặc ảnh chụp sản phẩm thật
    let resolvedColor = colorHex;
    const normColName = normalizeViText(colorName).trim();
    const upperHex = String(resolvedColor || '').trim().toUpperCase();
    const isGenericColor = !resolvedColor || upperHex === '#CBD5E1' || normColName === '' || normColName === 'mac dinh' || normColName === 'default' || normColName === 'tieu chuan';
    const isCoarseHex = isGenericColor || COARSE_LEGACY_HEXES.has(upperHex);
    const allowWarmEarth = isWarmEarthGarmentHint(productName, colorName);

    if (isCoarseHex) {
      const byShadeMap = inferColorHexFromProductName(productName, colorName);
      if (byShadeMap) {
        resolvedColor = byShadeMap;
      } else if (isGenericColor && productImageUrl) {
        const byImg = await sampleProductImageHex(productImageUrl, slot, allowWarmEarth);
        if (isStale()) return;
        if (byImg) resolvedColor = byImg;
      }
    }
    const targetColor = calibrateTextileColorHex(resolvedColor || '#F4F5F7');

    const archetype = resolveFabricArchetype(fabricType, productName, baseMeshCode, materialName);
    const cfg = FABRIC_ARCHETYPES[archetype] || FABRIC_ARCHETYPES.cotton;
    const detailTex = this._getFabricDetailTexture(archetype);
    const sheenWhiteRef = archetype === 'denim' ? '#E8ECF4' : '#FFFFFF';
    const sheenMix = cfg.sheenTintMix ?? 0.38;
    const cuffSheenCol = new THREE.Color(targetColor).lerp(new THREE.Color(sheenWhiteRef), sheenMix);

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
            const customOrigMetal = typeof obj.material.metalness === 'number' ? obj.material.metalness : 0;
            obj.userData.intrinsicMap = obj.material.map || null;
            obj.userData.intrinsicNormalMap = obj.material.normalMap || null;
            obj.userData.intrinsicRoughnessMap = obj.material.roughnessMap || null;
            obj.userData.intrinsicMetalnessMap = (customOrigMetal > 0.001 && obj.material.metalnessMap) ? obj.material.metalnessMap : null;
            obj.userData.intrinsicMetalness = customOrigMetal;
            if (!obj.userData.intrinsicMetalnessMap) {
              obj.material.metalnessMap = null;
            }
            obj.userData.intrinsicAoMap = obj.material.aoMap || null;
            obj.material = applyAAAFabricShader(obj.material, detailTex, cfg);
            obj.material.roughness = cfg.roughness;
            obj.material.metalnessMap = obj.userData.intrinsicMetalnessMap || null;
            obj.material.metalness = obj.userData.intrinsicMetalnessMap ? obj.userData.intrinsicMetalness : cfg.metalness;
            obj.material.sheen = cfg.sheen;
            obj.material.sheenRoughness = cfg.sheenRoughness;
            obj.material.sheenColor.copy(cuffSheenCol);
            obj.material.anisotropy = cfg.anisotropy;
            obj.material.clearcoat = cfg.clearcoat;
            obj.material.clearcoatRoughness = cfg.clearcoatRoughness;
            obj.material.bumpMap = null;
            obj.material.normalMap = obj.userData.intrinsicNormalMap || null;
            obj.material.color.set(targetColor);
            obj.material.needsUpdate = true;
            this.originalStyles.set(obj.uuid, {
              colorHex: targetColor,
              map: obj.material.map || null,
              normalMap: obj.material.normalMap || null,
              roughnessMap: obj.material.roughnessMap || null,
              bumpMap: null,
              bumpScale: 0,
              detailScale: cfg.detailScale,
              clothFuzz: cfg.clothFuzz ?? 0.14,
              foldShadow: cfg.foldShadow ?? 0.13,
              sheen: cfg.sheen,
              sheenRoughness: cfg.sheenRoughness,
              sheenColor: cuffSheenCol.clone(),
              clearcoat: cfg.clearcoat,
              metalness: obj.material.metalness,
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
    this._applyGarmentSilhouetteModifiers(garmentNode, {
      slot,
      baseMeshCode,
      productName,
      fitType,
      formDang,
      kieuCoAo
    });
    this._setGarmentNodeVisible(garmentNode, true);
    this._syncUnderwearVisibility();

    const patternRepeat = (textureUrl && (textureUrl.includes('plaid_check') || textureUrl.includes('silk_floral'))) ? 6 : 4;
    this._forEachMesh(garmentNode, (mesh) => {
      if (!mesh.material) return;
      // Preserve authentic espresso leather belts, brushed brass buckles/rivets, silver aglets, and pearl buttons untinted
      if (this._isUntintedTrim(mesh)) {
        return;
      }
      if ((mesh.material.name || '').startsWith('M_Jeans_Cuff_Inside')) {
        const denimCfg = FABRIC_ARCHETYPES.denim;
        const denimDetailTex = this._getFabricDetailTexture('denim');
        mesh.material = applyAAAFabricShader(mesh.material, denimDetailTex, denimCfg);
        const cuffCol = new THREE.Color(targetColor).lerp(new THREE.Color('#ECEEF1'), 0.50);
        const cuffSheen = cuffCol.clone().lerp(new THREE.Color('#FFFFFF'), 0.30);
        mesh.material.color.copy(cuffCol);
        mesh.material.roughness = 0.90;
        mesh.material.metalness = 0.0;
        mesh.material.sheen = denimCfg.sheen;
        mesh.material.sheenRoughness = denimCfg.sheenRoughness;
        mesh.material.sheenColor.copy(cuffSheen);
        mesh.material.needsUpdate = true;
        this.originalStyles.set(mesh.uuid, {
          colorHex: `#${cuffCol.getHexString()}`,
          map: mesh.material.map || null,
          normalMap: mesh.material.normalMap || null,
          roughnessMap: mesh.material.roughnessMap || null,
          bumpMap: null,
          bumpScale: 0,
          detailScale: denimCfg.detailScale,
          clothFuzz: denimCfg.clothFuzz ?? 0.14,
          foldShadow: denimCfg.foldShadow ?? 0.18,
          sheen: denimCfg.sheen,
          sheenRoughness: denimCfg.sheenRoughness,
          sheenColor: cuffSheen,
          clearcoat: 0,
          metalness: 0.0,
          vertexColors: false
        });
        return;
      }

      // GLBs đã chạy build_blazer / build_jacket / clean_spots nên Top_Blazer, Top_Jacket, Top_Sweater có texture sạch riêng
      mesh.material = applyAAAFabricShader(mesh.material, detailTex, cfg);
      mesh.material.roughness = cfg.roughness;
      // Preserve authentic glTF metallicFactor (avoid flipping metallicFactor: 0 cloth to 1.0 metal)
      mesh.material.metalnessMap = mesh.userData.intrinsicMetalnessMap || null;
      mesh.material.metalness = mesh.userData.intrinsicMetalnessMap ? mesh.userData.intrinsicMetalness : cfg.metalness;
      if (mesh.userData.intrinsicAoMap) {
        mesh.material.aoMap = mesh.userData.intrinsicAoMap;
        mesh.material.aoMapIntensity = 0.78;
      } else {
        mesh.material.aoMap = null;
      }
      mesh.material.normalMap = mesh.userData.intrinsicNormalMap || null;
      if (mesh.material.normalMap && mesh.userData.intrinsicNormalScale && mesh.material.normalScale) {
        mesh.material.normalScale.copy(mesh.userData.intrinsicNormalScale).multiplyScalar(0.95);
      }
      if (slot === 'bottom') {
        mesh.material.polygonOffset = true;
        mesh.material.polygonOffsetFactor = 1;
        mesh.material.polygonOffsetUnits = 1;
      }
      mesh.material.bumpMap = null;
      mesh.material.bumpScale = 0;

      mesh.material.roughnessMap = mesh.userData.intrinsicRoughnessMap || null;
      mesh.material.sheen = cfg.sheen;
      mesh.material.sheenRoughness = cfg.sheenRoughness;
      mesh.material.sheenColor.copy(cuffSheenCol);
      mesh.material.anisotropy = cfg.anisotropy;
      mesh.material.clearcoat = cfg.clearcoat;
      mesh.material.clearcoatRoughness = cfg.clearcoatRoughness;
      mesh.material.vertexColors = false;
      mesh.material.color.set(targetColor);

      // Ve áo blazer: tông đậm hơn thân áo một chút để nhìn rõ đường ve như áo thật
      if ((mesh.material.name || '') === 'M_Top_Blazer_Lapel') {
        mesh.material.color.multiplyScalar(0.84);
        mesh.material.roughness = Math.max(0.35, cfg.roughness - 0.18);
      }

      const intrinsicMap = mesh.userData.intrinsicMap || null;
      mesh.material.map = intrinsicMap;
      // Vải sáng màu: chuẩn hóa điểm trắng 1.0 + làm dịu nhẹ AO nướng sẵn, vải tối giữ nguyên chiều sâu nếp gấp
      {
        const lum = (() => { const c = new THREE.Color(targetColor); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; })();
        const t = Math.min(1, Math.max(0, (lum - 0.08) / 0.58));
        const u = installPrintProjection(mesh.material);
        u.uIsPatternMap.value = textureUrl ? 1 : 0;
        u.uMapStrength.value = textureUrl ? 1 : (0.94 - 0.16 * t);
        u.uFabricOn.value = 0;
        u._wasFabricOn = 0;
        u.uPrintOn.value = 0;
        u._wasOn = 0;
        if (mesh.material.aoMap) mesh.material.aoMapIntensity = 0.92 - 0.10 * t;
      }
      mesh.material.needsUpdate = true;
      this.originalStyles.set(mesh.uuid, {
        colorHex: `#${mesh.material.color.getHexString()}`,
        map: intrinsicMap,
        normalMap: mesh.material.normalMap || null,
        roughnessMap: mesh.material.roughnessMap || null,
        bumpMap: null,
        bumpScale: 0,
        detailScale: cfg.detailScale,
        clothFuzz: cfg.clothFuzz ?? 0.14,
        foldShadow: cfg.foldShadow ?? 0.13,
        sheen: cfg.sheen,
        sheenRoughness: cfg.sheenRoughness,
        sheenColor: cuffSheenCol.clone(),
        clearcoat: cfg.clearcoat,
        metalness: mesh.material.metalness,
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
              colorHex: `#${mesh.material.color.getHexString()}`,
              map: tex,
              normalMap: mesh.material.normalMap || null,
              roughnessMap: mesh.material.roughnessMap || null,
              bumpMap: null,
              bumpScale: 0,
              detailScale: cfg.detailScale,
              clothFuzz: cfg.clothFuzz ?? 0.14,
              foldShadow: cfg.foldShadow ?? 0.13,
              sheen: cfg.sheen,
              sheenRoughness: cfg.sheenRoughness,
              sheenColor: cuffSheenCol.clone(),
              clearcoat: cfg.clearcoat,
              metalness: mesh.material.metalness,
              vertexColors: false
            });
            if (mesh.material.userData?.printUniforms) {
              mesh.material.userData.printUniforms.uIsPatternMap.value = 1;
              mesh.material.userData.printUniforms.uMapStrength.value = 1;
            }
            if (this.heatmapEnabled && this._lastHeatmapConfig) {
              this.setFitHeatmap(true, this._lastHeatmapConfig);
            }
          })
          .catch(() => {
            // Keep intrinsicMap gracefully if pattern fails to load
          });
      }
    });

    await this._applyProductPrint(garmentNode, {
      slot,
      baseMeshCode,
      productName,
      materialName,
      colorName,
      productImageUrl,
      colorHex: resolvedColor,
      rawMaMauHex: colorHex,
      isGenericColor,
      archetype,
      sheenMix,
      cfg,
      fallbackSvgPatternUrl,
      hasCustomTexture: Boolean(textureUrl),
      isStale
    });

    if (this.heatmapEnabled && this._lastHeatmapConfig) {
      this.setFitHeatmap(true, this._lastHeatmapConfig);
    }
  }

  /**
   * True-to-Product Pattern, Stripe, Plaid, Denim Wash, Tweed/Melange, Chest Graphic & Perceptual sRGB Albedo Calibrator:
   * 1. Patterned/textured garments -> seamless 512x512 CanvasTexture (`uFabricTex`, RepeatWrapping, SRGBColorSpace, anisotropic).
   * 2. Graphic Tees/Hoodies (`Top_TShirt`, `Top_TShirt_Oversize`, `Top_Hoodie`) -> crisp color-decontaminated chest graphic (`uPrintTex`)
   *    completely un-tinted by dark cloth colors while tinting solid background cloth to `maMauHex`.
   * 3. Solid-color garments -> calibrated perceptual sRGB base color + 9 procedural weave normal/roughness micro-details.
   */
  async _applyProductPrint(garmentNode, {
    slot = 'top',
    baseMeshCode = '',
    productName = '',
    materialName = '',
    colorName = '',
    productImageUrl,
    colorHex,
    rawMaMauHex,
    isGenericColor,
    archetype = 'cotton',
    sheenMix = 0.38,
    cfg = FABRIC_ARCHETYPES.cotton,
    fallbackSvgPatternUrl = null,
    hasCustomTexture = false,
    isStale
  }) {
    const meshes = [];
    const cuffMeshes = [];
    this._forEachMesh(garmentNode, (m) => {
      if (!m.material || this._isUntintedTrim(m)) return;
      const mn = m.material.name || '';
      if (mn.startsWith('M_Jeans_Cuff_Inside')) {
        cuffMeshes.push(m);
        return;
      }
      meshes.push(m);
    });
    const disableProjections = () => meshes.forEach((m) => {
      const u = m.material.userData?.printUniforms;
      if (u) {
        u.uPrintOn.value = 0;
        u._wasOn = 0;
        u.uFabricOn.value = 0;
        u._wasFabricOn = 0;
      }
    });
    if (hasCustomTexture || this.printDisabled) {
      disableProjections();
      return;
    }

    const applyFallbackSvgIfNeeded = () => {
      if (!fallbackSvgPatternUrl) return;
      const svgRepeat = (fallbackSvgPatternUrl.includes('plaid_check') || fallbackSvgPatternUrl.includes('silk_floral')) ? 6 : 4;
      meshes.forEach((mesh) => {
        const intrinsicMap = mesh.userData.intrinsicMap || null;
        const reqToken = `${baseMeshCode}::fallback::${fallbackSvgPatternUrl}::${Date.now()}`;
        mesh.userData._texReqToken = reqToken;
        createCompositedFabricTexture(intrinsicMap, fallbackSvgPatternUrl, svgRepeat)
          .then((tex) => {
            if (mesh.userData._texReqToken !== reqToken || !mesh.material) return;
            mesh.material.map = tex;
            mesh.material.needsUpdate = true;
            const st = this.originalStyles.get(mesh.uuid);
            if (st) st.map = tex;
            if (mesh.material.userData?.printUniforms) {
              mesh.material.userData.printUniforms.uIsPatternMap.value = 1;
              mesh.material.userData.printUniforms.uMapStrength.value = 1;
            }
          })
          .catch(() => { /* keep intrinsicMap */ });
      });
    };

    if (!productImageUrl) {
      disableProjections();
      applyFallbackSvgIfNeeded();
      return;
    }

    const effectiveSlot = garmentNode.name.startsWith('Bottom_') ? 'bottom' : (garmentNode.name.startsWith('Full_') ? 'full_body' : slot);
    const meshName = baseMeshCode || garmentNode.name || '';
    const isGraphicEligibleTop = meshName === 'Top_TShirt' || meshName === 'Top_TShirt_Oversize' || meshName === 'Top_Hoodie';
    const allowWarmEarth = isWarmEarthGarmentHint(productName, colorName);
    const maxAniso = Math.min(16, this.renderer?.capabilities?.getMaxAnisotropy?.() || 8);

    const info = await analyzeProductPhoto(productImageUrl, effectiveSlot);
    if (isStale && isStale()) return;

    const patternInfo = await extractGarmentSwatchAndPattern(productImageUrl, {
      slot: effectiveSlot,
      baseMeshCode: meshName,
      productName,
      materialName,
      colorName,
      isGraphicEligibleTop,
      hasChestGraphic: Boolean(info?.hasChestGraphic),
      maxAniso
    });
    if (isStale && isStale()) return;

    let photoHex = patternInfo?.swatchHex || info?.hex || null;
    if (!photoHex) {
      photoHex = await sampleProductImageHex(productImageUrl, effectiveSlot, allowWarmEarth);
      if (isStale && isStale()) return;
    }

    // Calibrate true perceptual sRGB base color (blending sampled fabric hue/saturation with maMauHex when "Mặc định" or same hue family)
    const activeBaseHex = colorHex || rawMaMauHex || '#F4F5F7';
    const distToVariant = (photoHex && activeBaseHex) ? hexDistance(photoHex, activeBaseHex) : 999;
    const sameHueFamily = !isGenericColor && Boolean(photoHex && activeBaseHex && distToVariant < 85);
    const sheenWhiteRef = archetype === 'denim' ? '#E8ECF4' : '#FFFFFF';

    if (photoHex && (isGenericColor || sameHueFamily)) {
      let refinedRaw = photoHex;
      const upperRawMaMau = String(rawMaMauHex || '').trim().toUpperCase();
      const hasMeaningfulDefaultHex = isGenericColor
        && upperRawMaMau
        && upperRawMaMau !== '#CBD5E1'
        && hexDistance(photoHex, upperRawMaMau) < 92;

      if (hasMeaningfulDefaultHex) {
        const blendedDefault = new THREE.Color(upperRawMaMau).lerp(new THREE.Color(photoHex), 0.78);
        refinedRaw = `#${blendedDefault.getHexString()}`;
      } else if (isGenericColor && colorHex && hexDistance(photoHex, colorHex) < 92) {
        const blendedNamed = new THREE.Color(colorHex).lerp(new THREE.Color(photoHex), 0.76);
        refinedRaw = `#${blendedNamed.getHexString()}`;
      } else if (sameHueFamily) {
        const blended = new THREE.Color(activeBaseHex).lerp(new THREE.Color(photoHex), 0.72);
        refinedRaw = `#${blended.getHexString()}`;
      }

      const refinedHex = calibrateTextileColorHex(refinedRaw);
      const refinedSheen = new THREE.Color(refinedHex).lerp(new THREE.Color(sheenWhiteRef), sheenMix);
      const lum = (() => { const c = new THREE.Color(refinedHex); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; })();
      const t = Math.min(1, Math.max(0, (lum - 0.08) / 0.58));

      meshes.forEach((m) => {
        const isLapel = (m.material.name || '') === 'M_Top_Blazer_Lapel';
        const finalCol = new THREE.Color(refinedHex);
        if (isLapel) finalCol.multiplyScalar(0.84);
        const st = this.originalStyles.get(m.uuid);
        if (st) {
          st.colorHex = `#${finalCol.getHexString()}`;
          st.sheenColor = refinedSheen.clone();
        }
        if (!this.heatmapEnabled) {
          m.material.color.copy(finalCol);
          if (m.material.sheenColor) m.material.sheenColor.copy(refinedSheen);
          if (m.material.userData?.printUniforms) {
            m.material.userData.printUniforms.uMapStrength.value = 0.76 - 0.34 * t;
          }
          if (m.material.aoMap) m.material.aoMapIntensity = 0.76 - 0.30 * t;
        }
      });

      cuffMeshes.forEach((cm) => {
        const cuffCol = new THREE.Color(refinedHex).lerp(new THREE.Color('#ECEEF1'), 0.50);
        const cuffSheen = cuffCol.clone().lerp(new THREE.Color('#FFFFFF'), 0.32);
        const st = this.originalStyles.get(cm.uuid);
        if (st) {
          st.colorHex = `#${cuffCol.getHexString()}`;
          st.sheenColor = cuffSheen.clone();
        }
        if (!this.heatmapEnabled) {
          cm.material.color.copy(cuffCol);
          if (cm.material.sheenColor) cm.material.sheenColor.copy(cuffSheen);
        }
      });
    }

    // 1. Patterned / Textured Garment (Stripes, Plaid/Check, Denim Wash, Tweed/Melange, Floral Print) -> 512x512 Seamless uFabricTex
    if (patternInfo?.isPatterned && patternInfo.texture) {
      const shouldRetintVariant = !isGenericColor && distToVariant >= 88;
      meshes.forEach((m) => {
        const u = installPrintProjection(m.material);
        u.uFabricTex.value = patternInfo.texture;
        u.uFabricRepeat.value.set(patternInfo.repeat, patternInfo.repeat);
        u.uFabricBaseColor.value.copy(patternInfo.baseLinearColor);
        u.uFabricRetint.value = shouldRetintVariant ? 1 : 0;
        u.uFabricOn.value = this.heatmapEnabled ? 0 : 1;
        u._wasFabricOn = 1;
        u.uPrintOn.value = 0;
        u._wasOn = 0;
      });
      return;
    }

    // If CORS blocked canvas readback on an external CDN for a known patterned item, use fallback SVG pattern gracefully
    if (!patternInfo && fallbackSvgPatternUrl) {
      disableProjections();
      applyFallbackSvgIfNeeded();
      return;
    }

    // 2. Graphic Tees & Hoodies -> Crisp central chest graphic projection (`uPrintTex` / `uPrintOn`), solid cloth tinted to `maMauHex`
    const pn = normalizeViText(productName);
    const explicitlyPlain = /\b(tron|basic|essential|classic|minimal)\b/.test(pn)
      && !/\b(in|graphic|print|logo|hoa tiet|chu|artwork)\b/.test(pn);

    if (!isGraphicEligibleTop || explicitlyPlain || !info?.hasChestGraphic || !info?.texture) {
      disableProjections();
      return;
    }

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
    if (garmentNode.userData.torsoHalfW === undefined) {
      const xs = [];
      const v = new THREE.Vector3();
      meshes.forEach((m) => {
        const pos = m.geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i);
          if (v.y > box.min.y + h * 0.04 && v.y < box.min.y + h * 0.24 && Math.abs(v.x) < 0.24) xs.push(Math.abs(v.x));
        }
      });
      xs.sort((p, q) => p - q);
      garmentNode.userData.torsoHalfW = xs.length ? xs[Math.floor(xs.length * 0.97)] : (box.max.x - box.min.x) / 2;
    }
    let rx = box.min.x, rw = box.max.x - box.min.x, clipX = 10;
    if (info.torsoU1 - info.torsoU0 < 0.98) {
      const hw = garmentNode.userData.torsoHalfW;
      rw = (2 * hw) / (info.torsoU1 - info.torsoU0);
      rx = -hw - info.torsoU0 * rw;
      clipX = hw * 0.94;
    }
    meshes.forEach((m) => {
      const u = installPrintProjection(m.material);
      u.uFabricOn.value = 0;
      u._wasFabricOn = 0;
      u.uPrintTex.value = info.texture;
      u.uPrintRect.value.set(rx, box.min.y, rw, h);
      u.uPrintClipX.value = clipX;
      u.uPrintOn.value = this.heatmapEnabled ? 0 : 1;
      u._wasOn = 1;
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
        if (enabled) {
          pu._wasOn = pu.uPrintOn.value;
          pu.uPrintOn.value = 0;
          pu._wasFabricOn = pu.uFabricOn.value;
          pu.uFabricOn.value = 0;
        } else {
          if (pu._wasOn !== undefined) pu.uPrintOn.value = pu._wasOn;
          if (pu._wasFabricOn !== undefined) pu.uFabricOn.value = pu._wasFabricOn;
        }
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
        m.material.sheen = 0.0;
        m.material.clearcoat = 0.0;
        if (m.material.userData?.aaaFabricUniforms) {
          m.material.userData.aaaFabricUniforms.uDetailNormalScale.value = 0.0;
          m.material.userData.aaaFabricUniforms.uClothFuzz.value = 0.0;
          m.material.userData.aaaFabricUniforms.uFoldShadow.value = 0.0;
        }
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
          m.material.metalness = orig.metalness ?? (m.userData.intrinsicMetalnessMap ? (m.userData.intrinsicMetalness ?? 0.0) : 0.0);
          m.material.aoMap = m.userData.intrinsicAoMap || null;
          if (m.material.aoMap) m.material.aoMapIntensity = 0.76;
          m.material.bumpMap = orig.bumpMap;
          m.material.bumpScale = orig.bumpScale;
          m.material.sheen = orig.sheen ?? 0.25;
          m.material.sheenRoughness = orig.sheenRoughness ?? 0.72;
          if (orig.sheenColor && m.material.sheenColor) {
            m.material.sheenColor.copy(orig.sheenColor);
          }
          m.material.clearcoat = orig.clearcoat ?? 0.0;
          if (m.material.userData?.aaaFabricUniforms) {
            if (typeof orig.detailScale === 'number') m.material.userData.aaaFabricUniforms.uDetailNormalScale.value = orig.detailScale;
            if (typeof orig.clothFuzz === 'number') m.material.userData.aaaFabricUniforms.uClothFuzz.value = orig.clothFuzz;
            if (typeof orig.foldShadow === 'number') m.material.userData.aaaFabricUniforms.uFoldShadow.value = orig.foldShadow;
          }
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
    let endPos;
    let endTarget;
    if (preset === 'upper') {
      endPos = new THREE.Vector3(0, 1.33, 2.32);
      endTarget = new THREE.Vector3(0, 1.27, 0);
    } else if (preset === 'side') {
      endPos = new THREE.Vector3(2.70, 0.98, 3.05);
      endTarget = new THREE.Vector3(0, 0.82, 0);
    } else {
      endPos = new THREE.Vector3(0, 0.94, 4.35);
      endTarget = new THREE.Vector3(0, 0.82, 0);
    }
    this._camTransition = {
      startPos: this.camera.position.clone(),
      endPos,
      startTarget: this.controls.target.clone(),
      endTarget,
      elapsed: 0,
      duration: 0.42
    };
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

  _updateMicroLife(dt) {
    if (!this.avatarRoot) return;
    const ml = this._microLife;

    // Pause living movements in sculpted ceramic porcelain mannequin mode
    if (this.mannequinMode === 'porcelain') {
      for (const b of this.blinkMeshes) {
        if (b.mesh.morphTargetInfluences) b.mesh.morphTargetInfluences[b.idx] = 0;
      }
      for (const br of this.breathMeshes) {
        if (br.mesh.morphTargetInfluences) br.mesh.morphTargetInfluences[br.idx] = 0;
      }
      for (const ep of this.eyePivotNodes) {
        ep.node.quaternion.copy(ep.restQuat);
      }
      if (this.armPoseBones?.length) {
        for (const ap of this.armPoseBones) {
          ap.bone.quaternion.copy(ap.baseQuat);
        }
      }
      return;
    }

    // 1. Anatomical ribcage & clavicle breathing (~13.5 breaths/min with natural exhale rest pause) + subtle living arm micro-sway
    ml.breathPhase = (ml.breathPhase + dt * 1.42) % (Math.PI * 2);
    const rawWave = 0.5 - 0.5 * Math.cos(ml.breathPhase);
    const breathWeight = Math.pow(rawWave, 1.28) * 0.62;
    for (const br of this.breathMeshes) {
      if (br.mesh.morphTargetInfluences) {
        br.mesh.morphTargetInfluences[br.idx] = breathWeight;
      }
    }
    if (this.armPoseBones?.length) {
      const armSwayRad = (rawWave - 0.35) * 0.0065;
      const qSway = this._tmpArmSwayQuat || (this._tmpArmSwayQuat = new THREE.Quaternion());
      for (const ap of this.armPoseBones) {
        qSway.setFromAxisAngle(ap.localAxisZ, ap.sideSign * armSwayRad);
        ap.bone.quaternion.copy(ap.baseQuat).multiply(qSway);
      }
    }

    // 2. Spontaneous natural blinking (fast closure 65ms + soft 120ms opening + 18% double-blink)
    let blinkWeight = 0.0;
    if (ml.blinkElapsed >= 0) {
      ml.blinkElapsed += dt;
      const closeDur = 0.065;
      const openDur = ml.blinkDuration - closeDur;
      if (ml.blinkElapsed < closeDur) {
        const u = ml.blinkElapsed / closeDur;
        blinkWeight = u * u * (3 - 2 * u);
      } else if (ml.blinkElapsed < ml.blinkDuration) {
        const u = 1.0 - (ml.blinkElapsed - closeDur) / Math.max(0.04, openDur);
        blinkWeight = u * u;
      } else {
        ml.blinkElapsed = -1;
        blinkWeight = 0.0;
        if (ml.pendingDoubleBlink) {
          ml.pendingDoubleBlink = false;
          ml.blinkTimer = 0.09 + Math.random() * 0.06;
        } else {
          ml.blinkTimer = 2.8 + Math.random() * 2.7;
        }
      }
    } else {
      ml.blinkTimer -= dt;
      if (ml.blinkTimer <= 0) {
        ml.blinkElapsed = 0.0;
        ml.blinkDuration = 0.175 + Math.random() * 0.035;
        ml.pendingDoubleBlink = Math.random() < 0.18;
      }
    }
    for (const b of this.blinkMeshes) {
      if (b.mesh.morphTargetInfluences) {
        b.mesh.morphTargetInfluences[b.idx] = blinkWeight;
      }
    }

    // 3. Subtle camera-aware Eye Look-At + physiological micro-saccades
    if (this.eyePivotNodes.length > 0 && this.camera) {
      ml.saccadeTimer -= dt;
      if (ml.saccadeTimer <= 0) {
        ml.saccadeTimer = 0.85 + Math.random() * 1.65;
        ml.saccadeYaw = (Math.random() - 0.5) * 0.020;
        ml.saccadePitch = (Math.random() - 0.5) * 0.012;
      }

      this._tmpCamLocal.copy(this.camera.position);
      this.avatarRoot.worldToLocal(this._tmpCamLocal);
      const dx = this._tmpCamLocal.x - ml.headLocalPos.x;
      const dy = this._tmpCamLocal.y - ml.headLocalPos.y;
      const dz = this._tmpCamLocal.z - ml.headLocalPos.z;

      let targetYaw = 0.0;
      let targetPitch = 0.0;
      if (dz > 0.25) {
        const rawAz = Math.atan2(dx, dz);
        const horizD = Math.hypot(dx, dz);
        const rawEl = Math.atan2(dy, Math.max(0.25, horizD));
        const frontCone = 1.0 - Math.min(1.0, Math.max(0.0, (Math.abs(rawAz) - 0.55) / 0.45));
        if (frontCone > 0.001) {
          targetYaw = (Math.max(-0.15, Math.min(0.15, rawAz * 0.42)) + ml.saccadeYaw) * frontCone;
          targetPitch = (Math.max(-0.095, Math.min(0.095, -rawEl * 0.38)) + ml.saccadePitch) * frontCone;
        }
      }

      const damp = 1.0 - Math.exp(-dt * 8.5);
      ml.curEyeYaw += (targetYaw - ml.curEyeYaw) * damp;
      ml.curEyePitch += (targetPitch - ml.curEyePitch) * damp;

      this._tmpEyeEuler.set(ml.curEyePitch, ml.curEyeYaw, 0, 'YXZ');
      this._tmpEyeQuat.setFromEuler(this._tmpEyeEuler);
      for (const ep of this.eyePivotNodes) {
        ep.node.quaternion.copy(ep.restQuat).multiply(this._tmpEyeQuat);
      }
    }
  }

  _tick() {
    if (this._disposed || !this.webglSupported || !this.renderer) return;
    requestAnimationFrame(() => this._tick());
    if (this._contextLost) return;
    const dt = Math.min(0.05, this.clock.getDelta());
    if (this.avatarRoot && this.autoRotate) {
      this.avatarRoot.rotation.y += dt * 0.45;
    }
    this._updateMicroLife(dt);
    if (this._camTransition) {
      this._camTransition.elapsed += dt;
      const u = Math.min(1, this._camTransition.elapsed / this._camTransition.duration);
      const ease = 1 - Math.pow(1 - u, 3);
      this.camera.position.lerpVectors(this._camTransition.startPos, this._camTransition.endPos, ease);
      this.controls.target.lerpVectors(this._camTransition.startTarget, this._camTransition.endTarget, ease);
      if (u >= 1) {
        this._camTransition = null;
      }
    }
    this.controls?.update();
    this._renderFrame();
  }

  dispose() {
    this._disposed = true;
    this.resizeObserver?.disconnect();
    this.postPipeline?.dispose();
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
    this.skinDetailNormalMap?.dispose();
    this.fabricDetailTextures?.forEach((tex) => tex.dispose());
    this.fabricDetailTextures?.clear();
    this.scene.environment?.dispose();
    this.pmrem?.dispose();
    this.bumpTextures.forEach((tex) => tex.dispose());
    this.bumpTextures.clear();
    this.controls?.dispose();
    this.renderer?.dispose();
  }
}
