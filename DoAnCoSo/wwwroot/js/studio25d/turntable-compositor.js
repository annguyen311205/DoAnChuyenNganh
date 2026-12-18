/**
 * MAISON EDIT — 2.5D 6-Angle Photorealistic Turntable, Worn-On-Body Anatomical Draping,
 * Boundary-Decontaminated Garment Matting, 3D Studio Volume Shading Transfer,
 * Foreground Head/Chin/Neck Occlusion, Laser Scan-Line Wipe & Google Gemini AI Compositor.
 */

import {
    BodyMorphRenderer,
    BODY_BASELINES,
    LOGICAL_WIDTH,
    LOGICAL_HEIGHT,
    normalizeGenderKey,
    normalizeBodyMetrics
} from './body-morph-canvas.js';

export const STUDIO_ANGLES = [0, 45, 90, 180, 270, 315];
const SLOT_ORDER = ['shoes', 'bottom', 'top', 'accessory'];
const MAX_UNDO_STACK = 15;
const MATTE_MAX_W = 400;
const MATTE_MAX_H = 540;
const SIL_WORK_W = 400;
const SIL_WORK_H = 600;
const DRAG_PX_PER_STEP = 36;

function clamp(val, min, max) {
    return val < min ? min : val > max ? max : val;
}

function lerp(a, b, t) {
    return a + (b - a) * t;
}

function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
}

function snapStudioAngle(deg) {
    const norm = (((Number(deg) || 0) % 360) + 360) % 360;
    let best = STUDIO_ANGLES[0];
    let bestDist = 999;
    for (const candidate of STUDIO_ANGLES) {
        const diff = Math.abs(norm - candidate);
        const circularDist = Math.min(diff, 360 - diff);
        if (circularDist < bestDist) {
            bestDist = circularDist;
            best = candidate;
        }
    }
    return best;
}

function quickHash(str) {
    let h = 2166136261;
    const len = str.length;
    const step = Math.max(1, Math.floor(len / 4096));
    for (let i = 0; i < len; i += step) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
}

