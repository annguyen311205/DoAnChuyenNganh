#!/usr/bin/env python3
"""
Studio 2.5D — Real-Pixel Foreground Occlusion Masks, 4-Channel Silhouette/3D Shading
Maps, and Per-Angle Anatomical Landmark Extractor.

Reads all 12 calibrated 800x1200 studio model frames:
  wwwroot/images/studio-models/{female|male}_{0,45,90,180,270,315}.webp

Emits:
1. 12 Foreground Occlusion Masks (800x1200 RGBA WebP):
   wwwroot/images/studio-models/masks/{female|male}_{angle}_fg.webp
   Contains ONLY Head, Hair, Face, Chin, and Natural Neck Throat V-zone (zero base
   white tee or cream camisole fabric, true unmixed dark-hair/skin boundary with
   zero white halo over dark garments, and 2.5px feathered lower neck collar edge).

2. 12 Silhouette & 3D Studio Shading Maps (800x1200 RGBA PNG):
   wwwroot/images/studio-models/masks/{female|male}_{angle}_sil.png
   - R: Upper-body base top (100% solid white tee torso + sleeves on Male; camisole +
        torso core on Female)
   - G: Lower-body waist-to-ankle trousers/shorts + legs mask (excluding arms/hands & podium)
   - B: Per-zone normalized 3D Studio Volume & Fold Shading map (128 = neutral 1.0x,
        sigma = 2.5 Gaussian smoothed, with under-chin collar shadow)
   - A: Full person silhouette mask (head-to-shoes, excluding #F4F1EB wall & podium)

3. Updated wwwroot/images/studio-models/manifest.json:
   Preserves all existing top-level fields and adds "masks" + "measuredAnchors"
   for every gender and angle.
"""

from __future__ import annotations

import argparse
import json
from collections import deque
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

try:
    from scipy import ndimage as _ndi  # type: ignore
except Exception:
    _ndi = None

CANVAS_W = 800
CANVAS_H = 1200
ANGLES_ALL = [0, 45, 90, 180, 270, 315]


def build_target_backdrop_field(width: int = CANVAS_W, height: int = CANVAS_H) -> np.ndarray:
    """Exact MAISON EDIT #F4F1EB studio backdrop field used when calibrating the 12 frames."""
    yy, xx = np.mgrid[0:height, 0:width].astype(np.float32)
    nx = (xx - (width - 1) * 0.5) / (width * 0.65)
    ny = (yy - height * 0.42) / (height * 0.74)
    rad2 = np.clip(nx * nx + ny * ny, 0.0, 1.45)
    floor_t = np.clip((yy - height * 0.80) / (height * 0.20), 0.0, 1.0)

    r = 245.2 - 4.4 * rad2 - 2.0 * floor_t
    g = 242.2 - 4.8 * rad2 - 2.3 * floor_t
    b = 236.5 - 5.5 * rad2 - 3.0 * floor_t
    return np.stack([r, g, b], axis=2).astype(np.float32)


def compute_sobel_mag(rgb: np.ndarray, blur_radius: float = 0.9) -> np.ndarray:
    """Normalized per-pixel 3-channel RMS Sobel gradient magnitude."""
    pil_sm = Image.fromarray(np.clip(np.round(rgb), 0, 255).astype(np.uint8), mode="RGB").filter(
        ImageFilter.GaussianBlur(radius=blur_radius)
    )
    arr = np.asarray(pil_sm, dtype=np.float32)
    p = np.pad(arr, ((1, 1), (1, 1), (0, 0)), mode="edge")
    gx = (
        -p[:-2, :-2, :] + p[:-2, 2:, :]
        - 2.0 * p[1:-1, :-2, :] + 2.0 * p[1:-1, 2:, :]
        - p[2:, :-2, :] + p[2:, 2:, :]
    ) / 8.0
    gy = (
        -p[:-2, :-2, :] - 2.0 * p[:-2, 1:-1, :] - p[:-2, 2:, :]
        + p[2:, :-2, :] + 2.0 * p[2:, 1:-1, :] + p[2:, 2:, :]
    ) / 8.0
    return np.sqrt(np.mean(gx * gx + gy * gy, axis=2))


def morph_dilate(mask: np.ndarray, radius: int) -> np.ndarray:
    if radius <= 0:
        return mask
    im = Image.fromarray((mask.astype(np.uint8) * 255), mode="L")
    im = im.filter(ImageFilter.MaxFilter(size=2 * radius + 1))
    return np.asarray(im) > 127


def morph_erode(mask: np.ndarray, radius: int) -> np.ndarray:
    if radius <= 0:
        return mask
    im = Image.fromarray((mask.astype(np.uint8) * 255), mode="L")
    im = im.filter(ImageFilter.MinFilter(size=2 * radius + 1))
    return np.asarray(im) > 127


def morph_close(mask: np.ndarray, radius: int) -> np.ndarray:
    return morph_erode(morph_dilate(mask, radius), radius)


def morph_open(mask: np.ndarray, radius: int) -> np.ndarray:
    return morph_dilate(morph_erode(mask, radius), radius)


def erode_rgb(rgb: np.ndarray, radius: int = 3) -> np.ndarray:
    """Channel-wise minimum filter to sample interior dark hair / skin colors without bright wall bleed."""
    out = np.empty_like(rgb)
    sz = 2 * radius + 1
    for c in range(3):
        im_c = Image.fromarray(np.clip(np.round(rgb[:, :, c]), 0, 255).astype(np.uint8), mode="L")
        out[:, :, c] = np.asarray(im_c.filter(ImageFilter.MinFilter(size=sz)), dtype=np.float32)
    return out


def keep_connected_components(mask: np.ndarray, min_area: int = 250, touch_center: bool = True) -> np.ndarray:
    """Fast connected-component filter (uses scipy.ndimage if available, otherwise cropped BFS)."""
    h, w = mask.shape
    if not np.any(mask):
        return np.zeros_like(mask)

    if _ndi is not None:
        labels, n_comp = _ndi.label(mask)
        if n_comp == 0:
            return np.zeros_like(mask)
        counts = np.bincount(labels.ravel())
        keep = np.zeros(n_comp + 1, dtype=bool)
        for lbl in range(1, n_comp + 1):
            if counts[lbl] < min_area:
                continue
            if touch_center:
                xs = np.where(np.any(labels == lbl, axis=0))[0]
                if len(xs) == 0 or xs[-1] < int(0.24 * w) or xs[0] > int(0.76 * w):
                    continue
            keep[lbl] = True
        return keep[labels]

    # Fast bounding-box cropped BFS fallback
    ys_all, xs_all = np.where(mask)
    y0, y1 = int(ys_all.min()), int(ys_all.max()) + 1
    x0, x1 = int(xs_all.min()), int(xs_all.max()) + 1
    sub = mask[y0:y1, x0:x1]
    sh, sw = sub.shape
    visited = np.zeros((sh, sw), dtype=bool)
    out_sub = np.zeros((sh, sw), dtype=bool)

    sy_list, sx_list = np.where(sub)
    for sy, sx in zip(sy_list.tolist(), sx_list.tolist()):
        if visited[sy, sx]:
            continue
        pts_y: List[int] = []
        pts_x: List[int] = []
        q = deque([(sy, sx)])
        visited[sy, sx] = True
        min_x = max_x = sx
        while q:
            y, x = q.popleft()
            pts_y.append(y)
            pts_x.append(x)
            if x < min_x:
                min_x = x
            elif x > max_x:
                max_x = x
            if y > 0 and sub[y - 1, x] and not visited[y - 1, x]:
                visited[y - 1, x] = True
                q.append((y - 1, x))
            if y + 1 < sh and sub[y + 1, x] and not visited[y + 1, x]:
                visited[y + 1, x] = True
                q.append((y + 1, x))
            if x > 0 and sub[y, x - 1] and not visited[y, x - 1]:
                visited[y, x - 1] = True
                q.append((y, x - 1))
            if x + 1 < sw and sub[y, x + 1] and not visited[y, x + 1]:
                visited[y, x + 1] = True
                q.append((y, x + 1))
        if len(pts_y) < min_area:
            continue
        if touch_center and ((x0 + max_x) < int(0.24 * w) or (x0 + min_x) > int(0.76 * w)):
            continue
        out_sub[np.array(pts_y), np.array(pts_x)] = True

    out = np.zeros_like(mask)
    out[y0:y1, x0:x1] = out_sub
    return out


