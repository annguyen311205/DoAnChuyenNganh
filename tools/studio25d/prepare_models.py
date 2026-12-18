#!/usr/bin/env python3
"""
Studio 2.5D Multi-Angle Photorealistic Model Turnaround Slicer & Calibrator.

Uses halo-free scientific flat-field studio illumination equalization (eliminating
2x2 quadrant background seams, softbox blotches, and left/right mirror lighting flips
without any foreground cutout mask halo) plus Sobel-edge anatomical spine & podium
landmark calibration onto an 800x1200 MAISON EDIT #F4F1EB canvas:
  - headTopY = 0.08 (y = 96 px)
  - feetY    = 0.90 (y = 1080 px)
  - centerX  = 0.50 (x = 400 px)

Clockwise 2x2 Quadrant Mapping:
  - TL       -> 0°   (front)
  - flip(TR) -> 45°  (3/4 front-right)
  - BL       -> 90°  (side profile right)
  - BR       -> 180° (back)
  - flip(BL) -> 270° (side profile left)
  - TR       -> 315° (3/4 front-left)
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps

CANVAS_W = 800
CANVAS_H = 1200

HEAD_TOP_Y_NORM = 0.08   # y = 96 px
FEET_Y_NORM = 0.90       # y = 1080 px
CENTER_X_NORM = 0.50     # x = 400 px

HEAD_TOP_PX = int(round(HEAD_TOP_Y_NORM * CANVAS_H))
FEET_PX = int(round(FEET_Y_NORM * CANVAS_H))
TARGET_FIG_H = FEET_PX - HEAD_TOP_PX  # 984 px
CENTER_X_PX = int(round(CENTER_X_NORM * CANVAS_W))

ANCHORS = {
    "headTopY": 0.08,
    "neckY": 0.16,
    "shoulderY": 0.20,
    "chestY": 0.29,
    "waistY": 0.44,
    "hipY": 0.53,
    "kneeY": 0.71,
    "ankleY": 0.85,
    "feetY": 0.90,
}

ANGLES_ALL = [0, 45, 90, 180, 270, 315]


def build_target_backdrop_field(width: int = CANVAS_W, height: int = CANVAS_H) -> np.ndarray:
    """
    Canonical horizontally symmetric MAISON EDIT #F4F1EB studio backdrop RGB float32
    field (H, W, 3). Exact X-symmetry guarantees zero left-right background shift
    on mirrored stops (45° and 270°).
    """
    yy, xx = np.mgrid[0:height, 0:width].astype(np.float32)
    nx = (xx - (width - 1) * 0.5) / (width * 0.65)
    ny = (yy - height * 0.42) / (height * 0.74)
    rad2 = np.clip(nx * nx + ny * ny, 0.0, 1.45)
    floor_t = np.clip((yy - height * 0.80) / (height * 0.20), 0.0, 1.0)

    # Center ~ #F5F2EC (245.2, 242.2, 236.5), mean #F4F1EB (244, 241, 235)
    r = 245.2 - 4.4 * rad2 - 2.0 * floor_t
    g = 242.2 - 4.8 * rad2 - 2.3 * floor_t
    b = 236.5 - 5.5 * rad2 - 3.0 * floor_t
    return np.stack([r, g, b], axis=2).astype(np.float32)


def compute_blurred_sobel_rgb(q_rgb: np.ndarray, blur_radius: float = 1.2) -> np.ndarray:
    """
    Compute 3-channel RMS Sobel gradient magnitude after gentle Gaussian denoising so
    smooth studio softbox gradients (< 2.5) separate cleanly from physical body/garment/podium edges (> 10).
    """
    pil_sm = Image.fromarray(np.clip(np.round(q_rgb), 0, 255).astype(np.uint8), mode="RGB").filter(
        ImageFilter.GaussianBlur(radius=blur_radius)
    )
    arr = np.asarray(pil_sm, dtype=np.float32)
    p = np.pad(arr, ((1, 1), (1, 1), (0, 0)), mode="edge")
    gx = (
        -p[:-2, :-2, :] + p[:-2, 2:, :]
        - 2.0 * p[1:-1, :-2, :] + 2.0 * p[1:-1, 2:, :]
        - p[2:, :-2, :] + p[2:, 2:, :]
    )
    gy = (
        -p[:-2, :-2, :] - 2.0 * p[:-2, 1:-1, :] - p[:-2, 2:, :]
        + p[2:, :-2, :] + 2.0 * p[2:, 1:-1, :] + p[2:, 2:, :]
    )
    mag = np.sqrt(np.mean(gx * gx + gy * gy, axis=2)) / 8.0
    return mag


def detect_quadrant_landmarks_and_flatfield(
    q_rgb: np.ndarray,
) -> Tuple[int, int, float, float, np.ndarray]:
    """
    1. Detect (head_top_y, raw_feet_y, spine_cx, pod_cx) using denoised RGB Sobel edges
       (completely immune to directional studio wall softbox gradients).
    2. Reconstruct a smooth, halo-free 2D studio background flat-field BG_src(y, x)
       by interpolating across the edge-bounded subject+podium corridor and applying
       wide 2D Gaussian diffusion (sigma = 26 px).
    """
    qh, qw, _ = q_rgb.shape
    luma = 0.299 * q_rgb[:, :, 0] + 0.587 * q_rgb[:, :, 1] + 0.114 * q_rgb[:, :, 2]
    grad = compute_blurred_sobel_rgb(q_rgb, blur_radius=1.2)

    # 1. Head top Y: dark hair in upper 30% central corridor
    x_c0, x_c1 = int(0.25 * qw), int(0.75 * qw)
    head_top_y = int(0.08 * qh)
    for y in range(max(4, int(0.02 * qh)), int(0.30 * qh)):
        if int(np.sum(luma[y, x_c0:x_c1] < 145.0)) >= 4:
            head_top_y = y
            break

    # 2. Shoe sole / feet contact Y on the podium top surface:
    fx0, fx1 = int(0.33 * qw), int(0.67 * qw)
    fy0, fy1 = int(0.84 * qh), int(0.924 * qh)
    wing_y0, wing_y1 = int(0.885 * qh), int(0.912 * qh)
    wing_l = luma[wing_y0:wing_y1, int(0.22 * qw) : int(0.31 * qw)]
    wing_r = luma[wing_y0:wing_y1, int(0.69 * qw) : int(0.78 * qw)]
    deck_luma = float(np.median(np.concatenate([wing_l.ravel(), wing_r.ravel()])))

    gy = np.abs(luma[1:, :] - luma[:-1, :])
    raw_feet_y = int(round(0.907 * qh))
    for y in range(fy1, fy0, -1):
        row_luma = luma[y, fx0:fx1]
        row_gy = gy[min(y, gy.shape[0] - 1), fx0:fx1]
        sole_pixels = np.sum((row_luma < deck_luma - 19.0) | ((row_luma < deck_luma - 10.0) & (row_gy > 9.5)))
        if int(sole_pixels) >= 5:
            raw_feet_y = y
            break

    # 3. Anatomical spine centerline X from physical Sobel silhouette boundaries (hair -> hips)
    fig_h_est = max(100, raw_feet_y - head_top_y)
    sy0 = head_top_y + int(0.02 * fig_h_est)
    sy1 = head_top_y + int(0.65 * fig_h_est)
    sx_lo, sx_hi = int(0.18 * qw), int(0.82 * qw)
    row_mids: List[float] = []
    for y in range(sy0, max(sy0 + 1, sy1)):
        exs = np.where(grad[y, sx_lo:sx_hi] > 5.5)[0]
        if len(exs) >= 2 and (exs[-1] - exs[0]) >= int(0.07 * qw):
            row_mids.append(sx_lo + 0.5 * float(exs[0] + exs[-1]))
    spine_cx = float(np.median(row_mids)) if row_mids else (0.5 * qw)

    # 4. Podium center X from physical Sobel rim & shadow boundaries in [0.92*qh .. 0.988*qh]
    py0, py1 = int(0.920 * qh), min(qh - 3, int(0.988 * qh))
    px_lo, px_hi = int(0.10 * qw), int(0.90 * qw)
    pod_mids: List[float] = []
    for y in range(py0, py1):
        exs = np.where(grad[y, px_lo:px_hi] > 3.5)[0]
        if len(exs) >= 2:
            span = exs[-1] - exs[0]
            if int(0.45 * qw) <= span <= int(0.72 * qw):
                pod_mids.append(px_lo + 0.5 * float(exs[0] + exs[-1]))
    pod_cx = float(np.median(pod_mids)) if pod_mids else spine_cx

    # 5. Reconstruct 2D observed background flat-field by bridging across the subject/podium corridor
    bg_obs = q_rgb.copy()
    pad_x = int(round(0.055 * qw))
    podium_zone_y = int(0.865 * qh)

    for y in range(max(0, head_top_y - 12), qh):
        if y < podium_zone_y:
            exs = np.where(grad[y, int(0.14 * qw) : int(0.86 * qw)] > 4.2)[0]
            if len(exs) >= 2:
                xl = max(4, int(0.14 * qw) + int(exs[0]) - pad_x)
                xr = min(qw - 5, int(0.14 * qw) + int(exs[-1]) + pad_x)
            else:
                xl = max(4, int(spine_cx - 0.18 * qw))
                xr = min(qw - 5, int(spine_cx + 0.18 * qw))
        else:
            # Podium + floor shadow zone: bridge cleanly outside the podium width (~0.60*qw)
            xl = max(4, int(round(pod_cx - 0.35 * qw)))
            xr = min(qw - 5, int(round(pod_cx + 0.35 * qw)))

        if xr > xl + 1:
            c_left = np.median(q_rgb[y, max(1, xl - 8) : xl + 1, :], axis=0)
            c_right = np.median(q_rgb[y, xr : min(qw - 1, xr + 9), :], axis=0)
            t = np.linspace(0.0, 1.0, xr - xl + 1, dtype=np.float32)[:, None]
            bg_obs[y, xl : xr + 1, :] = (1.0 - t) * c_left[None, :] + t * c_right[None, :]

    # Diffuse bg_obs with a wide 2D Gaussian (radius=26) for an ultra-smooth flat-field
    bg_pil = Image.fromarray(np.clip(np.round(bg_obs), 0, 255).astype(np.uint8), mode="RGB").filter(
        ImageFilter.GaussianBlur(radius=26.0)
    )
    bg_src = np.asarray(bg_pil, dtype=np.float32)

    return head_top_y, raw_feet_y, spine_cx, pod_cx, bg_src


def equalize_and_align_quadrant(
    q_rgb: np.ndarray,
    bg_src: np.ndarray,
    target_bg_canvas: np.ndarray,
    head_top_y: float,
    feet_y: float,
    center_x: float,
    mirror_x: bool = False,
) -> Image.Image:
    """
    Apply smooth 2D flat-field illumination correction (zero foreground mask halos!),
    soft-knee protect specular white highlights (> 246.5), scale & translate onto
    800x1200 so head_top_y -> 96 px, feet_y -> 1080 px, center_x -> 400 px, and
    optionally mirror horizontally for 45° and 270°.
    """
    qh, qw, _ = q_rgb.shape
    src_fig_h = max(1.0, float(feet_y - head_top_y))
    scale = TARGET_FIG_H / src_fig_h

    yy_q, xx_q = np.mgrid[0:qh, 0:qw].astype(np.float32)
    if mirror_x:
        canvas_x = CENTER_X_PX - (xx_q - center_x) * scale
    else:
        canvas_x = CENTER_X_PX + (xx_q - center_x) * scale
    canvas_y = HEAD_TOP_PX + (yy_q - head_top_y) * scale

    cx_idx = np.clip(np.round(canvas_x).astype(np.int32), 0, CANVAS_W - 1)
    cy_idx = np.clip(np.round(canvas_y).astype(np.int32), 0, CANVAS_H - 1)
    bg_tgt_on_q = target_bg_canvas[cy_idx, cx_idx]

    # Pure smooth 2D flat-field ratio (no sharp mask boundaries anywhere!)
    ratio = bg_tgt_on_q / np.maximum(bg_src, 1.0)

    # Preserve deep dark hair/pupil blacks (< 90 luma) from lifting while keeping mid/light tones 100% flat-fielded
    luma = (0.299 * q_rgb[:, :, 0] + 0.587 * q_rgb[:, :, 1] + 0.114 * q_rgb[:, :, 2])[:, :, None]
    shadow_weight = np.clip((luma - 35.0) / 75.0, 0.0, 1.0)
    eff_ratio = 1.0 + shadow_weight * (ratio - 1.0)

    corrected = q_rgb * eff_ratio

    # Filmic highlight shoulder strictly above 246.0 (target backdrop max is 245.2, so backdrop is 100% exact,
    # while bright 248..255 specular creases on white tee & white sneakers roll off smoothly without clipping!)
    knee = 246.0
    headroom = 9.0
    over = np.maximum(0.0, corrected - knee)
    corrected = np.where(corrected > knee, knee + headroom * np.tanh(over / headroom), corrected)

    src_pil = Image.fromarray(np.clip(np.round(corrected), 0, 255).astype(np.uint8), mode="RGB")
    scaled_w = max(1, int(round(qw * scale)))
    scaled_h = max(1, int(round(qh * scale)))
    scaled_pil = src_pil.resize((scaled_w, scaled_h), Image.Resampling.LANCZOS)

    scaled_cx = center_x * scale
    scaled_head_y = head_top_y * scale

    if mirror_x:
        scaled_pil = ImageOps.mirror(scaled_pil)
        scaled_cx = (scaled_w - 1) - scaled_cx

    paste_x = int(round(CENTER_X_PX - scaled_cx))
    paste_y = int(round(HEAD_TOP_PX - scaled_head_y))

    canvas_arr = np.clip(np.round(target_bg_canvas), 0, 255).astype(np.uint8)
    out_pil = Image.fromarray(canvas_arr, mode="RGB")

    feather_mask = Image.new("L", (scaled_w, scaled_h), 0)
    fdraw = ImageDraw.Draw(feather_mask)
    inset = 12
    fdraw.rectangle(
        (inset, inset, max(inset + 1, scaled_w - 1 - inset), max(inset + 1, scaled_h - 1 - inset)),
        fill=255,
    )
    feather_mask = feather_mask.filter(ImageFilter.GaussianBlur(radius=9.0))

    out_pil.paste(scaled_pil, (paste_x, paste_y), feather_mask)
    return out_pil


def slice_2x2_quadrants(sheet_path: Path) -> Dict[str, np.ndarray]:
    """Slice a 2x2 turnaround sheet into {'TL', 'TR', 'BL', 'BR'} float32 RGB arrays."""
    img = Image.open(sheet_path).convert("RGB")
    arr = np.asarray(img, dtype=np.float32)
    h, w, _ = arr.shape
    mx, my = w // 2, h // 2
    s = 2
    return {
        "TL": arr[0 : my - s, 0 : mx - s],
        "TR": arr[0 : my - s, mx + s : w],
        "BL": arr[my + s : h, 0 : mx - s],
        "BR": arr[my + s : h, mx + s : w],
    }


def process_gender_sheet(
    prefix: str,
    sheet_path: Path,
    target_bg_canvas: np.ndarray,
    out_dir: Path,
    quadrant_map: str = "clockwise",
    webp_quality: int = 92,
) -> Dict[int, Path]:
    """Process one gender's 2x2 turnaround sheet into 6 calibrated 800x1200 .webp files."""
    quads = slice_2x2_quadrants(sheet_path)
    bg_fields: Dict[str, np.ndarray] = {}
    raw_landmarks: Dict[str, Tuple[int, int, float, float]] = {}

    for qk, q_arr in quads.items():
        ht, ft, scx, pcx, bg_f = detect_quadrant_landmarks_and_flatfield(q_arr)
        bg_fields[qk] = bg_f
        raw_landmarks[qk] = (ht, ft, scx, pcx)

    med_feet_y = float(np.median([raw_landmarks[k][1] for k in ("TL", "TR", "BL", "BR")]))
    med_head_y = float(np.median([raw_landmarks[k][0] for k in ("TL", "TR", "BL", "BR")]))

    calibrated_lm: Dict[str, Tuple[float, float, float]] = {}
    for qk, (ht, ft, scx, pcx) in raw_landmarks.items():
        stable_ht = float(np.clip(ht, med_head_y - 2.0, med_head_y + 2.0))
        stable_ft = float(np.clip(ft, med_feet_y - 2.5, med_feet_y + 2.5))
        # In front (TL) and back (BR), anatomical spine symmetry is exact; blend with podium center
        if qk in ("TL", "BR"):
            cx = 0.70 * scx + 0.30 * pcx
        else:
            cx = 0.55 * scx + 0.45 * pcx
        calibrated_lm[qk] = (stable_ht, stable_ft, cx)
        print(
            f"  [{prefix}:{qk}] raw_head={ht}, raw_feet={ft} -> stable=({stable_ht:.1f}, {stable_ft:.1f}), "
            f"spine_cx={scx:.1f}, pod_cx={pcx:.1f} -> cx={cx:.1f}"
        )

    if quadrant_map == "clockwise":
        angle_plan: List[Tuple[int, str, bool]] = [
            (0, "TL", False),
            (45, "TR", True),
            (90, "BL", False),
            (180, "BR", False),
            (270, "BL", True),
            (315, "TR", False),
        ]
    else:
        angle_plan = [
            (0, "TL", False),
            (45, "TR", False),
            (90, "BL", False),
            (180, "BR", False),
            (270, "BL", True),
            (315, "TR", True),
        ]

    out_dir.mkdir(parents=True, exist_ok=True)
    saved: Dict[int, Path] = {}

    for angle, qk, do_mirror in angle_plan:
        ht, ft, cx = calibrated_lm[qk]
        frame = equalize_and_align_quadrant(
            q_rgb=quads[qk],
            bg_src=bg_fields[qk],
            target_bg_canvas=target_bg_canvas,
            head_top_y=ht,
            feet_y=ft,
            center_x=cx,
            mirror_x=do_mirror,
        )
        assert frame.size == (CANVAS_W, CANVAS_H), f"Invalid size {frame.size}"
        out_path = out_dir / f"{prefix}_{angle}.webp"
        frame.save(out_path, format="WEBP", quality=webp_quality, method=6)
        saved[angle] = out_path

    return saved


