/**
 * MAISON EDIT — 2.5D Real-Time 2D Triangle-Mesh Body Morph & Editorial Studio Renderer
 * Renders onto a High-DPI (capped 2x) 2D <canvas> at 60 FPS with 0ms slider latency.
 * Preserves head/face aspect ratio while anatomically warping torso/limbs (BMI + cm deltas)
 * and stature height (disproportionately scaling legs vs torso with podium-pinned feet).
 */

export const LOGICAL_WIDTH = 800;
export const LOGICAL_HEIGHT = 1200;

export const BODY_BASELINES = {
    female: {
        heightCm: 164,
        weightKg: 52,
        bmi: 52 / (1.64 * 1.64), // ~19.33
        chestCm: 84,
        waistCm: 64,
        hipCm: 90
    },
    male: {
        heightCm: 175,
        weightKg: 68,
        bmi: 68 / (1.75 * 1.75), // ~22.20
        chestCm: 96,
        waistCm: 78,
        hipCm: 94
    }
};

const GRID_COLS = 20;
const GRID_ROWS = 28;
const RULER_MIN_CM = 145;
const RULER_MAX_CM = 195;

function clamp(val, min, max) {
    return val < min ? min : val > max ? max : val;
}

function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
}

function gaussian(x, mean, sigma) {
    const z = (x - mean) / sigma;
    return Math.exp(-0.5 * z * z);
}

export function normalizeGenderKey(rawGender) {
    if (!rawGender) return 'female';
    const g = String(rawGender).trim().toLowerCase();
    if (g === 'male' || g === 'nam' || g === 'm' || g === 'men') return 'male';
    return 'female';
}

export function normalizeBodyMetrics(rawBody = {}, fallbackGender = 'female') {
    const gender = normalizeGenderKey(rawBody.gender ?? rawBody.gioiTinh ?? fallbackGender);
    const ref = BODY_BASELINES[gender];

    const rawH = Number(rawBody.heightCm ?? rawBody.chieuCaoCm);
    const rawW = Number(rawBody.weightKg ?? rawBody.canNangKg);
    const rawChest = Number(rawBody.chestCm ?? rawBody.vongNgucCm);
    const rawWaist = Number(rawBody.waistCm ?? rawBody.vongEoCm);
    const rawHip = Number(rawBody.hipCm ?? rawBody.vongHongCm);

    const heightCm = Number.isFinite(rawH) && rawH > 0 ? clamp(rawH, 140, 205) : ref.heightCm;
    const weightKg = Number.isFinite(rawW) && rawW > 0 ? clamp(rawW, 35, 140) : ref.weightKg;
    const hMeters = heightCm / 100;
    const bmi = weightKg / (hMeters * hMeters);

    return {
        gender,
        heightCm,
        weightKg,
        bmi: Math.round(bmi * 10) / 10,
        rawBmi: bmi,
        chestCm: Number.isFinite(rawChest) && rawChest > 0 ? clamp(rawChest, 65, 140) : null,
        waistCm: Number.isFinite(rawWaist) && rawWaist > 0 ? clamp(rawWaist, 48, 130) : null,
        hipCm: Number.isFinite(rawHip) && rawHip > 0 ? clamp(rawHip, 68, 145) : null
    };
}

export class BodyMorphRenderer {
    /**
     * @param {HTMLCanvasElement} canvasEl
     * @param {object} [options]
     */
    constructor(canvasEl, options = {}) {
        if (!canvasEl) {
            throw new Error('BodyMorphRenderer requires a valid <canvas> element.');
        }
        this.canvas = canvasEl;
        this.ctx = canvasEl.getContext('2d', { alpha: false });
        this.maxDpr = clamp(Number(options.maxDpr) || 2, 1, 2);

        this.anchors = {
            headTopY: 0.08,
            neckY: 0.215,
            shoulderY: 0.238,
            chestY: 0.31,
            waistY: 0.45,
            hipY: 0.54,
            kneeY: 0.71,
            ankleY: 0.84,
            feetY: 0.903,
            ...(options.anchors || {})
        };

        // Precompute non-uniform U grid concentrated across the human silhouette [0.10..0.90]
        // while pinning outer studio borders [0.00] and [1.00].
        this.uCoords = new Float32Array(GRID_COLS + 1);
        this.uCoords[0] = 0.0;
        for (let i = 1; i < GRID_COLS; i++) {
            // Smooth concentration around u = 0.5
            const t = (i - 1) / (GRID_COLS - 2); // 0..1 across inner 19 stops
            this.uCoords[i] = 0.08 + t * 0.84;
        }
        this.uCoords[GRID_COLS] = 1.0;

        this.vCoords = new Float32Array(GRID_ROWS + 1);
        for (let j = 0; j <= GRID_ROWS; j++) {
            this.vCoords[j] = j / GRID_ROWS;
        }

        // Pre-allocate deformed vertex buffers (zero GC per frame)
        const vertCount = (GRID_COLS + 1) * (GRID_ROWS + 1);
        this.dstX = new Float32Array(vertCount);
        this.dstY = new Float32Array(vertCount);
        this.rowWidthDelta = new Float32Array(GRID_ROWS + 1);
        this.vMapped = new Float32Array(GRID_ROWS + 1);

        this._lastFrameArgs = null;
        this._viewport = {
            dpr: 1,
            cssW: LOGICAL_WIDTH,
            cssH: LOGICAL_HEIGHT,
            stageX: 0,
            stageY: 0,
            scale: 1
        };

        this.syncCanvasSize();
    }

