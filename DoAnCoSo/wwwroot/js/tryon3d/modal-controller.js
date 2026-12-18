import { FittingRoom3D } from '/js/tryon3d/avatar-studio-3d.js?v=blender53_real3d_v26';
import { analyzeFullBodyPhoto, computeAnthropometrics } from '/js/tryon3d/body-scanner.js?v=blender53_real3d_v26';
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
  morphTargets: { Fat: 0, Thin: 0, ShoulderWidth: 0, ChestSize: 0, WaistWidth: 0, HipWidth: 0 }
};
let lastFitResult = { recommendedSize: 'M', evaluations: {} };
let modalAdvisorTimer = 0;
let modalAdvisorAbortCtrl = null;
let modalAdvisorRenderedProductId = 0;
const PROFILE_STORAGE_KEY = 'doancoso_tryon3d_profile_v3';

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

function findModalMatchingColor(product, preferredColor) {
  const bts = product?.bienThes || [];
  if (!bts.length) return null;
  if (preferredColor) {
    const target = String(preferredColor).trim().toLowerCase();
    const hit = bts.find((b) => String(b.mauSac || '').trim().toLowerCase() === target);
    if (hit) return hit.mauSac;
  }
  return bts[0].mauSac || null;
}

function findModalMatchingSize(product, fitResult, preferredSize) {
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

  const m = currentBodyState.measurements;
  if (m) {
    const cSlider = document.getElementById('vton3dChest');
    const waSlider = document.getElementById('vton3dWaist');
    const hiSlider = document.getElementById('vton3dHip');
    const cVal = document.getElementById('vton3dChestVal');
    const waVal = document.getElementById('vton3dWaistVal');
    const hiVal = document.getElementById('vton3dHipVal');
    if (cSlider) cSlider.value = Math.round(m.chestCm || 92);
    if (waSlider) waSlider.value = Math.round(m.waistCm || 76);
    if (hiSlider) hiSlider.value = Math.round(m.hipCm || 94);
    if (cVal) cVal.textContent = `${Math.round(m.chestCm || 92)} cm`;
    if (waVal) waVal.textContent = `${Math.round(m.waistCm || 76)} cm`;
    if (hiVal) hiVal.textContent = `${Math.round(m.hipCm || 94)} cm`;
  }

  document.querySelectorAll('[data-vton3d-gender]').forEach((btn) => {
    const active = btn.getAttribute('data-vton3d-gender') === currentBodyState.gender;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  const activeSkin = String(currentBodyState.skinHex || '#E5B89B').toUpperCase();
  document.querySelectorAll('[data-vton3d-skin]').forEach((btn) => {
    const hex = String(btn.getAttribute('data-vton3d-skin') || '').toUpperCase();
    const active = hex === activeSkin;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  const statsEl = document.getElementById('vton3dMetricsSummary');
  if (statsEl && m) {
    statsEl.innerHTML = `
      <div><dt>BMI</dt><dd>${m.bmi}</dd></div>
      <div><dt>Vai</dt><dd>${m.shoulderCm}</dd></div>
      <div><dt>Ngực</dt><dd>${Math.round(m.chestCm)}</dd></div>
      <div><dt>Eo</dt><dd>${Math.round(m.waistCm)}</dd></div>
      <div><dt>Hông</dt><dd>${Math.round(m.hipCm)}</dd></div>
    `;
  }
}

async function applyBodyTo3D(reloadAvatar = false) {
  if (reloadAvatar && studio3d) {
    await studio3d.loadAvatar(currentBodyState.gender, { skipDefaultOutfit: true });
    if (currentProduct3d) {
      await applyProductGarmentTo3D();
    }
  }
  studio3d?.applyBodyProfile({
    heightCm: currentBodyState.heightCm,
    morphTargets: currentBodyState.morphTargets,
    skinHex: currentBodyState.skinHex
  });
  refreshFitAdvisor();
}

let modalSliderRafId = 0;
function scheduleModalBodySync() {
  if (modalSliderRafId) return;
  modalSliderRafId = requestAnimationFrame(() => {
    modalSliderRafId = 0;
    syncBodyInputsUI();
    applyBodyTo3D(false);
  });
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

  const p = currentProduct3d;
  await studio3d.equipGarment({
    slot,
    baseMeshCode: p.maPhoi3D || 'Top_TShirt',
    colorHex: variant?.maMauHex || '#F8FAFC',
    colorName: variant?.mauSac || selectedColorName || '',
    productName: p.tenSanPham || '',
    productImageUrl: variant?.hinhAnh || p.hinhAnh || '',
    textureUrl: variant?.anhTextureVaiUrl || null,
    fabricType: p.chatLieuVai3D || 'cotton',
    fitType: p.formDang3D || 'regular',
    materialName: p.chatLieu || '',
    formDang: p.formDang || '',
    kieuCoAo: p.kieuCoAo || '',
    customGlbUrl: p.customGlbUrl || null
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

  if (selectedSizeCode) {
    const exactEvalKey = Object.keys(lastFitResult.evaluations).find(
      (k) => k.trim().toUpperCase() === String(selectedSizeCode).trim().toUpperCase()
    );
    selectedSizeCode = exactEvalKey || lastFitResult.recommendedSize;
  } else {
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
      scheduleModalAiAdvisor(140);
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
      scheduleModalAiAdvisor(150);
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
  window.__vton3dPendingProductId = productId;
  try {
    const res = await fetch(`/api/tryon3d/product/${productId}`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (!data?.success || !data.product) return;
    currentProduct3d = data.product;
    const initOpts = opts || window.__vton3dInitialOpts || {};
    if (opts) window.__vton3dInitialOpts = null;

    selectedColorName = findModalMatchingColor(currentProduct3d, initOpts.colorName);
    selectedSizeCode = initOpts.sizeCode ? String(initOpts.sizeCode).trim() : null;

    if (nameEl) nameEl.textContent = currentProduct3d.tenSanPham;
    if (priceEl) priceEl.textContent = `${Number(currentProduct3d.gia || 0).toLocaleString('vi-VN')} ₫`;
    if (imgEl) imgEl.src = currentProduct3d.hinhAnh || '/images/no-image.png';
    if (noticeEl) {
      noticeEl.classList.toggle('d-none', Boolean(currentProduct3d.choPhepThu3D));
    }

    renderColorSwatches();
    refreshFitAdvisor();
    syncCurrent3DProductToCameraTab();
    scheduleModalAiAdvisor(60);
    await applyProductGarmentTo3D();
  } catch (err) {
    console.warn('loadProduct3d error:', err);
  }
}

function scheduleModalAiAdvisor(delayMs = 180) {
  if (modalAdvisorTimer) clearTimeout(modalAdvisorTimer);
  modalAdvisorTimer = window.setTimeout(() => {
    modalAdvisorTimer = 0;
    requestModalAiAdvisor();
  }, delayMs);
}

async function requestModalAiAdvisor() {
  const bodyEl = document.getElementById('vton3dAiAdvisorBody');
  if (!bodyEl) return;

  if (!currentProduct3d?.maSanPham) {
    if (modalAdvisorAbortCtrl) {
      modalAdvisorAbortCtrl.abort();
      modalAdvisorAbortCtrl = null;
    }
    bodyEl.classList.remove('is-loading');
    bodyEl.innerHTML = '<p class="v3m-empty">Đang chờ thông tin sản phẩm...</p>';
    return;
  }

  if (modalAdvisorAbortCtrl) modalAdvisorAbortCtrl.abort();
  const ctrl = new AbortController();
  modalAdvisorAbortCtrl = ctrl;

  if (modalAdvisorRenderedProductId !== currentProduct3d.maSanPham) {
    bodyEl.innerHTML = `
      <div class="v3m-ai-loading">
        <span class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></span>
        <span>Đang đối chiếu hồ sơ...</span>
      </div>
    `;
  } else {
    bodyEl.classList.add('is-loading');
  }

  const m = currentBodyState.measurements || {};
  const variant = getSelectedVariant();
  const payload = {
    maSanPham: Number(currentProduct3d.maSanPham),
    mauSac: selectedColorName || variant?.mauSac || '',
    kichCo: selectedSizeCode || variant?.kichThuoc || '',
    liveBody: {
      gioiTinh: currentBodyState.gender || 'male',
      chieuCaoCm: Number(currentBodyState.heightCm) || 170,
      canNangKg: Number(currentBodyState.weightKg) || 65,
      rongVaiCm: Number(m.shoulderCm) || 42,
      vongNgucCm: Number(m.chestCm) || 92,
      vongEoCm: Number(m.waistCm) || 76,
      vongHongCm: Number(m.hipCm) || 94,
      maMauDaHex: currentBodyState.skinHex || '#E5B89B'
    }
  };

  try {
    const csrfToken = document.querySelector('#vton3dTokenWrap input[name="__RequestVerificationToken"], input[name="__RequestVerificationToken"]')?.value || '';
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

    modalAdvisorRenderedProductId = currentProduct3d.maSanPham;
    bodyEl.classList.remove('is-loading');
    renderModalAiAdvisorResult(bodyEl, evaluation);
  } catch (err) {
    if (err?.name === 'AbortError') return;
    bodyEl.classList.remove('is-loading');
    bodyEl.innerHTML = '<p class="v3m-empty">Chưa tải được nhận xét AI lúc này. Hãy tham khảo bảng độ vừa từng vùng phía trên.</p>';
  }
}

function renderModalAiAdvisorResult(bodyEl, rawEval) {
  if (!currentProduct3d) return;

  const score = Math.max(0, Math.min(100, Math.round(Number(rawEval.score ?? rawEval.Score ?? rawEval.matchScore ?? 75))));
  const isSuitable = Boolean(rawEval.isSuitable ?? rawEval.IsSuitable ?? (score >= 70));
  const rawVerdict = String(rawEval.verdict ?? rawEval.Verdict ?? (isSuitable ? 'suitable' : score >= 55 ? 'caution' : 'not_suitable')).toLowerCase();

  let verdictMod = 'unsuitable';
  let defaultVerdictLabel = 'Chưa phù hợp';
  if (rawVerdict === 'suitable' || rawVerdict === 'good' || rawVerdict === 'match') {
    verdictMod = 'suitable';
    defaultVerdictLabel = 'Rất phù hợp';
  } else if (rawVerdict === 'caution' || rawVerdict === 'warning' || rawVerdict === 'moderate') {
    verdictMod = 'caution';
    defaultVerdictLabel = 'Khá phù hợp (lưu ý)';
  }
  const verdictLabel = String(rawEval.verdictLabel ?? rawEval.VerdictLabel ?? defaultVerdictLabel).trim();

  const ps = rawEval.profileSummary || rawEval.ProfileSummary || {};
  const profileSource = String(ps.profileSource ?? ps.ProfileSource ?? ps.source ?? 'live_session');
  const isAuthenticated = Boolean(
    ps.isAuthenticated ?? ps.IsAuthenticated ?? ps.daDangNhap ?? (profileSource === 'database_account')
  );
  const sourceLabel = String(
    ps.profileSourceLabel ?? ps.sourceLabel ??
    (profileSource === 'database_account' ? 'Hồ sơ tài khoản'
      : profileSource === 'saved_body_profile' ? 'Số đo đã lưu'
      : 'Số đo phiên thử')
  ).trim();
  const customerName = String(ps.customerName ?? ps.CustomerName ?? ps.hoTen ?? ps.fullName ?? '').trim();
  const rawGender = String(ps.genderLabel ?? ps.GenderLabel ?? ps.dbGender ?? ps.DbGender ?? ps.gioiTinh ?? ps.gender ?? '').trim();
  const genderLabel = rawGender.toLowerCase() === 'male' ? 'Nam'
    : rawGender.toLowerCase() === 'female' ? 'Nữ'
    : (rawGender || (currentBodyState.gender === 'female' ? 'Nữ' : 'Nam'));
  const heightCm = Math.round(Number(ps.heightCm ?? ps.HeightCm ?? ps.chieuCaoCm ?? currentBodyState.heightCm) || currentBodyState.heightCm);
  const weightKg = Math.round(Number(ps.weightKg ?? ps.WeightKg ?? ps.canNangKg ?? currentBodyState.weightKg) || currentBodyState.weightKg);
  const orderCount = Number(ps.orderCount ?? ps.OrderCount ?? ps.soDonHang ?? ps.totalOrders ?? 0);
  const prefCats = ps.preferredCategories || ps.topCategories;
  const styleTag = String(
    ps.styleTag ?? ps.StyleTag ?? ps.purchaseSummary ?? ps.styleSummary ?? ps.preferredStyle ??
    (Array.isArray(prefCats) && prefCats.length ? prefCats.slice(0, 2).join(', ') : (ps.favoriteCategory || ps.preferredFit || ''))
  ).trim();
  const vipTier = String(ps.vipTier ?? ps.VipTier ?? ps.hangVip ?? '').trim();
  const missingProfileHint = String(ps.missingProfileHint ?? ps.MissingProfileHint ?? ps.hint ?? '').trim();

  const hasLiveGenderDiff = Boolean(ps.hasLiveGenderDiff ?? ps.HasLiveGenderDiff);
  const liveMannequinGender = String(ps.liveMannequinGender ?? ps.LiveMannequinGender ?? '').trim();

  let orderOrStyleBadge = '';
  if (styleTag) {
    orderOrStyleBadge = `<span class="v3m-ai-style-tag">${escapeHtml(styleTag)}</span>`;
  } else if (orderCount > 0) {
    orderOrStyleBadge = `<span class="v3m-ai-style-tag">${orderCount} đơn đã mua</span>`;
  } else if (vipTier && vipTier.toLowerCase() !== 'thường' && vipTier.toLowerCase() !== 'member') {
    orderOrStyleBadge = `<span class="v3m-ai-style-tag">${escapeHtml(vipTier)}</span>`;
  }
  if (hasLiveGenderDiff && liveMannequinGender) {
    orderOrStyleBadge += `<span class="v3m-ai-style-tag">Khung 3D: ${escapeHtml(liveMannequinGender)}</span>`;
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

  const aiNarrative = String(rawEval.aiNarrative ?? rawEval.AiNarrative ?? rawEval.narrative ?? rawEval.summary ?? '').trim();
  const rawReasons = Array.isArray(rawEval.reasons ?? rawEval.Reasons) ? (rawEval.reasons ?? rawEval.Reasons) : [];
  const rankMap = { issue: 0, warning: 1, positive: 2 };
  const reasons = rawReasons
    .map((r, idx) => {
      if (typeof r === 'string') return { type: 'positive', title: '', detail: r, idx };
      const rt = String(r.type ?? r.Type ?? r.severity ?? 'positive').toLowerCase();
      const normType = (rt === 'issue' || rt === 'error' || rt === 'negative') ? 'issue'
        : (rt === 'warning' || rt === 'caution') ? 'warning'
        : 'positive';
      return {
        type: normType,
        title: String(r.title ?? r.Title ?? r.label ?? '').trim(),
        detail: String(r.detail ?? r.Detail ?? r.message ?? r.description ?? '').trim(),
        idx
      };
    })
    .filter((r) => r.title || r.detail)
    .sort((a, b) => (rankMap[a.type] - rankMap[b.type]) || (a.idx - b.idx));

  const recSizeRaw = String(rawEval.recommendedSize ?? rawEval.RecommendedSize ?? rawEval.kichCoGoiY ?? '').trim();
  const matchedRecSize = findModalMatchingSize(currentProduct3d, lastFitResult, recSizeRaw);
  const currentSize = String(selectedSizeCode || '').trim();
  const showQuickSize = Boolean(matchedRecSize && matchedRecSize.toUpperCase() !== currentSize.toUpperCase());

  const rawAlts = Array.isArray(rawEval.alternatives ?? rawEval.Alternatives) ? (rawEval.alternatives ?? rawEval.Alternatives) : [];

  bodyEl.innerHTML = `
    <div class="v3m-ai-verdict-row">
      <span class="v3m-ai-verdict-pill v3m-ai-verdict-pill--${verdictMod}">
        <span class="v3m-ai-verdict-dot" aria-hidden="true"></span>
        <span>${escapeHtml(verdictLabel)}</span>
      </span>
      <span class="v3m-ai-score">${score}<small>/100</small></span>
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
        <p class="v3m-ai-alt-heading">Gợi ý phù hợp hơn</p>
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
                    ${altMatchScore > 0 ? `<span class="v3m-ai-alt-match">${Math.round(altMatchScore)}/100</span>` : ''}
                  </div>
                  <div class="v3m-ai-alt-sub">
                    <strong>${altPrice.toLocaleString('vi-VN')} ₫</strong>
                    ${altRecSize ? ` · Size gợi ý: <strong>${escapeHtml(altRecSize)}</strong>` : ''}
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

function mapSlotToVtonCategory(slot) {
  if (slot === 'bottom') return 'lower_body';
  if (slot === 'full_body') return 'dresses';
  return 'upper_body';
}

function syncCurrent3DProductToCameraTab() {
  if (!currentProduct3d || typeof window.syncVton2DProduct !== 'function') return;
  const variant = getSelectedVariant();
  window.syncVton2DProduct({
    id: currentProduct3d.maSanPham,
    name: currentProduct3d.tenSanPham || 'Sản phẩm đang chọn',
    price: `${Number(currentProduct3d.gia || 0).toLocaleString('vi-VN')} ₫`,
    imageUrl: variant?.hinhAnh || currentProduct3d.hinhAnh || '/images/no-image.png',
    category: mapSlotToVtonCategory(currentProduct3d.viTriMac3D),
    size: selectedSizeCode || variant?.kichThuoc || 'M',
    color: selectedColorName || variant?.mauSac || 'Tiêu chuẩn'
  });
}

let studioInitPromise = null;
async function init3DModalOnce(productId) {
  const canvasWrap = document.getElementById('vton3dCanvasWrap');
  if (!canvasWrap) return;

  if (!studio3d) {
    if (studioInitPromise) {
      await studioInitPromise;
    } else {
      studioInitPromise = (async () => {
        studio3d = new FittingRoom3D(canvasWrap);
        if (studio3d?.renderer?.domElement) {
          studio3d.renderer.domElement.id = 'vton3dCanvas';
        }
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
                skinHex: p.skinHex || currentBodyState.skinHex || '#E5B89B',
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
                morphTargets: { ...p.morphTargets }
              };
              lastBaseRatios = null;
              syncBodyInputsUI();
              scheduleModalAiAdvisor(180);
              await applyBodyTo3D(prevGender !== currentBodyState.gender);
            };
            presetsWrap.appendChild(b);
          });
        }

        bindModal3DEvents();
        try {
          await studio3d.loadAvatar(currentBodyState.gender, { skipDefaultOutfit: true });
          await applyBodyTo3D(false);
        } catch (err) {
          console.error('Lỗi tải Ma-nơ-canh 3D trong Modal:', err);
        }
      })();
      try {
        await studioInitPromise;
      } finally {
        studioInitPromise = null;
      }
    }
  } else {
    bindModal3DEvents();
  }

  if (productId && Number(currentProduct3d?.maSanPham) !== Number(productId)) {
    await loadProduct3d(productId);
  } else if (productId && window.__vton3dInitialOpts) {
    await loadProduct3d(productId);
  }
}

let eventsBound = false;
function bindModal3DEvents() {
  if (eventsBound) return;
  eventsBound = true;

  document.getElementById('vton3dAiAdvisorBox')?.addEventListener('click', async (e) => {
    const saveBtn = e.target.closest('[data-v3m-ai-save]');
    if (saveBtn) {
      document.getElementById('vton3dSaveProfileBtn')?.click();
      return;
    }

    const quickSizeBtn = e.target.closest('[data-v3m-ai-quicksize]');
    if (quickSizeBtn) {
      const nextSize = quickSizeBtn.getAttribute('data-v3m-ai-quicksize');
      if (nextSize) {
        selectedSizeCode = nextSize;
        refreshFitAdvisor();
        const hmToggle = document.getElementById('vton3dHeatmapToggle');
        if (studio3d && hmToggle?.checked) {
          const slot = currentProduct3d?.viTriMac3D || 'top';
          const ev = lastFitResult?.evaluations?.[selectedSizeCode];
          if (ev) studio3d.setFitHeatmap(true, { [slot]: ev });
        }
        scheduleModalAiAdvisor(60);
      }
      return;
    }

    const tryBtn = e.target.closest('[data-v3m-ai-try-alt]');
    if (tryBtn && !tryBtn.disabled) {
      const altId = Number(tryBtn.getAttribute('data-v3m-ai-try-id') || 0);
      if (!altId) return;

      if (modalAdvisorTimer) {
        clearTimeout(modalAdvisorTimer);
        modalAdvisorTimer = 0;
      }
      if (modalAdvisorAbortCtrl) {
        modalAdvisorAbortCtrl.abort();
        modalAdvisorAbortCtrl = null;
      }
      document.getElementById('vton3dAiAdvisorBody')?.classList.remove('is-loading');

      const preferredColor = tryBtn.getAttribute('data-v3m-ai-try-color') || null;
      const preferredSize = tryBtn.getAttribute('data-v3m-ai-try-size') || null;
      const origText = tryBtn.textContent;
      tryBtn.disabled = true;
      tryBtn.textContent = 'Đang đổi mẫu...';
      try {
        await loadProduct3d(altId, {
          colorName: preferredColor,
          sizeCode: preferredSize
        });
      } catch {
        tryBtn.disabled = false;
        tryBtn.textContent = origText;
      }
    }
  });

  document.querySelectorAll('[data-vton3d-gender]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const g = btn.getAttribute('data-vton3d-gender');
      if (g && g !== currentBodyState.gender) {
        currentBodyState.gender = g;
        syncBodyInputsUI();
        scheduleModalAiAdvisor(180);
        await applyBodyTo3D(true);
      }
    });
  });

  document.querySelectorAll('[data-vton3d-skin]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const skin = btn.getAttribute('data-vton3d-skin');
      if (skin) {
        currentBodyState.skinHex = skin;
        syncBodyInputsUI();
        applyBodyTo3D(false);
        scheduleModalAiAdvisor(180);
      }
    });
  });

  document.getElementById('vton3dToggleRingsBtn')?.addEventListener('click', () => {
    const box = document.getElementById('vton3dRingsBox');
    const btn = document.getElementById('vton3dToggleRingsBtn');
    const icon = document.getElementById('vton3dToggleRingsIcon');
    if (!box) return;
    const willOpen = box.classList.contains('d-none');
    box.classList.toggle('d-none', !willOpen);
    btn?.setAttribute('aria-expanded', String(willOpen));
    if (icon) icon.className = willOpen ? 'fas fa-chevron-up' : 'fas fa-chevron-down';
  });

  const onSliderChange = () => {
    const h = Number(document.getElementById('vton3dHeight')?.value || 170);
    const w = Number(document.getElementById('vton3dWeight')?.value || 65);
    const prevSkin = currentBodyState.skinHex;
    const computed = computeAnthropometrics(h, w, lastBaseRatios);
    currentBodyState.heightCm = h;
    currentBodyState.weightKg = w;
    currentBodyState.measurements = computed.measurements;
    currentBodyState.morphTargets = computed.morphTargets;
    currentBodyState.skinHex = prevSkin || computed.skinHex;
    currentBodyState.nguonDuLieu = 'slider';
    scheduleModalBodySync();
    scheduleModalAiAdvisor(360);
  };

  const clamp01 = (v) => Number(Math.min(1, Math.max(0, v)).toFixed(3));
  const onRingSliderChange = () => {
    const chestCm = Number(document.getElementById('vton3dChest')?.value || currentBodyState.measurements?.chestCm || 92);
    const waistCm = Number(document.getElementById('vton3dWaist')?.value || currentBodyState.measurements?.waistCm || 76);
    const hipCm = Number(document.getElementById('vton3dHip')?.value || currentBodyState.measurements?.hipCm || 94);
    currentBodyState.measurements = {
      ...(currentBodyState.measurements || {}),
      chestCm,
      waistCm,
      hipCm
    };
    currentBodyState.morphTargets = {
      ...(currentBodyState.morphTargets || {}),
      ChestSize: clamp01((chestCm - 84) / 30),
      WaistWidth: clamp01((waistCm - 68) / 32),
      HipWidth: clamp01((hipCm - 86) / 28)
    };
    currentBodyState.nguonDuLieu = 'slider';
    scheduleModalBodySync();
    scheduleModalAiAdvisor(360);
  };

  document.getElementById('vton3dHeight')?.addEventListener('input', onSliderChange);
  document.getElementById('vton3dWeight')?.addEventListener('input', onSliderChange);
  document.getElementById('vton3dHeight')?.addEventListener('change', () => scheduleModalAiAdvisor(150));
  document.getElementById('vton3dWeight')?.addEventListener('change', () => scheduleModalAiAdvisor(150));

  ['vton3dChest', 'vton3dWaist', 'vton3dHip'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', onRingSliderChange);
    document.getElementById(id)?.addEventListener('change', () => scheduleModalAiAdvisor(150));
  });

  document.getElementById('vton3dJumpCameraBtn')?.addEventListener('click', () => {
    syncCurrent3DProductToCameraTab();
    activateModalTab('2d');
  });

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
        scheduleModalAiAdvisor(120);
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
      scheduleModalAiAdvisor(80);
    } catch {
      if (typeof showCartToast === 'function') showCartToast('Đã lưu số đo trên trình duyệt này!', true);
      scheduleModalAiAdvisor(80);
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

  window.addEventListener('pagehide', () => {
    if (modalAdvisorTimer) clearTimeout(modalAdvisorTimer);
    if (modalAdvisorAbortCtrl) modalAdvisorAbortCtrl.abort();
    try { studio3d?.dispose?.(); } catch { /* ignore */ }
  }, { once: true });
}

function activateModalTab(targetTab) {
  const is2d = targetTab === '2d' || targetTab === 'camera' || targetTab === 'photo' || targetTab === 'live';
  const activeBtn = document.getElementById(is2d ? 'tab-2d-btn' : 'tab-3d-btn');
  const inactiveBtn = document.getElementById(is2d ? 'tab-3d-btn' : 'tab-2d-btn');
  const activePane = document.getElementById(is2d ? 'panel-2d' : 'panel-3d');
  const inactivePane = document.getElementById(is2d ? 'panel-3d' : 'panel-2d');

  if (activeBtn && window.bootstrap?.Tab) {
    window.bootstrap.Tab.getOrCreateInstance(activeBtn).show();
  } else {
    activeBtn?.classList.add('active');
    activeBtn?.setAttribute('aria-selected', 'true');
    inactiveBtn?.classList.remove('active');
    inactiveBtn?.setAttribute('aria-selected', 'false');
    activePane?.classList.add('show', 'active');
    inactivePane?.classList.remove('show', 'active');
  }
}

function is3DPaneActive() {
  const pane3d = document.getElementById('panel-3d');
  const btn3d = document.getElementById('tab-3d-btn');
  return Boolean(pane3d?.classList.contains('active') || btn3d?.classList.contains('active'));
}

// Tự động kết nối khi Modal #vtonModal hoặc Tab #tab-3d-btn được mở
document.addEventListener('DOMContentLoaded', () => {
  const modalEl = document.getElementById('vtonModal');
  if (!modalEl) return;

  modalEl.addEventListener('shown.bs.modal', () => {
    const prodId = Number(window.__vton3dPendingProductId || modalEl.getAttribute('data-product-id') || 0);
    if (is3DPaneActive()) {
      init3DModalOnce(prodId);
    }
  });

  document.getElementById('tab-3d-btn')?.addEventListener('shown.bs.tab', () => {
    const prodId = Number(window.__vton3dPendingProductId || modalEl.getAttribute('data-product-id') || 0);
    init3DModalOnce(prodId);
  });

  window.addEventListener('vton3d:open', (ev) => {
    if (ev.detail?.id) window.__vton3dPendingProductId = ev.detail.id;
  });
});

// Đồng bộ productId cho 3D Studio (giữ nguyên colorName/sizeCode nếu setVton3DProductId vừa được gọi trước đó cho cùng mã SP)
window.setVton3DProductId = function (id, opts = null) {
  const numId = Number(id) || 0;
  const prevId = Number(window.__vton3dPendingProductId) || 0;
  window.__vton3dPendingProductId = numId;
  if (opts) {
    window.__vton3dInitialOpts = opts;
  } else if (numId !== prevId) {
    window.__vton3dInitialOpts = null;
  }
  const modalEl = document.getElementById('vtonModal');
  if (studio3d && numId && modalEl?.classList.contains('show') && is3DPaneActive()) {
    loadProduct3d(numId, opts);
  }
};

// Mở trực tiếp Modal ở Tab Người mẫu 3D (trừ khi tab === '2d' || tab === 'camera')
window.open3DTryOnModal = function (productInput, tab = '3d', opts = null) {
  let prodId = 0;
  let resolvedOpts = opts;

  if (productInput && typeof productInput === 'object') {
    prodId = Number(productInput.id || productInput.productId || productInput.maSanPham || 0);
    if (!resolvedOpts && (productInput.colorName || productInput.sizeCode)) {
      resolvedOpts = {
        colorName: productInput.colorName || null,
        sizeCode: productInput.sizeCode || null
      };
    }
    if (typeof window.syncVton2DProduct === 'function') {
      window.syncVton2DProduct(productInput);
    }
  } else {
    prodId = Number(productInput) || 0;
  }

  if (prodId > 0) {
    window.setVton3DProductId(prodId, resolvedOpts);
  }

  const isCameraTab = tab === '2d' || tab === 'camera' || tab === 'photo' || tab === 'live';
  activateModalTab(isCameraTab ? '2d' : '3d');

  const modalEl = document.getElementById('vtonModal');
  if (!modalEl) return;

  if (window.bootstrap?.Modal) {
    const modal = window.bootstrap.Modal.getOrCreateInstance(modalEl);
    if (modalEl.classList.contains('show')) {
      if (!isCameraTab) init3DModalOnce(prodId);
    } else {
      modal.show();
    }
  }
};

window.addEventListener('beforeunload', () => {
  try { studio3d?.dispose?.(); } catch { /* ignore */ }
});
