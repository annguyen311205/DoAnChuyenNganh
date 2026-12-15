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

function renderCatalogGrid() {
  const grid = document.getElementById('out3dCatalogGrid');
  if (!grid) return;
  const filtered = catalog.filter((p) => (p.viTriMac3D || 'top') === activeCatalogSlot);
  if (filtered.length === 0) {
    grid.innerHTML = `<p class="fs3d-empty">Chưa có sản phẩm trong mục này.</p>`;
    return;
  }
  grid.innerHTML = '';
  filtered.forEach((p) => {
    const isWearing = worn[activeCatalogSlot]?.product?.maSanPham === p.maSanPham;
    const fitText = FIT_LABELS[(p.formDang3D || 'regular').toLowerCase()] || 'Vừa';
    const row = document.createElement('button');
    row.type = 'button';
    row.className = `fs3d-catalog-row${isWearing ? ' is-selected' : ''}`;
    row.setAttribute('aria-pressed', String(isWearing));
    row.innerHTML = `
      <img src="${p.hinhAnh}" alt="${p.tenSanPham}" class="fs3d-catalog-thumb" onerror="this.src='/images/no-image.png'" />
      <span class="fs3d-catalog-info">
        <span class="fs3d-catalog-name">${p.tenSanPham}</span>
        <span class="fs3d-catalog-meta">
          <span class="fs3d-price">${Number(p.gia).toLocaleString('vi-VN')} ₫</span>
          <span class="fs3d-fit-tag">Phom ${fitText.toLowerCase()}</span>
        </span>
      </span>
    `;
    row.onclick = () => selectProductForSlot(activeCatalogSlot, p);
    grid.appendChild(row);
  });
}

function renderWornOutfitPanel() {
  const wrap = document.getElementById('out3dWornList');
  const totalEl = document.getElementById('out3dTotalPrice');
  if (!wrap) return;

  const activeSlots = worn.full_body.product ? ['full_body'] : ['top', 'bottom'];
  const slotLabels = { top: 'Áo', bottom: 'Quần', full_body: 'Đầm / bộ' };
  wrap.innerHTML = '';
  let total = 0;

  activeSlots.forEach((slot) => {
    const sObj = worn[slot];
    if (!sObj.product) return;
    const p = sObj.product;
    const variant = getVariant(sObj);
    total += Number(variant?.gia || p.gia || 0);

    const uniqueColors = [];
    const seenC = new Set();
    for (const bt of (p.bienThes || [])) {
      if (!seenC.has(bt.mauSac)) { seenC.add(bt.mauSac); uniqueColors.push(bt); }
    }

    const ev = sObj.fitResult?.evaluations?.[sObj.sizeCode];
    const rec = sObj.fitResult?.recommendedSize || 'M';
    const sizeKeys = Object.keys(sObj.fitResult?.evaluations || {});

    const item = document.createElement('div');
    item.className = 'fs3d-worn-item';
    item.innerHTML = `
      <div class="fs3d-worn-head">
        <span class="fs3d-worn-slot">${slotLabels[slot]}</span>
        <span class="fs3d-worn-rec">Gợi ý size ${rec}</span>
      </div>
      <div class="fs3d-worn-name">${p.tenSanPham}</div>
      <div class="fs3d-chip-row" data-color-row="${slot}"></div>
      <div class="fs3d-chip-row" data-size-row="${slot}"></div>
      <div class="fs3d-zone-row">
        ${(ev?.zoneDetails || []).map((z) => `<span class="fs3d-zone-chip" style="background:${z.bg || '#F5F3EF'};color:${z.textColor || '#111111'};"><span class="fs3d-dot" style="background:${z.color};"></span>${z.label}: ${z.badge}</span>`).join('')}
      </div>
    `;

    const colorRow = item.querySelector(`[data-color-row="${slot}"]`);
    uniqueColors.forEach((c) => {
      const cb = document.createElement('button');
      cb.type = 'button';
      const active = c.mauSac === sObj.colorName;
      cb.className = `fs3d-color-chip${active ? ' is-active' : ''}`;
      cb.setAttribute('aria-pressed', String(active));
      cb.innerHTML = `<span class="fs3d-swatch" style="background:${c.maMauHex};"></span>${c.mauSac}`;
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
      sb.className = `fs3d-size-chip${active ? ' is-active' : ''}${sz === rec ? ' is-rec' : ''}`;
      sb.setAttribute('aria-pressed', String(active));
      sb.innerHTML = `${sz}<span class="fs3d-dot" style="background:${sev.overallColor};"></span>`;
      sb.onclick = () => {
        sObj.sizeCode = sz;
        updateHeatmapIfEnabled();
        renderWornOutfitPanel();
      };
      sizeRow.appendChild(sb);
    });

    wrap.appendChild(item);
  });

  if (totalEl) totalEl.textContent = `${total.toLocaleString('vi-VN')} ₫`;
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
}

function bindEvents() {
  document.querySelectorAll('[data-out3d-gender]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const g = btn.getAttribute('data-out3d-gender');
      if (g && g !== bodyState.gender) {
        bodyState.gender = g;
        syncSlidersUI();
        await applyMorphsAndSync(true);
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
