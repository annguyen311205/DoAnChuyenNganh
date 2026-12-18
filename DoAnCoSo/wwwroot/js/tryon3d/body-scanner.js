import { PoseLandmarker, FilesetResolver } from 'mediapipe-vision';

let landmarkerPromise = null;

export async function getPoseLandmarker() {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      let vision;
      try {
        vision = await FilesetResolver.forVisionTasks('/lib/mediapipe/wasm');
      } catch {
        vision = await FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm');
      }
      const localModel = '/lib/mediapipe/pose_landmarker_lite.task';
      const cdnModel = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';
      try {
        return await PoseLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: localModel, delegate: 'GPU' },
          runningMode: 'IMAGE',
          outputSegmentationMasks: true
        });
      } catch {
        return await PoseLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: cdnModel },
          runningMode: 'IMAGE',
          outputSegmentationMasks: true
        });
      }
    })();
  }
  return landmarkerPromise;
}

function scanMaskRowWidth(maskArr, w, h, yNorm, minXNorm, maxXNorm) {
  const row = Math.min(h - 1, Math.max(0, Math.round(yNorm * h)));
  const c0 = Math.max(0, Math.round(minXNorm * w));
  const c1 = Math.min(w - 1, Math.round(maxXNorm * w));
  let left = -1, right = -1;
  for (let x = c0; x <= c1; x++) {
    if (maskArr[row * w + x] > 0.5) {
      if (left === -1) left = x;
      right = x;
    }
  }
  return left !== -1 && right > left ? { px: right - left, x1: left / w, x2: right / w } : { px: 0, x1: 0.4, x2: 0.6 };
}

function sampleSkinHex(imgEl, cxNorm, cyNorm) {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 64;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(imgEl, 0, 0, 64, 64);
  const px = Math.min(61, Math.max(2, Math.round(cxNorm * 64)));
  const py = Math.min(61, Math.max(2, Math.round(cyNorm * 64)));
  const data = ctx.getImageData(px - 2, py - 2, 5, 5).data;
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < data.length; i += 4) {
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    if (lum > 45 && lum < 240) { r += data[i]; g += data[i + 1]; b += data[i + 2]; n++; }
  }
  if (!n) return '#E5B89B';
  const toHex = (v) => Math.round(v / n).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

// Công thức xấp xỉ chu vi Elip Ramanujan từ bề rộng ngang w (trục X) & độ dày trước-sau d (trục Z)
function ramanujanEllipseCircumference(widthCm, depthCm) {
  const a = widthCm / 2, b = depthCm / 2;
  return Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
}

export async function analyzeFullBodyPhoto(imgEl, overlayCanvas, heightCm, weightKg) {
  const detector = await getPoseLandmarker();
  const res = detector.detect(imgEl);
  if (!res.landmarks || res.landmarks.length === 0) {
    throw new Error('Không tìm thấy dáng người trong ảnh. Vui lòng chọn ảnh rõ nét!');
  }

  const lm = res.landmarks[0];
  const mustHave = [0, 11, 12, 23, 24, 27, 28];
  if (!mustHave.every((idx) => (lm[idx]?.visibility ?? 0) >= 0.48)) {
    throw new Error('Ảnh bị khuất đầu hoặc mắt cá chân. Vui lòng tải ảnh chụp toàn thân đứng thẳng!');
  }
  if (Math.abs(lm[11].y - lm[12].y) > 0.075) {
    throw new Error('Vai bị nghiêng quá nhiều. Vui lòng chọn ảnh đứng thẳng chính diện!');
  }

  const shoulderY = (lm[11].y + lm[12].y) / 2;
  const hipY = (lm[23].y + lm[24].y) / 2;
  const ankleY = (lm[27].y + lm[28].y) / 2;
  const chestY = shoulderY + (hipY - shoulderY) * 0.30;
  const waistY = shoulderY + (hipY - shoulderY) * 0.68;

  const wristLeftX = Math.min(lm[15].x, lm[16].x);
  const wristRightX = Math.max(lm[15].x, lm[16].x);
  const minBoundX = Math.max(0.05, wristLeftX + 0.015);
  const maxBoundX = Math.min(0.95, wristRightX - 0.015);

  let chestScan = { px: 0 }, waistScan = { px: 0 }, hipScan = { px: 0 };
  let mW = imgEl.naturalWidth || imgEl.width, mH = imgEl.naturalHeight || imgEl.height;

  if (res.segmentationMasks && res.segmentationMasks.length > 0) {
    const mask = res.segmentationMasks[0];
    try {
      mW = mask.width; mH = mask.height;
      const arr = mask.getAsFloat32Array();
      chestScan = scanMaskRowWidth(arr, mW, mH, chestY, minBoundX, maxBoundX);
      waistScan = scanMaskRowWidth(arr, mW, mH, waistY, minBoundX, maxBoundX);
      hipScan   = scanMaskRowWidth(arr, mW, mH, hipY,   minBoundX, maxBoundX);
    } finally {
      mask.close(); // Giải phóng bộ nhớ WASM bắt buộc
    }
  }

  const noseToAnklePx = Math.max(40, (ankleY - lm[0].y) * mH);
  const cmPerPx = (heightCm * 0.865) / noseToAnklePx;
  const shoulderBoneCm = Math.hypot((lm[11].x - lm[12].x) * mW, (lm[11].y - lm[12].y) * mH) * cmPerPx * 1.24;

  const baseRatios = {
    shoulderToHeight: Math.min(0.30, Math.max(0.20, shoulderBoneCm / heightCm)),
    chestWToHeight: chestScan.px > 0 ? (chestScan.px * cmPerPx) / heightCm : (shoulderBoneCm * 0.82) / heightCm,
    waistWToHeight: waistScan.px > 0 ? (waistScan.px * cmPerPx) / heightCm : (shoulderBoneCm * 0.68) / heightCm,
    hipWToHeight:   hipScan.px > 0   ? (hipScan.px * cmPerPx) / heightCm   : (shoulderBoneCm * 0.84) / heightCm,
    skinHex: sampleSkinHex(imgEl, (lm[11].x + lm[12].x) / 2, shoulderY - 0.03)
  };

  if (overlayCanvas) {
    drawScannerOverlay(overlayCanvas, imgEl, lm, { chestY, waistY, hipY, chestScan, waistScan, hipScan });
  }

  return { baseRatios, ...computeAnthropometrics(heightCm, weightKg, baseRatios) };
}