def fill_exterior_bg(barrier: np.ndarray) -> np.ndarray:
    """Flood-fill background from outer borders through ~barrier; returns ~bg."""
    if _ndi is not None:
        # Background components touching the image border
        inv = ~barrier
        labels, n_comp = _ndi.label(inv)
        if n_comp == 0:
            return barrier.copy()
        border_labels = set(np.unique(labels[0, :]).tolist())
        border_labels.update(np.unique(labels[-1, :]).tolist())
        border_labels.update(np.unique(labels[:, 0]).tolist())
        border_labels.update(np.unique(labels[:, -1]).tolist())
        border_labels.discard(0)
        is_bg = np.isin(labels, list(border_labels))
        return ~is_bg

    h, w = barrier.shape
    ys_b, xs_b = np.where(barrier)
    if len(ys_b) == 0:
        return np.zeros_like(barrier)
    by0 = max(0, int(ys_b.min()) - 1)
    by1 = min(h, int(ys_b.max()) + 2)
    bx0 = max(0, int(xs_b.min()) - 1)
    bx1 = min(w, int(xs_b.max()) + 2)
    sub_b = barrier[by0:by1, bx0:bx1]
    sh, sw = sub_b.shape

    bg = np.zeros((sh, sw), dtype=bool)
    q: deque[Tuple[int, int]] = deque()
    for x in range(sw):
        if not sub_b[0, x]:
            bg[0, x] = True
            q.append((0, x))
        if not sub_b[sh - 1, x] and not bg[sh - 1, x]:
            bg[sh - 1, x] = True
            q.append((sh - 1, x))
    for y in range(sh):
        if not sub_b[y, 0] and not bg[y, 0]:
            bg[y, 0] = True
            q.append((y, 0))
        if not sub_b[y, sw - 1] and not bg[y, sw - 1]:
            bg[y, sw - 1] = True
            q.append((y, sw - 1))
    while q:
        y, x = q.popleft()
        if y > 0 and not bg[y - 1, x] and not sub_b[y - 1, x]:
            bg[y - 1, x] = True
            q.append((y - 1, x))
        if y + 1 < sh and not bg[y + 1, x] and not sub_b[y + 1, x]:
            bg[y + 1, x] = True
            q.append((y + 1, x))
        if x > 0 and not bg[y, x - 1] and not sub_b[y, x - 1]:
            bg[y, x - 1] = True
            q.append((y, x - 1))
        if x + 1 < sw and not bg[y, x + 1] and not sub_b[y, x + 1]:
            bg[y, x + 1] = True
            q.append((y, x + 1))

    res = np.zeros_like(barrier)
    res[by0:by1, bx0:bx1] = ~bg
    return res


def find_x_clusters(col_mask: np.ndarray, min_width: int = 8, merge_gap: int = 8) -> List[Tuple[int, int]]:
    """Find contiguous horizontal [x0, x1] intervals in a 1D boolean array."""
    xs = np.where(col_mask)[0]
    if len(xs) == 0:
        return []
    splits = np.where(np.diff(xs) > merge_gap)[0] + 1
    groups = np.split(xs, splits)
    out: List[Tuple[int, int]] = []
    for g in groups:
        if len(g) > 0 and (int(g[-1]) - int(g[0]) + 1) >= min_width:
            out.append((int(g[0]), int(g[-1])))
    return out


