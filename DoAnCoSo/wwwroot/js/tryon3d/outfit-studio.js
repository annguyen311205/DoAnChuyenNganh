import { FittingRoom3D } from '/js/tryon3d/avatar-studio-3d.js?v=release_v10';
import { analyzeFullBodyPhoto, computeAnthropometrics } from '/js/tryon3d/body-scanner.js';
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
  morphTargets: { Fat: 0, Thin: 0, ShoulderWidth: 0.25, ChestSize: 0.27, WaistWidth: 0.25, HipWidth: 0.29 }
};

const worn = {
  top: { product: null, colorName: null, sizeCode: null, fitResult: null },
  bottom: { product: null, colorName: null, sizeCode: null, fitResult: null },
  full_body: { product: null, colorName: null, sizeCode: null, fitResult: null }
};

let activeCatalogSlot = 'top';
let catalogSearch = '';
let catalogSort = 'featured';
let expandedSlot = null;
let photoLooks = [];
let photoMode = false;
let photoLayer = 'a';
let shownPhotoUrl = null;
let autoPhoto = { on: false, genders: [], bases: {}, exclude: new Set() };
let pendingRegenKey = null;
let autoInflightKey = null;
const autoFailed = new Map();
const PROFILE_STORAGE_KEY = 'doancoso_tryon3d_profile';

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
    customGlbUrl: p.customGlbUrl || null
  });
}

