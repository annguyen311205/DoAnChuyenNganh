import { TurntableStudio25D } from './turntable-compositor.js';

const PROFILE_STORAGE_KEY = 'doancoso_studio25d_body_v1';
const LEGACY_PROFILE_KEY = 'doancoso_tryon3d_profile';
const SLOT_ORDER = ['top', 'bottom', 'shoes', 'accessory'];
const SLOT_LABELS = {
  top: 'Áo',
  bottom: 'Quần',
  shoes: 'Giày',
  accessory: 'Phụ kiện'
};

let studio = null;
let modalEventsBound = false;
let catalogLoaded = false;
let catalogLoadingPromise = null;
let catalogProducts = [];
const catalogById = new Map();
let geminiConfigured = false;

let activeTabMode = 'studio'; // 'studio' | 'photo'
let savedUserPhotoDataUrl = null;
let activeWardrobeFilter = 'pair'; // 'pair' | 'top' | 'bottom' | 'shoes' | 'accessory'
let wardrobeSearchQuery = '';

let primarySlot = 'top';
let inspectedSlot = 'top';
let pageBaseProductId = 0;
const wornSlots = {
  top: null,
  bottom: null,
  shoes: null,
  accessory: null
};

let pendingProductId = 0;
let pendingInitialOpts = null;
let pendingPreviewMeta = null;
let pendingInitialTab = null;

let userHasSavedProfile = false;
let userManuallySelectedGender = false;
let userManuallyPinnedRings = false;
let bodyState = createBodyState('male', 170, 65);

let bodySyncRafId = 0;
let advisorTimerId = 0;
let advisorAbortCtrl = null;
let advisorRenderedProductId = 0;

let webcamStream = null;
let webcamFacingMode = 'user';

function clamp(num, min, max) {
  return Math.min(max, Math.max(min, num));
}

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeGenderKey(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'female' || s === 'nữ' || s === 'nu' || s === 'f') return 'female';
  if (s === 'male' || s === 'nam' || s === 'm') return 'male';
  return '';
}

function genderToVietnamese(g) {
  return normalizeGenderKey(g) === 'female' ? 'Nữ' : 'Nam';
}

function estimateBodyRings(heightCm, weightKg, genderKey) {
  const isFemale = normalizeGenderKey(genderKey) === 'female';
  const h = clamp(Number(heightCm) || (isFemale ? 162 : 170), 145, 195);
  const w = clamp(Number(weightKg) || (isFemale ? 52 : 65), 40, 115);
  const bmi = Number((w / Math.pow(h / 100, 2)).toFixed(1));

  if (isFemale) {
    const refBmi = 19.3;
    const refH = 164;
    const dBmi = bmi - refBmi;
    const dH = h - refH;
    return {
      bmi,
      shoulderCm: Math.round(clamp(38 + dH * 0.14 + dBmi * 0.42, 33, 48)),
      chestCm: Math.round(clamp(84 + dBmi * 2.1 + dH * 0.12, 68, 122)),
      waistCm: Math.round(clamp(64 + dBmi * 2.35 + dH * 0.08, 52, 112)),
      hipCm: Math.round(clamp(90 + dBmi * 2.05 + dH * 0.15, 75, 128))
    };
  }

  const refBmi = 22.2;
  const refH = 175;
  const dBmi = bmi - refBmi;
  const dH = h - refH;
  return {
    bmi,
    shoulderCm: Math.round(clamp(44 + dH * 0.16 + dBmi * 0.48, 37, 56)),
    chestCm: Math.round(clamp(96 + dBmi * 2.2 + dH * 0.15, 76, 125)),
    waistCm: Math.round(clamp(78 + dBmi * 2.45 + dH * 0.1, 60, 115)),
    hipCm: Math.round(clamp(94 + dBmi * 1.9 + dH * 0.14, 78, 128))
  };
}

