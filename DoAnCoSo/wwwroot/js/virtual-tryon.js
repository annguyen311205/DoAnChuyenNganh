/**
 * Real-Time Virtual Try-On Camera Controller (Fal.ai CatVTON Live Camera + Decart WebRTC)
 * Đồng bộ hoàn toàn với _VirtualTryOnModal.cshtml (#panel-2d & #panel-3d) và Controllers/AiController.cs
 */

let decartSdkPromise = null;
let decartRealtimeClient = null;
let localMediaStream = null;
let currentFacingMode = 'user';
let vtonTimerInterval = null;
let vtonModalBound = false;

// Trạng thái Engine AI Camera: 'auto' | 'fal' | 'decart'
let preferredEngine = 'auto';
let activeCameraEngine = null; // 'fal' | 'decart' | 'mock' | null
let cachedVtonConfig = null;

// Trạng thái Fal.ai Live Camera Loop
let falAbortCtrl = null;
let falRequestInFlight = false;
let falQueuedRefresh = false;
let falAutoLoopEnabled = false;
let falAutoLoopTimer = 0;
let falInitialCaptureTimer = 0;
let lastCapturedUserFrameBase64 = '';
let latestDownloadableImageUrl = '';

let currentVtonProduct = {
    id: 0,
    name: 'Sản phẩm đang chọn',
    price: '',
    imageUrl: '',
    category: 'upper_body',
    size: '',
    color: ''
};

function getEl(...ids) {
    for (const id of ids) {
        const el = document.getElementById(id);
        if (el) return el;
    }
    return null;
}

/**
 * Nạp động @decartai/sdk chỉ khi cần chạy WebRTC Decart để không bao giờ chặn luồng mở Modal hoặc Fal.ai
 */
async function loadDecartSdk() {
    if (!decartSdkPromise) {
        decartSdkPromise = import('https://esm.sh/@decartai/sdk').catch((err) => {
            decartSdkPromise = null;
            throw err;
        });
    }
    return decartSdkPromise;
}

/**
 * Nhận diện thông minh vùng trang phục (upper_body | lower_body | dresses) từ tên sản phẩm
 */
function inferGarmentCategory(name = '', rawCategory = '') {
    const raw = String(rawCategory || '').trim().toLowerCase();
    if (raw === 'lower_body' || raw === 'lower') return 'lower_body';
    if (raw === 'dresses' || raw === 'overall' || raw === 'full_body') return 'dresses';

    const n = String(name || '').trim().toLowerCase();
    if (n) {
        const isTopKeyword = /(^|\s)(áo|ao|jacket|blazer|hoodie|sweater|cardigan|polo|sơ mi|so mi|t-shirt|tee)(\s|$)/i.test(n);
        if (!isTopKeyword) {
            if (/(^|\s)(đầm|dam|váy liền|vay lien|jumpsuit|dress)(\s|$)/i.test(n)) {
                return 'dresses';
            }
            if (/(^|\s)(quần|quan|jean|jeans|kaki|khaki|chino|jogger|short|shorts|trousers|pants|chân váy|chan vay|skirt)(\s|$)/i.test(n)) {
                return 'lower_body';
            }
        }
    }

    return 'upper_body';
}

/**
 * Chuyển Tab trong #vtonModal ('2d' cho Thử qua camera, '3d' cho Người mẫu 3D)
 */