def write_manifest(out_dir: Path) -> Path:
    """Write calibrated manifest.json matching the Studio 2.5D specification."""
    manifest = {
        "version": 1,
        "width": CANVAS_W,
        "height": CANVAS_H,
        "angles": ANGLES_ALL,
        "female": {str(a): f"/images/studio-models/female_{a}.webp" for a in ANGLES_ALL},
        "male": {str(a): f"/images/studio-models/male_{a}.webp" for a in ANGLES_ALL},
        "anchors": ANCHORS,
    }
    manifest_path = out_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest_path


def render_qa_contact_sheet(out_dir: Path, qa_path: Path) -> None:
    """Render a 2x6 contact sheet with calibrated anchor lines for visual verification."""
    thumb_w, thumb_h = 260, 390
    sheet = Image.new("RGB", (thumb_w * len(ANGLES_ALL), thumb_h * 2), (244, 241, 235))
    draw = ImageDraw.Draw(sheet)

    for row_idx, prefix in enumerate(("female", "male")):
        for col_idx, angle in enumerate(ANGLES_ALL):
            img_path = out_dir / f"{prefix}_{angle}.webp"
            thumb = Image.open(img_path).convert("RGB").resize((thumb_w, thumb_h), Image.Resampling.LANCZOS)
            ox = col_idx * thumb_w
            oy = row_idx * thumb_h
            sheet.paste(thumb, (ox, oy))
            cx = ox + thumb_w // 2
            draw.line((cx, oy, cx, oy + thumb_h), fill=(210, 90, 90), width=1)

        oy = row_idx * thumb_h
        for name, y_norm in ANCHORS.items():
            ly = oy + int(round(y_norm * thumb_h))
            color = (30, 165, 85) if name in ("headTopY", "feetY") else (70, 130, 210)
            width = 2 if name in ("headTopY", "feetY") else 1
            draw.line((0, ly, sheet.width, ly), fill=color, width=width)

    qa_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(qa_path, format="PNG")


