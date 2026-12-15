import { FittingRoom3D } from '/js/tryon3d/avatar-studio-3d.js?v=release_v10';
import { analyzeFullBodyPhoto, computeAnthropometrics } from '/js/tryon3d/body-scanner.js';
import { evaluateGarmentSizes } from '/js/tryon3d/fit-advisor.js';

let studio3d = null;
let presetsCache = null;
let currentProduct3d = null;
let selectedColorName = null;
let selectedSizeCode = null;
let lastBaseRatios = null;
let currentBodyState = {
  gender: 'male',
  heightCm: 170,
  weightKg: 65,
  skinHex: '#E5B89B',
  nguonDuLieu: 'default',
  measurements: { heightCm: 170, weightKg: 65, bmi: 22.5, shoulderCm: 42, chestCm: 92, waistCm: 76, hipCm: 94 },
  morphTargets: { Fat: 0, Thin: 0, ShoulderWidth: 0.25, ChestSize: 0.27, WaistWidth: 0.25, HipWidth: 0.29 }
};
let lastFitResult = { recommendedSize: 'M', evaluations: {} };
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

function applyProfileToModalState(p) {
  if (!p) return;
  let morphs = currentBodyState.morphTargets;
  try {
    if (typeof p.morphTargetsJson === 'string' && p.morphTargetsJson) morphs = JSON.parse(p.morphTargetsJson);
    else if (p.morphTargets && typeof p.morphTargets === 'object') morphs = p.morphTargets;
  } catch { /* ignore */ }

  const h = Number(p.chieuCaoCm) || 170;
  const w = Number(p.canNangKg) || 65;
  currentBodyState = {
    gender: p.gioiTinh === 'female' ? 'female' : 'male',
    heightCm: h,
    weightKg: w,
    skinHex: p.maMauDaHex || '#E5B89B',
    nguonDuLieu: p.nguonDuLieu || 'default',
    measurements: {
      heightCm: h,
      weightKg: w,
      bmi: Number((w / Math.pow(h / 100, 2)).toFixed(1)),
      shoulderCm: Number(p.rongVaiCm) || 42,
      chestCm: Number(p.vongNgucCm) || 92,
      waistCm: Number(p.vongEoCm) || 76,
      hipCm: Number(p.vongHongCm) || 94
    },
    morphTargets: morphs
  };
}

function syncStudioLinkAndDetailsPage() {
  const studioLink = document.getElementById('vton3dStudioLink');
  if (studioLink && currentProduct3d?.maSanPham) {
    const q = new URLSearchParams({ productId: String(currentProduct3d.maSanPham) });
    if (selectedColorName) q.set('color', selectedColorName);
    if (selectedSizeCode) q.set('size', selectedSizeCode);
    studioLink.href = `/Outfit?${q.toString()}`;
  }

  const cartLabel = document.getElementById('vton3dAddRecCartLabel');
  if (cartLabel) {
    const sz = selectedSizeCode || lastFitResult?.recommendedSize || '';
    cartLabel.textContent = sz ? `Thêm size ${sz} vào giỏ` : 'Thêm vào giỏ hàng';
  }

  // Đồng bộ lựa chọn size/màu ngược ra ngoài trang Details.cshtml nếu đang ở trang Chi tiết
  const variant = getSelectedVariant();
  if (variant && typeof window.selectVariant === 'function') {
    const pills = document.querySelectorAll('.variant-option');
    for (const pill of pills) {
      const oc = pill.getAttribute('onclick') || '';
      if (oc.includes(`(this, ${variant.maBienThe},`) || oc.includes(` ${variant.maBienThe},`)) {
        if (!pill.classList.contains('selected')) {
          pill.click();
        }
        break;
      }
    }
  }
}

async function loadPresets() {
  if (presetsCache) return presetsCache;
  try {
    const res = await fetch('/samples/tryon/presets.json');
    if (res.ok) presetsCache = await res.json();
  } catch { /* ignore */ }
  return presetsCache || [];
}

async function loadSavedProfile() {
  const localProfile = loadProfileFromLocal();
  try {
    const res = await fetch('/api/tryon3d/body-profile', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (data?.success && data.profile) {
        if (!data.isDefault) {
          applyProfileToModalState(data.profile);
          saveProfileToLocal(data.profile);
          return;
        }
        if (localProfile) {
          applyProfileToModalState(localProfile);
          return;
        }
        applyProfileToModalState(data.profile);
        return;
      }
    }
  } catch { /* ignore */ }
  if (localProfile) applyProfileToModalState(localProfile);
}