async function selectProductForSlot(slot, product) {
  if (slot === 'full_body') {
    worn.top.product = null;
    worn.bottom.product = null;
  } else {
    worn.full_body.product = null;
  }
  worn[slot] = {
    product,
    colorName: product.bienThes?.[0]?.mauSac || null,
    sizeCode: null,
    fitResult: null
  };
  await equipSlotOn3D(slot);
  if (slot !== 'full_body') {
    const other = slot === 'top' ? 'bottom' : 'top';
    if (!worn[other].product) {
      const fallback = catalog.find((p) => p.viTriMac3D === other);
      if (fallback) {
        worn[other] = { product: fallback, colorName: fallback.bienThes?.[0]?.mauSac || null, sizeCode: null, fitResult: null };
        await equipSlotOn3D(other);
      }
    }
  }
  if (photoMode) await ensurePhotoForSelection(slot, product);
  expandedSlot = null;
  recalcAllFits();
  renderWornOutfitPanel();
  renderCatalogGrid();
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
const SLOT_LABELS = { top: 'Áo', bottom: 'Quần / váy', full_body: 'Đầm / bộ' };

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function money(v) {
  return `${Number(v || 0).toLocaleString('vi-VN')} ₫`;
}

function normalizeText(v) {
  return String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
}

function activeSlotsNow() {
  return worn.full_body.product ? ['full_body'] : ['top', 'bottom'];
}

function isWornProduct(p) {
  return ['top', 'bottom', 'full_body'].some((s) => worn[s]?.product?.maSanPham === p.maSanPham);
}

function renderCatalogGrid() {
  const grid = document.getElementById('out3dCatalogGrid');
  if (!grid) return;
  const q = normalizeText(catalogSearch.trim());
  let filtered = catalog.filter((p) => (p.viTriMac3D || 'top') === activeCatalogSlot);
  if (photoMode && !canAutoPhoto()) {
    const ids = photoProductIds();
    filtered = filtered.filter((p) => ids.has(p.maSanPham));
  }
  if (q) filtered = filtered.filter((p) => normalizeText(`${p.tenSanPham} ${p.loaiSanPham || ''}`).includes(q));
  if (catalogSort === 'price-asc') filtered = [...filtered].sort((a, b) => Number(a.gia) - Number(b.gia));
  else if (catalogSort === 'price-desc') filtered = [...filtered].sort((a, b) => Number(b.gia) - Number(a.gia));

  const countEl = document.getElementById('out3dCatalogCount');
  if (countEl) countEl.textContent = `${filtered.length} sản phẩm`;

  if (filtered.length === 0) {
    grid.innerHTML = `<p class="mx-empty">${q ? 'Không tìm thấy sản phẩm phù hợp.' : (photoMode ? 'Chưa có ảnh thật cho nhóm này. Chuyển sang 3D để thử.' : 'Chưa có sản phẩm trong mục này.')}</p>`;
    return;
  }
  grid.innerHTML = '';
  filtered.forEach((p) => {
    const isWearing = worn[activeCatalogSlot]?.product?.maSanPham === p.maSanPham;
    const fitText = FIT_LABELS[(p.formDang3D || 'regular').toLowerCase()] || 'Vừa';
    const colorDots = [];
    const seen = new Set();
    for (const b of (p.bienThes || [])) {
      if (b.maMauHex && !seen.has(b.maMauHex) && colorDots.length < 4) { seen.add(b.maMauHex); colorDots.push(b.maMauHex); }
    }
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `mx-card${isWearing ? ' is-selected' : ''}`;
    card.setAttribute('aria-pressed', String(isWearing));
    card.setAttribute('aria-label', `Mặc thử ${p.tenSanPham}`);
    card.innerHTML = `
      <span class="mx-card-media">
        <img src="${esc(p.hinhAnh)}" alt="" loading="lazy" decoding="async" onerror="this.src='/images/no-image.png'" />
        ${isWearing ? '<span class="mx-card-badge"><i class="fas fa-check" aria-hidden="true"></i> Đang mặc</span>' : ''}
      </span>
      <span class="mx-card-body">
        <span class="mx-card-brand">${esc(p.loaiSanPham || 'Fashion Store')}</span>
        <span class="mx-card-name">${esc(p.tenSanPham)}</span>
        <span class="mx-card-foot">
          <span class="mx-card-price">${money(p.gia)}</span>
          <span class="mx-card-dots">${colorDots.map((c) => `<span style="background:${esc(c)}"></span>`).join('')}</span>
        </span>
        <span class="mx-card-fit">Phom ${fitText.toLowerCase()}</span>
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
    const isOpen = expandedSlot === slot;

    const item = document.createElement('div');
    item.className = `mx-look-item${isOpen ? ' is-open' : ''}`;
    item.innerHTML = `
      <button type="button" class="mx-look-row" aria-expanded="${isOpen}">
        <img src="${esc(variant?.hinhAnh || p.hinhAnh)}" alt="" class="mx-look-thumb" onerror="this.src='/images/no-image.png'" />
        <span class="mx-look-info">
          <span class="mx-look-slot">${SLOT_LABELS[slot]} · Size ${esc(sObj.sizeCode || rec)}${variant?.mauSac ? ` · ${esc(variant.mauSac)}` : ''}</span>
          <span class="mx-look-name">${esc(p.tenSanPham)}</span>
          <span class="mx-look-price">${money(price)}</span>
        </span>
        <i class="fas fa-chevron-right mx-look-chev" aria-hidden="true"></i>
      </button>
      <div class="mx-look-detail">
        <span class="mx-detail-label">Màu</span>
        <div class="mx-chip-row" data-color-row="${slot}"></div>
        <span class="mx-detail-label">Size <em>Gợi ý: ${esc(rec)}</em></span>
        <div class="mx-chip-row" data-size-row="${slot}"></div>
        <div class="mx-zone-row">
          ${(ev?.zoneDetails || []).map((z) => `<span class="mx-zone" style="background:${z.bg || '#F5F3EF'};color:${z.textColor || '#111111'};"><span class="mx-dot" style="background:${z.color};"></span>${esc(z.label)}: ${esc(z.badge)}</span>`).join('')}
        </div>
        <a class="mx-detail-link" href="/SanPham/Details/${Number(p.maSanPham) || 0}">Xem chi tiết sản phẩm <i class="fas fa-arrow-right" aria-hidden="true"></i></a>
      </div>
    `;

    item.querySelector('.mx-look-row').onclick = () => {
      expandedSlot = expandedSlot === slot ? null : slot;
      renderWornOutfitPanel();
    };

    const colorRow = item.querySelector(`[data-color-row="${slot}"]`);
    uniqueColors.forEach((c) => {
      const cb = document.createElement('button');
      cb.type = 'button';
      const active = c.mauSac === sObj.colorName;
      cb.className = `mx-chip${active ? ' is-active' : ''}`;
      cb.setAttribute('aria-pressed', String(active));
      cb.innerHTML = `<span class="mx-swatch" style="background:${esc(c.maMauHex)};"></span>${esc(c.mauSac)}`;
      cb.onclick = async () => {
        sObj.colorName = c.mauSac;
        await equipSlotOn3D(slot);
        renderWornOutfitPanel();
      };
      colorRow.appendChild(cb);
    });

    const sizeRow = item.querySelector(`[data-size-row="${slot}"]`);
    sizeKeys.forEach((sz) => {
      const sev = sObj.fitResult.evaluations[sz];
      const active = sz === sObj.sizeCode;
      const sb = document.createElement('button');
      sb.type = 'button';
      sb.className = `mx-chip mx-chip--size${active ? ' is-active' : ''}${sz === rec ? ' is-rec' : ''}`;
      sb.setAttribute('aria-pressed', String(active));
      sb.innerHTML = `${esc(sz)}<span class="mx-dot" style="background:${sev.overallColor};"></span>`;
      sb.onclick = () => {
        sObj.sizeCode = sz;
        updateHeatmapIfEnabled();
        renderWornOutfitPanel();
      };
      sizeRow.appendChild(sb);
    });

    wrap.appendChild(item);
  });

  if (count === 0) {
    wrap.innerHTML = '<p class="mx-empty">Chọn một món đồ bên trái để bắt đầu phối.</p>';
  }
  if (totalEl) totalEl.textContent = money(total);
  renderStyleFit();
  renderRecommendations();
  if (photoMode) showPhotoForWorn();
}

/* ---------- ĐỘ PHÙ HỢP (ước tính từ số đo + phom + màu) ---------- */
function hexToHsl(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0, s = 0;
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
    (ev?.zoneDetails || []).forEach((z) => scores.push(zoneScore[z.status] ?? 80));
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
    let dh = Math.abs(a.h - b.h); if (dh > 180) dh = 360 - dh;
    if (dh < 25) score = 90;            // cùng tông
    else if (dh > 150) score = 84;      // tương phản bổ túc
    else if (dh > 100) score = 72;
    else score = 80;
  }
  const dl = Math.abs(a.l - b.l);
  if (dl > 0.25) score += 4;            // sáng - tối rõ ràng
  if (dl < 0.06 && !(neutral(a) && neutral(b))) score -= 6;
  return Math.max(55, Math.min(99, Math.round(score)));
}

function bodyFlatterPercent() {
  const bmi = Number(bodyState.measurements?.bmi) || 22;
  const forms = activeSlotsNow().map((s) => (worn[s].product?.formDang3D || 'regular').toLowerCase()).filter(Boolean);
  if (!forms.length) return null;
  const table = {
    slim: bmi < 21 ? 94 : bmi < 25 ? 88 : 74,
    regular: bmi < 25 ? 92 : 89,
    oversize: bmi < 21 ? 90 : bmi < 25 ? 86 : 82
  };
  const vals = forms.map((f) => table[f] ?? 88);
  return Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
}

function renderStyleFit() {
  const list = document.getElementById('out3dStyleFit');
  if (!list) return;
  const rows = [
    { label: 'Vừa size của bạn', val: sizeFitPercent(), icon: 'fa-ruler-combined' },
    { label: 'Màu sắc hài hòa', val: colorHarmonyPercent(), icon: 'fa-palette' },
    { label: 'Tôn dáng', val: bodyFlatterPercent(), icon: 'fa-person' }
  ].filter((r) => r.val !== null);
  if (!rows.length) {
    list.innerHTML = '<li class="mx-empty">Chọn đồ để xem độ phù hợp.</li>';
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

/* ---------- GỢI Ý CHO BẠN ---------- */
function renderRecommendations() {
  const box = document.getElementById('out3dRecs');
  if (!box) return;
  const gender = bodyState.gender === 'female' ? ['nữ', 'nu', 'unisex', ''] : ['nam', 'unisex', ''];
  const genderOk = (p) => gender.includes(String(p.gioiTinh || '').trim().toLowerCase());
  const wornSlots = activeSlotsNow();
  // ưu tiên món khác nhóm với món vừa chọn để phối thêm, rồi tới cùng nhóm
  const photoIds = photoMode && !canAutoPhoto() ? photoProductIds() : null;
  const pool = catalog.filter((p) => !isWornProduct(p) && (photoIds ? photoIds.has(p.maSanPham) : genderOk(p)));
  const scored = pool.map((p, i) => {
    let sc = 0;
    if ((p.viTriMac3D || 'top') !== activeCatalogSlot) sc += 3;
    if (wornSlots.includes(p.viTriMac3D || 'top')) sc += 1;
    sc += ((p.maSanPham * 7 + i) % 5) / 10;
    return { p, sc };
  }).sort((a, b) => b.sc - a.sc).slice(0, 3);

  if (!scored.length) {
    box.innerHTML = '<p class="mx-empty">Chưa có gợi ý.</p>';
    return;
  }
  box.innerHTML = '';
  scored.forEach(({ p }) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'mx-rec';
    b.setAttribute('aria-label', `Mặc thử ${p.tenSanPham}`);
    b.innerHTML = `
      <span class="mx-rec-media"><img src="${esc(p.hinhAnh)}" alt="" loading="lazy" onerror="this.src='/images/no-image.png'" /><span class="mx-rec-try">Mặc thử</span></span>
      <span class="mx-rec-name">${esc(p.tenSanPham)}</span>
      <span class="mx-rec-price">${money(p.gia)}</span>
    `;
    b.onclick = () => selectProductForSlot(p.viTriMac3D || 'top', p);
    box.appendChild(b);
  });
}

/* ---------- CHẾ ĐỘ ẢNH THẬT (ảnh người mẫu dựng sẵn cho từng cặp áo + quần) ---------- */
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
  photosForGender().forEach((p) => [p.topId, p.bottomId, p.fullId].forEach((id) => { if (id) ids.add(id); }));
  return ids;
}

function findPhotoForWorn() {
  const list = photosForGender();
  if (worn.full_body.product) return list.find((p) => p.fullId === worn.full_body.product.maSanPham) || null;
  const t = worn.top.product?.maSanPham || null;
  const b = worn.bottom.product?.maSanPham || null;
  return list.find((p) => !p.fullId && (p.topId || null) === t && (p.bottomId || null) === b)
    || list.find((p) => !p.fullId && p.topId === t && !p.bottomId)
    || list.find((p) => !p.fullId && p.bottomId === b && !p.topId)
    || null;
}

function catalogById(id) {
  return id ? catalog.find((c) => c.maSanPham === id) || null : null;
}

function wearFromCatalog(slot, product) {
  worn[slot] = product
    ? { product, colorName: product.bienThes?.[0]?.mauSac || null, sizeCode: null, fitResult: null }
    : { product: null, colorName: null, sizeCode: null, fitResult: null };
}

async function applyPhotoLook(photo) {
  if (!photo) return;
  if (photo.fullId) {
    wearFromCatalog('full_body', catalogById(photo.fullId));
    wearFromCatalog('top', null);
    wearFromCatalog('bottom', null);
    await equipSlotOn3D('full_body');
  } else {
    wearFromCatalog('full_body', null);
    wearFromCatalog('top', catalogById(photo.topId));
    wearFromCatalog('bottom', catalogById(photo.bottomId));
    if (worn.top.product) await equipSlotOn3D('top');
    if (worn.bottom.product) await equipSlotOn3D('bottom');
  }
}

/** Khách vừa bấm 1 món: nếu chưa có ảnh đúng cặp đó thì tự đổi món còn lại sang cặp có ảnh. */
async function ensurePhotoForSelection(slot, product) {
  if (findPhotoForWorn() || canAutoPhoto()) return;
  const key = slot === 'full_body' ? 'fullId' : slot === 'bottom' ? 'bottomId' : 'topId';
  const candidates = photosForGender().filter((p) => p[key] === product.maSanPham);
  if (!candidates.length) return;
  if (slot === 'full_body') return;
  const otherKey = slot === 'top' ? 'bottomId' : 'topId';
  const otherSlot = slot === 'top' ? 'bottom' : 'top';
  const currentOther = worn[otherSlot].product?.maSanPham;
  const pick = candidates.find((p) => p[otherKey] === currentOther) || candidates[0];
  const otherProduct = catalogById(pick[otherKey]);
  if ((otherProduct?.maSanPham || null) !== (currentOther || null)) {
    wearFromCatalog(otherSlot, otherProduct);
    if (otherProduct) await equipSlotOn3D(otherSlot);
  }
}

function showPhotoMessage(title, sub, retry, to3d = false) {
  const stage = document.getElementById('out3dPhotoStage');
  const empty = stage?.querySelector('.mx-photo-empty');
  if (!empty) return;
  empty.querySelector('.mx-photo-empty-title').textContent = title;
  empty.querySelector('.mx-photo-empty-sub').textContent = sub;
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
  if (cur && !cur.getAttribute('src')) {
    cur.src = base;
    cur.classList.add('is-on');
    const bg = stage.querySelector('.mx-photo-bg');
    if (bg && !bg.getAttribute('src')) bg.src = base;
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
      autoFailed.set(key, data?.message || 'Chưa tạo được ảnh AI cho bộ này.');
    }
  } catch {
    autoFailed.set(key, 'Lỗi kết nối khi tạo ảnh AI.');
  } finally {
    if (autoInflightKey === key) autoInflightKey = null;
    if (pendingRegenKey === key) pendingRegenKey = null;
  }
  // chỉ cập nhật nếu khách vẫn đang xem đúng bộ này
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
    stage.classList.add('is-empty');
    const regen = stage.querySelector('[data-mx-photo-regen]');
    if (regen) regen.hidden = true;
    const blocked = canAutoPhoto() ? excludedWornProduct() : null;
    if (blocked) {
      if (loading) loading.hidden = true;
      showPhotoMessage(`"${blocked.tenSanPham}" xem đẹp hơn ở chế độ 3D.`, 'AI miễn phí chưa mặc tốt món này. Bấm "Xem bằng 3D" hoặc chọn món khác.', false, true);
    } else if (canAutoPhoto()) {
      const key = autoKeyNow();
      const failMsg = autoFailed.get(key);
      if (failMsg) {
        if (loading) loading.hidden = true;
        showPhotoMessage(failMsg, 'Bấm "Thử lại" hoặc chuyển sang 3D để xem ngay.', true);
      } else {
        if (empty) empty.hidden = true;
        if (loading) loading.hidden = false;
        showBasePlaceholder();
        requestAutoPhoto();
      }
    } else {
      if (loading) loading.hidden = true;
      showPhotoMessage('Chưa có ảnh thật cho bộ này.', 'Chọn món khác hoặc chuyển sang 3D để thử mọi món.', false);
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
    nextImg.src = photo.image;
    nextImg.alt = `Người mẫu mặc ${names}`;
    if (bg) bg.src = photo.image;
    nextImg.classList.add('is-on');
    curImg?.classList.remove('is-on');
    photoLayer = next;
  };
  pre.onerror = () => {
    if (empty) empty.hidden = false;
    stage.classList.add('is-empty');
  };
  pre.src = photo.image;
}

async function setPhotoMode(on) {
  photoMode = Boolean(on) && (photoLooks.length > 0 || autoPhoto.on);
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
  if (badge) badge.textContent = photoMode ? 'Ảnh thật · Bấm món để đổi' : '3D · Kéo để xoay';
  shownPhotoUrl = null;

  if (photoMode && !findPhotoForWorn()) {
    const first = photosForGender()[0];
    if (first) await applyPhotoLook(first);
  }
  if (photoMode) {
    // chuyển tab danh mục sang nhóm có ảnh
    const ids = photoProductIds();
    const hasInSlot = catalog.some((p) => (p.viTriMac3D || 'top') === activeCatalogSlot && ids.has(p.maSanPham));
    if (!hasInSlot) {
      const slotWithPhotos = ['top', 'bottom', 'full_body'].find((sl) => catalog.some((p) => (p.viTriMac3D || 'top') === sl && ids.has(p.maSanPham)));
      if (slotWithPhotos) {
        activeCatalogSlot = slotWithPhotos;
        document.querySelectorAll('[data-out3d-slot]').forEach((b) => {
          const active = b.getAttribute('data-out3d-slot') === activeCatalogSlot;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-selected', String(active));
        });
      }
    }
  }
  recalcAllFits();
  renderWornOutfitPanel();
  renderCatalogGrid();
}

async function loadPhotoLooks() {
  try {
    const res = await fetch('/api/tryon3d/photos', { cache: 'no-store' }).then((r) => r.json());
    const known = new Set(catalog.map((c) => c.maSanPham));
    photoLooks = (res?.photos || []).filter((p) => p.image && [p.topId, p.bottomId, p.fullId].filter(Boolean).every((id) => known.has(id)));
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
  } catch { /* giữ mặc định */ }
  const sw = document.getElementById('out3dModeSwitch');
  if (sw) sw.hidden = photoLooks.length === 0 && !autoPhoto.on;
  document.querySelector('[data-mx-photo-to3d]')?.addEventListener('click', () => setPhotoMode(false));
  document.querySelector('[data-mx-photo-regen]')?.addEventListener('click', () => {
    const photo = findPhotoForWorn();
    if (!photo?.ai) return;
    const key = autoKeyNow();
    pendingRegenKey = key;
    autoFailed.delete(key);
    // bỏ ảnh cũ khỏi danh sách tạm để màn hình chuyển sang trạng thái "đang tạo"
    photoLooks = photoLooks.filter((p) => p !== photo);
    showPhotoForWorn();
  });
  document.querySelector('[data-mx-photo-retry]')?.addEventListener('click', () => {
    autoFailed.delete(autoKeyNow());
    showPhotoForWorn();
  });
  document.querySelectorAll('[data-mx-mode]').forEach((b) => {
    b.addEventListener('click', () => setPhotoMode(b.getAttribute('data-mx-mode') === 'photo'));
  });
  const params = new URLSearchParams(window.location.search);
  if (photoLooks.length && params.get('mode') === 'photo') await setPhotoMode(true);
}

/* ---------- ẢNH THẬT BẰNG AI ---------- */
let aiAbort = null;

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
  const variantIds = activeSlotsNow()
    .map((s) => (worn[s].product ? getVariant(worn[s])?.maBienThe : 0))
    .filter((id) => Number(id) > 0);

  box.hidden = false;
  box.querySelector('[data-mx-ai-close]')?.focus();

  if (!variantIds.length) {
    setAiBody('<p class="mx-ai-msg">Hãy chọn ít nhất một món đồ để AI chụp ảnh.</p>');
    return;
  }

  setAiBody(`
    <div class="mx-ai-loading">
      <div class="mx-ai-shimmer"></div>
      <p><span class="spinner-border spinner-border-sm" aria-hidden="true"></span> AI đang chụp ảnh người mẫu mặc bộ này…</p>
      <small>Thường mất khoảng 10–30 giây.</small>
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
          <img src="${esc(data.imageUrl)}" alt="Ảnh AI người mẫu mặc ${esc(names)}" />
          <figcaption>${esc(names)}</figcaption>
        </figure>
        <div class="mx-ai-actions">
          <a class="mx-ai-action" href="${esc(data.imageUrl)}" download="anh-phoi-do-ai.png"><i class="fas fa-download" aria-hidden="true"></i> Tải ảnh</a>
          <button type="button" class="mx-ai-action mx-ai-action--primary" data-mx-ai-buy><i class="fas fa-bag-shopping" aria-hidden="true"></i> Mua cả bộ</button>
        </div>
        ${data.cached ? '<p class="mx-ai-hint">Bộ này đã được tạo ảnh trước đó nên hiện ngay.</p>' : (typeof data.remaining === 'number' ? `<p class="mx-ai-hint">Còn ${data.remaining} lượt tạo ảnh hôm nay.</p>` : '')}
      `);
      document.querySelector('[data-mx-ai-buy]')?.addEventListener('click', () => {
        closeAiPhoto();
        document.getElementById('out3dBuyAllBtn')?.click();
      });
    } else {
      setAiBody(`
        <div class="mx-ai-msg">
          <i class="fas fa-circle-info" aria-hidden="true"></i>
          <p>${esc(data?.message || 'Chưa tạo được ảnh AI lúc này.')}</p>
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

async function applyMorphsAndSync(reloadAvatar = false) {
  if (!studio) return;
  if (reloadAvatar) {
    await studio.loadAvatar(bodyState.gender);
    if (worn.full_body.product) await equipSlotOn3D('full_body');
    else {
      if (worn.top.product) await equipSlotOn3D('top');
      if (worn.bottom.product) await equipSlotOn3D('bottom');
    }
  }
  studio.applyBodyProfile({
    heightCm: bodyState.heightCm,
    morphTargets: bodyState.morphTargets,
    skinHex: bodyState.skinHex
  });
  recalcAllFits();
  renderWornOutfitPanel();
}

async function initOutfitStudio3D() {
  const wrap = document.getElementById('outfit3dCanvasWrap');
  if (!wrap) return;

  studio = new FittingRoom3D(wrap);

  const [profileRes, catalogRes, presetsRes] = await Promise.allSettled([
    fetch('/api/tryon3d/body-profile', { cache: 'no-store' }).then((r) => r.json()),
    fetch('/api/tryon3d/catalog', { cache: 'no-store' }).then((r) => r.json()),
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
    catalog = catalogRes.value.products || [];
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
      };
      presetsWrap.appendChild(btn);
    });
  }

  await studio.loadAvatar(bodyState.gender);
  syncSlidersUI();

  // Mặc phối mặc định hoặc theo ?productId=...&topId=...&bottomId=...
  const params = new URLSearchParams(window.location.search);
  const productIdParam = Number(params.get('productId') || 0);
  const topIdParam = Number(params.get('topId') || 0);
  const bottomIdParam = Number(params.get('bottomId') || 0);
  const colorParam = params.get('color') || null;
  const sizeParam = params.get('size') || null;

  let focusProduct = productIdParam > 0 ? catalog.find((p) => p.maSanPham === productIdParam) : null;
  if (productIdParam > 0 && !focusProduct) {
    try {
      const pRes = await fetch(`/api/tryon3d/product/${productIdParam}`, { cache: 'no-store' }).then((r) => r.json());
      if (pRes?.success && pRes.product) {
        focusProduct = pRes.product;
        catalog = [focusProduct, ...catalog.filter((c) => c.maSanPham !== focusProduct.maSanPham)];
      }
    } catch { /* ignore */ }
  }

  let initialTop = catalog.find((p) => p.maSanPham === topIdParam) || null;
  let initialBottom = catalog.find((p) => p.maSanPham === bottomIdParam) || null;
  let initialFull = null;

  if (focusProduct) {
    const slotFocus = focusProduct.viTriMac3D || 'top';
    activeCatalogSlot = slotFocus;
    if (slotFocus === 'full_body') initialFull = focusProduct;
    else if (slotFocus === 'bottom') initialBottom = focusProduct;
    else initialTop = focusProduct;
  }

  if (!initialFull) {
    initialTop = initialTop || catalog.find((p) => p.viTriMac3D === 'top');
    initialBottom = initialBottom || catalog.find((p) => p.viTriMac3D === 'bottom');
  }

  if (initialFull) {
    worn.full_body = {
      product: initialFull,
      colorName: (focusProduct?.maSanPham === initialFull.maSanPham && colorParam) || initialFull.bienThes?.[0]?.mauSac || null,
      sizeCode: (focusProduct?.maSanPham === initialFull.maSanPham && sizeParam) || null,
      fitResult: null
    };
    await equipSlotOn3D('full_body');
  } else {
    if (initialTop) {
      worn.top = {
        product: initialTop,
        colorName: (focusProduct?.maSanPham === initialTop.maSanPham && colorParam) || initialTop.bienThes?.[0]?.mauSac || null,
        sizeCode: (focusProduct?.maSanPham === initialTop.maSanPham && sizeParam) || null,
        fitResult: null
      };
      await equipSlotOn3D('top');
    }
    if (initialBottom) {
      worn.bottom = {
        product: initialBottom,
        colorName: (focusProduct?.maSanPham === initialBottom.maSanPham && colorParam) || initialBottom.bienThes?.[0]?.mauSac || null,
        sizeCode: (focusProduct?.maSanPham === initialBottom.maSanPham && sizeParam) || null,
        fitResult: null
      };
      await equipSlotOn3D('bottom');
    }
  }

  await applyMorphsAndSync(false);
  renderCatalogGrid();
  bindEvents();
  await loadPhotoLooks();
}

function bindEvents() {
  document.getElementById('out3dAiPhotoBtn')?.addEventListener('click', openAiPhoto);
  fetch('/api/tryon3d/ai-photo/status', { cache: 'no-store' })
    .then((r) => r.json())
    .then((d) => { const b = document.getElementById('out3dAiPhotoBtn'); if (b) b.hidden = !d?.enabled; })
    .catch(() => { /* giữ nút ẩn */ });
  document.querySelectorAll('[data-mx-ai-close]').forEach((b) => b.addEventListener('click', closeAiPhoto));
  document.getElementById('out3dAiPhoto')?.addEventListener('click', (e) => { if (e.target.id === 'out3dAiPhoto') closeAiPhoto(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.getElementById('out3dAiPhoto')?.hidden) closeAiPhoto();
  });

  document.querySelectorAll('[data-mx-pane]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pane = btn.getAttribute('data-mx-pane');
      document.querySelectorAll('[data-mx-pane]').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll('[data-mx-pane-body]').forEach((el) => {
        const active = el.getAttribute('data-mx-pane-body') === pane;
        el.classList.toggle('is-active', active);
        el.hidden = !active;
      });
    });
  });

  let searchTimer = null;
  document.getElementById('out3dSearch')?.addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      catalogSearch = e.target.value || '';
      renderCatalogGrid();
    }, 120);
  });
  document.getElementById('out3dSort')?.addEventListener('change', (e) => {
    catalogSort = e.target.value || 'featured';
    renderCatalogGrid();
  });

  document.querySelectorAll('[data-out3d-gender]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const g = btn.getAttribute('data-out3d-gender');
      if (g && g !== bodyState.gender) {
        bodyState.gender = g;
        syncSlidersUI();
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

  const onHWChange = async () => {
    const h = Number(document.getElementById('out3dHeight')?.value || 170);
    const w = Number(document.getElementById('out3dWeight')?.value || 65);
    const res = computeAnthropometrics(h, w, lastRatios);
    bodyState.heightCm = h;
    bodyState.weightKg = w;
    bodyState.measurements = res.measurements;
    bodyState.morphTargets = res.morphTargets;
    bodyState.skinHex = res.skinHex;
    bodyState.nguonDuLieu = 'slider';
    syncSlidersUI();
    await applyMorphsAndSync(false);
  };
  document.getElementById('out3dHeight')?.addEventListener('input', onHWChange);
  document.getElementById('out3dWeight')?.addEventListener('input', onHWChange);

  const morphInputs = [
    ['out3dMorphFat', 'Fat'],
    ['out3dMorphThin', 'Thin'],
    ['out3dMorphShoulder', 'ShoulderWidth'],
    ['out3dMorphChest', 'ChestSize'],
    ['out3dMorphWaist', 'WaistWidth'],
    ['out3dMorphHip', 'HipWidth']
  ];
  morphInputs.forEach(([elId, key]) => {
    document.getElementById(elId)?.addEventListener('input', async (e) => {
      bodyState.morphTargets[key] = Number(e.target.value);
      bodyState.nguonDuLieu = 'slider';
      // Ước lượng lại số đo cm theo morph sliders
      bodyState.measurements.shoulderCm = Number((38 + bodyState.morphTargets.ShoulderWidth * 12).toFixed(1));
      bodyState.measurements.chestCm = Number((84 + bodyState.morphTargets.ChestSize * 30 + bodyState.morphTargets.Fat * 6).toFixed(1));
      bodyState.measurements.waistCm = Number((68 + bodyState.morphTargets.WaistWidth * 32 + bodyState.morphTargets.Fat * 8).toFixed(1));
      bodyState.measurements.hipCm = Number((86 + bodyState.morphTargets.HipWidth * 28 + bodyState.morphTargets.Fat * 6).toFixed(1));
      syncSlidersUI();
      await applyMorphsAndSync(false);
    });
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
    } catch {
      if (typeof showCartToast === 'function') showCartToast('Đã lưu số đo trên trình duyệt này!', true);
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
}

document.addEventListener('DOMContentLoaded', initOutfitStudio3D);