function activateVtonModalTab(targetTab = '2d') {
    const is3d = targetTab === '3d' || targetTab === 'studio';
    const activeBtn = document.getElementById(is3d ? 'tab-3d-btn' : 'tab-2d-btn');
    const inactiveBtn = document.getElementById(is3d ? 'tab-2d-btn' : 'tab-3d-btn');
    const activePane = document.getElementById(is3d ? 'panel-3d' : 'panel-2d');
    const inactivePane = document.getElementById(is3d ? 'panel-2d' : 'panel-3d');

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

/**
 * Lấy cấu hình VTON thời gian thực từ backend (/api/Ai/VtonConfig)
 */
async function fetchVtonConfigStatus() {
    try {
        const res = await fetch('/api/Ai/VtonConfig?t=' + Date.now(), { cache: 'no-store' });
        if (res.ok) {
            const data = await res.json();
            if (data) {
                cachedVtonConfig = data;
                renderEngineConfigNotes(data);
                return data;
            }
        }
    } catch (e) {
        console.warn('Không đọc được /api/Ai/VtonConfig, kiểm tra fallback /api/Ai/DecartKey:', e);
    }

    try {
        const res = await fetch('/api/Ai/DecartKey?t=' + Date.now(), { cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        const fallbackCfg = {
            success: true,
            falConfigured: Boolean(data?.falConfigured),
            decartConfigured: Boolean(data?.isConfigured),
            decartValid: Boolean(res.ok && data?.key),
            activeMode: data?.activeMode || (res.ok && data?.key ? 'decart' : (data?.falConfigured ? 'fal.ai' : 'mock')),
            tryOnEndpoint: '/api/Ai/StaticTryOn',
            message: data?.error || ''
        };
        cachedVtonConfig = fallbackCfg;
        renderEngineConfigNotes(fallbackCfg);
        return fallbackCfg;
    } catch {
        return {
            success: false,
            falConfigured: false,
            decartConfigured: false,
            decartValid: false,
            activeMode: 'fal.ai',
            tryOnEndpoint: '/api/Ai/StaticTryOn'
        };
    }
}

function renderEngineConfigNotes(cfg) {
    const readyNote = document.getElementById('vtonConfigReadyNote');
    const sideNote = document.getElementById('vtonEngineStatusNote');
    if (!cfg) return;

    let summary = '';
    if (cfg.falConfigured && cfg.decartValid) {
        summary = 'Sẵn sàng: Fal.ai CatVTON & Decart Live WebRTC đều đã kích hoạt.';
    } else if (cfg.falConfigured) {
        summary = 'Sẵn sàng: Fal.ai CatVTON Live Camera đã kích hoạt.';
    } else if (cfg.decartValid) {
        summary = 'Sẵn sàng: Decart Live WebRTC (30 FPS) đã kích hoạt.';
    } else {
        summary = cfg.message || 'Chưa cấu hình Fal_API_Key / Decart_API_Key (Admin > Cấu hình API Keys).';
    }

    if (readyNote) readyNote.textContent = summary;
    if (sideNote) sideNote.textContent = summary;
}

/**
 * Lấy Decart ephemeral token / key mới nhất từ backend
 */
async function fetchDecartApiKey() {
    try { localStorage.removeItem('DECART_API_KEY'); } catch { /* ignore */ }

    const res = await fetch('/api/Ai/DecartKey?t=' + Date.now(), { cache: 'no-store' });
    const data = await res.json().catch(() => null);

    if (!res.ok || !data || !data.key || !String(data.key).trim()) {
        const err = new Error((data && data.error) || 'Decart API Key chưa sẵn sàng hoặc đã hết hạn.');
        err.falConfigured = Boolean(data?.falConfigured);
        throw err;
    }

    return String(data.key).trim();
}

/**
 * Chuyển đổi URL ảnh hoặc Base64 thành Blob hợp lệ cho Decart SDK
 */
async function getGarmentBlob(imageUrl) {
    if (!imageUrl) return null;
    if (imageUrl instanceof Blob) return imageUrl;
    try {
        const res = await fetch(imageUrl);
        if (!res.ok) return null;
        const blob = await res.blob();
        if (!blob || !blob.size || (blob.type && !blob.type.startsWith('image/'))) {
            return null;
        }
        return blob;
    } catch (e) {
        console.warn('Không thể fetch ảnh trang phục thành Blob:', e);
        return null;
    }
}

/**
 * Đồng bộ dữ liệu sản phẩm sang Tab Camera mà không mở lại Modal
 */
window.syncVton2DProduct = function (productData) {
    if (!productData) return;
    const nextName = productData.name || productData.tenSanPham || currentVtonProduct.name;
    const nextCategory = inferGarmentCategory(nextName, productData.category);
    currentVtonProduct = {
        ...currentVtonProduct,
        id: Number(productData.id ?? productData.productId ?? productData.maSanPham ?? currentVtonProduct.id) || 0,
        name: nextName || 'Sản phẩm đang chọn',
        price: productData.price || currentVtonProduct.price || '',
        imageUrl: productData.imageUrl || productData.hinhAnh || currentVtonProduct.imageUrl || '',
        category: nextCategory,
        size: productData.size || productData.sizeCode || currentVtonProduct.size || '',
        color: productData.color || productData.colorName || currentVtonProduct.color || ''
    };
    updateProductCardUI();
};

/**
 * Mở Modal Thử đồ ảo — Mặc định kích hoạt ngay Tab #tab-2d-btn ("Thử qua camera")
 */
window.openVtonModal = function (productData, tab = '2d') {
    try { localStorage.removeItem('DECART_API_KEY'); } catch { /* ignore */ }

    if (productData) {
        window.syncVton2DProduct(productData);
    } else {
        const prodNameEl = document.querySelector('h1, .detail-name, .product-title, .sticky-buy-name');
        const prodPriceEl = document.querySelector('.detail-price, .product-price, .current-price, .sticky-buy-price');
        const prodImgEl = document.querySelector('#product2DImage, .main-product-image, #mainProductImg');

        const scrapedName = prodNameEl ? prodNameEl.innerText.trim() : currentVtonProduct.name;
        currentVtonProduct.name = scrapedName;
        if (prodPriceEl) currentVtonProduct.price = prodPriceEl.innerText.trim();
        if (prodImgEl && prodImgEl.src) currentVtonProduct.imageUrl = prodImgEl.src;
        currentVtonProduct.category = inferGarmentCategory(scrapedName, currentVtonProduct.category);
        updateProductCardUI();
    }

    if (currentVtonProduct.id > 0) {
        if (typeof window.setVton3DProductId === 'function') {
            window.setVton3DProductId(currentVtonProduct.id);
        }
        window.dispatchEvent(new CustomEvent('vton3d:open', { detail: { id: currentVtonProduct.id } }));
    }

    // Tự động mở thẳng vào Tab Thử qua camera (#tab-2d-btn) trừ khi caller yêu cầu '3d'
    activateVtonModalTab(tab === '3d' || tab === 'studio' ? '3d' : '2d');

    const modalEl = document.getElementById('vtonModal');
    if (modalEl) {
        if (!vtonModalBound) {
            modalEl.addEventListener('hidden.bs.modal', () => {
                window.stopDecartVtonSession();
            });
            vtonModalBound = true;
        }
        if (window.bootstrap?.Modal) {
            const modal = window.bootstrap.Modal.getOrCreateInstance(modalEl);
            modal.show();
        }
        loadQuickWardrobe();
        fetchVtonConfigStatus();
    }
};

/**
 * Cập nhật giao diện thẻ sản phẩm đang chọn ở cột phải Tab Camera
 */
function updateProductCardUI() {
    const modalNameEl = document.getElementById('vtonProductName');
    const modalPriceEl = document.getElementById('vtonProductPrice');
    const modalImgEl = document.getElementById('vtonProductImg');
    const modalMetaEl = document.getElementById('vtonProductMeta');
    const catSelect = document.getElementById('vtonGarmentCategorySelect');

    if (modalNameEl) modalNameEl.innerText = currentVtonProduct.name || 'Sản phẩm đang chọn';
    if (modalPriceEl) modalPriceEl.innerText = currentVtonProduct.price || '';
    if (modalImgEl && currentVtonProduct.imageUrl) modalImgEl.src = currentVtonProduct.imageUrl;

    if (catSelect && currentVtonProduct.category) {
        catSelect.value = currentVtonProduct.category;
    }

    const selectedOpt = document.querySelector('.variant-option.selected');
    const domSize = selectedOpt?.getAttribute('data-size') || selectedOpt?.innerText?.split('·')?.[0]?.trim() || '';
    const domColor = selectedOpt?.getAttribute('data-color')
        || document.querySelector('.color-option.selected, .color-dot.selected')?.title
        || '';

    const sizeLabel = currentVtonProduct.size || domSize || 'M';
    const rawColor = currentVtonProduct.color || domColor || 'Tiêu chuẩn';
    const cleanColor = (!rawColor || rawColor.toLowerCase() === 'mặc định') ? 'Tiêu chuẩn' : rawColor;

    if (modalMetaEl) {
        modalMetaEl.innerText = `Size: ${sizeLabel} | Màu: ${cleanColor}`;
    }
}

/**
 * Cho phép người dùng chỉnh vùng trang phục (Thân trên / Thân dưới / Toàn thân)
 */
window.setVtonGarmentCategory = function (cat) {
    if (!cat) return;
    currentVtonProduct.category = cat;
    if (activeCameraEngine === 'fal' && (localMediaStream || lastCapturedUserFrameBase64)) {
        window.triggerFalCameraTryOn();
    }
};

/**
 * Chuyển chế độ AI Camera (Tự động / Fal.ai Live / Decart WebRTC)
 */
window.setVtonPreferredEngine = function (mode) {
    preferredEngine = mode || 'auto';
    document.querySelectorAll('[data-vton-engine]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.getAttribute('data-vton-engine') === preferredEngine);
    });

    if (localMediaStream) {
        window.startDecartVtonSession();
    }
};

/**
 * Nạp danh sách Tủ đồ đổi nhanh từ Database
 */
async function loadQuickWardrobe() {
    const listEl = document.getElementById('vtonQuickWardrobeList');
    if (!listEl) return;

    try {
        const res = await fetch('/api/Ai/QuickWardrobe');
        if (!res.ok) throw new Error('Không thể nạp danh sách sản phẩm');
        const items = await res.json();

        if (Array.isArray(items) && items.length > 0) {
            listEl.innerHTML = '';
            items.forEach((item) => {
                const isCurrent = Number(item.id) > 0 && Number(item.id) === Number(currentVtonProduct.id);
                const card = document.createElement('div');
                card.className = 'vton-wardrobe-card' + (isCurrent ? ' active' : '');
                card.title = `Ướm thử: ${item.name}`;
                card.innerHTML = `
                    <div class="rounded-1 overflow-hidden mb-1" style="aspect-ratio: 3 / 4; background: #f4f1eb;">
                        <img src="${item.imageUrl}" alt="${item.name}" class="w-100 h-100 object-fit-cover" loading="lazy" onerror="this.src='/images/no-image.png'" />
                    </div>
                    <div class="text-dark small fw-bold text-truncate" style="font-size: 11px; line-height: 1.3;">${item.name}</div>
                    <div class="fw-bold mt-1" style="font-size: 11px; color: #111111;">${item.price}</div>
                `;
                card.onclick = () => {
                    document.querySelectorAll('.vton-wardrobe-card').forEach((c) => c.classList.remove('active'));
                    card.classList.add('active');
                    window.switchDecartGarment(item);
                };
                listEl.appendChild(card);
            });
        }
    } catch (err) {
        console.warn('Lỗi nạp tủ đồ:', err);
    }
}

/**
 * Đổi sản phẩm đang thử ngay trong lúc Camera đang bật (tự động cập nhật Decart WebRTC hoặc tự động render lại Fal.ai!)
 */
window.switchDecartGarment = async function (item) {
    if (!item) return;
    const inferredCat = inferGarmentCategory(item.name, item.category);
    currentVtonProduct = {
        ...currentVtonProduct,
        id: Number(item.id) || 0,
        name: item.name || 'Trang phục mới',
        price: item.price || '',
        imageUrl: item.imageUrl || '',
        category: inferredCat
    };

    updateProductCardUI();

    if (currentVtonProduct.id > 0 && typeof window.setVton3DProductId === 'function') {
        window.setVton3DProductId(currentVtonProduct.id);
    }

    if (decartRealtimeClient && activeCameraEngine === 'decart') {
        try {
            const imageBlob = await getGarmentBlob(currentVtonProduct.imageUrl);
            const payload = {
                prompt: `Wearing ${currentVtonProduct.name} with natural fitting`,
                enhance: true
            };
            if (imageBlob) {
                payload.image = new File([imageBlob], 'garment.jpg', { type: imageBlob.type || 'image/jpeg' });
            }
            await decartRealtimeClient.set(payload);
            return;
        } catch (err) {
            console.warn('Lỗi đổi trang phục trên Decart WebRTC, chuyển sang Fal.ai:', err);
            await fallbackFromDecartToFal('Đã chuyển sang Fal.ai Live Try-On khi đổi trang phục.');
            return;
        }
    }

    // Nếu đang ở chế độ Fal.ai Camera hoặc đã có ảnh người dùng -> tự động mặc thử món mới ngay lập tức!
    if (localMediaStream || lastCapturedUserFrameBase64) {
        window.triggerFalCameraTryOn({ useLastFrameIfResultVisible: !localMediaStream });
    }
};

/**
 * Tải ảnh trang phục tùy chỉnh từ máy tính khách hàng
 */
window.uploadCustomGarmentForDecart = function (input) {
    if (input?.files && input.files[0]) {
        const file = input.files[0];
        const reader = new FileReader();
        reader.onload = function (e) {
            const customName = file.name.replace(/\.[^/.]+$/, '');
            window.switchDecartGarment({
                id: 0,
                name: customName,
                price: 'Trang phục tải lên',
                imageUrl: e.target.result,
                category: currentVtonProduct.category || inferGarmentCategory(customName, 'upper_body')
            });
            input.value = '';
        };
        reader.readAsDataURL(file);
    }
};

/**
 * Hỗ trợ tải ảnh chân dung cá nhân để thử trực tiếp bằng Fal.ai CatVTON (ngay cả khi máy không có webcam)
 */
window.tryFalWithUploadedUserPhoto = function (input) {
    const file = input?.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (ev) => {
        input.value = '';
        const rawDataUrl = String(ev.target?.result || '');
        if (!rawDataUrl) return;

        lastCapturedUserFrameBase64 = await normalizeDataUrlMaxSize(rawDataUrl, 1024);
        activeCameraEngine = 'fal';

        const startOverlay = getEl('vtonStartOverlay', 'vtonStreamPlaceholder');
        const stageBox = document.getElementById('vtonCameraStageBox');
        const resultImg = getEl('vtonResultImg', 'vtonSnapshotImg');
        const statusBadge = document.getElementById('vtonStatusBadge');
        const btnFalTry = document.getElementById('btnFalTryOn');
        const btnStop = document.getElementById('btnStopStream');

        startOverlay?.classList.add('d-none');
        stageBox?.classList.remove('is-idle');
        if (resultImg) {
            resultImg.src = lastCapturedUserFrameBase64;
            resultImg.classList.remove('d-none');
        }
        statusBadge?.classList.remove('d-none');
        updateStatusBadge('Fal.ai Try-On (Ảnh cá nhân)', 'text-success');
        btnFalTry?.classList.remove('d-none');
        btnStop?.classList.remove('d-none');

        await window.triggerFalCameraTryOn({ forceUseLastFrame: true });
    };
    reader.readAsDataURL(file);
};

function normalizeDataUrlMaxSize(dataUrl, maxDim = 1024) {
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
            const w = img.naturalWidth || img.width || 720;
            const h = img.naturalHeight || img.height || 960;
            const scale = Math.min(1, maxDim / Math.max(w, h));
            const outW = Math.max(64, Math.round(w * scale));
            const outH = Math.max(64, Math.round(h * scale));
            const canvas = getEl('vtonSnapshotCanvas', 'vtonCanvas') || document.createElement('canvas');
            canvas.width = outW;
            canvas.height = outH;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, outW, outH);
            resolve(canvas.toDataURL('image/jpeg', 0.9));
        };
        img.onerror = () => resolve(dataUrl);
        img.src = dataUrl;
    });
}