function createBodyState(gender, heightCm, weightKg, overrides = {}) {
  const g = normalizeGenderKey(gender) || 'male';
  const h = Math.round(clamp(Number(heightCm) || (g === 'female' ? 162 : 170), 145, 195));
  const w = Math.round(clamp(Number(weightKg) || (g === 'female' ? 52 : 65), 40, 115));
  const est = estimateBodyRings(h, w, g);
  return {
    gender: g,
    heightCm: h,
    weightKg: w,
    bmi: est.bmi,
    shoulderCm: Math.round(clamp(Number(overrides.shoulderCm) || est.shoulderCm, 32, 58)),
    chestCm: Math.round(clamp(Number(overrides.chestCm) || est.chestCm, 68, 125)),
    waistCm: Math.round(clamp(Number(overrides.waistCm) || est.waistCm, 52, 115)),
    hipCm: Math.round(clamp(Number(overrides.hipCm) || est.hipCm, 75, 130)),
    skinHex: String(overrides.skinHex || '#E5B89B').trim() || '#E5B89B'
  };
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

function getVariantSize(bt) {
  return String(bt?.kichThuoc ?? bt?.kichCo ?? '').trim();
}

function inferProductSlot(p) {
  const explicit = String(p?.slot ?? p?.viTriMac3D ?? '').trim().toLowerCase();
  if (SLOT_ORDER.includes(explicit)) return explicit;
  if (explicit === 'full_body') return 'top';
  const text = `${p?.tenSanPham || ''} ${p?.loaiSanPham || ''}`.toLowerCase();
  if (/(giày|sneaker|boot|loafer|sandal|cao gót|dép)/i.test(text)) return 'shoes';
  if (/(túi|balo|ví|thắt lưng|nón|mũ|kính|khăn|đồng hồ|trang sức|phụ kiện)/i.test(text)) return 'accessory';
  if (/(quần|jean|kaki|short|chân váy|váy)/i.test(text) && !/(áo|đầm)/i.test(text)) return 'bottom';
  return 'top';
}

function normalizeProductObject(raw) {
  if (!raw || !raw.maSanPham) return null;
  const slot = inferProductSlot(raw);
  const img = String(raw.hinhAnh || '/images/no-image.png').trim() || '/images/no-image.png';
  const angles = raw.angles && typeof raw.angles === 'object'
    ? {
        front: raw.angles.front || img,
        quarter: raw.angles.quarter || raw.angles.front || img,
        side: raw.angles.side || raw.angles.quarter || raw.angles.front || img,
        back: raw.angles.back || raw.angles.front || img
      }
    : { front: img, quarter: img, side: img, back: img };

  const bienThes = Array.isArray(raw.bienThes)
    ? raw.bienThes.map((b) => ({
        maBienThe: Number(b.maBienThe || 0),
        mauSac: String(b.mauSac ?? 'Mặc định').trim() || 'Mặc định',
        kichThuoc: getVariantSize(b) || 'Freesize',
        maMauHex: String(b.maMauHex || '#CBD5E1').trim(),
        hinhAnh: b.hinhAnh ? String(b.hinhAnh).trim() : null,
        gia: Number(b.gia || raw.gia || 0),
        tonKho: typeof b.tonKho === 'number' ? b.tonKho : 50
      }))
    : [];

  return {
    ...raw,
    maSanPham: Number(raw.maSanPham),
    tenSanPham: String(raw.tenSanPham || 'Sản phẩm').trim(),
    gia: Number(raw.gia || 0),
    hinhAnh: img,
    loaiSanPham: String(raw.loaiSanPham || 'Thời trang').trim(),
    gioiTinh: String(raw.gioiTinh || 'Unisex').trim(),
    slot,
    subType: String(raw.subType || slot).trim(),
    angles,
    bienThes,
    bangKichCos: Array.isArray(raw.bangKichCos) ? raw.bangKichCos : []
  };
}

function loadLocalBodyProfile() {
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY) || localStorage.getItem(LEGACY_PROFILE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveLocalBodyProfile(profileObj) {
  try {
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify({ ...profileObj, savedAt: Date.now() }));
  } catch {
    // Ignore storage quota errors
  }
}

function applySavedProfileData(prof) {
  if (!prof || typeof prof !== 'object') return false;
  const g = normalizeGenderKey(prof.gioiTinh ?? prof.gender);
  const h = Number(prof.chieuCaoCm ?? prof.heightCm);
  const w = Number(prof.canNangKg ?? prof.weightKg);
  if (!h && !w && !g) return false;

  const nextGender = g || bodyState.gender;
  bodyState = createBodyState(
    nextGender,
    h || (nextGender === 'female' ? 162 : 170),
    w || (nextGender === 'female' ? 52 : 65),
    {
      shoulderCm: prof.rongVaiCm ?? prof.shoulderCm,
      chestCm: prof.vongNgucCm ?? prof.chestCm,
      waistCm: prof.vongEoCm ?? prof.waistCm,
      hipCm: prof.vongHongCm ?? prof.hipCm,
      skinHex: prof.tongDa ?? prof.maMauDaHex ?? prof.skinHex
    }
  );
  return true;
}

function getCsrfToken() {
  return document.querySelector(
    '#vton3dTokenWrap input[name="__RequestVerificationToken"], input[name="__RequestVerificationToken"]'
  )?.value || '';
}

function notifyToast(message, isSuccess = true) {
  if (typeof window.showCartToast === 'function') {
    window.showCartToast(message, isSuccess);
    return;
  }
  const statusEl = document.getElementById('v3mBodySaveStatus');
  if (statusEl) {
    statusEl.innerHTML = `<span class="${isSuccess ? 'v3m-status-ok' : 'v3m-status-err'}">${escapeHtml(message)}</span>`;
  }
}

/* =========================================================================
   LOCAL FIT & SIZE EVALUATION (ALL 4 SLOTS: TOP, BOTTOM, SHOES, ACCESSORY)
   ========================================================================= */

function estimateRecommendedShoeSize(bState) {
  const isFemale = bState.gender === 'female';
  const h = bState.heightCm;
  const bmiOffset = (bState.bmi - (isFemale ? 19.5 : 22.2)) >= 3.2 ? 1 : 0;
  if (isFemale) {
    const base = h < 154 ? 35 : h < 159 ? 36 : h < 165 ? 37 : h < 171 ? 38 : 39;
    return String(clamp(base + bmiOffset, 35, 40));
  }
  const base = h < 164 ? 39 : h < 169 ? 40 : h < 175 ? 41 : h < 181 ? 42 : h < 186 ? 43 : 44;
  return String(clamp(base + bmiOffset, 39, 44));
}

function evaluateProductSizesForBody(product, bState, activeColorName = null) {
  if (!product) return { recommendedSize: 'M', evaluations: {} };
  const slot = product.slot || 'top';
  const variants = product.bienThes || [];

  const stockBySize = new Map();
  const variantSizes = [];
  for (const bt of variants) {
    if (activeColorName && bt.mauSac !== activeColorName) continue;
    const sz = getVariantSize(bt);
    if (!sz) continue;
    if (!stockBySize.has(sz)) variantSizes.push(sz);
    stockBySize.set(sz, (stockBySize.get(sz) || 0) + Math.max(0, Number(bt.tonKho ?? 50)));
  }
  if (variantSizes.length === 0) {
    for (const bt of variants) {
      const sz = getVariantSize(bt);
      if (!sz) continue;
      if (!stockBySize.has(sz)) variantSizes.push(sz);
      stockBySize.set(sz, (stockBySize.get(sz) || 0) + Math.max(0, Number(bt.tonKho ?? 50)));
    }
  }

  const sizeRows = (product.bangKichCos || []).filter(
    (r) => Number(r.vongNgucCm) > 0 || Number(r.vongEoCm) > 0 || Number(r.vongHongCm) > 0
  );

  // 1. Garment cm table evaluation for Top / Bottom
  if ((slot === 'top' || slot === 'bottom') && sizeRows.length > 0) {
    const stretchFactor = 1 + (Number(product.doCoGianVai) || 5) / 100;
    const evaluations = {};
    let bestSize = String(sizeRows[0].kichCo || 'M').trim();
    let bestScore = -9999;

    for (const row of sizeRows) {
      const szCode = String(row.kichCo || '').trim();
      if (!szCode) continue;

      const zones = [];
      if (slot !== 'bottom' && Number(row.vongNgucCm) > 0) {
        zones.push({ key: 'chest', label: 'Ngực', user: bState.chestCm, garment: Math.round(Number(row.vongNgucCm)) });
      }
      if (Number(row.vongEoCm) > 0) {
        zones.push({ key: 'waist', label: 'Eo', user: bState.waistCm, garment: Math.round(Number(row.vongEoCm)) });
      }
      if (slot !== 'top' && Number(row.vongHongCm) > 0) {
        zones.push({ key: 'hip', label: 'Hông', user: bState.hipCm, garment: Math.round(Number(row.vongHongCm)) });
      }

      let score = 100;
      const zoneDetails = zones.map((z) => {
        const maxAllow = z.garment * stretchFactor;
        const ease = z.garment - z.user;
        if (z.user > maxAllow) {
          score -= 55;
          return { ...z, status: 'TOO_TIGHT', badge: 'Chật', color: '#B91C1C', bg: '#FEF2F2', textColor: '#991B1B' };
        }
        if (ease < 2.5) {
          score -= 12;
          return { ...z, status: 'SLIM', badge: 'Ôm gọn', color: '#B45309', bg: '#FFFBEB', textColor: '#92400E' };
        }
        if (ease <= 13) {
          score += 10;
          return { ...z, status: 'PERFECT', badge: 'Vừa đẹp', color: '#15803D', bg: '#F0FDF4', textColor: '#166534' };
        }
        score -= Math.min(35, (ease - 13) * 2.5);
        return { ...z, status: 'LOOSE', badge: 'Thoải mái', color: '#334155', bg: '#F1F5F9', textColor: '#1E293B' };
      });

      const stock = stockBySize.has(szCode) ? stockBySize.get(szCode) : 50;
      const hasTight = zoneDetails.some((d) => d.status === 'TOO_TIGHT');
      const overallColor = stock <= 0 ? '#9CA3AF'
        : hasTight ? '#B91C1C'
        : zoneDetails.some((d) => d.status === 'SLIM') ? '#B45309'
        : '#15803D';

      const rankScore = score + (stock > 0 ? 12 : -40);
      evaluations[szCode] = { size: szCode, score, stock, overallColor, zoneDetails };
      if (rankScore > bestScore) {
        bestScore = rankScore;
        bestSize = szCode;
      }
    }
    return { recommendedSize: bestSize, evaluations };
  }

  // 2. Shoes size evaluation (EU 35..44)
  if (slot === 'shoes') {
    const idealNum = Number(estimateRecommendedShoeSize(bState));
    const sizes = variantSizes.length > 0 ? variantSizes : [String(idealNum)];
    const evaluations = {};
    let bestSize = sizes[0];
    let bestRank = -999;

    for (const sz of sizes) {
      const stock = stockBySize.has(sz) ? stockBySize.get(sz) : 50;
      const num = parseFloat(sz);
      const diff = Number.isFinite(num) ? Math.abs(num - idealNum) : 0;
      const score = Math.max(40, Math.round(100 - diff * 18));
      const overallColor = stock <= 0 ? '#9CA3AF' : diff <= 0.5 ? '#15803D' : diff <= 1 ? '#B45309' : '#B91C1C';
      const rank = score + (stock > 0 ? 25 : -40);
      evaluations[sz] = {
        size: sz,
        score,
        stock,
        overallColor,
        note: Number.isFinite(num)
          ? `Chiều cao ${bState.heightCm} cm (${genderToVietnamese(bState.gender)}) hợp chuẩn cỡ giày ${idealNum}.`
          : 'Phom giày tiêu chuẩn.'
      };
      if (rank > bestRank) {
        bestRank = rank;
        bestSize = sz;
      }
    }
    return { recommendedSize: bestSize, evaluations };
  }

  // 3. Accessories / Fallback variant sizes
  const sizes = variantSizes.length > 0 ? variantSizes : ['Freesize'];
  const evaluations = {};
  let bestSize = sizes[0];
  for (const sz of sizes) {
    const stock = stockBySize.has(sz) ? stockBySize.get(sz) : 50;
    if (stock > 0 && (evaluations[bestSize]?.stock ?? 0) <= 0) {
      bestSize = sz;
    }
    evaluations[sz] = {
      size: sz,
      score: 95,
      stock,
      overallColor: stock > 0 ? '#15803D' : '#9CA3AF',
      note: 'Kích cỡ phụ kiện tiêu chuẩn dễ phối.'
    };
  }
  return { recommendedSize: bestSize, evaluations };
}

/* =========================================================================
   CATALOG & PRODUCT LOADING
   ========================================================================= */

async function ensureCatalogLoaded() {
  if (catalogLoaded) return catalogProducts;
  if (catalogLoadingPromise) return catalogLoadingPromise;

  catalogLoadingPromise = (async () => {
    try {
      const res = await fetch('/api/studio25d/catalog', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      geminiConfigured = Boolean(data?.geminiConfigured);

      const rawList = Array.isArray(data?.products) ? data.products : [];
      catalogProducts = rawList.map(normalizeProductObject).filter(Boolean);
      catalogById.clear();
      for (const p of catalogProducts) {
        catalogById.set(p.maSanPham, p);
      }

      const serverProfile = data?.profile;
      const localProfile = loadLocalBodyProfile();
      if (serverProfile?.isAuthenticated) {
        if (applySavedProfileData(serverProfile)) {
          userHasSavedProfile = true;
          saveLocalBodyProfile(serverProfile);
        }
      } else if (localProfile && applySavedProfileData(localProfile)) {
        userHasSavedProfile = true;
      }

      catalogLoaded = true;
    } catch (err) {
      console.warn('Studio25D catalog load warning:', err);
      const localProfile = loadLocalBodyProfile();
      if (localProfile && applySavedProfileData(localProfile)) {
        userHasSavedProfile = true;
      }
    } finally {
      catalogLoadingPromise = null;
    }

    syncBodyControlsUI();
    studio?.setGender(bodyState.gender, { clearUserPhoto: false });
    studio?.setBody(bodyState);
    if (geminiConfigured && studio) {
      const hasAnyWorn = SLOT_ORDER.some((s) => Boolean(wornSlots[s]?.product));
      studio.setUseGeminiAi(true, { triggerNow: hasAnyWorn });
    }
    renderWardrobePicker();
    return catalogProducts;
  })();

  return catalogLoadingPromise;
}

async function resolveProductById(productId) {
  const id = Number(productId);
  if (!id) return null;
  await ensureCatalogLoaded();
  if (catalogById.has(id)) return catalogById.get(id);

  try {
    const res = await fetch(`/api/tryon3d/product/${id}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data?.success || !data.product) return null;
    const norm = normalizeProductObject(data.product);
    if (norm) {
      catalogById.set(norm.maSanPham, norm);
    }
    return norm;
  } catch {
    return null;
  }
}

function findMatchingColor(product, preferredColor) {
  const bts = product?.bienThes || [];
  if (!bts.length) return 'Mặc định';
  if (preferredColor) {
    const target = String(preferredColor).trim().toLowerCase();
    const hit = bts.find((b) => String(b.mauSac || '').trim().toLowerCase() === target);
    if (hit) return hit.mauSac;
  }
  const inStock = bts.find((b) => (b.tonKho ?? 50) > 0);
  return (inStock || bts[0]).mauSac || 'Mặc định';
}

function findMatchingSize(product, fitResult, preferredSize) {
  if (preferredSize) {
    const target = String(preferredSize).trim().toUpperCase();
    const evalHit = Object.keys(fitResult?.evaluations || {}).find((k) => k.trim().toUpperCase() === target);
    if (evalHit) return evalHit;
    const varHit = (product?.bienThes || []).find((b) => getVariantSize(b).toUpperCase() === target);
    if (varHit) return getVariantSize(varHit);
  }
  return fitResult?.recommendedSize || getVariantSize(product?.bienThes?.[0]) || 'M';
}

function resolveSlotVariant(product, colorName, sizeCode) {
  const bts = product?.bienThes || [];
  if (!bts.length) return null;
  const targetCol = String(colorName || '').trim().toLowerCase();
  const targetSz = String(sizeCode || '').trim().toUpperCase();

  return (
    bts.find(
      (b) =>
        (!targetCol || String(b.mauSac || '').trim().toLowerCase() === targetCol) &&
        (!targetSz || getVariantSize(b).toUpperCase() === targetSz)
    ) ||
    bts.find((b) => !targetCol || String(b.mauSac || '').trim().toLowerCase() === targetCol) ||
    bts.find((b) => !targetSz || getVariantSize(b).toUpperCase() === targetSz) ||
    bts[0]
  );
}

/* =========================================================================
   EQUIPPING & SYNCHRONIZING SLOTS ON 2.5D TURNTABLE STAGE
   ========================================================================= */

async function equipProductIntoModal(productOrId, opts = {}) {
  const product = typeof productOrId === 'object' && productOrId?.maSanPham
    ? normalizeProductObject(productOrId)
    : await resolveProductById(productOrId);

  if (!product) return false;

  // If guest has no saved profile and hasn't manually picked a gender yet, match product's gender
  if (!userHasSavedProfile && !userManuallySelectedGender) {
    const prodGender = normalizeGenderKey(product.gioiTinh);
    if (prodGender && prodGender !== bodyState.gender) {
      bodyState = createBodyState(
        prodGender,
        prodGender === 'female' ? 164 : 173,
        prodGender === 'female' ? 52 : 66
      );
      syncBodyControlsUI();
      studio?.setGender(bodyState.gender, { clearUserPhoto: false });
      studio?.setBody(bodyState);
    }
  }

  const slot = product.slot || 'top';
  if (opts.isPrimaryOpen) {
    primarySlot = slot;
    inspectedSlot = slot;
    if (!pageBaseProductId) pageBaseProductId = product.maSanPham;
    // Clear stale paired slots from previous product modal opens
    for (const s of SLOT_ORDER) {
      if (s !== slot && wornSlots[s]) {
        wornSlots[s] = null;
        await studio?.removeSlot(s, { skipScan: true, skipUndo: true });
      }
    }
  } else if (opts.focusInspect !== false) {
    inspectedSlot = slot;
  }

  const colorName = findMatchingColor(product, opts.colorName);
  const fitResult = evaluateProductSizesForBody(product, bodyState, colorName);
  const sizeCode = findMatchingSize(product, fitResult, opts.sizeCode);
  const variant = resolveSlotVariant(product, colorName, sizeCode);

  wornSlots[slot] = {
    product,
    variant,
    colorName,
    sizeCode,
    fitResult
  };

  renderPairedStrip();
  renderWardrobePicker();
  renderRightInspectedProduct();
  scheduleAiAdvisor(opts.advisorDelayMs ?? 80);

  if (studio) {
    if (geminiConfigured && !studio.useGeminiAi) {
      studio.setUseGeminiAi(true, { triggerNow: false });
    }
    // Kick off instant 0ms 2.5D drape + Laser Scan Wipe, followed by non-blocking background Gemini AI synthesis
    studio.setSlot(slot, product, variant, {
      itemLabel: product.tenSanPham,
      skipScan: Boolean(opts.skipScan)
    }).catch((err) => console.warn('setSlot warning:', err));
  }

  return true;
}

async function unequipSlot(slot) {
  if (!wornSlots[slot]) return;
  const activeCount = SLOT_ORDER.filter((s) => Boolean(wornSlots[s])).length;
  if (activeCount <= 1) return; // Always keep at least 1 worn item in modal

  wornSlots[slot] = null;
  await studio?.removeSlot(slot, { itemLabel: `Bỏ ${SLOT_LABELS[slot] || 'món phối'}` });

  if (inspectedSlot === slot || !wornSlots[inspectedSlot]) {
    inspectedSlot = SLOT_ORDER.find((s) => Boolean(wornSlots[s])) || primarySlot;
  }

  renderPairedStrip();
  renderWardrobePicker();
  renderRightInspectedProduct();
  scheduleAiAdvisor(100);
}

/* =========================================================================
   RIGHT COLUMN UI: PRODUCT SUMMARY, SWATCHES, SIZES, CART & STUDIO LINK
   ========================================================================= */

function syncHeaderStudioLinkAndDetailsPage() {
  const activeState = wornSlots[inspectedSlot];
  const product = activeState?.product;
  const studioLink = document.getElementById('vton3dStudioLink');
  if (studioLink) {
    const q = new URLSearchParams();
    const mainProd = wornSlots[primarySlot]?.product || product;
    if (mainProd?.maSanPham) q.set('productId', String(mainProd.maSanPham));
    if (wornSlots.top?.product?.maSanPham) q.set('topId', String(wornSlots.top.product.maSanPham));
    if (wornSlots.bottom?.product?.maSanPham) q.set('bottomId', String(wornSlots.bottom.product.maSanPham));
    const accOrShoe = wornSlots.accessory?.product || wornSlots.shoes?.product;
    if (accOrShoe?.maSanPham) q.set('accessoryId', String(accOrShoe.maSanPham));
    q.set('gender', genderToVietnamese(bodyState.gender));
    studioLink.href = `/Outfit?${q.toString()}`;
  }

  // Sync variant back to Details.cshtml only if the inspected product matches the detail page's product
  if (product && pageBaseProductId && product.maSanPham === pageBaseProductId && activeState.variant) {
    if (typeof window.selectVariant === 'function') {
      const targetId = activeState.variant.maBienThe;
      const pills = document.querySelectorAll('.variant-option');
      for (const pill of pills) {
        const vid = Number(pill.getAttribute('data-variant-id') || 0);
        const oc = pill.getAttribute('onclick') || '';
        if (vid === targetId || oc.includes(`(this, ${targetId},`) || oc.includes(` ${targetId},`)) {
          if (!pill.classList.contains('selected')) {
            pill.click();
          }
          break;
        }
      }
    }
  }
}

function renderRightInspectedProduct() {
  const slotState = wornSlots[inspectedSlot];
  const nameEl = document.getElementById('vton3dProdName');
  const priceEl = document.getElementById('vton3dProdPrice');
  const imgEl = document.getElementById('vton3dProdImg');
  const slotBadgeEl = document.getElementById('vton3dProdSlotBadge');
  const cartLabel = document.getElementById('vton3dAddRecCartLabel');
  const comboBtn = document.getElementById('v3mAddComboBtn');
  const comboLabel = document.getElementById('v3mAddComboLabel');

  if (!slotState?.product) {
    if (pendingPreviewMeta) {
      if (nameEl) nameEl.textContent = pendingPreviewMeta.name || 'Đang tải sản phẩm...';
      if (priceEl && pendingPreviewMeta.price) priceEl.textContent = pendingPreviewMeta.price;
      if (imgEl && pendingPreviewMeta.imageUrl) imgEl.src = pendingPreviewMeta.imageUrl;
    }
    return;
  }

  const { product } = slotState;
  slotState.fitResult = evaluateProductSizesForBody(product, bodyState, slotState.colorName);
  if (!slotState.sizeCode) {
    slotState.sizeCode = slotState.fitResult.recommendedSize;
  }
  slotState.variant = resolveSlotVariant(product, slotState.colorName, slotState.sizeCode);

  const unitPrice = Number(slotState.variant?.gia || product.gia || 0);
  if (slotBadgeEl) {
    slotBadgeEl.textContent = `${SLOT_LABELS[product.slot] || 'Trang phục'} · ${product.loaiSanPham || 'Thời trang'}`;
  }
  if (nameEl) nameEl.textContent = product.tenSanPham;
  if (priceEl) priceEl.textContent = `${unitPrice.toLocaleString('vi-VN')} ₫`;
  if (imgEl) imgEl.src = slotState.variant?.hinhAnh || product.hinhAnh || '/images/no-image.png';

  renderColorSwatches(slotState);
  renderSizeButtonsAndFit(slotState);

  if (cartLabel) {
    const sz = slotState.sizeCode || '';
    cartLabel.textContent = sz && sz.toLowerCase() !== 'freesize'
      ? `Thêm vào giỏ · Size ${sz}`
      : 'Thêm vào giỏ';
  }

  const wornList = SLOT_ORDER.map((s) => wornSlots[s]).filter(Boolean);
  if (comboBtn && comboLabel) {
    if (wornList.length >= 2) {
      const total = wornList.reduce((sum, entry) => sum + Number(entry.variant?.gia || entry.product?.gia || 0), 0);
      comboBtn.classList.remove('d-none');
      comboLabel.textContent = `Thêm trọn bộ (${wornList.length} món · ${total.toLocaleString('vi-VN')} ₫)`;
    } else {
      comboBtn.classList.add('d-none');
    }
  }

  syncHeaderStudioLinkAndDetailsPage();
}

function renderColorSwatches(slotState) {
  const wrap = document.getElementById('vton3dColorSwatches');
  if (!wrap || !slotState?.product) return;
  wrap.innerHTML = '';

  const seen = new Set();
  const colors = [];
  for (const bt of slotState.product.bienThes || []) {
    const key = String(bt.mauSac || 'Mặc định').trim();
    if (!seen.has(key)) {
      seen.add(key);
      colors.push(bt);
    }
  }

  if (colors.length === 0) {
    wrap.innerHTML = '<span class="v3m-empty">Tiêu chuẩn theo ảnh gốc</span>';
    return;
  }

  colors.forEach((c) => {
    const active = c.mauSac === slotState.colorName;
    const cleanLabel = formatDisplayColorLabel(c.mauSac, '') || 'Bản gốc';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `v3m-color-chip${active ? ' is-active' : ''}`;
    btn.setAttribute('aria-pressed', String(active));
    btn.innerHTML = `<span class="v3m-swatch" style="background:${escapeHtml(c.maMauHex || '#CBD5E1')};"></span><span>${escapeHtml(cleanLabel)}</span>`;
    btn.addEventListener('click', () => {
      slotState.colorName = c.mauSac;
      slotState.variant = resolveSlotVariant(slotState.product, slotState.colorName, slotState.sizeCode);
      renderRightInspectedProduct();
      scheduleAiAdvisor(140);
      studio?.setSlot(slotState.product.slot, slotState.product, slotState.variant, {
        itemLabel: `${slotState.product.tenSanPham} (${cleanLabel})`
      }).catch((err) => console.warn('swatch setSlot warning:', err));
    });
    wrap.appendChild(btn);
  });
}

function renderSizeButtonsAndFit(slotState) {
  const sizesWrap = document.getElementById('vton3dSizeButtons');
  const detailWrap = document.getElementById('vton3dFitDetails');
  const recBadge = document.getElementById('vton3dRecSizeBadge');
  if (!sizesWrap || !slotState?.product) return;

  const fitResult = slotState.fitResult || { recommendedSize: 'M', evaluations: {} };
  if (recBadge) {
    recBadge.textContent = `Gợi ý: ${fitResult.recommendedSize}`;
  }

  sizesWrap.innerHTML = '';
  const sizeKeys = Object.keys(fitResult.evaluations || {});
  if (sizeKeys.length === 0) {
    sizesWrap.innerHTML = '<span class="v3m-empty">Freesize tiêu chuẩn</span>';
    if (detailWrap) detailWrap.innerHTML = '';
    return;
  }

  sizeKeys.forEach((sz) => {
    const ev = fitResult.evaluations[sz];
    const isSel = String(sz).toUpperCase() === String(slotState.sizeCode || '').toUpperCase();
    const isRec = String(sz).toUpperCase() === String(fitResult.recommendedSize || '').toUpperCase();
    const isOut = typeof ev.stock === 'number' && ev.stock <= 0;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `v3m-size-chip${isSel ? ' is-active' : ''}${isRec ? ' is-rec' : ''}${isOut ? ' is-out' : ''}`;
    btn.setAttribute('aria-pressed', String(isSel));
    btn.title = isOut ? `Size ${sz} (tạm hết hàng)` : isRec ? `Size ${sz} (gợi ý phù hợp)` : `Size ${sz}`;
    btn.innerHTML = `<span>${escapeHtml(sz)}</span><span class="v3m-dot" style="background:${escapeHtml(ev.overallColor || '#15803D')};"></span>`;
    btn.addEventListener('click', () => {
      slotState.sizeCode = sz;
      slotState.variant = resolveSlotVariant(slotState.product, slotState.colorName, slotState.sizeCode);
      renderRightInspectedProduct();
      scheduleAiAdvisor(120);
    });
    sizesWrap.appendChild(btn);
  });

  if (detailWrap) {
    const activeKey = sizeKeys.find((k) => k.toUpperCase() === String(slotState.sizeCode || '').toUpperCase()) || sizeKeys[0];
    const activeEval = fitResult.evaluations[activeKey];
    const noun = slotState.product.slot === 'bottom' ? 'Quần' : 'Áo';

    if (activeEval?.zoneDetails?.length) {
      detailWrap.innerHTML = activeEval.zoneDetails.map((z) => `
        <div class="v3m-fit-row">
          <span class="v3m-fit-label">${escapeHtml(z.label)} <span class="v3m-fit-nums">Bạn ${z.user} · ${noun} ${z.garment} cm</span></span>
          <span class="v3m-fit-state" style="background:${escapeHtml(z.bg || '#F4F1EB')};color:${escapeHtml(z.textColor || '#111111')};">${escapeHtml(z.badge)}</span>
        </div>
      `).join('');
    } else if (activeEval?.note) {
      detailWrap.innerHTML = `<p class="v3m-empty pt-1">${escapeHtml(activeEval.note)}</p>`;
    } else {
      detailWrap.innerHTML = '';
    }
  }
}

/* =========================================================================
   LEFT COLUMN: PAIRED STRIP & QUICK WARDROBE PICKER
   ========================================================================= */

function renderPairedStrip() {
  const strip = document.getElementById('v3mPairedStrip');
  if (!strip) return;

  const wornEntries = SLOT_ORDER
    .map((slot) => ({ slot, state: wornSlots[slot] }))
    .filter((x) => Boolean(x.state?.product));

  if (wornEntries.length <= 1) {
    strip.innerHTML = '';
    return;
  }

  strip.innerHTML = wornEntries.map(({ slot, state }) => {
    const isInspected = slot === inspectedSlot;
    return `
      <span class="v3m-paired-pill${isInspected ? ' is-inspected' : ''}">
        <button type="button" class="v3m-paired-pill-name" data-v3m-focus-slot="${slot}" title="Xem &amp; chọn size ${escapeHtml(state.product.tenSanPham)}">
          ${escapeHtml(SLOT_LABELS[slot])}: ${escapeHtml(state.product.tenSanPham)}
        </button>
        <button type="button" class="v3m-paired-pill-remove" data-v3m-remove-slot="${slot}" title="Bỏ món này" aria-label="Bỏ ${escapeHtml(SLOT_LABELS[slot])}">&times;</button>
      </span>
    `;
  }).join('');
}

function renderWardrobePicker() {
  const grid = document.getElementById('v3mWardrobeGrid');
  if (!grid) return;

  if (!catalogLoaded && catalogProducts.length === 0) {
    grid.innerHTML = '<p class="v3m-empty" style="grid-column: 1 / -1;">Đang tải tủ đồ 2.5D...</p>';
    return;
  }

  const targetGenderVn = genderToVietnamese(bodyState.gender).toLowerCase();
  const q = wardrobeSearchQuery.trim().toLowerCase();

  let list = catalogProducts.filter((p) => {
    const pg = String(p.gioiTinh || '').trim().toLowerCase();
    const genderOk = !pg || pg === 'unisex' || pg === targetGenderVn;
    if (!genderOk) return false;

    if (activeWardrobeFilter === 'pair') {
      return p.slot !== primarySlot;
    }
    return p.slot === activeWardrobeFilter;
  });

  if (q) {
    list = list.filter(
      (p) =>
        p.tenSanPham.toLowerCase().includes(q) ||
        p.loaiSanPham.toLowerCase().includes(q)
    );
  }

  // Fallback without gender filter if category is empty
  if (list.length === 0 && !q) {
    list = catalogProducts.filter((p) =>
      activeWardrobeFilter === 'pair' ? p.slot !== primarySlot : p.slot === activeWardrobeFilter
    );
  }

  const shown = list.slice(0, 24);
  if (shown.length === 0) {
    grid.innerHTML = '<p class="v3m-empty" style="grid-column: 1 / -1;">Không tìm thấy món phù hợp.</p>';
    return;
  }

  grid.innerHTML = shown.map((p) => {
    const isWorn = wornSlots[p.slot]?.product?.maSanPham === p.maSanPham;
    const badgeLabel = isWorn ? 'Đang mặc' : (SLOT_LABELS[p.slot] || 'Phối');
    return `
      <button type="button" class="v3m-wcard${isWorn ? ' is-worn' : ''}" data-v3m-pick-id="${p.maSanPham}">
        <div class="v3m-wcard-thumb-wrap">
          <img src="${escapeHtml(p.hinhAnh)}" alt="${escapeHtml(p.tenSanPham)}" class="v3m-wcard-thumb" loading="lazy" onerror="this.src='/images/no-image.png'" />
          <span class="v3m-wcard-badge">${escapeHtml(badgeLabel)}</span>
        </div>
        <span class="v3m-wcard-name">${escapeHtml(p.tenSanPham)}</span>
        <span class="v3m-wcard-price">${Number(p.gia || 0).toLocaleString('vi-VN')} ₫</span>
      </button>
    `;
  }).join('');
}

/* =========================================================================
   STYLE & FIT — AI NHẬN XÉT HỒ SƠ (POST /api/tryon3d/ai-advisor)
   ========================================================================= */

function findPairedProductId(targetSlot) {
  for (const s of SLOT_ORDER) {
    if (s !== targetSlot && wornSlots[s]?.product?.maSanPham) {
      return wornSlots[s].product.maSanPham;
    }
  }
  return null;
}

function scheduleAiAdvisor(delayMs = 180) {
  if (advisorTimerId) clearTimeout(advisorTimerId);
  advisorTimerId = window.setTimeout(() => {
    advisorTimerId = 0;
    requestModalAiAdvisor();
  }, delayMs);
}

async function requestModalAiAdvisor() {
  const bodyEl = document.getElementById('vton3dAiAdvisorBody');
  if (!bodyEl) return;

  const slotState = wornSlots[inspectedSlot];
  const product = slotState?.product;
  if (!product?.maSanPham) {
    if (advisorAbortCtrl) {
      advisorAbortCtrl.abort();
      advisorAbortCtrl = null;
    }
    bodyEl.classList.remove('is-loading');
    bodyEl.innerHTML = '<p class="v3m-empty">Đang chờ thông tin sản phẩm...</p>';
    return;
  }

  if (advisorAbortCtrl) advisorAbortCtrl.abort();
  const ctrl = new AbortController();
  advisorAbortCtrl = ctrl;

  if (advisorRenderedProductId !== product.maSanPham) {
    bodyEl.innerHTML = `
      <div class="v3m-ai-loading">
        <span class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></span>
        <span>Đang đối chiếu hồ sơ...</span>
      </div>
    `;
  } else {
    bodyEl.classList.add('is-loading');
  }

  const variant = slotState.variant || resolveSlotVariant(product, slotState.colorName, slotState.sizeCode);
  const pairedProductId = findPairedProductId(inspectedSlot);
  const payload = {
    maSanPham: Number(product.maSanPham),
    mauSac: slotState.colorName || variant?.mauSac || '',
    kichCo: slotState.sizeCode || getVariantSize(variant) || '',
    pairedProductId,
    gender: genderToVietnamese(bodyState.gender),
    heightCm: Number(bodyState.heightCm),
    weightKg: Number(bodyState.weightKg),
    chestCm: Number(bodyState.chestCm),
    waistCm: Number(bodyState.waistCm),
    hipCm: Number(bodyState.hipCm),
    skinTone: bodyState.skinHex,
    liveBody: {
      gioiTinh: bodyState.gender === 'female' ? 'female' : 'male',
      chieuCaoCm: Number(bodyState.heightCm),
      canNangKg: Number(bodyState.weightKg),
      rongVaiCm: Number(bodyState.shoulderCm),
      vongNgucCm: Number(bodyState.chestCm),
      vongEoCm: Number(bodyState.waistCm),
      vongHongCm: Number(bodyState.hipCm),
      maMauDaHex: bodyState.skinHex
    }
  };

  try {
    const csrfToken = getCsrfToken();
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
      throw new Error(data?.message || 'Chưa nhận được kết quả phân tích.');
    }

    advisorRenderedProductId = product.maSanPham;
    bodyEl.classList.remove('is-loading');
    renderModalAiAdvisorResult(bodyEl, evaluation, slotState);
  } catch (err) {
    if (err?.name === 'AbortError') return;
    bodyEl.classList.remove('is-loading');
    bodyEl.innerHTML = '<p class="v3m-empty">Chưa tải được nhận xét AI lúc này. Hãy tham khảo độ vừa kích cỡ phía trên.</p>';
  }
}

function renderPercentageBarRow(label, rawPct) {
  const pct = clamp(Math.round(Number(rawPct) || 0), 0, 100);
  const isOk = pct >= 78;
  const fillMod = pct >= 78 ? 'ok' : pct >= 58 ? 'warn' : 'low';
  const iconHtml = isOk
    ? '<span class="v3m-ai-bar-icon v3m-ai-bar-icon--ok" aria-hidden="true"><i class="fas fa-check"></i></span>'
    : '<span class="v3m-ai-bar-icon v3m-ai-bar-icon--warn" aria-hidden="true">!</span>';

  return `
    <div class="v3m-ai-bar-item">
      <div class="v3m-ai-bar-head">
        <span class="v3m-ai-bar-label">${iconHtml}<span>${escapeHtml(label)}</span></span>
        <span class="v3m-ai-bar-pct">${pct}%</span>
      </div>
      <div class="v3m-ai-bar-track" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100">
        <div class="v3m-ai-bar-fill v3m-ai-bar-fill--${fillMod}" style="width: ${pct}%;"></div>
      </div>
    </div>
  `;
}

function renderModalAiAdvisorResult(bodyEl, rawEval, slotState) {
  const product = slotState?.product;
  if (!product) return;

  const score = clamp(Math.round(Number(rawEval.score ?? rawEval.Score ?? rawEval.fitScore ?? rawEval.matchScore ?? 78)), 0, 100);
  const sizeFitScore = rawEval.sizeFitScore ?? rawEval.SizeFitScore ?? score;
  const styleMatchScore = rawEval.styleMatchScore ?? rawEval.StyleMatchScore ?? score;
  const bodyHarmonyScore = rawEval.bodyHarmonyScore ?? rawEval.BodyHarmonyScore ?? score;

  const isSuitable = Boolean(rawEval.isSuitable ?? rawEval.IsSuitable ?? (score >= 70));
  const rawVerdict = String(rawEval.verdict ?? rawEval.Verdict ?? (isSuitable ? 'suitable' : score >= 55 ? 'caution' : 'not_suitable')).toLowerCase();

  let verdictMod = 'unsuitable';
  let defaultVerdictLabel = 'Chưa phù hợp';
  if (rawVerdict === 'suitable' || rawVerdict === 'good' || rawVerdict === 'match') {
    verdictMod = 'suitable';
    defaultVerdictLabel = 'Phù hợp với bạn';
  } else if (rawVerdict === 'caution' || rawVerdict === 'warning' || rawVerdict === 'moderate') {
    verdictMod = 'caution';
    defaultVerdictLabel = 'Khá phù hợp (lưu ý)';
  }
  const verdictLabel = String(rawEval.verdictLabel ?? rawEval.VerdictLabel ?? defaultVerdictLabel).trim();

  const ps = rawEval.profileSummary || rawEval.ProfileSummary || {};
  const profileSource = String(ps.profileSource ?? ps.ProfileSource ?? 'live_session');
  const isAuthenticated = Boolean(ps.isAuthenticated ?? ps.IsAuthenticated ?? (profileSource === 'database_account'));
  const sourceLabel = String(
    ps.profileSourceLabel ?? ps.ProfileSourceLabel ??
    (profileSource === 'database_account' ? 'Hồ sơ tài khoản'
      : profileSource === 'saved_body_profile' ? 'Số đo đã lưu'
      : 'Số đo phiên thử')
  ).trim();

  const customerName = String(ps.customerName ?? ps.CustomerName ?? ps.hoTen ?? '').trim();
  const rawGender = String(ps.genderLabel ?? ps.GenderLabel ?? ps.dbGender ?? ps.gender ?? '').trim();
  const genderLabel = normalizeGenderKey(rawGender)
    ? genderToVietnamese(rawGender)
    : (rawGender || genderToVietnamese(bodyState.gender));

  const heightCm = Math.round(Number(ps.heightCm ?? ps.HeightCm ?? bodyState.heightCm) || bodyState.heightCm);
  const weightKg = Math.round(Number(ps.weightKg ?? ps.WeightKg ?? bodyState.weightKg) || bodyState.weightKg);
  const orderCount = Number(ps.orderCount ?? ps.OrderCount ?? 0);
  const prefCats = ps.preferredCategories || ps.topCategories;
  const styleTag = String(
    ps.styleTag ?? ps.StyleTag ??
    (Array.isArray(prefCats) && prefCats.length ? prefCats.slice(0, 2).join(', ') : '')
  ).trim();
  const vipTier = String(ps.vipTier ?? ps.VipTier ?? '').trim();
  const missingProfileHint = String(ps.missingProfileHint ?? ps.MissingProfileHint ?? '').trim();

  let orderOrStyleBadge = '';
  if (styleTag) {
    orderOrStyleBadge = `<span class="v3m-ai-style-tag">${escapeHtml(styleTag)}</span>`;
  } else if (orderCount > 0) {
    orderOrStyleBadge = `<span class="v3m-ai-style-tag">${orderCount} đơn đã mua</span>`;
  } else if (vipTier && vipTier.toLowerCase() !== 'thường' && vipTier.toLowerCase() !== 'member') {
    orderOrStyleBadge = `<span class="v3m-ai-style-tag">${escapeHtml(vipTier)}</span>`;
  }

  let profileHintHtml = '';
  if (!isAuthenticated || missingProfileHint) {
    const returnUrl = encodeURIComponent(window.location.pathname + window.location.search);
    const hintText = missingProfileHint || (!isAuthenticated ? 'Đăng nhập để đối chiếu lịch sử mua và hồ sơ cá nhân.' : '');
    const actionLink = !isAuthenticated
      ? `<a href="/Auth/Login?returnUrl=${returnUrl}" class="v3m-ai-inline-link">Đăng nhập</a>`
      : `<a href="/KhachHangs/Profile" class="v3m-ai-inline-link">Cập nhật hồ sơ</a>`;
    profileHintHtml = `
      <div class="v3m-ai-profile-hint">
        ${hintText ? `<span>${escapeHtml(hintText)}</span>` : ''}
        <span>
          ${actionLink}
          <span aria-hidden="true"> · </span>
          <button type="button" class="v3m-ai-inline-link" data-v3m-ai-save="1">Lưu số đo</button>
        </span>
      </div>
    `;
  }

  const aiNarrative = String(rawEval.aiNarrative ?? rawEval.AiNarrative ?? '').trim();
  const rawReasons = Array.isArray(rawEval.reasons ?? rawEval.Reasons) ? (rawEval.reasons ?? rawEval.Reasons) : [];
  const rankMap = { issue: 0, warning: 1, positive: 2 };
  const reasons = rawReasons
    .map((r, idx) => {
      if (typeof r === 'string') return { type: 'positive', title: '', detail: r, idx };
      const rt = String(r.type ?? r.Type ?? 'positive').toLowerCase();
      const normType = (rt === 'issue' || rt === 'error' || rt === 'negative') ? 'issue'
        : (rt === 'warning' || rt === 'caution') ? 'warning'
        : 'positive';
      return {
        type: normType,
        title: String(r.title ?? r.Title ?? '').trim(),
        detail: String(r.detail ?? r.Detail ?? '').trim(),
        idx
      };
    })
    .filter((r) => r.title || r.detail)
    .sort((a, b) => (rankMap[a.type] - rankMap[b.type]) || (a.idx - b.idx));

  const recSizeRaw = String(rawEval.recommendedSize ?? rawEval.RecommendedSize ?? '').trim();
  const matchedRecSize = recSizeRaw ? findMatchingSize(product, slotState.fitResult, recSizeRaw) : '';
  const currentSize = String(slotState.sizeCode || '').trim();
  const showQuickSize = Boolean(
    matchedRecSize &&
    currentSize &&
    matchedRecSize.toUpperCase() !== currentSize.toUpperCase()
  );

  const rawAlts = Array.isArray(rawEval.alternatives ?? rawEval.Alternatives) ? (rawEval.alternatives ?? rawEval.Alternatives) : [];

  bodyEl.innerHTML = `
    <div class="v3m-ai-verdict-row">
      <span class="v3m-ai-verdict-pill v3m-ai-verdict-pill--${verdictMod}">
        <span class="v3m-ai-verdict-dot" aria-hidden="true"></span>
        <span>${escapeHtml(verdictLabel)}</span>
      </span>
      <span class="v3m-ai-score">${score}<small>/100</small></span>
    </div>

    <div class="v3m-ai-bars">
      ${renderPercentageBarRow('Vừa số đo', sizeFitScore)}
      ${renderPercentageBarRow('Hợp phong cách', styleMatchScore)}
      ${renderPercentageBarRow('Tôn vóc dáng & tông da', bodyHarmonyScore)}
    </div>

    <div class="v3m-ai-profile-strip">
      <div class="v3m-ai-profile-main">
        <span class="v3m-ai-source-tag">${escapeHtml(sourceLabel)}</span>
        <span>Hồ sơ: <strong>${escapeHtml(customerName || 'Khách')}</strong> · ${escapeHtml(genderLabel)} · ${heightCm}cm/${weightKg}kg</span>
        ${orderOrStyleBadge}
      </div>
      ${profileHintHtml}
    </div>

    ${aiNarrative ? `<p class="v3m-ai-narrative">${escapeHtml(aiNarrative)}</p>` : ''}

    ${reasons.length > 0 ? `
      <ul class="v3m-ai-reasons">
        ${reasons.map((r) => `
          <li class="v3m-ai-reason v3m-ai-reason--${r.type}">
            ${r.title ? `
              <div class="v3m-ai-reason-head">
                <span class="v3m-ai-reason-dot" aria-hidden="true"></span>
                <span>${escapeHtml(r.title)}</span>
              </div>
            ` : ''}
            ${r.detail ? `<div>${escapeHtml(r.detail)}</div>` : ''}
          </li>
        `).join('')}
      </ul>
    ` : ''}

    ${showQuickSize ? `
      <button type="button" class="v3m-ai-quicksize-btn" data-v3m-ai-quicksize="${escapeHtml(matchedRecSize)}">
        Đổi sang size ${escapeHtml(matchedRecSize)}
      </button>
    ` : ''}

    ${rawAlts.length > 0 ? `
      <div class="v3m-ai-alt-section">
        <p class="v3m-ai-alt-heading">&#10022; Gợi ý phù hợp hơn</p>
        ${rawAlts.map((alt, idx) => {
          const altId = Number(alt.maSanPham ?? alt.MaSanPham ?? 0);
          const altName = String(alt.tenSanPham ?? alt.TenSanPham ?? 'Sản phẩm gợi ý').trim();
          const altPrice = Number(alt.gia ?? alt.Gia ?? 0);
          const altImg = String(alt.hinhAnh ?? alt.HinhAnh ?? '/images/no-image.png').trim() || '/images/no-image.png';
          const altRecSize = String(alt.recommendedSize ?? alt.RecommendedSize ?? '').trim();
          const altRecColorRaw = String(alt.recommendedColor ?? alt.RecommendedColor ?? '').trim();
          const altDisplayColor = formatDisplayColorLabel(altRecColorRaw, alt.recommendedColorLabel ?? alt.RecommendedColorLabel);
          const altMatchScore = Number(alt.matchScore ?? alt.MatchScore ?? alt.score ?? 0);
          const altWhy = String(alt.whyBetter ?? alt.WhyBetter ?? '').trim();
          return `
            <div class="v3m-ai-alt-card">
              <div class="v3m-ai-alt-top">
                <img src="${escapeHtml(altImg)}" alt="${escapeHtml(altName)}" class="v3m-ai-alt-thumb" onerror="this.src='/images/no-image.png'" />
                <div class="v3m-ai-alt-meta">
                  <div class="v3m-ai-alt-name-row">
                    <span class="v3m-ai-alt-name" title="${escapeHtml(altName)}">${escapeHtml(altName)}</span>
                    ${altMatchScore > 0 ? `<span class="v3m-ai-alt-match">${Math.round(altMatchScore)}%</span>` : ''}
                  </div>
                  <div class="v3m-ai-alt-sub">
                    <strong>${altPrice.toLocaleString('vi-VN')} ₫</strong>
                    ${altRecSize ? ` · Size: <strong>${escapeHtml(altRecSize)}</strong>` : ''}
                    ${altDisplayColor ? ` · ${escapeHtml(altDisplayColor)}` : ''}
                  </div>
                </div>
              </div>
              ${altWhy ? `<p class="v3m-ai-alt-why">${escapeHtml(altWhy)}</p>` : ''}
              <div class="v3m-ai-alt-actions">
                <button type="button"
                        class="v3m-ai-try-btn"
                        data-v3m-ai-try-alt="${idx}"
                        data-v3m-ai-try-id="${altId}"
                        data-v3m-ai-try-color="${escapeHtml(altRecColorRaw)}"
                        data-v3m-ai-try-size="${escapeHtml(altRecSize)}">Thử mẫu này</button>
                ${altId > 0 ? `<a href="/SanPham/Details/${altId}" class="v3m-ai-detail-link">Chi tiết</a>` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    ` : ''}
  `;
}

/* =========================================================================
   BODY CONTROLS, USER PHOTO UPLOAD & INLINE WEBCAM CAPTURE
   ========================================================================= */

function syncBodyControlsUI() {
  const hSlider = document.getElementById('v3mHeightSlider');
  const wSlider = document.getElementById('v3mWeightSlider');
  const cSlider = document.getElementById('v3mChestSlider');
  const waSlider = document.getElementById('v3mWaistSlider');
  const hiSlider = document.getElementById('v3mHipSlider');

  if (hSlider) hSlider.value = String(bodyState.heightCm);
  if (wSlider) wSlider.value = String(bodyState.weightKg);
  if (cSlider) cSlider.value = String(bodyState.chestCm);
  if (waSlider) waSlider.value = String(bodyState.waistCm);
  if (hiSlider) hiSlider.value = String(bodyState.hipCm);

  const hVal = document.getElementById('v3mHeightVal');
  const wVal = document.getElementById('v3mWeightVal');
  const bmiVal = document.getElementById('v3mBmiVal');
  const cVal = document.getElementById('v3mChestVal');
  const waVal = document.getElementById('v3mWaistVal');
  const hiVal = document.getElementById('v3mHipVal');

  if (hVal) hVal.textContent = `${bodyState.heightCm} cm`;
  if (wVal) wVal.textContent = `${bodyState.weightKg} kg`;
  if (bmiVal) bmiVal.textContent = `BMI ${bodyState.bmi}`;
  if (cVal) cVal.textContent = `${bodyState.chestCm} cm`;
  if (waVal) waVal.textContent = `${bodyState.waistCm} cm`;
  if (hiVal) hiVal.textContent = `${bodyState.hipCm} cm`;

  document.querySelectorAll('[data-v3m-gender]').forEach((btn) => {
    const active = btn.getAttribute('data-v3m-gender') === bodyState.gender;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

function scheduleLiveBodyMorph() {
  if (bodySyncRafId) return;
  bodySyncRafId = requestAnimationFrame(() => {
    bodySyncRafId = 0;
    syncBodyControlsUI();
    studio?.setBody(bodyState);
    renderRightInspectedProduct();
  });
}

function updateTabAndPhotoModeUI() {
  const tab3dBtn = document.getElementById('tab-3d-btn');
  const tab2dBtn = document.getElementById('tab-2d-btn');
  const onboarding = document.getElementById('v3mPhotoOnboarding');
  const activePhotoBar = document.getElementById('v3mActivePhotoBar');
  const angleGroup = document.getElementById('v3mAngleGroup');
  const userPhotoGroup = document.getElementById('v3mUserPhotoGroup');
  const camDrawer = document.getElementById('v3mCameraDrawer');

  const isPhotoTab = activeTabMode === 'photo';
  const hasPhotoLoaded = isPhotoTab && Boolean(savedUserPhotoDataUrl);
  const isCamOpen = camDrawer && !camDrawer.classList.contains('d-none');

  if (tab3dBtn) {
    tab3dBtn.classList.toggle('active', !isPhotoTab);
    tab3dBtn.setAttribute('aria-selected', String(!isPhotoTab));
  }
  if (tab2dBtn) {
    tab2dBtn.classList.toggle('active', isPhotoTab);
    tab2dBtn.setAttribute('aria-selected', String(isPhotoTab));
  }
  if (onboarding) {
    onboarding.classList.toggle('d-none', !isPhotoTab || hasPhotoLoaded || isCamOpen);
  }
  if (activePhotoBar) {
    activePhotoBar.classList.toggle('d-none', !hasPhotoLoaded);
  }
  if (angleGroup) {
    angleGroup.classList.toggle('d-none', hasPhotoLoaded);
  }
  if (userPhotoGroup) {
    userPhotoGroup.classList.toggle('d-none', !hasPhotoLoaded);
  }
}

async function activateModeTab(mode) {
  const nextMode = mode === 'photo' ? 'photo' : 'studio';
  activeTabMode = nextMode;

  if (nextMode === 'studio') {
    stopWebcamDrawer();
    studio?.clearUserPhoto();
    updateTabAndPhotoModeUI();
    return;
  }

  updateTabAndPhotoModeUI();
  if (savedUserPhotoDataUrl && studio) {
    await studio.setUserPhoto(savedUserPhotoDataUrl);
    updateTabAndPhotoModeUI();
  }
}

async function handleUserPhotoInput(fileOrDataUrl) {
  if (!fileOrDataUrl) return;
  stopWebcamDrawer();

  let dataUrl = null;
  if (typeof fileOrDataUrl === 'string') {
    dataUrl = fileOrDataUrl;
  } else if (fileOrDataUrl instanceof Blob) {
    dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Không thể đọc tệp ảnh.'));
      reader.readAsDataURL(fileOrDataUrl);
    });
  }

  if (!dataUrl) return;
  savedUserPhotoDataUrl = dataUrl;
  activeTabMode = 'photo';
  updateTabAndPhotoModeUI();

  if (studio) {
    await studio.setUserPhoto(dataUrl);
  }
  updateTabAndPhotoModeUI();
}

async function openWebcamDrawer() {
  activeTabMode = 'photo';
  const drawer = document.getElementById('v3mCameraDrawer');
  const video = document.getElementById('v3mCameraVideo');
  const errBox = document.getElementById('v3mCameraError');
  const snapBtn = document.getElementById('v3mSnapAndTryBtn');

  if (!drawer || !video) return;
  drawer.classList.remove('d-none');
  updateTabAndPhotoModeUI();

  if (errBox) {
    errBox.classList.add('d-none');
    errBox.textContent = '';
  }
  if (snapBtn) snapBtn.disabled = true;

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    if (errBox) {
      errBox.textContent = 'Trình duyệt hiện tại không hỗ trợ truy cập Camera. Bạn có thể chọn "Tải ảnh của bạn" từ thiết bị.';
      errBox.classList.remove('d-none');
    }
    return;
  }

  stopWebcamStreamOnly();
  try {
    try {
      webcamStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: webcamFacingMode,
          width: { ideal: 1080 },
          height: { ideal: 1440 }
        }
      });
    } catch {
      webcamStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: true
      });
    }

    video.classList.toggle('is-mirrored', webcamFacingMode === 'user');
    video.srcObject = webcamStream;
    await video.play();
    if (snapBtn) snapBtn.disabled = false;
  } catch (err) {
    if (errBox) {
      errBox.textContent = 'Chưa được cấp quyền Camera hoặc thiết bị không có Webcam. Hãy dùng nút "Tải ảnh của bạn" ở cột trái.';
      errBox.classList.remove('d-none');
    }
    console.warn('Webcam open warning:', err);
  }
}

function stopWebcamStreamOnly() {
  if (webcamStream) {
    webcamStream.getTracks().forEach((track) => {
      try { track.stop(); } catch { /* ignore */ }
    });
    webcamStream = null;
  }
  const video = document.getElementById('v3mCameraVideo');
  if (video) {
    video.srcObject = null;
  }
}

function stopWebcamDrawer() {
  stopWebcamStreamOnly();
  const drawer = document.getElementById('v3mCameraDrawer');
  if (drawer) drawer.classList.add('d-none');
  updateTabAndPhotoModeUI();
}

async function captureWebcamAndTryOn() {
  const video = document.getElementById('v3mCameraVideo');
  if (!video || !video.videoWidth || !video.videoHeight) return;

  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  if (webcamFacingMode === 'user') {
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.92);

  stopWebcamDrawer();
  await handleUserPhotoInput(dataUrl);
}

/* =========================================================================
   CART SUBMISSION (SINGLE ACTIVE PRODUCT OR FULL PAIRED OUTFIT)
   ========================================================================= */

async function submitVariantsToCart(items) {
  if (!items || items.length === 0) {
    notifyToast('Không tìm thấy biến thể còn hàng để thêm vào giỏ.', false);
    return;
  }

  const cartBtn = document.getElementById('vton3dAddRecCartBtn');
  const comboBtn = document.getElementById('v3mAddComboBtn');
  if (cartBtn) cartBtn.disabled = true;
  if (comboBtn) comboBtn.disabled = true;

  try {
    const csrfToken = getCsrfToken();
    const headers = { 'Content-Type': 'application/json' };
    if (csrfToken) headers.RequestVerificationToken = csrfToken;

    const res = await fetch('/api/tryon3d/add-outfit', {
      method: 'POST',
      headers,
      body: JSON.stringify(items)
    });
    const data = await res.json();
    if (data?.success) {
      notifyToast(data.message || 'Đã thêm sản phẩm vào giỏ hàng!', true);
      if (typeof window.updateCartBadge === 'function' && typeof data.cartCount === 'number') {
        window.updateCartBadge(data.cartCount);
      }
      const modalEl = document.getElementById('vtonModal');
      if (modalEl && window.bootstrap?.Modal) {
        window.bootstrap.Modal.getInstance(modalEl)?.hide();
      }
    } else if (data?.redirectUrl) {
      notifyToast(data.message || 'Vui lòng đăng nhập để thêm vào giỏ hàng.', false);
      window.setTimeout(() => {
        window.location.href = data.redirectUrl;
      }, 1100);
    } else {
      notifyToast(data?.message || 'Không thể thêm vào giỏ hàng lúc này.', false);
    }
  } catch {
    notifyToast('Lỗi kết nối khi thêm vào giỏ hàng.', false);
  } finally {
    if (cartBtn) cartBtn.disabled = false;
    if (comboBtn) comboBtn.disabled = false;
  }
}

/* =========================================================================
   STUDIO INITIALIZATION & EVENT WIRING
   ========================================================================= */

function syncAngleToolbarUI(angleDeg) {
  const norm = ((Number(angleDeg) || 0) % 360 + 360) % 360;
  const displayAngle = norm === 315 ? 45 : norm === 270 ? 90 : norm;
  document.querySelectorAll('[data-v3m-angle]').forEach((btn) => {
    const bDeg = Number(btn.getAttribute('data-v3m-angle'));
    const active = bDeg === norm || (norm > 180 && bDeg === displayAngle);
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

function syncStudioFloatingControls(state) {
  if (!state) return;
  const undoBtn = document.getElementById('v3mUndoBtn');
  const rulerBtn = document.getElementById('v3mRulerToggleBtn');
  const spinBtn = document.getElementById('v3mAutoSpinBtn');
  const modeBadge = document.getElementById('v3mModeIndicator');
  const modeText = document.getElementById('v3mModeIndicatorText');
  const geminiBtn = document.getElementById('v3mGeminiSynthesizeBtn');
  const geminiLabel = document.getElementById('v3mGeminiBtnLabel');

  if (undoBtn) undoBtn.disabled = !state.canUndo;
  if (rulerBtn) {
    rulerBtn.classList.toggle('is-active', Boolean(state.showRuler));
    rulerBtn.setAttribute('aria-pressed', String(Boolean(state.showRuler)));
  }
  if (spinBtn) {
    spinBtn.classList.toggle('is-active', Boolean(state.isAutoSpinning));
    spinBtn.setAttribute('aria-pressed', String(Boolean(state.isAutoSpinning)));
  }

  const isGeminiMode = state.renderMode === 'gemini-ai';
  if (modeBadge && modeText) {
    modeBadge.classList.toggle('is-gemini', isGeminiMode);
    modeBadge.classList.toggle('is-busy', Boolean(state.geminiBusy));
    modeText.textContent = state.geminiBusy
      ? 'Đang dệt ảnh thật Gemini AI...'
      : isGeminiMode
        ? 'Gemini AI Ảnh thật'
        : (state.isUserPhoto ? '2.5D Trên ảnh của bạn' : '2.5D Đa góc 360°');
  }

  if (geminiBtn && geminiLabel) {
    geminiBtn.disabled = Boolean(state.geminiBusy);
    geminiLabel.textContent = state.geminiBusy ? 'Đang dệt ảnh AI...' : 'Tạo ảnh thật Gemini AI';
  }
}

function initStudioInstanceIfNeeded() {
  if (studio) return studio;
  const stageEl = document.getElementById('v3mStageArea');
  const canvasEl = document.getElementById('v3mStageCanvas');
  const scanOverlayEl = document.getElementById('v3mLaserOverlay');
  const statusPillEl = document.getElementById('v3mTryingPill');
  if (!stageEl || !canvasEl) return null;

  const localProf = loadLocalBodyProfile();
  if (localProf && applySavedProfileData(localProf)) {
    userHasSavedProfile = true;
  }
  syncBodyControlsUI();

  studio = new TurntableStudio25D({
    stageEl,
    canvasEl,
    scanOverlayEl,
    statusPillEl,
    initialGender: bodyState.gender,
    initialBody: bodyState,
    showRuler: true,
    useGeminiAi: geminiConfigured,
    onAngleChange: (deg) => syncAngleToolbarUI(deg),
    onStateChange: (st) => {
      syncStudioFloatingControls(st);
      if (st?.slots) {
        // Sync local wornSlots if undo() restored an earlier state
        for (const s of SLOT_ORDER) {
          const entry = st.slots[s];
          const prod = entry?.product || (entry?.maSanPham ? entry : null);
          if (!prod) {
            wornSlots[s] = null;
          } else if (wornSlots[s]?.product?.maSanPham !== prod.maSanPham) {
            const normP = normalizeProductObject(prod);
            const col = entry?.variant?.mauSac || findMatchingColor(normP, null);
            const fit = evaluateProductSizesForBody(normP, bodyState, col);
            const sz = getVariantSize(entry?.variant) || fit.recommendedSize;
            wornSlots[s] = {
              product: normP,
              variant: entry?.variant || resolveSlotVariant(normP, col, sz),
              colorName: col,
              sizeCode: sz,
              fitResult: fit
            };
          }
        }
        if (!wornSlots[inspectedSlot]) {
          inspectedSlot = SLOT_ORDER.find((s) => Boolean(wornSlots[s])) || primarySlot;
        }
        renderPairedStrip();
        renderWardrobePicker();
        renderRightInspectedProduct();
      }
    },
    onGeminiStatus: () => {
      // Silent non-blocking status update (graceful silent fallback to 2.5D draped view when Gemini quota is busy)
      if (studio?.getState) {
        syncStudioFloatingControls(studio.getState());
      }
    }
  });

  bindModalEventsOnce();
  return studio;
}

function bindModalEventsOnce() {
  if (modalEventsBound) return;
  modalEventsBound = true;

  // Header Mode Tabs
  document.getElementById('tab-3d-btn')?.addEventListener('click', () => activateModeTab('studio'));
  document.getElementById('tab-2d-btn')?.addEventListener('click', () => activateModeTab('photo'));

  // Gender Switch
  document.querySelectorAll('[data-v3m-gender]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const g = normalizeGenderKey(btn.getAttribute('data-v3m-gender'));
      if (!g || g === bodyState.gender) return;
      userManuallySelectedGender = true;
      const defaultH = g === 'female' ? 164 : 173;
      const defaultW = g === 'female' ? 52 : 66;
      bodyState = createBodyState(
        g,
        userManuallyPinnedRings ? bodyState.heightCm : defaultH,
        userManuallyPinnedRings ? bodyState.weightKg : defaultW
      );
      syncBodyControlsUI();
      studio?.setGender(bodyState.gender, { clearUserPhoto: false });
      studio?.setBody(bodyState);
      renderWardrobePicker();
      renderRightInspectedProduct();
      scheduleAiAdvisor(140);
    });
  });

  // Upload Photo & Drag-and-Drop onto Center Stage
  const photoInput = document.getElementById('v3mPhotoInput');
  photoInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) {
      await handleUserPhotoInput(file);
      e.target.value = '';
    }
  });

  document.getElementById('v3mPromptUploadBtn')?.addEventListener('click', () => photoInput?.click());
  document.getElementById('v3mChangePhotoToolbarBtn')?.addEventListener('click', () => photoInput?.click());
  document.getElementById('v3mResetToModelBtn')?.addEventListener('click', () => activateModeTab('studio'));

  const stageEl = document.getElementById('v3mStageArea');
  stageEl?.addEventListener('dragover', (e) => {
    e.preventDefault();
    stageEl.classList.add('is-dragover');
  });
  stageEl?.addEventListener('dragleave', () => stageEl.classList.remove('is-dragover'));
  stageEl?.addEventListener('drop', async (e) => {
    e.preventDefault();
    stageEl.classList.remove('is-dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file && file.type.startsWith('image/')) {
      await handleUserPhotoInput(file);
    }
  });

  // Inline Webcam Capture Drawer
  document.getElementById('v3mOpenCameraBtn')?.addEventListener('click', () => openWebcamDrawer());
  document.getElementById('v3mPromptCameraBtn')?.addEventListener('click', () => openWebcamDrawer());
  document.getElementById('v3mToolbarCamBtn')?.addEventListener('click', () => openWebcamDrawer());
  document.getElementById('v3mCloseCameraBtn')?.addEventListener('click', () => stopWebcamDrawer());
  document.getElementById('v3mSwitchCamFacingBtn')?.addEventListener('click', () => {
    webcamFacingMode = webcamFacingMode === 'user' ? 'environment' : 'user';
    openWebcamDrawer();
  });
  document.getElementById('v3mSnapAndTryBtn')?.addEventListener('click', () => captureWebcamAndTryOn());

  // Live Height / Weight / 3-Ring Body Sliders
  const onHeightWeightInput = () => {
    const h = Number(document.getElementById('v3mHeightSlider')?.value || bodyState.heightCm);
    const w = Number(document.getElementById('v3mWeightSlider')?.value || bodyState.weightKg);
    if (userManuallyPinnedRings) {
      const est = estimateBodyRings(h, w, bodyState.gender);
      bodyState.heightCm = Math.round(clamp(h, 145, 195));
      bodyState.weightKg = Math.round(clamp(w, 40, 115));
      bodyState.bmi = est.bmi;
      bodyState.shoulderCm = est.shoulderCm;
    } else {
      bodyState = createBodyState(bodyState.gender, h, w, { skinHex: bodyState.skinHex });
    }
    scheduleLiveBodyMorph();
    scheduleAiAdvisor(340);
  };

  document.getElementById('v3mHeightSlider')?.addEventListener('input', onHeightWeightInput);
  document.getElementById('v3mWeightSlider')?.addEventListener('input', onHeightWeightInput);

  const onRingsInput = () => {
    userManuallyPinnedRings = true;
    bodyState.chestCm = Math.round(clamp(Number(document.getElementById('v3mChestSlider')?.value || bodyState.chestCm), 68, 125));
    bodyState.waistCm = Math.round(clamp(Number(document.getElementById('v3mWaistSlider')?.value || bodyState.waistCm), 52, 115));
    bodyState.hipCm = Math.round(clamp(Number(document.getElementById('v3mHipSlider')?.value || bodyState.hipCm), 75, 130));
    scheduleLiveBodyMorph();
    scheduleAiAdvisor(340);
  };

  document.getElementById('v3mChestSlider')?.addEventListener('input', onRingsInput);
  document.getElementById('v3mWaistSlider')?.addEventListener('input', onRingsInput);
  document.getElementById('v3mHipSlider')?.addEventListener('input', onRingsInput);

  // Expandable Ngực / Eo / Hông drawer
  document.getElementById('v3mToggleRingsBtn')?.addEventListener('click', () => {
    const box = document.getElementById('v3mRingsCollapse');
    const icon = document.getElementById('v3mToggleRingsIcon');
    const btn = document.getElementById('v3mToggleRingsBtn');
    if (!box) return;
    const willOpen = box.classList.contains('d-none');
    box.classList.toggle('d-none', !willOpen);
    btn?.setAttribute('aria-expanded', String(willOpen));
    if (icon) {
      icon.className = willOpen ? 'fas fa-chevron-up' : 'fas fa-chevron-down';
    }
  });

  // Save Body Measurements (POST /api/studio25d/save-body)
  document.getElementById('v3mSaveBodyBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('v3mSaveBodyBtn');
    const statusEl = document.getElementById('v3mBodySaveStatus');
    if (btn) btn.disabled = true;

    const payload = {
      gioiTinh: genderToVietnamese(bodyState.gender),
      chieuCaoCm: bodyState.heightCm,
      canNangKg: bodyState.weightKg,
      vongNgucCm: bodyState.chestCm,
      vongEoCm: bodyState.waistCm,
      vongHongCm: bodyState.hipCm,
      tongDa: bodyState.skinHex
    };
    saveLocalBodyProfile(payload);
    userHasSavedProfile = true;

    try {
      const csrfToken = getCsrfToken();
      const headers = { 'Content-Type': 'application/json' };
      if (csrfToken) headers.RequestVerificationToken = csrfToken;

      const res = await fetch('/api/studio25d/save-body', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      const msg = data?.message || 'Đã lưu số đo cơ thể!';
      if (statusEl) statusEl.innerHTML = `<span class="v3m-status-ok">${escapeHtml(msg)}</span>`;
      if (typeof window.showCartToast === 'function') window.showCartToast(msg, true);
      scheduleAiAdvisor(60);
    } catch {
      if (statusEl) statusEl.innerHTML = '<span class="v3m-status-ok">Đã lưu số đo trên phiên trình duyệt.</span>';
      scheduleAiAdvisor(60);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // Quick Wardrobe Category Tabs, Search & Delegated Card Clicks
  document.querySelectorAll('[data-v3m-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeWardrobeFilter = btn.getAttribute('data-v3m-cat') || 'pair';
      document.querySelectorAll('[data-v3m-cat]').forEach((b) => {
        b.classList.toggle('is-active', b === btn);
      });
      renderWardrobePicker();
    });
  });

  document.getElementById('v3mWardrobeSearch')?.addEventListener('input', (e) => {
    wardrobeSearchQuery = e.target.value || '';
    renderWardrobePicker();
  });

  document.getElementById('v3mWardrobeGrid')?.addEventListener('click', async (e) => {
    const card = e.target.closest('[data-v3m-pick-id]');
    if (!card) return;
    const pickId = Number(card.getAttribute('data-v3m-pick-id') || 0);
    if (!pickId) return;

    const picked = catalogById.get(pickId);
    if (!picked) return;

    // If same slot as inspectedSlot, focus it; if complementary slot, pair it while keeping main product or switching if clicked again
    const shouldFocus = picked.slot === inspectedSlot || !wornSlots[inspectedSlot];
    await equipProductIntoModal(picked, { focusInspect: shouldFocus, advisorDelayMs: 100 });
  });

  document.getElementById('v3mPairedStrip')?.addEventListener('click', async (e) => {
    const remBtn = e.target.closest('[data-v3m-remove-slot]');
    if (remBtn) {
      const slot = remBtn.getAttribute('data-v3m-remove-slot');
      if (slot) await unequipSlot(slot);
      return;
    }
    const focusBtn = e.target.closest('[data-v3m-focus-slot]');
    if (focusBtn) {
      const slot = focusBtn.getAttribute('data-v3m-focus-slot');
      if (slot && wornSlots[slot]) {
        inspectedSlot = slot;
        renderPairedStrip();
        renderRightInspectedProduct();
        scheduleAiAdvisor(60);
      }
    }
  });

  // Center Stage Controls: Angles, Undo, Ruler, Auto-Spin, Gemini AI, Download
  document.querySelectorAll('[data-v3m-angle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const deg = Number(btn.getAttribute('data-v3m-angle') || 0);
      studio?.stopAutoSpin();
      studio?.setAngle(deg);
      syncAngleToolbarUI(deg);
    });
  });

  document.getElementById('v3mUndoBtn')?.addEventListener('click', () => {
    studio?.undo();
  });

  document.getElementById('v3mRulerToggleBtn')?.addEventListener('click', () => {
    studio?.toggleRuler();
  });

  document.getElementById('v3mAutoSpinBtn')?.addEventListener('click', () => {
    studio?.toggleAutoSpin();
  });

  document.getElementById('v3mGeminiSynthesizeBtn')?.addEventListener('click', async () => {
    if (!studio) return;
    await studio.requestGeminiSynthesis();
  });

  document.getElementById('v3mDownloadImgBtn')?.addEventListener('click', () => {
    const activeProd = wornSlots[inspectedSlot]?.product;
    const filename = `tryon-25d-${activeProd?.maSanPham || 'outfit'}.png`;
    studio?.downloadSnapshot(filename);
  });

  // Right Column: Add to Cart (Single Active Item & Full Paired Outfit)
  document.getElementById('vton3dAddRecCartBtn')?.addEventListener('click', async () => {
    const slotState = wornSlots[inspectedSlot];
    const variant = slotState?.variant || resolveSlotVariant(slotState?.product, slotState?.colorName, slotState?.sizeCode);
    if (!variant?.maBienThe) {
      notifyToast('Không tìm thấy biến thể phù hợp để thêm vào giỏ.', false);
      return;
    }
    await submitVariantsToCart([{ maBienThe: variant.maBienThe, soLuong: 1 }]);
  });

  document.getElementById('v3mAddComboBtn')?.addEventListener('click', async () => {
    const items = [];
    for (const s of SLOT_ORDER) {
      const st = wornSlots[s];
      if (!st?.product) continue;
      const v = st.variant || resolveSlotVariant(st.product, st.colorName, st.sizeCode);
      if (v?.maBienThe && (v.tonKho ?? 50) > 0) {
        items.push({ maBienThe: v.maBienThe, soLuong: 1 });
      }
    }
    await submitVariantsToCart(items);
  });

  // Delegated Click Handler on STYLE & FIT — AI NHẬN XÉT HỒ SƠ (#vton3dAiAdvisorBox)
  document.getElementById('vton3dAiAdvisorBox')?.addEventListener('click', async (e) => {
    const saveBtn = e.target.closest('[data-v3m-ai-save]');
    if (saveBtn) {
      document.getElementById('v3mSaveBodyBtn')?.click();
      return;
    }

    const quickSizeBtn = e.target.closest('[data-v3m-ai-quicksize]');
    if (quickSizeBtn) {
      const nextSize = quickSizeBtn.getAttribute('data-v3m-ai-quicksize');
      const slotState = wornSlots[inspectedSlot];
      if (nextSize && slotState?.product) {
        slotState.sizeCode = nextSize;
        slotState.variant = resolveSlotVariant(slotState.product, slotState.colorName, slotState.sizeCode);
        renderRightInspectedProduct();
        scheduleAiAdvisor(60);
      }
      return;
    }

    const tryBtn = e.target.closest('[data-v3m-ai-try-alt]');
    if (tryBtn && !tryBtn.disabled) {
      const altId = Number(tryBtn.getAttribute('data-v3m-ai-try-id') || 0);
      if (!altId) return;

      if (advisorTimerId) {
        clearTimeout(advisorTimerId);
        advisorTimerId = 0;
      }
      if (advisorAbortCtrl) {
        advisorAbortCtrl.abort();
        advisorAbortCtrl = null;
      }
      document.getElementById('vton3dAiAdvisorBody')?.classList.remove('is-loading');

      const preferredColor = tryBtn.getAttribute('data-v3m-ai-try-color') || null;
      const preferredSize = tryBtn.getAttribute('data-v3m-ai-try-size') || null;
      const origLabel = tryBtn.textContent;
      tryBtn.disabled = true;
      tryBtn.textContent = 'Đang đổi mẫu...';

      try {
        const ok = await equipProductIntoModal(altId, {
          colorName: preferredColor,
          sizeCode: preferredSize,
          focusInspect: true,
          advisorDelayMs: 60
        });
        if (!ok) {
          tryBtn.disabled = false;
          tryBtn.textContent = origLabel;
        }
      } catch {
        tryBtn.disabled = false;
        tryBtn.textContent = origLabel;
      }
    }
  });
}