function syncBodyInputsUI() {
  const hSlider = document.getElementById('vton3dHeight');
  const wSlider = document.getElementById('vton3dWeight');
  const hVal = document.getElementById('vton3dHeightVal');
  const wVal = document.getElementById('vton3dWeightVal');
  if (hSlider) hSlider.value = currentBodyState.heightCm;
  if (wSlider) wSlider.value = currentBodyState.weightKg;
  if (hVal) hVal.textContent = `${currentBodyState.heightCm} cm`;
  if (wVal) wVal.textContent = `${currentBodyState.weightKg} kg`;

  document.querySelectorAll('[data-vton3d-gender]').forEach((btn) => {
    const active = btn.getAttribute('data-vton3d-gender') === currentBodyState.gender;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  const m = currentBodyState.measurements;
  const statsEl = document.getElementById('vton3dMetricsSummary');
  if (statsEl && m) {
    statsEl.innerHTML = `
      <div><dt>BMI</dt><dd>${m.bmi}</dd></div>
      <div><dt>Vai</dt><dd>${m.shoulderCm}</dd></div>
      <div><dt>Ngực</dt><dd>${m.chestCm}</dd></div>
      <div><dt>Eo</dt><dd>${m.waistCm}</dd></div>
      <div><dt>Hông</dt><dd>${m.hipCm}</dd></div>
    `;
  }
}

async function applyBodyTo3D(reloadAvatar = false) {
  if (!studio3d) return;
  if (reloadAvatar) {
    await studio3d.loadAvatar(currentBodyState.gender);
    if (currentProduct3d) {
      await applyProductGarmentTo3D();
    }
  }
  studio3d.applyBodyProfile({
    heightCm: currentBodyState.heightCm,
    morphTargets: currentBodyState.morphTargets,
    skinHex: currentBodyState.skinHex
  });
  refreshFitAdvisor();
}

function getSelectedVariant() {
  if (!currentProduct3d?.bienThes?.length) return null;
  return currentProduct3d.bienThes.find((b) =>
    (!selectedColorName || b.mauSac === selectedColorName) &&
    (!selectedSizeCode || b.kichThuoc.toUpperCase() === selectedSizeCode.toUpperCase())
  ) || currentProduct3d.bienThes.find((b) => !selectedColorName || b.mauSac === selectedColorName) || currentProduct3d.bienThes[0];
}

async function applyProductGarmentTo3D() {
  if (!studio3d || !currentProduct3d) return;
  if (!currentProduct3d.choPhepThu3D) return;
  const variant = getSelectedVariant();
  const slot = currentProduct3d.viTriMac3D || 'top';

  if (slot === 'top') {
    await studio3d.equipGarment({
      slot: 'bottom',
      baseMeshCode: 'Bottom_Jeans',
      colorHex: '#334155',
      colorName: 'Xanh Jean',
      productName: 'Quần Jean Cơ Bản',
      fabricType: 'denim'
    });
  } else if (slot === 'bottom') {
    await studio3d.equipGarment({
      slot: 'top',
      baseMeshCode: 'Top_TShirt',
      colorHex: '#F8FAFC',
      colorName: 'Trắng',
      productName: 'Áo Thun Cơ Bản',
      fabricType: 'cotton'
    });
  }

  await studio3d.equipGarment({
    slot,
    baseMeshCode: currentProduct3d.maPhoi3D || 'Top_TShirt',
    colorHex: variant?.maMauHex || '#F8FAFC',
    colorName: variant?.mauSac || selectedColorName || '',
    productName: currentProduct3d.tenSanPham || '',
    productImageUrl: variant?.hinhAnh || currentProduct3d.hinhAnh || '',
    textureUrl: variant?.anhTextureVaiUrl || null,
    fabricType: currentProduct3d.chatLieuVai3D || 'cotton',
    customGlbUrl: currentProduct3d.customGlbUrl || null
  });
  const hmToggle = document.getElementById('vton3dHeatmapToggle');
  if (hmToggle?.checked) {
    const evalItem = lastFitResult.evaluations[selectedSizeCode || lastFitResult.recommendedSize];
    studio3d.setFitHeatmap(true, evalItem ? { [slot]: evalItem } : '#10B981');
  }
}

function refreshFitAdvisor() {
  const sizesWrap = document.getElementById('vton3dSizeButtons');
  const detailWrap = document.getElementById('vton3dFitDetails');
  const recBadge = document.getElementById('vton3dRecSizeBadge');
  if (!currentProduct3d || !sizesWrap) return;

  lastFitResult = evaluateGarmentSizes(
    currentBodyState.measurements,
    currentProduct3d.bangKichCos || [],
    currentProduct3d.viTriMac3D || 'top',
    currentProduct3d.doCoGianVai ?? 5
  );

  if (!selectedSizeCode || !lastFitResult.evaluations[selectedSizeCode]) {
    selectedSizeCode = lastFitResult.recommendedSize;
  }
  if (recBadge) {
    recBadge.textContent = `Gợi ý size ${lastFitResult.recommendedSize}`;
  }

  sizesWrap.innerHTML = '';
  const sizeKeys = Object.keys(lastFitResult.evaluations);
  if (sizeKeys.length === 0) {
    sizesWrap.innerHTML = '<span class="v3m-empty">Chưa có bảng size cho sản phẩm này.</span>';
    return;
  }

  sizeKeys.forEach((sz) => {
    const ev = lastFitResult.evaluations[sz];
    const isSel = sz === selectedSizeCode;
    const isRec = sz === lastFitResult.recommendedSize;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `v3m-size-chip${isSel ? ' is-active' : ''}${isRec ? ' is-rec' : ''}`;
    btn.setAttribute('aria-pressed', String(isSel));
    btn.title = isRec ? `Size ${sz} (gợi ý)` : `Size ${sz}`;
    btn.innerHTML = `<span>${sz}</span><span class="v3m-dot" style="background:${ev.overallColor};"></span>`;
    btn.onclick = () => {
      selectedSizeCode = sz;
      refreshFitAdvisor();
      const hmToggle = document.getElementById('vton3dHeatmapToggle');
      if (studio3d && hmToggle?.checked) {
        const slot = currentProduct3d?.viTriMac3D || 'top';
        studio3d.setFitHeatmap(true, { [slot]: ev });
      }
    };
    sizesWrap.appendChild(btn);
  });

  syncStudioLinkAndDetailsPage();

  const garmentNoun = currentProduct3d?.viTriMac3D === 'bottom' ? 'Quần'
    : currentProduct3d?.viTriMac3D === 'full_body' ? 'Đầm' : 'Áo';
  const activeEval = lastFitResult.evaluations[selectedSizeCode];
  if (detailWrap && activeEval) {
    detailWrap.innerHTML = activeEval.zoneDetails.map((z) => `
      <div class="v3m-fit-row">
        <span class="v3m-fit-label">${z.label} <span class="v3m-fit-nums">Bạn ${z.user} · ${garmentNoun} ${z.garment} cm</span></span>
        <span class="v3m-fit-state" style="background:${z.bg || '#F5F3EF'};color:${z.textColor || '#111111'};">${z.badge}</span>
      </div>
    `).join('') || '<p class="v3m-empty">Chưa có thông số từng vòng.</p>';
  }
}

function renderColorSwatches() {
  const wrap = document.getElementById('vton3dColorSwatches');
  if (!wrap || !currentProduct3d) return;
  wrap.innerHTML = '';

  const seen = new Set();
  const colors = [];
  for (const bt of (currentProduct3d.bienThes || [])) {
    if (!seen.has(bt.mauSac)) {
      seen.add(bt.mauSac);
      colors.push(bt);
    }
  }
  if (!selectedColorName && colors.length > 0) {
    selectedColorName = colors[0].mauSac;
  }

  colors.forEach((c) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const active = c.mauSac === selectedColorName;
    btn.className = `v3m-color-chip${active ? ' is-active' : ''}`;
    btn.setAttribute('aria-pressed', String(active));
    btn.innerHTML = `<span class="v3m-swatch" style="background:${c.maMauHex || '#CBD5E1'};"></span><span>${c.mauSac}</span>`;
    btn.onclick = async () => {
      selectedColorName = c.mauSac;
      renderColorSwatches();
      await applyProductGarmentTo3D();
      syncStudioLinkAndDetailsPage();
    };
    wrap.appendChild(btn);
  });
}

async function loadProduct3d(productId, opts = null) {
  const nameEl = document.getElementById('vton3dProdName');
  const priceEl = document.getElementById('vton3dProdPrice');
  const imgEl = document.getElementById('vton3dProdImg');
  const noticeEl = document.getElementById('vton3dNotSupportedNotice');

  if (!productId) return;
  try {
    const res = await fetch(`/api/tryon3d/product/${productId}`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (!data?.success || !data.product) return;
    currentProduct3d = data.product;
    const initOpts = opts || window.__vton3dInitialOpts || {};
    selectedColorName = (initOpts.colorName && currentProduct3d.bienThes?.some((b) => b.mauSac === initOpts.colorName))
      ? initOpts.colorName
      : (currentProduct3d.bienThes?.[0]?.mauSac || null);
    selectedSizeCode = initOpts.sizeCode || null;

    if (nameEl) nameEl.textContent = currentProduct3d.tenSanPham;
    if (priceEl) priceEl.textContent = `${Number(currentProduct3d.gia || 0).toLocaleString('vi-VN')} ₫`;
    if (imgEl && currentProduct3d.hinhAnh) imgEl.src = currentProduct3d.hinhAnh;
    if (noticeEl) {
      noticeEl.classList.toggle('d-none', Boolean(currentProduct3d.choPhepThu3D));
    }

    renderColorSwatches();
    refreshFitAdvisor();
    await applyProductGarmentTo3D();
  } catch (err) {
    console.warn('loadProduct3d error:', err);
  }
}

async function init3DModalOnce(productId) {
  const canvasWrap = document.getElementById('vton3dCanvasWrap');
  if (!canvasWrap) return;

  if (!studio3d) {
    studio3d = new FittingRoom3D(canvasWrap);
    await loadSavedProfile();
    syncBodyInputsUI();

    const presets = await loadPresets();
    const presetsWrap = document.getElementById('vton3dPresetsWrap');
    if (presetsWrap && presets.length > 0) {
      presetsWrap.innerHTML = '';
      presets.forEach((p) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'v3m-preset-btn';
        b.innerHTML = `<span class="v3m-preset-name">${p.name}</span><span class="v3m-preset-sub">${p.subtitle}</span>`;
        b.onclick = async () => {
          presetsWrap.querySelectorAll('.v3m-preset-btn').forEach((el) => el.classList.remove('is-active'));
          b.classList.add('is-active');
          const prevGender = currentBodyState.gender;
          currentBodyState = {
            gender: p.gender || currentBodyState.gender,
            heightCm: p.heightCm,
            weightKg: p.weightKg,
            skinHex: p.skinHex || '#E5B89B',
            nguonDuLieu: 'slider',
            measurements: {
              heightCm: p.heightCm,
              weightKg: p.weightKg,
              bmi: Number((p.weightKg / Math.pow(p.heightCm / 100, 2)).toFixed(1)),
              shoulderCm: p.shoulderCm,
              chestCm: p.chestCm,
              waistCm: p.waistCm,
              hipCm: p.hipCm
            },
            morphTargets: p.morphTargets
          };
          lastBaseRatios = null;
          syncBodyInputsUI();
          await applyBodyTo3D(prevGender !== currentBodyState.gender);
        };
        presetsWrap.appendChild(b);
      });
    }

    await studio3d.loadAvatar(currentBodyState.gender);
    await applyBodyTo3D(false);
    bindModal3DEvents();
  }

  if (productId) {
    await loadProduct3d(productId);
  }
}

let eventsBound = false;
function bindModal3DEvents() {
  if (eventsBound) return;
  eventsBound = true;

  document.querySelectorAll('[data-vton3d-gender]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const g = btn.getAttribute('data-vton3d-gender');
      if (g && g !== currentBodyState.gender) {
        currentBodyState.gender = g;
        syncBodyInputsUI();
        await applyBodyTo3D(true);
      }
    });
  });

  const onSliderChange = async () => {
    const h = Number(document.getElementById('vton3dHeight')?.value || 170);
    const w = Number(document.getElementById('vton3dWeight')?.value || 65);
    const computed = computeAnthropometrics(h, w, lastBaseRatios);
    currentBodyState.heightCm = h;
    currentBodyState.weightKg = w;
    currentBodyState.measurements = computed.measurements;
    currentBodyState.morphTargets = computed.morphTargets;
    currentBodyState.skinHex = computed.skinHex;
    currentBodyState.nguonDuLieu = 'slider';
    syncBodyInputsUI();
    await applyBodyTo3D(false);
  };

  document.getElementById('vton3dHeight')?.addEventListener('input', onSliderChange);
  document.getElementById('vton3dWeight')?.addEventListener('input', onSliderChange);

  const photoInput = document.getElementById('vton3dPhotoInput');
  photoInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const statusEl = document.getElementById('vton3dScanStatus');
    const overlayCanvas = document.getElementById('vton3dOverlayCanvas');
    const inputEl = e.target;
    const uploadLabel = inputEl.closest('label');
    inputEl.disabled = true;
    if (uploadLabel) uploadLabel.classList.add('disabled', 'opacity-75');
    if (statusEl) statusEl.innerHTML = '<span class="v3m-status-note">Đang đọc tỷ lệ từ ảnh...</span>';

    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = async () => {
      try {
        const h = Number(document.getElementById('vton3dHeight')?.value || currentBodyState.heightCm);
        const w = Number(document.getElementById('vton3dWeight')?.value || currentBodyState.weightKg);
        const res = await analyzeFullBodyPhoto(img, overlayCanvas, h, w);
        lastBaseRatios = res.baseRatios;
        currentBodyState.heightCm = h;
        currentBodyState.weightKg = w;
        currentBodyState.measurements = res.measurements;
        currentBodyState.morphTargets = res.morphTargets;
        currentBodyState.skinHex = res.skinHex;
        currentBodyState.nguonDuLieu = 'ai_scan';
        overlayCanvas?.classList.remove('d-none');
        syncBodyInputsUI();
        await applyBodyTo3D(false);
        if (statusEl) statusEl.innerHTML = '<span class="v3m-status-ok">Đã cập nhật số đo từ ảnh.</span>';
      } catch (err) {
        if (statusEl) statusEl.innerHTML = `<span class="v3m-status-err">${err?.message || 'Chưa nhận diện đủ dáng người. Hãy chọn ảnh toàn thân đủ sáng.'}</span>`;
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

  document.getElementById('vton3dSaveProfileBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('vton3dSaveProfileBtn');
    if (btn) btn.disabled = true;
    const m = currentBodyState.measurements;
    const payload = {
      gioiTinh: currentBodyState.gender,
      chieuCaoCm: currentBodyState.heightCm,
      canNangKg: currentBodyState.weightKg,
      rongVaiCm: m.shoulderCm,
      vongNgucCm: m.chestCm,
      vongEoCm: m.waistCm,
      vongHongCm: m.hipCm,
      maMauDaHex: currentBodyState.skinHex,
      morphTargetsJson: JSON.stringify(currentBodyState.morphTargets),
      nguonDuLieu: currentBodyState.nguonDuLieu
    };
    saveProfileToLocal(payload);
    try {
      const res = await fetch('/api/tryon3d/body-profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (typeof showCartToast === 'function') {
        showCartToast(data?.message || 'Đã lưu số đo 3D!', Boolean(data?.success));
      }
    } catch {
      if (typeof showCartToast === 'function') showCartToast('Đã lưu số đo trên trình duyệt này!', true);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.querySelectorAll('[data-vton3d-cam]').forEach((btn) => {
    btn.addEventListener('click', () => {
      studio3d?.setCameraPreset(btn.getAttribute('data-vton3d-cam'));
      document.querySelectorAll('[data-vton3d-cam]').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
    });
  });

  document.querySelectorAll('[data-vton3d-skinmode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-vton3d-skinmode') || 'skin';
      studio3d?.setMannequinMode(mode);
      document.querySelectorAll('[data-vton3d-skinmode]').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
    });
  });

  document.querySelectorAll('[data-vton3d-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const theme = btn.getAttribute('data-vton3d-theme') || 'light';
      studio3d?.setStudioTheme(theme);
      document.querySelectorAll('[data-vton3d-theme]').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
    });
  });

  document.getElementById('vton3dAutoRotate')?.addEventListener('change', (e) => {
    studio3d?.setAutoRotate(e.target.checked);
  });

  document.getElementById('vton3dHeatmapToggle')?.addEventListener('change', (e) => {
    const activeEval = lastFitResult.evaluations[selectedSizeCode || lastFitResult.recommendedSize];
    const slot = currentProduct3d?.viTriMac3D || 'top';
    studio3d?.setFitHeatmap(e.target.checked, activeEval ? { [slot]: activeEval } : '#10B981');
  });

  document.getElementById('vton3dScreenshotBtn')?.addEventListener('click', () => {
    const priceText = currentProduct3d?.gia ? `${Number(currentProduct3d.gia).toLocaleString('vi-VN')} ₫` : '';
    studio3d?.downloadScreenshot(`tryon3d-${currentProduct3d?.maSanPham || 'model'}.png`, {
      title: currentProduct3d?.tenSanPham || 'Fashion 3D Studio',
      priceText
    });
  });

  document.getElementById('vton3dAddRecCartBtn')?.addEventListener('click', async () => {
    const recSize = selectedSizeCode || lastFitResult.recommendedSize;
    const variant = currentProduct3d?.bienThes?.find((b) =>
      b.kichThuoc.toUpperCase() === String(recSize).toUpperCase() &&
      (!selectedColorName || b.mauSac === selectedColorName)
    ) || currentProduct3d?.bienThes?.find((b) => b.kichThuoc.toUpperCase() === String(recSize).toUpperCase())
      || getSelectedVariant();

    if (!variant) {
      alert('Không tìm thấy biến thể phù hợp để thêm vào giỏ hàng.');
      return;
    }

    const cartBtn = document.getElementById('vton3dAddRecCartBtn');
    const csrfToken = document.querySelector('#vton3dTokenWrap input[name="__RequestVerificationToken"], input[name="__RequestVerificationToken"]')?.value || '';
    if (cartBtn) cartBtn.disabled = true;
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (csrfToken) headers.RequestVerificationToken = csrfToken;
      const res = await fetch('/api/tryon3d/add-outfit', {
        method: 'POST',
        headers,
        body: JSON.stringify([{ maBienThe: variant.maBienThe, soLuong: 1 }])
      });
      const data = await res.json();
      if (data.success) {
        if (typeof showCartToast === 'function') showCartToast(`Đã thêm Size ${variant.kichThuoc} (${variant.mauSac}) vào giỏ hàng!`, true);
        if (typeof updateCartBadge === 'function') updateCartBadge(data.cartCount);
        const modalEl = document.getElementById('vtonModal');
        if (modalEl) bootstrap.Modal.getInstance(modalEl)?.hide();
      } else if (data.redirectUrl) {
        if (typeof showCartToast === 'function') showCartToast(data.message, false);
        setTimeout(() => { window.location.href = data.redirectUrl; }, 1200);
      } else {
        alert(data.message || 'Không thể thêm vào giỏ hàng.');
      }
    } catch {
      if (typeof showCartToast === 'function') showCartToast('Lỗi kết nối khi thêm vào giỏ hàng.', false);
    } finally {
      if (cartBtn) cartBtn.disabled = false;
    }
  });
}

