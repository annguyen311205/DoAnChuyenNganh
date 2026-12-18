import { FittingRoom3D } from '/js/tryon3d/avatar-studio-3d.js?v=blender53_real3d_v26';
import { analyzeFullBodyPhoto, computeAnthropometrics } from '/js/tryon3d/body-scanner.js?v=blender53_real3d_v26';
import { evaluateGarmentSizes } from '/js/tryon3d/fit-advisor.js';

let studio = null;
let catalog = [];
let lastRatios = null;

const bodyState = {
  gender: 'male',
  heightCm: 170,
  weightKg: 65,
  skinHex: '#E5B89B',
  nguonDuLieu: 'default',
  measurements: { heightCm: 170, weightKg: 65, bmi: 22.5, shoulderCm: 42, chestCm: 92, waistCm: 76, hipCm: 94 },
  morphTargets: { Fat: 0, Thin: 0, ShoulderWidth: 0, ChestSize: 0, WaistWidth: 0, HipWidth: 0 }
};

const worn = {
  top: { product: null, colorName: null, sizeCode: null, fitResult: null },
  bottom: { product: null, colorName: null, sizeCode: null, fitResult: null },
  full_body: { product: null, colorName: null, sizeCode: null, fitResult: null }
};

let activeCatalogSlot = 'top';
let catalogSearchQuery = '';
let catalogSort = 'featured';
let advisorSlot = 'top';
let advisorDebounceTimer = 0;
let advisorAbortCtrl = null;
let advisorHasRenderedOnce = false;
let photoLooks = [];
let photoMode = false;
let photoLayer = 'a';
let shownPhotoUrl = null;
let autoPhoto = { on: false, genders: [], bases: {}, exclude: new Set() };
let pendingRegenKey = null;
let autoInflightKey = null;
const autoFailed = new Map();
let aiAbort = null;
const PROFILE_STORAGE_KEY = 'doancoso_tryon3d_profile_v3';