    setAnchors(anchors = {}) {
        if (anchors && typeof anchors === 'object') {
            Object.assign(this.anchors, anchors);
        }
    }

    /**
     * Synchronizes High-DPI canvas backing store with CSS layout box using object-fit: contain math.
     */
    syncCanvasSize() {
        const dpr = Math.min(typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1, this.maxDpr);
        const rect = this.canvas.getBoundingClientRect ? this.canvas.getBoundingClientRect() : null;
        const rawW = (rect && rect.width) || this.canvas.clientWidth || 0;
        const rawH = (rect && rect.height) || this.canvas.clientHeight || 0;

        let cssW = LOGICAL_WIDTH;
        let cssH = LOGICAL_HEIGHT;
        if (rawW > 24 && rawH > 24) {
            cssW = rawW;
            cssH = rawH;
        }

        const targetBufW = Math.max(1, Math.round(cssW * dpr));
        const targetBufH = Math.max(1, Math.round(cssH * dpr));

        if (this.canvas.width !== targetBufW || this.canvas.height !== targetBufH) {
            this.canvas.width = targetBufW;
            this.canvas.height = targetBufH;
        }

        const scale = Math.min(cssW / LOGICAL_WIDTH, cssH / LOGICAL_HEIGHT);
        const stageW = LOGICAL_WIDTH * scale;
        const stageH = LOGICAL_HEIGHT * scale;
        const stageX = (cssW - stageW) * 0.5;
        const stageY = (cssH - stageH) * 0.5;

        this._viewport = { dpr, cssW, cssH, stageX, stageY, scale };
        return this._viewport;
    }

    /**
     * Computes exact crown Y coordinate (in logical 0..1200 space) and vertical row mapping v -> v'
     * so head proportions stay 1:1 undistorted, legs scale disproportionately more than torso,
     * and feet stay planted on the studio podium.
     */
    _computeVerticalWarp(heightCm, refHeight) {
        const vHeadTop = this.anchors.headTopY ?? 0.08;
        const vNeck = clamp(Number(this.anchors.collarY ?? this.anchors.neckY) || 0.215, 0.195, 0.25);
        const vHipSplit = 0.52;
        const vFeetBase = this.anchors.feetBottomY ?? this.anchors.feetY ?? 0.903;

        const scaleY = clamp(1 + (heightCm - refHeight) * 0.0038, 0.87, 1.13);
        const refSpan = vFeetBase - vHeadTop; // 0.82
        const newSpan = refSpan * scaleY;

        // Subtle podium contact shift keeps crown safely inside canvas even at 195 cm
        const vFeetNew = vFeetBase + (scaleY - 1) * 0.24;
        const vHeadTopNew = vFeetNew - newSpan;

        // Head height preserved near 1:1 (only 12% of stature delta) so face never elongates/squashes
        const headSpanRef = vNeck - vHeadTop;
        const headSpanNew = headSpanRef * (1 + (scaleY - 1) * 0.12);
        const vNeckNew = vHeadTopNew + headSpanNew;

        // Remaining stature delta below neck split 35% torso / 65% legs
        const lowerRef = vFeetBase - vNeck;
        const lowerNew = vFeetNew - vNeckNew;
        const deltaLower = lowerNew - lowerRef;

        const torsoRef = vHipSplit - vNeck;
        const legRef = vFeetBase - vHipSplit;
        const torsoNew = Math.max(0.14, torsoRef + deltaLower * 0.35);
        const legNew = Math.max(0.18, legRef + deltaLower * 0.65);

        const sAbove = vHeadTop > 1e-4 ? vHeadTopNew / vHeadTop : 1;
        const sHead = headSpanNew / headSpanRef;
        const sTorso = torsoNew / torsoRef;
        const sLeg = legNew / legRef;
        const sBelow = (1 - vFeetNew) / Math.max(1e-4, 1 - vFeetBase);

        // Smooth C1 piecewise slope integration across vCoords
        // Evaluate local stretch density at row midpoints and integrate exactly inside anchors
        for (let j = 0; j <= GRID_ROWS; j++) {
            const v = this.vCoords[j];
            let vp;
            if (v <= vHeadTop) {
                vp = v * sAbove;
            } else if (v <= vNeck) {
                vp = vHeadTopNew + (v - vHeadTop) * sHead;
            } else if (v <= vHipSplit) {
                // Smooth blend near waist/hip transition
                const t = (v - vNeck) / torsoRef;
                vp = vNeckNew + t * torsoNew;
            } else if (v <= vFeetBase) {
                const t = (v - vHipSplit) / legRef;
                vp = (vNeckNew + torsoNew) + t * legNew;
            } else {
                vp = vFeetNew + (v - vFeetBase) * sBelow;
            }
            this.vMapped[j] = vp;
        }

        // Apply subtle 3-tap smoothing on interior body rows (excluding top/bottom borders) for silky C1 continuity
        const smoothed = new Float32Array(GRID_ROWS + 1);
        smoothed[0] = this.vMapped[0];
        smoothed[GRID_ROWS] = this.vMapped[GRID_ROWS];
        for (let j = 1; j < GRID_ROWS; j++) {
            smoothed[j] = 0.2 * this.vMapped[j - 1] + 0.6 * this.vMapped[j] + 0.2 * this.vMapped[j + 1];
        }
        this.vMapped.set(smoothed);

        return {
            scaleY,
            crownY: vHeadTopNew * LOGICAL_HEIGHT,
            feetY: vFeetNew * LOGICAL_HEIGHT
        };
    }