function updateStatusBadge(text, dotColorClass = 'text-success') {
    const statusBadge = document.getElementById('vtonStatusBadge');
    const statusText = document.getElementById('vtonStatusText');
    const statusDot = document.getElementById('vtonStatusDot');
    statusBadge?.classList.remove('d-none');
    if (statusText) statusText.innerText = text;
    if (statusDot) {
        statusDot.className = `spinner-grow spinner-grow-sm ${dotColorClass}`;
    }
}

/**
 * Mở Webcam vật lý của người dùng ngay lập tức để hiển thị luồng hình ảnh trực tiếp không trễ
 */
async function openImmediateWebcamStream() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Trình duyệt hiện tại không hỗ trợ truy cập Camera (cần chạy qua localhost hoặc HTTPS).');
    }

    let stream = null;
    try {
        stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
                facingMode: currentFacingMode,
                width: { ideal: 1280 },
                height: { ideal: 720 },
                frameRate: { ideal: 30 }
            }
        });
    } catch (camErr) {
        if (camErr && (camErr.name === 'OverconstrainedError' || camErr.name === 'ConstraintNotSatisfiedError')) {
            stream = await navigator.mediaDevices.getUserMedia({
                audio: false,
                video: { facingMode: currentFacingMode }
            });
        } else {
            throw camErr;
        }
    }

    localMediaStream = stream;

    const localVideo = getEl('vtonVideoStream', 'vtonLocalVideo');
    const pipVideo = document.getElementById('vtonPipVideo');
    const isSelfie = currentFacingMode === 'user';

    if (localVideo) {
        localVideo.srcObject = stream;
        localVideo.classList.toggle('is-mirrored', isSelfie);
        localVideo.classList.remove('d-none');
        await localVideo.play().catch(() => { /* ignore autoplay race */ });
    }
    if (pipVideo) {
        pipVideo.srcObject = stream;
        pipVideo.classList.toggle('is-mirrored', isSelfie);
        pipVideo.play().catch(() => { /* ignore */ });
    }

    return stream;
}