function normalizeSearchVi(val) {
  return String(val ?? '')
    .toLowerCase()
    .replace(/đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function padUnicodeTokens(val) {
  const lower = String(val ?? '').toLowerCase();
  return ` ${lower.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
}

function normalizeConcreteGenderCode(raw) {
  const n = normalizeSearchVi(raw);
  if (n === 'nam' || n === 'male' || n === 'men' || n === 'm' || n === 'boy' || n === 'quy ong') return 'male';
  if (n === 'nu' || n === 'female' || n === 'women' || n === 'f' || n === 'girl' || n === 'phai dep') return 'female';
  return null;
}

function resolveProductGender(product) {
  if (!product) return 'unisex';
  const slot = String(product.viTriMac3D || 'top').toLowerCase();
  const mesh = String(product.maPhoi3D || '');
  const paddedRaw = padUnicodeTokens(`${product.tenSanPham || ''} ${product.loaiSanPham || ''}`);

  if (
    slot === 'full_body' ||
    mesh === 'Full_Dress' ||
    mesh === 'Bottom_Skirt' ||
    paddedRaw.includes(' đầm ') ||
    paddedRaw.includes(' váy ') ||
    paddedRaw.includes(' chân váy ') ||
    paddedRaw.includes(' áo dài ') ||
    paddedRaw.includes(' dress ') ||
    paddedRaw.includes(' skirt ') ||
    paddedRaw.includes(' jumpsuit ')
  ) {
    return 'female';
  }

  const hasExplicitUnisex = paddedRaw.includes(' unisex ');
  const hasExplicitMaleWord = paddedRaw.includes(' nam ') || paddedRaw.includes(' quý ông ') || paddedRaw.includes(' men ') || paddedRaw.includes(' male ');
  const hasExplicitFemaleWord =
    paddedRaw.includes(' nữ ') ||
    paddedRaw.includes(' phái đẹp ') ||
    paddedRaw.includes(' women ') ||
    paddedRaw.includes(' female ') ||
    paddedRaw.includes(' croptop ') ||
    paddedRaw.includes(' crop top ') ||
    paddedRaw.includes(' baby tee ') ||
    paddedRaw.includes(' hai dây ');

  if (hasExplicitUnisex || (hasExplicitMaleWord && hasExplicitFemaleWord)) {
    return 'unisex';
  }
  if (hasExplicitFemaleWord) return 'female';
  if (hasExplicitMaleWord) return 'male';

  const explicit = normalizeConcreteGenderCode(product.gioiTinh);
  if (explicit) return explicit;

  return 'unisex';
}

function formatProductGenderLabelVi(genderCode) {
  if (genderCode === 'male') return 'Nam';
  if (genderCode === 'female') return 'Nữ';
  return 'Unisex';
}

function isProductAllowedForGender(product, avatarGender = bodyState.gender) {
  if (!product) return false;
  const targetGender = avatarGender === 'female' ? 'female' : 'male';
  const slot = String(product.viTriMac3D || 'top').toLowerCase();
  const mesh = String(product.maPhoi3D || '');
  if (targetGender === 'male' && (slot === 'full_body' || mesh === 'Full_Dress' || mesh === 'Bottom_Skirt')) {
    return false;
  }
  const prodGender = resolveProductGender(product);
  return prodGender === 'unisex' || prodGender === targetGender;
}

function syncGenderSlotTabs() {
  const isMale = bodyState.gender !== 'female';
  const hasFullBodyForGender = !isMale || catalog.some(
    (p) => (p.viTriMac3D || 'top') === 'full_body' && isProductAllowedForGender(p, bodyState.gender)
  );
  const fullBodyTab = document.querySelector('[data-out3d-slot="full_body"]');
  if (fullBodyTab) {
    fullBodyTab.classList.toggle('d-none', !hasFullBodyForGender);
  }
  const searchEl = document.getElementById('out3dCatalogSearch');
  if (searchEl) {
    searchEl.placeholder = hasFullBodyForGender ? 'Tìm nhanh áo, quần, đầm...' : 'Tìm nhanh áo, quần...';
  }
  if (!hasFullBodyForGender && activeCatalogSlot === 'full_body') {
    activeCatalogSlot = 'top';
  }
  document.querySelectorAll('[data-out3d-slot]').forEach((btn) => {
    const active = btn.getAttribute('data-out3d-slot') === activeCatalogSlot;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
}

function ensureWornCompatibleWithGender() {
  if (worn.full_body.product && !isProductAllowedForGender(worn.full_body.product, bodyState.gender)) {
    worn.full_body = { product: null, colorName: null, sizeCode: null, fitResult: null };
  }
  if (!worn.full_body.product) {
    if (!worn.top.product || !isProductAllowedForGender(worn.top.product, bodyState.gender)) {
      const nextTop = catalog.find((p) => (p.viTriMac3D || 'top') === 'top' && isProductAllowedForGender(p, bodyState.gender)) || null;
      worn.top = {
        product: nextTop,
        colorName: nextTop?.bienThes?.[0]?.mauSac || null,
        sizeCode: null,
        fitResult: null
      };
    }
    if (!worn.bottom.product || !isProductAllowedForGender(worn.bottom.product, bodyState.gender)) {
      const nextBottom = catalog.find((p) => (p.viTriMac3D || 'top') === 'bottom' && isProductAllowedForGender(p, bodyState.gender)) || null;
      worn.bottom = {
        product: nextBottom,
        colorName: nextBottom?.bienThes?.[0]?.mauSac || null,
        sizeCode: null,
        fitResult: null
      };
    }
  }
  if (advisorSlot === 'full_body' && !worn.full_body.product) {
    advisorSlot = worn.top.product ? 'top' : 'bottom';
  }
}

function mapSlotToVtonCategory(slot) {
  if (slot === 'bottom') return 'lower_body';
  if (slot === 'full_body') return 'dresses';
  return 'upper_body';
}

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isGenericDefaultColorName(name) {
  const n = String(name ?? '').trim().toLowerCase();
  return !n || n === 'mặc định' || n === 'mac dinh' || n === 'tiêu chuẩn' || n === 'tieu chuan' || n === 'default';
}

function formatDisplayColorLabel(rawColor, colorLabel) {
  const lbl = String(colorLabel ?? '').trim();
  if (lbl && !isGenericDefaultColorName(lbl)) return lbl;
  const raw = String(rawColor ?? '').trim();
  if (raw && !isGenericDefaultColorName(raw)) return raw;
  return '';
}

function findMatchingColorName(product, preferredColor) {
  const bts = product?.bienThes || [];
  if (!bts.length) return null;
  if (preferredColor) {
    const target = String(preferredColor).trim().toLowerCase();
    const hit = bts.find((b) => String(b.mauSac || '').trim().toLowerCase() === target);
    if (hit) return hit.mauSac;
  }
  return bts[0].mauSac || null;
}

function findMatchingSizeCode(product, fitResult, preferredSize) {
  if (!preferredSize) return null;
  const target = String(preferredSize).trim().toUpperCase();
  const evalHit = Object.keys(fitResult?.evaluations || {}).find((k) => k.trim().toUpperCase() === target);
  if (evalHit) return evalHit;
  const varHit = (product?.bienThes || []).find((b) => String(b.kichThuoc || '').trim().toUpperCase() === target)?.kichThuoc;
  return varHit || null;
}

function loadProfileFromLocal() {
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveProfileToLocal(payload) {
  try {
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify({ ...payload, savedAt: Date.now() }));
  } catch { /* ignore */ }
}

function applyProfileObject(p) {
  if (!p) return;
  let morphs = bodyState.morphTargets;
  try {
    if (typeof p.morphTargetsJson === 'string' && p.morphTargetsJson) morphs = JSON.parse(p.morphTargetsJson);
    else if (p.morphTargets && typeof p.morphTargets === 'object') morphs = p.morphTargets;
  } catch { /* ignore */ }

  bodyState.gender = p.gioiTinh === 'female' ? 'female' : 'male';
  bodyState.heightCm = Number(p.chieuCaoCm) || 170;
  bodyState.weightKg = Number(p.canNangKg) || 65;
  bodyState.skinHex = p.maMauDaHex || '#E5B89B';
  bodyState.nguonDuLieu = p.nguonDuLieu || 'saved';
  bodyState.morphTargets = morphs;
  bodyState.measurements = {
    heightCm: bodyState.heightCm,
    weightKg: bodyState.weightKg,
    bmi: Number((bodyState.weightKg / Math.pow(bodyState.heightCm / 100, 2)).toFixed(1)),
    shoulderCm: Number(p.rongVaiCm) || 42,
    chestCm: Number(p.vongNgucCm) || 92,
    waistCm: Number(p.vongEoCm) || 76,
    hipCm: Number(p.vongHongCm) || 94
  };
}

function syncSlidersUI() {
  const setVal = (id, v, txtId, suffix = '') => {
    const el = document.getElementById(id);
    if (el) el.value = v;
    const t = document.getElementById(txtId);
    if (t) t.textContent = `${v}${suffix}`;
  };
  setVal('out3dHeight', bodyState.heightCm, 'out3dHeightVal', ' cm');
  setVal('out3dWeight', bodyState.weightKg, 'out3dWeightVal', ' kg');

  const morphMap = [
    ['Fat', 'out3dMorphFat', 'out3dMorphFatVal'],
    ['Thin', 'out3dMorphThin', 'out3dMorphThinVal'],
    ['ShoulderWidth', 'out3dMorphShoulder', 'out3dMorphShoulderVal'],
    ['ChestSize', 'out3dMorphChest', 'out3dMorphChestVal'],
    ['WaistWidth', 'out3dMorphWaist', 'out3dMorphWaistVal'],
    ['HipWidth', 'out3dMorphHip', 'out3dMorphHipVal']
  ];
  for (const [k, sId, tId] of morphMap) {
    const val = Number(bodyState.morphTargets[k] ?? 0).toFixed(2);
    setVal(sId, val, tId, '');
  }

  document.querySelectorAll('[data-out3d-gender]').forEach((btn) => {
    const active = btn.getAttribute('data-out3d-gender') === bodyState.gender;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  const quickMetricsEl = document.getElementById('out3dQuickMetrics');
  if (quickMetricsEl) {
    quickMetricsEl.textContent = `${bodyState.heightCm} cm · ${bodyState.weightKg} kg`;
  }

  const m = bodyState.measurements;
  const metricsEl = document.getElementById('out3dMetricsBox');
  if (metricsEl && m) {
    metricsEl.innerHTML = `
      <div><dt>BMI</dt><dd>${m.bmi}</dd></div>
      <div><dt>Vai</dt><dd>${m.shoulderCm}</dd></div>
      <div><dt>Ngực</dt><dd>${m.chestCm}</dd></div>
      <div><dt>Eo</dt><dd>${m.waistCm}</dd></div>
      <div><dt>Hông</dt><dd>${m.hipCm}</dd></div>
    `;
  }
}

function getVariant(slotObj) {
  const p = slotObj.product;
  if (!p?.bienThes?.length) return null;
  return p.bienThes.find((b) =>
    (!slotObj.colorName || b.mauSac === slotObj.colorName) &&
    (!slotObj.sizeCode || b.kichThuoc.toUpperCase() === slotObj.sizeCode.toUpperCase())
  ) || p.bienThes.find((b) => !slotObj.colorName || b.mauSac === slotObj.colorName) || p.bienThes[0];
}

async function equipSlotOn3D(slot) {
  if (!studio) return;
  const slotObj = worn[slot];
  if (!slotObj?.product) return;
  const p = slotObj.product;
  const v = getVariant(slotObj);
  await studio.equipGarment({
    slot,
    baseMeshCode: p.maPhoi3D || (slot === 'bottom' ? 'Bottom_Jeans' : slot === 'full_body' ? 'Full_Dress' : 'Top_TShirt'),
    colorHex: v?.maMauHex || '#F8FAFC',
    colorName: v?.mauSac || slotObj.colorName || '',
    productName: p.tenSanPham || '',
    productImageUrl: v?.hinhAnh || p.hinhAnh || '',
    textureUrl: v?.anhTextureVaiUrl || null,
    fabricType: p.chatLieuVai3D || 'cotton',
    fitType: p.formDang3D || 'regular',
    materialName: p.chatLieu || '',
    formDang: p.formDang || '',
    kieuCoAo: p.kieuCoAo || '',
    customGlbUrl: p.customGlbUrl || null
  });
}

async function selectProductForSlot(slot, product, opts = null) {
  if (slot === 'full_body') {
    worn.top.product = null;
    worn.bottom.product = null;
  } else {
    worn.full_body.product = null;
  }
  worn[slot] = {
    product,
    colorName: findMatchingColorName(product, opts?.colorName),
    sizeCode: null,
    fitResult: null
  };
  advisorSlot = slot;

  let addedFallbackOther = null;
  if (slot !== 'full_body') {
    const other = slot === 'top' ? 'bottom' : 'top';
    if (!worn[other].product) {
      const fallback = catalog.find((p) => (p.viTriMac3D || 'top') === other && isProductAllowedForGender(p, bodyState.gender));
      if (fallback) {
        worn[other] = { product: fallback, colorName: fallback.bienThes?.[0]?.mauSac || null, sizeCode: null, fitResult: null };
        addedFallbackOther = other;
      }
    }
  }

  if (photoMode) {
    await ensurePhotoForSelection(slot, product);
  }

  recalcAllFits();
  if (opts?.sizeCode) {
    const matchedSize = findMatchingSizeCode(product, worn[slot].fitResult, opts.sizeCode);
    if (matchedSize) {
      worn[slot].sizeCode = matchedSize;
      updateHeatmapIfEnabled();
    }
  }

  renderWornOutfitPanel();
  renderCatalogGrid();
  scheduleAiAdvisor(120);

  await equipSlotOn3D(slot);
  if (addedFallbackOther) {
    await equipSlotOn3D(addedFallbackOther);
  }
}

function recalcAllFits() {
  for (const slot of ['top', 'bottom', 'full_body']) {
    const sObj = worn[slot];
    if (!sObj.product) continue;
    sObj.fitResult = evaluateGarmentSizes(
      bodyState.measurements,
      sObj.product.bangKichCos || [],
      sObj.product.viTriMac3D || slot,
      sObj.product.doCoGianVai ?? 5
    );
    if (!sObj.sizeCode || !sObj.fitResult.evaluations[sObj.sizeCode]) {
      sObj.sizeCode = sObj.fitResult.recommendedSize;
    }
  }
  updateHeatmapIfEnabled();
}

function updateHeatmapIfEnabled() {
  const hmToggle = document.getElementById('out3dHeatmapToggle');
  if (!studio || !hmToggle) return;
  if (!hmToggle.checked) {
    studio.setFitHeatmap(false);
    return;
  }
  const slotMap = {};
  const activeSlots = worn.full_body.product ? ['full_body'] : ['top', 'bottom'];
  for (const s of activeSlots) {
    const sObj = worn[s];
    const ev = sObj.fitResult?.evaluations?.[sObj.sizeCode];
    if (ev) slotMap[s] = ev;
  }
  studio.setFitHeatmap(true, slotMap);
}

const FIT_LABELS = { slim: 'Ôm', regular: 'Vừa', oversize: 'Rộng' };

function activeSlotsNow() {
  return worn.full_body.product ? ['full_body'] : ['top', 'bottom'];
}

function hexToHsl(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0));
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return { h, s, l };
}

function sizeFitPercent() {
  const zoneScore = { PERFECT: 100, SLIM: 84, LOOSE: 74, TOO_TIGHT: 38 };
  const scores = [];
  for (const slot of activeSlotsNow()) {
    const sObj = worn[slot];
    const ev = sObj.fitResult?.evaluations?.[sObj.sizeCode];
    (ev?.zoneDetails || []).forEach((z) => scores.push(zoneScore[z.status] ?? 82));
  }
  if (!scores.length) return null;
  return Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
}

function colorHarmonyPercent() {
  const slots = activeSlotsNow().filter((s) => worn[s].product);
  if (slots.length === 1) return 95;
  const cols = slots.map((s) => hexToHsl(getVariant(worn[s])?.maMauHex)).filter(Boolean);
  if (cols.length < 2) return null;
  const [a, b] = cols;
  const neutral = (c) => c.s < 0.18 || c.l < 0.16 || c.l > 0.9;
  let score;
  if (neutral(a) || neutral(b)) score = 93;
  else {
    let dh = Math.abs(a.h - b.h);
    if (dh > 180) dh = 360 - dh;
    if (dh < 25) score = 90;
    else if (dh > 150) score = 84;
    else if (dh > 100) score = 74;
    else score = 81;
  }
  const dl = Math.abs(a.l - b.l);
  if (dl > 0.25) score += 4;
  if (dl < 0.06 && !(neutral(a) && neutral(b))) score -= 5;
  return Math.max(56, Math.min(99, Math.round(score)));
}

function bodyFlatterPercent() {
  const bmi = Number(bodyState.measurements?.bmi) || 22;
  const forms = activeSlotsNow().map((s) => (worn[s].product?.formDang3D || 'regular').toLowerCase()).filter(Boolean);
  if (!forms.length) return null;
  const table = {
    slim: bmi < 21 ? 94 : bmi < 25 ? 88 : 74,
    regular: bmi < 25 ? 92 : 89,
    oversize: bmi < 21 ? 90 : bmi < 25 ? 87 : 83
  };
  const vals = forms.map((f) => table[f] ?? 88);
  return Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
}

function renderStyleFit() {
  const list = document.getElementById('out3dStyleFit');
  if (!list) return;
  const rows = [
    { label: 'Vừa size của bạn', val: sizeFitPercent() },
    { label: 'Màu sắc hài hòa', val: colorHarmonyPercent() },
    { label: 'Tôn vóc dáng', val: bodyFlatterPercent() }
  ].filter((r) => r.val !== null);

  if (!rows.length) {
    list.innerHTML = '<li class="mx-empty">Chọn trang phục để đối chiếu độ phù hợp.</li>';
    return;
  }
  list.innerHTML = rows.map((r) => {
    const tone = r.val >= 85 ? 'good' : r.val >= 70 ? 'ok' : 'low';
    return `
      <li class="mx-fit-row is-${tone}">
        <span class="mx-fit-check"><i class="fas ${r.val >= 70 ? 'fa-check' : 'fa-exclamation'}" aria-hidden="true"></i></span>
        <span class="mx-fit-label">${r.label}</span>
        <span class="mx-fit-bar" aria-hidden="true"><span style="width:${r.val}%"></span></span>
        <span class="mx-fit-val">${r.val}%</span>
      </li>`;
  }).join('');
}

/* ---------- CHẾ ĐỘ ẢNH NGƯỜI MẪU THẬT (OOTDIFFUSION / ẢNH STUDIO) ---------- */
function photosForGender() {
  return photoLooks.filter((p) => (p.gender || 'female') === bodyState.gender);
}

function excludedWornProduct() {
  return activeSlotsNow().map((s) => worn[s].product).find((p) => p && autoPhoto.exclude.has(p.maSanPham)) || null;
}

function canAutoPhoto() {
  return autoPhoto.on && autoPhoto.genders.includes(bodyState.gender);
}

function photoProductIds() {
  const ids = new Set();
  photosForGender().forEach((p) => [p.topId, p.bottomId, p.fullId].forEach((id) => {
    if (id) ids.add(Number(id));
  }));
  return ids;
}

function findPhotoForWorn() {
  const list = photosForGender();
  if (worn.full_body.product) {
    return list.find((p) => Number(p.fullId) === Number(worn.full_body.product.maSanPham)) || null;
  }
  const t = worn.top.product ? Number(worn.top.product.maSanPham) : null;
  const b = worn.bottom.product ? Number(worn.bottom.product.maSanPham) : null;
  return list.find((p) => !p.fullId && (Number(p.topId) || null) === t && (Number(p.bottomId) || null) === b)
    || list.find((p) => !p.fullId && Number(p.topId) === t && !p.bottomId)
    || list.find((p) => !p.fullId && Number(p.bottomId) === b && !p.topId)
    || null;
}

function catalogById(id) {
  const num = Number(id || 0);
  if (!num) return null;
  const hit = catalog.find((c) => Number(c.maSanPham) === num) || null;
  return (hit && isProductAllowedForGender(hit, bodyState.gender)) ? hit : null;
}

function wearFromCatalog(slot, product) {
  worn[slot] = product
    ? { product, colorName: product.bienThes?.[0]?.mauSac || null, sizeCode: null, fitResult: null }
    : { product: null, colorName: null, sizeCode: null, fitResult: null };
}

async function applyPhotoLook(photo) {
  if (!photo) return;
  if (photo.fullId) {
    const fp = catalogById(photo.fullId);
    if (!fp) return;
    wearFromCatalog('full_body', fp);
    wearFromCatalog('top', null);
    wearFromCatalog('bottom', null);
    await equipSlotOn3D('full_body');
  } else {
    wearFromCatalog('full_body', null);
    const tp = catalogById(photo.topId);
    const bp = catalogById(photo.bottomId);
    if (tp) wearFromCatalog('top', tp);
    if (bp) wearFromCatalog('bottom', bp);
    if (worn.top.product) await equipSlotOn3D('top');
    if (worn.bottom.product) await equipSlotOn3D('bottom');
  }
}

async function ensurePhotoForSelection(slot, product) {
  if (findPhotoForWorn() || canAutoPhoto()) return;
  const key = slot === 'full_body' ? 'fullId' : slot === 'bottom' ? 'bottomId' : 'topId';
  const candidates = photosForGender().filter((p) => Number(p[key]) === Number(product.maSanPham));
  if (!candidates.length || slot === 'full_body') return;
  const otherKey = slot === 'top' ? 'bottomId' : 'topId';
  const otherSlot = slot === 'top' ? 'bottom' : 'top';
  const currentOther = worn[otherSlot].product?.maSanPham;
  const pick = candidates.find((p) => Number(p[otherKey]) === Number(currentOther)) || candidates[0];
  const otherProduct = catalogById(pick[otherKey]);
  if (otherProduct && Number(otherProduct.maSanPham) !== Number(currentOther || 0)) {
    wearFromCatalog(otherSlot, otherProduct);
    await equipSlotOn3D(otherSlot);
  }
}

function showPhotoMessage(title, sub, retry, to3d = true) {
  const stage = document.getElementById('out3dPhotoStage');
  const empty = stage?.querySelector('.mx-photo-empty');
  if (!empty) return;
  const titleEl = empty.querySelector('.mx-photo-empty-title');
  const subEl = empty.querySelector('.mx-photo-empty-sub');
  if (titleEl) titleEl.textContent = title;
  if (subEl) subEl.textContent = sub;
  const btn = empty.querySelector('[data-mx-photo-retry]');
  if (btn) btn.hidden = !retry;
  const b3d = empty.querySelector('[data-mx-photo-to3d]');
  if (b3d) b3d.hidden = !to3d;
  empty.hidden = false;
}

function showBasePlaceholder() {
  const stage = document.getElementById('out3dPhotoStage');
  const base = autoPhoto.bases?.[bodyState.gender];
  if (!stage || !base) return;
  const cur = stage.querySelector(`.mx-photo-img[data-layer="${photoLayer}"]`);
  if (cur && (!cur.getAttribute('src') || shownPhotoUrl === null)) {
    cur.src = base;
    cur.classList.add('is-on');
    const bg = stage.querySelector('.mx-photo-bg');
    if (bg) bg.src = base;
  }
}

function autoVariantIds() {
  return activeSlotsNow()
    .map((s) => (worn[s].product ? getVariant(worn[s])?.maBienThe : 0))
    .filter((id) => Number(id) > 0);
}

function autoKeyNow() {
  return `${bodyState.gender}|${autoVariantIds().sort((a, b) => a - b).join(',')}`;
}

async function requestAutoPhoto() {
  const key = autoKeyNow();
  const variantIds = autoVariantIds();
  if (!variantIds.length || autoInflightKey === key) return;
  autoInflightKey = key;
  const csrfToken = document.querySelector('#out3dTokenWrap input[name="__RequestVerificationToken"], input[name="__RequestVerificationToken"]')?.value || '';
  const headers = { 'Content-Type': 'application/json' };
  if (csrfToken) headers.RequestVerificationToken = csrfToken;
  try {
    const res = await fetch('/api/tryon3d/auto-photo', {
      method: 'POST',
      headers,
      body: JSON.stringify({ gender: bodyState.gender, variantIds, regenerate: pendingRegenKey === key })
    });
    const data = await res.json().catch(() => ({}));
    if (data?.success && data.photo?.image) {
      photoLooks = photoLooks.filter((p) => !(p.gender === data.photo.gender && p.topId === data.photo.topId && p.bottomId === data.photo.bottomId && p.fullId === data.photo.fullId));
      photoLooks.push(data.photo);
      autoFailed.delete(key);
    } else {
      autoFailed.set(key, data?.message || 'Chưa tạo được ảnh người mẫu cho bộ này.');
    }
  } catch {
    autoFailed.set(key, 'Không kết nối được máy chủ tạo ảnh AI.');
  } finally {
    if (autoInflightKey === key) autoInflightKey = null;
    if (pendingRegenKey === key) pendingRegenKey = null;
  }
  if (photoMode && autoKeyNow() === key) showPhotoForWorn();
}

function showPhotoForWorn() {
  const stage = document.getElementById('out3dPhotoStage');
  if (!stage) return;
  const empty = stage.querySelector('.mx-photo-empty');
  const loading = stage.querySelector('.mx-photo-loading');
  const photo = findPhotoForWorn();

  if (!photo) {
    shownPhotoUrl = null;
    const regen = stage.querySelector('[data-mx-photo-regen]');
    if (regen) regen.hidden = true;
    const blocked = canAutoPhoto() ? excludedWornProduct() : null;
    if (blocked) {
      stage.classList.add('is-empty');
      showBasePlaceholder();
      if (loading) loading.hidden = true;
      showPhotoMessage(`"${blocked.tenSanPham}" hiển thị chuẩn hơn trên 3D`, 'Áo khoác nhiều lớp dễ sai phom trên AI miễn phí. Bấm "Xem bằng 3D" hoặc chọn mẫu áo khác.', false, true);
    } else if (canAutoPhoto()) {
      const key = autoKeyNow();
      const failMsg = autoFailed.get(key);
      if (failMsg) {
        stage.classList.add('is-empty');
        showBasePlaceholder();
        if (loading) loading.hidden = true;
        showPhotoMessage(failMsg, 'Bạn có thể thử lại hoặc chuyển về Mô hình 3D để xem ngay.', true, true);
      } else {
        stage.classList.remove('is-empty');
        if (empty) empty.hidden = true;
        if (loading) loading.hidden = false;
        showBasePlaceholder();
        requestAutoPhoto();
      }
    } else {
      stage.classList.add('is-empty');
      showBasePlaceholder();
      if (loading) loading.hidden = true;
      showPhotoMessage('Chưa có ảnh người mẫu thật cho cặp đồ này', 'Chọn món khác có nhãn Ảnh sẵn hoặc xem trên Mô hình 3D.', false, true);
    }
    return;
  }

  if (empty) empty.hidden = true;
  if (loading) loading.hidden = true;
  stage.classList.remove('is-empty');
  const regenBtn = stage.querySelector('[data-mx-photo-regen]');
  if (regenBtn) regenBtn.hidden = !(photo.ai && canAutoPhoto() && !excludedWornProduct());
  if (photo.image === shownPhotoUrl) return;
  shownPhotoUrl = photo.image;

  const pre = new Image();
  pre.onload = () => {
    if (shownPhotoUrl !== photo.image) return;
    const next = photoLayer === 'a' ? 'b' : 'a';
    const nextImg = stage.querySelector(`.mx-photo-img[data-layer="${next}"]`);
    const curImg = stage.querySelector(`.mx-photo-img[data-layer="${photoLayer}"]`);
    const bg = stage.querySelector('.mx-photo-bg');
    const names = activeSlotsNow().map((s) => worn[s].product?.tenSanPham).filter(Boolean).join(' + ');
    if (nextImg) {
      nextImg.src = photo.image;
      nextImg.alt = `Người mẫu mặc ${names}`;
      nextImg.classList.add('is-on');
    }
    if (bg) bg.src = photo.image;
    curImg?.classList.remove('is-on');
    photoLayer = next;
  };
  pre.onerror = () => {
    stage.classList.add('is-empty');
    showPhotoMessage('Không tải được tệp ảnh người mẫu', 'Vui lòng thử lại hoặc chuyển sang Mô hình 3D.', false, true);
  };
  pre.src = photo.image;
}

async function setPhotoMode(on) {
  photoMode = Boolean(on);
  document.querySelectorAll('[data-mx-mode]').forEach((b) => {
    const active = (b.getAttribute('data-mx-mode') === 'photo') === photoMode;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-pressed', String(active));
  });
  document.querySelectorAll('[data-mx-3d-only]').forEach((el) => { el.hidden = photoMode; });
  const stage = document.getElementById('out3dPhotoStage');
  if (stage) stage.hidden = !photoMode;
  const aiBtn = document.getElementById('out3dAiPhotoBtn');
  if (aiBtn) aiBtn.classList.toggle('is-suppressed', photoMode);
  const badge = document.getElementById('out3dBadgeText');
  if (badge) badge.textContent = photoMode ? 'Ảnh thật · Chọn món để mặc thử' : '3D · Kéo để xoay';
  shownPhotoUrl = null;

  if (photoMode && !findPhotoForWorn() && !canAutoPhoto()) {
    const first = photosForGender()[0];
    if (first) await applyPhotoLook(first);
  }
  recalcAllFits();
  renderWornOutfitPanel();
  renderCatalogGrid();
  scheduleAiAdvisor(120);
}

async function loadPhotoLooks() {
  try {
    const res = await fetch('/api/tryon3d/photos', { cache: 'no-store' }).then((r) => r.json());
    const known = new Set(catalog.map((c) => Number(c.maSanPham)));
    photoLooks = (res?.photos || []).filter((p) => p.image && [p.topId, p.bottomId, p.fullId].filter(Boolean).every((id) => known.has(Number(id))));
  } catch {
    photoLooks = [];
  }
  try {
    const st = await fetch('/api/tryon3d/ai-photo/status', { cache: 'no-store' }).then((r) => r.json());
    autoPhoto = {
      on: Boolean(st?.autoPhoto),
      genders: st?.autoGenders || [],
      bases: st?.autoBases || {},
      exclude: new Set((st?.autoExclude || []).map(Number))
    };
    const aiBtn = document.getElementById('out3dAiPhotoBtn');
    if (aiBtn) aiBtn.hidden = !st?.enabled;
  } catch { /* ignore */ }

  const params = new URLSearchParams(window.location.search);
  if (params.get('mode') === 'photo') {
    await setPhotoMode(true);
  } else if (photoMode) {
    showPhotoForWorn();
  }
  renderCatalogGrid();
}

function captureStageSnapshot(maxW = 512) {
  try {
    const src = studio?.renderer?.domElement;
    if (!src || !src.width) return null;
    const scale = Math.min(1, maxW / src.width);
    const c = document.createElement('canvas');
    c.width = Math.round(src.width * scale);
    c.height = Math.round(src.height * scale);
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.82);
  } catch {
    return null;
  }
}

function setAiBody(html) {
  const body = document.getElementById('out3dAiBody');
  if (body) body.innerHTML = html;
}

function closeAiPhoto() {
  aiAbort?.abort();
  aiAbort = null;
  const box = document.getElementById('out3dAiPhoto');
  if (box) box.hidden = true;
  document.getElementById('out3dAiPhotoBtn')?.focus();
}

async function openAiPhoto() {
  const box = document.getElementById('out3dAiPhoto');
  if (!box) return;
  const variantIds = autoVariantIds();
  box.hidden = false;
  box.querySelector('[data-mx-ai-close]')?.focus();

  if (!variantIds.length) {
    setAiBody('<div class="mx-ai-msg"><p>Hãy chọn ít nhất một trang phục trước khi tạo ảnh.</p></div>');
    return;
  }

  setAiBody(`
    <div class="mx-ai-loading">
      <div class="mx-ai-shimmer"></div>
      <p><span class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>Đang tạo ảnh người mẫu mặc bộ này…</p>
      <small>Thường mất khoảng 10–25 giây.</small>
    </div>`);

  aiAbort?.abort();
  aiAbort = new AbortController();
  const csrfToken = document.querySelector('#out3dTokenWrap input[name="__RequestVerificationToken"], input[name="__RequestVerificationToken"]')?.value || '';
  const headers = { 'Content-Type': 'application/json' };
  if (csrfToken) headers.RequestVerificationToken = csrfToken;

  try {
    const res = await fetch('/api/tryon3d/ai-photo', {
      method: 'POST',
      headers,
      signal: aiAbort.signal,
      body: JSON.stringify({
        gender: bodyState.gender,
        variantIds,
        heightCm: Math.round(bodyState.heightCm),
        weightKg: Math.round(bodyState.weightKg),
        snapshot: captureStageSnapshot()
      })
    });
    const data = await res.json().catch(() => ({}));
    if (data?.success && data.imageUrl) {
      const names = activeSlotsNow().map((s) => worn[s].product?.tenSanPham).filter(Boolean).join(' + ');
      setAiBody(`
        <figure class="mx-ai-figure">
          <img src="${escapeHtml(data.imageUrl)}" alt="Ảnh người mẫu mặc ${escapeHtml(names)}" />
          <figcaption>${escapeHtml(names)}</figcaption>
        </figure>
        <div class="mx-ai-actions">
          <a class="mx-ai-action" href="${escapeHtml(data.imageUrl)}" download="anh-phoi-do.png"><i class="fas fa-download" aria-hidden="true"></i> Tải ảnh</a>
          <button type="button" class="mx-ai-action mx-ai-action--primary" data-mx-ai-buy><i class="fas fa-bag-shopping" aria-hidden="true"></i> Mua cả bộ</button>
        </div>
        ${data.cached ? '<p class="mx-ai-hint">Ảnh đã được lưu sẵn nên hiển thị tức thì.</p>' : (typeof data.remaining === 'number' ? `<p class="mx-ai-hint">Còn ${data.remaining} lượt tạo ảnh hôm nay.</p>` : '')}
      `);
      document.querySelector('[data-mx-ai-buy]')?.addEventListener('click', () => {
        closeAiPhoto();
        document.getElementById('out3dBuyAllBtn')?.click();
      });
    } else {
      setAiBody(`
        <div class="mx-ai-msg">
          <i class="fas fa-circle-info" aria-hidden="true"></i>
          <p>${escapeHtml(data?.message || 'Chưa tạo được ảnh AI lúc này.')}</p>
          ${data?.code === 'limit' || data?.code === 'no_key' ? '' : '<button type="button" class="mx-ai-action" data-mx-ai-retry>Thử lại</button>'}
        </div>`);
      document.querySelector('[data-mx-ai-retry]')?.addEventListener('click', openAiPhoto);
    }
  } catch (err) {
    if (err?.name === 'AbortError') return;
    setAiBody(`
      <div class="mx-ai-msg">
        <i class="fas fa-wifi" aria-hidden="true"></i>
        <p>Lỗi kết nối khi tạo ảnh AI.</p>
        <button type="button" class="mx-ai-action" data-mx-ai-retry>Thử lại</button>
      </div>`);
    document.querySelector('[data-mx-ai-retry]')?.addEventListener('click', openAiPhoto);
  }
}

function renderCatalogGrid() {
  const grid = document.getElementById('out3dCatalogGrid');
  if (!grid) return;
  const qNorm = normalizeSearchVi(catalogSearchQuery);
  const readyPhotoIds = photoProductIds();

  let filtered = catalog.filter((p) => {
    if ((p.viTriMac3D || 'top') !== activeCatalogSlot) return false;
    if (!isProductAllowedForGender(p, bodyState.gender)) return false;
    if (photoMode && !canAutoPhoto() && readyPhotoIds.size > 0 && !readyPhotoIds.has(Number(p.maSanPham))) {
      return false;
    }
    if (!qNorm) return true;
    return normalizeSearchVi(`${p.tenSanPham} ${p.loaiSanPham || ''}`).includes(qNorm);
  });

  if (catalogSort === 'price-asc') {
    filtered = [...filtered].sort((a, b) => Number(a.gia) - Number(b.gia));
  } else if (catalogSort === 'price-desc') {
    filtered = [...filtered].sort((a, b) => Number(b.gia) - Number(a.gia));
  }

  const countEl = document.getElementById('out3dCatalogCount');
  if (countEl) countEl.textContent = `${filtered.length} sản phẩm`;

  if (filtered.length === 0) {
    const genderText = bodyState.gender === 'female' ? 'Nữ' : 'Nam';
    grid.innerHTML = `<p class="mx-empty">${qNorm ? 'Không tìm thấy sản phẩm phù hợp.' : (photoMode ? 'Chưa có ảnh thật cho nhóm này. Chuyển sang Mô hình 3D để thử mọi món.' : `Chưa có sản phẩm ${genderText} hoặc Unisex trong mục này.`)}</p>`;
    return;
  }

  grid.innerHTML = '';
  filtered.forEach((p) => {
    const isWearing = worn[activeCatalogSlot]?.product?.maSanPham === p.maSanPham;
    const fitText = FIT_LABELS[(p.formDang3D || 'regular').toLowerCase()] || 'Vừa';
    const genderLabel = formatProductGenderLabelVi(resolveProductGender(p));
    const hasSavedPhoto = readyPhotoIds.has(Number(p.maSanPham));
    const colorDots = [];
    const seen = new Set();
    for (const b of (p.bienThes || [])) {
      if (b.maMauHex && !seen.has(b.maMauHex) && colorDots.length < 4) {
        seen.add(b.maMauHex);
        colorDots.push(b.maMauHex);
      }
    }

    const card = document.createElement('button');
    card.type = 'button';
    card.className = `mx-card${isWearing ? ' is-selected' : ''}`;
    card.setAttribute('aria-pressed', String(isWearing));
    card.setAttribute('aria-label', `Mặc thử ${p.tenSanPham}`);
    card.innerHTML = `
      <span class="mx-card-media">
        <img src="${escapeHtml(p.hinhAnh || '/images/no-image.png')}" alt="${escapeHtml(p.tenSanPham)}" loading="lazy" decoding="async" onerror="this.src='/images/no-image.png'" />
        ${isWearing ? '<span class="mx-card-badge"><i class="fas fa-check" aria-hidden="true"></i> Đang mặc</span>' : ''}
        ${hasSavedPhoto ? '<span class="mx-card-photo-tag">Ảnh sẵn</span>' : ''}
      </span>
      <span class="mx-card-body">
        <span class="mx-card-name">${escapeHtml(p.tenSanPham)}</span>
        <span class="mx-card-foot">
          <span class="mx-card-price">${Number(p.gia).toLocaleString('vi-VN')} ₫</span>
          <span class="mx-card-dots">${colorDots.map((c) => `<span style="background:${escapeHtml(c)}"></span>`).join('')}</span>
        </span>
        <span class="mx-card-fit">${escapeHtml(genderLabel)} · Phom ${fitText.toLowerCase()}</span>
      </span>
    `;
    card.onclick = () => selectProductForSlot(activeCatalogSlot, p);
    grid.appendChild(card);
  });
}

function renderWornOutfitPanel() {
  const wrap = document.getElementById('out3dWornList');
  const totalEl = document.getElementById('out3dTotalPrice');
  if (!wrap) return;

  const activeSlots = activeSlotsNow();
  const slotLabels = { top: 'Áo', bottom: 'Quần', full_body: 'Đầm / bộ' };
  wrap.innerHTML = '';
  let total = 0;
  let count = 0;

  activeSlots.forEach((slot) => {
    const sObj = worn[slot];
    if (!sObj.product) return;
    count += 1;
    const p = sObj.product;
    const variant = getVariant(sObj);
    const price = Number(variant?.gia || p.gia || 0);
    total += price;

    const uniqueColors = [];
    const seenC = new Set();
    for (const bt of (p.bienThes || [])) {
      if (!seenC.has(bt.mauSac)) { seenC.add(bt.mauSac); uniqueColors.push(bt); }
    }

    const ev = sObj.fitResult?.evaluations?.[sObj.sizeCode];
    const rec = sObj.fitResult?.recommendedSize || 'M';
    const sizeKeys = Object.keys(sObj.fitResult?.evaluations || {});
    const hideGenericSingleColor = uniqueColors.length <= 1 && isGenericDefaultColorName(uniqueColors[0]?.mauSac);

    const item = document.createElement('div');
    item.className = 'mx-worn-card';
    item.innerHTML = `
      <div class="mx-worn-top">
        <img src="${escapeHtml(variant?.hinhAnh || p.hinhAnh || '/images/no-image.png')}" alt="${escapeHtml(p.tenSanPham)}" class="mx-look-thumb" onerror="this.src='/images/no-image.png'" />
        <div class="mx-look-info">
          <div class="mx-worn-slot-bar">
            <span class="mx-look-slot">${slotLabels[slot]}</span>
            <button type="button" class="mx-worn-cam" data-worn-cam-slot="${slot}" title="Thử ${escapeHtml(p.tenSanPham)} qua Camera trực tiếp">
              <i class="fas fa-video" aria-hidden="true"></i>
              <span>Camera</span>
            </button>
          </div>
          <a class="mx-look-name" href="/SanPham/Details/${Number(p.maSanPham) || 0}" title="${escapeHtml(p.tenSanPham)}">${escapeHtml(p.tenSanPham)}</a>
          <div class="mx-worn-price-row">
            <span class="mx-look-price">${price.toLocaleString('vi-VN')} ₫</span>
            <span class="mx-rec-hint">Gợi ý size ${escapeHtml(rec)}</span>
          </div>
        </div>
      </div>
      <div class="mx-chip-row${hideGenericSingleColor ? ' d-none' : ''}" data-color-row="${slot}"></div>
      <div class="mx-chip-row" data-size-row="${slot}"></div>
      <div class="mx-zone-row">
        ${(ev?.zoneDetails || []).map((z) => `<span class="mx-zone" style="background:${z.bg || '#F5F1EA'};color:${z.textColor || '#181614'};"><span class="mx-dot" style="background:${z.color};"></span>${escapeHtml(z.label)}: ${escapeHtml(z.badge)}</span>`).join('')}
      </div>
    `;

    const camBtn = item.querySelector(`[data-worn-cam-slot="${slot}"]`);
    if (camBtn) {
      camBtn.onclick = () => openActiveGarmentInLiveCamera(slot);
    }

    const colorRow = item.querySelector(`[data-color-row="${slot}"]`);
    if (!hideGenericSingleColor && colorRow) {
      uniqueColors.forEach((c) => {
        const cb = document.createElement('button');
        cb.type = 'button';
        const active = c.mauSac === sObj.colorName;
        const colorText = formatDisplayColorLabel(c.mauSac, '') || 'Màu gốc';
        cb.className = `mx-chip${active ? ' is-active' : ''}`;
        cb.setAttribute('aria-pressed', String(active));
        cb.innerHTML = `<span class="mx-swatch" style="background:${escapeHtml(c.maMauHex || '#CBD5E1')};"></span>${escapeHtml(colorText)}`;
        cb.onclick = async () => {
          sObj.colorName = c.mauSac;
          advisorSlot = slot;
          await equipSlotOn3D(slot);
          renderWornOutfitPanel();
          scheduleAiAdvisor(160);
        };
        colorRow.appendChild(cb);
      });
    }

    const sizeRow = item.querySelector(`[data-size-row="${slot}"]`);
    sizeKeys.forEach((sz) => {
      const sev = sObj.fitResult.evaluations[sz];
      const active = sz === sObj.sizeCode;
      const sb = document.createElement('button');
      sb.type = 'button';
      sb.className = `mx-chip mx-chip--size${active ? ' is-active' : ''}${sz === rec ? ' is-rec' : ''}`;
      sb.setAttribute('aria-pressed', String(active));
      sb.innerHTML = `${escapeHtml(sz)}<span class="mx-dot" style="background:${sev.overallColor};"></span>`;
      sb.onclick = () => {
        sObj.sizeCode = sz;
        advisorSlot = slot;
        updateHeatmapIfEnabled();
        renderWornOutfitPanel();
        scheduleAiAdvisor(140);
      };
      sizeRow.appendChild(sb);
    });

    wrap.appendChild(item);
  });

  if (count === 0) {
    wrap.innerHTML = '<p class="mx-empty">Chọn một trang phục bên trái để bắt đầu phối đồ.</p>';
  }

  if (totalEl) totalEl.textContent = `${total.toLocaleString('vi-VN')} ₫`;
  renderStyleFit();
  renderAiSlotSwitcher();
  if (photoMode) showPhotoForWorn();
}

function openActiveGarmentInLiveCamera(preferredSlot = null) {
  let slot = preferredSlot && worn[preferredSlot]?.product
    ? preferredSlot
    : resolveActiveAdvisorSlot();
  if (!slot || !worn[slot]?.product) {
    slot = ['full_body', 'top', 'bottom'].find((s) => Boolean(worn[s]?.product)) || null;
  }
  const slotObj = slot ? worn[slot] : null;
  const product = slotObj?.product || catalog[0] || null;
  if (!product) {
    if (typeof showCartToast === 'function') {
      showCartToast('Hãy chọn một trang phục trước khi mở Camera thử đồ.', false);
    }
    return;
  }

  const variant = slotObj ? getVariant(slotObj) : (product.bienThes?.[0] || null);
  const priceNum = Number(variant?.gia || product.gia || 0);
  const priceText = priceNum > 0 ? `${priceNum.toLocaleString('vi-VN')} ₫` : '';
  const imageUrl = variant?.hinhAnh || product.hinhAnh || '/images/no-image.png';
  const category = mapSlotToVtonCategory(slot || product.viTriMac3D || 'top');

  if (typeof window.setVton3DProductId === 'function') {
    window.setVton3DProductId(Number(product.maSanPham) || 0, {
      colorName: slotObj?.colorName || variant?.mauSac || null,
      sizeCode: slotObj?.sizeCode || variant?.kichThuoc || null
    });
  }

  if (typeof window.openVtonModal === 'function') {
    window.openVtonModal({
      id: Number(product.maSanPham) || 0,
      name: product.tenSanPham || 'Trang phục đang chọn',
      price: priceText,
      imageUrl,
      category
    });
    window.setTimeout(() => {
      document.getElementById('tab-2d-btn')?.click();
    }, 40);
  } else if (typeof window.open3DTryOnModal === 'function') {
    window.open3DTryOnModal(Number(product.maSanPham) || 1, '2d');
  }
}

window.openOutfit3dLiveCamera = openActiveGarmentInLiveCamera;

window.equipLookOn3DStudio = async function ({ topId = 0, bottomId = 0 } = {}) {
  const ensureInCatalog = async (pid) => {
    const numId = Number(pid || 0);
    if (numId <= 0) return null;
    let found = catalog.find((c) => Number(c.maSanPham) === numId);
    if (!found) {
      try {
        const res = await fetch(`/api/tryon3d/product/${numId}`).then((r) => r.json());
        if (res?.success && res.product && res.product.choPhepThu3D !== false) {
          found = res.product;
          catalog = [found, ...catalog.filter((c) => c.maSanPham !== found.maSanPham)];
        }
      } catch { /* ignore */ }
    }
    return found || null;
  };

  const [topProd, bottomProd] = await Promise.all([
    ensureInCatalog(topId),
    ensureInCatalog(bottomId)
  ]);

  const topGender = topProd ? resolveProductGender(topProd) : 'unisex';
  const bottomGender = bottomProd ? resolveProductGender(bottomProd) : 'unisex';
  const desiredGender = topGender !== 'unisex' ? topGender : (bottomGender !== 'unisex' ? bottomGender : null);
  if (desiredGender && desiredGender !== bodyState.gender) {
    bodyState.gender = desiredGender;
    ensureWornCompatibleWithGender();
    syncGenderSlotTabs();
    syncSlidersUI();
    await studio?.loadAvatar(bodyState.gender, { skipDefaultOutfit: true });
    studio?.applyBodyProfile({
      heightCm: bodyState.heightCm,
      morphTargets: bodyState.morphTargets,
      skinHex: bodyState.skinHex
    });
  }

  if (topProd && isProductAllowedForGender(topProd, bodyState.gender)) {
    await selectProductForSlot('top', topProd);
  }
  if (bottomProd && isProductAllowedForGender(bottomProd, bodyState.gender)) {
    await selectProductForSlot('bottom', bottomProd);
  }
  if (topProd) {
    advisorSlot = 'top';
    renderAiSlotSwitcher();
    scheduleAiAdvisor(80);
  }
};

function resolveActiveAdvisorSlot() {
  if (worn.full_body.product) {
    advisorSlot = 'full_body';
    return 'full_body';
  }
  if (worn[advisorSlot]?.product) return advisorSlot;
  if (worn.top.product) {
    advisorSlot = 'top';
    return 'top';
  }
  if (worn.bottom.product) {
    advisorSlot = 'bottom';
    return 'bottom';
  }
  return null;
}

function renderAiSlotSwitcher() {
  const switchEl = document.getElementById('out3dAiSlotSwitch');
  if (switchEl) {
    switchEl.classList.add('d-none');
    switchEl.innerHTML = '';
  }
}

function cleanShortColorName(rawColor, colorLabel) {
  const base = formatDisplayColorLabel(rawColor, colorLabel);
  return base.replace(/^màu\s+/i, '').trim();
}

function scoreToVerdictInfo(score, rawVerdict = '', rawLabel = '', isSuitableHint = null) {
  const s = Math.max(0, Math.min(100, Math.round(Number(score) || 78)));
  const suitable = isSuitableHint !== null ? Boolean(isSuitableHint) : s >= 70;
  const rv = String(rawVerdict || (suitable ? 'suitable' : s >= 55 ? 'caution' : 'not_suitable')).toLowerCase();
  if (rv === 'suitable' || rv === 'good' || rv === 'match') {
    return { score: s, mod: 'suitable', label: String(rawLabel || 'Rất phù hợp').trim() };
  }
  if (rv === 'caution' || rv === 'warning' || rv === 'moderate') {
    return { score: s, mod: 'caution', label: String(rawLabel || 'Khá phù hợp').trim() };
  }
  return { score: s, mod: 'unsuitable', label: String(rawLabel || 'Chưa phù hợp').trim() };
}

function buildLocalFallbackEvaluation(slot, slotObj) {
  const p = slotObj?.product;
  const rec = slotObj?.fitResult?.recommendedSize || 'M';
  const cur = slotObj?.sizeCode || rec;
  const ev = slotObj?.fitResult?.evaluations?.[cur];
  const rawScore = Number(ev?.score ?? 88);
  const mappedScore = Math.max(48, Math.min(94, Math.round(78 + (rawScore - 85) * 0.55)));
  return {
    maSanPham: p?.maSanPham || 0,
    tenSanPham: p?.tenSanPham || '',
    slot,
    score: mappedScore,
    isSuitable: mappedScore >= 70,
    verdict: mappedScore >= 78 ? 'suitable' : (mappedScore >= 58 ? 'caution' : 'not_suitable'),
    recommendedSize: rec,
    reasons: [],
    alternatives: []
  };
}

async function fetchSingleSlotEvaluation(slot, signal, csrfToken) {
  const slotObj = worn[slot];
  const product = slotObj?.product;
  if (!product?.maSanPham) return null;

  const m = bodyState.measurements || {};
  const variant = getVariant(slotObj);
  const selectedColor = slotObj.colorName || variant?.mauSac || '';
  const selectedSize = slotObj.sizeCode || variant?.kichThuoc || '';
  const topId = Number(worn.top.product?.maSanPham || 0);
  const bottomId = Number(worn.bottom.product?.maSanPham || 0);

  const payload = {
    maSanPham: Number(product.maSanPham),
    mauSac: selectedColor,
    kichCo: selectedSize,
    slot,
    topProductId: topId > 0 ? topId : null,
    bottomProductId: bottomId > 0 ? bottomId : null,
    pairedProductId: slot === 'top' ? (bottomId > 0 ? bottomId : null) : (slot === 'bottom' ? (topId > 0 ? topId : null) : null),
    liveBody: {
      gioiTinh: bodyState.gender || 'male',
      chieuCaoCm: Number(bodyState.heightCm) || 170,
      canNangKg: Number(bodyState.weightKg) || 65,
      rongVaiCm: Number(m.shoulderCm) || 42,
      vongNgucCm: Number(m.chestCm) || 92,
      vongEoCm: Number(m.waistCm) || 76,
      vongHongCm: Number(m.hipCm) || 94,
      maMauDaHex: bodyState.skinHex || '#E5B89B'
    }
  };

  const headers = { 'Content-Type': 'application/json' };
  if (csrfToken) headers.RequestVerificationToken = csrfToken;

  const res = await fetch('/api/tryon3d/ai-advisor', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const evaluation = data?.evaluation || data?.result || data;
  if (!evaluation || data?.success === false) {
    throw new Error(data?.message || 'Chưa nhận được kết quả phân tích.');
  }
  return evaluation;
}

function scheduleAiAdvisor(delayMs = 180) {
  if (advisorDebounceTimer) clearTimeout(advisorDebounceTimer);
  advisorDebounceTimer = window.setTimeout(() => {
    advisorDebounceTimer = 0;
    requestAiAdvisor();
  }, delayMs);
}

async function requestAiAdvisor() {
  const bodyEl = document.getElementById('out3dAiAdvisorBody');
  if (!bodyEl) return;

  renderAiSlotSwitcher();
  const activeSlots = worn.full_body.product?.maSanPham
    ? ['full_body']
    : ['top', 'bottom'].filter((s) => Boolean(worn[s]?.product?.maSanPham));

  if (activeSlots.length === 0) {
    if (advisorAbortCtrl) {
      advisorAbortCtrl.abort();
      advisorAbortCtrl = null;
    }
    bodyEl.classList.remove('is-loading');
    bodyEl.innerHTML = '<p class="fs3d-empty">Chọn áo và quần để xem đánh giá & gợi ý phối đồ.</p>';
    return;
  }

  if (advisorAbortCtrl) advisorAbortCtrl.abort();
  const ctrl = new AbortController();
  advisorAbortCtrl = ctrl;

  if (!advisorHasRenderedOnce) {
    bodyEl.innerHTML = `
      <div class="fs3d-ai-loading">
        <span class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></span>
        <span>Đang đánh giá bộ phối theo số đo...</span>
      </div>
    `;
  } else {
    bodyEl.classList.add('is-loading');
  }

  try {
    const csrfToken = document.querySelector('#out3dTokenWrap input[name="__RequestVerificationToken"], input[name="__RequestVerificationToken"]')?.value || '';
    const settled = await Promise.allSettled(
      activeSlots.map((s) => fetchSingleSlotEvaluation(s, ctrl.signal, csrfToken))
    );
    if (ctrl.signal.aborted) return;

    const evalEntries = activeSlots.map((s, idx) => ({
      slot: s,
      slotObj: worn[s],
      evaluation: (settled[idx].status === 'fulfilled' && settled[idx].value)
        ? settled[idx].value
        : buildLocalFallbackEvaluation(s, worn[s])
    }));

    advisorHasRenderedOnce = true;
    bodyEl.classList.remove('is-loading');
    renderUnifiedOutfitAiResult(bodyEl, evalEntries);
  } catch (err) {
    if (err?.name === 'AbortError') return;
    bodyEl.classList.remove('is-loading');
    const fallbackEntries = activeSlots.map((s) => ({
      slot: s,
      slotObj: worn[s],
      evaluation: buildLocalFallbackEvaluation(s, worn[s])
    }));
    renderUnifiedOutfitAiResult(bodyEl, fallbackEntries);
  }
}

function buildConciseWornLine(slot, slotObj, rawEval) {
  const product = slotObj?.product;
  const m = bodyState.measurements || {};
  const recSizeRaw = String(rawEval?.recommendedSize ?? rawEval?.RecommendedSize ?? slotObj?.fitResult?.recommendedSize ?? '').trim();
  const matchedRecSize = findMatchingSizeCode(product, slotObj?.fitResult, recSizeRaw) || slotObj?.fitResult?.recommendedSize || '';
  const currentSize = String(slotObj?.sizeCode || '').trim();
  const showQuickSize = Boolean(matchedRecSize && currentSize && matchedRecSize.toUpperCase() !== currentSize.toUpperCase());

  const rawReasons = Array.isArray(rawEval?.reasons ?? rawEval?.Reasons) ? (rawEval.reasons ?? rawEval.Reasons) : [];
  const hasGenderIssue = rawReasons.some((r) => /giới tính/i.test(String(r?.title ?? r?.Title ?? '')));
  const hasStockIssue = rawReasons.some((r) => String(r?.type ?? r?.Type ?? '').toLowerCase() === 'issue' && /hết hàng|hết kho/i.test(String(r?.title ?? r?.Title ?? '')));
  const colorReason = rawReasons.find((r) => /màu|sắc|tông da/i.test(String(r?.title ?? r?.Title ?? '')));

  let sizeNote = '';
  if (hasGenderIssue) {
    sizeNote = 'Phom lệch giới tính mẫu 3D';
  } else if (hasStockIssue) {
    sizeNote = 'Size phù hợp tạm hết kho';
  } else if (showQuickSize) {
    const curZones = slotObj?.fitResult?.evaluations?.[currentSize]?.zoneDetails || [];
    const isTight = curZones.some((z) => z.status === 'TOO_TIGHT' || z.status === 'SLIM');
    sizeNote = isTight
      ? `Size ${currentSize} hơi ôm, nên đổi ${matchedRecSize}`
      : `Size ${currentSize} hơi dư, nên đổi ${matchedRecSize}`;
  } else {
    const sz = currentSize || matchedRecSize || 'M';
    if (slot === 'bottom') {
      sizeNote = `Size ${sz} vừa eo ${Math.round(m.waistCm || 76)}cm, hông ${Math.round(m.hipCm || 94)}cm`;
    } else if (slot === 'full_body') {
      sizeNote = `Size ${sz} vừa ngực ${Math.round(m.chestCm || 88)}cm, eo ${Math.round(m.waistCm || 68)}cm`;
    } else {
      sizeNote = `Size ${sz} vừa vai ${Math.round(m.shoulderCm || 42)}cm, ngực ${Math.round(m.chestCm || 92)}cm`;
    }
  }

  const cleanCol = cleanShortColorName(slotObj?.colorName, rawEval?.selectedColorLabel ?? rawEval?.SelectedColorLabel);
  let harmonyNote = '';
  if (colorReason) {
    const rt = String(colorReason.type ?? colorReason.Type ?? '').toLowerCase();
    if (rt === 'warning' || rt === 'issue') {
      harmonyNote = cleanCol ? `Màu ${cleanCol} ít nổi trên da` : 'Màu ít tương phản da';
    } else {
      harmonyNote = cleanCol ? `Màu ${cleanCol} tôn da` : 'Tôn tông da';
    }
  } else {
    harmonyNote = `Hợp dáng ${Math.round(bodyState.heightCm || 170)}cm`;
  }

  return {
    text: [sizeNote, harmonyNote].filter(Boolean).join(' · '),
    showQuickSize,
    matchedRecSize,
    currentSize,
    cleanCol
  };
}

function buildConciseAltWhy(catProd, targetSlot) {
  const m = bodyState.measurements || {};
  const fitCode = String(catProd?.formDang3D || 'regular').toLowerCase();
  const hCm = Math.round(bodyState.heightCm || 170);
  if (targetSlot === 'bottom') {
    if (catProd?.maPhoi3D === 'Bottom_Skirt') return `Tôn dáng chân · Vừa eo ${Math.round(m.waistCm || 68)}cm`;
    if (catProd?.maPhoi3D === 'Bottom_Shorts') return `Năng động · Vừa eo ${Math.round(m.waistCm || 76)}cm`;
    if (fitCode === 'oversize') return `Ống rộng tôn chân · Vừa eo ${Math.round(m.waistCm || 76)}cm`;
    if (fitCode === 'slim') return `Ôm gọn tôn dáng · Vừa eo ${Math.round(m.waistCm || 76)}cm`;
    return `Đứng phom · Vừa eo ${Math.round(m.waistCm || 76)}cm, dễ phối áo`;
  }
  if (fitCode === 'oversize') return `Phom rộng thoải mái · Hợp dáng ${hCm}cm`;
  if (fitCode === 'slim') return `Phom ôm gọn · Vừa ngực ${Math.round(m.chestCm || 92)}cm`;
  return `Phom vừa cân đối · Vừa vai ${Math.round(m.shoulderCm || 42)}cm`;
}

function collectBalancedOutfitSuggestions(evalEntries) {
  const excludedIds = new Set(
    [worn.top.product?.maSanPham, worn.bottom.product?.maSanPham, worn.full_body.product?.maSanPham]
      .map((id) => Number(id || 0))
      .filter((id) => id > 0)
  );

  const bySlot = { top: [], bottom: [] };

  for (const entry of evalEntries) {
    const rawAlts = Array.isArray(entry.evaluation?.alternatives ?? entry.evaluation?.Alternatives)
      ? (entry.evaluation.alternatives ?? entry.evaluation.Alternatives)
      : [];
    for (const alt of rawAlts) {
      const altId = Number(alt.maSanPham ?? alt.MaSanPham ?? 0);
      if (altId <= 0 || excludedIds.has(altId)) continue;
      const catProd = catalog.find((c) => Number(c.maSanPham) === altId);
      if (!catProd || !isProductAllowedForGender(catProd, bodyState.gender)) continue;
      const targetSlot = catProd.viTriMac3D || 'top';
      if (targetSlot !== 'top' && targetSlot !== 'bottom') continue;
      if (bySlot[targetSlot].length >= 2) continue;

      excludedIds.add(altId);
      const recSize = String(alt.recommendedSize ?? alt.RecommendedSize ?? '').trim()
        || evaluateGarmentSizes(bodyState.measurements, catProd.bangKichCos || [], targetSlot, catProd.doCoGianVai ?? 5).recommendedSize
        || 'M';
      const recColorRaw = String(alt.recommendedColor ?? alt.RecommendedColor ?? catProd.bienThes?.[0]?.mauSac ?? '').trim();
      const displayColor = cleanShortColorName(recColorRaw, alt.recommendedColorLabel ?? alt.RecommendedColorLabel);
      const matchScore = Math.max(78, Math.min(98, Math.round(Number(alt.matchScore ?? alt.MatchScore ?? alt.score ?? 90))));

      bySlot[targetSlot].push({
        id: altId,
        slot: targetSlot,
        name: catProd.tenSanPham || String(alt.tenSanPham ?? alt.TenSanPham ?? 'Sản phẩm gợi ý').trim(),
        price: Number(alt.gia ?? alt.Gia ?? catProd.gia ?? 0),
        img: String(alt.hinhAnh ?? alt.HinhAnh ?? catProd.hinhAnh ?? '/images/no-image.png').trim() || '/images/no-image.png',
        recSize,
        recColorRaw,
        displayColor,
        matchScore,
        shortWhy: buildConciseAltWhy(catProd, targetSlot)
      });
    }
  }

  for (const targetSlot of ['top', 'bottom']) {
    if (bySlot[targetSlot].length >= 2) continue;
    const candidates = [];
    for (const p of catalog) {
      const pid = Number(p.maSanPham || 0);
      if (pid <= 0 || excludedIds.has(pid)) continue;
      if ((p.viTriMac3D || 'top') !== targetSlot) continue;
      if (!isProductAllowedForGender(p, bodyState.gender)) continue;
      const bts = p.bienThes || [];
      if (bts.length > 0 && bts.every((b) => typeof b.tonKho === 'number' && b.tonKho <= 0)) continue;

      const fitRes = evaluateGarmentSizes(bodyState.measurements, p.bangKichCos || [], targetSlot, p.doCoGianVai ?? 5);
      const recSize = fitRes.recommendedSize || 'M';
      const rawFit = Number(fitRes.evaluations?.[recSize]?.score ?? 90);
      if (rawFit < 75) continue;
      const pickedVar = bts.find((b) => (typeof b.tonKho !== 'number' || b.tonKho > 0) && String(b.kichThuoc || '').toUpperCase() === recSize.toUpperCase())
        || bts.find((b) => typeof b.tonKho !== 'number' || b.tonKho > 0)
        || bts[0]
        || null;
      candidates.push({ p, recSize, rawFit, pickedVar });
    }

    candidates.sort((a, b) => b.rawFit - a.rawFit);
    for (const cand of candidates) {
      if (bySlot[targetSlot].length >= 2) break;
      const pid = Number(cand.p.maSanPham);
      excludedIds.add(pid);
      const recColorRaw = String(cand.pickedVar?.mauSac || '').trim();
      const displayColor = cleanShortColorName(recColorRaw, '');
      const matchScore = Math.min(95, Math.max(82, Math.round(82 + Math.max(0, cand.rawFit - 85) * 0.52)));
      bySlot[targetSlot].push({
        id: pid,
        slot: targetSlot,
        name: cand.p.tenSanPham,
        price: Number(cand.pickedVar?.gia || cand.p.gia || 0),
        img: String(cand.pickedVar?.hinhAnh || cand.p.hinhAnh || '/images/no-image.png').trim() || '/images/no-image.png',
        recSize: cand.recSize,
        recColorRaw,
        displayColor,
        matchScore,
        shortWhy: buildConciseAltWhy(cand.p, targetSlot)
      });
    }
  }

  return [...bySlot.top.slice(0, 2), ...bySlot.bottom.slice(0, 2)];
}

function renderUnifiedOutfitAiResult(bodyEl, evalEntries) {
  if (!evalEntries.length) return;

  const primaryEval = evalEntries[0]?.evaluation || {};
  const ps = primaryEval.profileSummary || primaryEval.ProfileSummary || {};
  const profileSource = String(ps.profileSource ?? ps.ProfileSource ?? ps.source ?? 'live_session');
  const isAuthenticated = Boolean(
    ps.isAuthenticated ?? ps.IsAuthenticated ?? ps.daDangNhap ?? (profileSource === 'database_account')
  );
  const customerName = String(ps.customerName ?? ps.CustomerName ?? ps.hoTen ?? ps.fullName ?? '').trim();
  const genderLabel = bodyState.gender === 'female' ? 'Nữ' : 'Nam';
  const heightCm = Math.round(Number(ps.heightCm ?? ps.HeightCm ?? bodyState.heightCm) || bodyState.heightCm);
  const weightKg = Math.round(Number(ps.weightKg ?? ps.WeightKg ?? bodyState.weightKg) || bodyState.weightKg);

  const slotCards = evalEntries.map((entry) => {
    const ev = entry.evaluation || {};
    const vInfo = scoreToVerdictInfo(
      ev.score ?? ev.Score ?? ev.matchScore ?? 85,
      ev.verdict ?? ev.Verdict,
      ev.verdictLabel ?? ev.VerdictLabel,
      ev.isSuitable ?? ev.IsSuitable
    );
    const line = buildConciseWornLine(entry.slot, entry.slotObj, ev);
    return {
      slot: entry.slot,
      slotLabel: entry.slot === 'bottom' ? 'Quần' : (entry.slot === 'full_body' ? 'Đầm / bộ' : 'Áo'),
      product: entry.slotObj.product,
      vInfo,
      line
    };
  });

  const avgScore = Math.round(slotCards.reduce((acc, c) => acc + c.vInfo.score, 0) / slotCards.length);
  const hasUnsuitable = slotCards.some((c) => c.vInfo.mod === 'unsuitable');
  const hasCaution = slotCards.some((c) => c.vInfo.mod === 'caution');
  const overallMod = hasUnsuitable ? 'unsuitable' : (hasCaution || avgScore < 78 ? 'caution' : 'suitable');
  const overallLabel = overallMod === 'suitable' ? 'Rất phù hợp' : (overallMod === 'caution' ? 'Khá phù hợp' : 'Cần đổi món');

  const headerBadgeEl = document.getElementById('out3dAiHeaderBadge');
  if (headerBadgeEl) {
    headerBadgeEl.innerHTML = `
      <span class="fs3d-ai-verdict-pill fs3d-ai-verdict-pill--${overallMod}">
        <span class="fs3d-ai-verdict-dot" aria-hidden="true"></span>
        <span>Cả bộ: ${escapeHtml(overallLabel)} · ${avgScore}/100</span>
      </span>
    `;
  }

  const headerMetaEl = document.getElementById('out3dAiHeaderMeta');
  if (headerMetaEl) {
    const returnUrl = encodeURIComponent(window.location.pathname + window.location.search);
    const authAction = !isAuthenticated
      ? `<a href="/Auth/Login?returnUrl=${returnUrl}" class="fs3d-ai-inline-link">Đăng nhập</a><span aria-hidden="true"> · </span>`
      : '';
    headerMetaEl.innerHTML = `
      <span>Hồ sơ: <strong>${escapeHtml(customerName || 'Khách')}</strong> · ${escapeHtml(genderLabel)} · ${heightCm}cm/${weightKg}kg</span>
      <span aria-hidden="true">·</span>
      <span>${authAction}<button type="button" class="fs3d-ai-inline-link" data-ai-trigger-save="1">Lưu số đo</button></span>
    `;
  }

  const suggestions = collectBalancedOutfitSuggestions(evalEntries);

  bodyEl.innerHTML = `
    <div class="fs3d-ai-worn-grid${slotCards.length === 1 ? ' is-single' : ''}">
      ${slotCards.map((c) => {
        const metaParts = [c.line.cleanCol, c.line.currentSize ? `Size ${c.line.currentSize}` : ''].filter(Boolean).join(' · ');
        return `
          <div class="fs3d-ai-worn-card">
            <div class="fs3d-ai-worn-top">
              <div class="fs3d-ai-worn-title-wrap">
                <span class="fs3d-ai-slot-tag${c.slot === 'bottom' ? ' fs3d-ai-slot-tag--bottom' : ''}">${escapeHtml(c.slotLabel)}</span>
                <span class="fs3d-ai-subject" title="${escapeHtml(c.product.tenSanPham)}">
                  ${escapeHtml(c.product.tenSanPham)}${metaParts ? ` <small>· ${escapeHtml(metaParts)}</small>` : ''}
                </span>
              </div>
              <span class="fs3d-ai-verdict-pill fs3d-ai-verdict-pill--${c.vInfo.mod}">
                <span class="fs3d-ai-verdict-dot" aria-hidden="true"></span>
                <span>${c.vInfo.score}/100</span>
              </span>
            </div>
            <div class="fs3d-ai-worn-bottom">
              <p class="fs3d-ai-short-note">${escapeHtml(c.line.text)}</p>
              ${c.line.showQuickSize ? `
                <button type="button" class="fs3d-ai-quicksize-btn" data-ai-quicksize="${escapeHtml(c.line.matchedRecSize)}" data-ai-quicksize-slot="${escapeHtml(c.slot)}">
                  Đổi size ${escapeHtml(c.line.matchedRecSize)}
                </button>
              ` : ''}
            </div>
          </div>
        `;
      }).join('')}
    </div>

    ${suggestions.length > 0 ? `
      <div class="fs3d-ai-alt-section">
        <h3 class="fs3d-ai-alt-heading">Gợi ý phối hợp (Áo &amp; Quần)</h3>
        <div class="fs3d-ai-alt-grid">
          ${suggestions.map((alt, idx) => `
            <div class="fs3d-ai-alt-card">
              <img src="${escapeHtml(alt.img)}" alt="${escapeHtml(alt.name)}" class="fs3d-ai-alt-thumb" onerror="this.src='/images/no-image.png'" />
              <div class="fs3d-ai-alt-content">
                <div class="fs3d-ai-alt-meta">
                  <div class="fs3d-ai-alt-badge-row">
                    <span class="fs3d-ai-slot-tag fs3d-ai-slot-tag--${alt.slot === 'bottom' ? 'bottom' : 'top'}">${alt.slot === 'bottom' ? 'Quần' : 'Áo'}</span>
                    <span class="fs3d-ai-alt-match">${alt.matchScore}/100</span>
                  </div>
                  <span class="fs3d-ai-alt-name" title="${escapeHtml(alt.name)}">${escapeHtml(alt.name)}</span>
                  <div class="fs3d-ai-alt-sub">
                    <strong>${alt.price.toLocaleString('vi-VN')} ₫</strong>
                    ${alt.recSize ? ` · Size <strong>${escapeHtml(alt.recSize)}</strong>` : ''}
                    ${alt.displayColor ? ` · ${escapeHtml(alt.displayColor)}` : ''}
                  </div>
                </div>
                <p class="fs3d-ai-alt-why">${escapeHtml(alt.shortWhy)}</p>
                <div class="fs3d-ai-alt-actions">
                  <button type="button"
                          class="fs3d-ai-try-btn"
                          data-ai-try-alt="${idx}"
                          data-ai-try-id="${alt.id}"
                          data-ai-try-color="${escapeHtml(alt.recColorRaw)}"
                          data-ai-try-size="${escapeHtml(alt.recSize)}"
                          data-ai-try-slot="${escapeHtml(alt.slot)}">Thử ngay</button>
                  ${alt.id > 0 ? `<a href="/SanPham/Details/${alt.id}" class="fs3d-ai-detail-link">Chi tiết</a>` : ''}
                </div>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    ` : ''}
  `;
}

async function applyMorphsAndSync(reloadAvatar = false) {
  if (reloadAvatar && studio) {
    await studio.loadAvatar(bodyState.gender, { skipDefaultOutfit: true });
    if (worn.full_body.product) await equipSlotOn3D('full_body');
    else {
      if (worn.top.product) await equipSlotOn3D('top');
      if (worn.bottom.product) await equipSlotOn3D('bottom');
    }
  }
  studio?.applyBodyProfile({
    heightCm: bodyState.heightCm,
    morphTargets: bodyState.morphTargets,
    skinHex: bodyState.skinHex
  });
  recalcAllFits();
  renderWornOutfitPanel();
}

let morphRafId = 0;
function scheduleMorphSync() {
  if (morphRafId) return;
  morphRafId = requestAnimationFrame(() => {
    morphRafId = 0;
    syncSlidersUI();
    applyMorphsAndSync(false);
  });
}

function ensureHorizontalAdvisorDock() {
  const advisorBox = document.getElementById('out3dAiAdvisorBox');
  const workbench = document.querySelector('.mx-grid') || document.querySelector('.fs3d-workbench');
  if (!advisorBox || !workbench) return;

  if (!advisorBox.classList.contains('fs3d-ai-dock') || advisorBox.closest('.fs3d-rail--right') || advisorBox.closest('.mx-panel--right')) {
    advisorBox.classList.remove('fs3d-group');
    advisorBox.classList.add('fs3d-ai-dock');
    advisorBox.setAttribute('aria-labelledby', 'out3dAiHeading');
    workbench.insertAdjacentElement('afterend', advisorBox);
  }

  const headEl = advisorBox.querySelector('.fs3d-ai-head');
  if (headEl && !document.getElementById('out3dAiHeaderMeta')) {
    headEl.innerHTML = `
      <div class="fs3d-ai-head-left">
        <h2 id="out3dAiHeading" class="fs3d-ai-title">Đánh giá &amp; Gợi ý phối đồ</h2>
        <span id="out3dAiHeaderBadge"></span>
      </div>
      <div id="out3dAiHeaderMeta" class="fs3d-ai-head-meta"></div>
    `;
  }

  if (!document.getElementById('fs3dHorizontalDockStyles')) {
    const styleEl = document.createElement('style');
    styleEl.id = 'fs3dHorizontalDockStyles';
    styleEl.textContent = `
      #out3dAiAdvisorBox.fs3d-ai-dock {
        position: relative; z-index: 2; pointer-events: auto;
        max-width: 1600px; margin: 16px auto 0; padding: 20px 24px;
        border: 1px solid #e4ddd1; border-radius: 16px; background: #ffffff;
      }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-head {
        display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
        gap: 8px 16px; padding-bottom: 12px; margin-bottom: 16px; border-bottom: 1px solid #e4ddd1;
      }
      .fs3d-ai-head-left {
        display: flex; flex-wrap: wrap; align-items: center; gap: 10px;
      }
      .fs3d-ai-head-meta {
        display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px;
        font-size: 12px; color: #665f56; font-variant-numeric: tabular-nums;
      }
      .fs3d-ai-head-meta strong { color: #181614; font-weight: 600; }
      .fs3d-ai-title {
        font-size: 15px; font-weight: 600; letter-spacing: -0.01em; line-height: 1.3;
        color: #181614; margin: 0;
      }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-body { display: flex; flex-direction: column; gap: 16px; }
      .fs3d-ai-worn-grid {
        display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px;
      }
      .fs3d-ai-worn-grid.is-single { grid-template-columns: minmax(0, 1fr); }
      .fs3d-ai-worn-card {
        border: 1px solid #e4ddd1; border-radius: 10px;
        background: #f5f1ea; padding: 12px 14px;
        display: flex; flex-direction: column; gap: 6px; min-width: 0;
      }
      .fs3d-ai-worn-top {
        display: flex; align-items: center; justify-content: space-between; gap: 10px; min-width: 0;
      }
      .fs3d-ai-worn-title-wrap {
        display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 auto;
      }
      .fs3d-ai-slot-tag {
        display: inline-flex; align-items: center; justify-content: center;
        padding: 2px 8px; border-radius: 6px;
        background: #181614; color: #ffffff;
        font-size: 11px; font-weight: 600; line-height: 1.3; flex-shrink: 0;
      }
      .fs3d-ai-slot-tag--bottom {
        background: #efe9df; color: #181614;
        border: 1px solid #cfc6b8;
      }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-subject {
        font-size: 13px; font-weight: 600; color: #181614; margin: 0;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-subject small {
        font-size: 11.5px; font-weight: 500; color: #665f56;
      }
      .fs3d-ai-worn-bottom {
        display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px;
      }
      .fs3d-ai-short-note {
        font-size: 12px; line-height: 1.45; color: #665f56; margin: 0;
      }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-verdict-pill { padding: 3px 10px; font-size: 11.5px; font-variant-numeric: tabular-nums; flex-shrink: 0; }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-inline-link { font-size: 12px; }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-quicksize-btn {
        width: auto; flex-shrink: 0; padding: 4px 10px; border-radius: 6px; font-size: 11.5px;
      }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-alt-section {
        display: flex; flex-direction: column; gap: 12px;
        margin-top: 0; padding-top: 16px; border-top: 1px solid #e4ddd1;
      }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-alt-heading { font-size: 13.5px; font-weight: 600; margin: 0; color: #181614; }
      .fs3d-ai-alt-grid {
        display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px;
      }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-alt-card {
        border: 1px solid #e4ddd1; border-radius: 10px; background: #ffffff;
        padding: 10px 12px; display: flex; flex-direction: row; align-items: stretch; gap: 12px;
        transition: border-color 0.16s ease, background-color 0.16s ease;
      }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-alt-card:hover {
        background: #f5f1ea; border-color: #cfc6b8;
      }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-alt-thumb {
        width: 58px; height: 76px; border-radius: 6px; flex-shrink: 0; object-fit: cover;
      }
      .fs3d-ai-alt-content {
        flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column;
        justify-content: space-between; gap: 5px;
      }
      .fs3d-ai-alt-badge-row {
        display: flex; align-items: center; justify-content: space-between; gap: 6px;
      }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-alt-name { font-size: 12.5px; font-weight: 600; color: #181614; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-alt-match { font-size: 11px; padding: 1px 7px; font-variant-numeric: tabular-nums; }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-alt-sub { font-size: 11.5px; color: #665f56; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-alt-why {
        font-size: 11.5px; line-height: 1.4; color: #665f56; margin: 0;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-alt-actions { display: flex; align-items: center; gap: 6px; }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-try-btn { padding: 5px 10px; border-radius: 6px; font-size: 11.5px; }
      #out3dAiAdvisorBox.fs3d-ai-dock .fs3d-ai-detail-link { padding: 4px 10px; border-radius: 6px; font-size: 11.5px; }
      @media (max-width: 1199.98px) {
        .fs3d-ai-alt-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      }
      @media (max-width: 899.98px) {
        .fs3d-ai-worn-grid { grid-template-columns: minmax(0, 1fr); }
      }
      @media (max-width: 639.98px) {
        #out3dAiAdvisorBox.fs3d-ai-dock { padding: 16px; }
        .fs3d-ai-alt-grid { grid-template-columns: minmax(0, 1fr); }
      }
    `;
    document.head.appendChild(styleEl);
  }
}

async function initOutfitStudio3D() {
  const wrap = document.getElementById('outfit3dCanvasWrap');
  if (!wrap) return;

  ensureHorizontalAdvisorDock();

  studio = new FittingRoom3D(wrap);

  const [profileRes, catalogRes, presetsRes] = await Promise.allSettled([
    fetch('/api/tryon3d/body-profile', { cache: 'no-store' }).then((r) => r.json()),
    fetch('/api/tryon3d/catalog').then((r) => r.json()),
    fetch('/samples/tryon/presets.json').then((r) => r.json())
  ]);

  if (profileRes.status === 'fulfilled' && profileRes.value?.success && profileRes.value.profile) {
    const serverRes = profileRes.value;
    const localProfile = loadProfileFromLocal();
    if (!serverRes.isDefault) {
      applyProfileObject(serverRes.profile);
      saveProfileToLocal(serverRes.profile);
    } else if (localProfile) {
      applyProfileObject(localProfile);
    } else {
      applyProfileObject(serverRes.profile);
    }
  } else {
    const localProfile = loadProfileFromLocal();
    if (localProfile) applyProfileObject(localProfile);
  }

  if (catalogRes.status === 'fulfilled' && catalogRes.value?.success) {
    catalog = (catalogRes.value.products || []).filter((p) => p.choPhepThu3D !== false);
  }

  const presets = (presetsRes.status === 'fulfilled' && Array.isArray(presetsRes.value)) ? presetsRes.value : [];
  const presetsWrap = document.getElementById('out3dPresetsWrap');
  if (presetsWrap) {
    presetsWrap.innerHTML = '';
    presets.forEach((p) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'fs3d-preset-btn';
      btn.innerHTML = `<span class="fs3d-preset-name">${p.name}</span><span class="fs3d-preset-sub">${p.subtitle}</span>`;
      btn.onclick = async () => {
        presetsWrap.querySelectorAll('.fs3d-preset-btn').forEach((b) => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        bodyState.heightCm = p.heightCm;
        bodyState.weightKg = p.weightKg;
        bodyState.skinHex = p.skinHex || '#E5B89B';
        bodyState.morphTargets = { ...p.morphTargets };
        bodyState.measurements = {
          heightCm: p.heightCm,
          weightKg: p.weightKg,
          bmi: Number((p.weightKg / Math.pow(p.heightCm / 100, 2)).toFixed(1)),
          shoulderCm: p.shoulderCm,
          chestCm: p.chestCm,
          waistCm: p.waistCm,
          hipCm: p.hipCm
        };
        bodyState.nguonDuLieu = 'slider';
        lastRatios = null;
        syncSlidersUI();
        await applyMorphsAndSync(false);
        scheduleAiAdvisor(180);
      };
      presetsWrap.appendChild(btn);
    });
  }

  // Mặc phối mặc định hoặc theo ?productId=...&topId=...&bottomId=...
  const studioSec = document.getElementById('tryOn3DStudioSection');
  const params = new URLSearchParams(window.location.search);
  const productIdParam = Number(params.get('productId') || 0);
  const explicitTopParam = Number(params.get('topId') || 0);
  const explicitBottomParam = Number(params.get('bottomId') || 0);
  const serverTopId = Number(studioSec?.dataset.selTop || 0);
  const serverBottomId = Number(studioSec?.dataset.selBottom || 0);
  const colorParam = params.get('color') || null;
  const sizeParam = params.get('size') || null;
  const genderParam = normalizeSearchVi(params.get('gender') || '');
  if (genderParam) {
    if (genderParam === 'female' || genderParam === 'nu') bodyState.gender = 'female';
    else if (genderParam === 'male' || genderParam === 'nam') bodyState.gender = 'male';
  }

  let focusProduct = productIdParam > 0 ? catalog.find((p) => p.maSanPham === productIdParam) : null;
  if (productIdParam > 0 && !focusProduct) {
    try {
      const pRes = await fetch(`/api/tryon3d/product/${productIdParam}`).then((r) => r.json());
      if (pRes?.success && pRes.product && pRes.product.choPhepThu3D !== false) {
        focusProduct = pRes.product;
        catalog = [focusProduct, ...catalog.filter((c) => c.maSanPham !== focusProduct.maSanPham)];
      }
    } catch { /* ignore */ }
  }

  // Nếu mở từ trang Chi tiết của một sản phẩm Nam/Nữ cụ thể mà URL không ép ?gender=, tự động đồng bộ mẫu 3D theo giới tính sản phẩm đó
  const explicitTargetProd = focusProduct
    || (explicitTopParam > 0 ? catalog.find((p) => p.maSanPham === explicitTopParam) : null)
    || (explicitBottomParam > 0 ? catalog.find((p) => p.maSanPham === explicitBottomParam) : null);
  if (explicitTargetProd && !genderParam) {
    const prodGen = resolveProductGender(explicitTargetProd);
    if (prodGen === 'male' || prodGen === 'female') {
      bodyState.gender = prodGen;
    }
  }

  const pickCompatibleById = (id, slot) => {
    if (!id) return null;
    const hit = catalog.find((p) => p.maSanPham === id);
    if (!hit || (hit.viTriMac3D || 'top') !== slot) return null;
    return isProductAllowedForGender(hit, bodyState.gender) ? hit : null;
  };

  let initialTop = pickCompatibleById(explicitTopParam, 'top') || pickCompatibleById(serverTopId, 'top');
  let initialBottom = pickCompatibleById(explicitBottomParam, 'bottom') || pickCompatibleById(serverBottomId, 'bottom');
  let initialFull = null;

  if (focusProduct && isProductAllowedForGender(focusProduct, bodyState.gender)) {
    const slotFocus = focusProduct.viTriMac3D || 'top';
    activeCatalogSlot = slotFocus;
    if (slotFocus === 'full_body') initialFull = focusProduct;
    else if (slotFocus === 'bottom') initialBottom = focusProduct;
    else initialTop = focusProduct;
  }

  if (!initialFull) {
    initialTop = initialTop || catalog.find((p) => (p.viTriMac3D || 'top') === 'top' && isProductAllowedForGender(p, bodyState.gender)) || null;
    initialBottom = initialBottom || catalog.find((p) => (p.viTriMac3D || 'top') === 'bottom' && isProductAllowedForGender(p, bodyState.gender)) || null;
  }

  if (initialFull) {
    advisorSlot = 'full_body';
    worn.full_body = {
      product: initialFull,
      colorName: (focusProduct?.maSanPham === initialFull.maSanPham && colorParam) || initialFull.bienThes?.[0]?.mauSac || null,
      sizeCode: (focusProduct?.maSanPham === initialFull.maSanPham && sizeParam) || null,
      fitResult: null
    };
  } else {
    if (initialTop) {
      worn.top = {
        product: initialTop,
        colorName: (focusProduct?.maSanPham === initialTop.maSanPham && colorParam) || initialTop.bienThes?.[0]?.mauSac || null,
        sizeCode: (focusProduct?.maSanPham === initialTop.maSanPham && sizeParam) || null,
        fitResult: null
      };
    }
    if (initialBottom) {
      worn.bottom = {
        product: initialBottom,
        colorName: (focusProduct?.maSanPham === initialBottom.maSanPham && colorParam) || initialBottom.bienThes?.[0]?.mauSac || null,
        sizeCode: (focusProduct?.maSanPham === initialBottom.maSanPham && sizeParam) || null,
        fitResult: null
      };
    }
    advisorSlot = focusProduct ? (focusProduct.viTriMac3D || 'top') : (initialTop ? 'top' : 'bottom');
  }

  // Hiển thị ngay bảng sản phẩm, gợi ý size & gắn sự kiện tab trước khi tải .glb 13MB để giao diện phản hồi tức thì
  syncGenderSlotTabs();
  syncSlidersUI();
  recalcAllFits();
  renderWornOutfitPanel();
  renderCatalogGrid();
  bindEvents();
  scheduleAiAdvisor(60);
  loadPhotoLooks();

  try {
    await studio.loadAvatar(bodyState.gender, { skipDefaultOutfit: true });
    if (worn.full_body.product) {
      await equipSlotOn3D('full_body');
    } else {
      if (worn.top.product) await equipSlotOn3D('top');
      if (worn.bottom.product) await equipSlotOn3D('bottom');
    }
    await applyMorphsAndSync(false);
  } catch (err) {
    console.error('Lỗi khởi tạo Ma-nơ-canh 3D:', err);
  }
}

function bindEvents() {
  document.getElementById('out3dAiAdvisorBox')?.addEventListener('click', async (e) => {
    const saveTrigger = e.target.closest('[data-ai-trigger-save]');
    if (saveTrigger) {
      document.getElementById('out3dSaveProfileBtn')?.click();
      return;
    }

    const quickSizeBtn = e.target.closest('[data-ai-quicksize]');
    if (quickSizeBtn) {
      const nextSize = quickSizeBtn.getAttribute('data-ai-quicksize');
      const targetSlot = quickSizeBtn.getAttribute('data-ai-quicksize-slot') || resolveActiveAdvisorSlot();
      if (nextSize && targetSlot && worn[targetSlot]?.product) {
        worn[targetSlot].sizeCode = nextSize;
        advisorSlot = targetSlot;
        updateHeatmapIfEnabled();
        renderWornOutfitPanel();
        scheduleAiAdvisor(60);
      }
      return;
    }

    const tryBtn = e.target.closest('[data-ai-try-alt]');
    if (tryBtn && !tryBtn.disabled) {
      const altId = Number(tryBtn.getAttribute('data-ai-try-id') || 0);
      if (!altId) return;

      if (advisorDebounceTimer) {
        clearTimeout(advisorDebounceTimer);
        advisorDebounceTimer = 0;
      }
      if (advisorAbortCtrl) {
        advisorAbortCtrl.abort();
        advisorAbortCtrl = null;
      }
      document.getElementById('out3dAiAdvisorBody')?.classList.remove('is-loading');

      const preferredColor = tryBtn.getAttribute('data-ai-try-color') || null;
      const preferredSize = tryBtn.getAttribute('data-ai-try-size') || null;
      const hintSlot = tryBtn.getAttribute('data-ai-try-slot') || '';
      const origText = tryBtn.textContent;
      tryBtn.disabled = true;
      tryBtn.textContent = 'Đang mặc thử...';
      try {
        let targetProd = catalog.find((c) => c.maSanPham === altId);
        if (!targetProd) {
          const pRes = await fetch(`/api/tryon3d/product/${altId}`).then((r) => r.json());
          if (pRes?.success && pRes.product) {
            targetProd = pRes.product;
            if (targetProd.choPhepThu3D !== false) {
              catalog = [targetProd, ...catalog.filter((c) => c.maSanPham !== targetProd.maSanPham)];
            }
          }
        }
        if (!targetProd) {
          tryBtn.disabled = false;
          tryBtn.textContent = origText;
          return;
        }

        const targetSlot = targetProd.viTriMac3D || hintSlot || resolveActiveAdvisorSlot() || activeCatalogSlot || 'top';
        activeCatalogSlot = targetSlot;
        document.querySelectorAll('[data-out3d-slot]').forEach((tabBtn) => {
          const isTabActive = tabBtn.getAttribute('data-out3d-slot') === targetSlot;
          tabBtn.classList.toggle('is-active', isTabActive);
          tabBtn.setAttribute('aria-selected', String(isTabActive));
        });

        await selectProductForSlot(targetSlot, targetProd, {
          colorName: preferredColor,
          sizeCode: preferredSize
        });
      } catch {
        tryBtn.disabled = false;
        tryBtn.textContent = origText;
      }
    }
  });

  const switchLeftPane = (pane) => {
    document.querySelectorAll('[data-mx-pane]').forEach((b) => {
      const active = b.getAttribute('data-mx-pane') === pane;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('[data-mx-pane-body]').forEach((el) => {
      const active = el.getAttribute('data-mx-pane-body') === pane;
      el.classList.toggle('is-active', active);
      el.hidden = !active;
    });
  };

  document.querySelectorAll('[data-mx-pane]').forEach((btn) => {
    btn.addEventListener('click', () => switchLeftPane(btn.getAttribute('data-mx-pane') || 'catalog'));
  });

  document.getElementById('out3dQuickBodyBtn')?.addEventListener('click', () => {
    switchLeftPane('body');
    document.getElementById('out3dHeight')?.focus();
  });

  document.getElementById('out3dSort')?.addEventListener('change', (e) => {
    catalogSort = e.target.value || 'featured';
    renderCatalogGrid();
  });

  document.getElementById('out3dAiPhotoBtn')?.addEventListener('click', openAiPhoto);
  document.querySelectorAll('[data-mx-ai-close]').forEach((b) => b.addEventListener('click', closeAiPhoto));
  document.getElementById('out3dAiPhoto')?.addEventListener('click', (e) => {
    if (e.target.id === 'out3dAiPhoto') closeAiPhoto();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.getElementById('out3dAiPhoto')?.hidden) closeAiPhoto();
  });

  document.querySelectorAll('[data-mx-mode]').forEach((b) => {
    b.addEventListener('click', () => setPhotoMode(b.getAttribute('data-mx-mode') === 'photo'));
  });
  document.querySelector('[data-mx-photo-to3d]')?.addEventListener('click', () => setPhotoMode(false));
  document.querySelector('[data-mx-photo-retry]')?.addEventListener('click', () => {
    autoFailed.delete(autoKeyNow());
    showPhotoForWorn();
  });
  document.querySelector('[data-mx-photo-regen]')?.addEventListener('click', () => {
    const photo = findPhotoForWorn();
    if (!photo?.ai) return;
    const key = autoKeyNow();
    pendingRegenKey = key;
    autoFailed.delete(key);
    photoLooks = photoLooks.filter((p) => p !== photo);
    showPhotoForWorn();
  });

  document.querySelectorAll('[data-out3d-gender]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const g = btn.getAttribute('data-out3d-gender');
      if (g && g !== bodyState.gender) {
        bodyState.gender = g;
        ensureWornCompatibleWithGender();
        syncGenderSlotTabs();
        syncSlidersUI();
        recalcAllFits();
        renderWornOutfitPanel();
        renderCatalogGrid();
        scheduleAiAdvisor(120);
        await applyMorphsAndSync(true);
        if (photoMode) await setPhotoMode(true);
      }
    });
  });

  document.querySelectorAll('[data-out3d-slot]').forEach((btn) => {
    const initActive = btn.getAttribute('data-out3d-slot') === activeCatalogSlot;
    btn.classList.toggle('is-active', initActive);
    btn.setAttribute('aria-selected', String(initActive));
    btn.addEventListener('click', () => {
      activeCatalogSlot = btn.getAttribute('data-out3d-slot') || 'top';
      document.querySelectorAll('[data-out3d-slot]').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      });
      renderCatalogGrid();
    });
  });

  const onHWChange = () => {
    const h = Number(document.getElementById('out3dHeight')?.value || 170);
    const w = Number(document.getElementById('out3dWeight')?.value || 65);
    const res = computeAnthropometrics(h, w, lastRatios);
    bodyState.heightCm = h;
    bodyState.weightKg = w;
    bodyState.measurements = res.measurements;
    bodyState.morphTargets = res.morphTargets;
    bodyState.skinHex = res.skinHex;
    bodyState.nguonDuLieu = 'slider';
    scheduleMorphSync();
    scheduleAiAdvisor(360);
  };
  document.getElementById('out3dHeight')?.addEventListener('input', onHWChange);
  document.getElementById('out3dWeight')?.addEventListener('input', onHWChange);
  document.getElementById('out3dHeight')?.addEventListener('change', () => scheduleAiAdvisor(150));
  document.getElementById('out3dWeight')?.addEventListener('change', () => scheduleAiAdvisor(150));

  const morphInputs = [
    ['out3dMorphFat', 'Fat'],
    ['out3dMorphThin', 'Thin'],
    ['out3dMorphShoulder', 'ShoulderWidth'],
    ['out3dMorphChest', 'ChestSize'],
    ['out3dMorphWaist', 'WaistWidth'],
    ['out3dMorphHip', 'HipWidth']
  ];
  morphInputs.forEach(([elId, key]) => {
    const morphEl = document.getElementById(elId);
    morphEl?.addEventListener('input', (e) => {
      bodyState.morphTargets[key] = Number(e.target.value);
      bodyState.nguonDuLieu = 'slider';
      // Ước lượng lại số đo cm theo morph sliders
      bodyState.measurements.shoulderCm = Number((38 + bodyState.morphTargets.ShoulderWidth * 12).toFixed(1));
      bodyState.measurements.chestCm = Number((84 + bodyState.morphTargets.ChestSize * 30 + bodyState.morphTargets.Fat * 6).toFixed(1));
      bodyState.measurements.waistCm = Number((68 + bodyState.morphTargets.WaistWidth * 32 + bodyState.morphTargets.Fat * 8).toFixed(1));
      bodyState.measurements.hipCm = Number((86 + bodyState.morphTargets.HipWidth * 28 + bodyState.morphTargets.Fat * 6).toFixed(1));
      scheduleMorphSync();
      scheduleAiAdvisor(360);
    });
    morphEl?.addEventListener('change', () => scheduleAiAdvisor(150));
  });

  document.getElementById('out3dPhotoInput')?.addEventListener('change', (e) => {
    const inputEl = e.target;
    const file = inputEl.files?.[0];
    if (!file) return;
    const statusEl = document.getElementById('out3dScanStatus');
    const canvas = document.getElementById('out3dOverlayCanvas');
    const uploadLabel = inputEl.closest('label');
    inputEl.disabled = true;
    if (uploadLabel) uploadLabel.classList.add('disabled', 'opacity-75');
    if (statusEl) statusEl.innerHTML = '<span class="fs3d-status-note">Đang đọc tỷ lệ từ ảnh...</span>';

    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = async () => {
      try {
        const res = await analyzeFullBodyPhoto(img, canvas, bodyState.heightCm, bodyState.weightKg);
        lastRatios = res.baseRatios;
        bodyState.measurements = res.measurements;
        bodyState.morphTargets = res.morphTargets;
        bodyState.skinHex = res.skinHex;
        bodyState.nguonDuLieu = 'ai_scan';
        canvas?.classList.remove('d-none');
        syncSlidersUI();
        await applyMorphsAndSync(false);
        scheduleAiAdvisor(120);
        if (statusEl) statusEl.innerHTML = '<span class="fs3d-status-ok">Đã cập nhật số đo từ ảnh.</span>';
      } catch (err) {
        if (statusEl) {
          statusEl.innerHTML = `<span class="fs3d-status-err">${err?.message || 'Chưa nhận diện đủ dáng người. Hãy chọn ảnh đứng thẳng toàn thân, đủ sáng và thấy rõ bàn chân.'}</span>`;
        }
      } finally {
        URL.revokeObjectURL(objectUrl);
        inputEl.value = '';
        inputEl.disabled = false;
        if (uploadLabel) uploadLabel.classList.remove('disabled', 'opacity-75');
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      inputEl.value = '';
      inputEl.disabled = false;
      if (uploadLabel) uploadLabel.classList.remove('disabled', 'opacity-75');
      if (statusEl) statusEl.innerHTML = '<span class="text-danger">Không thể đọc tệp ảnh này. Vui lòng chọn ảnh JPG/PNG hợp lệ.</span>';
    };
    img.src = objectUrl;
  });

  document.getElementById('out3dSaveProfileBtn')?.addEventListener('click', async () => {
    const saveBtn = document.getElementById('out3dSaveProfileBtn');
    const origHtml = saveBtn ? saveBtn.innerHTML : '';
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Đang lưu...';
    }
    const m = bodyState.measurements;
    const payload = {
      gioiTinh: bodyState.gender,
      chieuCaoCm: bodyState.heightCm,
      canNangKg: bodyState.weightKg,
      rongVaiCm: m.shoulderCm,
      vongNgucCm: m.chestCm,
      vongEoCm: m.waistCm,
      vongHongCm: m.hipCm,
      maMauDaHex: bodyState.skinHex,
      morphTargetsJson: JSON.stringify(bodyState.morphTargets),
      nguonDuLieu: bodyState.nguonDuLieu
    };
    saveProfileToLocal(payload);

    try {
      const res = await fetch('/api/tryon3d/body-profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (typeof showCartToast === 'function') showCartToast(data?.message || 'Đã lưu số đo!', Boolean(data?.success));
      scheduleAiAdvisor(80);
    } catch {
      if (typeof showCartToast === 'function') showCartToast('Đã lưu số đo trên trình duyệt này!', true);
      scheduleAiAdvisor(80);
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.innerHTML = origHtml;
      }
    }
  });

  document.querySelectorAll('[data-out3d-cam]').forEach((btn) => {
    btn.addEventListener('click', () => {
      studio?.setCameraPreset(btn.getAttribute('data-out3d-cam'));
      document.querySelectorAll('[data-out3d-cam]').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
    });
  });
  document.querySelectorAll('[data-out3d-skinmode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-out3d-skinmode') || 'skin';
      studio?.setMannequinMode(mode);
      document.querySelectorAll('[data-out3d-skinmode]').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
    });
  });
  document.querySelectorAll('[data-out3d-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const theme = btn.getAttribute('data-out3d-theme') || 'light';
      studio?.setStudioTheme(theme);
      document.querySelectorAll('[data-out3d-theme]').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
    });
  });
  document.getElementById('out3dCatalogSearch')?.addEventListener('input', (e) => {
    catalogSearchQuery = e.target.value || '';
    renderCatalogGrid();
  });

  document.getElementById('out3dLiveCameraBtn')?.addEventListener('click', () => {
    openActiveGarmentInLiveCamera();
  });
  document.getElementById('out3dRightLiveCameraBtn')?.addEventListener('click', () => {
    openActiveGarmentInLiveCamera();
  });

  document.getElementById('out3dAutoRotate')?.addEventListener('change', (e) => studio?.setAutoRotate(e.target.checked));
  document.getElementById('out3dHeatmapToggle')?.addEventListener('change', () => updateHeatmapIfEnabled());
  document.getElementById('out3dScreenshotBtn')?.addEventListener('click', () => {
    const activeSlots = worn.full_body.product ? ['full_body'] : ['top', 'bottom'];
    const names = activeSlots.map((s) => worn[s].product?.tenSanPham).filter(Boolean);
    const title = names.length ? names.join(' + ') : 'Mix & Match 3D Outfit';
    const priceText = document.getElementById('out3dTotalPrice')?.textContent || '';
    studio?.downloadScreenshot('mix-match-3d.png', { title, priceText });
  });

  document.getElementById('out3dBuyAllBtn')?.addEventListener('click', async () => {
    const activeSlots = worn.full_body.product ? ['full_body'] : ['top', 'bottom'];
    const items = [];
    const localOutOfStock = [];
    for (const slot of activeSlots) {
      const p = worn[slot].product;
      const v = getVariant(worn[slot]);
      if (v?.maBienThe > 0) {
        if (typeof v.tonKho === 'number' && v.tonKho <= 0) {
          localOutOfStock.push(`${p?.tenSanPham || 'Sản phẩm'} (${v.kichThuoc})`);
        } else {
          items.push({ maBienThe: v.maBienThe, soLuong: 1 });
        }
      }
    }
    if (items.length === 0) {
      const msg = localOutOfStock.length
        ? `Các món đang mặc đã hết hàng: ${localOutOfStock.join(', ')}. Vui lòng chọn size/sản phẩm khác.`
        : 'Hãy chọn ít nhất một sản phẩm để thử trước khi thêm vào giỏ.';
      if (typeof showCartToast === 'function') showCartToast(msg, false);
      else alert(msg);
      return;
    }

    const btn = document.getElementById('out3dBuyAllBtn');
    const feedback = document.getElementById('out3dCartFeedback');
    const origBtnHtml = btn ? btn.innerHTML : '';
    const csrfToken = document.querySelector('#out3dTokenWrap input[name="__RequestVerificationToken"], input[name="__RequestVerificationToken"]')?.value || '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Đang thêm vào giỏ...';
    }
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (csrfToken) headers.RequestVerificationToken = csrfToken;
      const res = await fetch('/api/tryon3d/add-outfit', {
        method: 'POST',
        headers,
        body: JSON.stringify(items)
      });
      const data = await res.json();
      if (data.success) {
        const extraWarn = localOutOfStock.length ? ` (Bỏ qua hết hàng: ${localOutOfStock.join(', ')})` : '';
        const finalMsg = `${data.message}${extraWarn}`;
        if (typeof showCartToast === 'function') showCartToast(finalMsg, true);
        if (typeof updateCartBadge === 'function' && typeof data.cartCount === 'number') {
          updateCartBadge(data.cartCount);
        }
        if (feedback) {
          feedback.className = 'mt-2 p-2 rounded border border-success bg-success-subtle text-success-emphasis d-flex align-items-center justify-content-between gap-2 small';
          feedback.innerHTML = `<span class="text-truncate">${finalMsg}</span><a href="/Cart" class="btn btn-success btn-sm fw-bold flex-shrink-0">Xem giỏ hàng</a>`;
        }
      } else if (data.redirectUrl) {
        if (typeof showCartToast === 'function') showCartToast(data.message, false);
        if (feedback) {
          feedback.className = 'mt-2 p-2 rounded border border-warning bg-warning-subtle text-dark d-flex align-items-center justify-content-between gap-2 small';
          feedback.innerHTML = `<span>${data.message}</span><a href="${data.redirectUrl}" class="btn btn-dark btn-sm fw-bold flex-shrink-0">Đăng nhập</a>`;
        }
        setTimeout(() => { window.location.href = data.redirectUrl; }, 1400);
      } else {
        if (typeof showCartToast === 'function') showCartToast(data.message || 'Không thể thêm bộ đồ vào giỏ.', false);
        if (feedback) {
          feedback.className = 'mt-2 p-2 rounded border border-danger bg-danger-subtle text-danger small';
          feedback.textContent = data.message || 'Không thể thêm bộ đồ vào giỏ.';
        }
      }
    } catch {
      if (typeof showCartToast === 'function') showCartToast('Lỗi kết nối khi thêm vào giỏ hàng.', false);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = origBtnHtml;
      }
    }
  });

  window.addEventListener('pagehide', () => {
    if (advisorDebounceTimer) clearTimeout(advisorDebounceTimer);
    if (advisorAbortCtrl) advisorAbortCtrl.abort();
    try { studio?.dispose?.(); } catch { /* ignore */ }
  }, { once: true });
}

document.addEventListener('DOMContentLoaded', initOutfitStudio3D);