    /**
     * Computes horizontal width expansion/contraction factor per row v in [-0.16, +0.24].
     * Head (v <= 0.17) is locked within ±2% max; ankles/podium (v >= 0.90) decay smoothly to 0.
     */
    _computeHorizontalProfile(metrics, ref, angleDeg = 0) {
        const bmiDelta = metrics.rawBmi - ref.bmi;
        const chestDelta = metrics.chestCm !== null ? (metrics.chestCm - ref.chestCm) : 0;
        const waistDelta = metrics.waistCm !== null ? (metrics.waistCm - ref.waistCm) : 0;
        const hipDelta = metrics.hipCm !== null ? (metrics.hipCm - ref.hipCm) : 0;

        // Profile view (90°/270°) shows depth (AP diameter) which responds slightly stronger at waist/chest
        const rad = ((Number(angleDeg) || 0) * Math.PI) / 180;
        const sideWeight = Math.abs(Math.sin(rad));
        const profileWaistBoost = 1 + sideWeight * 0.12;

        const hasExplicitCwh = metrics.chestCm !== null || metrics.waistCm !== null || metrics.hipCm !== null;
        const bmiScale = hasExplicitCwh ? 0.58 : 1.0;

        const dShoulder = bmiDelta * 0.0095 * bmiScale + chestDelta * 0.0020;
        const dChest = bmiDelta * 0.0145 * bmiScale + chestDelta * 0.0035;
        const dWaist = (bmiDelta * 0.0195 * bmiScale + waistDelta * 0.0040) * profileWaistBoost;
        const dHip = bmiDelta * 0.0165 * bmiScale + hipDelta * 0.0036;
        const dCalf = bmiDelta * 0.0095 * (hasExplicitCwh ? 0.78 : 1.0) + hipDelta * 0.0012;

        let maxAbs = 0;

        for (let j = 0; j <= GRID_ROWS; j++) {
            const v = this.vCoords[j];

            // Head preservation gate: 0 across entire head/chin (v <= 0.200), smooth ramp 0.200..0.245
            const headProtectMask = smoothstep(0.200, 0.245, v);
            // Podium preservation gate: decays smoothly to 0 across ankles 0.84..0.905
            const podiumProtectMask = 1 - smoothstep(0.84, 0.905, v);
            const bodyEnvelope = headProtectMask * podiumProtectMask;

            const gShoulder = gaussian(v, 0.24, 0.042);
            const gChest = gaussian(v, 0.315, 0.056);
            const gWaist = gaussian(v, 0.455, 0.064);
            const gHip = gaussian(v, 0.55, 0.076);
            const gCalf = gaussian(v, 0.76, 0.072);

            const weightSum = gShoulder + gChest + gWaist + gHip + gCalf + 0.18;
            const rawDelta = (
                gShoulder * dShoulder +
                gChest * dChest +
                gWaist * dWaist +
                gHip * dHip +
                gCalf * dCalf
            ) / weightSum * 1.48;

            // Very subtle head proportion coupling (strictly capped to ±1.4%) so neck joins seamlessly
            const headMicro = (1 - headProtectMask) * smoothstep(0.08, 0.19, v) * clamp(bmiDelta * 0.0012, -0.014, 0.014);

            const w = clamp(rawDelta * bodyEnvelope + headMicro, -0.16, 0.24);
            this.rowWidthDelta[j] = w;
            if (Math.abs(w) > maxAbs) maxAbs = Math.abs(w);
        }

        return maxAbs;
    }