def segment_full_person_silhouette(
    rgb: np.ndarray,
    bg_field: np.ndarray,
    gender: str,
    angle: int,
) -> np.ndarray:
    """
    Segment full person (head-to-shoes) cleanly from both the #F4F1EB backdrop AND
    the circular cream studio podium (whose back arc starts around y ~ 985),
    preserving 100% of Male's white crew-neck tee sleeves/torso and white sneakers
    while keeping leg gaps and arm-torso gaps clean.
    """
    h, w, _ = rgb.shape
    diff_bg = np.linalg.norm(rgb - bg_field, axis=2)
    luma = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    rg = rgb[:, :, 0] - rgb[:, :, 1]
    rb = rgb[:, :, 0] - rgb[:, :, 2]
    grad = compute_sobel_mag(rgb, blur_radius=0.9)

    # Split strictly ABOVE the circular podium's highest back ellipse rim (y ~ 985 -> split at 968!)
    podium_split_y = 968

    raw_upper = (
        (diff_bg[:podium_split_y, :] > 8.2)
        | (rb[:podium_split_y, :] > 14.5)
        | (rg[:podium_split_y, :] > 9.0)
        | (grad[:podium_split_y, :] > 2.1)
    )
    raw_upper[:, :190] = False
    raw_upper[:, 610:] = False
    raw_upper[:82, :] = False

    # On Male, ensure the white crew-neck tee shoulders, short sleeves, and torso (y in [262..612])
    # are 100% solid even where lit white cotton matches #F4F1EB luminance, with zero wall spikes!
    if gender == "male":
        sl_y0, sl_y1 = 264, 392
        x_search_lo = 310 if angle in (90, 270) else 242
        x_search_hi = 490 if angle in (90, 270) else 558
        cue_map = (
            (diff_bg > 8.4)
            | (grad > 2.35)
            | (rb > 14.5)
        )
        # Morphological opening removes isolated 1-2px JPEG wall specks so outer contour never spikes!
        cue_clean = morph_open(cue_map, radius=1)

        left_edges: List[int] = []
        right_edges: List[int] = []
        for y in range(sl_y0, sl_y1):
            cues = np.where(cue_clean[y, x_search_lo:x_search_hi])[0] + x_search_lo
            if len(cues) >= 8:
                left_edges.append(int(cues[0]))
                right_edges.append(int(cues[-1]))
            else:
                left_edges.append(left_edges[-1] if left_edges else 335)
                right_edges.append(right_edges[-1] if right_edges else 465)

        le_arr = np.array(left_edges, dtype=np.int32)
        re_arr = np.array(right_edges, dtype=np.int32)
        for i in range(len(le_arr)):
            i0, i1 = max(0, i - 5), min(len(le_arr), i + 6)
            xl = int(np.median(le_arr[i0:i1]))
            xr = int(np.median(re_arr[i0:i1]))
            if xr > xl + 20:
                raw_upper[sl_y0 + i, xl : xr + 1] = True

        # 2) Mid-to-lower white tee torso (y in [385..612])
        prof_xl: List[int] = []
        prof_xr: List[int] = []
        for y in range(385, 614):
            if angle in (90, 270):
                cues = np.where(cue_clean[y, 312:488])[0] + 312
                if len(cues) >= 8:
                    prof_xl.append(int(cues[0]))
                    prof_xr.append(int(cues[-1]))
                else:
                    prof_xl.append(prof_xl[-1] if prof_xl else 330)
                    prof_xr.append(prof_xr[-1] if prof_xr else 455)
            else:
                arm_clusters = find_x_clusters(rb[y, :] > 36.0, min_width=8, merge_gap=6)
                if len(arm_clusters) >= 2:
                    la_inner = arm_clusters[0][1]
                    ra_inner = arm_clusters[-1][0]
                    inner_cues = np.where(
                        cue_clean[y, la_inner + 3 : max(la_inner + 4, ra_inner - 2)]
                    )[0] + (la_inner + 3)
                    if len(inner_cues) >= 6:
                        tx0 = min(int(inner_cues[0]), 315)
                        tx1 = max(int(inner_cues[-1]), 485)
                        raw_upper[y, tx0 : tx1 + 1] = True
                    else:
                        raw_upper[y, la_inner + 8 : max(la_inner + 9, ra_inner - 8)] = True

        if angle in (90, 270) and prof_xl:
            pxl_arr = np.array(prof_xl, dtype=np.int32)
            pxr_arr = np.array(prof_xr, dtype=np.int32)
            for i in range(len(pxl_arr)):
                i0, i1 = max(0, i - 5), min(len(pxl_arr), i + 6)
                xl = int(np.median(pxl_arr[i0:i1]))
                xr = int(np.median(pxr_arr[i0:i1]))
                if xr > xl + 20:
                    raw_upper[385 + i, xl : xr + 1] = True

    closed_upper = morph_close(raw_upper, radius=3)
    solid_upper = fill_exterior_bg(closed_upper)

    # Carve out enclosed #F4F1EB background between the legs (y in [540..968])
    leg_bg_hole = (
        solid_upper[540:podium_split_y, :]
        & (diff_bg[540:podium_split_y, :] < 11.5)
        & (rb[540:podium_split_y, :] < 14.5)
        & (grad[540:podium_split_y, :] < 2.8)
    )
    leg_bg_hole = morph_open(leg_bg_hole, radius=1)
    solid_upper[540:podium_split_y, :][leg_bg_hole] = False

    # Carve out enclosed arm-to-waist air gaps on Female (and outside Male's torso core)
    arm_gap_cand = (
        solid_upper[300:615, :]
        & (diff_bg[300:615, :] < 7.5)
        & (rb[300:615, :] < 11.5)
        & (rg[300:615, :] < 6.5)
        & (grad[300:615, :] < 2.2)
    )
    if gender == "male":
        # Protect Male's solid white tee torso core from any interior puncture
        if angle in (90, 270):
            arm_gap_cand[:, :] = False
        else:
            arm_gap_cand[:, 298:502] = False

    arm_gap_clean = keep_connected_components(arm_gap_cand, min_area=30, touch_center=False)
    solid_upper[300:615, :][arm_gap_clean] = False

    # --- Zone B: Lower Calves, Ankles & Shoes (y in [968..1084]) ---
    # At y in [950..968], we are 20px ABOVE the podium disc, so leg_clusters gives the EXACT left & right legs!
    calf_band = np.any(solid_upper[950:podium_split_y, :], axis=0)
    leg_clusters = find_x_clusters(calf_band, min_width=10, merge_gap=8)
    if not leg_clusters:
        leg_clusters = [(345, 455)]

    # Sample bright podium top deck RGB from clean outer podium wings (x in [215..255] and [545..585], y in [1042..1068])
    pod_wings = np.concatenate([rgb[1042:1068, 215:255, :], rgb[1042:1068, 545:585, :]], axis=1)
    pod_rgb = np.median(pod_wings.reshape(-1, 3), axis=0)
    pod_luma = float(0.299 * pod_rgb[0] + 0.587 * pod_rgb[1] + 0.114 * pod_rgb[2])
    diff_pod = np.linalg.norm(rgb - pod_rgb[None, None, :], axis=2)

    lower_zone = np.zeros((h - podium_split_y, w), dtype=bool)
    max_shoe_y = 1083

    # Tight per-foot horizontal corridor around each calf/ankle cluster so podium rim NEVER leaks in!
    if angle == 90:
        pad_l, pad_r = 10, 52
    elif angle == 270:
        pad_l, pad_r = 52, 10
    elif angle == 45:
        pad_l, pad_r = 10, 32
    elif angle == 315:
        pad_l, pad_r = 32, 10
    else:
        # Straight front (0°) & back (180°): shoes stay tightly aligned with calves/ankles!
        pad_l, pad_r = 10, 10

    sub_h = max_shoe_y - podium_split_y
    for lx0, lx1 in leg_clusters:
        cx0 = max(220, lx0 - pad_l)
        cx1 = min(580, lx1 + pad_r)

        if gender == "female":
            # Skin calves/ankles + beige heels have warm chroma (rb > 18) or darker shoe leather vs cream podium
            cue = (
                (rb[podium_split_y:max_shoe_y, cx0 : cx1 + 1] > 18.0)
                | (rg[podium_split_y:max_shoe_y, cx0 : cx1 + 1] > 11.5)
                | (luma[podium_split_y:max_shoe_y, cx0 : cx1 + 1] < pod_luma - 22.0)
            )
            cue = morph_open(cue, radius=1)
            cue = morph_close(cue, radius=2)
        else:
            # Male: khaki chinos down to y ~ 1034 (rb > 20, luma < 215), then white sneakers (y in [1028..1082])
            chino_part = (
                (rb[podium_split_y:max_shoe_y, cx0 : cx1 + 1] > 18.5)
                & (luma[podium_split_y:max_shoe_y, cx0 : cx1 + 1] < 222.0)
            )
            # Sneaker part only below y = 1024 (row index >= 1024 - 968 = 56)
            sneaker_start = 1024 - podium_split_y
            sneaker_cue = np.zeros_like(chino_part)
            sneaker_cue[sneaker_start:, :] = (
                (diff_pod[1024:max_shoe_y, cx0 : cx1 + 1] > 12.5)
                | (luma[1024:max_shoe_y, cx0 : cx1 + 1] < pod_luma - 11.0)
                | (grad[1024:max_shoe_y, cx0 : cx1 + 1] > 2.6)
            )
            sneaker_cue[sneaker_start:, :] = morph_close(sneaker_cue[sneaker_start:, :], radius=3)
            # Fill interior of each white sneaker horizontally between its left & right edges
            for ry in range(sneaker_start, sub_h):
                xs = np.where(sneaker_cue[ry])[0]
                if len(xs) >= 4:
                    sneaker_cue[ry, xs[0] : xs[-1] + 1] = True

            cue = morph_close(chino_part, radius=2) | sneaker_cue

        lower_zone[:sub_h, cx0 : cx1 + 1] |= cue

    full_mask = np.vstack([solid_upper, lower_zone])
    full_mask = keep_connected_components(full_mask, min_area=1500, touch_center=True)
    return full_mask