/* =========================================================================
   BACKWARD-COMPATIBLE GLOBAL ENTRYPOINTS & BOOTSTRAP MODAL LIFECYCLE
   ========================================================================= */

function parseTabArg(tab) {
  const t = String(tab ?? '').trim().toLowerCase();
  if (t === '2' || t === '2d' || t === 'camera' || t === 'photo' || t === 'user') return 'photo';
  if (t === '1' || t === '3d' || t === 'model' || t === '360' || t === 'studio') return 'studio';
  return null;
}

function detectFallbackProductIdFromPage() {
  const modalEl = document.getElementById('vtonModal');
  const attrId = Number(modalEl?.getAttribute('data-product-id') || 0);
  if (attrId > 0) return attrId;

  const pathMatch = window.location.pathname.match(/\/SanPham\/Details\/(\d+)/i);
  if (pathMatch) return Number(pathMatch[1]);
  return 0;
}

function normalizeEntryArgs(productOrId, tab = null) {
  let id = 0;
  let opts = {};
  let preview = null;
  let parsedTab = parseTabArg(tab);

  if (typeof productOrId === 'number' || (typeof productOrId === 'string' && /^\d+$/.test(productOrId.trim()))) {
    id = Number(productOrId);
  } else if (productOrId && typeof productOrId === 'object') {
    id = Number(productOrId.id ?? productOrId.maSanPham ?? productOrId.productId ?? 0);
    if (productOrId.colorName || productOrId.color) opts.colorName = productOrId.colorName || productOrId.color;
    if (productOrId.sizeCode || productOrId.size) opts.sizeCode = productOrId.sizeCode || productOrId.size;
    if (productOrId.tab && !parsedTab) parsedTab = parseTabArg(productOrId.tab);
    preview = {
      name: productOrId.name || productOrId.tenSanPham || '',
      price: productOrId.price || '',
      imageUrl: productOrId.imageUrl || productOrId.hinhAnh || ''
    };
  }

  if (!id) {
    id = Number(pendingProductId || window.__vton3dPendingProductId || detectFallbackProductIdFromPage() || 0);
  }

  return { id, opts, preview, parsedTab };
}