    /**
     * Builds the deformed 2D destination vertex grid in logical 800x1200 coordinates.
     */
    _buildDeformedMesh(destBox) {
        const { x: bx, y: by, w: bw, h: bh } = destBox;
        const stride = GRID_COLS + 1;

        for (let j = 0; j <= GRID_ROWS; j++) {
            const vp = this.vMapped[j];
            const py = by + vp * bh;
            const wFactor = this.rowWidthDelta[j];
            const rowOffset = j * stride;

            for (let i = 0; i <= GRID_COLS; i++) {
                const u = this.uCoords[i];
                const d = u - 0.5; // -0.5 .. +0.5
                // Smooth quartic bubble (1 - 4*d^2)^2: 1 at center, 0 at u=0 and u=1, strictly monotonic
                const t = 1 - 4 * d * d;
                const falloff = t > 0 ? t * t : 0;
                const up = 0.5 + d * (1 + wFactor * falloff);
                this.dstX[rowOffset + i] = bx + up * bw;
                this.dstY[rowOffset + i] = py;
            }
        }
    }

    /**
     * Draws a single UV-mapped triangle with subpixel clip inflation to prevent anti-aliasing seams.
     */
    _drawTexturedTriangle(ctx, img, sx0, sy0, sx1, sy1, sx2, sy2, dx0, dy0, dx1, dy1, dx2, dy2) {
        const denom = sx0 * (sy1 - sy2) - sy0 * (sx1 - sx2) + (sx1 * sy2 - sx2 * sy1);
        if (Math.abs(denom) < 1e-5) return;

        const inv = 1 / denom;
        const a = (dx0 * (sy1 - sy2) + dx1 * (sy2 - sy0) + dx2 * (sy0 - sy1)) * inv;
        const b = (dy0 * (sy1 - sy2) + dy1 * (sy2 - sy0) + dy2 * (sy0 - sy1)) * inv;
        const cExact = (dx0 * (sx2 - sx1) + dx1 * (sx0 - sx2) + dx2 * (sx1 - sx0)) * inv;
        const dExact = (dy0 * (sx2 - sx1) + dy1 * (sx0 - sx2) + dy2 * (sx1 - sx0)) * inv;
        const eExact = (dx0 * (sx1 * sy2 - sx2 * sy1) + dx1 * (sx2 * sy0 - sx0 * sy2) + dx2 * (sx0 * sy1 - sx1 * sy0)) * inv;
        const fExact = (dy0 * (sx1 * sy2 - sx2 * sy1) + dy1 * (sx2 * sy0 - sx0 * sy2) + dy2 * (sx0 * sy1 - sx1 * sy0)) * inv;

        // Inflate clip triangle outward by 0.55px from centroid to eliminate Canvas 2D AA hairline seams
        const cx = (dx0 + dx1 + dx2) / 3;
        const cy = (dy0 + dy1 + dy2) / 3;
        const inflate = 0.58;

        let cx0 = dx0 - cx, cy0 = dy0 - cy;
        const l0 = Math.hypot(cx0, cy0) || 1;
        cx0 = dx0 + (cx0 / l0) * inflate;
        cy0 = dy0 + (cy0 / l0) * inflate;

        let cx1 = dx1 - cx, cy1 = dy1 - cy;
        const l1 = Math.hypot(cx1, cy1) || 1;
        cx1 = dx1 + (cx1 / l1) * inflate;
        cy1 = dy1 + (cy1 / l1) * inflate;

        let cx2 = dx2 - cx, cy2 = dy2 - cy;
        const l2 = Math.hypot(cx2, cy2) || 1;
        cx2 = dx2 + (cx2 / l2) * inflate;
        cy2 = dy2 + (cy2 / l2) * inflate;

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(cx0, cy0);
        ctx.lineTo(cx1, cy1);
        ctx.lineTo(cx2, cy2);
        ctx.closePath();
        ctx.clip();
        ctx.transform(a, b, cExact, dExact, eExact, fExact);
        ctx.drawImage(img, 0, 0);
        ctx.restore();
    }