def build_foreground_head_neck_rgba(
    rgb: np.ndarray,
    bg_field: np.ndarray,
    person_mask: np.ndarray,
    gender: str,
    angle: int,
) -> Tuple[Image.Image, int, int]:
    """
    Build the 800x1200 RGBA Foreground Occlusion Mask (_fg.webp) containing ONLY:
      Head + Hair + Face + Chin + Natural Neck Throat V-zone,
    using true foreground/background color unmixing along the outer hair/face border
    so ZERO white/cream halo ever appears around dark hair over navy/black garments!
    """
    h, w, _ = rgb.shape
    luma = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    rg = rgb[:, :, 0] - rgb[:, :, 1]
    rb = rgb[:, :, 0] - rgb[:, :, 2]

    ys_all = np.where(person_mask)[0]
    head_top_y = int(ys_all.min()) if len(ys_all) else 96

    # Measure narrowest neck span in y in [224..262]
    neck_widths: List[Tuple[int, int, int]] = []
    for y in range(224, 264):
        xs = np.where(person_mask[y])[0]
        if len(xs) >= 10:
            neck_widths.append((int(xs[-1] - xs[0]), int(xs[0]), int(xs[-1])))
    if neck_widths:
        _, nx0, nx1 = min(neck_widths, key=lambda t: t[0])
        neck_cx = 0.5 * (nx0 + nx1)
        neck_half_w = max(24.0, 0.5 * (nx1 - nx0))
    else:
        neck_cx = 400.0
        neck_half_w = 32.0

    cx_int = int(round(neck_cx))
    if angle in (0, 45, 315):
        band_x0 = max(0, cx_int - 14)
        band_x1 = min(w, cx_int + 15)
        prof = np.median(luma[226:258, band_x0:band_x1], axis=1)
        chin_y = 226 + int(np.argmin(prof))
        chin_y = int(np.clip(chin_y, 236, 252))
    elif angle in (90, 270):
        extents: List[int] = []
        for y in range(220, 260):
            xs = np.where(person_mask[y])[0]
            if len(xs) > 0:
                extents.append(int(xs[-1]) if angle == 90 else int(w - 1 - xs[0]))
            else:
                extents.append(0)
        diffs = np.diff(np.array(extents, dtype=np.float32))
        chin_y = 220 + 1 + int(np.argmin(diffs[8:34]) + 8)
        chin_y = int(np.clip(chin_y, 234, 250))
    else:
        chin_y = 246 if gender == "male" else 240

    is_dark_hair = person_mask & (luma < 142.0) & (np.arange(h)[:, None] <= 272) & (~(rg > 40.0))
    is_dark_hair = keep_connected_components(is_dark_hair, min_area=120, touch_center=True)

    if gender == "male":
        is_base_tee_fabric = (
            (np.arange(h)[:, None] >= chin_y - 4)
            & (rg < 18.5)
            & (rb < 32.0)
            & (luma > 160.0)
        )
        side_l_x = max(0, int(round(neck_cx - neck_half_w * 0.88)))
        side_r_x = min(w - 1, int(round(neck_cx + neck_half_w * 0.88)))
        tee_ys_side: List[int] = []
        for sx in range(side_l_x - 6, side_l_x + 7):
            tys = np.where(is_base_tee_fabric[245:310, sx])[0]
            if len(tys) > 0:
                tee_ys_side.append(245 + int(tys[0]))
        for sx in range(side_r_x - 6, side_r_x + 7):
            tys = np.where(is_base_tee_fabric[245:310, sx])[0]
            if len(tys) > 0:
                tee_ys_side.append(245 + int(tys[0]))

        if angle == 180:
            tys_mid = np.where(is_base_tee_fabric[240:295, cx_int])[0]
            collar_y = (240 + int(tys_mid[0])) if len(tys_mid) > 0 else 258
            collar_y = int(np.clip(collar_y, 254, 268))
        elif angle in (90, 270):
            tys_mid = np.where(is_base_tee_fabric[245:305, cx_int])[0]
            collar_y = (245 + int(tys_mid[0])) if len(tys_mid) > 0 else 268
            collar_y = int(np.clip(collar_y, 260, 276))
        else:
            collar_y = int(round(np.percentile(tee_ys_side, 35))) if tee_ys_side else 271
            collar_y = int(np.clip(collar_y, max(chin_y + 18, 266), 278))

        xx = np.arange(w, dtype=np.float32)
        v_shift = 7.0 if angle == 45 else (-7.0 if angle == 315 else (14.0 if angle == 90 else (-14.0 if angle == 270 else 0.0)))
        v_cx = neck_cx + v_shift
        norm_dx = (xx - v_cx) / (neck_half_w * 1.12)
        if angle == 180:
            y_cut_curve = np.full(w, float(collar_y + 2.0), dtype=np.float32)
        elif angle in (90, 270):
            slope = 0.36 if angle == 90 else -0.36
            y_cut_curve = float(collar_y) + slope * (xx - neck_cx) + 4.0
        else:
            y_cut_curve = float(collar_y - 2.0) + 23.0 * np.maximum(0.0, 1.0 - norm_dx * norm_dx)

        head_zone = person_mask & (np.arange(h)[:, None] <= chin_y)
        for y in range(head_top_y, min(h, chin_y + 1)):
            xs = np.where(head_zone[y])[0]
            if len(xs) >= 6:
                head_zone[y, xs[0] : xs[-1] + 1] = True

        neck_zone = (
            person_mask
            & (~is_base_tee_fabric)
            & (np.arange(h)[:, None] > chin_y)
            & (np.arange(h)[:, None] <= y_cut_curve[None, :])
            & (np.abs(np.arange(w)[None, :] - neck_cx) <= neck_half_w * 1.25)
        )
        fg_hard = head_zone | neck_zone | is_dark_hair

    else:
        is_camisole_fabric = (
            (np.arange(h)[:, None] >= chin_y + 6)
            & (rg < 21.0)
            & (rb < 37.0)
            & (luma > 175.0)
        )
        collar_y = max(chin_y + 14, 255)
        for y in range(chin_y + 6, 272):
            skin_xs = np.where(person_mask[y] & (~is_dark_hair[y]))[0]
            if len(skin_xs) >= 10 and (skin_xs[-1] - skin_xs[0]) > neck_half_w * 2.45:
                collar_y = y
                break
        collar_y = int(np.clip(collar_y, max(chin_y + 13, 253), 262))

        xx = np.arange(w, dtype=np.float32)
        v_shift = 6.0 if angle == 45 else (-6.0 if angle == 315 else (12.0 if angle == 90 else (-12.0 if angle == 270 else 0.0)))
        v_cx = neck_cx + v_shift
        norm_dx = (xx - v_cx) / (neck_half_w * 1.02)

        if angle == 180:
            y_cut_curve = np.full(w, 257.0, dtype=np.float32)
        elif angle in (90, 270):
            slope = 0.34 if angle == 90 else -0.34
            y_cut_curve = float(collar_y + 4.0) + slope * (xx - neck_cx)
        else:
            y_cut_curve = float(collar_y - 1.0) + 25.0 * np.maximum(0.0, 1.0 - norm_dx * norm_dx)

        head_zone = person_mask & (np.arange(h)[:, None] <= chin_y)
        for y in range(head_top_y, min(h, chin_y + 1)):
            xs = np.where(head_zone[y])[0]
            if len(xs) >= 6:
                head_zone[y, xs[0] : xs[-1] + 1] = True

        neck_zone = (
            person_mask
            & (~is_camisole_fabric)
            & (np.arange(h)[:, None] > chin_y)
            & (np.arange(h)[:, None] <= y_cut_curve[None, :])
            & (np.abs(np.arange(w)[None, :] - v_cx) <= neck_half_w * 1.12)
        )
        fg_hard = head_zone | neck_zone | is_dark_hair

    fg_hard = keep_connected_components(fg_hard, min_area=400, touch_center=True)

    # True foreground/background unmixing on the outer 4px air border (eliminates 100% of white halo around dark hair!)
    # Sample inward-eroded dark RGB (3px inward minimum) so anti-aliased hair-wall blend pixels unmix to pure hair/skin!
    rgb_inward = erode_rgb(rgb, radius=3)
    outer_border_band = fg_hard & (~morph_erode(person_mask, radius=4))

    dist_pixel_bg = np.linalg.norm(rgb - bg_field, axis=2)
    dist_inward_bg = np.maximum(np.linalg.norm(rgb_inward - bg_field, axis=2), 20.0)
    alpha_unmix = np.clip(dist_pixel_bg / dist_inward_bg, 0.0, 1.0) ** 1.35

    alpha_u8 = (fg_hard.astype(np.uint8)) * 255
    alpha_lower_soft = np.asarray(
        Image.fromarray(alpha_u8, mode="L").filter(ImageFilter.GaussianBlur(radius=2.5)),
        dtype=np.float32,
    ) / 255.0
    alpha_base = np.asarray(
        Image.fromarray(alpha_u8, mode="L").filter(ImageFilter.GaussianBlur(radius=0.8)),
        dtype=np.float32,
    ) / 255.0

    # Apply 2.5px feather on interior lower neck collar cut, and true unmixed alpha on outer air boundary!
    yy = np.arange(h, dtype=np.float32)[:, None]
    lower_t = np.clip((yy - float(chin_y)) / 7.0, 0.0, 1.0)
    alpha_final = (1.0 - lower_t) * alpha_base + lower_t * alpha_lower_soft
    alpha_final = np.where(outer_border_band, np.minimum(alpha_final, alpha_unmix), alpha_final)
    alpha_final = np.where(~morph_dilate(fg_hard, radius=2), 0.0, alpha_final)

    # Replace outer border RGB with pure inward foreground color / unmixed color so zero #F4F1EB cream remains!
    rgb_clean = rgb.copy()
    if np.any(outer_border_band):
        a_e = np.maximum(alpha_final[:, :, None], 0.22)
        unmixed = (rgb - (1.0 - alpha_final[:, :, None]) * bg_field) / a_e
        # Clamp unmixed brightness to inward interior brightness so bright wall spill never exceeds interior hair/skin!
        safe_rgb = np.minimum(np.clip(unmixed, 0.0, 255.0), rgb_inward + 10.0)
        rgb_clean[outer_border_band] = safe_rgb[outer_border_band]

    fg_rgba = np.dstack([
        np.clip(np.round(rgb_clean), 0, 255).astype(np.uint8),
        np.clip(np.round(alpha_final * 255.0), 0, 255).astype(np.uint8),
    ])
    return Image.fromarray(fg_rgba, mode="RGBA"), chin_y, collar_y