def parse_args() -> argparse.Namespace:
    default_out = (
        Path(__file__).resolve().parents[2]
        / "DoAnCoSo"
        / "wwwroot"
        / "images"
        / "studio-models"
    )
    parser = argparse.ArgumentParser(description="Prepare 2.5D multi-angle studio model assets.")
    parser.add_argument("--female-sheet", type=Path, required=True, help="Path to Female 2x2 turnaround sheet")
    parser.add_argument("--male-sheet", type=Path, required=True, help="Path to Male 2x2 turnaround sheet")
    parser.add_argument("--quadrant-map", choices=["clockwise", "standard"], default="clockwise")
    parser.add_argument("--out-dir", type=Path, default=default_out)
    parser.add_argument("--qa-sheet", type=Path, default=None, help="Optional PNG path for landmark QA sheet")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    target_bg = build_target_backdrop_field(CANVAS_W, CANVAS_H)

    print("Processing Female turnaround sheet...")
    female_saved = process_gender_sheet(
        prefix="female",
        sheet_path=args.female_sheet,
        target_bg_canvas=target_bg,
        out_dir=args.out_dir,
        quadrant_map=args.quadrant_map,
    )

    print("Processing Male turnaround sheet...")
    male_saved = process_gender_sheet(
        prefix="male",
        sheet_path=args.male_sheet,
        target_bg_canvas=target_bg,
        out_dir=args.out_dir,
        quadrant_map=args.quadrant_map,
    )

    manifest_path = write_manifest(args.out_dir)

    if args.qa_sheet is not None:
        render_qa_contact_sheet(args.out_dir, args.qa_sheet)
        print(f"QA contact sheet written to {args.qa_sheet}")

    print(f"Done: {len(female_saved)} female + {len(male_saved)} male WEBP assets in {args.out_dir}")
    print(f"Manifest written to {manifest_path}")


if __name__ == "__main__":
    main()