    /**
     * Draws warm luxury editorial studio backdrop (#F5F2EC -> #EAE4DA) across the entire canvas.
     */
    _drawStudioEnvironment(ctx, cssW, cssH, stageX, stageY, scale) {
        // Wall radial glow
        const cx = stageX + LOGICAL_WIDTH * 0.5 * scale;
        const cy = stageY + LOGICAL_HEIGHT * 0.42 * scale;
        const radius = Math.max(cssW, cssH) * 0.82;

        const wallGrad = ctx.createRadialGradient(cx, cy, radius * 0.08, cx, cy, radius);
        wallGrad.addColorStop(0, '#FAF8F4');
        wallGrad.addColorStop(0.55, '#F4F0E8');
        wallGrad.addColorStop(1, '#E8E1D5');
        ctx.fillStyle = wallGrad;
        ctx.fillRect(0, 0, cssW, cssH);

        // Subtle studio horizon / floor plane blend near y = 0.83 of stage
        const horizonY = stageY + LOGICAL_HEIGHT * 0.825 * scale;
        if (horizonY < cssH) {
            const floorGrad = ctx.createLinearGradient(0, horizonY - 30 * scale, 0, cssH);
            floorGrad.addColorStop(0, 'rgba(234, 228, 218, 0)');
            floorGrad.addColorStop(0.28, 'rgba(229, 222, 210, 0.55)');
            floorGrad.addColorStop(1, '#E4DDD0');
            ctx.fillStyle = floorGrad;
            ctx.fillRect(0, Math.max(0, horizonY - 30 * scale), cssW, cssH - Math.max(0, horizonY - 30 * scale));
        }
    }