/**
 * KÍCH HOẠT CHẾ ĐỘ FAL.AI REAL-TIME LIVE CAMERA TRY-ON
 */
async function enterFalLiveCameraMode(cfg, statusNotice = '') {
    activeCameraEngine = 'fal';
    clearInterval(vtonTimerInterval);

    const timerBadge = document.getElementById('vtonTimerBadge');
    const loadingOverlay = document.getElementById('vtonLoadingOverlay');
    const aiVideo = document.getElementById('vtonAiVideo');
    const localVideo = getEl('vtonVideoStream', 'vtonLocalVideo');
    const resultImg = getEl('vtonResultImg', 'vtonSnapshotImg');
    const pipWrap = document.getElementById('vtonPipWrap');
    const btnStop = document.getElementById('btnStopStream');
    const btnFalTry = document.getElementById('btnFalTryOn');
    const btnFalLabel = document.getElementById('btnFalTryOnLabel');
    const autoWrap = document.getElementById('vtonFalAutoWrap');
    const sideNote = document.getElementById('vtonEngineStatusNote');

    timerBadge?.classList.add('d-none');
    loadingOverlay?.classList.add('d-none');
    if (aiVideo) {
        aiVideo.srcObject = null;
        aiVideo.classList.add('d-none');
    }
    resultImg?.classList.add('d-none');
    pipWrap?.classList.add('d-none');

    if (localVideo && localMediaStream) {
        localVideo.classList.remove('d-none');
    }

    btnStop?.classList.remove('d-none');
    btnFalTry?.classList.remove('d-none');
    if (btnFalLabel) btnFalLabel.textContent = 'Mặc thử ngay (Fal.ai)';
    autoWrap?.classList.remove('d-none');

    const falReady = cfg?.falConfigured !== false;
    updateStatusBadge(
        falReady ? 'Fal.ai Live Try-On' : 'Camera trực tiếp (Chưa có Fal_API_Key)',
        falReady ? 'text-success' : 'text-warning'
    );

    if (statusNotice && sideNote) {
        sideNote.textContent = statusNotice;
    }

    // Tự động chụp & ướm thử khung hình đầu tiên sau 850ms khi camera ổn định ánh sáng
    clearTimeout(falInitialCaptureTimer);
    if (falReady && localMediaStream) {
        falInitialCaptureTimer = window.setTimeout(() => {
            if (localMediaStream && activeCameraEngine === 'fal' && !falRequestInFlight) {
                window.triggerFalCameraTryOn({ fromAutoStart: true });
            }
        }, 850);
    }
}

/**
 * Tự động chuyển mượt mà từ Decart WebRTC sang Fal.ai Live Camera mà KHÔNG tắt webcam hay báo lỗi chặn người dùng
 */
async function fallbackFromDecartToFal(reasonMsg = '') {
    if (decartRealtimeClient) {
        try { decartRealtimeClient.disconnect(); } catch { /* ignore */ }
        decartRealtimeClient = null;
    }
    clearInterval(vtonTimerInterval);
    console.info('Chuyển tự động sang Fal.ai Live Camera Try-On:', reasonMsg);
    const cfg = cachedVtonConfig || await fetchVtonConfigStatus();
    await enterFalLiveCameraMode(cfg, reasonMsg || 'Đang chạy Fal.ai CatVTON Live Camera.');
}

/**
 * Chụp khung hình hiện tại từ Webcam thành chuỗi JPEG Base64 tối ưu tốc độ gửi Fal.ai
 */
function captureCurrentWebcamBase64(maxDim = 1024) {
    const localVideo = getEl('vtonVideoStream', 'vtonLocalVideo');
    if (!localVideo || !localVideo.videoWidth || !localVideo.videoHeight) {
        return null;
    }

    const vw = localVideo.videoWidth;
    const vh = localVideo.videoHeight;
    const scale = Math.min(1, maxDim / Math.max(vw, vh));
    const outW = Math.max(128, Math.round(vw * scale));
    const outH = Math.max(128, Math.round(vh * scale));

    const canvas = getEl('vtonSnapshotCanvas', 'vtonCanvas') || document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;

    const ctx = canvas.getContext('2d');
    ctx.save();
    if (currentFacingMode === 'user') {
        // Lật gương khung hình selfie để khớp góc nhìn trực tiếp của người dùng mà không làm ngược chữ trên áo Fal.ai
        ctx.translate(outW, 0);
        ctx.scale(-1, 1);
    }
    ctx.drawImage(localVideo, 0, 0, outW, outH);
    ctx.restore();

    const base64 = canvas.toDataURL('image/jpeg', 0.88);
    lastCapturedUserFrameBase64 = base64;
    return base64;
}