function setVton3DProductId25D(id, opts = null) {
  const numId = Number(id || 0);
  if (numId > 0) {
    pendingProductId = numId;
    window.__vton3dPendingProductId = numId;
    if (!pageBaseProductId) pageBaseProductId = numId;
  }
  if (opts && typeof opts === 'object') {
    pendingInitialOpts = { ...opts };
    window.__vton3dInitialOpts = { ...opts };
  }
}

function openModalCore(productOrId, tab = null) {
  const { id, opts, preview, parsedTab } = normalizeEntryArgs(productOrId, tab);

  if (id > 0) {
    // Preserve colorName / sizeCode set moments earlier by setVton3DProductId(id, { colorName, sizeCode })
    const mergedOpts = {
      ...(pendingProductId === id && pendingInitialOpts ? pendingInitialOpts : {}),
      ...opts
    };
    pendingProductId = id;
    pendingInitialOpts = mergedOpts;
    window.__vton3dPendingProductId = id;
    if (!pageBaseProductId) pageBaseProductId = id;
  }

  if (preview) {
    pendingPreviewMeta = preview;
    renderRightInspectedProduct();
  }

  if (parsedTab) {
    pendingInitialTab = parsedTab;
  }

  const modalEl = document.getElementById('vtonModal');
  if (!modalEl) return;

  attachBootstrapModalLifecycle();
  initStudioInstanceIfNeeded();

  const wasAlreadyShown = modalEl.classList.contains('show');
  if (window.bootstrap?.Modal) {
    const instance = window.bootstrap.Modal.getOrCreateInstance(modalEl);
    instance.show();
  }

  // If modal was already open, refresh immediately without waiting for shown.bs.modal
  if (wasAlreadyShown) {
    onModalShownFlow();
  }
}