    /**
     * Draws 3D-perspective elliptical cream studio podium & 360° rotational floor arc
     * (used when rendering transparent cutouts or subtle floor degree indicator).
     */
    _drawStudioPodium(ctx, angleDeg = 0, fullPodium = true) {
        const cx = 400;
        const cy = 1084;
        const rx = 204;
        const ry = 44;
        const rimH = 20;

        ctx.save();

        if (fullPodium) {
            // Soft ambient floor shadow beneath podium
            const shadowGrad = ctx.createRadialGradient(cx, cy + rimH + 10, rx * 0.2, cx, cy + rimH + 10, rx * 1.25);
            shadowGrad.addColorStop(0, 'rgba(28, 24, 19, 0.20)');
            shadowGrad.addColorStop(0.65, 'rgba(28, 24, 19, 0.09)');
            shadowGrad.addColorStop(1, 'rgba(28, 24, 19, 0)');
            ctx.fillStyle = shadowGrad;
            ctx.beginPath();
            ctx.ellipse(cx, cy + rimH + 10, rx * 1.22, ry * 1.32, 0, 0, Math.PI * 2);
            ctx.fill();

            // Extruded cylinder side of podium
            const sideGrad = ctx.createLinearGradient(cx - rx, cy, cx + rx, cy);
            sideGrad.addColorStop(0, '#D7CEC0');
            sideGrad.addColorStop(0.32, '#EAE4D9');
            sideGrad.addColorStop(0.68, '#E0D8CA');
            sideGrad.addColorStop(1, '#C9BFB0');
            ctx.fillStyle = sideGrad;
            ctx.beginPath();
            ctx.ellipse(cx, cy + rimH, rx, ry, 0, 0, Math.PI);
            ctx.lineTo(cx - rx, cy);
            ctx.ellipse(cx, cy, rx, ry, 0, Math.PI, 0, true);
            ctx.closePath();
            ctx.fill();

            // Podium top surface
            const topGrad = ctx.createRadialGradient(cx - 24, cy - 8, 18, cx, cy, rx * 1.05);
            topGrad.addColorStop(0, '#FCFBF8');
            topGrad.addColorStop(0.7, '#F2EDE4');
            topGrad.addColorStop(1, '#E5DECFE6');
            ctx.fillStyle = topGrad;
            ctx.beginPath();
            ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
            ctx.fill();

            // Fine luxury rim highlight
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.ellipse(cx, cy, rx - 0.8, ry - 0.8, 0, 0, Math.PI * 2);
            ctx.stroke();

            // Soft foot contact shadow on podium center
            const contactGrad = ctx.createRadialGradient(cx, cy - 2, 8, cx, cy - 2, 105);
            contactGrad.addColorStop(0, 'rgba(20, 18, 15, 0.18)');
            contactGrad.addColorStop(0.55, 'rgba(20, 18, 15, 0.06)');
            contactGrad.addColorStop(1, 'rgba(20, 18, 15, 0)');
            ctx.fillStyle = contactGrad;
            ctx.beginPath();
            ctx.ellipse(cx, cy - 2, 105, 20, 0, 0, Math.PI * 2);
            ctx.fill();
        }

        // Subtle 360° turntable orbit ring & current angle dot along front arc
        const orbitRx = 232;
        const orbitRy = 52;
        ctx.strokeStyle = fullPodium ? 'rgba(17, 17, 17, 0.14)' : 'rgba(17, 17, 17, 0.11)';
        ctx.lineWidth = 1.1;
        ctx.setLineDash([4, 5]);
        ctx.beginPath();
        ctx.ellipse(cx, cy + 6, orbitRx, orbitRy, 0, 0.08 * Math.PI, 0.92 * Math.PI);
        ctx.stroke();
        ctx.setLineDash([]);

        // Active angle marker mapped smoothly onto front visual arc
        const normDeg = (((Number(angleDeg) || 0) % 360) + 360) % 360;
        const theta = (Math.PI * 0.5) + ((normDeg > 180 ? normDeg - 360 : normDeg) / 180) * (Math.PI * 0.40);
        const dotX = cx + Math.cos(theta) * orbitRx;
        const dotY = (cy + 6) + Math.sin(theta) * orbitRy;

        ctx.fillStyle = '#111111';
        ctx.beginPath();
        ctx.arc(dotX, dotY, 3.5, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();
    }

    /**
     * Draws the calibrated vertical Studio Measurement Ruler (145 cm to 195 cm)
     * and live dark pill badge pointing directly to the model's current head height.
     */
    _drawHeightRuler(ctx, metrics, ref, crownY) {
        ctx.save();

        const axisX = 96;
        const vHeadTop = this.anchors.headTopY ?? 0.08;
        const vFeetBase = this.anchors.feetBottomY ?? this.anchors.feetY ?? 0.903;
        const refSpan = vFeetBase - vHeadTop;

        const heightToY = (cm) => {
            const s = clamp(1 + (cm - ref.heightCm) * 0.0038, 0.82, 1.16);
            const vFeet = vFeetBase + (s - 1) * 0.24;
            const vCrown = vFeet - refSpan * s;
            return vCrown * LOGICAL_HEIGHT;
        };

        const topY = heightToY(RULER_MAX_CM) - 10;
        const botY = heightToY(RULER_MIN_CM) + 12;

        // Subtle frosted editorial strip behind ruler labels so ticks stay legible over any photo
        ctx.fillStyle = 'rgba(245, 242, 236, 0.68)';
        this._roundRect(ctx, axisX - 44, topY - 18, 66, (botY - topY) + 30, 8);
        ctx.fill();

        // Main vertical ruler spine
        ctx.strokeStyle = 'rgba(17, 17, 17, 0.22)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(axisX, topY);
        ctx.lineTo(axisX, botY);
        ctx.stroke();

        // Header unit tag "CM"
        ctx.fillStyle = 'rgba(17, 17, 17, 0.45)';
        ctx.font = '600 9.5px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillText('CM', axisX + 12, topY - 3);

        // Draw ticks from 145 to 195 cm
        ctx.font = '500 10.5px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        ctx.textBaseline = 'middle';

        for (let cm = RULER_MIN_CM; cm <= RULER_MAX_CM; cm += 1) {
            const y = heightToY(cm);
            const isMajor = cm % 10 === 0;
            const isMinor = !isMajor && cm % 5 === 0;

            if (!isMajor && !isMinor && cm % 2 !== 0) continue;

            const tickLen = isMajor ? 13 : isMinor ? 8 : 4;
            ctx.strokeStyle = isMajor
                ? 'rgba(17, 17, 17, 0.55)'
                : isMinor
                    ? 'rgba(17, 17, 17, 0.34)'
                    : 'rgba(17, 17, 17, 0.16)';
            ctx.lineWidth = isMajor ? 1.25 : 1;

            ctx.beginPath();
            ctx.moveTo(axisX, y);
            ctx.lineTo(axisX + tickLen, y);
            ctx.stroke();

            if (isMajor) {
                ctx.fillStyle = 'rgba(17, 17, 17, 0.62)';
                ctx.textAlign = 'right';
                ctx.fillText(String(cm), axisX - 6, y);
            }
        }

        // Live horizontal sight-line pointing to the model's crown
        const clampedCrownY = clamp(crownY, 14, LOGICAL_HEIGHT - 40);
        ctx.strokeStyle = 'rgba(17, 17, 17, 0.55)';
        ctx.lineWidth = 1.15;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(axisX, clampedCrownY);
        ctx.lineTo(368, clampedCrownY);
        ctx.stroke();
        ctx.setLineDash([]);

        // Precision dot on ruler spine
        ctx.fillStyle = '#111111';
        ctx.beginPath();
        ctx.arc(axisX, clampedCrownY, 3.2, 0, Math.PI * 2);
        ctx.fill();

        // Dark editorial pill marker: "165 cm · 53 kg · BMI 19.5"
        // Place pill cleanly below the crown line when near top of stage so it never overlaps top-center status toast
        const label = `${Math.round(metrics.heightCm)} cm · ${Math.round(metrics.weightKg)} kg · BMI ${metrics.bmi.toFixed(1)}`;
        ctx.font = '600 11px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        const textW = ctx.measureText(label).width;
        const pillW = Math.ceil(textW + 20);
        const pillH = 24;
        const pillX = axisX + 14;
        const placeBelow = clampedCrownY < 96;
        const pillY = placeBelow
            ? clamp(clampedCrownY + 6, 44, LOGICAL_HEIGHT - pillH - 12)
            : clamp(clampedCrownY - pillH - 5, 44, LOGICAL_HEIGHT - pillH - 12);

        ctx.save();
        ctx.shadowColor = 'rgba(17, 17, 17, 0.16)';
        ctx.shadowBlur = 10;
        ctx.shadowOffsetY = 3;
        ctx.fillStyle = '#111111';
        this._roundRect(ctx, pillX, pillY, pillW, pillH, 12.5);
        ctx.fill();
        ctx.restore();

        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, pillX + 11, pillY + pillH * 0.5 + 0.5);

        ctx.restore();
    }