def build_silhouette_and_shading_rgba(
    rgb: np.ndarray,
    person_mask: np.ndarray,
    fg_rgba_pil: Image.Image,
    gender: str,
    angle: int,
    chin_y: int,
    collar_y: int,
) -> Tuple[Image.Image, np.ndarray, np.ndarray]:
    """
    Build the 800x1200 RGBA PNG (_sil.png):
      - R: Upper-body base top (100% solid white tee torso + sleeves on Male; camisole + torso core on Female)
      - G: Lower-body waist-to-ankle trousers/shorts + legs mask (strictly excluding arms/hands & podium)
      - B: Per-zone normalized 3D Studio Volume & Fold Luminance Map (128 = 1.0x, sigma = 2.5)
      - A: Full person silhouette mask (head-to-shoes, excluding #F4F1EB backdrop & podium)
    """
    h, w, _ = rgb.shape
    luma = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    rg = rgb[:, :, 0] - rgb[:, :, 1]
    rb = rgb[:, :, 0] - rgb[:, :, 2]
    fg_alpha = np.asarray(fg_rgba_pil)[:, :, 3] > 140

    yy = np.arange(h)[:, None]
    xx = np.arange(w)[None, :]

    if gender == "male":
        # Male white tee hem meets khaki chinos right around y = 608..616 (0.507..0.513)
        is_chinos_fabric = person_mask & (yy >= 602) & (yy <= 1038) & (rb > 22.0) & (rg < 30.0) & (luma < 214.0)
        chino_ys = np.where(np.sum(is_chinos_fabric[:, 330:470], axis=1) >= 28)[0]
        waist_y_px = int(chino_ys[0]) if len(chino_ys) > 0 else 612

        # R channel: Male's entire white crew-neck tee (torso + short sleeves), zero internal gaps!
        is_bare_arm_skin = (yy >= 362) & (rg > 20.0) & (rb > 38.0)
        r_mask = (
            person_mask
            & (~fg_alpha)
            & (yy >= collar_y - 4)
            & (yy <= waist_y_px + 3)
            & (~is_bare_arm_skin)
            & (~is_chinos_fabric)
        )
        r_mask = morph_close(r_mask, radius=3) & person_mask & (~is_bare_arm_skin)
        r_mask = keep_connected_components(r_mask, min_area=800, touch_center=True)

        # Measure torso core X bounds at lower tee hem (excluding arms) so G waist never includes outer wrists/hands!
        hem_xs = np.where(np.any(r_mask[max(collar_y, waist_y_px - 35) : waist_y_px, :], axis=0))[0]
        torso_lx = (int(hem_xs[0]) - 6) if len(hem_xs) >= 15 else 290
        torso_rx = (int(hem_xs[-1]) + 6) if len(hem_xs) >= 15 else 510

        is_hand_skin = (yy >= waist_y_px - 15) & (yy <= 695) & ((rg > 25.0) & (rb > 48.0))
        outside_hip_corridor = (yy <= 685) & ((xx < torso_lx) | (xx > torso_rx))
        ankle_end_y = 1032
        g_mask = (
            person_mask
            & (yy >= waist_y_px - 2)
            & (yy <= ankle_end_y)
            & (~is_hand_skin)
            & (~outside_hip_corridor)
            & (~r_mask)
        )
        g_mask = morph_open(g_mask, radius=2)
        g_mask = keep_connected_components(g_mask, min_area=1200, touch_center=True)
        g_mask &= person_mask

    else:
        grad = compute_sobel_mag(rgb, blur_radius=1.0)
        band_seam = np.median(grad[472:504, 355:445], axis=1)
        waist_y_px = 472 + int(np.argmax(band_seam))
        waist_y_px = int(np.clip(waist_y_px, 478, 496))

        is_camisole = (
            person_mask
            & (~fg_alpha)
            & (yy >= collar_y - 2)
            & (yy <= waist_y_px + 6)
            & (rg < 24.0)
            & (rb < 42.0)
        )
        if angle in (90, 270):
            r_mask = person_mask & (~fg_alpha) & (yy >= collar_y - 2) & (yy <= waist_y_px + 4)
            shorts_lx, shorts_rx = 315, 495
        else:
            cam_xs = np.where(np.any(is_camisole[335:465, :], axis=0))[0]
            if len(cam_xs) >= 20:
                tx0, tx1 = int(cam_xs[0]) - 4, int(cam_xs[-1]) + 4
            else:
                tx0, tx1 = 324, 476
            torso_core = (
                person_mask
                & (~fg_alpha)
                & (yy >= collar_y - 2)
                & (yy <= waist_y_px + 4)
                & (xx >= tx0)
                & (xx <= tx1)
            )
            r_mask = is_camisole | torso_core
            # Shorts hip corridor is slightly wider than camisole waist (~+20px each side), strictly excluding outer arms/hands!
            shorts_lx, shorts_rx = tx0 - 20, tx1 + 20

        r_mask = morph_close(r_mask, radius=2) & person_mask
        r_mask = keep_connected_components(r_mask, min_area=500, touch_center=True)

        # G channel: Tailored shorts (fabric has rg < 24, rb < 44) + bare legs (y >= 655), strictly excluding arms/hands!
        is_arm_or_hand_beside_shorts = (yy <= 654) & (
            ((rg > 24.5) & (rb > 46.0)) | (xx < shorts_lx) | (xx > shorts_rx)
        )
        ankle_end_y = 1010
        g_mask = (
            person_mask
            & (yy >= waist_y_px - 2)
            & (yy <= ankle_end_y)
            & (~is_arm_or_hand_beside_shorts)
            & (~r_mask)
        )
        g_mask = morph_open(g_mask, radius=2)
        g_mask = keep_connected_components(g_mask, min_area=1200, touch_center=True)
        g_mask &= person_mask

    # --- B channel: Per-zone normalized 3D Studio Shading & Fold Map (128 = 1.0x neutral) ---
    shade = np.full((h, w), 128.0, dtype=np.float32)

    def _norm_zone(zone_mask: np.ndarray) -> None:
        if int(np.sum(zone_mask)) < 80:
            return
        ref = float(np.percentile(luma[zone_mask], 62))
        ratio = luma[zone_mask] / max(ref, 1.0)
        shade[zone_mask] = np.clip(128.0 * ratio, 78.0, 160.0)

    if gender == "male":
        _norm_zone(r_mask)
        _norm_zone(g_mask)
        other_skin = person_mask & (~r_mask) & (~g_mask) & (luma >= 95.0)
        _norm_zone(other_skin)
    else:
        cam_fab = r_mask & (rg < 24.0)
        chest_skin = r_mask & (~cam_fab)
        shorts_fab = g_mask & (yy <= 666) & (rg < 26.0)
        bare_legs = g_mask & (~shorts_fab)
        _norm_zone(cam_fab)
        _norm_zone(chest_skin)
        _norm_zone(shorts_fab)
        _norm_zone(bare_legs)
        other_skin = person_mask & (~r_mask) & (~g_mask) & (luma >= 95.0)
        _norm_zone(other_skin)

    fg_dil = morph_dilate(fg_alpha, radius=8)
    collar_shadow_band = fg_dil & (~fg_alpha) & r_mask & (yy >= chin_y)
    shade[collar_shadow_band] = np.minimum(shade[collar_shadow_band], 110.0)

    b_pil = Image.fromarray(np.clip(np.round(shade), 0, 255).astype(np.uint8), mode="L").filter(
        ImageFilter.GaussianBlur(radius=2.5)
    )
    r_pil = Image.fromarray((r_mask.astype(np.uint8) * 255), mode="L").filter(ImageFilter.GaussianBlur(radius=1.1))
    g_pil = Image.fromarray((g_mask.astype(np.uint8) * 255), mode="L").filter(ImageFilter.GaussianBlur(radius=1.1))
    a_pil = Image.fromarray((person_mask.astype(np.uint8) * 255), mode="L").filter(ImageFilter.GaussianBlur(radius=0.9))

    sil_rgba = Image.merge("RGBA", (r_pil, g_pil, b_pil, a_pil))
    return sil_rgba, r_mask, g_mask