/**
 * GỬI KHUNG HÌNH CAMERA HIỆN TẠI QUA BACKEND -> FAL.AI CATVTON (/api/Ai/StaticTryOn)
 */
window.triggerFalCameraTryOn = async function (options = {}) {
    clearTimeout(falAutoLoopTimer);

    if (falRequestInFlight) {
        // Nếu người dùng vừa bấm đổi áo mới, hủy request áo cũ để ưu tiên áo mới ngay
        if (!options.fromAutoLoop && falAbortCtrl) {
            falQueuedRefresh = true;
            falAbortCtrl.abort();
        } else {
            falQueuedRefresh = true;
        }
        return;
    }

    let userFrameBase64 = null;
    if (!options.forceUseLastFrame && localMediaStream) {
        userFrameBase64 = captureCurrentWebcamBase64(1024);
    }
    if (!userFrameBase64 && lastCapturedUserFrameBase64) {
        userFrameBase64 = lastCapturedUserFrameBase64;
    }

    if (!userFrameBase64) {
        const sideNote = document.getElementById('vtonEngineStatusNote');
        if (sideNote) sideNote.textContent = 'Hãy bật camera hoặc tải ảnh cá nhân trước khi mặc thử.';
        return;
    }

    const busyPill = document.getElementById('vtonFalBusyPill');
    const busyText = document.getElementById('vtonFalBusyText');
    const btnFalTry = document.getElementById('btnFalTryOn');
    const btnFalLabel = document.getElementById('btnFalTryOnLabel');
    const sideNote = document.getElementById('vtonEngineStatusNote');

    falRequestInFlight = true;
    falQueuedRefresh = false;
    const ctrl = new AbortController();
    falAbortCtrl = ctrl;

    if (busyText) {
        busyText.textContent = `Fal.ai đang mặc thử: ${currentVtonProduct.name || 'trang phục'}...`;
    }
    busyPill?.classList.remove('d-none');
    if (btnFalTry) btnFalTry.disabled = true;
    if (btnFalLabel) btnFalLabel.textContent = 'Đang xử lý Fal.ai...';
    updateStatusBadge('Fal.ai CatVTON đang xử lý...', 'text-warning');

    const endpoint = cachedVtonConfig?.staticTryOnEndpoint || cachedVtonConfig?.tryOnEndpoint || '/api/Ai/StaticTryOn';
    const payload = {
        productId: Number(currentVtonProduct.id) || 0,
        productName: currentVtonProduct.name || '',
        garmentImageUrl: currentVtonProduct.imageUrl || '',
        userImageBase64: userFrameBase64,
        category: currentVtonProduct.category || inferGarmentCategory(currentVtonProduct.name, 'upper_body'),
        isDemoMock: false
    };

    try {
        let res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: ctrl.signal
        });

        // Fallback an toàn nếu route StaticTryOn chưa nạp kịp trên tiến trình cũ
        if (res.status === 404 && endpoint !== '/api/Ai/VtonStatic') {
            res = await fetch('/api/Ai/VtonStatic', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                signal: ctrl.signal
            });
        }

        const data = await res.json().catch(() => null);
        if (ctrl.signal.aborted) return;

        const outUrl = data?.resultImageUrl || data?.imageUrl;
        if (!res.ok || !data?.success || !outUrl) {
            throw new Error(data?.message || `Không nhận được ảnh kết quả từ Fal.ai (HTTP ${res.status}).`);
        }

        // Preload ảnh kết quả trước khi hiển thị để chuyển khung mượt mà không nháy trắng
        await preloadResultImage(outUrl);
        if (ctrl.signal.aborted) return;

        displayDressedResultOnStage(outUrl, {
            addToHistory: !options.fromAutoLoop,
            isMock: Boolean(data.isMockResult)
        });

        const secLabel = data.processingTimeSeconds ? ` · ${data.processingTimeSeconds}s` : '';
        if (data.isMockResult) {
            updateStatusBadge('Camera Xem trước (Chế độ dự phòng)', 'text-warning');
            if (sideNote && data.message) sideNote.textContent = data.message;
        } else {
            updateStatusBadge(`Fal.ai Live Try-On${secLabel}`, 'text-success');
            if (sideNote) {
                sideNote.textContent = data.message || `Đã mặc thử "${currentVtonProduct.name}" bằng Fal.ai CatVTON.`;
            }
        }

        if (falAutoLoopEnabled && localMediaStream && !data.isMockResult) {
            falAutoLoopTimer = window.setTimeout(() => {
                if (falAutoLoopEnabled && localMediaStream && activeCameraEngine === 'fal') {
                    window.triggerFalCameraTryOn({ fromAutoLoop: true });
                }
            }, 2200);
        }
    } catch (err) {
        if (err?.name === 'AbortError') return;
        console.warn('Fal.ai Try-On error:', err);
        updateStatusBadge('Fal.ai Live Try-On (Sẵn sàng thử lại)', 'text-warning');
        if (sideNote) {
            sideNote.textContent = err?.message || 'Chưa xử lý được khung hình này, hãy bấm "Mặc thử ngay (Fal.ai)" để thử lại.';
        }
    } finally {
        if (falAbortCtrl === ctrl) {
            falAbortCtrl = null;
        }
        falRequestInFlight = false;
        busyPill?.classList.add('d-none');
        if (btnFalTry) btnFalTry.disabled = false;
        if (btnFalLabel) {
            const resultImg = getEl('vtonResultImg', 'vtonSnapshotImg');
            const showingResult = resultImg && !resultImg.classList.contains('d-none');
            btnFalLabel.textContent = showingResult ? 'Chụp & Mặc thử lại (Fal.ai)' : 'Mặc thử ngay (Fal.ai)';
        }

        if (falQueuedRefresh) {
            falQueuedRefresh = false;
            window.triggerFalCameraTryOn();
        }
    }
};

function preloadResultImage(url) {
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(true);
        img.onerror = () => resolve(false);
        img.src = url;
    });
}

function displayDressedResultOnStage(imageUrl, { addToHistory = true, isMock = false } = {}) {
    const resultImg = getEl('vtonResultImg', 'vtonSnapshotImg');
    const localVideo = getEl('vtonVideoStream', 'vtonLocalVideo');
    const aiVideo = document.getElementById('vtonAiVideo');
    const pipWrap = document.getElementById('vtonPipWrap');
    const btnBack = document.getElementById('btnBackToLive');
    const btnDownload = document.getElementById('vtonDownloadImgBtn');

    latestDownloadableImageUrl = imageUrl;

    if (resultImg) {
        resultImg.src = imageUrl;
        resultImg.classList.remove('d-none');
    }
    localVideo?.classList.add('d-none');
    aiVideo?.classList.add('d-none');

    // Hiển thị cửa sổ Picture-in-Picture để người dùng vẫn thấy camera trực tiếp của mình!
    if (pipWrap && localMediaStream) {
        pipWrap.classList.remove('d-none');
    }
    if (btnBack && localMediaStream) {
        btnBack.classList.remove('d-none');
    }
    if (btnDownload) {
        btnDownload.disabled = false;
    }

    if (addToHistory && !isMock) {
        pushToVtonHistory(imageUrl, currentVtonProduct.name);
    }
}