// Tự động kết nối khi Modal #vtonModal được mở
document.addEventListener('DOMContentLoaded', () => {
  const modalEl = document.getElementById('vtonModal');
  if (!modalEl) return;

  modalEl.addEventListener('shown.bs.modal', () => {
    const prodId = window.__vton3dPendingProductId || modalEl.getAttribute('data-product-id') || 0;
    init3DModalOnce(Number(prodId) || 0);
  });

  // Bọc openVtonModal để lưu productId chuẩn khi bấm từ bất kỳ đâu
  const origOpen = window.openVtonModal;
  if (typeof origOpen === 'function') {
    window.openVtonModal = function (productData) {
      if (productData && productData.id) {
        window.__vton3dPendingProductId = productData.id;
      }
      return origOpen.apply(this, arguments);
    };
  } else {
    window.addEventListener('vton3d:open', (ev) => {
      if (ev.detail?.id) window.__vton3dPendingProductId = ev.detail.id;
    });
  }
});

// Hook thêm trường hợp virtual-tryon.js nạp sau modal-controller.js
window.setVton3DProductId = function (id, opts = null) {
  window.__vton3dPendingProductId = id;
  if (opts) window.__vton3dInitialOpts = opts;
  if (studio3d && id) loadProduct3d(id, opts);
};

window.addEventListener('beforeunload', () => {
  try { studio3d?.dispose?.(); } catch { /* ignore */ }
});