def measure_frame_landmarks(
    person_mask: np.ndarray,
    r_mask: np.ndarray,
    g_mask: np.ndarray,
    gender: str,
    angle: int,
    chin_y: int,
    collar_y: int,
    ref_crotch_y: Optional[int] = None,
) -> Dict[str, float]:
    """Measure exact per-angle anatomical landmarks in normalized [0..1] coordinates."""
    h, w = person_mask.shape
    ys_p, _ = np.where(person_mask)
    head_top_y = int(ys_p.min()) if len(ys_p) else 96
    feet_bottom_y = int(ys_p.max()) if len(ys_p) else 1080

    shoulder_y = collar_y + (20 if gender == "male" else 19)
    sh_band = np.any(person_mask[shoulder_y - 4 : shoulder_y + 16, :], axis=0)
    sh_xs = np.where(sh_band)[0]
    shoulder_lx, shoulder_rx = (int(sh_xs[0]), int(sh_xs[-1])) if len(sh_xs) >= 10 else (290, 510)

    chest_y = int(round((0.312 if gender == "male" else 0.298) * h))
    ch_band = np.any(r_mask[chest_y - 10 : chest_y + 11, :], axis=0)
    ch_xs = np.where(ch_band)[0]
    if len(ch_xs) < 10:
        ch_xs = np.where(np.any(person_mask[chest_y - 8 : chest_y + 9, :], axis=0))[0]
    chest_lx = int(ch_xs[0]) if len(ch_xs) else shoulder_lx + 15
    chest_rx = int(ch_xs[-1]) if len(ch_xs) else shoulder_rx - 15

    g_ys = np.where(np.any(g_mask, axis=1))[0]
    waist_y = int(g_ys[0]) + 4 if len(g_ys) else int(round((0.510 if gender == "male" else 0.406) * h))
    w_band = np.any(g_mask[waist_y : min(h, waist_y + 18), :], axis=0)
    w_xs = np.where(w_band)[0]
    waist_lx = int(w_xs[0]) if len(w_xs) else chest_lx + 10
    waist_rx = int(w_xs[-1]) if len(w_xs) else chest_rx - 10

    g_bot_y = int(g_ys[-1]) if len(g_ys) else int(round(0.845 * h))
    hip_search_end = min(g_bot_y, waist_y + int(0.36 * max(100, g_bot_y - waist_y)))
    best_hip_y = waist_y + int(round((0.045 if gender == "male" else 0.105) * h))
    best_hip_span = 0
    hip_lx, hip_rx = waist_lx, waist_rx
    for ry in range(waist_y + 18, max(waist_y + 19, hip_search_end)):
        rxs = np.where(g_mask[ry])[0]
        if len(rxs) >= 10 and (int(rxs[-1]) - int(rxs[0])) >= best_hip_span:
            best_hip_span = int(rxs[-1]) - int(rxs[0])
            best_hip_y = ry
            hip_lx, hip_rx = int(rxs[0]), int(rxs[-1])
    hip_y = best_hip_y

    crotch_y: Optional[int] = None
    if angle not in (90, 270):
        for ry in range(max(waist_y + 40, hip_y), min(g_bot_y - 40, int(0.68 * h))):
            clusters = find_x_clusters(g_mask[ry], min_width=14, merge_gap=5)
            if len(clusters) >= 2:
                crotch_y = ry
                break
    if crotch_y is None:
        crotch_y = ref_crotch_y if ref_crotch_y is not None else int(round((0.579 if gender == "male" else 0.555) * h))

    if gender == "male":
        ankle_y = int(np.clip(g_bot_y - 6, int(0.835 * h), int(0.858 * h)))
    else:
        best_ank_y = 996
        min_ank_w = 9999.0
        for ry in range(975, 1012):
            clusters = find_x_clusters(person_mask[ry], min_width=8, merge_gap=6)
            if clusters:
                avg_w = sum(c[1] - c[0] for c in clusters) / float(len(clusters))
                if avg_w < min_ank_w:
                    min_ank_w = avg_w
                    best_ank_y = ry
        ankle_y = best_ank_y

    knee_y = int(round(0.49 * crotch_y + 0.51 * ankle_y))

    # Measure leftFootX and rightFootX directly from the two distinct shoe clusters (or ankle-to-foot clusters)
    foot_slice = np.any(person_mask[max(955, ankle_y - 15) : min(h, feet_bottom_y + 1), :], axis=0)
    foot_clusters = find_x_clusters(foot_slice, min_width=10, merge_gap=6)
    if len(foot_clusters) >= 2:
        foot_clusters.sort(key=lambda c: c[0])
        left_foot_x = 0.5 * (foot_clusters[0][0] + foot_clusters[0][1])
        right_foot_x = 0.5 * (foot_clusters[-1][0] + foot_clusters[-1][1])
    elif len(foot_clusters) == 1:
        fc = 0.5 * (foot_clusters[0][0] + foot_clusters[0][1])
        if angle in (90, 270):
            left_foot_x = fc - 6.0
            right_foot_x = fc + 6.0
        else:
            # Split single merged span symmetrically into left & right half centroids
            c0, c1 = foot_clusters[0]
            mid = 0.5 * (c0 + c1)
            left_foot_x = 0.5 * (c0 + mid)
            right_foot_x = 0.5 * (mid + c1)
    else:
        left_foot_x, right_foot_x = 352.0, 448.0

    center_x = 0.5 * (waist_lx + waist_rx)

    return {
        "headTopY": round(head_top_y / float(h), 4),
        "chinY": round(chin_y / float(h), 4),
        "neckY": round(0.5 * (chin_y + collar_y) / float(h), 4),
        "collarY": round(collar_y / float(h), 4),
        "shoulderY": round(shoulder_y / float(h), 4),
        "shoulderLeftX": round(shoulder_lx / float(w), 4),
        "shoulderRightX": round(shoulder_rx / float(w), 4),
        "chestY": round(chest_y / float(h), 4),
        "chestLeftX": round(chest_lx / float(w), 4),
        "chestRightX": round(chest_rx / float(w), 4),
        "waistY": round(waist_y / float(h), 4),
        "waistLeftX": round(waist_lx / float(w), 4),
        "waistRightX": round(waist_rx / float(w), 4),
        "hipY": round(hip_y / float(h), 4),
        "hipLeftX": round(hip_lx / float(w), 4),
        "hipRightX": round(hip_rx / float(w), 4),
        "crotchY": round(crotch_y / float(h), 4),
        "kneeY": round(knee_y / float(h), 4),
        "ankleY": round(ankle_y / float(h), 4),
        "feetBottomY": round(feet_bottom_y / float(h), 4),
        "leftFootX": round(left_foot_x / float(w), 4),
        "rightFootX": round(right_foot_x / float(w), 4),
        "centerX": round(center_x / float(w), 4),
    }