function pushToVtonHistory(imageUrl, label = '') {
    const historyList = document.getElementById('vtonHistoryList');
    if (!historyList || !imageUrl) return;

    if (historyList.querySelector('.fst-italic, .v3m-empty')) {
        historyList.innerHTML = '';
    }

    const thumb = document.createElement('img');
    thumb.src = imageUrl;
    thumb.alt = label || 'Kết quả thử đồ AI';
    thumb.title = label ? `Xem lại: ${label}` : 'Xem lại ảnh thử đồ';
    thumb.className = 'rounded-1 border object-fit-cover shadow-sm';
    thumb.style.cssText = 'width:50px;height:50px;border-color:#c8c1b6;cursor:pointer;flex-shrink:0;';
    thumb.onclick = () => {
        displayDressedResultOnStage(imageUrl, { addToHistory: false });
    };
    historyList.prepend(thumb);
}

/**
 * Bật/Tắt chế độ Tự động cập nhật liên tục (Continuous Fal.ai Live Camera Loop)
 */
window.toggleFalAutoLoop = function (enabled) {
    falAutoLoopEnabled = Boolean(enabled);
    clearTimeout(falAutoLoopTimer);
    if (falAutoLoopEnabled && localMediaStream && activeCameraEngine === 'fal' && !falRequestInFlight) {
        window.triggerFalCameraTryOn({ fromAutoLoop: true });
    }
};

/**
 * BẮT ĐẦU PHIÊN CAMERA THỬ ĐỒ TRỰC TIẾP (MỞ WEBCAM TỨC THÌ + KẾT NỐI FAL.AI / DECART WEBRTC)
 */
window.startDecartVtonSession = async function () {
    const startOverlay = getEl('vtonStartOverlay', 'vtonStreamPlaceholder');
    const stageBox = document.getElementById('vtonCameraStageBox');
    const loadingOverlay = document.getElementById('vtonLoadingOverlay');
    const loadingTitle = document.getElementById('vtonLoadingTitle');
    const loadingDesc = document.getElementById('vtonLoadingDesc');
    const btnStop = document.getElementById('btnStopStream');
    const sideNote = document.getElementById('vtonEngineStatusNote');

    try {
        cleanupActiveSessionOnly();

        // 1. Mở Webcam của người dùng NGAY LẬP TỨC để thấy hình ảnh trực tiếp không trễ
        updateStatusBadge('Đang mở camera trực tiếp...', 'text-light');
        await openImmediateWebcamStream();

        startOverlay?.classList.add('d-none');
        stageBox?.classList.remove('is-idle');
        loadingOverlay?.classList.add('d-none');
        btnStop?.classList.remove('d-none');

        // 2. Kiểm tra cấu hình Fal.ai & Decart từ Backend
        const cfg = await fetchVtonConfigStatus();

        const shouldTryDecart =
            preferredEngine === 'decart' ||
            (preferredEngine === 'auto' && Boolean(cfg?.decartValid) && cfg?.activeMode === 'decart');

        // 3A. Nếu người dùng chọn Fal.ai hoặc Fal.ai đã cấu hình (khi Decart trống/hết hạn) -> Chạy Fal.ai Live Camera Mode!
        if (!shouldTryDecart) {
            await enterFalLiveCameraMode(cfg);
            return;
        }

        // 3B. Nếu Decart_API_Key hợp lệ -> Kết nối WebRTC 30fps, có cơ chế tự động fallback mượt mà sang Fal.ai nếu lỗi!
        try {
            updateStatusBadge('Đang kết nối Decart Live WebRTC...', 'text-warning');
            if (loadingTitle) loadingTitle.innerText = 'Đang kết nối Decart Live VTON...';
            if (loadingDesc) loadingDesc.innerText = 'Luồng camera của bạn vẫn đang hoạt động trực tiếp.';

            let pendingCredential = await fetchDecartApiKey();
            const sdk = await loadDecartSdk();
            const { createDecartClient, models } = sdk;

            let model = null;
            try {
                model = models.realtime('lucy_2_vton');
            } catch {
                model = null;
            }
            if (!model) {
                model = models.realtime('lucy-vton-3.6');
            }

            const garmentBlob = await getGarmentBlob(currentVtonProduct.imageUrl);
            const client = createDecartClient({
                apiKeyProvider: async () => {
                    if (pendingCredential) {
                        const cred = pendingCredential;
                        pendingCredential = null;
                        return cred;
                    }
                    return await fetchDecartApiKey();
                }
            });

            const aiVideo = document.getElementById('vtonAiVideo');
            const localVideo = getEl('vtonVideoStream', 'vtonLocalVideo');
            const timerBadge = document.getElementById('vtonTimerBadge');
            const timerSec = document.getElementById('vtonTimerSec');

            const connectConfig = {
                model,
                mirror: 'auto',
                onRemoteStream: (transformedStream) => {
                    activeCameraEngine = 'decart';
                    if (aiVideo) {
                        aiVideo.srcObject = transformedStream;
                        aiVideo.classList.remove('d-none');
                    }
                    localVideo?.classList.add('d-none');
                    loadingOverlay?.classList.add('d-none');
                    updateStatusBadge('Decart Live AI (30 FPS)', 'text-success');
                    btnStop?.classList.remove('d-none');
                },
                initialState: {
                    prompt: {
                        text: `Wearing ${currentVtonProduct.name} with natural fitting`,
                        enhance: true
                    }
                }
            };

            if (garmentBlob) {
                connectConfig.initialState.image = new File([garmentBlob], 'garment.jpg', {
                    type: garmentBlob.type || 'image/jpeg'
                });
            }

            decartRealtimeClient = await client.realtime.connect(localMediaStream, connectConfig);
            activeCameraEngine = 'decart';

            decartRealtimeClient.on('error', (sdkErr) => {
                console.warn('Lỗi luồng Decart WebRTC -> Tự động chuyển sang Fal.ai Live Camera:', sdkErr);
                fallbackFromDecartToFal('Decart WebRTC gián đoạn — Đã tự động chuyển sang Fal.ai Live Try-On.');
            });

            decartRealtimeClient.on('sessionEnded', () => {
                console.info('Phiên Decart kết thúc -> Chuyển sang Fal.ai Live Camera để tiếp tục thử đồ.');
                fallbackFromDecartToFal('Phiên Decart 60s đã hết — Đang tiếp tục trên Fal.ai Live Camera.');
            });

            if (timerBadge) timerBadge.classList.remove('d-none');
            let remainingSeconds = Number(cfg?.maxDurationSeconds) || 60;
            if (timerSec) timerSec.innerText = String(remainingSeconds);

            clearInterval(vtonTimerInterval);
            vtonTimerInterval = setInterval(() => {
                remainingSeconds--;
                if (timerSec) timerSec.innerText = String(Math.max(0, remainingSeconds));
                if (remainingSeconds <= 0) {
                    clearInterval(vtonTimerInterval);
                    timerBadge?.classList.add('d-none');
                    fallbackFromDecartToFal('Hết 60s WebRTC — Đã chuyển sang Fal.ai Live Camera để bạn tiếp tục thử đồ.');
                }
            }, 1000);
        } catch (decartErr) {
            console.warn('Decart không khả dụng, tự động chuyển sang Fal.ai Camera Try-On:', decartErr);
            await fallbackFromDecartToFal('Đã tự động kích hoạt Fal.ai Live Camera Try-On.');
        }
    } catch (camErr) {
        console.error('Không thể mở Camera:', camErr);
        window.stopDecartVtonSession();
        const msg = camErr?.name === 'NotAllowedError'
            ? 'Bạn đã từ chối quyền Camera. Hãy cấp quyền trên thanh địa chỉ trình duyệt hoặc bấm "Tải ảnh thử với Fal.ai".'
            : (camErr?.name === 'NotFoundError'
                ? 'Không tìm thấy thiết bị Webcam trên máy này. Bạn có thể bấm "Tải ảnh thử với Fal.ai" ngay bên dưới!'
                : (camErr?.message || 'Không thể mở Camera lúc này.'));
        if (sideNote) sideNote.textContent = msg;
        const readyNote = document.getElementById('vtonConfigReadyNote');
        if (readyNote) readyNote.textContent = msg;
    }
};

