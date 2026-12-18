import { TurntableStudio25D, STUDIO_ANGLES } from './turntable-compositor.js';

const SLOT_ORDER = ['top', 'bottom', 'shoes', 'accessory'];
const SLOT_LABELS = {
  top: 'Áo',
  bottom: 'Quần',
  shoes: 'Giày',
  accessory: 'Phụ kiện'
};

const PODIUM_BUTTON_ANGLES = [0, 45, 90, 180, 315];
const BODY_STORAGE_KEY = 'doancoso_studio25d_body_v1';

const DEFAULT_BODY_BY_GENDER = {
  female: {
    gender: 'female',
    heightCm: 165,
    weightKg: 53,
    chestCm: 84,
    waistCm: 64,
    hipCm: 90,
    skinTone: '#E8C3A9',
    skinHex: '#E8C3A9'
  },
  male: {
    gender: 'male',
    heightCm: 175,
    weightKg: 68,
    chestCm: 96,
    waistCm: 78,
    hipCm: 94,
    skinTone: '#E2B496',
    skinHex: '#E2B496'
  }
};

let studio = null;
let catalog = [];
let geminiConfigured = false;
let activeCategory = 'all';
let searchQuery = '';
let filterByGender = true;
let customCwhLocked = false;
let cachedUserPhotoDataUrl = null;
let openPopoverSlot = null;

const bodyState = { ...DEFAULT_BODY_BY_GENDER.female };

const wornSlots = {
  top: null,       // { product, variant }
  bottom: null,
  shoes: null,
  accessory: null
};

let starterOutfitSnapshot = null;
let advisorSlot = 'top';
let advisorDebounceTimer = 0;
let advisorAbortCtrl = null;
let advisorHasRenderedOnce = false;
let bodyMorphRaf = 0;