export function computeAnthropometrics(heightCm, weightKg, baseRatios = null) {
  const r = baseRatios || { shoulderToHeight: 0.245, chestWToHeight: 0.195, waistWToHeight: 0.162, hipWToHeight: 0.202, skinHex: '#E5B89B' };
  const bmi = weightKg / Math.pow(heightCm / 100, 2);
  const bmiDelta = bmi - 21.5;

  const shoulderCm = heightCm * r.shoulderToHeight * (1 + bmiDelta * 0.004);
  const chestW = heightCm * r.chestWToHeight * (1 + bmiDelta * 0.009);
  const waistW = heightCm * r.waistWToHeight * (1 + bmiDelta * 0.014);
  const hipW   = heightCm * r.hipWToHeight   * (1 + bmiDelta * 0.010);

  const chestCm = ramanujanEllipseCircumference(chestW, chestW * (0.71 + Math.max(-0.08, bmiDelta * 0.012)));
  const waistCm = ramanujanEllipseCircumference(waistW, waistW * (0.69 + Math.max(-0.08, bmiDelta * 0.018)));
  const hipCm   = ramanujanEllipseCircumference(hipW,   hipW   * (0.73 + Math.max(-0.08, bmiDelta * 0.014)));

  const clamp01 = (v) => Number(Math.min(1, Math.max(0, v)).toFixed(3));
  return {
    skinHex: r.skinHex || '#E5B89B',
    measurements: {
      heightCm: Number(heightCm),
      weightKg: Number(weightKg),
      bmi: Number(bmi.toFixed(1)),
      shoulderCm: Number(shoulderCm.toFixed(1)),
      chestCm: Number(chestCm.toFixed(1)),
      waistCm: Number(waistCm.toFixed(1)),
      hipCm: Number(hipCm.toFixed(1))
    },
    morphTargets: {
      Fat: clamp01((bmi - 22.0) / 11.5),
      Thin: clamp01((21.5 - bmi) / 5.5),
      ShoulderWidth: clamp01((r.shoulderToHeight - 0.245) * 8.0),
      ChestSize: clamp01((chestCm - 91.5) / 28),
      WaistWidth: clamp01((waistCm - 75.5) / 30),
      HipWidth: clamp01((hipCm - 93.5) / 28)
    }
  };
}

function drawScannerOverlay(canvas, imgEl, lm, rulers) {
  const w = canvas.width = imgEl.naturalWidth || 480;
  const h = canvas.height = imgEl.naturalHeight || 640;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(imgEl, 0, 0, w, h);

  const bones = [[11,12],[11,13],[13,15],[12,14],[14,16],[11,23],[12,24],[23,24],[23,25],[25,27],[24,26],[26,28]];
  ctx.strokeStyle = '#10B981';
  ctx.lineWidth = Math.max(2, w * 0.006);
  for (const [a, b] of bones) {
    ctx.beginPath(); ctx.moveTo(lm[a].x * w, lm[a].y * h); ctx.lineTo(lm[b].x * w, lm[b].y * h); ctx.stroke();
  }

  ctx.strokeStyle = '#FBBF24';
  ctx.setLineDash([6, 4]);
  for (const [yN, sc] of [[rulers.chestY, rulers.chestScan], [rulers.waistY, rulers.waistScan], [rulers.hipY, rulers.hipScan]]) {
    if (sc && sc.px > 0) {
      ctx.beginPath(); ctx.moveTo(sc.x1 * w, yN * h); ctx.lineTo(sc.x2 * w, yN * h); ctx.stroke();
    }
  }
  ctx.setLineDash([]);
}