def render_qa_masks_and_composite_test(
    models_dir: Path,
    masks_dir: Path,
    measured: Dict[str, Dict[str, Dict[str, float]]],
    qa_dir: Path,
) -> None:
    """Render visual verification sheet of R/G/B/A masks, landmarks, and _fg dark-collar occlusion."""
    qa_dir.mkdir(parents=True, exist_ok=True)
    tw, th = 200, 300
    overview = Image.new("RGB", (tw * len(ANGLES_ALL), th * 4), (30, 30, 34))
    odraw = ImageDraw.Draw(overview)

    for g_idx, gender in enumerate(("female", "male")):
        for col_idx, angle in enumerate(ANGLES_ALL):
            base_im = Image.open(models_dir / f"{gender}_{angle}.webp").convert("RGBA")
            sil_im = Image.open(masks_dir / f"{gender}_{angle}_sil.png").convert("RGBA")
            fg_im = Image.open(masks_dir / f"{gender}_{angle}_fg.webp").convert("RGBA")
            lm = measured[gender][str(angle)]

            sil_np = np.asarray(sil_im)
            vis_a = (np.asarray(base_im.convert("RGB"), dtype=np.float32) * 0.45).copy()
            r_w = (sil_np[:, :, 0:1].astype(np.float32) / 255.0) * 0.55
            g_w = (sil_np[:, :, 1:2].astype(np.float32) / 255.0) * 0.55
            vis_a = vis_a * (1.0 - r_w) + np.array([240.0, 95.0, 80.0])[None, None, :] * r_w
            vis_a = vis_a * (1.0 - g_w) + np.array([65.0, 195.0, 165.0])[None, None, :] * g_w
            thumb_a = Image.fromarray(np.clip(vis_a, 0, 255).astype(np.uint8), mode="RGB").resize(
                (tw, th), Image.Resampling.BILINEAR
            )

            ox = col_idx * tw
            oy_a = (g_idx * 2) * th
            overview.paste(thumb_a, (ox, oy_a))

            cy_chin = oy_a + int(round(lm["chinY"] * th))
            cy_col = oy_a + int(round(lm["collarY"] * th))
            cy_sh = oy_a + int(round(lm["shoulderY"] * th))
            cy_wa = oy_a + int(round(lm["waistY"] * th))
            cy_ft = oy_a + int(round(lm["feetBottomY"] * th))
            odraw.line((ox + 15, cy_chin, ox + tw - 15, cy_chin), fill=(255, 230, 50), width=2)
            odraw.line((ox + 15, cy_col, ox + tw - 15, cy_col), fill=(40, 240, 255), width=2)
            odraw.line(
                (ox + int(lm["shoulderLeftX"] * tw), cy_sh, ox + int(lm["shoulderRightX"] * tw), cy_sh),
                fill=(255, 255, 255),
                width=2,
            )
            odraw.line(
                (ox + int(lm["waistLeftX"] * tw), cy_wa, ox + int(lm["waistRightX"] * tw), cy_wa),
                fill=(90, 255, 120),
                width=2,
            )
            for fx_key in ("leftFootX", "rightFootX"):
                fx = ox + int(round(lm[fx_key] * tw))
                odraw.ellipse((fx - 3, cy_ft - 3, fx + 3, cy_ft + 3), fill=(255, 150, 40))

            # Row B: Real #F4F1EB studio model with R tee-neutralization + dark navy Polo test block at collarY
            # + B 3D shading + _fg.webp occlusion on top!
            real_base = np.asarray(base_im.convert("RGB"), dtype=np.float32).copy()
            r_alpha = sil_np[:, :, 0:1].astype(np.float32) / 255.0
            # Neutralize base white tee via R channel before drawing navy shirt
            real_base = real_base * (1.0 - 0.82 * r_alpha) + np.array([28.0, 36.0, 52.0])[None, None, :] * (0.82 * r_alpha)
            test_patch = Image.fromarray(np.clip(real_base, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")

            shirt_layer = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
            pdraw = ImageDraw.Draw(shirt_layer)
            col_px = int(round(lm["collarY"] * CANVAS_H))
            sh_lx = int(round(lm["shoulderLeftX"] * CANVAS_W))
            sh_rx = int(round(lm["shoulderRightX"] * CANVAS_W))
            wa_px = int(round(lm["waistY"] * CANVAS_H)) + 8
            pdraw.rounded_rectangle((sh_lx - 8, col_px, sh_rx + 8, wa_px), radius=22, fill=(24, 34, 54, 255))

            # Clip shirt_layer to slightly dilated person silhouette A at 90/270 and multiply B 3D shading!
            sh_np = np.asarray(shirt_layer, dtype=np.float32)
            b_mult = sil_np[:, :, 2:3].astype(np.float32) / 128.0
            sh_np[:, :, :3] = np.clip(sh_np[:, :, :3] * b_mult, 0.0, 255.0)
            if angle in (90, 270):
                a_clip = np.asarray(
                    Image.fromarray(sil_np[:, :, 3], mode="L").filter(ImageFilter.MaxFilter(size=13)),
                    dtype=np.float32,
                ) / 255.0
                sh_np[:, :, 3] *= a_clip

            test_comp = Image.alpha_composite(test_patch, Image.fromarray(sh_np.astype(np.uint8), mode="RGBA"))
            test_comp = Image.alpha_composite(test_comp, fg_im).convert("RGB")
            thumb_b = test_comp.resize((tw, th), Image.Resampling.LANCZOS)

            oy_b = (g_idx * 2 + 1) * th
            overview.paste(thumb_b, (ox, oy_b))

    overview.save(qa_dir / "qa_masks_overview_v2.png", format="PNG")


def main() -> None:
    default_models_dir = (
        Path(__file__).resolve().parents[2]
        / "DoAnCoSo"
        / "wwwroot"
        / "images"
        / "studio-models"
    )
    parser = argparse.ArgumentParser(description="Build Studio 2.5D _fg.webp, _sil.png, and measuredAnchors.")
    parser.add_argument("--models-dir", type=Path, default=default_models_dir)
    parser.add_argument("--qa-dir", type=Path, default=None, help="Optional scratch folder for visual QA sheets")
    args = parser.parse_args()

    models_dir: Path = args.models_dir
    masks_dir = models_dir / "masks"
    masks_dir.mkdir(parents=True, exist_ok=True)

    bg_field = build_target_backdrop_field(CANVAS_W, CANVAS_H)

    masks_manifest: Dict[str, Dict[str, Dict[str, str]]] = {"female": {}, "male": {}}
    measured_anchors: Dict[str, Dict[str, Dict[str, float]]] = {"female": {}, "male": {}}

    for gender in ("female", "male"):
        ref_crotch_px: Optional[int] = None
        ordered_angles = [0, 180, 45, 315, 90, 270]
        for angle in ordered_angles:
            src_path = models_dir / f"{gender}_{angle}.webp"
            if not src_path.exists():
                raise FileNotFoundError(f"Missing studio model frame: {src_path}")

            img = Image.open(src_path).convert("RGB")
            assert img.size == (CANVAS_W, CANVAS_H), f"Expected 800x1200, got {img.size} for {src_path}"
            rgb = np.asarray(img, dtype=np.float32)

            person_mask = segment_full_person_silhouette(rgb, bg_field, gender=gender, angle=angle)
            fg_pil, chin_y, collar_y = build_foreground_head_neck_rgba(
                rgb=rgb,
                bg_field=bg_field,
                person_mask=person_mask,
                gender=gender,
                angle=angle,
            )
            sil_pil, r_mask, g_mask = build_silhouette_and_shading_rgba(
                rgb=rgb,
                person_mask=person_mask,
                fg_rgba_pil=fg_pil,
                gender=gender,
                angle=angle,
                chin_y=chin_y,
                collar_y=collar_y,
            )

            fg_path = masks_dir / f"{gender}_{angle}_fg.webp"
            sil_path = masks_dir / f"{gender}_{angle}_sil.png"
            fg_pil.save(fg_path, format="WEBP", lossless=True, quality=95, method=6)
            sil_pil.save(sil_path, format="PNG", optimize=True)

            lm = measure_frame_landmarks(
                person_mask=person_mask,
                r_mask=r_mask,
                g_mask=g_mask,
                gender=gender,
                angle=angle,
                chin_y=chin_y,
                collar_y=collar_y,
                ref_crotch_y=ref_crotch_px,
            )
            if angle == 0:
                ref_crotch_px = int(round(lm["crotchY"] * CANVAS_H))

            ang_key = str(angle)
            masks_manifest[gender][ang_key] = {
                "fg": f"/images/studio-models/masks/{gender}_{angle}_fg.webp",
                "sil": f"/images/studio-models/masks/{gender}_{angle}_sil.png",
            }
            measured_anchors[gender][ang_key] = lm
            print(
                f"[{gender}_{angle:3d}] headTop={lm['headTopY']:.3f} chin={lm['chinY']:.3f} "
                f"collar={lm['collarY']:.3f} sh={lm['shoulderY']:.3f} [{lm['shoulderLeftX']:.3f}..{lm['shoulderRightX']:.3f}] "
                f"waist={lm['waistY']:.3f} [{lm['waistLeftX']:.3f}..{lm['waistRightX']:.3f}] "
                f"ankle={lm['ankleY']:.3f} feet={lm['feetBottomY']:.3f} L/R=({lm['leftFootX']:.3f},{lm['rightFootX']:.3f})"
            )

        masks_manifest[gender] = {str(a): masks_manifest[gender][str(a)] for a in ANGLES_ALL}
        measured_anchors[gender] = {str(a): measured_anchors[gender][str(a)] for a in ANGLES_ALL}

    manifest_path = models_dir / "manifest.json"
    if manifest_path.exists():
        manifest_data: Dict[str, Any] = json.loads(manifest_path.read_text(encoding="utf-8"))
    else:
        manifest_data = {
            "version": 1,
            "width": CANVAS_W,
            "height": CANVAS_H,
            "angles": ANGLES_ALL,
            "female": {str(a): f"/images/studio-models/female_{a}.webp" for a in ANGLES_ALL},
            "male": {str(a): f"/images/studio-models/male_{a}.webp" for a in ANGLES_ALL},
            "anchors": {
                "headTopY": 0.08,
                "neckY": 0.16,
                "shoulderY": 0.20,
                "chestY": 0.29,
                "waistY": 0.44,
                "hipY": 0.53,
                "kneeY": 0.71,
                "ankleY": 0.85,
                "feetY": 0.90,
            },
        }

    manifest_data["masks"] = masks_manifest
    manifest_data["measuredAnchors"] = measured_anchors
    manifest_path.write_text(json.dumps(manifest_data, indent=2) + "\n", encoding="utf-8")

    if args.qa_dir is not None:
        render_qa_masks_and_composite_test(models_dir, masks_dir, measured_anchors, args.qa_dir)
        print(f"QA masks & collar-occlusion sheet written to {args.qa_dir / 'qa_masks_overview_v2.png'}")

    print(f"Done: 12 _fg.webp + 12 _sil.png written to {masks_dir}")
    print(f"Updated manifest written to {manifest_path}")


if __name__ == "__main__":
    main()