/* ==========================================================================
   UTILITY & NORMALIZATION HELPERS
   ========================================================================== */

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripDiacritics(str) {
  return String(str ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

function formatVnd(amount) {
  const num = Math.round(Number(amount) || 0);
  return `${num.toLocaleString('vi-VN')} ₫`;
}

function normalizeGenderKey(raw) {
  const s = stripDiacritics(raw).trim();
  if (s === 'female' || s === 'nu' || s === 'f' || s === 'women' || s === 'woman') return 'female';
  if (s === 'male' || s === 'nam' || s === 'm' || s === 'men' || s === 'man') return 'male';
  return 'unisex';
}

function isGenericDefaultColorName(name) {
  const n = stripDiacritics(name).trim();
  return !n || n === 'mac dinh' || n === 'tieu chuan' || n === 'default' || n === 'standard';
}

function formatDisplayColorLabel(rawColor, colorLabel) {
  const lbl = String(colorLabel ?? '').trim();
  if (lbl && !isGenericDefaultColorName(lbl)) return lbl;
  const raw = String(rawColor ?? '').trim();
  if (raw && !isGenericDefaultColorName(raw)) return raw;
  return '';
}

function normalizeProductSlot(p) {
  const explicit = String(p?.slot || '').trim().toLowerCase();
  if (SLOT_ORDER.includes(explicit)) return explicit;

  const text = stripDiacritics(`${p?.loaiSanPham || ''} ${p?.tenSanPham || ''} ${p?.subType || ''}`);
  if (/\b(giay|sneaker|boot|bootie|loafer|sandal|cao got|dep|heels)\b/.test(text)) return 'shoes';
  if (/\b(phu kien|tui|balo|vi|that lung|belt|non|mu|hat|kinh|glasses|khan|dong ho|trang suc|bag)\b/.test(text)) return 'accessory';
  if (/\b(quan|jean|jeans|short|shorts|vay|chan vay|skirt|trousers|pants|kaki|jogger)\b/.test(text)) return 'bottom';
  return 'top';
}

function normalizeCatalogProduct(p) {
  if (!p) return null;
  const slot = normalizeProductSlot(p);
  const bienThes = Array.isArray(p.bienThes) ? p.bienThes.map((b) => ({
    maBienThe: Number(b.maBienThe ?? b.MaBienThe ?? 0),
    mauSac: String(b.mauSac ?? b.MauSac ?? '').trim(),
    kichThuoc: String(b.kichThuoc ?? b.KichThuoc ?? b.kichCo ?? b.KichCo ?? '').trim(),
    maMauHex: String(b.maMauHex ?? b.MaMauHex ?? '#D6D3D1').trim() || '#D6D3D1',
    hinhAnh: b.hinhAnh ?? b.HinhAnh ?? null,
    gia: Number(b.gia ?? b.Gia ?? p.gia ?? p.Gia ?? 0),
    tonKho: typeof (b.tonKho ?? b.TonKho) === 'number' ? Number(b.tonKho ?? b.TonKho) : 50
  })) : [];

  const mainImg = String(p.hinhAnh ?? p.HinhAnh ?? '/images/no-image.png').trim() || '/images/no-image.png';
  const rawAngles = p.angles || p.Angles || {};

  return {
    ...p,
    maSanPham: Number(p.maSanPham ?? p.MaSanPham ?? 0),
    tenSanPham: String(p.tenSanPham ?? p.TenSanPham ?? 'Sản phẩm').trim(),
    gia: Number(p.gia ?? p.Gia ?? 0),
    hinhAnh: mainImg,
    loaiSanPham: String(p.loaiSanPham ?? p.LoaiSanPham ?? 'Thời trang').trim(),
    gioiTinh: String(p.gioiTinh ?? p.GioiTinh ?? 'Unisex').trim(),
    genderKey: normalizeGenderKey(p.gioiTinh ?? p.GioiTinh),
    slot,
    subType: String(p.subType ?? p.SubType ?? slot).trim(),
    chatLieu: String(p.chatLieu ?? p.ChatLieu ?? '').trim(),
    formDang: String(p.formDang ?? p.FormDang ?? '').trim(),
    angles: {
      front: rawAngles.front || mainImg,
      quarter: rawAngles.quarter || rawAngles.front || mainImg,
      side: rawAngles.side || rawAngles.quarter || rawAngles.front || mainImg,
      back: rawAngles.back || rawAngles.front || mainImg
    },
    bienThes,
    searchIndex: stripDiacritics(
      `${p.tenSanPham ?? ''} ${p.loaiSanPham ?? ''} ${p.chatLieu ?? ''} ${p.formDang ?? ''} ${p.subType ?? ''}`
    )
  };
}

function getUniqueProductColors(product) {
  const list = [];
  const seen = new Set();
  for (const bt of (product?.bienThes || [])) {
    const key = stripDiacritics(bt.mauSac || bt.maMauHex);
    if (!seen.has(key)) {
      seen.add(key);
      list.push({
        mauSac: bt.mauSac,
        maMauHex: bt.maMauHex || '#D6D3D1',
        sampleVariant: bt
      });
    }
  }
  return list;
}

function getSizesForColor(product, colorName) {
  const bts = product?.bienThes || [];
  const targetColor = stripDiacritics(colorName);
  const matching = targetColor
    ? bts.filter((b) => stripDiacritics(b.mauSac) === targetColor)
    : bts;
  const source = matching.length > 0 ? matching : bts;
  const seen = new Set();
  const sizes = [];
  for (const b of source) {
    const sz = b.kichThuoc || 'Freesize';
    const key = sz.toUpperCase();
    if (!seen.has(key)) {
      seen.add(key);
      sizes.push({ size: sz, variant: b });
    }
  }
  return sizes;
}

function resolveBestVariant(product, { variantId = 0, colorName = null, sizeCode = null } = {}) {
  const bts = product?.bienThes || [];
  if (!bts.length) return null;

  if (variantId > 0) {
    const exactId = bts.find((b) => b.maBienThe === Number(variantId));
    if (exactId) return exactId;
  }

  const cNorm = colorName ? stripDiacritics(colorName).trim() : '';
  const sNorm = sizeCode ? String(sizeCode).trim().toUpperCase() : '';

  if (cNorm && sNorm) {
    const exactBoth = bts.find(
      (b) => stripDiacritics(b.mauSac).trim() === cNorm && b.kichThuoc.toUpperCase() === sNorm && b.tonKho > 0
    ) || bts.find(
      (b) => stripDiacritics(b.mauSac).trim() === cNorm && b.kichThuoc.toUpperCase() === sNorm
    );
    if (exactBoth) return exactBoth;
  }

  if (cNorm) {
    const byColor = bts.find((b) => stripDiacritics(b.mauSac).trim() === cNorm && b.tonKho > 0)
      || bts.find((b) => stripDiacritics(b.mauSac).trim() === cNorm);
    if (byColor) return byColor;
  }

  if (sNorm) {
    const bySize = bts.find((b) => b.kichThuoc.toUpperCase() === sNorm && b.tonKho > 0)
      || bts.find((b) => b.kichThuoc.toUpperCase() === sNorm);
    if (bySize) return bySize;
  }

  // Estimate sensible default size from user's live BMI / height when picking fresh
  const idealSize = estimateIdealSizeLabel(product.slot);
  if (idealSize) {
    const byIdeal = bts.find((b) => b.kichThuoc.toUpperCase() === idealSize && b.tonKho > 0);
    if (byIdeal) return byIdeal;
  }

  return bts.find((b) => b.tonKho > 0) || bts[0];
}

function estimateIdealSizeLabel(slot) {
  const h = bodyState.heightCm;
  const w = bodyState.weightKg;
  const isFemale = bodyState.gender === 'female';

  if (slot === 'shoes') {
    if (isFemale) {
      if (h < 156) return '36';
      if (h < 163) return '37';
      if (h < 170) return '38';
      return '39';
    }
    if (h < 166) return '40';
    if (h < 173) return '41';
    if (h < 180) return '42';
    return '43';
  }

  if (slot === 'accessory') return 'FREESIZE';

  const bmi = w / Math.pow(h / 100, 2);
  if (isFemale) {
    if (w < 48 || bmi < 18.5) return 'S';
    if (w <= 57 && bmi <= 22.2) return 'M';
    if (w <= 66) return 'L';
    return 'XL';
  }
  if (w < 58 || bmi < 19.2) return 'S';
  if (w <= 69 && bmi <= 23.2) return 'M';
  if (w <= 80) return 'L';
  return 'XL';
}

/* ==========================================================================
   ANTHROPOMETRICS & BODY STATE
   ========================================================================== */

function computeBmiInfo(heightCm, weightKg) {
  const hM = Math.max(1.2, Number(heightCm) / 100);
  const bmi = Number((Number(weightKg) / (hM * hM)).toFixed(1));
  let label = 'Cân đối';
  if (bmi < 18.5) label = 'Thon mảnh';
  else if (bmi < 23.0) label = 'Cân đối';
  else if (bmi < 25.0) label = 'Đầy đặn';
  else label = 'Đậm người';
  return { bmi, label };
}

function estimateCwhFromHeightWeight(gender, heightCm, weightKg) {
  const isFemale = gender === 'female';
  const ref = isFemale ? DEFAULT_BODY_BY_GENDER.female : DEFAULT_BODY_BY_GENDER.male;
  const refBmi = ref.weightKg / Math.pow(ref.heightCm / 100, 2);
  const bmi = weightKg / Math.pow(heightCm / 100, 2);
  const dBmi = bmi - refBmi;
  const dH = heightCm - ref.heightCm;

  const chestCm = Math.round(
    Math.max(68, Math.min(132, ref.chestCm + dBmi * (isFemale ? 2.2 : 2.4) + dH * 0.14))
  );
  const waistCm = Math.round(
    Math.max(50, Math.min(122, ref.waistCm + dBmi * (isFemale ? 2.4 : 2.7) + dH * 0.10))
  );
  const hipCm = Math.round(
    Math.max(74, Math.min(136, ref.hipCm + dBmi * (isFemale ? 2.3 : 2.0) + dH * 0.14))
  );
  return { chestCm, waistCm, hipCm };
}

function estimateShoulderCm(gender, heightCm, weightKg) {
  const base = gender === 'female' ? 37.5 : 43.0;
  const refH = gender === 'female' ? 165 : 175;
  const refW = gender === 'female' ? 53 : 68;
  return Number((base + (heightCm - refH) * 0.11 + (weightKg - refW) * 0.08).toFixed(1));
}

function loadSavedBodyLocal() {
  try {
    const raw = localStorage.getItem(BODY_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveBodyLocal() {
  try {
    localStorage.setItem(BODY_STORAGE_KEY, JSON.stringify({
      ...bodyState,
      customCwhLocked,
      savedAt: Date.now()
    }));
  } catch { /* ignore */ }
}

function applyProfileToBodyState(profile) {
  if (!profile) return false;
  const gKey = normalizeGenderKey(profile.gioiTinh ?? profile.gender);
  const h = Number(profile.chieuCaoCm ?? profile.heightCm ?? 0);
  const w = Number(profile.canNangKg ?? profile.weightKg ?? 0);
  if (h < 135 || w < 35) return false;

  if (gKey === 'female' || gKey === 'male') {
    bodyState.gender = gKey;
  }
  bodyState.heightCm = Math.min(195, Math.max(145, Math.round(h)));
  bodyState.weightKg = Math.min(115, Math.max(40, Math.round(w)));

  const est = estimateCwhFromHeightWeight(bodyState.gender, bodyState.heightCm, bodyState.weightKg);
  const c = Number(profile.vongNgucCm ?? profile.chestCm ?? 0);
  const wa = Number(profile.vongEoCm ?? profile.waistCm ?? 0);
  const hi = Number(profile.vongHongCm ?? profile.hipCm ?? 0);

  bodyState.chestCm = c >= 68 ? Math.round(c) : est.chestCm;
  bodyState.waistCm = wa >= 50 ? Math.round(wa) : est.waistCm;
  bodyState.hipCm = hi >= 72 ? Math.round(hi) : est.hipCm;
  if (profile.tongDa) {
    const td = String(profile.tongDa).trim();
    bodyState.skinTone = td;
    if (td.startsWith('#')) bodyState.skinHex = td;
  }
  return true;
}

function syncBodyControlsUI() {
  const hSlider = document.getElementById('s25dHeightSlider');
  const wSlider = document.getElementById('s25dWeightSlider');
  const hVal = document.getElementById('s25dHeightVal');
  const wVal = document.getElementById('s25dWeightVal');
  const bmiTag = document.getElementById('s25dBmiTag');
  const cwhSummary = document.getElementById('s25dCwhSummary');
  const chestIn = document.getElementById('s25dChestInput');
  const waistIn = document.getElementById('s25dWaistInput');
  const hipIn = document.getElementById('s25dHipInput');

  if (hSlider) hSlider.value = String(bodyState.heightCm);
  if (wSlider) wSlider.value = String(bodyState.weightKg);
  if (hVal) hVal.textContent = `${bodyState.heightCm} cm`;
  if (wVal) wVal.textContent = `${bodyState.weightKg} kg`;

  const { bmi, label } = computeBmiInfo(bodyState.heightCm, bodyState.weightKg);
  if (bmiTag) bmiTag.textContent = `BMI ${bmi.toFixed(1)} · ${label}`;
  if (cwhSummary) cwhSummary.textContent = `${bodyState.chestCm} · ${bodyState.waistCm} · ${bodyState.hipCm}`;

  if (chestIn && document.activeElement !== chestIn) chestIn.value = String(bodyState.chestCm);
  if (waistIn && document.activeElement !== waistIn) waistIn.value = String(bodyState.waistCm);
  if (hipIn && document.activeElement !== hipIn) hipIn.value = String(bodyState.hipCm);

  syncPersonaButtonsUI();
  syncGenderScopeButtonUI();
}

function syncPersonaButtonsUI() {
  const st = studio?.getState?.() || {};
  const isPhoto = Boolean(st.isUserPhoto);
  const activePersona = isPhoto ? 'photo' : bodyState.gender;

  document.querySelectorAll('[data-s25d-persona]').forEach((btn) => {
    const key = btn.getAttribute('data-s25d-persona');
    const active = key === activePersona;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  const viewport = document.getElementById('s25dStageViewport');
  const clearPhotoBtn = document.getElementById('s25dClearPhotoBtn');
  const angleGroup = document.getElementById('s25dAngleGroup');
  const angleHint = document.getElementById('s25dAngleHint');
  const photoBanner = document.getElementById('s25dUserPhotoBanner');
  const autoSpinBtn = document.getElementById('s25dAutoSpinBtn');

  viewport?.classList.toggle('is-user-photo', isPhoto);
  clearPhotoBtn?.classList.toggle('d-none', !isPhoto);
  angleGroup?.classList.toggle('d-none', isPhoto);
  angleHint?.classList.toggle('d-none', isPhoto);
  photoBanner?.classList.toggle('d-none', !isPhoto);
  if (autoSpinBtn) {
    autoSpinBtn.disabled = isPhoto;
    if (isPhoto) {
      autoSpinBtn.classList.remove('is-active');
      autoSpinBtn.setAttribute('aria-pressed', 'false');
    }
  }
}

function syncGenderScopeButtonUI() {
  const btn = document.getElementById('s25dGenderScopeBtn');
  if (!btn) return;
  if (!filterByGender) {
    btn.textContent = 'Mọi giới tính';
    btn.classList.add('is-all');
  } else {
    btn.textContent = bodyState.gender === 'female' ? 'Đồ Nữ' : 'Đồ Nam';
    btn.classList.remove('is-all');
  }
}

/* ==========================================================================
   LASER SCAN-LINE WIPE & STAGE STATUS SYNC
   ========================================================================== */

let uiSweepTimer = 0;
function triggerUiLaserWipeFallback(itemLabel = '') {
  // When TurntableStudio25D is active, it drives the dual-buffer clip-path wipe & status pill natively
  if (studio) return;

  const overlay = document.getElementById('s25dLaserOverlay');
  const pill = document.getElementById('s25dTryingPill');

  if (itemLabel && pill && !pill.textContent) {
    pill.textContent = `Đang thử: ${itemLabel}`;
    pill.classList.add('is-visible');
    window.setTimeout(() => {
      if (pill.textContent === `Đang thử: ${itemLabel}`) {
        pill.classList.remove('is-visible');
      }
    }, 950);
  }

  if (overlay && !overlay.classList.contains('is-active') && !overlay.classList.contains('is-scanning')) {
    overlay.classList.remove('is-ui-sweeping');
    void overlay.offsetWidth;
    overlay.classList.add('is-ui-sweeping');
    if (uiSweepTimer) clearTimeout(uiSweepTimer);
    uiSweepTimer = window.setTimeout(() => {
      overlay.classList.remove('is-ui-sweeping');
    }, 680);
  }
}

function syncStageChromeFromStudio(stateOverride = null) {
  const st = stateOverride || studio?.getState?.() || {};

  // Undo button
  const undoBtn = document.getElementById('s25dUndoBtn');
  if (undoBtn) undoBtn.disabled = !Boolean(st.canUndo ?? studio?.canUndo);

  // Auto-spin button
  const spinBtn = document.getElementById('s25dAutoSpinBtn');
  if (spinBtn && !st.isUserPhoto) {
    const spinning = Boolean(st.isAutoSpinning);
    spinBtn.classList.toggle('is-active', spinning);
    spinBtn.setAttribute('aria-pressed', String(spinning));
  }

  // Ruler button
  const rulerBtn = document.getElementById('s25dRulerBtn');
  if (rulerBtn && typeof st.showRuler === 'boolean') {
    rulerBtn.classList.toggle('is-active', st.showRuler);
    rulerBtn.setAttribute('aria-pressed', String(st.showRuler));
  }

  // Gemini toggle & badge
  const autoToggle = document.getElementById('s25dGeminiAutoToggle');
  if (autoToggle && typeof st.useGeminiAi === 'boolean') {
    autoToggle.checked = st.useGeminiAi;
  }

  const runBtn = document.getElementById('s25dGeminiRunBtn');
  const modeBadge = document.getElementById('s25dRenderModeBadge');
  const modeText = document.getElementById('s25dRenderModeText');

  const isBusy = Boolean(st.geminiBusy);
  const isGeminiMode = st.renderMode === 'gemini-ai';

  if (runBtn) {
    runBtn.disabled = isBusy || !hasAnyWornSlot();
  }
  if (modeBadge && modeText) {
    modeBadge.classList.toggle('is-gemini', isGeminiMode && !isBusy);
    modeBadge.classList.toggle('is-busy', isBusy);
    if (isBusy) {
      modeText.textContent = 'Đang dệt ảnh thật Gemini AI...';
    } else if (isGeminiMode) {
      modeText.textContent = 'Gemini AI Ảnh Thật';
    } else {
      modeText.textContent = '2.5D Đa góc tức thì';
    }
  }

  // Angle pills
  if (typeof st.angleDeg === 'number') {
    syncAngleBarUI(st.angleDeg);
  }

  syncPersonaButtonsUI();
}

function syncAngleBarUI(angleDeg) {
  const norm = ((Number(angleDeg) % 360) + 360) % 360;
  document.querySelectorAll('[data-s25d-angle]').forEach((btn) => {
    const deg = Number(btn.getAttribute('data-s25d-angle'));
    const active = deg === norm;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  const hintSpan = document.querySelector('#s25dAngleHint span');
  if (hintSpan) {
    hintSpan.textContent = PODIUM_BUTTON_ANGLES.includes(norm)
      ? 'Kéo ngang để xoay 360°'
      : `Góc ${norm}° · Kéo ngang để xoay 360°`;
  }
}

/* ==========================================================================
   LEFT CATALOG PICKER RENDERING
   ========================================================================== */

function getFilteredCatalog() {
  const q = stripDiacritics(searchQuery).trim();
  return catalog.filter((p) => {
    if (activeCategory !== 'all' && p.slot !== activeCategory) return false;
    if (filterByGender && p.genderKey !== 'unisex' && p.genderKey !== bodyState.gender) return false;
    if (q && !p.searchIndex.includes(q)) return false;
    return true;
  });
}

function renderCatalogGrid() {
  const grid = document.getElementById('s25dCatalogGrid');
  if (!grid) return;

  if (!catalog.length) {
    grid.innerHTML = '<p class="s25d-empty-note">Chưa tải được danh mục sản phẩm.</p>';
    return;
  }

  const items = getFilteredCatalog();
  if (!items.length) {
    grid.innerHTML = '<p class="s25d-empty-note">Không tìm thấy trang phục khớp bộ lọc. Hãy thử từ khóa khác hoặc mở rộng giới tính.</p>';
    return;
  }

  const frag = document.createDocumentFragment();
  items.slice(0, 120).forEach((p) => {
    const isWorn = wornSlots[p.slot]?.product?.maSanPham === p.maSanPham;
    const colors = getUniqueProductColors(p);
    const visibleDots = colors.slice(0, 4);
    const extraCount = Math.max(0, colors.length - 4);

    const card = document.createElement('button');
    card.type = 'button';
    card.className = `s25d-pcard${isWorn ? ' is-worn' : ''}`;
    card.setAttribute('data-pcard-id', String(p.maSanPham));
    card.setAttribute('aria-pressed', String(isWorn));
    card.innerHTML = `
      <div class="s25d-pcard-media">
        ${isWorn ? '<span class="s25d-pcard-worn-badge">Đang mặc</span>' : ''}
        <img src="${escapeHtml(p.hinhAnh)}"
             alt="${escapeHtml(p.tenSanPham)}"
             class="s25d-pcard-img"
             loading="lazy"
             decoding="async"
             onerror="this.src='/images/no-image.png'" />
      </div>
      <div class="s25d-pcard-body">
        <span class="s25d-pcard-name" title="${escapeHtml(p.tenSanPham)}">${escapeHtml(p.tenSanPham)}</span>
        <div class="s25d-pcard-foot">
          <span class="s25d-pcard-price">${formatVnd(p.gia)}</span>
          <span class="s25d-pcard-dots" aria-hidden="true">
            ${visibleDots.map((c) => `<span class="s25d-color-dot-mini" style="background:${escapeHtml(c.maMauHex)};" title="${escapeHtml(c.mauSac)}"></span>`).join('')}
            ${extraCount > 0 ? `<span class="s25d-color-more">+${extraCount}</span>` : ''}
          </span>
        </div>
      </div>
    `;
    frag.appendChild(card);
  });

  grid.innerHTML = '';
  grid.appendChild(frag);
}

function setActiveCatalogTab(catKey) {
  activeCategory = catKey || 'all';
  document.querySelectorAll('[data-s25d-cat]').forEach((tab) => {
    const active = tab.getAttribute('data-s25d-cat') === activeCategory;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  renderCatalogGrid();
}

/* ==========================================================================
   OUTFIT DRESSING, MINI-STACK & RIGHT "BỘ ĐỒ CỦA BẠN"
   ========================================================================== */

function hasAnyWornSlot() {
  return SLOT_ORDER.some((s) => Boolean(wornSlots[s]?.product));
}

function cloneWornSlotsMap() {
  const out = {};
  for (const s of SLOT_ORDER) {
    out[s] = wornSlots[s]?.product
      ? { product: wornSlots[s].product, variant: wornSlots[s].variant }
      : null;
  }
  return out;
}

function syncWornSlotsFromStudio() {
  const studioSlots = studio?.getSlots?.();
  if (!studioSlots) return;
  for (const s of SLOT_ORDER) {
    const entry = studioSlots[s];
    if (!entry) {
      wornSlots[s] = null;
    } else if (entry.product) {
      wornSlots[s] = {
        product: entry.product,
        variant: entry.variant || resolveBestVariant(entry.product)
      };
    } else if (entry.maSanPham) {
      const norm = catalog.find((c) => c.maSanPham === Number(entry.maSanPham)) || normalizeCatalogProduct(entry);
      wornSlots[s] = { product: norm, variant: resolveBestVariant(norm) };
    }
  }
}

async function dressProductInSlot(product, opts = {}) {
  if (!product) return;
  const slot = opts.slot || product.slot || normalizeProductSlot(product);
  const variant = opts.variant || resolveBestVariant(product, {
    variantId: opts.variantId,
    colorName: opts.colorName,
    sizeCode: opts.sizeCode
  });

  wornSlots[slot] = { product, variant };
  advisorSlot = slot;
  openPopoverSlot = null;

  renderYourLookPanel();
  renderMiniSlotsStack();
  renderCatalogGrid();
  scheduleAiAdvisor(90);

  const label = product.tenSanPham;
  if (!opts.skipScan) {
    triggerUiLaserWipeFallback(label);
  }

  if (studio) {
    studio.setSlot(slot, product, variant, {
      itemLabel: label,
      skipScan: Boolean(opts.skipScan),
      skipUndo: Boolean(opts.skipUndo)
    }).then(() => {
      syncStageChromeFromStudio();
    }).catch(() => {
      syncStageChromeFromStudio();
    });
    syncStageChromeFromStudio();
  }
}

async function removeProductFromSlot(slot) {
  if (!wornSlots[slot]) return;
  const removedName = wornSlots[slot].product?.tenSanPham || SLOT_LABELS[slot];
  wornSlots[slot] = null;
  if (openPopoverSlot === slot) openPopoverSlot = null;

  if (advisorSlot === slot) {
    advisorSlot = SLOT_ORDER.find((s) => Boolean(wornSlots[s]?.product)) || 'top';
  }

  renderYourLookPanel();
  renderMiniSlotsStack();
  renderCatalogGrid();
  scheduleAiAdvisor(90);

  if (studio) {
    await studio.removeSlot(slot, { itemLabel: `Bỏ ${removedName}` });
    syncStageChromeFromStudio();
  }
}

function renderMiniSlotsStack() {
  const stack = document.getElementById('s25dMiniSlotsStack');
  const popover = document.getElementById('s25dMiniPopover');
  if (!stack) return;

  const focusedSlot = resolveActiveAdvisorSlot();
  stack.innerHTML = SLOT_ORDER.map((slot) => {
    const entry = wornSlots[slot];
    const label = SLOT_LABELS[slot];
    if (!entry?.product) {
      return `
        <button type="button"
                class="s25d-mini-slot is-empty"
                data-mini-slot="${slot}"
                title="Chọn ${escapeHtml(label)} từ tủ đồ"
                aria-label="Chưa chọn ${escapeHtml(label)}">
          <span class="s25d-mini-slot-empty-lbl">${escapeHtml(label)}</span>
        </button>
      `;
    }
    const p = entry.product;
    const v = entry.variant;
    const img = v?.hinhAnh || p.hinhAnh || '/images/no-image.png';
    const hex = v?.maMauHex || '#D6D3D1';
    const sz = v?.kichThuoc || '';
    const isFocused = focusedSlot === slot || openPopoverSlot === slot;
    return `
      <button type="button"
              class="s25d-mini-slot${isFocused ? ' is-focused' : ''}"
              data-mini-slot="${slot}"
              title="${escapeHtml(label)}: ${escapeHtml(p.tenSanPham)}"
              aria-label="${escapeHtml(label)} đang mặc: ${escapeHtml(p.tenSanPham)}">
        <img src="${escapeHtml(img)}" alt="${escapeHtml(p.tenSanPham)}" class="s25d-mini-slot-img" onerror="this.src='/images/no-image.png'" />
        ${sz ? `<span class="s25d-mini-slot-size">${escapeHtml(sz)}</span>` : ''}
        <span class="s25d-mini-slot-swatch" style="background:${escapeHtml(hex)};"></span>
      </button>
    `;
  }).join('');

  if (!popover) return;
  if (!openPopoverSlot || !wornSlots[openPopoverSlot]?.product) {
    popover.classList.add('d-none');
    popover.innerHTML = '';
    return;
  }

  const entry = wornSlots[openPopoverSlot];
  const p = entry.product;
  const v = entry.variant;
  const colors = getUniqueProductColors(p);
  const sizes = getSizesForColor(p, v?.mauSac);

  popover.classList.remove('d-none');
  popover.innerHTML = `
    <div class="s25d-mini-popover-head">
      <p class="s25d-mini-popover-title">${escapeHtml(p.tenSanPham)}</p>
      <button type="button" class="s25d-mini-popover-close" data-close-popover="1" aria-label="Đóng">&times;</button>
    </div>
    ${colors.length > 0 ? `
      <div class="s25d-color-picker">
        ${colors.map((c) => {
          const active = stripDiacritics(c.mauSac) === stripDiacritics(v?.mauSac);
          const disp = formatDisplayColorLabel(c.mauSac, c.mauSac) || 'Màu gốc';
          return `<button type="button"
                          class="s25d-color-swatch-btn${active ? ' is-active' : ''}"
                          style="background:${escapeHtml(c.maMauHex)};"
                          data-slot-color="${escapeHtml(openPopoverSlot)}"
                          data-color-val="${escapeHtml(c.mauSac)}"
                          title="${escapeHtml(disp)}"
                          aria-label="Màu ${escapeHtml(disp)}"></button>`;
        }).join('')}
      </div>
    ` : ''}
    <div class="d-flex align-items-center justify-content-between gap-2">
      ${sizes.length > 0 ? `
        <select class="s25d-size-select" data-slot-size="${escapeHtml(openPopoverSlot)}" aria-label="Chọn size ${escapeHtml(p.tenSanPham)}">
          ${sizes.map((s) => `<option value="${escapeHtml(s.size)}" ${s.size.toUpperCase() === String(v?.kichThuoc || '').toUpperCase() ? 'selected' : ''}>Size ${escapeHtml(s.size)}</option>`).join('')}
        </select>
      ` : '<span></span>'}
      <button type="button" class="s25d-inline-action" data-slot-remove="${escapeHtml(openPopoverSlot)}">Bỏ mặc</button>
    </div>
  `;
}

function renderYourLookPanel() {
  const listEl = document.getElementById('s25dLookSlots');
  const totalEl = document.getElementById('s25dTotalPrice');
  const buyBtn = document.getElementById('s25dBuyAllBtn');
  if (!listEl) return;

  let totalVnd = 0;
  let wornCount = 0;

  listEl.innerHTML = SLOT_ORDER.map((slot) => {
    const label = SLOT_LABELS[slot];
    const entry = wornSlots[slot];
    if (!entry?.product) {
      return `
        <div class="s25d-slot-row">
          <button type="button" class="s25d-slot-empty-btn" data-empty-pick-slot="${slot}">
            <span>Chưa chọn ${escapeHtml(label.toLowerCase())}</span>
            <span>Chọn ${escapeHtml(label.toLowerCase())} &rarr;</span>
          </button>
        </div>
      `;
    }

    const p = entry.product;
    const v = entry.variant;
    const unitPrice = Number(v?.gia || p.gia || 0);
    const thumb = v?.hinhAnh || p.hinhAnh || '/images/no-image.png';
    totalVnd += unitPrice;
    wornCount += 1;

    const colors = getUniqueProductColors(p);
    const sizes = getSizesForColor(p, v?.mauSac);

    return `
      <div class="s25d-slot-row s25d-look-row" data-worn-row="${slot}">
        <img src="${escapeHtml(thumb)}"
             alt="${escapeHtml(p.tenSanPham)}"
             class="s25d-slot-thumb"
             loading="lazy"
             onerror="this.src='/images/no-image.png'" />
        <div class="s25d-slot-main">
          <div class="s25d-slot-top-line">
            <div class="s25d-slot-title-wrap">
              <span class="s25d-slot-tag">${escapeHtml(label)}</span>
              <a href="/SanPham/Details/${p.maSanPham}" class="s25d-slot-link" title="${escapeHtml(p.tenSanPham)}">
                ${escapeHtml(p.tenSanPham)}
              </a>
            </div>
            <button type="button"
                    class="s25d-slot-remove"
                    data-slot-remove="${slot}"
                    title="Bỏ mặc ${escapeHtml(label.toLowerCase())}"
                    aria-label="Bỏ mặc ${escapeHtml(p.tenSanPham)}">&times;</button>
          </div>
          <div class="s25d-slot-controls">
            <div class="s25d-color-picker">
              ${colors.map((c) => {
                const active = stripDiacritics(c.mauSac) === stripDiacritics(v?.mauSac);
                const disp = formatDisplayColorLabel(c.mauSac, c.mauSac) || 'Màu chuẩn';
                return `<button type="button"
                                class="s25d-color-swatch-btn${active ? ' is-active' : ''}"
                                style="background:${escapeHtml(c.maMauHex)};"
                                data-slot-color="${slot}"
                                data-color-val="${escapeHtml(c.mauSac)}"
                                title="${escapeHtml(disp)}"
                                aria-label="Đổi màu ${escapeHtml(disp)}"
                                aria-pressed="${active}"></button>`;
              }).join('')}
            </div>
            <div class="s25d-size-price-group">
              ${sizes.length > 0 ? `
                <select class="s25d-size-select" data-slot-size="${slot}" aria-label="Kích cỡ ${escapeHtml(p.tenSanPham)}">
                  ${sizes.map((s) => `<option value="${escapeHtml(s.size)}" ${s.size.toUpperCase() === String(v?.kichThuoc || '').toUpperCase() ? 'selected' : ''}>${escapeHtml(s.size)}</option>`).join('')}
                </select>
              ` : ''}
              <span class="s25d-slot-price">${formatVnd(unitPrice)}</span>
            </div>
          </div>
        </div>
      </div>
    `;
  }).join('');

  if (totalEl) totalEl.textContent = formatVnd(totalVnd);
  if (buyBtn) {
    buyBtn.disabled = wornCount === 0;
    buyBtn.textContent = `Mua trọn bộ (${wornCount} món)`;
  }

  renderAdvisorSlotPills();
}

/* ==========================================================================
   STYLE & FIT — DB-DRIVEN AI ADVISOR & BETTER ALTERNATIVES
   ========================================================================== */

function resolveActiveAdvisorSlot() {
  if (wornSlots[advisorSlot]?.product) return advisorSlot;
  const firstWorn = SLOT_ORDER.find((s) => Boolean(wornSlots[s]?.product));
  if (firstWorn) {
    advisorSlot = firstWorn;
    return firstWorn;
  }
  return null;
}

function renderAdvisorSlotPills() {
  const pillsWrap = document.getElementById('s25dAdvisorSlotPills');
  if (!pillsWrap) return;

  const activeWornSlots = SLOT_ORDER.filter((s) => Boolean(wornSlots[s]?.product));
  if (activeWornSlots.length <= 1) {
    pillsWrap.classList.add('d-none');
    pillsWrap.innerHTML = '';
    return;
  }

  const current = resolveActiveAdvisorSlot();
  pillsWrap.classList.remove('d-none');
  pillsWrap.innerHTML = activeWornSlots.map((s) => {
    const active = s === current;
    return `
      <button type="button"
              class="s25d-ai-slot-pill${active ? ' is-active' : ''}"
              data-ai-slot-pill="${s}"
              aria-pressed="${active}">
        ${escapeHtml(SLOT_LABELS[s])}
      </button>
    `;
  }).join('');
}

function scheduleAiAdvisor(delayMs = 150) {
  if (advisorDebounceTimer) clearTimeout(advisorDebounceTimer);
  advisorDebounceTimer = window.setTimeout(() => {
    advisorDebounceTimer = 0;
    requestAiAdvisor();
  }, delayMs);
}

async function requestAiAdvisor() {
  const bodyEl = document.getElementById('s25dAdvisorBody');
  if (!bodyEl) return;

  renderAdvisorSlotPills();
  const slot = resolveActiveAdvisorSlot();
  const entry = slot ? wornSlots[slot] : null;
  const product = entry?.product;
  const variant = entry?.variant;

  if (!product?.maSanPham) {
    if (advisorAbortCtrl) {
      advisorAbortCtrl.abort();
      advisorAbortCtrl = null;
    }
    bodyEl.classList.remove('is-loading');
    bodyEl.innerHTML = '<p class="s25d-empty-note" style="padding:14px 0;">Chọn một món đồ từ tủ đồ bên trái để xem phân tích độ vừa và phong cách theo hồ sơ của bạn.</p>';
    return;
  }

  if (advisorAbortCtrl) advisorAbortCtrl.abort();
  const ctrl = new AbortController();
  advisorAbortCtrl = ctrl;

  if (!advisorHasRenderedOnce) {
    bodyEl.innerHTML = `
      <div class="s25d-ai-loading">
        <span class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></span>
        <span>Đang phân tích số đo và lịch sử mua hàng...</span>
      </div>
    `;
  } else {
    bodyEl.classList.add('is-loading');
  }

  const pairedSlot = SLOT_ORDER.find((s) => s !== slot && wornSlots[s]?.product);
  const pairedProductId = pairedSlot ? Number(wornSlots[pairedSlot].product.maSanPham) : null;
  const selectedColor = variant?.mauSac || '';
  const selectedSize = variant?.kichThuoc || '';
  const genderVn = bodyState.gender === 'female' ? 'Nữ' : 'Nam';

  const payload = {
    maSanPham: Number(product.maSanPham),
    mauSac: selectedColor,
    kichCo: selectedSize,
    pairedProductId,
    gender: genderVn,
    heightCm: Number(bodyState.heightCm),
    weightKg: Number(bodyState.weightKg),
    chestCm: Number(bodyState.chestCm),
    waistCm: Number(bodyState.waistCm),
    hipCm: Number(bodyState.hipCm),
    skinTone: bodyState.skinTone,
    liveBody: {
      gioiTinh: bodyState.gender,
      chieuCaoCm: Number(bodyState.heightCm),
      canNangKg: Number(bodyState.weightKg),
      rongVaiCm: estimateShoulderCm(bodyState.gender, bodyState.heightCm, bodyState.weightKg),
      vongNgucCm: Number(bodyState.chestCm),
      vongEoCm: Number(bodyState.waistCm),
      vongHongCm: Number(bodyState.hipCm),
      maMauDaHex: bodyState.skinHex
    }
  };

  try {
    const csrfToken = document.querySelector('#s25dTokenWrap input[name="__RequestVerificationToken"], input[name="__RequestVerificationToken"]')?.value || '';
    const headers = { 'Content-Type': 'application/json' };
    if (csrfToken) headers.RequestVerificationToken = csrfToken;

    const res = await fetch('/api/tryon3d/ai-advisor', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: ctrl.signal
    });

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (ctrl.signal.aborted) return;

    const evaluation = data?.evaluation || data?.result || data;
    if (!evaluation || data?.success === false) {
      throw new Error(data?.message || 'Chưa nhận được kết quả đánh giá.');
    }

    advisorHasRenderedOnce = true;
    bodyEl.classList.remove('is-loading');
    renderAiAdvisorEvaluation(bodyEl, slot, entry, evaluation);
  } catch (err) {
    if (err?.name === 'AbortError') return;
    bodyEl.classList.remove('is-loading');
    bodyEl.innerHTML = '<p class="s25d-empty-note" style="padding:12px 0;">Tạm thời chưa tải được phân tích AI. Bạn vẫn có thể chọn kích cỡ và phối đồ trực tiếp trên sân khấu.</p>';
  }
}

function renderSubScoreMetricRow(label, rawVal, fallbackVal) {
  const pct = Math.max(0, Math.min(100, Math.round(Number(rawVal ?? fallbackVal ?? 80))));
  const isGood = pct >= 78;
  const iconHtml = isGood
    ? `<span class="s25d-metric-check" aria-hidden="true">
         <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2">
           <path d="M2.5 6.2L5 8.7L9.5 3.5" stroke-linecap="round" stroke-linejoin="round" />
         </svg>
       </span>`
    : '<span class="s25d-metric-amber" aria-hidden="true"></span>';

  return `
    <div class="s25d-subscore-row">
      <div class="s25d-subscore-top">
        <span class="s25d-subscore-label">${iconHtml}<span>${escapeHtml(label)}</span></span>
        <span class="s25d-subscore-pct">${pct}%</span>
      </div>
      <div class="s25d-subscore-track" aria-hidden="true">
        <div class="s25d-subscore-fill${isGood ? '' : ' is-caution'}" style="width:${pct}%;"></div>
      </div>
    </div>
  `;
}

function renderAiAdvisorEvaluation(bodyEl, slot, entry, rawEval) {
  const product = entry?.product;
  const variant = entry?.variant;
  if (!product) return;

  const fitScore = Math.max(
    0,
    Math.min(100, Math.round(Number(rawEval.fitScore ?? rawEval.FitScore ?? rawEval.score ?? rawEval.Score ?? rawEval.matchScore ?? 78)))
  );

  const sizeFitScore = rawEval.sizeFitScore ?? rawEval.SizeFitScore ?? fitScore;
  const styleMatchScore = rawEval.styleMatchScore ?? rawEval.StyleMatchScore ?? fitScore;
  const bodyHarmonyScore = rawEval.bodyHarmonyScore ?? rawEval.BodyHarmonyScore ?? fitScore;

  const rawVerdict = String(rawEval.verdict ?? rawEval.Verdict ?? '').toLowerCase();
  let verdictMod = 'suitable';
  let verdictShort = 'Phù hợp';
  if (rawVerdict === 'not_suitable' || rawVerdict === 'unsuitable' || (!rawVerdict && fitScore < 62)) {
    verdictMod = 'unsuitable';
    verdictShort = 'Chưa phù hợp';
  } else if (rawVerdict === 'caution' || rawVerdict === 'warning' || (!rawVerdict && fitScore < 78)) {
    verdictMod = 'caution';
    verdictShort = 'Lưu ý';
  }

  const currentSize = String(variant?.kichThuoc || '').trim();
  const colorDisplay = formatDisplayColorLabel(variant?.mauSac, rawEval.selectedColorLabel ?? rawEval.SelectedColorLabel);
  const subjectParts = [SLOT_LABELS[slot], product.tenSanPham, colorDisplay, currentSize ? `Size ${currentSize}` : ''].filter(Boolean);

  // Profile context
  const ps = rawEval.profileSummary || rawEval.ProfileSummary || {};
  const profileSource = String(ps.profileSource ?? ps.ProfileSource ?? 'live_session');
  const isAuthenticated = Boolean(ps.isAuthenticated ?? ps.IsAuthenticated ?? (profileSource === 'database_account'));
  const customerName = String(ps.customerName ?? ps.CustomerName ?? ps.hoTen ?? '').trim();
  const orderCount = Number(ps.orderCount ?? ps.OrderCount ?? 0);
  const prefCats = ps.topCategories || ps.TopCategories || ps.preferredCategories;
  const styleTag = String(
    ps.styleTag ?? ps.StyleTag ?? (Array.isArray(prefCats) && prefCats.length ? prefCats.slice(0, 2).join(', ') : '')
  ).trim();
  const missingHint = String(ps.missingProfileHint ?? ps.MissingProfileHint ?? '').trim();

  let profileHintHtml = '';
  if (!isAuthenticated || missingHint) {
    const returnUrl = encodeURIComponent(window.location.pathname + window.location.search);
    const actionHtml = !isAuthenticated
      ? `<a href="/Auth/Login?returnUrl=${returnUrl}" class="s25d-inline-action">Đăng nhập</a>`
      : `<a href="/KhachHangs/Profile" class="s25d-inline-action">Hồ sơ cá nhân</a>`;
    profileHintHtml = `
      <div class="s25d-profile-hint">
        <span>${escapeHtml(missingHint || 'Đăng nhập để đối chiếu đơn hàng đã mua và đánh giá cá nhân.')}</span>
        <span>${actionHtml} · <button type="button" class="s25d-inline-action" data-ai-save-body="1">Lưu số đo</button></span>
      </div>
    `;
  }

  // Recommended size quick action
  const recSizeRaw = String(rawEval.recommendedSize ?? rawEval.RecommendedSize ?? '').trim();
  const hasRecVariant = recSizeRaw && (product.bienThes || []).some(
    (b) => b.kichThuoc.toUpperCase() === recSizeRaw.toUpperCase() && b.tonKho > 0
  );
  const showQuickSize = Boolean(hasRecVariant && recSizeRaw.toUpperCase() !== currentSize.toUpperCase());

  // Concrete DB reasons
  const aiNarrative = String(rawEval.aiNarrative ?? rawEval.AiNarrative ?? '').trim();
  const rawReasons = Array.isArray(rawEval.reasons ?? rawEval.Reasons) ? (rawEval.reasons ?? rawEval.Reasons) : [];
  const rank = { issue: 0, warning: 1, positive: 2 };
  const reasons = rawReasons
    .map((r, idx) => {
      if (typeof r === 'string') return { type: 'positive', title: '', detail: r, idx };
      const t = String(r.type ?? r.Type ?? 'positive').toLowerCase();
      const normType = (t === 'issue' || t === 'error' || t === 'negative') ? 'issue'
        : (t === 'warning' || t === 'caution') ? 'warning'
        : 'positive';
      return {
        type: normType,
        title: String(r.title ?? r.Title ?? '').trim(),
        detail: String(r.detail ?? r.Detail ?? '').trim(),
        idx
      };
    })
    .filter((r) => r.title || r.detail)
    .sort((a, b) => (rank[a.type] - rank[b.type]) || (a.idx - b.idx));

  // Alternatives
  const rawAlts = Array.isArray(rawEval.alternatives ?? rawEval.Alternatives) ? (rawEval.alternatives ?? rawEval.Alternatives) : [];

  bodyEl.innerHTML = `
    <div class="s25d-verdict-bar">
      <span class="s25d-verdict-badge s25d-verdict-badge--${verdictMod}">
        <span class="s25d-verdict-dot" aria-hidden="true"></span>
        <span>${escapeHtml(verdictShort)} · ${fitScore}%</span>
      </span>
      ${recSizeRaw ? `<span class="s25d-tag-chip">Size chuẩn: ${escapeHtml(recSizeRaw)}</span>` : ''}
    </div>

    <p class="s25d-ai-subject" title="${escapeHtml(subjectParts.join(' · '))}">
      ${escapeHtml(subjectParts.join(' · '))}
    </p>

    <div class="s25d-subscores">
      ${renderSubScoreMetricRow('Vừa số đo cơ thể', sizeFitScore, fitScore)}
      ${renderSubScoreMetricRow('Hợp phong cách & lịch sử mua', styleMatchScore, fitScore)}
      ${renderSubScoreMetricRow('Tôn vóc dáng & tông da', bodyHarmonyScore, fitScore)}
    </div>

    ${showQuickSize ? `
      <button type="button"
              class="s25d-quicksize-btn"
              data-ai-quicksize="${escapeHtml(recSizeRaw)}"
              data-ai-quicksize-slot="${escapeHtml(slot)}">
        Đổi sang size ${escapeHtml(recSizeRaw)} phù hợp số đo
      </button>
    ` : ''}

    <div class="s25d-profile-box">
      <div class="s25d-profile-line">
        <span><strong>${escapeHtml(customerName || (isAuthenticated ? 'Tài khoản của bạn' : 'Khách thử đồ'))}</strong> · ${bodyState.heightCm} cm / ${bodyState.weightKg} kg</span>
        ${orderCount > 0 ? `<span class="s25d-tag-chip">${orderCount} đơn đã mua</span>` : ''}
        ${styleTag ? `<span class="s25d-tag-chip">${escapeHtml(styleTag)}</span>` : ''}
      </div>
      ${profileHintHtml}
    </div>

    ${aiNarrative ? `<p class="s25d-ai-narrative">${escapeHtml(aiNarrative)}</p>` : ''}

    ${reasons.length > 0 ? `
      <ul class="s25d-reasons-list s25d-scroll">
        ${reasons.map((r) => `
          <li class="s25d-reason-item s25d-reason-item--${r.type}">
            ${r.title ? `
              <div class="s25d-reason-title">
                <span class="s25d-reason-dot" aria-hidden="true"></span>
                <span>${escapeHtml(r.title)}</span>
              </div>
            ` : ''}
            ${r.detail ? `<div>${escapeHtml(r.detail)}</div>` : ''}
          </li>
        `).join('')}
      </ul>
    ` : ''}

    ${rawAlts.length > 0 ? `
      <div class="s25d-alts-wrap">
        <h3 class="s25d-alts-heading">
          <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <path d="M8 1L9.85 6.15L15 8L9.85 9.85L8 15L6.15 9.85L1 8L6.15 6.15L8 1Z" />
          </svg>
          <span>Gợi ý phù hợp hơn cho bạn</span>
        </h3>
        ${rawAlts.map((alt, idx) => {
          const altId = Number(alt.maSanPham ?? alt.MaSanPham ?? 0);
          const altName = String(alt.tenSanPham ?? alt.TenSanPham ?? 'Sản phẩm gợi ý').trim();
          const altPrice = Number(alt.gia ?? alt.Gia ?? 0);
          const altImg = String(alt.hinhAnh ?? alt.HinhAnh ?? '/images/no-image.png').trim() || '/images/no-image.png';
          const altRecSize = String(alt.recommendedSize ?? alt.RecommendedSize ?? '').trim();
          const altRecColorRaw = String(alt.recommendedColor ?? alt.RecommendedColor ?? '').trim();
          const altColorDisp = formatDisplayColorLabel(altRecColorRaw, alt.recommendedColorLabel ?? alt.RecommendedColorLabel);
          const altScore = Math.round(Number(alt.matchScore ?? alt.MatchScore ?? alt.score ?? 0));
          const altWhy = String(alt.whyBetter ?? alt.WhyBetter ?? '').trim();
          const altSlotHint = String(alt.slot ?? alt.viTriMac3D ?? alt.ViTriMac3D ?? slot).trim();

          return `
            <div class="s25d-alt-card">
              <div class="s25d-alt-top">
                <img src="${escapeHtml(altImg)}"
                     alt="${escapeHtml(altName)}"
                     class="s25d-alt-thumb"
                     loading="lazy"
                     onerror="this.src='/images/no-image.png'" />
                <div class="s25d-alt-meta">
                  <div class="s25d-alt-title-row">
                    <span class="s25d-alt-name" title="${escapeHtml(altName)}">${escapeHtml(altName)}</span>
                    ${altScore > 0 ? `<span class="s25d-alt-score">${altScore}%</span>` : ''}
                  </div>
                  <div class="s25d-alt-sub">
                    <strong>${formatVnd(altPrice)}</strong>
                    ${altRecSize ? ` · Size <strong>${escapeHtml(altRecSize)}</strong>` : ''}
                    ${altColorDisp ? ` · ${escapeHtml(altColorDisp)}` : ''}
                  </div>
                </div>
              </div>
              ${altWhy ? `<p class="s25d-alt-why">${escapeHtml(altWhy)}</p>` : ''}
              <div class="s25d-alt-actions">
                <button type="button"
                        class="s25d-alt-try-btn"
                        data-s25d-try-alt="${idx}"
                        data-alt-id="${altId}"
                        data-alt-color="${escapeHtml(altRecColorRaw)}"
                        data-alt-size="${escapeHtml(altRecSize)}"
                        data-alt-slot="${escapeHtml(altSlotHint)}">
                  Thử mẫu này
                </button>
                ${altId > 0 ? `<a href="/SanPham/Details/${altId}" class="s25d-alt-detail-link">Chi tiết</a>` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    ` : ''}
  `;
}

/* ==========================================================================
   USER PERSONAL PHOTO UPLOAD & DRAG-AND-DROP
   ========================================================================== */

function readImageFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Không thể đọc tệp ảnh.'));
    reader.readAsDataURL(file);
  });
}

async function handleUserPhotoSelected(file) {
  if (!file || !file.type.startsWith('image/')) {
    if (typeof window.showCartToast === 'function') {
      window.showCartToast('Vui lòng chọn tệp hình ảnh hợp lệ (JPG, PNG, WebP).', false);
    }
    return;
  }

  try {
    triggerUiLaserWipeFallback('Ảnh cá nhân của bạn');
    const dataUrl = await readImageFileAsDataUrl(file);
    cachedUserPhotoDataUrl = dataUrl;

    if (studio) {
      await studio.setUserPhoto(file);
      syncStageChromeFromStudio();
    }
    if (typeof window.showCartToast === 'function') {
      window.showCartToast('Đã tải ảnh cá nhân lên sân khấu thử đồ.', true);
    }
  } catch (err) {
    if (typeof window.showCartToast === 'function') {
      window.showCartToast(err?.message || 'Không thể xử lý ảnh vừa tải lên.', false);
    }
  }
}

/* ==========================================================================
   DEFAULT STARTER OUTFIT & URL DEEP-LINKING
   ========================================================================== */

function pickGenderMatchingProduct(slot, preferredId = 0) {
  if (preferredId > 0) {
    const exact = catalog.find((p) => p.maSanPham === Number(preferredId));
    if (exact) return exact;
  }
  return catalog.find((p) => p.slot === slot && p.genderKey === bodyState.gender)
    || catalog.find((p) => p.slot === slot && p.genderKey === 'unisex')
    || catalog.find((p) => p.slot === slot)
    || null;
}

async function ensureProductInCatalog(productId) {
  const id = Number(productId || 0);
  if (id <= 0) return null;
  const hit = catalog.find((p) => p.maSanPham === id);
  if (hit) return hit;

  try {
    const res = await fetch(`/api/tryon3d/product/${id}`);
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.success && data.product) {
      const norm = normalizeCatalogProduct(data.product);
      if (norm) {
        catalog = [norm, ...catalog.filter((c) => c.maSanPham !== norm.maSanPham)];
        return norm;
      }
    }
  } catch { /* ignore */ }
  return null;
}

async function resolveInitialBootState() {
  const section = document.getElementById('maisonStudioSection');
  const params = new URLSearchParams(window.location.search);

  const productIdParam = Number(params.get('productId') || 0);
  const topIdParam = Number(params.get('topId') || 0);
  const bottomIdParam = Number(params.get('bottomId') || 0);
  const shoesIdParam = Number(params.get('shoesId') || 0);
  const accessoryIdParam = Number(params.get('accessoryId') || 0);
  const explicitGenderParam = params.get('gender');
  const colorParam = params.get('color') || null;
  const sizeParam = params.get('size') || null;

  // Fetch deep-linked products if not already in catalog
  const [focusProd, urlTop, urlBottom, urlShoes, urlAcc] = await Promise.all([
    ensureProductInCatalog(productIdParam),
    ensureProductInCatalog(topIdParam),
    ensureProductInCatalog(bottomIdParam),
    ensureProductInCatalog(shoesIdParam),
    ensureProductInCatalog(accessoryIdParam)
  ]);

  // Determine initial gender priority:
  // 1) Explicit URL ?gender=...
  // 2) Deep-linked focus product's specific gender (Nam / Nữ)
  // 3) Already loaded DB/local profile gender
  if (explicitGenderParam) {
    const gUrl = normalizeGenderKey(explicitGenderParam);
    if (gUrl === 'female' || gUrl === 'male') {
      switchGenderBodyDefaultsIfDefault(gUrl);
      bodyState.gender = gUrl;
    }
  } else {
    const deepItem = focusProd || urlTop || urlBottom || urlShoes || urlAcc;
    if (deepItem && (deepItem.genderKey === 'female' || deepItem.genderKey === 'male')) {
      if (deepItem.genderKey !== bodyState.gender) {
        switchGenderBodyDefaultsIfDefault(deepItem.genderKey);
        bodyState.gender = deepItem.genderKey;
      }
    }
  }

  const initialSlots = { top: null, bottom: null, shoes: null, accessory: null };

  if (urlTop) initialSlots.top = { product: urlTop, variant: resolveBestVariant(urlTop) };
  if (urlBottom) initialSlots.bottom = { product: urlBottom, variant: resolveBestVariant(urlBottom) };
  if (urlShoes) initialSlots.shoes = { product: urlShoes, variant: resolveBestVariant(urlShoes) };
  if (urlAcc) {
    initialSlots[urlAcc.slot] = { product: urlAcc, variant: resolveBestVariant(urlAcc) };
  }

  if (focusProd) {
    initialSlots[focusProd.slot] = {
      product: focusProd,
      variant: resolveBestVariant(focusProd, { colorName: colorParam, sizeCode: sizeParam })
    };
    advisorSlot = focusProd.slot;
    activeCategory = focusProd.slot;
  }

  // Ensure a refined starter look (top + bottom, and shoes if available) when slots weren't overridden
  const serverTopId = Number(section?.dataset.selTop || 0);
  const serverBottomId = Number(section?.dataset.selBottom || 0);

  if (!initialSlots.top) {
    const serverTop = catalog.find((p) => p.maSanPham === serverTopId && (p.genderKey === bodyState.gender || p.genderKey === 'unisex'));
    const starterTop = serverTop || pickGenderMatchingProduct('top');
    if (starterTop) initialSlots.top = { product: starterTop, variant: resolveBestVariant(starterTop) };
  }
  if (!initialSlots.bottom) {
    const serverBottom = catalog.find((p) => p.maSanPham === serverBottomId && (p.genderKey === bodyState.gender || p.genderKey === 'unisex'));
    const starterBottom = serverBottom || pickGenderMatchingProduct('bottom');
    if (starterBottom) initialSlots.bottom = { product: starterBottom, variant: resolveBestVariant(starterBottom) };
  }
  if (!initialSlots.shoes) {
    const starterShoes = pickGenderMatchingProduct('shoes');
    if (starterShoes) initialSlots.shoes = { product: starterShoes, variant: resolveBestVariant(starterShoes) };
  }

  if (!focusProd) {
    advisorSlot = initialSlots.top ? 'top' : (SLOT_ORDER.find((s) => Boolean(initialSlots[s])) || 'top');
  }

  for (const s of SLOT_ORDER) {
    wornSlots[s] = initialSlots[s];
  }
  starterOutfitSnapshot = cloneWornSlotsMap();
}

function switchGenderBodyDefaultsIfDefault(nextGender) {
  const prevDef = DEFAULT_BODY_BY_GENDER[bodyState.gender];
  const nextDef = DEFAULT_BODY_BY_GENDER[nextGender];
  if (!prevDef || !nextDef) return;

  const isNearPrevDefault =
    Math.abs(bodyState.heightCm - prevDef.heightCm) <= 2 &&
    Math.abs(bodyState.weightKg - prevDef.weightKg) <= 2;

  if (isNearPrevDefault && !customCwhLocked) {
    bodyState.heightCm = nextDef.heightCm;
    bodyState.weightKg = nextDef.weightKg;
    bodyState.chestCm = nextDef.chestCm;
    bodyState.waistCm = nextDef.waistCm;
    bodyState.hipCm = nextDef.hipCm;
    bodyState.skinTone = nextDef.skinTone;
    bodyState.skinHex = nextDef.skinHex;
  } else if (!customCwhLocked) {
    const est = estimateCwhFromHeightWeight(nextGender, bodyState.heightCm, bodyState.weightKg);
    bodyState.chestCm = est.chestCm;
    bodyState.waistCm = est.waistCm;
    bodyState.hipCm = est.hipCm;
  }
}

/* ==========================================================================
   EVENT BINDINGS
   ========================================================================== */

function bindStudioEvents() {
  // 1. Persona Switcher: [ Mẫu Nữ | Mẫu Nam | Ảnh của tôi ]
  document.querySelectorAll('[data-s25d-persona]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = btn.getAttribute('data-s25d-persona');
      if (target === 'photo') {
        if (cachedUserPhotoDataUrl && studio) {
          await studio.setUserPhoto(cachedUserPhotoDataUrl);
          syncStageChromeFromStudio();
        } else {
          document.getElementById('s25dPhotoInput')?.click();
        }
        return;
      }

      if (target === 'female' || target === 'male') {
        const genderChanged = target !== bodyState.gender;
        if (genderChanged) {
          switchGenderBodyDefaultsIfDefault(target);
          bodyState.gender = target;

          // Swap out opposite-gender worn items cleanly so model attire matches gender
          let swappedAny = false;
          for (const slot of ['top', 'bottom', 'shoes', 'accessory']) {
            const cur = wornSlots[slot]?.product;
            if (cur && cur.genderKey !== 'unisex' && cur.genderKey !== target) {
              const replacement = slot === 'accessory' ? null : pickGenderMatchingProduct(slot);
              wornSlots[slot] = replacement
                ? { product: replacement, variant: resolveBestVariant(replacement) }
                : null;
              swappedAny = true;
            }
          }

          syncBodyControlsUI();
          renderCatalogGrid();
          renderYourLookPanel();
          renderMiniSlotsStack();

          if (studio) {
            studio.setGender(target, { clearUserPhoto: true });
            studio.setBody({ ...bodyState });
            if (swappedAny) {
              await studio.applyOutfit(cloneWornSlotsMap(), {
                itemLabel: target === 'female' ? 'Mẫu Nữ' : 'Mẫu Nam',
                skipUndo: false
              });
            }
            syncStageChromeFromStudio();
          }
          scheduleAiAdvisor(120);
        } else if (studio?.getState?.()?.isUserPhoto) {
          studio.clearUserPhoto();
          studio.setGender(target, { clearUserPhoto: true });
          syncStageChromeFromStudio();
        }
      }
    });
  });

  // 2. Photo Upload Triggers & Drag-and-Drop
  const photoInput = document.getElementById('s25dPhotoInput');
  document.getElementById('s25dLeftUploadBtn')?.addEventListener('click', () => photoInput?.click());
  document.getElementById('s25dStageUploadBtn')?.addEventListener('click', () => photoInput?.click());

  photoInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) {
      await handleUserPhotoSelected(file);
    }
    e.target.value = '';
  });

  const clearPhotoHandler = () => {
    cachedUserPhotoDataUrl = null;
    studio?.clearUserPhoto();
    syncStageChromeFromStudio();
  };
  document.getElementById('s25dClearPhotoBtn')?.addEventListener('click', clearPhotoHandler);
  document.getElementById('s25dReturnModelBtn')?.addEventListener('click', clearPhotoHandler);

  const stageViewport = document.getElementById('s25dStageViewport');
  if (stageViewport) {
    let dragDepth = 0;
    stageViewport.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      dragDepth += 1;
      stageViewport.classList.add('is-dragover');
    });
    stageViewport.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    stageViewport.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) stageViewport.classList.remove('is-dragover');
    });
    stageViewport.addEventListener('drop', async (e) => {
      e.preventDefault();
      dragDepth = 0;
      stageViewport.classList.remove('is-dragover');
      const file = e.dataTransfer?.files?.[0];
      if (file) await handleUserPhotoSelected(file);
    });
  }

  // 3. Live Height / Weight / Chest / Waist / Hip Controls
  const scheduleBodyMorphFrame = () => {
    if (bodyMorphRaf) return;
    bodyMorphRaf = requestAnimationFrame(() => {
      bodyMorphRaf = 0;
      syncBodyControlsUI();
      studio?.setBody({
        gender: bodyState.gender,
        heightCm: bodyState.heightCm,
        weightKg: bodyState.weightKg,
        chestCm: bodyState.chestCm,
        waistCm: bodyState.waistCm,
        hipCm: bodyState.hipCm
      });
    });
  };

  const onHeightWeightInput = () => {
    const h = Number(document.getElementById('s25dHeightSlider')?.value || bodyState.heightCm);
    const w = Number(document.getElementById('s25dWeightSlider')?.value || bodyState.weightKg);
    bodyState.heightCm = Math.min(195, Math.max(145, Math.round(h)));
    bodyState.weightKg = Math.min(115, Math.max(40, Math.round(w)));
    if (!customCwhLocked) {
      const est = estimateCwhFromHeightWeight(bodyState.gender, bodyState.heightCm, bodyState.weightKg);
      bodyState.chestCm = est.chestCm;
      bodyState.waistCm = est.waistCm;
      bodyState.hipCm = est.hipCm;
    }
    scheduleBodyMorphFrame();
    scheduleAiAdvisor(300);
  };

  document.getElementById('s25dHeightSlider')?.addEventListener('input', onHeightWeightInput);
  document.getElementById('s25dWeightSlider')?.addEventListener('input', onHeightWeightInput);

  ['s25dChestInput', 's25dWaistInput', 's25dHipInput'].forEach((inputId) => {
    document.getElementById(inputId)?.addEventListener('input', () => {
      customCwhLocked = true;
      const c = Number(document.getElementById('s25dChestInput')?.value || bodyState.chestCm);
      const wa = Number(document.getElementById('s25dWaistInput')?.value || bodyState.waistCm);
      const hi = Number(document.getElementById('s25dHipInput')?.value || bodyState.hipCm);
      bodyState.chestCm = Math.min(135, Math.max(68, Math.round(c)));
      bodyState.waistCm = Math.min(125, Math.max(50, Math.round(wa)));
      bodyState.hipCm = Math.min(140, Math.max(72, Math.round(hi)));
      scheduleBodyMorphFrame();
      scheduleAiAdvisor(320);
    });
  });

  // Save Body Measurements -> POST /api/studio25d/save-body
  document.getElementById('s25dSaveBodyBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('s25dSaveBodyBtn');
    const origText = btn ? btn.textContent : 'Lưu số đo';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Đang lưu...';
    }
    saveBodyLocal();

    const payload = {
      gioiTinh: bodyState.gender === 'female' ? 'Nữ' : 'Nam',
      chieuCaoCm: bodyState.heightCm,
      canNangKg: bodyState.weightKg,
      vongNgucCm: bodyState.chestCm,
      vongEoCm: bodyState.waistCm,
      vongHongCm: bodyState.hipCm,
      tongDa: bodyState.skinHex
    };

    try {
      const csrfToken = document.querySelector('#s25dTokenWrap input[name="__RequestVerificationToken"], input[name="__RequestVerificationToken"]')?.value || '';
      const headers = { 'Content-Type': 'application/json' };
      if (csrfToken) headers.RequestVerificationToken = csrfToken;

      const res = await fetch('/api/studio25d/save-body', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (typeof window.showCartToast === 'function') {
        window.showCartToast(data?.message || 'Đã lưu số đo cơ thể vào hồ sơ.', Boolean(data?.success !== false));
      }
      scheduleAiAdvisor(60);
    } catch {
      if (typeof window.showCartToast === 'function') {
        window.showCartToast('Đã lưu số đo cơ thể trên trình duyệt.', true);
      }
      scheduleAiAdvisor(60);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }
  });

  // 4. Search, Gender Scope & 5 Category Tabs
  const searchInput = document.getElementById('s25dSearchInput');
  const clearSearchBtn = document.getElementById('s25dSearchClearBtn');

  searchInput?.addEventListener('input', () => {
    searchQuery = searchInput.value || '';
    clearSearchBtn?.classList.toggle('d-none', !searchQuery.length);
    renderCatalogGrid();
  });

  clearSearchBtn?.addEventListener('click', () => {
    searchQuery = '';
    if (searchInput) {
      searchInput.value = '';
      searchInput.focus();
    }
    clearSearchBtn.classList.add('d-none');
    renderCatalogGrid();
  });

  document.getElementById('s25dGenderScopeBtn')?.addEventListener('click', () => {
    filterByGender = !filterByGender;
    syncGenderScopeButtonUI();
    renderCatalogGrid();
  });

  document.getElementById('s25dCatTabs')?.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-s25d-cat]');
    if (!tab) return;
    setActiveCatalogTab(tab.getAttribute('data-s25d-cat') || 'all');
  });

  // Product card click -> Dress immediately with Laser Scan-Line Wipe
  document.getElementById('s25dCatalogGrid')?.addEventListener('click', async (e) => {
    const card = e.target.closest('[data-pcard-id]');
    if (!card) return;
    const id = Number(card.getAttribute('data-pcard-id') || 0);
    const prod = catalog.find((p) => p.maSanPham === id);
    if (prod) {
      await dressProductInSlot(prod);
    }
  });

  // 5. Center Stage Quick Actions, Gemini AI & Angle Bar
  document.getElementById('s25dGeminiAutoToggle')?.addEventListener('change', (e) => {
    const enabled = Boolean(e.target.checked);
    studio?.setUseGeminiAi(enabled, { triggerNow: enabled && hasAnyWornSlot() });
    syncStageChromeFromStudio();
  });

  document.getElementById('s25dGeminiRunBtn')?.addEventListener('click', async () => {
    if (!studio || !hasAnyWornSlot()) return;
    triggerUiLaserWipeFallback('Tổng hợp ảnh thật Gemini AI');
    await studio.requestGeminiSynthesis();
    syncStageChromeFromStudio();
  });

  document.getElementById('s25dUndoBtn')?.addEventListener('click', async () => {
    if (!studio) return;
    await studio.undo();
    syncWornSlotsFromStudio();
    renderYourLookPanel();
    renderMiniSlotsStack();
    renderCatalogGrid();
    syncStageChromeFromStudio();
    scheduleAiAdvisor(90);
  });

  document.getElementById('s25dResetBtn')?.addEventListener('click', async () => {
    if (starterOutfitSnapshot) {
      for (const s of SLOT_ORDER) {
        wornSlots[s] = starterOutfitSnapshot[s]
          ? { product: starterOutfitSnapshot[s].product, variant: starterOutfitSnapshot[s].variant }
          : null;
      }
    } else {
      for (const s of SLOT_ORDER) wornSlots[s] = null;
      await studio?.resetOutfit();
    }
    openPopoverSlot = null;
    renderYourLookPanel();
    renderMiniSlotsStack();
    renderCatalogGrid();
    triggerUiLaserWipeFallback('Bộ phối mặc định');
    if (studio && starterOutfitSnapshot) {
      await studio.applyOutfit(cloneWornSlotsMap(), { itemLabel: 'Bộ phối mặc định' });
    }
    syncStageChromeFromStudio();
    scheduleAiAdvisor(90);
  });

  document.getElementById('s25dAutoSpinBtn')?.addEventListener('click', () => {
    studio?.toggleAutoSpin();
    syncStageChromeFromStudio();
  });

  document.getElementById('s25dRulerBtn')?.addEventListener('click', () => {
    studio?.toggleRuler();
    syncStageChromeFromStudio();
  });

  document.getElementById('s25dDownloadBtn')?.addEventListener('click', () => {
    studio?.downloadSnapshot(`maison-edit-${bodyState.gender}-${Date.now()}.png`);
  });

  document.getElementById('s25dAngleGroup')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-s25d-angle]');
    if (!btn) return;
    const deg = Number(btn.getAttribute('data-s25d-angle') || 0);
    studio?.stopAutoSpin();
    studio?.setAngle(deg);
    syncAngleBarUI(deg);
    syncStageChromeFromStudio();
  });

  // 6. Right Floating Mini-Stack & Popover
  document.getElementById('s25dMiniSlotsStack')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mini-slot]');
    if (!btn) return;
    const slot = btn.getAttribute('data-mini-slot');
    if (!slot) return;

    if (!wornSlots[slot]?.product) {
      openPopoverSlot = null;
      setActiveCatalogTab(slot);
      document.getElementById('s25dSearchInput')?.focus();
      renderMiniSlotsStack();
      return;
    }

    advisorSlot = slot;
    openPopoverSlot = openPopoverSlot === slot ? null : slot;
    renderMiniSlotsStack();
    renderAdvisorSlotPills();
    scheduleAiAdvisor(60);
  });

  const handleVariantAndRemoveDelegation = async (e) => {
    if (e.target.closest('[data-close-popover]')) {
      openPopoverSlot = null;
      renderMiniSlotsStack();
      return;
    }

    const emptyPick = e.target.closest('[data-empty-pick-slot]');
    if (emptyPick) {
      const slot = emptyPick.getAttribute('data-empty-pick-slot');
      if (slot) {
        setActiveCatalogTab(slot);
        document.getElementById('s25dCatalogGrid')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      return;
    }

    const removeBtn = e.target.closest('[data-slot-remove]');
    if (removeBtn) {
      const slot = removeBtn.getAttribute('data-slot-remove');
      if (slot) await removeProductFromSlot(slot);
      return;
    }

    const colorBtn = e.target.closest('[data-slot-color]');
    if (colorBtn) {
      const slot = colorBtn.getAttribute('data-slot-color');
      const nextColor = colorBtn.getAttribute('data-color-val') || '';
      const entry = slot ? wornSlots[slot] : null;
      if (entry?.product) {
        const nextVar = resolveBestVariant(entry.product, {
          colorName: nextColor,
          sizeCode: entry.variant?.kichThuoc
        });
        entry.variant = nextVar;
        advisorSlot = slot;
        renderYourLookPanel();
        renderMiniSlotsStack();
        const dispColor = formatDisplayColorLabel(nextColor, nextColor);
        const lbl = dispColor ? `${entry.product.tenSanPham} (${dispColor})` : entry.product.tenSanPham;
        triggerUiLaserWipeFallback(lbl);
        studio?.setSlot(slot, entry.product, nextVar, { itemLabel: lbl })
          .then(() => syncStageChromeFromStudio())
          .catch(() => syncStageChromeFromStudio());
        syncStageChromeFromStudio();
        scheduleAiAdvisor(90);
      }
    }
  };

  const handleSizeSelectChange = async (e) => {
    const sel = e.target.closest('[data-slot-size]');
    if (!sel) return;
    const slot = sel.getAttribute('data-slot-size');
    const nextSize = sel.value;
    const entry = slot ? wornSlots[slot] : null;
    if (entry?.product && nextSize) {
      const nextVar = resolveBestVariant(entry.product, {
        colorName: entry.variant?.mauSac,
        sizeCode: nextSize
      });
      entry.variant = nextVar;
      advisorSlot = slot;
      renderYourLookPanel();
      renderMiniSlotsStack();
      await studio?.setSlot(slot, entry.product, nextVar, { skipScan: true, skipUndo: true });
      scheduleAiAdvisor(80);
    }
  };

  document.getElementById('s25dLookSlots')?.addEventListener('click', handleVariantAndRemoveDelegation);
  document.getElementById('s25dLookSlots')?.addEventListener('change', handleSizeSelectChange);
  document.getElementById('s25dMiniPopover')?.addEventListener('click', handleVariantAndRemoveDelegation);
  document.getElementById('s25dMiniPopover')?.addEventListener('change', handleSizeSelectChange);

  document.addEventListener('click', (e) => {
    if (!openPopoverSlot) return;
    if (!e.target.closest('.s25d-mini-stack-wrap')) {
      openPopoverSlot = null;
      renderMiniSlotsStack();
    }
  });

  // 7. Buy Full Outfit -> POST /api/tryon3d/add-outfit
  document.getElementById('s25dBuyAllBtn')?.addEventListener('click', async () => {
    const items = [];
    const outOfStockNames = [];

    for (const slot of SLOT_ORDER) {
      const entry = wornSlots[slot];
      if (!entry?.product) continue;
      const v = entry.variant || resolveBestVariant(entry.product);
      if (v?.maBienThe > 0) {
        if (typeof v.tonKho === 'number' && v.tonKho <= 0) {
          outOfStockNames.push(`${entry.product.tenSanPham} (${v.kichThuoc || 'Hết'})`);
        } else {
          items.push({ maBienThe: v.maBienThe, soLuong: 1 });
        }
      }
    }

    const feedback = document.getElementById('s25dCartFeedback');
    if (!items.length) {
      const msg = outOfStockNames.length
        ? `Các biến thể đang mặc tạm hết hàng: ${outOfStockNames.join(', ')}. Vui lòng chọn kích cỡ hoặc mẫu khác.`
        : 'Hãy chọn ít nhất một trang phục trên người mẫu trước khi thêm vào giỏ.';
      if (typeof window.showCartToast === 'function') window.showCartToast(msg, false);
      if (feedback) {
        feedback.className = 's25d-cart-feedback s25d-cart-feedback--warn';
        feedback.textContent = msg;
      }
      return;
    }

    const btn = document.getElementById('s25dBuyAllBtn');
    const origText = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Đang thêm vào giỏ...';
    }

    try {
      const csrfToken = document.querySelector('#s25dTokenWrap input[name="__RequestVerificationToken"], input[name="__RequestVerificationToken"]')?.value || '';
      const headers = { 'Content-Type': 'application/json' };
      if (csrfToken) headers.RequestVerificationToken = csrfToken;

      const res = await fetch('/api/tryon3d/add-outfit', {
        method: 'POST',
        headers,
        body: JSON.stringify(items)
      });
      const data = await res.json();

      if (data?.success) {
        const note = outOfStockNames.length ? ` (Bỏ qua món hết hàng: ${outOfStockNames.join(', ')})` : '';
        const finalMsg = `${data.message || `Đã thêm ${items.length} món vào giỏ hàng.`}${note}`;
        if (typeof window.showCartToast === 'function') window.showCartToast(finalMsg, true);
        if (typeof window.updateCartBadge === 'function' && typeof data.cartCount === 'number') {
          window.updateCartBadge(data.cartCount);
        }
        if (feedback) {
          feedback.className = 's25d-cart-feedback s25d-cart-feedback--ok';
          feedback.innerHTML = `<span class="text-truncate">${escapeHtml(finalMsg)}</span><a href="/Cart">Xem giỏ hàng</a>`;
        }
      } else if (data?.redirectUrl) {
        if (typeof window.showCartToast === 'function') window.showCartToast(data.message, false);
        if (feedback) {
          feedback.className = 's25d-cart-feedback s25d-cart-feedback--warn';
          feedback.innerHTML = `<span>${escapeHtml(data.message || 'Vui lòng đăng nhập để mua trọn bộ.')}</span><a href="${escapeHtml(data.redirectUrl)}">Đăng nhập</a>`;
        }
        window.setTimeout(() => { window.location.href = data.redirectUrl; }, 1300);
      } else {
        const errMsg = data?.message || 'Không thể thêm trọn bộ vào giỏ hàng.';
        if (typeof window.showCartToast === 'function') window.showCartToast(errMsg, false);
        if (feedback) {
          feedback.className = 's25d-cart-feedback s25d-cart-feedback--err';
          feedback.textContent = errMsg;
        }
      }
    } catch {
      if (typeof window.showCartToast === 'function') {
        window.showCartToast('Không thể kết nối máy chủ khi thêm giỏ hàng.', false);
      }
    } finally {
      if (btn) {
        btn.disabled = !hasAnyWornSlot();
        btn.textContent = origText || `Mua trọn bộ (${items.length} món)`;
      }
    }
  });

  // 8. Delegated Clicks inside STYLE & FIT AI Advisor & Recommended Alternatives
  document.getElementById('s25dAdvisorSection')?.addEventListener('click', async (e) => {
    const slotPill = e.target.closest('[data-ai-slot-pill]');
    if (slotPill) {
      const nextSlot = slotPill.getAttribute('data-ai-slot-pill');
      if (nextSlot && nextSlot !== advisorSlot) {
        advisorSlot = nextSlot;
        renderAdvisorSlotPills();
        renderMiniSlotsStack();
        scheduleAiAdvisor(40);
      }
      return;
    }

    if (e.target.closest('[data-ai-save-body]')) {
      const details = document.getElementById('s25dDetailMeasures');
      if (details) details.open = true;
      document.getElementById('s25dSaveBodyBtn')?.click();
      return;
    }

    const quickSizeBtn = e.target.closest('[data-ai-quicksize]');
    if (quickSizeBtn) {
      const recSize = quickSizeBtn.getAttribute('data-ai-quicksize');
      const targetSlot = quickSizeBtn.getAttribute('data-ai-quicksize-slot') || resolveActiveAdvisorSlot();
      const entry = targetSlot ? wornSlots[targetSlot] : null;
      if (recSize && entry?.product) {
        entry.variant = resolveBestVariant(entry.product, {
          colorName: entry.variant?.mauSac,
          sizeCode: recSize
        });
        advisorSlot = targetSlot;
        renderYourLookPanel();
        renderMiniSlotsStack();
        await studio?.setSlot(targetSlot, entry.product, entry.variant, { skipScan: true, skipUndo: true });
        scheduleAiAdvisor(60);
      }
      return;
    }

    const tryAltBtn = e.target.closest('[data-s25d-try-alt]');
    if (tryAltBtn && !tryAltBtn.disabled) {
      const altId = Number(tryAltBtn.getAttribute('data-alt-id') || 0);
      if (!altId) return;

      if (advisorDebounceTimer) {
        clearTimeout(advisorDebounceTimer);
        advisorDebounceTimer = 0;
      }
      if (advisorAbortCtrl) {
        advisorAbortCtrl.abort();
        advisorAbortCtrl = null;
      }

      const prefColor = tryAltBtn.getAttribute('data-alt-color') || null;
      const prefSize = tryAltBtn.getAttribute('data-alt-size') || null;
      const slotHint = tryAltBtn.getAttribute('data-alt-slot') || '';

      const origLabel = tryAltBtn.textContent;
      tryAltBtn.disabled = true;
      tryAltBtn.textContent = 'Đang mặc thử...';

      try {
        const targetProd = await ensureProductInCatalog(altId);
        if (!targetProd) {
          tryAltBtn.disabled = false;
          tryAltBtn.textContent = origLabel;
          return;
        }
        const resolvedSlot = SLOT_ORDER.includes(targetProd.slot)
          ? targetProd.slot
          : (SLOT_ORDER.includes(slotHint) ? slotHint : (resolveActiveAdvisorSlot() || 'top'));

        if (activeCategory !== 'all' && activeCategory !== resolvedSlot) {
          setActiveCatalogTab(resolvedSlot);
        }

        await dressProductInSlot(targetProd, {
          slot: resolvedSlot,
          colorName: prefColor,
          sizeCode: prefSize
        });
      } catch {
        tryAltBtn.disabled = false;
        tryAltBtn.textContent = origLabel;
      }
    }
  });

  // Global hook for below-the-fold "Bộ phối người mẫu" lookbook section
  window.equipLookOnMaisonStudio = async ({
    topId = 0, topVariantId = 0,
    bottomId = 0, bottomVariantId = 0,
    accId = 0, accVariantId = 0
  } = {}) => {
    const [pTop, pBottom, pAcc] = await Promise.all([
      ensureProductInCatalog(topId),
      ensureProductInCatalog(bottomId),
      ensureProductInCatalog(accId)
    ]);

    if (pTop) wornSlots.top = { product: pTop, variant: resolveBestVariant(pTop, { variantId: topVariantId }) };
    if (pBottom) wornSlots.bottom = { product: pBottom, variant: resolveBestVariant(pBottom, { variantId: bottomVariantId }) };
    if (pAcc) {
      const accSlot = pAcc.slot === 'shoes' ? 'shoes' : 'accessory';
      wornSlots[accSlot] = { product: pAcc, variant: resolveBestVariant(pAcc, { variantId: accVariantId }) };
    }

    advisorSlot = pTop ? 'top' : (pBottom ? 'bottom' : 'accessory');
    renderYourLookPanel();
    renderMiniSlotsStack();
    renderCatalogGrid();
    triggerUiLaserWipeFallback('Bộ phối người mẫu');

    if (studio) {
      await studio.applyOutfit(cloneWornSlotsMap(), { itemLabel: 'Bộ phối người mẫu' });
      syncStageChromeFromStudio();
    }
    scheduleAiAdvisor(80);
  };

  window.addEventListener('pagehide', () => {
    if (advisorDebounceTimer) clearTimeout(advisorDebounceTimer);
    if (advisorAbortCtrl) advisorAbortCtrl.abort();
    try { studio?.destroy?.(); } catch { /* ignore */ }
  }, { once: true });
}

/* ==========================================================================
   INITIALIZATION
   ========================================================================== */

async function initMaisonOutfitStudio() {
  const stageViewport = document.getElementById('s25dStageViewport');
  const stageCanvas = document.getElementById('s25dStageCanvas');
  if (!stageViewport || !stageCanvas) return;

  // Apply local saved body profile immediately before network returns
  const localBody = loadSavedBodyLocal();
  if (localBody) {
    applyProfileToBodyState(localBody);
    customCwhLocked = Boolean(localBody.customCwhLocked);
  }
  syncBodyControlsUI();

  // Fetch 2.5D Studio Catalog + DB Profile
  try {
    const res = await fetch('/api/studio25d/catalog');
    if (res.ok) {
      const data = await res.json();
      geminiConfigured = Boolean(data?.geminiConfigured);
      const rawProducts = Array.isArray(data?.products) ? data.products : [];
      catalog = rawProducts.map(normalizeCatalogProduct).filter((p) => p && p.maSanPham > 0);

      if (data?.profile) {
        const p = data.profile;
        const isGenericGuestFallback =
          !p.isAuthenticated &&
          Number(p.chieuCaoCm) === 164 &&
          Number(p.canNangKg) === 52;

        if (p.isAuthenticated || (!isGenericGuestFallback && !localBody)) {
          const applied = applyProfileToBodyState(p);
          if (applied) customCwhLocked = false;
        }
      }
    }
  } catch (err) {
    console.warn('Studio25D catalog load warning:', err);
  }

  // Fallback to /api/tryon3d/catalog only if /api/studio25d/catalog returned empty
  if (!catalog.length) {
    try {
      const res3d = await fetch('/api/tryon3d/catalog');
      if (res3d.ok) {
        const data3d = await res3d.json();
        catalog = (data3d?.products || []).map(normalizeCatalogProduct).filter((p) => p && p.maSanPham > 0);
      }
    } catch { /* ignore */ }
  }

  await resolveInitialBootState();

  syncBodyControlsUI();
  setActiveCatalogTab(activeCategory);
  renderYourLookPanel();
  renderMiniSlotsStack();
  bindStudioEvents();

  const autoGeminiToggleEl = document.getElementById('s25dGeminiAutoToggle');
  if (autoGeminiToggleEl) {
    autoGeminiToggleEl.checked = geminiConfigured;
  }

  // Initialize TurntableStudio25D Engine
  studio = new TurntableStudio25D({
    stageEl: stageViewport,
    canvasEl: stageCanvas,
    scanOverlayEl: document.getElementById('s25dLaserOverlay'),
    statusPillEl: document.getElementById('s25dTryingPill'),
    initialGender: bodyState.gender,
    initialBody: {
      gender: bodyState.gender,
      heightCm: bodyState.heightCm,
      weightKg: bodyState.weightKg,
      chestCm: bodyState.chestCm,
      waistCm: bodyState.waistCm,
      hipCm: bodyState.hipCm
    },
    showRuler: true,
    useGeminiAi: geminiConfigured,
    onAngleChange: (degOrState) => {
      const deg = typeof degOrState === 'number' ? degOrState : Number(degOrState?.angleDeg ?? 0);
      if (STUDIO_ANGLES.includes(deg) || !Number.isNaN(deg)) {
        syncAngleBarUI(deg);
      }
    },
    onStateChange: (st) => {
      syncStageChromeFromStudio(st);
    },
    onGeminiStatus: () => {
      syncStageChromeFromStudio();
    }
  });

  let stageResizeObs = null;
  if (typeof ResizeObserver !== 'undefined') {
    stageResizeObs = new ResizeObserver(() => {
      studio?.resize?.();
    });
    stageResizeObs.observe(stageViewport);
  }
  window.addEventListener('pagehide', () => {
    try { stageResizeObs?.disconnect(); } catch { /* ignore */ }
  }, { once: true });

  if (typeof studio.init === 'function') {
    try { await studio.init(); } catch { /* auto-inits */ }
  }
  studio.resize?.();

  syncStageChromeFromStudio();
  scheduleAiAdvisor(80);

  if (hasAnyWornSlot()) {
    // Render 0ms 2.5D draped outfit immediately; if geminiConfigured is true, synthesize Gemini AI seamlessly in background
    studio.applyOutfit(cloneWornSlotsMap(), {
      skipUndo: true,
      skipScan: true,
      useGeminiAi: geminiConfigured
    }).then(() => {
      syncStageChromeFromStudio();
    }).catch(() => {
      syncStageChromeFromStudio();
    });
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initMaisonOutfitStudio);
} else {
  initMaisonOutfitStudio();
}