async function onModalShownFlow() {
  initStudioInstanceIfNeeded();
  studio?.resize();

  if (pendingInitialTab) {
    const t = pendingInitialTab;
    pendingInitialTab = null;
    await activateModeTab(t);
  } else {
    updateTabAndPhotoModeUI();
  }

  const targetId = Number(pendingProductId || window.__vton3dPendingProductId || detectFallbackProductIdFromPage() || 0);
  const initOpts = pendingInitialOpts || window.__vton3dInitialOpts || {};
  pendingInitialOpts = null;
  window.__vton3dInitialOpts = null;

  await ensureCatalogLoaded();
  studio?.resize();

  if (targetId > 0) {
    await equipProductIntoModal(targetId, {
      ...initOpts,
      isPrimaryOpen: true,
      advisorDelayMs: 60
    });
  } else if (catalogProducts.length > 0 && !wornSlots[inspectedSlot]) {
    await equipProductIntoModal(catalogProducts[0], {
      isPrimaryOpen: true,
      advisorDelayMs: 100
    });
  }
}

function open3DTryOnModal25D(productId, tab = 'studio') {
  openModalCore(productId, tab);
}

function openVtonModal25D(productData, tab = null) {
  openModalCore(productData, tab);
}

function installLockedWindowEntrypoints() {
  // Lock window.openVtonModal, window.open3DTryOnModal, and window.stopDecartVtonSession
  // with configurable getter + no-op setter so legacy virtual-tryon.js (if still included on a page)
  // never overwrites our 2.5D studio entrypoints and never throws in strict ES module mode.
  const lockGlobalFn = (propName, implFn) => {
    try {
      Object.defineProperty(window, propName, {
        configurable: true,
        enumerable: true,
        get() {
          return implFn;
        },
        set(_ignoredLegacyAssignment) {
          // Keep 2.5D Studio implementation active
        }
      });
    } catch {
      window[propName] = implFn;
    }
  };

  lockGlobalFn('openVtonModal', openVtonModal25D);
  lockGlobalFn('open3DTryOnModal', open3DTryOnModal25D);
  lockGlobalFn('setVton3DProductId', setVton3DProductId25D);
  lockGlobalFn('stopDecartVtonSession', stopWebcamDrawer);
}

installLockedWindowEntrypoints();

function attachBootstrapModalLifecycle() {
  const modalEl = document.getElementById('vtonModal');
  if (!modalEl || modalEl.dataset.s25dLifecycleBound === '1') return;
  modalEl.dataset.s25dLifecycleBound = '1';

  modalEl.addEventListener('shown.bs.modal', () => {
    onModalShownFlow();
  });

  modalEl.addEventListener('hidden.bs.modal', () => {
    stopWebcamDrawer();
    studio?.stopAutoSpin();
    if (advisorTimerId) {
      clearTimeout(advisorTimerId);
      advisorTimerId = 0;
    }
    if (advisorAbortCtrl) {
      advisorAbortCtrl.abort();
      advisorAbortCtrl = null;
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', attachBootstrapModalLifecycle);
} else {
  attachBootstrapModalLifecycle();
}

window.addEventListener('pagehide', () => {
  stopWebcamDrawer();
  if (advisorTimerId) clearTimeout(advisorTimerId);
  if (advisorAbortCtrl) advisorAbortCtrl.abort();
  try { studio?.destroy?.(); } catch { /* ignore */ }
}, { once: true });