function cleanupActiveSessionOnly() {
    clearTimeout(falInitialCaptureTimer);
    clearTimeout(falAutoLoopTimer);
    clearInterval(vtonTimerInterval);

    if (falAbortCtrl) {
        falAbortCtrl.abort();
        falAbortCtrl = null;
    }
    falRequestInFlight = false;
    falQueuedRefresh = false;

    if (decartRealtimeClient) {
        try { decartRealtimeClient.disconnect(); } catch { /* ignore */ }
        decartRealtimeClient = null;
    }

    if (localMediaStream) {
        localMediaStream.getTracks().forEach((t) => t.stop());
        localMediaStream = null;
    }

    activeCameraEngine = null;
}

/**
 * Dừng hoàn toàn phiên Camera & WebRTC / Fal.ai Loop
 */
window.stopDecartVtonSession = function () {
    cleanupActiveSessionOnly();

    const aiVideo = document.getElementById('vtonAiVideo');
    const localVideo = getEl('vtonVideoStream', 'vtonLocalVideo');
    const pipVideo = document.getElementById('vtonPipVideo');
    const pipWrap = document.getElementById('vtonPipWrap');
    const resultImg = getEl('vtonResultImg', 'vtonSnapshotImg');
    const startOverlay = getEl('vtonStartOverlay', 'vtonStreamPlaceholder');
    const stageBox = document.getElementById('vtonCameraStageBox');
    const loadingOverlay = document.getElementById('vtonLoadingOverlay');
    const busyPill = document.getElementById('vtonFalBusyPill');
    const btnStop = document.getElementById('btnStopStream');
    const btnBack = document.getElementById('btnBackToLive');
    const btnFalTry = document.getElementById('btnFalTryOn');
    const autoWrap = document.getElementById('vtonFalAutoWrap');
    const autoCheck = document.getElementById('vtonFalAutoLoop');
    const statusBadge = document.getElementById('vtonStatusBadge');
    const timerBadge = document.getElementById('vtonTimerBadge');

    falAutoLoopEnabled = false;
    if (autoCheck) autoCheck.checked = false;

    if (aiVideo) {
        aiVideo.srcObject = null;
        aiVideo.classList.add('d-none');
    }
    if (localVideo) {
        localVideo.srcObject = null;
        localVideo.classList.add('d-none');
    }
    if (pipVideo) {
        pipVideo.srcObject = null;
    }
    pipWrap?.classList.add('d-none');
    resultImg?.classList.add('d-none');
    loadingOverlay?.classList.add('d-none');
    busyPill?.classList.add('d-none');
    startOverlay?.classList.remove('d-none');
    stageBox?.classList.add('is-idle');
    btnStop?.classList.add('d-none');
    btnBack?.classList.add('d-none');
    btnFalTry?.classList.add('d-none');
    autoWrap?.classList.add('d-none');
    statusBadge?.classList.add('d-none');
    timerBadge?.classList.add('d-none');
};

/**
 * Đổi camera trước / sau
 */
window.toggleDecartCameraFacing = function () {
    currentFacingMode = currentFacingMode === 'user' ? 'environment' : 'user';
    if (localMediaStream) {
        window.startDecartVtonSession();
    }
};

/**
 * Chụp ảnh từ luồng video đang chạy hoặc lưu ảnh kết quả Fal.ai vào bộ sưu tập phiên thử
 */