function parseHexRgb(hex) {
    if (!hex || typeof hex !== 'string') return null;
    const clean = hex.trim().replace(/^#/, '');
    if (clean.length === 3) {
        return {
            r: parseInt(clean[0] + clean[0], 16),
            g: parseInt(clean[1] + clean[1], 16),
            b: parseInt(clean[2] + clean[2], 16)
        };
    }
    if (clean.length === 6) {
        const num = parseInt(clean, 16);
        if (Number.isNaN(num)) return null;
        return {
            r: (num >> 16) & 255,
            g: (num >> 8) & 255,
            b: num & 255
        };
    }
    return null;
}

function hexDistance(hexA, hexB) {
    const a = parseHexRgb(hexA);
    const b = parseHexRgb(hexB);
    if (!a || !b) return 0;
    return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

function isLikelySkinRgb(r, g, b) {
    if (r < 92 || g < 52 || b < 32) return false;
    if (r <= g || g < b * 0.84) return false;
    const diffRB = r - b;
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    return diffRB > 18 && diffRB < 135 && (maxC - minC) > 18;
}

/**
 * Pixel-verified per-gender & per-angle anatomical landmarks measured directly from
 * wwwroot/images/studio-models/{female|male}_{0,45,90,180,270,315}.webp (800x1200).
 * Dynamically merged with manifest.measuredAnchors when loaded.
 */
function mirrorAnchorsX(a) {
    return {
        ...a,
        shoulderLeftX: Number((1 - a.shoulderRightX).toFixed(4)),
        shoulderRightX: Number((1 - a.shoulderLeftX).toFixed(4)),
        chestLeftX: Number((1 - a.chestRightX).toFixed(4)),
        chestRightX: Number((1 - a.chestLeftX).toFixed(4)),
        waistLeftX: Number((1 - a.waistRightX).toFixed(4)),
        waistRightX: Number((1 - a.waistLeftX).toFixed(4)),
        leftFootX: Number((1 - a.rightFootX).toFixed(4)),
        rightFootX: Number((1 - a.leftFootX).toFixed(4))
    };
}

const MALE_ANCHORS_0 = {
    headTopY: 0.082,
    chinY: 0.203,
    collarY: 0.224,
    shoulderY: 0.244,
    shoulderLeftX: 0.340,
    shoulderRightX: 0.660,
    chestLeftX: 0.376,
    chestRightX: 0.624,
    waistY: 0.506,
    waistLeftX: 0.382,
    waistRightX: 0.618,
    hipY: 0.545,
    crotchY: 0.585,
    kneeY: 0.715,
    ankleY: 0.838,
    feetBottomY: 0.904,
    leftFootX: 0.408,
    rightFootX: 0.588
};

const MALE_ANCHORS_45 = {
    ...MALE_ANCHORS_0,
    chinY: 0.202,
    collarY: 0.223,
    shoulderY: 0.244,
    shoulderLeftX: 0.352,
    shoulderRightX: 0.635,
    chestLeftX: 0.382,
    chestRightX: 0.608,
    waistLeftX: 0.386,
    waistRightX: 0.602,
    leftFootX: 0.422,
    rightFootX: 0.578
};

const MALE_ANCHORS_90 = {
    ...MALE_ANCHORS_0,
    chinY: 0.198,
    collarY: 0.215,
    shoulderY: 0.238,
    shoulderLeftX: 0.404,
    shoulderRightX: 0.578,
    chestLeftX: 0.408,
    chestRightX: 0.584,
    waistY: 0.504,
    waistLeftX: 0.412,
    waistRightX: 0.582,
    leftFootX: 0.512,
    rightFootX: 0.538
};

const MALE_ANCHORS_180 = {
    ...MALE_ANCHORS_0,
    chinY: 0.195,
    collarY: 0.208,
    shoulderY: 0.238,
    shoulderLeftX: 0.342,
    shoulderRightX: 0.658,
    leftFootX: 0.415,
    rightFootX: 0.585
};

const FEMALE_ANCHORS_0 = {
    headTopY: 0.080,
    chinY: 0.194,
    collarY: 0.216,
    shoulderY: 0.234,
    shoulderLeftX: 0.372,
    shoulderRightX: 0.628,
    chestLeftX: 0.402,
    chestRightX: 0.598,
    waistY: 0.406,
    waistLeftX: 0.408,
    waistRightX: 0.592,
    hipY: 0.495,
    crotchY: 0.548,
    kneeY: 0.695,
    ankleY: 0.826,
    feetBottomY: 0.901,
    leftFootX: 0.456,
    rightFootX: 0.554
};

const FEMALE_ANCHORS_45 = {
    ...FEMALE_ANCHORS_0,
    shoulderLeftX: 0.376,
    shoulderRightX: 0.606,
    chestLeftX: 0.404,
    chestRightX: 0.592,
    waistLeftX: 0.406,
    waistRightX: 0.590,
    leftFootX: 0.458,
    rightFootX: 0.548
};

const FEMALE_ANCHORS_90 = {
    ...FEMALE_ANCHORS_0,
    chinY: 0.192,
    collarY: 0.213,
    shoulderY: 0.232,
    shoulderLeftX: 0.424,
    shoulderRightX: 0.588,
    chestLeftX: 0.428,
    chestRightX: 0.596,
    waistLeftX: 0.426,
    waistRightX: 0.592,
    leftFootX: 0.514,
    rightFootX: 0.532
};

const FEMALE_ANCHORS_180 = {
    ...FEMALE_ANCHORS_0,
    chinY: 0.192,
    collarY: 0.212,
    shoulderY: 0.232,
    shoulderLeftX: 0.374,
    shoulderRightX: 0.626
};

const DEFAULT_MEASURED_ANCHORS = {
    male: {
        '0': MALE_ANCHORS_0,
        '45': MALE_ANCHORS_45,
        '90': MALE_ANCHORS_90,
        '180': MALE_ANCHORS_180,
        '270': mirrorAnchorsX(MALE_ANCHORS_90),
        '315': mirrorAnchorsX(MALE_ANCHORS_45)
    },
    female: {
        '0': FEMALE_ANCHORS_0,
        '45': FEMALE_ANCHORS_45,
        '90': FEMALE_ANCHORS_90,
        '180': FEMALE_ANCHORS_180,
        '270': mirrorAnchorsX(FEMALE_ANCHORS_90),
        '315': mirrorAnchorsX(FEMALE_ANCHORS_45)
    }
};

function inferSubType(product = {}, slot = 'top') {
    const rawSub = String(product.subType || '').trim().toLowerCase();
    if (rawSub && rawSub !== slot && rawSub !== 'accessory') {
        return rawSub;
    }
    const text = `${product.tenSanPham || ''} ${product.loaiSanPham || ''} ${rawSub}`.toLowerCase();

    if (slot === 'shoes') {
        if (/boot|bootie|cổ cao/.test(text)) return 'boots';
        if (/cao gót|heel|pump|stiletto/.test(text)) return 'heels';
        if (/loafer|moca|oxford|tây|derby/.test(text)) return 'loafer';
        if (/sandal|dép|slide|mule/.test(text)) return 'sandal';
        return 'sneaker';
    }
    if (slot === 'bottom') {
        if (/váy|chân váy|skirt/.test(text)) return 'skirt';
        if (/short|đùi|ngắn|bermuda/.test(text)) return 'shorts';
        if (/jean|denim/.test(text)) return 'jeans';
        return 'pants';
    }
    if (slot === 'accessory') {
        if (/túi|balo|ví|bag|tote|clutch|handbag|crossbody|shoulder/.test(text)) return 'bag';
        if (/nón|mũ|hat|cap|beanie|bucket/.test(text)) return 'hat';
        if (/kính|glass|sunglass|eyewear/.test(text)) return 'glasses';
        if (/thắt lưng|dây nịt|belt/.test(text)) return 'belt';
        if (/khăn|scarf|choàng/.test(text)) return 'scarf';
        return rawSub || 'accessory';
    }
    // top
    if (/đầm|váy liền|dress|gown/.test(text)) return 'dress';
    if (/blazer|vest|suit/.test(text)) return 'blazer';
    if (/khoác|jacket|coat|trench|bomber|cardigan/.test(text)) return 'jacket';
    if (/hoodie|sweatshirt|nỉ/.test(text)) return 'hoodie';
    if (/len|sweater|knit|pullover/.test(text)) return 'sweater';
    if (/sơ mi|shirt|blouse/.test(text)) return 'shirt';
    if (/polo/.test(text)) return 'polo';
    return rawSub || 'tshirt';
}

function normalizeSlotEntry(entry) {
    if (!entry) return null;

    let product = null;
    let variant = null;

    if (entry.product) {
        product = entry.product;
        variant = entry.variant || null;
    } else if (entry.maSanPham !== undefined || entry.tenSanPham !== undefined || entry.hinhAnh !== undefined) {
        product = entry;
        variant = entry.selectedVariant || entry.activeVariant || entry.variant || null;
    }

    if (!product) return null;

    const variants = Array.isArray(product.bienThes) ? product.bienThes : [];
    if (!variant && entry.variantId != null) {
        variant = variants.find((v) => Number(v.maBienThe) === Number(entry.variantId)) || null;
    }
    if (!variant && entry.maBienThe != null && entry.product) {
        variant = variants.find((v) => Number(v.maBienThe) === Number(entry.maBienThe)) || null;
    }
    if (!variant && variants.length > 0) {
        variant = variants.find((v) => (Number(v.tonKho) || 0) > 0) || variants[0];
    }

    return { product, variant };
}

function cloneSlots(slots = {}) {
    return {
        top: normalizeSlotEntry(slots.top),
        bottom: normalizeSlotEntry(slots.bottom),
        shoes: normalizeSlotEntry(slots.shoes),
        accessory: normalizeSlotEntry(slots.accessory)
    };
}

function buildOutfitCacheKey(slots = {}) {
    const parts = [];
    for (const slotName of ['top', 'bottom', 'shoes', 'accessory']) {
        const entry = slots[slotName];
        if (!entry || !entry.product) {
            parts.push(`${slotName}:0:0`);
        } else {
            const pid = entry.product.maSanPham ?? entry.product.id ?? 'x';
            const vid = entry.variant?.maBienThe ?? entry.variant?.maMauHex ?? '0';
            parts.push(`${slotName}:${pid}:${vid}`);
        }
    }
    return parts.join('|');
}

function hasEquippedGarment(slots = {}) {
    return Boolean(slots.top || slots.bottom || slots.shoes || slots.accessory);
}

function detectChangedItemLabel(prevSlots, nextSlots) {
    for (const slotName of ['top', 'bottom', 'shoes', 'accessory']) {
        const prev = prevSlots?.[slotName];
        const next = nextSlots?.[slotName];
        if (!next?.product) continue;
        const prevPid = prev?.product?.maSanPham;
        const nextPid = next.product.maSanPham;
        const prevVid = prev?.variant?.maBienThe;
        const nextVid = next?.variant?.maBienThe;
        if (prevPid !== nextPid || prevVid !== nextVid) {
            const colorSuffix = next.variant?.mauSac && next.variant.mauSac !== 'Mặc định'
                ? ` (${next.variant.mauSac})`
                : '';
            return `${next.product.tenSanPham || 'Trang phục mới'}${colorSuffix}`;
        }
    }
    return null;
}

export class TurntableStudio25D {
    /**
     * @param {object} config
     */
    constructor({
        stageEl,
        canvasEl,
        scanOverlayEl = null,
        statusPillEl = null,
        initialGender = 'female',
        initialBody = {},
        showRuler = true,
        useGeminiAi = false,
        onAngleChange = null,
        onStateChange = null,
        onGeminiStatus = null
    } = {}) {
        if (!canvasEl) {
            throw new Error('TurntableStudio25D requires canvasEl.');
        }

        this.stageEl = stageEl || canvasEl.parentElement || canvasEl;
        this.canvasEl = canvasEl;
        this.scanOverlayEl = scanOverlayEl;
        this.statusPillEl = statusPillEl;

        this.onAngleChange = typeof onAngleChange === 'function' ? onAngleChange : null;
        this.onStateChange = typeof onStateChange === 'function' ? onStateChange : null;
        this.onGeminiStatus = typeof onGeminiStatus === 'function' ? onGeminiStatus : null;

        this.gender = normalizeGenderKey(initialBody?.gender ?? initialBody?.gioiTinh ?? initialGender);
        const defaultBase = BODY_BASELINES[this.gender];
        this.body = normalizeBodyMetrics({
            gender: this.gender,
            heightCm: defaultBase.heightCm,
            weightKg: defaultBase.weightKg,
            chestCm: defaultBase.chestCm,
            waistCm: defaultBase.waistCm,
            hipCm: defaultBase.hipCm,
            ...(initialBody || {})
        }, this.gender);

        this.angleDeg = 0;
        this.showRuler = showRuler !== false;
        this.useGeminiAi = Boolean(useGeminiAi);
        this.renderMode = 'compositor-25d';
        this.geminiBusy = false;
        this.fallbackReason = null;

        this.slots = cloneSlots({});
        this.undoStack = [];

        // User photo mode state
        this.isUserPhoto = false;
        this._userPhotoCanvas = null;
        this._userPhotoBase64 = null;
        this._userPhotoHash = null;

        // Offscreen 800x1200 pre-morph composite buffer + reusable per-slot scratch layer
        this._compositeCanvas = document.createElement('canvas');
        this._compositeCanvas.width = LOGICAL_WIDTH;
        this._compositeCanvas.height = LOGICAL_HEIGHT;
        this._compositeCtx = this._compositeCanvas.getContext('2d');
        this._compositeHasOpaqueBg = false;

        this._slotLayerCanvas = document.createElement('canvas');
        this._slotLayerCanvas.width = LOGICAL_WIDTH;
        this._slotLayerCanvas.height = LOGICAL_HEIGHT;
        this._slotLayerCtx = this._slotLayerCanvas.getContext('2d');

        this._shadowScratchCanvas = document.createElement('canvas');
        this._shadowScratchCanvas.width = LOGICAL_WIDTH;
        this._shadowScratchCanvas.height = LOGICAL_HEIGHT;
        this._shadowScratchCtx = this._shadowScratchCanvas.getContext('2d');

        this.renderer = new BodyMorphRenderer(this.canvasEl);

        // Caches
        this._manifest = this._buildDefaultManifest();
        this._imageCache = new Map();             // url -> Promise<{ img, opaque }>
        this._garmentMatteCache = new Map();      // key -> Promise<{ canvas, trimW, trimH, avgRgb, isModelCropped }>
        this._silBundleCache = new Map();         // `${gender}_${deg}` -> Promise<SilBundle|null>
        this._fallbackSilhouetteCache = new Map();
        this._geminiResultCache = new Map();

        // Async / animation handles
        this._destroyed = false;
        this._rafPending = false;
        this._autoSpinTimer = null;
        this._angleGeminiDebounce = null;
        this._geminiAbortController = null;
        this._scanAnimId = 0;
        this._pillHideTimer = null;
        this._compositeToken = 0;

        this._setupScanOverlayDom();
        this._bindStageInteractions();
        this._setupResizeObserver();

        this._initPromise = this._loadManifestAndInitialModel();
    }

    get canUndo() {
        return this.undoStack.length > 0;
    }

    get isAutoSpinning() {
        return this._autoSpinTimer !== null;
    }

    async init() {
        return this._initPromise;
    }

    _buildDefaultManifest() {
        const female = {};
        const male = {};
        const masks = { female: {}, male: {} };
        for (const deg of STUDIO_ANGLES) {
            const k = String(deg);
            female[k] = `/images/studio-models/female_${deg}.webp`;
            male[k] = `/images/studio-models/male_${deg}.webp`;
            masks.female[k] = {
                fg: `/images/studio-models/masks/female_${deg}_fg.webp`,
                sil: `/images/studio-models/masks/female_${deg}_sil.png`
            };
            masks.male[k] = {
                fg: `/images/studio-models/masks/male_${deg}_fg.webp`,
                sil: `/images/studio-models/masks/male_${deg}_sil.png`
            };
        }
        return {
            version: 2,
            width: LOGICAL_WIDTH,
            height: LOGICAL_HEIGHT,
            angles: [...STUDIO_ANGLES],
            female,
            male,
            masks,
            anchors: {
                headTopY: 0.08,
                neckY: 0.215,
                shoulderY: 0.238,
                chestY: 0.31,
                waistY: 0.45,
                hipY: 0.54,
                kneeY: 0.71,
                ankleY: 0.835,
                feetY: 0.903
            },
            measuredAnchors: {
                female: { ...DEFAULT_MEASURED_ANCHORS.female },
                male: { ...DEFAULT_MEASURED_ANCHORS.male }
            }
        };
    }

    _getMeasuredAnchors(gender, angleDeg) {
        const g = normalizeGenderKey(gender);
        const deg = snapStudioAngle(angleDeg);
        const k = String(deg);
        const fallback = DEFAULT_MEASURED_ANCHORS[g]?.[k] || DEFAULT_MEASURED_ANCHORS.female['0'];
        const fromManifest = this._manifest?.measuredAnchors?.[g]?.[k];
        if (!fromManifest || typeof fromManifest !== 'object') {
            return fallback;
        }
        const merged = { ...fallback, ...fromManifest };

        // 1. Safety invariant: collarY must always sit cleanly below chinY so garments never cover mouth/chin
        const minCollar = (Number(merged.chinY) || fallback.chinY) + 0.011;
        if (!(Number(merged.collarY) >= minCollar)) {
            merged.collarY = minCollar;
        }

        // 2. Exclude hanging forearms from waistLeftX..waistRightX on front/quarter/back views
        const isSide = deg === 90 || deg === 270;
        if (!isSide) {
            const shSpan = Math.max(0.16, merged.shoulderRightX - merged.shoulderLeftX);
            const maxTrueWaistSpan = shSpan * (g === 'male' ? 0.80 : 0.71);
            const rawWaistSpan = merged.waistRightX - merged.waistLeftX;
            if (rawWaistSpan > maxTrueWaistSpan) {
                const wCx = (merged.waistLeftX + merged.waistRightX) * 0.5;
                merged.waistLeftX = wCx - maxTrueWaistSpan * 0.5;
                merged.waistRightX = wCx + maxTrueWaistSpan * 0.5;
            }
        }

        // 3. Guard leftFootX / rightFootX against podium floor-shadow skew
        const footMid = (Number(merged.leftFootX) + Number(merged.rightFootX)) * 0.5;
        const bodyMid = Number(merged.centerX) || 0.50;
        if (!Number.isFinite(footMid) || Math.abs(footMid - bodyMid) > 0.035) {
            merged.leftFootX = fallback.leftFootX;
            merged.rightFootX = fallback.rightFootX;
        }

        return merged;
    }

    _resolveMaskUrls(gender, angleDeg) {
        const g = normalizeGenderKey(gender);
        const k = String(snapStudioAngle(angleDeg));
        const m = this._manifest?.masks;

        let fg = `/images/studio-models/masks/${g}_${k}_fg.webp`;
        let sil = `/images/studio-models/masks/${g}_${k}_sil.png`;

        const entry = m?.[g]?.[k];
        if (entry && typeof entry === 'object') {
            if (typeof entry.fg === 'string' && entry.fg) fg = entry.fg;
            if (typeof entry.sil === 'string' && entry.sil) sil = entry.sil;
        } else if (m && typeof m === 'object') {
            if (typeof m.fg?.[g]?.[k] === 'string') fg = m.fg[g][k];
            if (typeof m.sil?.[g]?.[k] === 'string') sil = m.sil[g][k];
        }

        return { fg, sil };
    }

    async _loadManifestAndInitialModel() {
        try {
            const resp = await fetch('/images/studio-models/manifest.json', {
                method: 'GET',
                headers: { Accept: 'application/json' }
            });
            if (resp.ok) {
                const json = await resp.json();
                if (json && typeof json === 'object') {
                    const mergedMeasured = {
                        female: { ...DEFAULT_MEASURED_ANCHORS.female, ...(json.measuredAnchors?.female || {}) },
                        male: { ...DEFAULT_MEASURED_ANCHORS.male, ...(json.measuredAnchors?.male || {}) }
                    };
                    this._manifest = {
                        ...this._manifest,
                        ...json,
                        female: { ...this._manifest.female, ...(json.female || {}) },
                        male: { ...this._manifest.male, ...(json.male || {}) },
                        anchors: { ...this._manifest.anchors, ...(json.anchors || {}) },
                        measuredAnchors: mergedMeasured
                    };
                }
            }
        } catch {
            // Graceful fallback to pixel-calibrated built-in defaults
        }

        if (this._destroyed) return;

        this._syncRendererAnchors();
        await this._rebuildCompositeAndRender();
        this._preloadGenderAngles(this.gender);
    }

    _syncRendererAnchors() {
        const active = this._getMeasuredAnchors(this.gender, this.angleDeg);
        this.renderer.setAnchors({
            ...this._manifest.anchors,
            headTopY: active.headTopY ?? 0.08,
            collarY: active.collarY ?? 0.218,
            neckY: active.collarY ?? 0.218,
            feetY: active.feetBottomY ?? 0.903,
            feetBottomY: active.feetBottomY ?? 0.903
        });
    }

    _preloadGenderAngles(gender) {
        const g = normalizeGenderKey(gender);
        const map = this._manifest[g] || {};
        for (const deg of STUDIO_ANGLES) {
            const url = map[String(deg)];
            if (url) {
                this._loadImageEntry(url).catch(() => null);
            }
            const { fg, sil } = this._resolveMaskUrls(g, deg);
            this._loadImageEntry(fg).catch(() => null);
            this._loadImageEntry(sil).catch(() => null);
        }
    }

    _loadImageEntry(url) {
        if (!url) return Promise.resolve(null);
        if (this._imageCache.has(url)) {
            return this._imageCache.get(url);
        }

        const promise = new Promise((resolve) => {
            const img = new Image();
            if (/^https?:\/\//i.test(url)) {
                img.crossOrigin = 'anonymous';
            }
            img.onload = () => {
                let opaque = true;
                try {
                    const probe = document.createElement('canvas');
                    probe.width = 8;
                    probe.height = 8;
                    const pctx = probe.getContext('2d', { willReadFrequently: true });
                    pctx.drawImage(img, 0, 0, 8, 8);
                    const data = pctx.getImageData(0, 0, 8, 8).data;
                    const a0 = data[3];
                    const a1 = data[7 * 4 + 3];
                    const a2 = data[7 * 8 * 4 + 3];
                    const a3 = data[(7 * 8 + 7) * 4 + 3];
                    opaque = (a0 + a1 + a2 + a3) * 0.25 > 240;
                } catch {
                    opaque = true;
                }
                resolve({ img, opaque });
            };
            img.onerror = () => {
                this._imageCache.delete(url);
                resolve(null);
            };
            img.src = url;
        });

        this._imageCache.set(url, promise);
        return promise;
    }

    /**
     * Decodes `{gender}_{deg}_sil.png` RGBA channels ONCE per (gender, angle) into fast
     * GPU-ready offscreen canvases (400x600):
     *   R = upper-body base tee/camisole mask
     *   G = lower-body trousers/legs mask
     *   B = 3D studio lighting & fold luminance map (128 = neutral 1.0)
     *   A = full person silhouette (excluding #F4F1EB backdrop & podium)
     */
    _getSilhouetteBundle(gender, angleDeg) {
        const g = normalizeGenderKey(gender);
        const deg = snapStudioAngle(angleDeg);
        const key = `${g}_${deg}`;
        if (this._silBundleCache.has(key)) {
            return this._silBundleCache.get(key);
        }

        const promise = (async () => {
            const { sil } = this._resolveMaskUrls(g, deg);
            const loaded = await this._loadImageEntry(sil);
            if (!loaded || !loaded.img) return null;

            const w = SIL_WORK_W;
            const h = SIL_WORK_H;
            const rawCanvas = document.createElement('canvas');
            rawCanvas.width = w;
            rawCanvas.height = h;
            const rctx = rawCanvas.getContext('2d', { willReadFrequently: true });
            rctx.drawImage(loaded.img, 0, 0, w, h);

            let srcData;
            try {
                srcData = rctx.getImageData(0, 0, w, h).data;
            } catch {
                return null;
            }

            const total = w * h;
            const personAlpha = new Uint8Array(total);
            const upperAlpha = new Uint8Array(total);
            const lowerAlpha = new Uint8Array(total);

            const makeCanvas = () => {
                const c = document.createElement('canvas');
                c.width = w;
                c.height = h;
                return c;
            };

            const personCanvas = makeCanvas();
            const upperNeutralizeCanvas = makeCanvas();
            const shadingMulCanvas = makeCanvas();
            const shadingHiCanvas = makeCanvas();

            const pCtx = personCanvas.getContext('2d');
            const uCtx = upperNeutralizeCanvas.getContext('2d');
            const mCtx = shadingMulCanvas.getContext('2d');
            const hCtx = shadingHiCanvas.getContext('2d');

            const pImg = pCtx.createImageData(w, h);
            const uImg = uCtx.createImageData(w, h);
            const mImg = mCtx.createImageData(w, h);
            const hImg = hCtx.createImageData(w, h);

            const pd = pImg.data;
            const ud = uImg.data;
            const md = mImg.data;
            const hd = hImg.data;

            for (let p = 0; p < total; p++) {
                const idx = p * 4;
                personAlpha[p] = srcData[idx + 3];
                upperAlpha[p] = srcData[idx];
                lowerAlpha[p] = srcData[idx + 1];
            }

            // Fill interior chest/torso highlight holes (where bright white tee matched #F4F1EB backdrop)
            // and trim podium floor-shadow outliers below ankle level
            const filledPersonAlpha = new Uint8Array(personAlpha);
            const torsoY0 = Math.floor(h * 0.20);
            const torsoY1 = Math.floor(h * 0.54);
            for (let y = torsoY0; y <= torsoY1; y++) {
                const row = y * w;
                let firstX = -1, lastX = -1;
                for (let x = 0; x < w; x++) {
                    if (personAlpha[row + x] > 80) {
                        if (firstX < 0) firstX = x;
                        lastX = x;
                    }
                }
                if (firstX >= 0 && lastX > firstX && (lastX - firstX) < w * 0.52) {
                    for (let x = firstX; x <= lastX; x++) {
                        if (filledPersonAlpha[row + x] < 245) {
                            filledPersonAlpha[row + x] = 245;
                        }
                    }
                }
            }

            for (let p = 0; p < total; p++) {
                const idx = p * 4;
                const rCh = upperAlpha[p];
                const bCh = srcData[idx + 2];
                const aOrig = personAlpha[p];
                const aFilled = filledPersonAlpha[p];

                // Full person alpha mask (hole-free torso for contact shadow & profile envelope)
                pd[idx] = 255;
                pd[idx + 1] = 255;
                pd[idx + 2] = 255;
                pd[idx + 3] = aFilled;

                // Upper base-tee mask mapped to studio backdrop #F3EFE8 so outer white base-tee sleeve tips vanish seamlessly
                ud[idx] = 243;
                ud[idx + 1] = 239;
                ud[idx + 2] = 232;
                ud[idx + 3] = rCh > 24 ? Math.min(255, Math.round((rCh - 24) * 1.12)) : 0;

                // If pixel was an interior white-tee highlight hole (aOrig < 24 && aFilled > 200), treat B as soft highlight 142
                const effectiveB = (aOrig < 24 && aFilled > 200) ? 142 : bCh;

                // 3D studio shadow multiply map (B < 130 darkens folds/cylindrical ribcage edges; 255 = neutral)
                let mulVal = 255;
                if (aFilled > 16 && effectiveB < 132) {
                    const norm = effectiveB / 130;
                    mulVal = clamp(Math.round(148 + norm * 107), 148, 255);
                }
                md[idx] = mulVal;
                md[idx + 1] = mulVal;
                md[idx + 2] = mulVal;
                md[idx + 3] = 255;

                // 3D studio soft highlight sheen (B > 129 adds chest/shoulder/thigh volume even on black fabric!)
                let hiAlpha = 0;
                if (aFilled > 24 && effectiveB > 129) {
                    hiAlpha = clamp(Math.round((effectiveB - 129) * 1.15), 0, 56);
                }
                hd[idx] = 255;
                hd[idx + 1] = 251;
                hd[idx + 2] = 245;
                hd[idx + 3] = hiAlpha;
            }

            pCtx.putImageData(pImg, 0, 0);
            uCtx.putImageData(uImg, 0, 0);
            mCtx.putImageData(mImg, 0, 0);
            hCtx.putImageData(hImg, 0, 0);

            // Build softly dilated side-profile clipping envelope from full person + upper/lower silhouette
            // (prevents front-facing garment photos from sticking out horizontally like flat cardboard at 90°/270°)
            const buildDilatedEnvelope = (radiusPx) => {
                const horiz = new Uint8Array(total);
                for (let y = 0; y < h; y++) {
                    const row = y * w;
                    for (let x = 0; x < w; x++) {
                        let maxV = 0;
                        const x0 = Math.max(0, x - radiusPx);
                        const x1 = Math.min(w - 1, x + radiusPx);
                        for (let xx = x0; xx <= x1; xx++) {
                            const v = filledPersonAlpha[row + xx];
                            if (v > maxV) maxV = v;
                        }
                        horiz[row + x] = maxV;
                    }
                }
                const envCanvas = makeCanvas();
                const eCtx = envCanvas.getContext('2d');
                const eImg = eCtx.createImageData(w, h);
                const ed = eImg.data;
                const rVert = Math.max(2, Math.round(radiusPx * 0.6));
                for (let y = 0; y < h; y++) {
                    const y0 = Math.max(0, y - rVert);
                    const y1 = Math.min(h - 1, y + rVert);
                    for (let x = 0; x < w; x++) {
                        let sum = 0;
                        let cnt = 0;
                        for (let yy = y0; yy <= y1; yy++) {
                            sum += horiz[yy * w + x];
                            cnt++;
                        }
                        const pIdx = (y * w + x) * 4;
                        ed[pIdx] = 255;
                        ed[pIdx + 1] = 255;
                        ed[pIdx + 2] = 255;
                        ed[pIdx + 3] = Math.min(255, Math.round((sum / cnt) * 1.18));
                    }
                }
                eCtx.putImageData(eImg, 0, 0);
                return envCanvas;
            };

            const profileTightEnvelope = buildDilatedEnvelope(7);   // ~14px in 800x1200 space
            const profileLooseEnvelope = buildDilatedEnvelope(13);  // ~26px for outerwear/skirts

            return {
                personCanvas,
                upperNeutralizeCanvas,
                shadingMulCanvas,
                shadingHiCanvas,
                profileTightEnvelope,
                profileLooseEnvelope
            };
        })();

        this._silBundleCache.set(key, promise);
        return promise;
    }

    /**
     * Built-in High-Res Canvas Editorial Atelier Mannequin Silhouette fallback (only if image 404s).
     */
    _getEditorialMannequinFallback(gender = 'female', angleDeg = 0) {
        const key = `${gender}_${angleDeg}`;
        if (this._fallbackSilhouetteCache.has(key)) {
            return this._fallbackSilhouetteCache.get(key);
        }

        const c = document.createElement('canvas');
        c.width = LOGICAL_WIDTH;
        c.height = LOGICAL_HEIGHT;
        const ctx = c.getContext('2d');

        const isMale = gender === 'male';
        const rad = (angleDeg * Math.PI) / 180;
        const profileShrink = 1 - 0.34 * Math.abs(Math.sin(rad));
        const turnShift = Math.sin(rad) * 6;

        ctx.save();
        ctx.translate(400 + turnShift, 0);

        const skinGrad = ctx.createLinearGradient(-120, 96, 130, 1080);
        skinGrad.addColorStop(0, '#DFD5C7');
        skinGrad.addColorStop(0.45, '#D4C8B8');
        skinGrad.addColorStop(1, '#C5B7A5');

        const clothGrad = ctx.createLinearGradient(-110, 240, 115, 680);
        clothGrad.addColorStop(0, '#EFECE6');
        clothGrad.addColorStop(1, '#DCD5C9');

        ctx.fillStyle = skinGrad;
        ctx.beginPath();
        ctx.ellipse(0, 165, 36 * (0.9 + 0.1 * profileShrink), 52, 0, 0, Math.PI * 2);
        ctx.fill();

        const neckW = (isMale ? 22 : 17) * (0.85 + 0.15 * profileShrink);
        ctx.fillRect(-neckW, 212, neckW * 2, 48);

        const shoulderW = (isMale ? 114 : 92) * profileShrink;
        const chestW = (isMale ? 96 : 78) * profileShrink;
        const waistW = (isMale ? 78 : 60) * profileShrink;
        const hipW = (isMale ? 88 : 86) * profileShrink;

        if (profileShrink > 0.72) {
            ctx.strokeStyle = skinGrad;
            ctx.lineCap = 'round';
            ctx.lineWidth = isMale ? 30 : 24;
            ctx.beginPath();
            ctx.moveTo(-shoulderW + 8, 282);
            ctx.quadraticCurveTo(-shoulderW - 14, 435, -hipW - 16, 590);
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(shoulderW - 8, 282);
            ctx.quadraticCurveTo(shoulderW + 14, 435, hipW + 16, 590);
            ctx.stroke();
        }

        const legSpread = (isMale ? 44 : 36) * profileShrink;
        ctx.strokeStyle = isMale ? '#CFC6B6' : skinGrad;
        ctx.lineCap = 'round';
        ctx.lineWidth = isMale ? 46 : 38;
        ctx.beginPath();
        ctx.moveTo(-legSpread * 0.85, 632);
        ctx.lineTo(-legSpread * 0.72, 1058);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(legSpread * 0.85, 632);
        ctx.lineTo(legSpread * 0.72, 1058);
        ctx.stroke();

        ctx.fillStyle = clothGrad;
        ctx.beginPath();
        ctx.moveTo(-neckW - 6, 256);
        ctx.quadraticCurveTo(-shoulderW, 264, -shoulderW, 294);
        ctx.bezierCurveTo(-chestW, 375, -waistW, 470, -waistW, 528);
        ctx.bezierCurveTo(-hipW, 575, -hipW, 620, -hipW * 0.92, 654);
        ctx.lineTo(hipW * 0.92, 654);
        ctx.bezierCurveTo(hipW, 620, hipW, 575, waistW, 528);
        ctx.bezierCurveTo(waistW, 470, chestW, 375, shoulderW, 294);
        ctx.quadraticCurveTo(shoulderW, 264, neckW + 6, 256);
        ctx.closePath();
        ctx.fill();

        ctx.restore();
        this._fallbackSilhouetteCache.set(key, c);
        return c;
    }

    /**
     * Resolves best product image URL, mirror flag, variant tintHex, and whether 180° back view
     * is synthesized from a front photo.
     */
    _resolveGarmentAngleSource(product, variant, angleDeg) {
        const angles = product.angles || {};
        const variantImg = variant?.hinhAnh || null;
        const front = angles.front || variantImg || product.hinhAnh || null;
        const quarter = angles.quarter || front;
        const side = angles.side || angles.quarter || front;
        const back = angles.back || front;

        const deg = snapStudioAngle(angleDeg);
        let url = front;
        let mirror = false;
        let isSyntheticBack = false;

        if (deg === 0) {
            url = variantImg || angles.front || product.hinhAnh;
        } else if (deg === 45) {
            url = quarter;
        } else if (deg === 90) {
            url = side;
        } else if (deg === 180) {
            url = back;
            isSyntheticBack = !angles.back || angles.back === front || angles.back === product.hinhAnh;
        } else if (deg === 270) {
            url = side;
            mirror = true;
        } else if (deg === 315) {
            url = quarter;
            mirror = true;
        }

        let tintHex = null;
        const varHex = variant?.maMauHex || null;
        const defaultHex = product.bienThes?.[0]?.maMauHex || null;
        const isDedicatedVariantPhoto = Boolean(variantImg && url === variantImg && variantImg !== product.hinhAnh);

        if (varHex && !isDedicatedVariantPhoto && defaultHex && hexDistance(varHex, defaultHex) > 28) {
            tintHex = varHex;
        }

        return { url, mirror, tintHex, isSyntheticBack };
    }

    /**
     * Smart Offscreen Garment Background Removal + 3px Boundary Color Decontamination (Zero White Halo) +
     * Catalog Model-Worn Photo Auto-Cropper (Zero Second Heads) + Collar Neck-Opening Carve +
     * Synthetic 180° Back Placket Smoother.
     */
    _getMattedGarment(imageUrl, { slotName = 'top', subType = 'tshirt', tintHex = null, isSyntheticBack = false } = {}) {
        if (!imageUrl) return Promise.resolve(null);
        const cacheKey = `${imageUrl}::${slotName}::${subType}::${tintHex || ''}::${isSyntheticBack ? 'b180' : 'std'}`;
        if (this._garmentMatteCache.has(cacheKey)) {
            return this._garmentMatteCache.get(cacheKey);
        }

        if (this._garmentMatteCache.size > 160) {
            const oldestKey = this._garmentMatteCache.keys().next().value;
            this._garmentMatteCache.delete(oldestKey);
        }

        const promise = (async () => {
            const entry = await this._loadImageEntry(imageUrl);
            if (!entry || !entry.img) return null;

            const { img } = entry;
            const natW = img.naturalWidth || img.width || 1;
            const natH = img.naturalHeight || img.height || 1;
            const scale = Math.min(MATTE_MAX_W / natW, MATTE_MAX_H / natH, 1);
            const w = Math.max(12, Math.round(natW * scale));
            const h = Math.max(12, Math.round(natH * scale));

            const work = document.createElement('canvas');
            work.width = w;
            work.height = h;
            const wctx = work.getContext('2d', { willReadFrequently: true });
            wctx.drawImage(img, 0, 0, w, h);

            let imgData;
            try {
                imgData = wctx.getImageData(0, 0, w, h);
            } catch {
                return { canvas: work, trimW: w, trimH: h, avgRgb: { r: 120, g: 120, b: 120 }, isModelCropped: false };
            }

            const data = imgData.data;
            const totalPx = w * h;

            const samplePatch = (px, py) => {
                let r = 0, g = 0, b = 0, a = 0, count = 0;
                for (let dy = 0; dy < 3; dy++) {
                    for (let dx = 0; dx < 3; dx++) {
                        const x = clamp(px + dx, 0, w - 1);
                        const y = clamp(py + dy, 0, h - 1);
                        const idx = (y * w + x) * 4;
                        r += data[idx];
                        g += data[idx + 1];
                        b += data[idx + 2];
                        a += data[idx + 3];
                        count++;
                    }
                }
                return { r: r / count, g: g / count, b: b / count, a: a / count };
            };

            const borderSamples = [
                samplePatch(1, 1),
                samplePatch(w - 4, 1),
                samplePatch(1, Math.floor(h * 0.5)),
                samplePatch(w - 4, Math.floor(h * 0.5)),
                samplePatch(1, h - 4),
                samplePatch(w - 4, h - 4)
            ];

            const avgCornerAlpha = borderSamples.reduce((acc, s) => acc + s.a, 0) / borderSamples.length;
            const alreadyTransparent = avgCornerAlpha < 35;

            const rs = borderSamples.map((s) => s.r).sort((a, b) => a - b);
            const gs = borderSamples.map((s) => s.g).sort((a, b) => a - b);
            const bs = borderSamples.map((s) => s.b).sort((a, b) => a - b);
            const bgR = (rs[2] + rs[3]) * 0.5;
            const bgG = (gs[2] + gs[3]) * 0.5;
            const bgB = (bs[2] + bs[3]) * 0.5;
            const bgLum = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;

            if (!alreadyTransparent) {
                const agreeing = borderSamples.filter(
                    (s) => Math.hypot(s.r - bgR, s.g - bgG, s.b - bgB) < 34
                ).length;
                const bgChroma = Math.max(bgR, bgG, bgB) - Math.min(bgR, bgG, bgB);

                if (agreeing >= 3 && bgLum > 140 && bgChroma < 52) {
                    const colorTol = bgLum > 244 ? 27 : 36;
                    const colorTolSq = colorTol * colorTol;
                    const stepTolSq = bgLum > 244 ? 13 * 13 : 17 * 17;

                    const visited = new Uint8Array(totalPx); // 1 = non-bg checked, 2 = flooded bg
                    const queue = new Int32Array(totalPx);
                    let qHead = 0;
                    let qTail = 0;

                    const trySeed = (x, y) => {
                        const p = y * w + x;
                        if (visited[p]) return;
                        const idx = p * 4;
                        const dr = data[idx] - bgR;
                        const dg = data[idx + 1] - bgG;
                        const db = data[idx + 2] - bgB;
                        if (dr * dr + dg * dg + db * db <= colorTolSq) {
                            visited[p] = 2;
                            queue[qTail++] = p;
                        }
                    };

                    for (let x = 0; x < w; x++) {
                        trySeed(x, 0);
                        trySeed(x, h - 1);
                    }
                    for (let y = 0; y < h; y++) {
                        trySeed(0, y);
                        trySeed(w - 1, y);
                    }

                    let floodedCount = 0;
                    while (qHead < qTail) {
                        const p = queue[qHead++];
                        floodedCount++;
                        const px = p % w;
                        const py = (p - px) / w;
                        const pIdx = p * 4;
                        const pr = data[pIdx];
                        const pg = data[pIdx + 1];
                        const pb = data[pIdx + 2];

                        const checkNeighbor = (np) => {
                            if (visited[np]) return;
                            const nIdx = np * 4;
                            const nr = data[nIdx];
                            const ng = data[nIdx + 1];
                            const nb = data[nIdx + 2];

                            const drBg = nr - bgR;
                            const dgBg = ng - bgG;
                            const dbBg = nb - bgB;
                            if (drBg * drBg + dgBg * dgBg + dbBg * dbBg > colorTolSq) {
                                visited[np] = 1;
                                return;
                            }
                            const sr = nr - pr;
                            const sg = ng - pg;
                            const sb = nb - pb;
                            if (sr * sr + sg * sg + sb * sb <= stepTolSq) {
                                visited[np] = 2;
                                queue[qTail++] = np;
                            }
                        };

                        if (px > 0) checkNeighbor(p - 1);
                        if (px < w - 1) checkNeighbor(p + 1);
                        if (py > 0) checkNeighbor(p - w);
                        if (py < h - 1) checkNeighbor(p + w);
                    }

                    if (floodedCount > 20 && floodedCount < totalPx * 0.968) {
                        // Compute 4-level Manhattan distance field inward from flooded background (0 = bg, 1..3 = edge fringe, 4 = deep interior)
                        const distField = new Uint8Array(totalPx);
                        for (let p = 0; p < totalPx; p++) {
                            distField[p] = visited[p] === 2 ? 0 : 4;
                        }

                        for (let pass = 1; pass <= 3; pass++) {
                            const prev = pass - 1;
                            for (let y = 1; y < h - 1; y++) {
                                const row = y * w;
                                for (let x = 1; x < w - 1; x++) {
                                    const p = row + x;
                                    if (distField[p] !== 4) continue;
                                    if (
                                        distField[p - 1] === prev ||
                                        distField[p + 1] === prev ||
                                        distField[p - w] === prev ||
                                        distField[p + w] === prev ||
                                        distField[p - w - 1] === prev ||
                                        distField[p - w + 1] === prev ||
                                        distField[p + w - 1] === prev ||
                                        distField[p + w + 1] === prev
                                    ) {
                                        distField[p] = pass;
                                    }
                                }
                            }
                        }

                        // Clear flooded background
                        for (let p = 0; p < totalPx; p++) {
                            if (distField[p] === 0) {
                                data[p * 4 + 3] = 0;
                            }
                        }

                        // 3px Boundary Color Decontamination & Alpha Unmixing Pass (eliminates 100% of white/grey halos!)
                        for (let y = 1; y < h - 1; y++) {
                            for (let x = 1; x < w - 1; x++) {
                                const p = y * w + x;
                                const d = distField[p];
                                if (d === 0 || d >= 4) continue;

                                // Sample nearest deep-interior garment pixels (distField >= 4) within 5px radius
                                let inR = 0, inG = 0, inB = 0, inCount = 0;
                                const y0 = Math.max(0, y - 5), y1 = Math.min(h - 1, y + 5);
                                const x0 = Math.max(0, x - 5), x1 = Math.min(w - 1, x + 5);
                                for (let sy = y0; sy <= y1; sy++) {
                                    const sRow = sy * w;
                                    for (let sx = x0; sx <= x1; sx++) {
                                        const sp = sRow + sx;
                                        if (distField[sp] >= 4) {
                                            const sIdx = sp * 4;
                                            inR += data[sIdx];
                                            inG += data[sIdx + 1];
                                            inB += data[sIdx + 2];
                                            inCount++;
                                        }
                                    }
                                }

                                const idx = p * 4;
                                const pr = data[idx];
                                const pg = data[idx + 1];
                                const pb = data[idx + 2];
                                const pLum = 0.299 * pr + 0.587 * pg + 0.114 * pb;

                                if (inCount > 0) {
                                    inR /= inCount;
                                    inG /= inCount;
                                    inB /= inCount;
                                    const inLum = 0.299 * inR + 0.587 * inG + 0.114 * inB;
                                    const contrast = bgLum - inLum;

                                    if (contrast > 22 && pLum > inLum + 6) {
                                        // Linear alpha unmixing between bgLum and interior garment luminance
                                        const rawCov = clamp((bgLum - pLum) / contrast, 0, 1);
                                        if (d === 1 && rawCov < 0.22) {
                                            data[idx + 3] = 0;
                                            continue;
                                        }
                                        const geoCap = d === 1 ? 0.86 : d === 2 ? 0.96 : 1.0;
                                        const finalAlpha = clamp(Math.min(rawCov * 1.08, geoCap), 0, 1);
                                        const decontamMix = d === 1 ? 0.96 : d === 2 ? 0.88 : 0.65;

                                        data[idx] = clamp(Math.round(lerp(pr, inR, decontamMix)), 0, 255);
                                        data[idx + 1] = clamp(Math.round(lerp(pg, inG, decontamMix)), 0, 255);
                                        data[idx + 2] = clamp(Math.round(lerp(pb, inB, decontamMix)), 0, 255);
                                        data[idx + 3] = Math.round(data[idx + 3] * finalAlpha);
                                        continue;
                                    }
                                }

                                // Light/white garment geometric feather fallback
                                const softAlpha = d === 1 ? 0.44 : d === 2 ? 0.82 : 0.96;
                                data[idx + 3] = Math.round(data[idx + 3] * softAlpha);
                            }
                        }
                    }
                }
            }

            // Detect & Auto-Crop Model-Worn Catalog Photos (removes catalog model's head/legs/hands!)
            let isModelCropped = false;
            if (slotName === 'top' || slotName === 'bottom') {
                isModelCropped = this._autoCropModelWornPhoto(data, w, h, slotName, subType);
            }

            wctx.putImageData(imgData, 0, 0);

            // Compute tight non-transparent bounding box + average interior garment RGB
            let minX = w, minY = h, maxX = 0, maxY = 0;
            let opaqueCount = 0;
            let sumR = 0, sumG = 0, sumB = 0, colorSamples = 0;

            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    const idx = (y * w + x) * 4;
                    const a = data[idx + 3];
                    if (a > 36) {
                        if (x < minX) minX = x;
                        if (x > maxX) maxX = x;
                        if (y < minY) minY = y;
                        if (y > maxY) maxY = y;
                        opaqueCount++;
                        if (a > 215 && (x + y) % 3 === 0) {
                            sumR += data[idx];
                            sumG += data[idx + 1];
                            sumB += data[idx + 2];
                            colorSamples++;
                        }
                    }
                }
            }

            if (opaqueCount < 16 || maxX <= minX || maxY <= minY) {
                minX = 0;
                minY = 0;
                maxX = w - 1;
                maxY = h - 1;
            }

            const trimW = Math.max(8, maxX - minX + 1);
            const trimH = Math.max(8, maxY - minY + 1);
            const trimmed = document.createElement('canvas');
            trimmed.width = trimW;
            trimmed.height = trimH;
            const tctx = trimmed.getContext('2d', { willReadFrequently: true });
            tctx.drawImage(work, minX, minY, trimW, trimH, 0, 0, trimW, trimH);

            const trimImgData = tctx.getImageData(0, 0, trimW, trimH);
            const td = trimImgData.data;

            // Optional variant color tint
            if (tintHex) {
                const rgb = parseHexRgb(tintHex);
                if (rgb) {
                    sumR = 0; sumG = 0; sumB = 0; colorSamples = 0;
                    for (let i = 0; i < td.length; i += 4) {
                        const a = td[i + 3];
                        if (a < 10) continue;
                        const lum = (0.299 * td[i] + 0.587 * td[i + 1] + 0.114 * td[i + 2]) / 255;
                        const shade = clamp(lum * 1.12, 0.12, 1.18);
                        const blend = 0.68;
                        td[i] = Math.round(td[i] * (1 - blend) + clamp(rgb.r * shade, 0, 255) * blend);
                        td[i + 1] = Math.round(td[i + 1] * (1 - blend) + clamp(rgb.g * shade, 0, 255) * blend);
                        td[i + 2] = Math.round(td[i + 2] * (1 - blend) + clamp(rgb.b * shade, 0, 255) * blend);
                        if (a > 200 && (i % 16 === 0)) {
                            sumR += td[i]; sumG += td[i + 1]; sumB += td[i + 2]; colorSamples++;
                        }
                    }
                }
            }

            if (slotName === 'top') {
                if (isSyntheticBack) {
                    // 180° Synthetic Back View: smooth over front collar placket/buttons/chest-logo & keep high back nape
                    this._synthesizeCleanGarmentBack(td, trimW, trimH);
                    this._carveCollarNeckOpening(td, trimW, trimH, 0.105, 0.024);
                } else {
                    // Front / Quarter / Side: carve inside back-collar brand-tag opening so real throat skin shows inside collar
                    const isOpenNeck = subType === 'blazer' || subType === 'jacket' || subType === 'polo' || subType === 'shirt';
                    const rxRatio = isOpenNeck ? 0.118 : 0.122;
                    const ryRatio = subType === 'blazer' ? 0.105 : isOpenNeck ? 0.084 : 0.072;
                    this._carveCollarNeckOpening(td, trimW, trimH, rxRatio, ryRatio);
                }
            }

            tctx.putImageData(trimImgData, 0, 0);

            const avgRgb = colorSamples > 0
                ? {
                    r: Math.round(sumR / colorSamples),
                    g: Math.round(sumG / colorSamples),
                    b: Math.round(sumB / colorSamples)
                }
                : { r: 90, g: 90, b: 92 };

            return { canvas: trimmed, trimW, trimH, avgRgb, isModelCropped };
        })();

        this._garmentMatteCache.set(cacheKey, promise);
        return promise;
    }

    /**
     * Detects when a catalog product photo depicts a human model wearing the clothing
     * (narrow head/face column above wider shoulders, or full-body standing figure)
     * and crops cleanly to ONLY the target garment (`top` or `bottom`), erasing heads, legs, and hands.
     */
    _autoCropModelWornPhoto(data, w, h, slotName, subType) {
        // Measure foreground span per row
        let fgMinY = h, fgMaxY = -1;
        const rowMinX = new Int16Array(h).fill(w);
        const rowMaxX = new Int16Array(h).fill(-1);
        const rowCount = new Int16Array(h);

        for (let y = 0; y < h; y++) {
            const rowOff = y * w;
            for (let x = 0; x < w; x++) {
                if (data[(rowOff + x) * 4 + 3] > 60) {
                    if (x < rowMinX[y]) rowMinX[y] = x;
                    if (x > rowMaxX[y]) rowMaxX[y] = x;
                    rowCount[y]++;
                }
            }
            if (rowCount[y] >= 4) {
                if (y < fgMinY) fgMinY = y;
                if (y > fgMaxY) fgMaxY = y;
            }
        }

        const fgH = fgMaxY - fgMinY + 1;
        if (fgH < 40) return false;

        // Find max torso/shoulder width in upper-middle region [14%..62%]
        let upperMaxW = 1;
        const uStart = fgMinY + Math.floor(fgH * 0.14);
        const uEnd = fgMinY + Math.floor(fgH * 0.62);
        for (let y = uStart; y <= uEnd; y++) {
            const span = rowMaxX[y] - rowMinX[y] + 1;
            if (span > upperMaxW) upperMaxW = span;
        }

        // Check top 2%..16% for narrow head/neck column + face/neck skin pixels
        const headCheckStart = fgMinY + Math.max(1, Math.floor(fgH * 0.02));
        const headCheckEnd = fgMinY + Math.max(3, Math.floor(fgH * 0.16));
        let narrowRows = 0;
        let checkedRows = 0;
        let headSkinPx = 0;
        let headTotalPx = 0;

        for (let y = headCheckStart; y <= headCheckEnd; y++) {
            if (rowCount[y] < 3) continue;
            const span = rowMaxX[y] - rowMinX[y] + 1;
            checkedRows++;
            if (span < upperMaxW * 0.45) {
                narrowRows++;
            }
            for (let x = rowMinX[y]; x <= rowMaxX[y]; x++) {
                const idx = (y * w + x) * 4;
                if (data[idx + 3] > 100) {
                    headTotalPx++;
                    if (isLikelySkinRgb(data[idx], data[idx + 1], data[idx + 2])) {
                        headSkinPx++;
                    }
                }
            }
        }

        // Also inspect up to 24% height for chin/neck skin
        const neckEnd = fgMinY + Math.floor(fgH * 0.24);
        for (let y = headCheckEnd + 1; y <= neckEnd; y++) {
            if (rowCount[y] < 3) continue;
            for (let x = rowMinX[y]; x <= rowMaxX[y]; x++) {
                const idx = (y * w + x) * 4;
                if (data[idx + 3] > 100) {
                    headTotalPx++;
                    if (isLikelySkinRgb(data[idx], data[idx + 1], data[idx + 2])) {
                        headSkinPx++;
                    }
                }
            }
        }

        const hasNarrowHead = checkedRows >= 4 && (narrowRows / checkedRows) >= 0.65;
        const skinRatio = headTotalPx > 0 ? headSkinPx / headTotalPx : 0;
        const tallFullBodyAspect = fgH / Math.max(1, upperMaxW) > 1.72;
        const isModelPhoto = hasNarrowHead && (skinRatio > 0.065 || tallFullBodyAspect);

        if (!isModelPhoto) return false;

        // Locate exact shoulder expansion cut line where width crosses 54% of upperMaxW
        let yShoulderCut = fgMinY + Math.floor(fgH * 0.19);
        const searchEnd = fgMinY + Math.floor(fgH * 0.36);
        for (let y = headCheckStart; y <= searchEnd; y++) {
            const span = rowMaxX[y] - rowMinX[y] + 1;
            if (span >= upperMaxW * 0.54) {
                yShoulderCut = y;
                break;
            }
        }

        if (slotName === 'top') {
            // 1. Erase catalog model's head & upper neck above yShoulderCut (with 3px feather)
            for (let y = 0; y < Math.min(h, yShoulderCut + 3); y++) {
                const feather = y < yShoulderCut ? 0 : (y - yShoulderCut + 1) / 4;
                const rowOff = y * w;
                for (let x = 0; x < w; x++) {
                    const aIdx = (rowOff + x) * 4 + 3;
                    data[aIdx] = Math.round(data[aIdx] * feather);
                }
            }

            // 2. If photo includes trousers/legs below top hem, crop bottom cleanly
            const isDress = subType === 'dress';
            const isOuter = subType === 'blazer' || subType === 'jacket' || subType === 'hoodie' || subType === 'sweater';
            const remainingH = fgMaxY - yShoulderCut;
            const maxGarmentH = Math.round(upperMaxW * (isDress ? 1.85 : isOuter ? 1.18 : 1.04));

            if (!isDress && remainingH > maxGarmentH * 1.12) {
                const yHemCut = Math.min(fgMaxY, yShoulderCut + maxGarmentH);
                for (let y = Math.max(0, yHemCut - 3); y < h; y++) {
                    const feather = y > yHemCut ? 0 : (yHemCut - y) / 4;
                    const rowOff = y * w;
                    for (let x = 0; x < w; x++) {
                        const aIdx = (rowOff + x) * 4 + 3;
                        data[aIdx] = Math.round(data[aIdx] * feather);
                    }
                }
            }

            // 3. Measure core garment RGB and fade exposed skin-tone hands/forearms below cuffs
            let gr = 0, gg = 0, gb = 0, gCnt = 0;
            const cy0 = clamp(yShoulderCut + Math.floor(upperMaxW * 0.18), 0, h - 1);
            const cy1 = clamp(yShoulderCut + Math.floor(upperMaxW * 0.62), 0, h - 1);
            const cx0 = Math.floor(w * 0.36), cx1 = Math.ceil(w * 0.64);
            for (let y = cy0; y <= cy1; y += 2) {
                for (let x = cx0; x <= cx1; x += 2) {
                    const idx = (y * w + x) * 4;
                    if (data[idx + 3] > 200) {
                        gr += data[idx]; gg += data[idx + 1]; gb += data[idx + 2]; gCnt++;
                    }
                }
            }
            if (gCnt > 10) {
                gr /= gCnt; gg /= gCnt; gb /= gCnt;
                const garmentIsSkinToned = isLikelySkinRgb(gr, gg, gb);
                if (!garmentIsSkinToned) {
                    const handStartY = clamp(yShoulderCut + Math.floor(upperMaxW * 0.48), 0, h - 1);
                    for (let y = handStartY; y < h; y++) {
                        const span = Math.max(1, rowMaxX[y] - rowMinX[y]);
                        for (let x = rowMinX[y]; x <= rowMaxX[y]; x++) {
                            const relX = (x - rowMinX[y]) / span;
                            // Only inspect outer sleeve cuff zones (left 24% & right 24%) and neck center
                            if (relX > 0.24 && relX < 0.76) continue;
                            const idx = (y * w + x) * 4;
                            if (data[idx + 3] < 20) continue;
                            const r = data[idx], g = data[idx + 1], b = data[idx + 2];
                            if (isLikelySkinRgb(r, g, b) && Math.hypot(r - gr, g - gg, b - gb) > 42) {
                                data[idx + 3] = 0;
                            }
                        }
                    }
                }
            }
            return true;
        }

        if (slotName === 'bottom') {
            // Crop off upper body above waist (~43% of full standing figure) and bottom 8% shoes
            const yWaistCut = fgMinY + Math.floor(fgH * 0.43);
            const yAnkleCut = fgMinY + Math.floor(fgH * 0.91);
            for (let y = 0; y < h; y++) {
                let factor = 1;
                if (y < yWaistCut) factor = 0;
                else if (y < yWaistCut + 4) factor = (y - yWaistCut + 1) / 5;
                else if (y > yAnkleCut) factor = 0;
                else if (y > yAnkleCut - 4) factor = (yAnkleCut - y + 1) / 5;
                if (factor < 1) {
                    const rowOff = y * w;
                    for (let x = 0; x < w; x++) {
                        data[(rowOff + x) * 4 + 3] = Math.round(data[(rowOff + x) * 4 + 3] * factor);
                    }
                }
            }
            return true;
        }

        return false;
    }

    /**
     * Carves a soft semi-elliptical V/scoop collar neck opening at the top center of a trimmed `top`
     * so flat-lay inside collar brand tags disappear and the model's real neck skin shows through.
     */
    _carveCollarNeckOpening(td, trimW, trimH, rxRatio = 0.12, ryRatio = 0.08) {
        // Find actual horizontal center of the top collar row (top 8% of trimmed top)
        let sumX = 0, cntX = 0;
        const topBand = Math.max(2, Math.floor(trimH * 0.08));
        for (let y = 0; y < topBand; y++) {
            for (let x = 0; x < trimW; x++) {
                if (td[(y * trimW + x) * 4 + 3] > 80) {
                    sumX += x;
                    cntX++;
                }
            }
        }
        const cx = cntX > 12 ? sumX / cntX : trimW * 0.5;
        const rx = Math.max(6, trimW * rxRatio);
        const ry = Math.max(5, trimH * ryRatio);
        const maxY = Math.min(trimH, Math.ceil(ry * 1.25));
        const x0 = Math.max(0, Math.floor(cx - rx * 1.25));
        const x1 = Math.min(trimW - 1, Math.ceil(cx + rx * 1.25));

        for (let y = 0; y < maxY; y++) {
            const ny = y / ry;
            for (let x = x0; x <= x1; x++) {
                // Slightly V-tapered ellipse (narrower toward bottom point of V)
                const vTaper = 1 - 0.22 * clamp(ny, 0, 1);
                const nx = (x - cx) / (rx * vTaper);
                const r = Math.hypot(nx, ny);
                if (r < 1.12) {
                    const keep = smoothstep(0.76, 1.12, r);
                    const aIdx = (y * trimW + x) * 4 + 3;
                    td[aIdx] = Math.round(td[aIdx] * keep);
                }
            }
        }
    }

    /**
     * Smooths out front collar buttons, polo plackets, zippers, and central chest graphics
     * when rendering a front-only shirt photo at 180° Back View.
     */
    _synthesizeCleanGarmentBack(td, trimW, trimH) {
        const yEnd = Math.min(trimH - 1, Math.floor(trimH * 0.48));
        const xLeftSample0 = Math.floor(trimW * 0.24);
        const xLeftSample1 = Math.floor(trimW * 0.32);
        const xRightSample0 = Math.floor(trimW * 0.68);
        const xRightSample1 = Math.floor(trimW * 0.76);
        const xFill0 = Math.floor(trimW * 0.33);
        const xFill1 = Math.ceil(trimW * 0.67);

        for (let y = 0; y <= yEnd; y++) {
            let lr = 0, lg = 0, lb = 0, lc = 0;
            for (let x = xLeftSample0; x <= xLeftSample1; x++) {
                const idx = (y * trimW + x) * 4;
                if (td[idx + 3] > 180) {
                    lr += td[idx]; lg += td[idx + 1]; lb += td[idx + 2]; lc++;
                }
            }
            let rr = 0, rg = 0, rb = 0, rc = 0;
            for (let x = xRightSample0; x <= xRightSample1; x++) {
                const idx = (y * trimW + x) * 4;
                if (td[idx + 3] > 180) {
                    rr += td[idx]; rg += td[idx + 1]; rb += td[idx + 2]; rc++;
                }
            }
            if (lc === 0 && rc === 0) continue;
            if (lc > 0) { lr /= lc; lg /= lc; lb /= lc; }
            if (rc > 0) { rr /= rc; rg /= rc; rb /= rc; }
            if (lc === 0) { lr = rr; lg = rg; lb = rb; }
            if (rc === 0) { rr = lr; rg = lg; rb = lb; }

            const vFade = 1 - smoothstep(0.36, 0.48, y / Math.max(1, trimH));
            for (let x = xFill0; x <= xFill1; x++) {
                const idx = (y * trimW + x) * 4;
                const t = (x - xFill0) / Math.max(1, xFill1 - xFill0);
                // Smooth horizontal edge feather into fill band
                const hMask = smoothstep(0.0, 0.18, t) * (1 - smoothstep(0.82, 1.0, t));
                const blend = hMask * vFade * 0.92;
                const targetR = lerp(lr, rr, t);
                const targetG = lerp(lg, rg, t);
                const targetB = lerp(lb, rb, t);

                if (td[idx + 3] > 20) {
                    td[idx] = Math.round(lerp(td[idx], targetR, blend));
                    td[idx + 1] = Math.round(lerp(td[idx + 1], targetG, blend));
                    td[idx + 2] = Math.round(lerp(td[idx + 2], targetB, blend));
                } else if (y < trimH * 0.14 && t > 0.22 && t < 0.78) {
                    // Fill front V-collar dip up to a clean high back-collar nape at 180°
                    const napeAlpha = Math.round(255 * smoothstep(0.02, 0.06, y / trimH) * hMask);
                    if (napeAlpha > td[idx + 3]) {
                        td[idx] = Math.round(targetR);
                        td[idx + 1] = Math.round(targetG);
                        td[idx + 2] = Math.round(targetB);
                        td[idx + 3] = napeAlpha;
                    }
                }
            }
        }
    }

    /**
     * Neutralizes bright white base t-shirt sleeves/collar/hem or bright white base sneakers on the
     * underlying studio model before drawing new dark/colored garments so base clothing never peeks out.
     */
    _neutralizeBaseModelClothing(ctx, anchors, silBundle, topMatted, hasShoes) {
        if (this.isUserPhoto) return;

        // 1. Neutralize base white t-shirt / camisole when `top` is equipped
        if (topMatted) {
            if (silBundle && silBundle.upperNeutralizeCanvas) {
                // Only erase outer white t-shirt sleeve wings on Male (Female wears a sleeveless beige camisole, so her bare arms stay 100% intact!)
                if (this.gender === 'male') {
                    ctx.save();
                    ctx.globalAlpha = 0.92;
                    ctx.drawImage(silBundle.upperNeutralizeCanvas, 0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
                    ctx.restore();
                }

                // Re-anchor inner torso core toward the new top's average fabric shade so zero white/cream shines through collar/hem
                const cx = ((anchors.shoulderLeftX + anchors.shoulderRightX) * 0.5) * LOGICAL_WIDTH;
                const coreW = Math.max(40, (anchors.shoulderRightX - anchors.shoulderLeftX) * 0.68 * LOGICAL_WIDTH);
                const topY = (anchors.collarY + 0.010) * LOGICAL_HEIGHT;
                const botY = (anchors.waistY - 0.008) * LOGICAL_HEIGHT;
                const { r, g, b } = topMatted.avgRgb || { r: 80, g: 80, b: 80 };

                ctx.save();
                ctx.beginPath();
                ctx.ellipse(cx, (topY + botY) * 0.5, coreW * 0.5, Math.max(24, (botY - topY) * 0.46), 0, 0, Math.PI * 2);
                ctx.clip();
                ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.52)`;
                ctx.fillRect(cx - coreW, topY, coreW * 2, botY - topY);
                ctx.restore();
            } else if (this.gender === 'male') {
                // Procedural sleeve-cap neutralizer fallback if _sil.png is absent
                const shL = anchors.shoulderLeftX * LOGICAL_WIDTH;
                const shR = anchors.shoulderRightX * LOGICAL_WIDTH;
                const y0 = (anchors.shoulderY - 0.005) * LOGICAL_HEIGHT;
                const y1 = (anchors.shoulderY + 0.118) * LOGICAL_HEIGHT;
                ctx.save();
                ctx.fillStyle = 'rgba(243, 239, 232, 0.86)';
                ctx.beginPath();
                ctx.ellipse(shL - 8, (y0 + y1) * 0.5, 22, (y1 - y0) * 0.52, 0.14, 0, Math.PI * 2);
                ctx.ellipse(shR + 8, (y0 + y1) * 0.5, 22, (y1 - y0) * 0.52, -0.14, 0, Math.PI * 2);
                ctx.fill();
                ctx.restore();
            }
        }

        // 2. Softly mute bright white base sneakers on Male model when replacement shoes are equipped
        if (hasShoes && this.gender === 'male') {
            const ankleY = (anchors.ankleY ?? 0.838) * LOGICAL_HEIGHT;
            const feetY = (anchors.feetBottomY ?? 0.904) * LOGICAL_HEIGHT;
            const lx = (anchors.leftFootX ?? 0.41) * LOGICAL_WIDTH;
            const rx = (anchors.rightFootX ?? 0.59) * LOGICAL_WIDTH;
            const footH = Math.max(24, feetY - ankleY);

            ctx.save();
            ctx.fillStyle = 'rgba(239, 235, 227, 0.84)';
            ctx.beginPath();
            ctx.ellipse(lx, ankleY + footH * 0.58, 36, footH * 0.52, 0, 0, Math.PI * 2);
            ctx.ellipse(rx, ankleY + footH * 0.58, 36, footH * 0.52, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }
    }

    /**
     * Piecewise 2D Strip-Mesh Draping Helper: draws `srcCanvas` across `numSlices` horizontal anatomical bands
     * with per-row center, width taper, shoulder slope arch, and 3D cylindrical hem curve.
     */
    _drawAnatomicalSlicedGarment(ctx, srcCanvas, trimW, trimH, rowSamplerFn, mirror = false, numSlices = 22) {
        const cols = 8;
        const inflate = 0.52;

        for (let j = 0; j < numSlices; j++) {
            const t0 = j / numSlices;
            const t1 = (j + 1) / numSlices;
            const r0 = rowSamplerFn(t0);
            const r1 = rowSamplerFn(t1);

            const sy0 = t0 * trimH;
            const sy1 = t1 * trimH;

            for (let i = 0; i < cols; i++) {
                const u0 = i / cols;
                const u1 = (i + 1) / cols;

                const su0 = mirror ? (1 - u0) * trimW : u0 * trimW;
                const su1 = mirror ? (1 - u1) * trimW : u1 * trimW;

                // Parabolic arch/sag profile across u in [0..1]: center = 1, edges = 0
                const centerBell0 = 1 - Math.pow(2 * u0 - 1, 2);
                const centerBell1 = 1 - Math.pow(2 * u1 - 1, 2);
                const edgeSlope0 = 1 - centerBell0;
                const edgeSlope1 = 1 - centerBell1;

                const x00 = r0.cx + (u0 - 0.5) * r0.width;
                const x10 = r0.cx + (u1 - 0.5) * r0.width;
                const x01 = r1.cx + (u0 - 0.5) * r1.width;
                const x11 = r1.cx + (u1 - 0.5) * r1.width;

                const y00 = r0.y + edgeSlope0 * r0.shoulderDrop + centerBell0 * r0.centerSag;
                const y10 = r0.y + edgeSlope1 * r0.shoulderDrop + centerBell1 * r0.centerSag;
                const y01 = r1.y + edgeSlope0 * r1.shoulderDrop + centerBell0 * r1.centerSag;
                const y11 = r1.y + edgeSlope1 * r1.shoulderDrop + centerBell1 * r1.centerSag;

                this._drawAffineTri(ctx, srcCanvas, su0, sy0, su1, sy0, su0, sy1, x00, y00, x10, y10, x01, y01, inflate);
                this._drawAffineTri(ctx, srcCanvas, su1, sy0, su1, sy1, su0, sy1, x10, y10, x11, y11, x01, y01, inflate);
            }
        }
    }

    _drawAffineTri(ctx, img, sx0, sy0, sx1, sy1, sx2, sy2, dx0, dy0, dx1, dy1, dx2, dy2, inflate = 0.5) {
        const denom = sx0 * (sy1 - sy2) - sy0 * (sx1 - sx2) + (sx1 * sy2 - sx2 * sy1);
        if (Math.abs(denom) < 1e-5) return;

        const inv = 1 / denom;
        const a = (dx0 * (sy1 - sy2) + dx1 * (sy2 - sy0) + dx2 * (sy0 - sy1)) * inv;
        const b = (dy0 * (sy1 - sy2) + dy1 * (sy2 - sy0) + dy2 * (sy0 - sy1)) * inv;
        const c = (dx0 * (sx2 - sx1) + dx1 * (sx0 - sx2) + dx2 * (sx1 - sx0)) * inv;
        const d = (dy0 * (sx2 - sx1) + dy1 * (sx0 - sx2) + dy2 * (sx1 - sx0)) * inv;
        const e = (dx0 * (sx1 * sy2 - sx2 * sy1) + dx1 * (sx2 * sy0 - sx0 * sy2) + dx2 * (sx0 * sy1 - sx1 * sy0)) * inv;
        const f = (dy0 * (sx1 * sy2 - sx2 * sy1) + dy1 * (sx2 * sy0 - sx0 * sy2) + dy2 * (sx0 * sy1 - sx1 * sy0)) * inv;

        const cx = (dx0 + dx1 + dx2) / 3;
        const cy = (dy0 + dy1 + dy2) / 3;

        let vx0 = dx0 - cx, vy0 = dy0 - cy;
        const l0 = Math.hypot(vx0, vy0) || 1;
        vx0 = dx0 + (vx0 / l0) * inflate;
        vy0 = dy0 + (vy0 / l0) * inflate;

        let vx1 = dx1 - cx, vy1 = dy1 - cy;
        const l1 = Math.hypot(vx1, vy1) || 1;
        vx1 = dx1 + (vx1 / l1) * inflate;
        vy1 = dy1 + (vy1 / l1) * inflate;

        let vx2 = dx2 - cx, vy2 = dy2 - cy;
        const l2 = Math.hypot(vx2, vy2) || 1;
        vx2 = dx2 + (vx2 / l2) * inflate;
        vy2 = dy2 + (vy2 / l2) * inflate;

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(vx0, vy0);
        ctx.lineTo(vx1, vy1);
        ctx.lineTo(vx2, vy2);
        ctx.closePath();
        ctx.clip();
        ctx.transform(a, b, c, d, e, f);
        ctx.drawImage(img, 0, 0);
        ctx.restore();
    }

    /**
     * Applies 3D Studio Volume & Fold Shading (`_sil.png` B-channel or procedural cylindrical torso gradient)
     * strictly inside the non-transparent pixels of `layerCanvas`, then composites onto `targetCtx`
     * with a realistic body-clipped contact shadow (zero shadow cast onto studio back wall!).
     */
    _apply3DShadingAndCompositeLayer(targetCtx, layerCanvas, silBundle, bounds, { clipProfile = false, looseProfile = false } = {}) {
        const lctx = this._slotLayerCtx;

        // 1. Optional side-profile silhouette envelope clipping (prevents flat front garments from jutting into air at 90°/270°)
        if (clipProfile && silBundle) {
            const env = looseProfile ? silBundle.profileLooseEnvelope : silBundle.profileTightEnvelope;
            if (env) {
                lctx.save();
                lctx.globalCompositeOperation = 'destination-in';
                lctx.drawImage(env, 0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
                lctx.restore();
            }
        }

        // 2. 3D Studio Volume & Fold Shading Transfer inside opaque garment pixels (`source-atop`)
        lctx.save();
        lctx.globalCompositeOperation = 'source-atop';

        if (silBundle && silBundle.shadingMulCanvas) {
            lctx.save();
            lctx.globalCompositeOperation = 'multiply';
            lctx.globalAlpha = 0.76;
            lctx.drawImage(silBundle.shadingMulCanvas, 0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
            lctx.restore();

            // Subtle specular chest/shoulder/thigh sheen so jet-black fabric exhibits 3D volume
            lctx.save();
            lctx.globalCompositeOperation = 'screen';
            lctx.globalAlpha = 0.55;
            lctx.drawImage(silBundle.shadingHiCanvas, 0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
            lctx.restore();
        }

        // Procedural cylindrical ribcage/limb volume shading & under-collar depth (enhances both studio & user photos)
        if (bounds && bounds.w > 10 && bounds.h > 10) {
            const cylGrad = lctx.createLinearGradient(bounds.x, bounds.y, bounds.x + bounds.w, bounds.y);
            cylGrad.addColorStop(0.00, 'rgba(18, 16, 14, 0.20)');
            cylGrad.addColorStop(0.18, 'rgba(18, 16, 14, 0.04)');
            cylGrad.addColorStop(0.46, 'rgba(255, 252, 246, 0.05)');
            cylGrad.addColorStop(0.82, 'rgba(18, 16, 14, 0.05)');
            cylGrad.addColorStop(1.00, 'rgba(18, 16, 14, 0.22)');
            lctx.fillStyle = cylGrad;
            lctx.fillRect(bounds.x, bounds.y, bounds.w, bounds.h);
        }

        lctx.restore();

        // 3. Body-clipped tight contact shadow (casts subtle hem/sleeve contact shadow onto skin/trousers, ZERO shadow onto studio wall!)
        if (silBundle && silBundle.personCanvas) {
            const sctx = this._shadowScratchCtx;
            sctx.clearRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
            sctx.save();
            sctx.shadowColor = 'rgba(15, 13, 11, 0.26)';
            sctx.shadowBlur = 5;
            sctx.shadowOffsetY = 2.5;
            sctx.drawImage(layerCanvas, 0, 0);
            sctx.restore();

            // Keep ONLY the shadow pixels that fall onto the human body silhouette!
            sctx.save();
            sctx.globalCompositeOperation = 'destination-in';
            sctx.drawImage(silBundle.personCanvas, 0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
            sctx.restore();

            targetCtx.drawImage(this._shadowScratchCanvas, 0, 0);
            targetCtx.drawImage(layerCanvas, 0, 0);
        } else {
            targetCtx.save();
            targetCtx.shadowColor = 'rgba(17, 17, 17, 0.14)';
            targetCtx.shadowBlur = 4;
            targetCtx.shadowOffsetY = 2;
            targetCtx.drawImage(layerCanvas, 0, 0);
            targetCtx.restore();
        }
    }

    /**
     * Draws an individual matted garment layer onto the 800x1200 logical composite canvas
     * with measured landmarks, anatomical slice draping, and 3D lighting integration.
     */
    _drawGarmentSlotLayer(targetCtx, slotName, slotEntry, matted, mirror, angleDeg, anchors, silBundle) {
        if (!matted || !matted.canvas) return;

        const { canvas: src, trimW, trimH } = matted;
        const { product } = slotEntry;
        const subType = inferSubType(product, slotName);
        const isMale = this.gender === 'male';
        const deg = this.isUserPhoto ? 0 : snapStudioAngle(angleDeg);
        const isSideProfile = deg === 90 || deg === 270;
        const isQuarterTurn = deg === 45 || deg === 315;
        const aspect = trimW / Math.max(1, trimH);

        const shCenterX = ((anchors.shoulderLeftX + anchors.shoulderRightX) * 0.5) * LOGICAL_WIDTH;
        const waistCenterX = ((anchors.waistLeftX + anchors.waistRightX) * 0.5) * LOGICAL_WIDTH;
        const shSpanPx = Math.max(60, (anchors.shoulderRightX - anchors.shoulderLeftX) * LOGICAL_WIDTH);
        const waistSpanPx = Math.max(52, (anchors.waistRightX - anchors.waistLeftX) * LOGICAL_WIDTH);

        // =====================================================================
        // 1. SHOES (Individually paired on leftFootX & rightFootX, or profile fit)
        // =====================================================================
        if (slotName === 'shoes') {
            const feetBottomY = (anchors.feetBottomY ?? 0.903) * LOGICAL_HEIGHT;
            const ankleY = (anchors.ankleY ?? 0.835) * LOGICAL_HEIGHT;
            const maxH = subType === 'boots'
                ? (feetBottomY - ankleY) * 1.95
                : subType === 'heels'
                    ? (feetBottomY - ankleY) * 1.32
                    : (feetBottomY - ankleY) * 1.18;

            const leftFootX = (anchors.leftFootX ?? (isMale ? 0.41 : 0.456)) * LOGICAL_WIDTH;
            const rightFootX = (anchors.rightFootX ?? (isMale ? 0.59 : 0.554)) * LOGICAL_WIDTH;
            const footSpan = Math.abs(rightFootX - leftFootX);

            const drawShoe = (dx, dy, dw, dh, flipX = false, alpha = 1) => {
                targetCtx.save();
                targetCtx.globalAlpha = alpha;
                targetCtx.shadowColor = 'rgba(18, 15, 12, 0.24)';
                targetCtx.shadowBlur = 6;
                targetCtx.shadowOffsetY = 2.5;
                if (flipX) {
                    targetCtx.translate(dx + dw * 0.5, dy + dh * 0.5);
                    targetCtx.scale(-1, 1);
                    targetCtx.drawImage(src, -dw * 0.5, -dh * 0.5, dw, dh);
                } else {
                    targetCtx.drawImage(src, dx, dy, dw, dh);
                }
                targetCtx.restore();
            };

            // Detect single side/3-4 shoe packshot vs already-paired two-shoe packshot
            const isSingleShoePhoto = aspect > 1.78 || subType === 'boots' && aspect > 1.25;

            if (isSideProfile) {
                const maxW = (isMale ? 0.205 : 0.175) * LOGICAL_WIDTH;
                const scale = Math.min(maxW / trimW, maxH / trimH);
                const dw = trimW * scale;
                const dh = trimH * scale;
                const cx = (leftFootX + rightFootX) * 0.5;
                // Subtle back foot offset behind front foot for 3D depth
                drawShoe(cx - dw * 0.5 - (deg === 90 ? 5 : -5), feetBottomY - dh - 4, dw * 0.96, dh * 0.96, deg === 270, 0.88);
                drawShoe(cx - dw * 0.5, feetBottomY - dh, dw, dh, deg === 270, 1);
            } else if (isSingleShoePhoto) {
                const singleMaxW = clamp(footSpan * 0.82, 74, isMale ? 116 : 96);
                const scale = Math.min(singleMaxW / trimW, maxH / trimH);
                const dw = trimW * scale;
                const dh = trimH * scale;

                if (deg === 45) {
                    drawShoe(leftFootX - dw * 0.5, feetBottomY - dh - 4, dw * 0.94, dh * 0.94, false, 0.95);
                    drawShoe(rightFootX - dw * 0.5, feetBottomY - dh, dw, dh, false, 1);
                } else if (deg === 315) {
                    drawShoe(rightFootX - dw * 0.5, feetBottomY - dh - 4, dw * 0.94, dh * 0.94, true, 0.95);
                    drawShoe(leftFootX - dw * 0.5, feetBottomY - dh, dw, dh, true, 1);
                } else {
                    // 0° front / 180° back: foreshorten slightly horizontally (0.86x) and mirror for symmetric left/right pair
                    const frontW = dw * 0.86;
                    drawShoe(leftFootX - frontW * 0.5, feetBottomY - dh, frontW, dh, true, 1);
                    drawShoe(rightFootX - frontW * 0.5, feetBottomY - dh, frontW, dh, false, 1);
                }
            } else {
                // Already a 2-shoe pair photo: anchor cleanly spanning leftFootX..rightFootX
                const pairMaxW = Math.max(footSpan + (isMale ? 92 : 76), 175);
                const scale = Math.min(pairMaxW / trimW, (maxH * 1.18) / trimH);
                const dw = trimW * scale;
                const dh = trimH * scale;
                const cx = (leftFootX + rightFootX) * 0.5;
                drawShoe(cx - dw * 0.5, feetBottomY - dh, dw, dh, mirror, 1);
            }
            return;
        }

        // =====================================================================
        // 2. BOTTOM (Pants / Jeans / Shorts / Skirt with Waist-to-Ankle Draping)
        // =====================================================================
        if (slotName === 'bottom') {
            const lctx = this._slotLayerCtx;
            lctx.clearRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

            const isShort = subType === 'shorts';
            const isSkirt = subType === 'skirt';
            const waistTopY = ((anchors.waistY ?? (isMale ? 0.504 : 0.406)) - 0.010) * LOGICAL_HEIGHT;
            const hemBottomY = (isShort ? 0.595 : isSkirt ? 0.635 : ((anchors.ankleY ?? 0.835) + 0.016)) * LOGICAL_HEIGHT;
            const footCenterX = (((anchors.leftFootX ?? 0.43) + (anchors.rightFootX ?? 0.57)) * 0.5) * LOGICAL_WIDTH;

            const hipWidthPx = waistSpanPx * (isSkirt ? 1.32 : 1.16);
            const ankleSpanPx = Math.abs(((anchors.rightFootX ?? 0.57) - (anchors.leftFootX ?? 0.43)) * LOGICAL_WIDTH) + (isMale ? 84 : 72);
            const naturalW = (hemBottomY - waistTopY) * aspect * (isSideProfile ? 0.68 : isQuarterTurn ? 0.90 : 1.0);
            const maxHipW = clamp(naturalW, hipWidthPx * 0.96, hipWidthPx * (isSkirt ? 1.45 : 1.26));

            this._drawAnatomicalSlicedGarment(
                lctx,
                src,
                trimW,
                trimH,
                (t) => {
                    const y = lerp(waistTopY, hemBottomY, t);
                    const cx = lerp(waistCenterX, footCenterX, smoothstep(0.15, 0.95, t));
                    const hipBell = Math.sin(clamp(t / 0.35, 0, 1) * Math.PI * 0.5);
                    const legTaper = isSkirt
                        ? lerp(waistSpanPx * 1.04, maxHipW * 1.12, smoothstep(0, 1, t))
                        : t < 0.26
                            ? lerp(waistSpanPx * 1.05, maxHipW, hipBell)
                            : lerp(maxHipW, isSideProfile ? maxHipW * 0.86 : Math.max(ankleSpanPx, maxHipW * 0.88), (t - 0.26) / 0.74);
                    return {
                        y,
                        cx,
                        width: legTaper,
                        shoulderDrop: 0,
                        centerSag: 3.5 * (1 - t * 0.4)
                    };
                },
                mirror,
                20
            );

            const bounds = {
                x: waistCenterX - maxHipW * 0.6,
                y: waistTopY,
                w: maxHipW * 1.2,
                h: hemBottomY - waistTopY
            };
            this._apply3DShadingAndCompositeLayer(targetCtx, this._slotLayerCanvas, silBundle, bounds, {
                clipProfile: isSideProfile,
                looseProfile: isSkirt
            });
            return;
        }

        // =====================================================================
        // 3. TOP (Polo / Shirt / Tee / Blazer / Jacket / Hoodie / Dress)
        // =====================================================================
        if (slotName === 'top') {
            const lctx = this._slotLayerCtx;
            lctx.clearRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

            const isDress = subType === 'dress';
            const isOuterwear = subType === 'blazer' || subType === 'jacket' || subType === 'hoodie' || subType === 'sweater';

            // Collar wings sit right at collarY - 0.008 (strictly below chinY!), while carved center neck dips below collarY
            const collarTopY = Math.max(
                ((anchors.chinY ?? 0.20) + 0.006) * LOGICAL_HEIGHT,
                ((anchors.collarY ?? (isMale ? 0.224 : 0.216)) - 0.008) * LOGICAL_HEIGHT
            );

            const baseWaistY = (anchors.waistY ?? (isMale ? 0.506 : 0.406)) * LOGICAL_HEIGHT;
            const baseHipY = (anchors.hipY ?? (isMale ? 0.545 : 0.495)) * LOGICAL_HEIGHT;
            const hemBottomY = isDress
                ? ((anchors.kneeY ?? 0.70) + 0.02) * LOGICAL_HEIGHT
                : isOuterwear
                    ? baseHipY + (isMale ? 26 : 34)
                    : Math.max(baseWaistY + (isMale ? 14 : 42), baseHipY - (isMale ? 14 : 18));

            // Adapt sleeve width ratio smoothly to the garment's real cut (sleeveless vs short-sleeve vs wide outerwear)
            const sleeveSpread = isSideProfile
                ? (isOuterwear ? 1.16 : 1.08)
                : clamp(aspect * (isOuterwear ? 1.34 : 1.24), isMale ? 1.14 : 1.05, isOuterwear ? 1.46 : 1.36);

            const topShoulderW = shSpanPx * sleeveSpread;
            const hemTargetW = isDress
                ? topShoulderW * 1.08
                : Math.max(waistSpanPx * (isOuterwear ? 1.26 : 1.16), topShoulderW * (isOuterwear ? 0.94 : 0.87));

            const shoulderSlopePx = isSideProfile ? 2 : (isMale ? 6.5 : 5.5);

            this._drawAnatomicalSlicedGarment(
                lctx,
                src,
                trimW,
                trimH,
                (t) => {
                    const y = lerp(collarTopY, hemBottomY, t);
                    const cx = lerp(shCenterX, waistCenterX, smoothstep(0.1, 0.9, t));
                    // Upper 35% holds full shoulder/sleeve span, then tapers smoothly into torso/waist
                    const taperT = smoothstep(0.34, 0.96, t);
                    const width = lerp(topShoulderW, hemTargetW, taperT);
                    // Natural trapezius/deltoid shoulder drop near top + 3D cylindrical forward hem curve near bottom
                    const shoulderDrop = shoulderSlopePx * (1 - smoothstep(0.0, 0.36, t));
                    const centerSag = 5.0 * smoothstep(0.20, 0.95, t);
                    return { y, cx, width, shoulderDrop, centerSag };
                },
                mirror,
                24
            );

            const bounds = {
                x: shCenterX - topShoulderW * 0.54,
                y: collarTopY,
                w: topShoulderW * 1.08,
                h: hemBottomY - collarTopY + 8
            };
            this._apply3DShadingAndCompositeLayer(targetCtx, this._slotLayerCanvas, silBundle, bounds, {
                clipProfile: isSideProfile,
                looseProfile: isOuterwear || isDress
            });
            return;
        }

        // =====================================================================
        // 4. ACCESSORY (Bag / Hat / Glasses / Belt / Scarf / Editorial Inset)
        // =====================================================================
        if (slotName === 'accessory') {
            const drawAcc = (dx, dy, dw, dh, flipX = false) => {
                targetCtx.save();
                targetCtx.shadowColor = 'rgba(17, 17, 17, 0.20)';
                targetCtx.shadowBlur = 8;
                targetCtx.shadowOffsetY = 3;
                if (flipX) {
                    targetCtx.translate(dx + dw * 0.5, dy + dh * 0.5);
                    targetCtx.scale(-1, 1);
                    targetCtx.drawImage(src, -dw * 0.5, -dh * 0.5, dw, dh);
                } else {
                    targetCtx.drawImage(src, dx, dy, dw, dh);
                }
                targetCtx.restore();
            };

            if (subType === 'bag') {
                const handX = (deg === 270 || deg === 315)
                    ? (anchors.shoulderLeftX - 0.03) * LOGICAL_WIDTH
                    : (anchors.shoulderRightX + 0.03) * LOGICAL_WIDTH;
                const bagTopY = ((anchors.waistY ?? 0.46) + 0.02) * LOGICAL_HEIGHT;
                const maxW = 0.19 * LOGICAL_WIDTH;
                const maxH = 0.185 * LOGICAL_HEIGHT;
                const scale = Math.min(maxW / trimW, maxH / trimH);
                const dw = trimW * scale;
                const dh = trimH * scale;
                drawAcc(handX - dw * 0.5, bagTopY, dw, dh, mirror);
            } else if (subType === 'hat') {
                const crownY = (anchors.headTopY ?? 0.08) * LOGICAL_HEIGHT;
                const maxW = 0.165 * LOGICAL_WIDTH;
                const maxH = 0.088 * LOGICAL_HEIGHT;
                const scale = Math.min(maxW / trimW, maxH / trimH);
                const dw = trimW * scale;
                const dh = trimH * scale;
                drawAcc(shCenterX - dw * 0.5, crownY - dh * 0.45, dw, dh, mirror);
            } else if (subType === 'glasses') {
                if (deg === 180) return;
                const eyeY = lerp(anchors.headTopY ?? 0.08, anchors.chinY ?? 0.20, 0.52) * LOGICAL_HEIGHT;
                const maxW = (isSideProfile ? 0.065 : 0.096) * LOGICAL_WIDTH;
                const maxH = 0.036 * LOGICAL_HEIGHT;
                const scale = Math.min(maxW / trimW, maxH / trimH);
                const dw = trimW * scale;
                const dh = trimH * scale;
                const eyeShiftX = deg === 90 ? 22 : deg === 270 ? -22 : deg === 45 ? 9 : deg === 315 ? -9 : 0;
                drawAcc(shCenterX + eyeShiftX - dw * 0.5, eyeY - dh * 0.5, dw, dh, mirror);
            } else if (subType === 'belt' && aspect >= 1.75) {
                const waistY = (anchors.waistY ?? (isMale ? 0.505 : 0.406)) * LOGICAL_HEIGHT;
                const dw = waistSpanPx * 1.06;
                const dh = clamp(dw / aspect, 14, 36);
                drawAcc(waistCenterX - dw * 0.5, waistY - dh * 0.45, dw, dh, mirror);
            } else if (subType === 'scarf') {
                const collarY = (anchors.collarY ?? 0.22) * LOGICAL_HEIGHT;
                const maxW = shSpanPx * 0.72;
                const maxH = 0.14 * LOGICAL_HEIGHT;
                const scale = Math.min(maxW / trimW, maxH / trimH);
                const dw = trimW * scale;
                const dh = trimH * scale;
                drawAcc(shCenterX - dw * 0.5, collarY - 8, dw, dh, mirror);
            } else {
                this._drawAccessoryInsetCard(targetCtx, src, trimW, trimH, product.tenSanPham || 'Phụ kiện');
            }
        }
    }

    _drawAccessoryInsetCard(ctx, src, trimW, trimH, title) {
        const cardW = 132;
        const cardH = 148;
        const cardX = 618;
        const cardY = 824;

        ctx.save();
        ctx.shadowColor = 'rgba(17, 17, 17, 0.12)';
        ctx.shadowBlur = 16;
        ctx.shadowOffsetY = 5;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.90)';
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(cardX, cardY, cardW, cardH, 10) : ctx.rect(cardX, cardY, cardW, cardH);
        ctx.fill();
        ctx.restore();

        ctx.save();
        ctx.strokeStyle = 'rgba(17, 17, 17, 0.12)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(cardX, cardY, cardW, cardH, 10) : ctx.rect(cardX, cardY, cardW, cardH);
        ctx.stroke();

        const pad = 16;
        const availW = cardW - pad * 2;
        const availH = cardH - 42;
        const scale = Math.min(availW / trimW, availH / trimH);
        const dw = trimW * scale;
        const dh = trimH * scale;
        ctx.drawImage(src, cardX + (cardW - dw) * 0.5, cardY + 12 + (availH - dh) * 0.5, dw, dh);

        ctx.fillStyle = 'rgba(17, 17, 17, 0.58)';
        ctx.font = '600 9.5px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        const shortLabel = title.length > 18 ? `${title.slice(0, 17)}…` : title;
        ctx.fillText(shortLabel, cardX + cardW * 0.5, cardY + cardH - 9);
        ctx.restore();
    }

    _getCurrentCacheKey() {
        const personKey = this.isUserPhoto
            ? `user_${this._userPhotoHash || 'photo'}`
            : `studio_${this.gender}`;
        const deg = this.isUserPhoto ? 0 : snapStudioAngle(this.angleDeg);
        const outfitKey = buildOutfitCacheKey(this.slots);
        return `${personKey}::${deg}::${outfitKey}`;
    }

    /**
     * Rebuilds the 800x1200 offscreen composite source buffer:
     * Base Model -> Base Clothing Neutralization -> Shoes -> Bottom -> Top ->
     * Foreground Head/Chin/Hair/Neck Occlusion (`_fg.webp`) -> Accessory -> BodyMorphRenderer!
     */
    async _rebuildCompositeAndRender() {
        if (this._destroyed) return;
        const token = ++this._compositeToken;

        const deg = this.isUserPhoto ? 0 : snapStudioAngle(this.angleDeg);
        this._syncRendererAnchors();

        const cacheKey = this._getCurrentCacheKey();
        const cachedGemini = hasEquippedGarment(this.slots)
            ? this._geminiResultCache.get(cacheKey)
            : null;

        // 1. Cached Gemini AI photorealistic image takes priority when present
        if (cachedGemini && cachedGemini.img) {
            this._compositeCtx.clearRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
            const img = cachedGemini.img;
            const iw = img.naturalWidth || img.width || LOGICAL_WIDTH;
            const ih = img.naturalHeight || img.height || LOGICAL_HEIGHT;
            const fit = Math.min(LOGICAL_WIDTH / iw, LOGICAL_HEIGHT / ih);
            const dw = iw * fit;
            const dh = ih * fit;
            this._compositeCtx.fillStyle = '#F4F1EB';
            this._compositeCtx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
            this._compositeCtx.drawImage(img, (LOGICAL_WIDTH - dw) * 0.5, (LOGICAL_HEIGHT - dh) * 0.5, dw, dh);
            this._compositeHasOpaqueBg = true;
            this.renderMode = 'gemini-ai';
            this._renderCurrentCompositeSync();
            return;
        }

        // 2. Multi-Angle 2.5D Worn-Garment Compositor
        this.renderMode = 'compositor-25d';
        const anchors = this._getMeasuredAnchors(this.gender, deg);

        let baseImg = null;
        let baseOpaque = false;
        let fgImg = null;
        let silBundle = null;

        if (this.isUserPhoto && this._userPhotoCanvas) {
            baseImg = this._userPhotoCanvas;
            baseOpaque = true;
        } else {
            const genderMap = this._manifest[this.gender] || {};
            const modelUrl = genderMap[String(deg)] || `/images/studio-models/${this.gender}_${deg}.webp`;
            const { fg: fgUrl } = this._resolveMaskUrls(this.gender, deg);

            const [loadedBase, loadedFg, loadedSil] = await Promise.all([
                this._loadImageEntry(modelUrl),
                hasEquippedGarment(this.slots) ? this._loadImageEntry(fgUrl) : Promise.resolve(null),
                hasEquippedGarment(this.slots) ? this._getSilhouetteBundle(this.gender, deg) : Promise.resolve(null)
            ]);

            if (this._destroyed || token !== this._compositeToken) return;

            if (loadedBase && loadedBase.img) {
                baseImg = loadedBase.img;
                baseOpaque = loadedBase.opaque;
            } else {
                baseImg = this._getEditorialMannequinFallback(this.gender, deg);
                baseOpaque = false;
            }
            fgImg = loadedFg?.img || null;
            silBundle = loadedSil || null;
        }

        // Prepare matted garments in parallel
        const layerJobs = SLOT_ORDER.map(async (slotName) => {
            const slotEntry = this.slots[slotName];
            if (!slotEntry || !slotEntry.product) return null;
            const subType = inferSubType(slotEntry.product, slotName);
            const { url, mirror, tintHex, isSyntheticBack } = this._resolveGarmentAngleSource(
                slotEntry.product,
                slotEntry.variant,
                deg
            );
            if (!url) return null;
            const matted = await this._getMattedGarment(url, {
                slotName,
                subType,
                tintHex,
                isSyntheticBack
            });
            return matted ? { slotName, slotEntry, subType, matted, mirror } : null;
        });

        const resolvedLayers = await Promise.all(layerJobs);
        if (this._destroyed || token !== this._compositeToken) return;

        const layerMap = {};
        for (const item of resolvedLayers) {
            if (item) layerMap[item.slotName] = item;
        }

        const cctx = this._compositeCtx;
        cctx.clearRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
        cctx.imageSmoothingEnabled = true;
        cctx.imageSmoothingQuality = 'high';

        // Step A: Draw Studio Base Model (or User Photo)
        if (baseImg) {
            const bw = baseImg.naturalWidth || baseImg.width || LOGICAL_WIDTH;
            const bh = baseImg.naturalHeight || baseImg.height || LOGICAL_HEIGHT;
            const fit = Math.min(LOGICAL_WIDTH / bw, LOGICAL_HEIGHT / bh);
            const dw = bw * fit;
            const dh = bh * fit;
            cctx.drawImage(baseImg, (LOGICAL_WIDTH - dw) * 0.5, (LOGICAL_HEIGHT - dh) * 0.5, dw, dh);
        }

        // Step B: Neutralize bright white base tee sleeves / base white sneakers before dressing
        this._neutralizeBaseModelClothing(
            cctx,
            anchors,
            silBundle,
            layerMap.top?.matted || null,
            Boolean(layerMap.shoes)
        );

        // Step C: Draw Shoes -> Bottom -> Top
        for (const slotName of ['shoes', 'bottom', 'top']) {
            const layer = layerMap[slotName];
            if (!layer) continue;
            this._drawGarmentSlotLayer(
                cctx,
                layer.slotName,
                layer.slotEntry,
                layer.matted,
                layer.mirror,
                deg,
                anchors,
                silBundle
            );
        }

        // Step D: Draw Foreground Head, Chin, Hair & Upper Throat V-Zone (`_fg.webp`) ON TOP of `top`
        // so the model's real jawline, chin, bob hair, and throat sit naturally in front of the shirt collar!
        if (fgImg && layerMap.top) {
            cctx.save();
            cctx.shadowColor = 'rgba(16, 13, 10, 0.24)';
            cctx.shadowBlur = 3.5;
            cctx.shadowOffsetY = 2.5;
            cctx.drawImage(fgImg, 0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
            cctx.restore();
        }

        // Step E: Draw Accessory on top (hats/glasses sit cleanly over head; bags/belts sit over outfit)
        if (layerMap.accessory) {
            const acc = layerMap.accessory;
            this._drawGarmentSlotLayer(
                cctx,
                acc.slotName,
                acc.slotEntry,
                acc.matted,
                acc.mirror,
                deg,
                anchors,
                silBundle
            );
        }

        this._compositeHasOpaqueBg = baseOpaque;
        this._renderCurrentCompositeSync();
    }

    _renderCurrentCompositeSync() {
        if (this._destroyed) return;
        this.renderer.renderFrame({
            compositeSourceCanvasOrImg: this._compositeCanvas,
            body: this.body,
            angleDeg: this.isUserPhoto ? 0 : this.angleDeg,
            showRuler: this.showRuler,
            isUserPhoto: this.isUserPhoto,
            hasOpaqueBackground: this._compositeHasOpaqueBg
        });
    }

    _scheduleMorphFrame() {
        if (this._rafPending || this._destroyed) return;
        this._rafPending = true;
        requestAnimationFrame(() => {
            this._rafPending = false;
            this._renderCurrentCompositeSync();
        });
    }

    // =========================================================================
    // MAISON EDIT Laser Scan-Line Wipe & Trying Status Pill
    // =========================================================================

    _setupScanOverlayDom() {
        if (!this.scanOverlayEl) return;

        const el = this.scanOverlayEl;
        el.style.pointerEvents = 'none';
        el.style.overflow = 'hidden';

        for (const existingChild of Array.from(el.children)) {
            existingChild.style.display = 'none';
        }

        this._wipePrevCanvas = document.createElement('canvas');
        this._wipePrevCanvas.className = 's25d-wipe-prev-canvas';
        Object.assign(this._wipePrevCanvas.style, {
            position: 'absolute',
            inset: '0',
            width: '100%',
            height: '100%',
            display: 'none',
            pointerEvents: 'none'
        });

        this._laserBeamEl = document.createElement('div');
        this._laserBeamEl.className = 's25d-laser-scan-beam';
        Object.assign(this._laserBeamEl.style, {
            position: 'absolute',
            left: '0',
            right: '0',
            top: '0%',
            height: '2.5px',
            background: '#FFFFFF',
            boxShadow: '0 0 18px 4px rgba(255, 255, 255, 0.96), 0 -10px 26px 2px rgba(255, 255, 255, 0.42)',
            transform: 'translateY(-50%)',
            opacity: '0',
            display: 'none',
            pointerEvents: 'none',
            zIndex: '3'
        });

        el.appendChild(this._wipePrevCanvas);
        el.appendChild(this._laserBeamEl);
    }

    _captureSnapshotForWipe() {
        if (!this.scanOverlayEl || !this._wipePrevCanvas) return false;
        const srcW = this.canvasEl.width;
        const srcH = this.canvasEl.height;
        if (srcW < 4 || srcH < 4) return false;

        if (this.canvasEl.getBoundingClientRect && this.scanOverlayEl.getBoundingClientRect) {
            const cRect = this.canvasEl.getBoundingClientRect();
            const oRect = this.scanOverlayEl.getBoundingClientRect();
            if (cRect.width > 4 && cRect.height > 4 && oRect.width > 4 && oRect.height > 4) {
                this._wipePrevCanvas.style.inset = 'auto';
                this._wipePrevCanvas.style.left = `${(cRect.left - oRect.left).toFixed(2)}px`;
                this._wipePrevCanvas.style.top = `${(cRect.top - oRect.top).toFixed(2)}px`;
                this._wipePrevCanvas.style.width = `${cRect.width.toFixed(2)}px`;
                this._wipePrevCanvas.style.height = `${cRect.height.toFixed(2)}px`;
            }
        }

        this._wipePrevCanvas.width = srcW;
        this._wipePrevCanvas.height = srcH;
        const ctx = this._wipePrevCanvas.getContext('2d');
        ctx.drawImage(this.canvasEl, 0, 0);
        return true;
    }

    _showStatusPill(text, autoHideMs = 0) {
        if (!this.statusPillEl) return;
        if (this._pillHideTimer) {
            clearTimeout(this._pillHideTimer);
            this._pillHideTimer = null;
        }

        const pill = this.statusPillEl;
        const textNode = pill.querySelector('[data-pill-text], .s25d-pill-text');
        if (textNode) {
            textNode.textContent = text;
        } else {
            pill.textContent = text;
        }

        pill.hidden = false;
        pill.classList.add('is-visible', 'active', 'show');
        pill.style.opacity = '1';
        pill.style.visibility = 'visible';

        if (autoHideMs > 0) {
            this._pillHideTimer = setTimeout(() => {
                this._hideStatusPill();
            }, autoHideMs);
        }
    }

    _hideStatusPill() {
        if (!this.statusPillEl) return;
        const pill = this.statusPillEl;
        pill.classList.remove('is-visible', 'active', 'show');
        pill.style.opacity = '';
        pill.style.visibility = '';
    }

    _playLaserScanWipe(pillMessage = null, durationMs = 560) {
        if (pillMessage) {
            this._showStatusPill(pillMessage, durationMs + 420);
        }

        if (!this.scanOverlayEl || !this._wipePrevCanvas || !this._laserBeamEl) {
            return Promise.resolve();
        }

        const animId = ++this._scanAnimId;
        const overlay = this.scanOverlayEl;
        const prevCanvas = this._wipePrevCanvas;
        const beam = this._laserBeamEl;

        overlay.classList.remove('is-ui-sweeping');
        overlay.classList.add('is-scanning', 'is-active', 'active');
        overlay.style.animation = 'none';
        overlay.style.clipPath = 'none';
        overlay.style.opacity = '1';
        prevCanvas.style.display = 'block';
        prevCanvas.style.clipPath = 'inset(0% 0 0 0)';
        beam.style.display = 'block';
        beam.style.opacity = '1';
        beam.style.top = '0%';

        return new Promise((resolve) => {
            const start = performance.now();
            const step = (now) => {
                if (this._destroyed || animId !== this._scanAnimId) {
                    resolve();
                    return;
                }
                const rawT = clamp((now - start) / durationMs, 0, 1);
                const eased = rawT < 0.5
                    ? 4 * rawT * rawT * rawT
                    : 1 - Math.pow(-2 * rawT + 2, 3) / 2;
                const pct = (eased * 100).toFixed(2);

                prevCanvas.style.clipPath = `inset(${pct}% 0 0 0)`;
                beam.style.top = `${pct}%`;
                beam.style.opacity = rawT > 0.88 ? String(((1 - rawT) / 0.12).toFixed(2)) : '1';

                if (rawT < 1) {
                    requestAnimationFrame(step);
                } else {
                    prevCanvas.style.display = 'none';
                    prevCanvas.style.clipPath = '';
                    beam.style.display = 'none';
                    beam.style.opacity = '0';
                    overlay.style.opacity = '';
                    overlay.style.animation = '';
                    overlay.style.clipPath = '';
                    overlay.classList.remove('is-scanning', 'is-active', 'active');
                    resolve();
                }
            };
            requestAnimationFrame(step);
        });
    }

    // =========================================================================
    // Public Outfit & Gemini AI Methods
    // =========================================================================

    async applyOutfit(slots = {}, options = {}) {
        const prevSlots = cloneSlots(this.slots);
        const incoming = options.merge
            ? { ...prevSlots, ...slots }
            : slots;
        const nextSlots = cloneSlots(incoming);

        const prevKey = buildOutfitCacheKey(prevSlots);
        const nextKey = buildOutfitCacheKey(nextSlots);

        if (!options.skipUndo && prevKey !== nextKey) {
            this.undoStack.push(prevSlots);
            if (this.undoStack.length > MAX_UNDO_STACK) {
                this.undoStack.shift();
            }
        }

        const autoLabel = detectChangedItemLabel(prevSlots, nextSlots);
        const itemName = options.itemLabel || autoLabel;
        const pillText = itemName
            ? (itemName.startsWith('Đang ') ? itemName : `Đang thử: ${itemName}`)
            : (hasEquippedGarment(nextSlots) ? 'Đang cập nhật bộ phối' : 'Đã đặt lại trang phục');

        const hasSnapshot = !options.skipScan && this._captureSnapshotForWipe();
        this.slots = nextSlots;
        this._emitStateChange();

        await this._rebuildCompositeAndRender();

        if (hasSnapshot) {
            this._playLaserScanWipe(pillText, 540);
        } else if (itemName && !options.skipScan) {
            this._showStatusPill(pillText, 900);
        }

        const shouldUseGemini = Boolean(
            (options.useGeminiAi ?? (this.useGeminiAi || this.isUserPhoto)) &&
            hasEquippedGarment(this.slots)
        );

        if (shouldUseGemini) {
            const cacheKey = this._getCurrentCacheKey();
            if (!this._geminiResultCache.has(cacheKey) || options.forceGemini) {
                // Launch Gemini synthesis non-blockingly so UI controls stay 0ms responsive while 2.5D drape is already visible!
                void this._runGeminiTryOn({ itemName, showLoadingPill: false });
            } else {
                this._emitGeminiStatus({
                    status: 'success',
                    busy: false,
                    mode: 'gemini-ai',
                    cached: true,
                    resultImageUrl: this._geminiResultCache.get(cacheKey)?.url || null
                });
            }
        } else {
            this._abortInFlightGemini();
            this._emitStateChange();
        }

        return this.getState();
    }

    async setSlot(slotName, product, variant = null, options = {}) {
        if (!['top', 'bottom', 'shoes', 'accessory'].includes(slotName)) {
            return this.getState();
        }
        const entry = product ? { product, variant } : null;
        return this.applyOutfit({ [slotName]: entry }, { ...options, merge: true });
    }

    async removeSlot(slotName, options = {}) {
        return this.setSlot(slotName, null, null, {
            itemLabel: 'Đã gỡ món đồ',
            ...options
        });
    }

    async clearSlot(slotName, options = {}) {
        return this.removeSlot(slotName, options);
    }

    async undo() {
        if (this.undoStack.length === 0) return this.getState();
        const previous = this.undoStack.pop();
        return this.applyOutfit(previous, {
            skipUndo: true,
            itemLabel: 'Đang hoàn tác bộ phối'
        });
    }

    async resetOutfit(options = {}) {
        return this.applyOutfit(
            { top: null, bottom: null, shoes: null, accessory: null },
            { itemLabel: 'Đang về mặc định', ...options }
        );
    }

    async reset(options = {}) {
        return this.resetOutfit(options);
    }

    setUseGeminiAi(enabled, { triggerNow = false } = {}) {
        this.useGeminiAi = Boolean(enabled);
        this._emitStateChange();
        if (this.useGeminiAi && triggerNow && hasEquippedGarment(this.slots)) {
            void this._runGeminiTryOn({ showLoadingPill: false });
        } else if (!this.useGeminiAi) {
            this._abortInFlightGemini();
            this._rebuildCompositeAndRender();
        }
        return this.useGeminiAi;
    }

    async requestGeminiSynthesis(options = {}) {
        if (!hasEquippedGarment(this.slots)) {
            this._showStatusPill('Hãy chọn ít nhất 1 sản phẩm để tạo ảnh Gemini AI', 1800);
            return this.getState();
        }
        await this._runGeminiTryOn({
            force: Boolean(options.force),
            itemName: options.itemName,
            showLoadingPill: true
        });
        return this.getState();
    }

    async synthesizeWithGemini(options = {}) {
        return this.requestGeminiSynthesis(options);
    }

    _abortInFlightGemini() {
        if (this._geminiAbortController) {
            this._geminiAbortController.abort();
            this._geminiAbortController = null;
        }
        if (this.geminiBusy) {
            this.geminiBusy = false;
            this._emitStateChange();
        }
    }

    async _runGeminiTryOn({ force = false, itemName = null, showLoadingPill = false } = {}) {
        if (this._destroyed || !hasEquippedGarment(this.slots)) return;

        const targetCacheKey = this._getCurrentCacheKey();
        if (!force && this._geminiResultCache.has(targetCacheKey)) {
            await this._rebuildCompositeAndRender();
            return;
        }

        this._abortInFlightGemini();
        const controller = new AbortController();
        this._geminiAbortController = controller;
        this.geminiBusy = true;
        this.fallbackReason = null;

        this._emitGeminiStatus({
            status: 'loading',
            busy: true,
            mode: this.renderMode,
            message: this.isUserPhoto
                ? 'Gemini AI đang mặc thử lên ảnh của bạn...'
                : 'Gemini AI đang dệt ảnh thật...'
        });
        this._emitStateChange();

        if (showLoadingPill) {
            this._showStatusPill(
                this.isUserPhoto
                    ? 'Gemini AI đang thử đồ trên ảnh của bạn...'
                    : `Gemini AI đang tạo ảnh thật${itemName ? `: ${itemName}` : '...'}`,
                2600
            );
        }

        const deg = this.isUserPhoto ? 0 : snapStudioAngle(this.angleDeg);
        const payload = {
            gender: this.gender,
            angleDeg: deg,
            heightCm: Math.round(this.body.heightCm),
            weightKg: Math.round(this.body.weightKg),
            chestCm: this.body.chestCm ? Math.round(this.body.chestCm) : null,
            waistCm: this.body.waistCm ? Math.round(this.body.waistCm) : null,
            hipCm: this.body.hipCm ? Math.round(this.body.hipCm) : null,
            userPhotoBase64: this.isUserPhoto ? this._userPhotoBase64 : null,
            useGeminiAi: true,
            topProductId: this.slots.top?.product?.maSanPham ?? null,
            topVariantId: this.slots.top?.variant?.maBienThe ?? null,
            bottomProductId: this.slots.bottom?.product?.maSanPham ?? null,
            bottomVariantId: this.slots.bottom?.variant?.maBienThe ?? null,
            shoesProductId: this.slots.shoes?.product?.maSanPham ?? null,
            shoesVariantId: this.slots.shoes?.variant?.maBienThe ?? null,
            accessoryProductId: this.slots.accessory?.product?.maSanPham ?? null,
            accessoryVariantId: this.slots.accessory?.variant?.maBienThe ?? null
        };

        try {
            const resp = await fetch('/api/studio25d/try-on', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json'
                },
                body: JSON.stringify(payload),
                signal: controller.signal
            });

            if (controller.signal.aborted || this._destroyed) return;

            const data = resp.ok ? await resp.json() : null;
            if (controller.signal.aborted || this._destroyed) return;

            const mode = data?.mode ?? data?.Mode ?? 'compositor-25d';
            const resultUrl = data?.resultImageUrl ?? data?.ResultImageUrl ?? data?.imageUrl ?? null;
            const cached = Boolean(data?.cached ?? data?.Cached);
            const fallbackReason = data?.fallbackReason ?? data?.FallbackReason ?? (!resp.ok ? `HTTP ${resp.status}` : null);

            if (resultUrl && (mode === 'gemini-ai' || resultUrl.length > 4)) {
                const loaded = await this._loadImageEntry(resultUrl);
                if (controller.signal.aborted || this._destroyed) return;

                if (loaded && loaded.img) {
                    this._geminiResultCache.set(targetCacheKey, {
                        img: loaded.img,
                        url: resultUrl,
                        cached
                    });

                    this.geminiBusy = false;
                    this.fallbackReason = null;

                    if (this._getCurrentCacheKey() === targetCacheKey) {
                        const hasSnap = this._captureSnapshotForWipe();
                        await this._rebuildCompositeAndRender();
                        if (hasSnap) {
                            this._playLaserScanWipe('Gemini AI · Ảnh thật hoàn tất', 560);
                        }
                    }

                    this._emitGeminiStatus({
                        status: 'success',
                        busy: false,
                        mode: 'gemini-ai',
                        cached,
                        resultImageUrl: resultUrl
                    });
                    this._emitStateChange();
                    return;
                }
            }

            this.geminiBusy = false;
            this.renderMode = 'compositor-25d';
            this.fallbackReason = fallbackReason || 'Đang hiển thị bản dựng 2.5D Đa góc tức thì.';

            this._emitGeminiStatus({
                status: 'fallback',
                busy: false,
                mode: 'compositor-25d',
                reason: this.fallbackReason,
                fallbackReason: this.fallbackReason
            });
            this._emitStateChange();
        } catch (err) {
            if (err && err.name === 'AbortError') return;
            this.geminiBusy = false;
            this.renderMode = 'compositor-25d';
            this.fallbackReason = 'Đang dùng chế độ 2.5D Đa góc tức thì.';

            this._emitGeminiStatus({
                status: 'error',
                busy: false,
                mode: 'compositor-25d',
                reason: this.fallbackReason,
                fallbackReason: this.fallbackReason
            });
            this._emitStateChange();
        } finally {
            if (this._geminiAbortController === controller) {
                this._geminiAbortController = null;
            }
        }
    }

    // =========================================================================
    // Live Body Morphing, Gender & User Photo Stage
    // =========================================================================

    setBody(partialBody = {}) {
        if (!partialBody || typeof partialBody !== 'object') return this.getBody();

        const nextGender = partialBody.gender !== undefined || partialBody.gioiTinh !== undefined
            ? normalizeGenderKey(partialBody.gender ?? partialBody.gioiTinh)
            : this.gender;

        const genderChanged = nextGender !== this.gender;
        this.gender = nextGender;

        const merged = {
            gender: this.gender,
            heightCm: partialBody.heightCm ?? partialBody.chieuCaoCm ?? this.body.heightCm,
            weightKg: partialBody.weightKg ?? partialBody.canNangKg ?? this.body.weightKg,
            chestCm: partialBody.chestCm !== undefined || partialBody.vongNgucCm !== undefined
                ? (partialBody.chestCm ?? partialBody.vongNgucCm)
                : this.body.chestCm,
            waistCm: partialBody.waistCm !== undefined || partialBody.vongEoCm !== undefined
                ? (partialBody.waistCm ?? partialBody.vongEoCm)
                : this.body.waistCm,
            hipCm: partialBody.hipCm !== undefined || partialBody.vongHongCm !== undefined
                ? (partialBody.hipCm ?? partialBody.vongHongCm)
                : this.body.hipCm
        };

        this.body = normalizeBodyMetrics(merged, this.gender);

        if (genderChanged && !this.isUserPhoto) {
            this._preloadGenderAngles(this.gender);
            this._rebuildCompositeAndRender();
        } else {
            this._scheduleMorphFrame();
        }

        this._emitStateChange();
        return this.getBody();
    }

    updateBody(partialBody = {}) {
        return this.setBody(partialBody);
    }

    getBody() {
        const ref = BODY_BASELINES[this.gender];
        return {
            gender: this.gender,
            heightCm: Math.round(this.body.heightCm),
            weightKg: Math.round(this.body.weightKg * 10) / 10,
            chestCm: this.body.chestCm ?? ref.chestCm,
            waistCm: this.body.waistCm ?? ref.waistCm,
            hipCm: this.body.hipCm ?? ref.hipCm,
            bmi: this.body.bmi
        };
    }

    async setGender(rawGender, { clearUserPhoto = false, resetToBaseline = false } = {}) {
        const nextGender = normalizeGenderKey(rawGender);
        const changed = nextGender !== this.gender;
        this.gender = nextGender;

        if (clearUserPhoto && this.isUserPhoto) {
            this.isUserPhoto = false;
            this._userPhotoCanvas = null;
            this._userPhotoBase64 = null;
            this._userPhotoHash = null;
        }

        if (resetToBaseline) {
            const ref = BODY_BASELINES[this.gender];
            this.body = normalizeBodyMetrics({
                gender: this.gender,
                heightCm: ref.heightCm,
                weightKg: ref.weightKg,
                chestCm: ref.chestCm,
                waistCm: ref.waistCm,
                hipCm: ref.hipCm
            }, this.gender);
        } else {
            this.body = normalizeBodyMetrics({ ...this.body, gender: this.gender }, this.gender);
        }

        if (changed || clearUserPhoto) {
            this._preloadGenderAngles(this.gender);
            const hasSnap = this._captureSnapshotForWipe();
            await this._rebuildCompositeAndRender();
            if (hasSnap) {
                this._playLaserScanWipe(
                    `Người mẫu ${this.gender === 'male' ? 'Nam' : 'Nữ'}`,
                    460
                );
            }
            if (this.useGeminiAi && hasEquippedGarment(this.slots)) {
                void this._runGeminiTryOn({ showLoadingPill: false });
            }
        } else {
            this._scheduleMorphFrame();
        }

        this._emitStateChange();
        return this.gender;
    }

    async setUserPhoto(fileOrDataUrl, options = {}) {
        if (!fileOrDataUrl) return this.getState();

        this.stopAutoSpin();
        const sourceDrawable = await this._decodeUserPhotoSource(fileOrDataUrl);
        if (!sourceDrawable || this._destroyed) return this.getState();

        const sw = sourceDrawable.naturalWidth || sourceDrawable.videoWidth || sourceDrawable.width || LOGICAL_WIDTH;
        const sh = sourceDrawable.naturalHeight || sourceDrawable.videoHeight || sourceDrawable.height || LOGICAL_HEIGHT;

        const stagePhoto = document.createElement('canvas');
        stagePhoto.width = LOGICAL_WIDTH;
        stagePhoto.height = LOGICAL_HEIGHT;
        const sctx = stagePhoto.getContext('2d');

        sctx.fillStyle = '#F4F0E8';
        sctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
        sctx.imageSmoothingEnabled = true;
        sctx.imageSmoothingQuality = 'high';

        const scale = Math.min(LOGICAL_WIDTH / sw, LOGICAL_HEIGHT / sh);
        const dw = sw * scale;
        const dh = sh * scale;
        const dx = (LOGICAL_WIDTH - dw) * 0.5;
        const dy = (LOGICAL_HEIGHT - dh) * 0.5;
        sctx.drawImage(sourceDrawable, dx, dy, dw, dh);

        if (typeof sourceDrawable.close === 'function') {
            try { sourceDrawable.close(); } catch { /* ImageBitmap cleanup */ }
        }

        const jpegDataUrl = stagePhoto.toDataURL('image/jpeg', 0.88);

        const hasSnap = this._captureSnapshotForWipe();
        this._userPhotoCanvas = stagePhoto;
        this._userPhotoBase64 = jpegDataUrl;
        this._userPhotoHash = quickHash(jpegDataUrl);
        this.isUserPhoto = true;

        if (this.angleDeg !== 0) {
            this.angleDeg = 0;
            if (this.onAngleChange) this.onAngleChange(0);
        }

        await this._rebuildCompositeAndRender();
        if (hasSnap) {
            this._playLaserScanWipe('Đã tải ảnh của bạn lên sân khấu', 520);
        }

        this._emitStateChange();

        if (options.autoSynthesize !== false && hasEquippedGarment(this.slots)) {
            void this._runGeminiTryOn({ force: false, showLoadingPill: false });
        }

        return this.getState();
    }

    async _decodeUserPhotoSource(input) {
        if (typeof HTMLCanvasElement !== 'undefined' && input instanceof HTMLCanvasElement) {
            return input;
        }
        if (typeof HTMLImageElement !== 'undefined' && input instanceof HTMLImageElement) {
            if (input.complete && input.naturalWidth > 0) return input;
        }
        if (typeof Blob !== 'undefined' && input instanceof Blob) {
            if (typeof createImageBitmap === 'function') {
                try {
                    return await createImageBitmap(input, { imageOrientation: 'from-image' });
                } catch {
                    // Fallback to FileReader
                }
            }
            const dataUrl = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result || ''));
                reader.onerror = () => reject(reader.error);
                reader.readAsDataURL(input);
            });
            return this._decodeImageString(dataUrl);
        }
        if (typeof input === 'string' && input.trim().length > 0) {
            return this._decodeImageString(input.trim());
        }
        return null;
    }

    _decodeImageString(src) {
        return new Promise((resolve) => {
            const img = new Image();
            if (/^https?:\/\//i.test(src)) {
                img.crossOrigin = 'anonymous';
            }
            img.onload = () => resolve(img);
            img.onerror = () => resolve(null);
            img.src = src;
        });
    }

    async clearUserPhoto() {
        if (!this.isUserPhoto) return this.getState();

        this._abortInFlightGemini();
        const hasSnap = this._captureSnapshotForWipe();

        this.isUserPhoto = false;
        this._userPhotoCanvas = null;
        this._userPhotoBase64 = null;
        this._userPhotoHash = null;

        await this._rebuildCompositeAndRender();
        if (hasSnap) {
            this._playLaserScanWipe('Đã quay lại Người mẫu đa góc 360°', 460);
        }

        this._emitStateChange();
        if (this.useGeminiAi && hasEquippedGarment(this.slots)) {
            void this._runGeminiTryOn({ showLoadingPill: false });
        }
        return this.getState();
    }

    // =========================================================================
    // 6-Angle 360° Turntable Controls & Pointer Drag/Swipe
    // =========================================================================

    setAngle(deg, { fromAutoSpin = false } = {}) {
        if (this.isUserPhoto) {
            if (this.angleDeg !== 0) {
                this.angleDeg = 0;
                if (this.onAngleChange) this.onAngleChange(0);
            }
            return 0;
        }

        if (!fromAutoSpin && this.isAutoSpinning) {
            this.stopAutoSpin();
        }

        const snapped = snapStudioAngle(deg);
        if (snapped === this.angleDeg) return this.angleDeg;

        this.angleDeg = snapped;
        if (this.onAngleChange) {
            this.onAngleChange(this.angleDeg);
        }
        this._emitStateChange();

        this._rebuildCompositeAndRender();

        if (this._angleGeminiDebounce) {
            clearTimeout(this._angleGeminiDebounce);
            this._angleGeminiDebounce = null;
        }
        if (this.useGeminiAi && !fromAutoSpin && hasEquippedGarment(this.slots)) {
            const cacheKey = this._getCurrentCacheKey();
            if (!this._geminiResultCache.has(cacheKey)) {
                this._angleGeminiDebounce = setTimeout(() => {
                    if (!this._destroyed && this.useGeminiAi && !this.isAutoSpinning) {
                        void this._runGeminiTryOn({ showLoadingPill: false });
                    }
                }, 420);
            }
        }

        return this.angleDeg;
    }

    stepAngle(deltaSteps = 1) {
        if (this.isUserPhoto) return 0;
        const stepInt = Math.trunc(Number(deltaSteps) || 0);
        if (stepInt === 0) return this.angleDeg;

        const currentIdx = Math.max(0, STUDIO_ANGLES.indexOf(snapStudioAngle(this.angleDeg)));
        const len = STUDIO_ANGLES.length;
        const nextIdx = (((currentIdx + stepInt) % len) + len) % len;
        return this.setAngle(STUDIO_ANGLES[nextIdx]);
    }

    getAngle() {
        return this.isUserPhoto ? 0 : this.angleDeg;
    }

    startAutoSpin(intervalMs = 1100) {
        if (this.isUserPhoto) return false;
        this.stopAutoSpin();
        const period = clamp(Number(intervalMs) || 1100, 350, 5000);
        this._autoSpinTimer = setInterval(() => {
            if (this._destroyed || this.isUserPhoto) {
                this.stopAutoSpin();
                return;
            }
            const idx = Math.max(0, STUDIO_ANGLES.indexOf(snapStudioAngle(this.angleDeg)));
            const nextDeg = STUDIO_ANGLES[(idx + 1) % STUDIO_ANGLES.length];
            this.setAngle(nextDeg, { fromAutoSpin: true });
        }, period);
        this._emitStateChange();
        return true;
    }

    stopAutoSpin() {
        if (this._autoSpinTimer !== null) {
            clearInterval(this._autoSpinTimer);
            this._autoSpinTimer = null;
            this._emitStateChange();
        }
        return false;
    }

    toggleAutoSpin(intervalMs = 1100) {
        if (this.isAutoSpinning) {
            return this.stopAutoSpin();
        }
        return this.startAutoSpin(intervalMs);
    }

    setShowRuler(visible) {
        this.showRuler = Boolean(visible);
        this._scheduleMorphFrame();
        this._emitStateChange();
        return this.showRuler;
    }

    toggleRuler() {
        return this.setShowRuler(!this.showRuler);
    }

    exportDataUrl(type = 'image/png', quality = 0.95) {
        this._renderCurrentCompositeSync();
        return this.renderer.exportDataUrl(type, quality);
    }

    downloadSnapshot(filename = 'maison-studio-25d.png') {
        const dataUrl = this.exportDataUrl('image/png');
        const link = document.createElement('a');
        link.href = dataUrl;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        return dataUrl;
    }

    getSlots() {
        return cloneSlots(this.slots);
    }

    getState() {
        return {
            gender: this.gender,
            angleDeg: this.getAngle(),
            body: this.getBody(),
            slots: this.getSlots(),
            isUserPhoto: this.isUserPhoto,
            showRuler: this.showRuler,
            isAutoSpinning: this.isAutoSpinning,
            useGeminiAi: this.useGeminiAi,
            renderMode: this.renderMode,
            geminiBusy: this.geminiBusy,
            canUndo: this.canUndo,
            fallbackReason: this.fallbackReason
        };
    }

    resize() {
        if (this._destroyed) return;
        this.renderer.syncCanvasSize();
        this._renderCurrentCompositeSync();
    }

    _bindStageInteractions() {
        const el = this.stageEl;
        if (!el) return;

        let activePointerId = null;
        let anchorX = 0;

        const isInteractiveChild = (target) => {
            if (!target || typeof target.closest !== 'function') return false;
            return Boolean(
                target.closest('button, a, input, select, textarea, label, [role="button"], [data-no-drag], [data-no-spin]')
            );
        };

        this._onPointerDown = (e) => {
            if (this.isUserPhoto) return;
            if (e.button !== undefined && e.button !== 0) return;
            if (isInteractiveChild(e.target)) return;

            activePointerId = e.pointerId;
            anchorX = e.clientX;
            this.stopAutoSpin();
            el.style.cursor = 'grabbing';
            if (typeof el.setPointerCapture === 'function') {
                try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
            }
        };

        this._onPointerMove = (e) => {
            if (activePointerId === null || e.pointerId !== activePointerId) return;
            if (this.isUserPhoto) return;

            const dx = e.clientX - anchorX;
            if (Math.abs(dx) >= DRAG_PX_PER_STEP) {
                const steps = Math.trunc(dx / DRAG_PX_PER_STEP);
                anchorX += steps * DRAG_PX_PER_STEP;
                this.stepAngle(steps);
            }
        };

        this._onPointerUp = (e) => {
            if (activePointerId === null || (e.pointerId !== undefined && e.pointerId !== activePointerId)) {
                return;
            }
            if (typeof el.releasePointerCapture === 'function' && activePointerId !== null) {
                try { el.releasePointerCapture(activePointerId); } catch { /* ignore */ }
            }
            activePointerId = null;
            el.style.cursor = '';
        };

        el.addEventListener('pointerdown', this._onPointerDown);
        el.addEventListener('pointermove', this._onPointerMove);
        el.addEventListener('pointerup', this._onPointerUp);
        el.addEventListener('pointercancel', this._onPointerUp);
    }

    _setupResizeObserver() {
        if (typeof ResizeObserver !== 'undefined') {
            this._resizeObserver = new ResizeObserver(() => {
                if (!this._destroyed) {
                    this.resize();
                }
            });
            this._resizeObserver.observe(this.canvasEl);
            if (this.stageEl && this.stageEl !== this.canvasEl) {
                this._resizeObserver.observe(this.stageEl);
            }
        } else if (typeof window !== 'undefined') {
            this._onWindowResize = () => this.resize();
            window.addEventListener('resize', this._onWindowResize);
        }
    }

    _emitStateChange() {
        if (this.onStateChange && !this._destroyed) {
            this.onStateChange(this.getState());
        }
    }

    _emitGeminiStatus(payload) {
        if (this.onGeminiStatus && !this._destroyed) {
            this.onGeminiStatus(payload);
        }
    }

    destroy() {
        if (this._destroyed) return;
        this._destroyed = true;

        this.stopAutoSpin();
        this._abortInFlightGemini();

        if (this._angleGeminiDebounce) {
            clearTimeout(this._angleGeminiDebounce);
            this._angleGeminiDebounce = null;
        }
        if (this._pillHideTimer) {
            clearTimeout(this._pillHideTimer);
            this._pillHideTimer = null;
        }
        if (this._resizeObserver) {
            this._resizeObserver.disconnect();
            this._resizeObserver = null;
        }
        if (this._onWindowResize && typeof window !== 'undefined') {
            window.removeEventListener('resize', this._onWindowResize);
            this._onWindowResize = null;
        }
        if (this.stageEl) {
            this.stageEl.removeEventListener('pointerdown', this._onPointerDown);
            this.stageEl.removeEventListener('pointermove', this._onPointerMove);
            this.stageEl.removeEventListener('pointerup', this._onPointerUp);
            this.stageEl.removeEventListener('pointercancel', this._onPointerUp);
        }
    }

    dispose() {
        this.destroy();
    }
}

export default TurntableStudio25D;