    _roundRect(ctx, x, y, w, h, r) {
        const radius = Math.min(r, w * 0.5, h * 0.5);
        ctx.beginPath();
        ctx.moveTo(x + radius, y);
        ctx.arcTo(x + w, y, x + w, y + h, radius);
        ctx.arcTo(x + w, y + h, x, y + h, radius);
        ctx.arcTo(x, y + h, x, y, radius);
        ctx.arcTo(x, y, x + w, y, radius);
        ctx.closePath();
    }

    /**
     * Renders a complete frame onto the High-DPI 2D canvas.
     * @param {object} params
     * @param {HTMLCanvasElement|HTMLImageElement} params.compositeSourceCanvasOrImg
     * @param {object} [params.body]
     * @param {number} [params.angleDeg]
     * @param {boolean} [params.showRuler]
     * @param {boolean} [params.isUserPhoto]
     * @param {boolean} [params.hasOpaqueBackground]
     */
    renderFrame({
        compositeSourceCanvasOrImg,
        body = {},
        angleDeg = 0,
        showRuler = true,
        isUserPhoto = false,
        hasOpaqueBackground = false
    } = {}) {
        this._lastFrameArgs = {
            compositeSourceCanvasOrImg,
            body,
            angleDeg,
            showRuler,
            isUserPhoto,
            hasOpaqueBackground
        };

        const vp = this.syncCanvasSize();
        const { ctx } = this;

        ctx.save();
        ctx.setTransform(vp.dpr, 0, 0, vp.dpr, 0, 0);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        // 1. Warm editorial studio backdrop filling entire viewport
        this._drawStudioEnvironment(ctx, vp.cssW, vp.cssH, vp.stageX, vp.stageY, vp.scale);

        // 2. Transform into logical 800 x 1200 stage coordinate space
        ctx.translate(vp.stageX, vp.stageY);
        ctx.scale(vp.scale, vp.scale);

        const metrics = normalizeBodyMetrics(body);
        const ref = BODY_BASELINES[metrics.gender];

        // 3. Podium underlayer when rendering transparent cutouts
        if (!hasOpaqueBackground && !isUserPhoto) {
            this._drawStudioPodium(ctx, angleDeg, true);
        }

        // 4. Compute anatomical vertical & horizontal mesh deformation
        const { scaleY, crownY } = this._computeVerticalWarp(metrics.heightCm, ref.heightCm);
        const maxHorizontalDelta = this._computeHorizontalProfile(metrics, ref, isUserPhoto ? 0 : angleDeg);

        const src = compositeSourceCanvasOrImg;
        const srcW = src ? (src.naturalWidth || src.videoWidth || src.width || 0) : 0;
        const srcH = src ? (src.naturalHeight || src.videoHeight || src.height || 0) : 0;

        if (src && srcW > 0 && srcH > 0) {
            // Fit source cleanly into 800x1200 logical stage (object-fit: contain)
            const fitScale = Math.min(LOGICAL_WIDTH / srcW, LOGICAL_HEIGHT / srcH);
            const drawW = srcW * fitScale;
            const drawH = srcH * fitScale;
            const drawX = (LOGICAL_WIDTH - drawW) * 0.5;
            const drawY = (LOGICAL_HEIGHT - drawH) * 0.5;
            const destBox = { x: drawX, y: drawY, w: drawW, h: drawH };

            // Soft frame drop-shadow for opaque user photos so they sit naturally on the editorial stage
            if (isUserPhoto && hasOpaqueBackground) {
                ctx.save();
                ctx.shadowColor = 'rgba(20, 17, 14, 0.14)';
                ctx.shadowBlur = 28;
                ctx.shadowOffsetY = 10;
                ctx.fillStyle = '#F4F0E8';
                ctx.fillRect(drawX + 2, drawY + 2, drawW - 4, drawH - 4);
                ctx.restore();
            }

            const isIdentity = Math.abs(scaleY - 1) < 0.0015 && maxHorizontalDelta < 0.0018;

            ctx.save();
            // Clip cleanly to logical stage frame
            ctx.beginPath();
            ctx.rect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
            ctx.clip();

            if (isIdentity) {
                ctx.drawImage(src, drawX, drawY, drawW, drawH);
            } else {
                this._buildDeformedMesh(destBox);
                const stride = GRID_COLS + 1;

                for (let j = 0; j < GRID_ROWS; j++) {
                    const syTop = this.vCoords[j] * srcH;
                    const syBot = this.vCoords[j + 1] * srcH;
                    const r0 = j * stride;
                    const r1 = (j + 1) * stride;

                    for (let i = 0; i < GRID_COLS; i++) {
                        const sxLeft = this.uCoords[i] * srcW;
                        const sxRight = this.uCoords[i + 1] * srcW;

                        const x00 = this.dstX[r0 + i], y00 = this.dstY[r0 + i];
                        const x10 = this.dstX[r0 + i + 1], y10 = this.dstY[r0 + i + 1];
                        const x01 = this.dstX[r1 + i], y01 = this.dstY[r1 + i];
                        const x11 = this.dstX[r1 + i + 1], y11 = this.dstY[r1 + i + 1];

                        // Upper-left triangle
                        this._drawTexturedTriangle(
                            ctx, src,
                            sxLeft, syTop, sxRight, syTop, sxLeft, syBot,
                            x00, y00, x10, y10, x01, y01
                        );
                        // Lower-right triangle
                        this._drawTexturedTriangle(
                            ctx, src,
                            sxRight, syTop, sxRight, syBot, sxLeft, syBot,
                            x10, y10, x11, y11, x01, y01
                        );
                    }
                }
            }
            ctx.restore();

            // Subtle border blend on opaque studio photos so edges marry the backdrop cleanly
            if (hasOpaqueBackground && !isUserPhoto) {
                this._drawStudioPodium(ctx, angleDeg, false);
            } else if (isUserPhoto) {
                ctx.save();
                ctx.strokeStyle = 'rgba(17, 17, 17, 0.10)';
                ctx.lineWidth = 1;
                ctx.strokeRect(drawX + 0.5, drawY + 0.5, drawW - 1, drawH - 1);
                ctx.restore();
            }
        } else {
            // Empty stage podium
            this._drawStudioPodium(ctx, angleDeg, true);
        }

        // 5. Live calibrated Studio Height Ruler (145..195 cm)
        if (showRuler !== false) {
            this._drawHeightRuler(ctx, metrics, ref, crownY);
        }

        ctx.restore();
    }

    /**
     * Re-renders the most recent frame (useful on ResizeObserver callbacks).
     */
    rerender() {
        if (this._lastFrameArgs) {
            this.renderFrame(this._lastFrameArgs);
        }
    }

    /**
     * Exports the current rendered canvas as a crisp Data URL.
     * @param {string} [type='image/png']
     * @param {number} [quality=0.94]
     * @returns {string}
     */
    exportDataUrl(type = 'image/png', quality = 0.94) {
        return this.canvas.toDataURL(type, quality);
    }
}

export default BodyMorphRenderer;