window.takeSnapshot = function () {
    const resultImg = getEl('vtonResultImg', 'vtonSnapshotImg');
    const aiVideo = document.getElementById('vtonAiVideo');
    const localVideo = getEl('vtonVideoStream', 'vtonLocalVideo');

    // Nếu đang xem ảnh kết quả Fal.ai -> Lưu thẳng vào bộ sưu tập và cho phép tải ngay
    if (resultImg && !resultImg.classList.contains('d-none') && resultImg.src && !resultImg.src.endsWith('/images/no-image.png')) {
        latestDownloadableImageUrl = resultImg.src;
        pushToVtonHistory(resultImg.src, currentVtonProduct.name);
        const btnDownload = document.getElementById('vtonDownloadImgBtn');
        if (btnDownload) btnDownload.disabled = false;
        if (typeof window.showCartToast === 'function') {
            window.showCartToast('Đã lưu ảnh thử đồ AI vào danh sách ảnh chụp!', true);
        }
        return;
    }

    const activeVideo = (aiVideo && !aiVideo.classList.contains('d-none') && aiVideo.videoWidth)
        ? aiVideo
        : localVideo;

    if (!activeVideo || !activeVideo.videoWidth) {
        const sideNote = document.getElementById('vtonEngineStatusNote');
        if (sideNote) sideNote.textContent = 'Hãy bật camera trước khi chụp ảnh.';
        return;
    }

    // Nếu đang ở chế độ Fal.ai trên luồng webcam thô -> vừa chụp khung hình vừa gọi Fal.ai mặc đồ thật!
    if (activeCameraEngine === 'fal' && activeVideo === localVideo && cachedVtonConfig?.falConfigured) {
        window.triggerFalCameraTryOn();
        return;
    }

    const canvas = getEl('vtonSnapshotCanvas', 'vtonCanvas') || document.createElement('canvas');
    canvas.width = activeVideo.videoWidth;
    canvas.height = activeVideo.videoHeight;
    const ctx = canvas.getContext('2d');
    ctx.save();
    if (activeVideo === localVideo && currentFacingMode === 'user') {
        ctx.translate(canvas.width, 0);
        ctx.scale(-1, 1);
    }
    ctx.drawImage(activeVideo, 0, 0, canvas.width, canvas.height);
    ctx.restore();

    const base64 = canvas.toDataURL('image/jpeg', 0.92);
    displayDressedResultOnStage(base64, { addToHistory: true });
};

/**
 * Quay trở lại xem toàn màn hình Camera trực tiếp từ chế độ xem ảnh kết quả Fal.ai / Snapshot
 */
window.backToLiveVideo = function () {
    const resultImg = getEl('vtonResultImg', 'vtonSnapshotImg');
    const aiVideo = document.getElementById('vtonAiVideo');
    const localVideo = getEl('vtonVideoStream', 'vtonLocalVideo');
    const pipWrap = document.getElementById('vtonPipWrap');
    const btnBack = document.getElementById('btnBackToLive');
    const btnFalLabel = document.getElementById('btnFalTryOnLabel');

    resultImg?.classList.add('d-none');
    pipWrap?.classList.add('d-none');
    btnBack?.classList.add('d-none');

    if (aiVideo && aiVideo.srcObject && activeCameraEngine === 'decart') {
        aiVideo.classList.remove('d-none');
    } else if (localVideo && localVideo.srcObject) {
        localVideo.classList.remove('d-none');
    }

    if (btnFalLabel) {
        btnFalLabel.textContent = 'Mặc thử ngay (Fal.ai)';
    }
};

/**
 * Tải ảnh kết quả Fal.ai hoặc Snapshot về thiết bị (hỗ trợ cả Data URL lẫn URL CDN từ fal.media không bị chặn CORS navigation)
 */
window.downloadSnapshot = async function () {
    const resultImg = getEl('vtonResultImg', 'vtonSnapshotImg');
    const src = (resultImg && !resultImg.classList.contains('d-none') && resultImg.src)
        ? resultImg.src
        : latestDownloadableImageUrl;

    if (!src || src.endsWith('/images/no-image.png')) return;

    const safeName = `VTON-${(currentVtonProduct.name || 'outfit').replace(/[^\p{L}\p{N}_-]+/gu, '_')}.jpg`;

    try {
        if (!src.startsWith('data:')) {
            const resp = await fetch(src);
            if (resp.ok) {
                const blob = await resp.blob();
                const blobUrl = URL.createObjectURL(blob);
                triggerAnchorDownload(blobUrl, safeName);
                setTimeout(() => URL.revokeObjectURL(blobUrl), 3000);
                return;
            }
        }
    } catch {
        // Fallback xuống direct anchor bên dưới
    }

    triggerAnchorDownload(src, safeName);
};

function triggerAnchorDownload(href, filename) {
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    a.target = '_blank';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
}

/**
 * Thêm sản phẩm đang thử trên Camera vào Giỏ hàng (hỗ trợ cả trang Chi tiết SP và trang /Outfit)
 */
window.addVtonProductToCart = async function () {
    const mainAddToCartBtn = document.getElementById('addToCartBtn');
    if (mainAddToCartBtn && Number(currentVtonProduct.id) === Number(window.__vton3dPendingProductId || currentVtonProduct.id)) {
        mainAddToCartBtn.click();
        const modalEl = document.getElementById('vtonModal');
        if (modalEl && window.bootstrap?.Modal) {
            window.bootstrap.Modal.getInstance(modalEl)?.hide();
            window.stopDecartVtonSession();
        }
        return;
    }

    // Nếu đang mở từ trang /Outfit hoặc đã đổi sang sản phẩm khác trong Tủ đồ nhanh -> gọi API thêm trực tiếp vào giỏ!
    if (Number(currentVtonProduct.id) > 0) {
        try {
            const prodRes = await fetch(`/api/tryon3d/product/${currentVtonProduct.id}`, { cache: 'no-store' });
            const prodData = await prodRes.json().catch(() => null);
            const firstVariant = prodData?.product?.bienThes?.[0];
            if (firstVariant?.maBienThe) {
                const csrfToken = document.querySelector('#vton3dTokenWrap input[name="__RequestVerificationToken"], input[name="__RequestVerificationToken"]')?.value || '';
                const headers = { 'Content-Type': 'application/json' };
                if (csrfToken) headers.RequestVerificationToken = csrfToken;

                const cartRes = await fetch('/api/tryon3d/add-outfit', {
                    method: 'POST',
                    headers,
                    body: JSON.stringify([{ maBienThe: firstVariant.maBienThe, soLuong: 1 }])
                });
                const cartData = await cartRes.json().catch(() => null);
                if (cartData?.success) {
                    if (typeof window.showCartToast === 'function') {
                        window.showCartToast(`Đã thêm "${currentVtonProduct.name}" (${firstVariant.kichThuoc}) vào giỏ hàng!`, true);
                    }
                    if (typeof window.updateCartBadge === 'function') {
                        window.updateCartBadge(cartData.cartCount);
                    }
                    const modalEl = document.getElementById('vtonModal');
                    if (modalEl && window.bootstrap?.Modal) {
                        window.bootstrap.Modal.getInstance(modalEl)?.hide();
                    }
                    window.stopDecartVtonSession();
                    return;
                }
                if (cartData?.redirectUrl) {
                    window.location.href = cartData.redirectUrl;
                    return;
                }
            }
        } catch (err) {
            console.warn('Lỗi thêm sản phẩm từ VTON Modal vào giỏ:', err);
        }
    }

    // Fallback về nút thêm giỏ hàng của Tab 3D nếu có
    const btn3dCart = document.getElementById('vton3dAddRecCartBtn');
    if (btn3dCart) {
        btn3dCart.click();
    }
};
