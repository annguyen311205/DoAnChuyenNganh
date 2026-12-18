"""Blender 5.3 Headless Rebuild & Upgrade Pipeline for Male & Female 3D Mannequins,
Studio Minimalist Footwear (`Perm_Shoes`), and Tailored Lower-Body Garments (`Bottom_*`).

Reads READ-ONLY:
  - c:/DoAnCoSo/DoAnCoSo/DoAnCoSo/wwwroot/models/avatar_male.glb
  - c:/DoAnCoSo/DoAnCoSo/DoAnCoSo/wwwroot/models/avatar_female.glb

Outputs ONLY:
  - c:/DoAnCoSo/DoAnCoSo/tools/tryon3d/staging/avatar_bottoms_male.glb
  - c:/DoAnCoSo/DoAnCoSo/tools/tryon3d/staging/avatar_bottoms_female.glb
(Contains upgraded Human_Body + Perm_* + Full_Dress + all upgraded Bottom_*, excluding Top_*.)

Run via headless Blender 5.3:
  python c:/DoAnCoSo/.agents/skills/blender-core/scripts/run_in_blender.py ^
      c:/DoAnCoSo/DoAnCoSo/tools/tryon3d/rebuild_avatar_bottoms_53.py
"""
import json
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

TAU = math.pi * 2.0

ROOT_DIR = r"c:\DoAnCoSo\DoAnCoSo"
MODELS_DIR = os.path.join(ROOT_DIR, "DoAnCoSo", "wwwroot", "models")
TOOLS_TRYON_DIR = os.path.join(ROOT_DIR, "tools", "tryon3d")
STAGING_DIR = os.path.join(TOOLS_TRYON_DIR, "staging")
if TOOLS_TRYON_DIR not in sys.path:
    sys.path.insert(0, TOOLS_TRYON_DIR)
import vietnamese_head_hair_53 as vn_char  # noqa: E402

SHAPE_KEYS_BOTTOM = ["Fat", "Thin", "ShoulderWidth", "ChestSize", "WaistWidth", "HipWidth"]


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / np.maximum(1e-6, e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def smoothstep_scalar(e0, e1, x):
    t = max(0.0, min(1.0, (x - e0) / max(1e-6, e1 - e0)))
    return t * t * (3.0 - 2.0 * t)


def box_blur_2d(arr, radius=8, passes=2):
    """Fast separable float32 blur in pure numpy (no scipy/cv2 dependency inside Blender Python)."""
    if radius <= 0:
        return arr.copy()
    out = arr.astype(np.float32, copy=True)
    k = 2 * radius + 1
    for _ in range(passes):
        # Horizontal
        pad_x = np.pad(out, ((0, 0), (radius, radius)) + ((0, 0),) * (out.ndim - 2), mode="reflect")
        cs_x = np.cumsum(np.pad(pad_x, ((0, 0), (1, 0)) + ((0, 0),) * (out.ndim - 2), mode="constant"), axis=1)
        out = (cs_x[:, k:] - cs_x[:, :-k]) / float(k)
        # Vertical
        pad_y = np.pad(out, ((radius, radius), (0, 0)) + ((0, 0),) * (out.ndim - 2), mode="reflect")
        cs_y = np.cumsum(np.pad(pad_y, ((1, 0), (0, 0)) + ((0, 0),) * (out.ndim - 2), mode="constant"), axis=0)
        out = (cs_y[k:, :] - cs_y[:-k, :]) / float(k)
    return out


# ==============================================================================
# 1. STUDIO SKIN & PBR GARMENT TEXTURE SYNTHESIS / REFINEMENT
# ==============================================================================

def refine_skin_textures(gender):
    """Soften baked shadow blotches and hotspots in skin albedo/ORM maps while keeping
    facial features, lip/cheek warmth, and natural studio roughness variation."""
    if gender == "male":
        alb = bpy.data.images.get("male_tripo_mat_31267bbe_albedo_v8")
        orm = bpy.data.images.get("male_tripo_mat_31267bbe_orm_v8")
        if alb and alb.size[0] > 0:
            w, h = alb.size
            px = np.empty(w * h * 4, dtype=np.float32)
            alb.pixels.foreach_get(px)
            img = px.reshape(h, w, 4)
            rgb = img[:, :, :3]
            lum = 0.2126 * rgb[:, :, 0] + 0.7152 * rgb[:, :, 1] + 0.0722 * rgb[:, :, 2]
            # Skin mask: warm non-background texels
            skin_mask = (lum > 0.06) & ((rgb[:, :, 0] - rgb[:, :, 2]) > 0.02)
            if np.any(skin_mask):
                med_lum = float(np.median(lum[skin_mask]))
                low_freq = box_blur_2d(lum, radius=max(4, w // 36), passes=2)
                high_freq = lum - low_freq
                # Gently equalize low-frequency blotchy shadows & bright AI glare while preserving facial detail
                target_low = low_freq + (med_lum - low_freq) * 0.36
                new_lum = np.clip(target_low + high_freq * 0.88, 0.02, 0.96)
                ratio = np.where(lum > 1e-4, new_lum / np.maximum(lum, 1e-4), 1.0)
                ratio = np.clip(ratio, 0.78, 1.32)
                blend = skin_mask.astype(np.float32)[:, :, None] * 0.75
                img[:, :, :3] = np.clip(rgb * (1.0 - blend + blend * ratio[:, :, None]), 0.0, 1.0)
                alb.pixels.foreach_set(img.ravel())
                alb.pack()

        if orm and orm.size[0] > 0:
            w, h = orm.size
            px = np.empty(w * h * 4, dtype=np.float32)
            orm.pixels.foreach_get(px)
            img = px.reshape(h, w, 4)
            # R = AO (lift harsh black baked dirt -> soft 0.80..1.0), G = Roughness (0.48..0.60), B = 0.0
            ao_blur = box_blur_2d(img[:, :, 0], radius=3, passes=1)
            img[:, :, 0] = np.clip(0.80 + 0.20 * ao_blur, 0.76, 1.0)
            rgh_blur = box_blur_2d(img[:, :, 1], radius=2, passes=1)
            img[:, :, 1] = np.clip(0.54 + (rgh_blur - float(np.median(rgh_blur))) * 0.28, 0.44, 0.64)
            img[:, :, 2] = 0.0
            orm.colorspace_settings.name = "Non-Color"
            orm.pixels.foreach_set(img.ravel())
            orm.pack()
    else:
        # Harmonize female head/body/arm/leg skin maps so neck & clavicle transitions are blotch-free
        head_alb = bpy.data.images.get("female_Std_Skin_Head_albedo_v8")
        target_med = None
        if head_alb and head_alb.size[0] > 0:
            w, h = head_alb.size
            px = np.empty(w * h * 4, dtype=np.float32)
            head_alb.pixels.foreach_get(px)
            rgb = px.reshape(h, w, 4)[:, :, :3]
            lum = 0.2126 * rgb[:, :, 0] + 0.7152 * rgb[:, :, 1] + 0.0722 * rgb[:, :, 2]
            m = lum > 0.12
            if np.any(m):
                target_med = np.median(rgb[m], axis=0)

        for im_name in ["Std_Skin_Body_diffuse", "Std_Skin_Arm_diffuse", "Std_Skin_Leg_diffuse"]:
            im = bpy.data.images.get(im_name)
            if not im or im.size[0] == 0:
                continue
            w, h = im.size
            px = np.empty(w * h * 4, dtype=np.float32)
            im.pixels.foreach_get(px)
            img = px.reshape(h, w, 4)
            rgb = img[:, :, :3]
            lum = 0.2126 * rgb[:, :, 0] + 0.7152 * rgb[:, :, 1] + 0.0722 * rgb[:, :, 2]
            m = lum > 0.10
            if np.any(m):
                low = box_blur_2d(rgb, radius=max(4, w // 32), passes=2)
                high = rgb - low
                med_cur = np.median(rgb[m], axis=0)
                goal = med_cur if target_med is None else (0.65 * med_cur + 0.35 * target_med)
                eq_low = low + (goal[None, None, :] - low) * 0.30
                img[:, :, :3] = np.clip(eq_low + high * 0.85, 0.0, 1.0)
                im.pixels.foreach_set(img.ravel())
                im.pack()

        head_orm = bpy.data.images.get("female_Std_Skin_Head_orm_v8")
        if head_orm and head_orm.size[0] > 0:
            w, h = head_orm.size
            px = np.empty(w * h * 4, dtype=np.float32)
            head_orm.pixels.foreach_get(px)
            img = px.reshape(h, w, 4)
            img[:, :, 0] = np.clip(0.82 + 0.18 * img[:, :, 0], 0.78, 1.0)
            img[:, :, 1] = np.clip(0.52 + (img[:, :, 1] - float(np.median(img[:, :, 1]))) * 0.25, 0.42, 0.62)
            img[:, :, 2] = 0.0
            head_orm.colorspace_settings.name = "Non-Color"
            head_orm.pixels.foreach_set(img.ravel())
            head_orm.pack()


def _create_packed_image(name, arr_rgba_float, colorspace="sRGB"):
    h, w, _ = arr_rgba_float.shape
    old = bpy.data.images.get(name)
    if old:
        bpy.data.images.remove(old)
    im = bpy.data.images.new(name=name, width=w, height=h, alpha=False, float_buffer=False)
    im.colorspace_settings.name = colorspace
    im.pixels.foreach_set(np.clip(arr_rgba_float, 0.0, 1.0).astype(np.float32).ravel())
    im.pack()
    return im


def _multiband_height_to_normal_rgba(h_macro, h_meso, h_micro, s_macro=26.0, s_meso=15.5, s_micro=3.8):
    """Multi-scale physical tangent-space normal synthesis: ensures broad 35px cloth drape folds,
    10px tension creases (whiskers/knees/honeycombs/ankle stacks), and 2px seams/stitches ALL achieve
    authentic 22-40 deg physical surface tilt without micro-stitch aliasing!"""
    h, w = h_macro.shape

    def _g(arr, st):
        gx = np.zeros_like(arr, dtype=np.float32)
        gy = np.zeros_like(arr, dtype=np.float32)
        gx[:, 1:-1] = (arr[:, 2:] - arr[:, :-2]) * (0.5 * st)
        gy[1:-1, :] = (arr[2:, :] - arr[:-2, :]) * (0.5 * st)
        return gx, gy

    dx1, dy1 = _g(h_macro, s_macro)
    dx2, dy2 = _g(h_meso, s_meso)
    dx3, dy3 = _g(h_micro, s_micro)
    nx = -(dx1 + dx2 + dx3)
    ny = -(dy1 + dy2 + dy3)
    nz = np.ones((h, w), dtype=np.float32)
    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-12)
    out = np.ones((h, w, 4), dtype=np.float32)
    out[:, :, 0] = (nx * inv_len) * 0.5 + 0.5
    out[:, :, 1] = (ny * inv_len) * 0.5 + 0.5
    out[:, :, 2] = (nz * inv_len) * 0.5 + 0.5
    return out


def _height_to_normal_rgba(height_map, strength=2.2):
    z0 = np.zeros_like(height_map, dtype=np.float32)
    return _multiband_height_to_normal_rgba(z0, z0, height_map, 0.0, 0.0, strength)


def build_tailored_bottom_pbr_material(mat_name, style, gender):
    """Synthesize UV-matched 1024x1024 Albedo + OpenGL Normal + 512x512 glTF ORM maps aligned 1:1
    with our straight vertical warp/weft tailored UV panels:
      - U in [0.03..0.24]: Left Front panel   (U=0.03 center front fly, U=0.24 left outseam)
      - U in [0.27..0.48]: Right Front panel  (U=0.27 center front fly, U=0.48 right outseam)
      - U in [0.52..0.73]: Left Back panel    (U=0.52 center back seat, U=0.73 left outseam)
      - U in [0.76..0.97]: Right Back panel   (U=0.76 center back seat, U=0.97 right outseam)
      - V in [0.04..0.86]: Hem (0.04) -> Waistband seam (0.86)
      - V in [0.88..0.97]: Waistband panel
    """
    S = 1024
    uu, vv = np.meshgrid(
        np.linspace(0.0, 1.0, S, dtype=np.float32),
        np.linspace(0.0, 1.0, S, dtype=np.float32),
    )

    h_macro = np.zeros((S, S), dtype=np.float32)
    h_meso = np.zeros((S, S), dtype=np.float32)
    h_micro = np.zeros((S, S), dtype=np.float32)
    ao = np.ones((S, S), dtype=np.float32) * 0.985
    base_rgh = {
        "jeans": 0.87,
        "jeans_wide": 0.87,
        "trousers": 0.74,
        "jogger": 0.91,
        "shorts": 0.78,
        "skirt": 0.76,
    }.get(style, 0.80)
    rgh = np.full((S, S), base_rgh, dtype=np.float32)
    # Neutral cloth base around 0.855 sRGB (~0.70 linear) so highlights up to 1.00 (stone-wash fade) NEVER clip!
    alb_rgb = np.full((S, S, 3), 0.855, dtype=np.float32)
    gold_stitch_mask = np.zeros((S, S), dtype=np.float32)
    is_denim = style in ("jeans", "jeans_wide")

    def _ridge_np(ph_arr, pwr=2.15):
        return ((0.5 + 0.5 * np.cos(ph_arr)) ** pwr) - 0.34

    # Straight vertical warp / horizontal weft micro-grain aligned strictly with U/V
    if is_denim:
        # Authentic 3x1 diagonal indigo twill + vertical slub yarn streaks!
        twill = np.sin((uu * 256.0 - vv * 256.0) * TAU) * 0.048 + np.sin(vv * 320.0 * TAU) * 0.022
        slub = (0.5 + 0.5 * np.sin(uu * 420.0 * TAU + np.sin(vv * 16.0 * TAU) * 0.8)) * (0.5 + 0.5 * np.cos(uu * 175.0 * TAU))
        h_micro += twill + (slub - 0.25) * 0.035
        rgh += twill * 0.18
        alb_rgb += ((slub - 0.28) * 0.042)[:, :, None]
    elif style in ("trousers", "shorts", "skirt"):
        fine_twill = np.sin((uu * 340.0 - vv * 340.0) * TAU) * 0.022
        h_micro += fine_twill
        rgh += fine_twill * 0.12
    elif style == "jogger":
        knit = np.sin(uu * 280.0 * TAU) * 0.028 + np.sin(vv * 360.0 * TAU) * 0.022
        h_micro += knit
        rgh += knit * 0.14

    def add_seam_line(dist_field, width=0.0028, depth=-0.34, stitch_amp=0.18, stitch_freq=185.0, along_field=None, mask=1.0, gold_stitch=False):
        groove = np.exp(-((dist_field / width) ** 2)) * mask
        h_micro[:] += depth * groove
        ao[:] -= 0.24 * groove
        alb_rgb[:] -= (0.14 if is_denim else 0.075) * groove[:, :, None]
        if stitch_amp > 0 and along_field is not None:
            st_l = np.exp(-(((dist_field - width * 1.50) / (width * 0.58)) ** 2)) * mask
            st_r = np.exp(-(((dist_field + width * 1.50) / (width * 0.58)) ** 2)) * mask
            dots = 0.5 + 0.5 * np.sin(along_field * stitch_freq * TAU)
            stitch = (st_l + st_r) * (dots ** 1.8)
            h_micro[:] += stitch_amp * stitch
            rgh[:] -= 0.06 * stitch
            if gold_stitch:
                gold_stitch_mask[:] = np.maximum(gold_stitch_mask, np.clip(stitch * 1.25, 0.0, 1.0))

    # Waistband top/bottom double-stitch at V = 0.885 & V = 0.962 + roped hem stitch at V = 0.062
    add_seam_line(vv - 0.885, width=0.0026, depth=-0.30, stitch_amp=0.17, along_field=uu, gold_stitch=is_denim)
    add_seam_line(vv - 0.855, width=0.0026, depth=-0.28, stitch_amp=0.16, along_field=uu, gold_stitch=is_denim)
    add_seam_line(vv - 0.064, width=0.0026, depth=-0.26, stitch_amp=0.17, along_field=uu, gold_stitch=is_denim)

    # Panel outseams & inseams (flat-felled denim seams with deep indigo retention & contrast topstitch!)
    body_band = ((vv > 0.045) & (vv < 0.858)).astype(np.float32)
    for seam_u in (0.035, 0.235, 0.275, 0.475, 0.525, 0.725, 0.765, 0.965):
        add_seam_line(uu - seam_u, width=0.0030, depth=-0.30, stitch_amp=0.15, along_field=vv, mask=body_band, gold_stitch=is_denim)
        if is_denim:
            # Dark unwashed indigo retention halo along outseams & inseams
            halo = np.exp(-(((uu - seam_u) / 0.018) ** 2)) * body_band
            alb_rgb -= (0.095 * halo)[:, :, None]
            ao -= 0.08 * halo

    if style in ("jeans", "jeans_wide", "trousers", "shorts"):
        # Center front J-fly stitch on Left Front overlap (U ~ 0.035..0.068, V ~ 0.68..0.855)
        in_fly_v = ((vv >= 0.68) & (vv <= 0.855)).astype(np.float32)
        j_curve = 0.066 - 0.030 * smoothstep(0.73, 0.68, vv)
        add_seam_line(uu - j_curve, width=0.0026, depth=-0.24, stitch_amp=0.18, along_field=vv, mask=in_fly_v, gold_stitch=is_denim)

        # Front pockets on Left Front [0.03..0.24] & Right Front [0.27..0.48]
        for idx_p, u_out in enumerate((0.235, 0.475)):
            du = u_out - uu
            if is_denim:
                p_v = 0.845 - 0.095 * np.sqrt(np.clip(1.0 - np.clip(du / 0.095, 0.0, 1.2) ** 2, 0.0, 1.0))
                in_p = ((du >= 0.0) & (du <= 0.096) & (vv >= 0.725) & (vv <= 0.855)).astype(np.float32)
                # Right-front coin/watch pocket inside scoop!
                if idx_p == 1:
                    in_coin = ((du >= 0.018) & (du <= 0.072) & (vv >= 0.775) & (vv <= 0.832)).astype(np.float32)
                    c_edge = np.minimum(np.minimum(du - 0.018, 0.072 - du), 0.832 - vv)
                    c_line = np.exp(-((c_edge / 0.0022) ** 2)) * in_coin
                    h_micro += 0.14 * in_coin - 0.24 * c_line
                    ao -= 0.16 * c_line
                    gold_stitch_mask = np.maximum(gold_stitch_mask, c_line * (0.5 + 0.5 * np.sin((uu + vv) * 200.0 * TAU)))
            else:
                p_v = 0.725 + (0.078 - du) * (0.125 / 0.078)
                in_p = ((du >= 0.0) & (du <= 0.078) & (vv >= 0.72) & (vv <= 0.855)).astype(np.float32)
            add_seam_line(vv - p_v, width=0.0028, depth=-0.34, stitch_amp=0.18, along_field=uu, mask=in_p, gold_stitch=is_denim)
            lip = np.exp(-(((vv - (p_v - 0.0050)) / 0.0035) ** 2)) * in_p
            h_meso += 0.24 * lip

        # Back pockets on Left Back [0.52..0.73] & Right Back [0.76..0.97]
        for u_mid in (0.625, 0.865):
            if is_denim:
                yoke_v = 0.815 + np.abs(uu - u_mid) * 0.24
                in_yoke = (np.abs(uu - u_mid) <= 0.10).astype(np.float32)
                add_seam_line(vv - yoke_v, width=0.0028, depth=-0.30, stitch_amp=0.18, along_field=uu, mask=in_yoke, gold_stitch=True)

                du_b = np.abs(uu - u_mid)
                v_bot = 0.642 + du_b * 0.32
                in_box = ((du_b <= 0.054) & (vv >= v_bot) & (vv <= 0.778)).astype(np.float32)
                b_edge = np.minimum(np.minimum(0.054 - du_b, 0.778 - vv), vv - v_bot)
                edge_g = np.exp(-((b_edge / 0.0026) ** 2)) * in_box
                h_meso += 0.22 * in_box
                h_micro -= 0.30 * edge_g
                ao -= 0.24 * edge_g
                alb_rgb -= (0.09 * edge_g)[:, :, None]
                st_dots = 0.5 + 0.5 * np.sin((uu + vv) * 210.0 * TAU)
                gold_stitch_mask = np.maximum(gold_stitch_mask, np.clip(edge_g * st_dots * 1.3, 0.0, 1.0))
                # Classic decorative arcuate double-stitch across back denim pocket!
                arc_v = 0.705 + 0.018 * np.cos((du_b / 0.054) * math.pi)
                arc_g = (np.exp(-(((vv - arc_v) / 0.0018) ** 2)) + np.exp(-(((vv - (arc_v + 0.0055)) / 0.0018) ** 2))) * in_box
                gold_stitch_mask = np.maximum(gold_stitch_mask, np.clip(arc_g * st_dots, 0.0, 1.0))
            else:
                in_welt = ((np.abs(uu - u_mid) <= 0.046) & (np.abs(vv - 0.775) <= 0.008)).astype(np.float32)
                wg = np.exp(-(((vv - 0.775) / 0.0024) ** 2)) * (np.abs(uu - u_mid) <= 0.046).astype(np.float32)
                h_micro += 0.16 * in_welt - 0.32 * wg
                ao -= 0.22 * wg
                alb_rgb -= (0.075 * wg)[:, :, None]

    if is_denim:
        # Authentic Vietnamese & Studio Reference Denim Wash (clean weave + vintage fade + contrast gold stitching;
        # physical macro/meso cloth folds are baked directly from the 28k-vert Blender 5.3 CLOTH simulation!):
        # 1) Diagonal roped chain-stitch bottom hem puckering
        roped_hem = np.sin((uu * 175.0 + vv * 95.0) * TAU) * np.exp(-(((vv - 0.056) / 0.012) ** 2))
        h_micro += 0.22 * roped_hem
        ao -= 0.12 * np.maximum(0.0, -roped_hem)
        alb_rgb += (0.075 * roped_hem)[:, :, None]

        # 2) Front panels: Vintage stone-washed thigh/knee highlight fade contrasting against deep indigo outseams/crotch
        for u_c, sgn in ((0.135, 1.0), (0.375, -1.0)):
            du_f = uu - u_c
            in_front_p = (np.abs(du_f) < 0.096).astype(np.float32)
            wash_thigh = (
                np.exp(-((du_f / 0.056) ** 2))
                * smoothstep(0.16, 0.34, vv)
                * (1.0 - smoothstep(0.64, 0.79, vv))
                * in_front_p
            )
            crotch_dark = np.exp(-(((vv - 0.63) / 0.075) ** 2)) * np.exp(-(((du_f + sgn * 0.055) / 0.055) ** 2)) * in_front_p
            alb_rgb[:, :, 0] += 0.128 * wash_thigh - 0.088 * crotch_dark
            alb_rgb[:, :, 1] += 0.124 * wash_thigh - 0.084 * crotch_dark
            alb_rgb[:, :, 2] += 0.106 * wash_thigh - 0.065 * crotch_dark
            rgh += 0.035 * wash_thigh

        # 3) Back panels: Subtle vintage seat fade
        for u_b in (0.625, 0.865):
            du_b = uu - u_b
            in_back_p = (np.abs(du_b) < 0.096).astype(np.float32)
            seat_fade = np.exp(-((du_b / 0.056) ** 2)) * np.exp(-(((vv - 0.68) / 0.085) ** 2)) * in_back_p
            alb_rgb += (0.062 * seat_fade)[:, :, None]

        # Composite warm tobacco-gold contrast denim topstitching (#E8A246 relative to blue denim tint!)
        gold_col = np.array([1.00, 0.74, 0.34], dtype=np.float32)[None, None, :]
        gm = np.clip(gold_stitch_mask, 0.0, 0.94)[:, :, None]
        alb_rgb = alb_rgb * (1.0 - gm) + gold_col * gm

    if style == "trousers":
        # Crisp vertical ironed press-crease down center of each front & back leg panel
        crease_band = ((vv >= 0.06) & (vv <= 0.83)).astype(np.float32)
        for uc in (0.135, 0.375, 0.625, 0.865):
            cd = uu - uc
            ridge = np.exp(-((cd / 0.0042) ** 2)) * crease_band
            h_meso += 0.34 * ridge
            rgh -= 0.06 * ridge
            alb_rgb += (0.042 * ridge)[:, :, None]
            ao -= 0.08 * np.exp(-(((np.abs(cd) - 0.0068) / 0.0040) ** 2)) * crease_band

    if style == "jogger":
        wb_rib = ((vv >= 0.875) | (vv <= 0.112)).astype(np.float32)
        rib_wave = np.sin(uu * 96.0 * TAU)
        h_micro += 0.28 * rib_wave * wb_rib
        ao -= 0.15 * (0.5 - 0.5 * rib_wave) * wb_rib
        alb_rgb -= (0.055 * (0.5 - 0.5 * rib_wave) * wb_rib)[:, :, None]

    if style == "skirt":
        pleat_band = smoothstep(0.84, 0.46, vv) * ((vv >= 0.05) & (vv <= 0.85)).astype(np.float32)
        u_circ = (uu - 0.03) / 0.94
        p_wave = 0.74 * np.sin(u_circ * 12.0 * TAU) + 0.26 * np.sin(u_circ * 24.0 * TAU + 0.35)
        h_macro += 0.34 * p_wave * pleat_band
        ao -= 0.18 * (0.5 - 0.5 * p_wave) * pleat_band
        alb_rgb -= (0.055 * (0.5 - 0.5 * p_wave) * pleat_band)[:, :, None]

    # Pack full-res 1024x1024 Albedo, Multi-Band Physical Normal & Cavity ORM images
    alb_rgba = np.ones((S, S, 4), dtype=np.float32)
    alb_rgba[:, :, :3] = np.clip(alb_rgb, 0.46, 1.0)

    nrm_rgba = _multiband_height_to_normal_rgba(h_macro, h_meso, h_micro, s_macro=26.0, s_meso=15.5, s_micro=3.8)

    orm_rgba = np.ones((S, S, 4), dtype=np.float32)
    orm_rgba[:, :, 0] = np.clip(ao, 0.46, 1.0)
    orm_rgba[:, :, 1] = np.clip(rgh, 0.32, 0.99)
    orm_rgba[:, :, 2] = 0.0

    prefix = f"{gender}_{style}_53"
    im_alb = _create_packed_image(f"T_{prefix}_albedo", alb_rgba, "sRGB")
    im_nrm = _create_packed_image(f"T_{prefix}_normal", nrm_rgba, "Non-Color")
    im_orm = _create_packed_image(f"T_{prefix}_orm", orm_rgba, "Non-Color")

    # Wire clean glTF-ready Principled BSDF + glTF Material Output (Occlusion)
    mat = bpy.data.materials.get(mat_name) or bpy.data.materials.new(name=mat_name)
    mat.use_backface_culling = False  # Double-sided safety for cuffs & hems
    if hasattr(mat, "surface_render_method"):
        mat.surface_render_method = "DITHERED"

    nt = mat.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)

    out_node = nt.nodes.new("ShaderNodeOutputMaterial")
    out_node.location = (500, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (160, 0)
    bsdf.inputs["Metallic"].default_value = 0.0
    if "Sheen Weight" in bsdf.inputs:
        bsdf.inputs["Sheen Weight"].default_value = 0.25
    nt.links.new(bsdf.outputs["BSDF"], out_node.inputs["Surface"])

    # Albedo
    n_alb = nt.nodes.new("ShaderNodeTexImage")
    n_alb.image = im_alb
    n_alb.location = (-360, 260)
    nt.links.new(n_alb.outputs["Color"], bsdf.inputs["Base Color"])

    # ORM -> Separate Color -> Green=Roughness, Blue*0=Metallic, Red=glTF Occlusion
    n_orm = nt.nodes.new("ShaderNodeTexImage")
    n_orm.image = im_orm
    n_orm.location = (-520, -20)
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    sep.location = (-240, -20)
    nt.links.new(n_orm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])

    mul_zero = nt.nodes.new("ShaderNodeMath")
    mul_zero.operation = "MULTIPLY"
    mul_zero.inputs[1].default_value = 0.0
    mul_zero.location = (-50, -80)
    nt.links.new(sep.outputs["Blue"], mul_zero.inputs[0])
    nt.links.new(mul_zero.outputs["Value"], bsdf.inputs["Metallic"])

    gltf_grp = bpy.data.node_groups.get("glTF Material Output")
    if gltf_grp is None:
        gltf_grp = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
        gltf_grp.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
        gltf_grp.nodes.new("NodeGroupOutput")
        gltf_grp.nodes.new("NodeGroupInput").location = (-200, 0)
    n_ao = nt.nodes.new("ShaderNodeGroup")
    n_ao.node_tree = gltf_grp
    n_ao.location = (180, -260)
    if "Occlusion" in n_ao.inputs:
        nt.links.new(sep.outputs["Red"], n_ao.inputs["Occlusion"])

    # Normal Map (OpenGL)
    n_nrm = nt.nodes.new("ShaderNodeTexImage")
    n_nrm.image = im_nrm
    n_nrm.location = (-520, -320)
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.location = (-180, -320)
    nmap.inputs["Strength"].default_value = 0.95
    nt.links.new(n_nrm.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    return mat


def ensure_simple_pbr_material(name, base_rgba, roughness=0.45, metallic=0.0, sheen=0.0):
    mat = bpy.data.materials.get(name)
    if mat is None:
        mat = bpy.data.materials.new(name=name)
    mat.use_backface_culling = False
    if hasattr(mat, "surface_render_method"):
        mat.surface_render_method = "DITHERED"
    nt = mat.node_tree
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        for n in list(nt.nodes):
            nt.nodes.remove(n)
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    # Only override unlinked inputs so existing leather normal/roughness maps stay wired!
    if not bsdf.inputs["Base Color"].is_linked:
        bsdf.inputs["Base Color"].default_value = base_rgba
    if not bsdf.inputs["Roughness"].is_linked:
        bsdf.inputs["Roughness"].default_value = roughness
    if not bsdf.inputs["Metallic"].is_linked:
        bsdf.inputs["Metallic"].default_value = metallic
    if sheen > 0 and "Sheen Weight" in bsdf.inputs and not bsdf.inputs["Sheen Weight"].is_linked:
        bsdf.inputs["Sheen Weight"].default_value = sheen
    mat.diffuse_color = base_rgba
    mat.roughness = roughness
    mat.metallic = metallic
    return mat


# ==============================================================================
# 2. AVATAR BODY, HAIR, UNDERWEAR & DRESS CLEANUP / UPGRADE
# ==============================================================================

def _kdtree_weld_map(coords, tol=1.8e-4):
    """Exact bucket-free spatial union-find welding via KDTree (zero half-grid split artifacts!)."""
    n = len(coords)
    kd = KDTree(n)
    for i in range(n):
        kd.insert(Vector((float(coords[i, 0]), float(coords[i, 1]), float(coords[i, 2]))), i)
    kd.balance()
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i in range(n):
        ri = find(i)
        pt = Vector((float(coords[i, 0]), float(coords[i, 1]), float(coords[i, 2])))
        for _co, j, _d in kd.find_range(pt, tol):
            if j > i:
                rj = find(j)
                if ri != rj:
                    parent[rj] = ri
    roots = [find(i) for i in range(n)]
    remap = {}
    wid = np.empty(n, dtype=np.int64)
    next_id = 0
    for i, r in enumerate(roots):
        if r not in remap:
            remap[r] = next_id
            next_id += 1
        wid[i] = remap[r]
    return wid, next_id


def upgrade_human_body_and_perms(gender):
    """Refine Human_Body surface smoothness and welded custom normals across UV seams while preserving
    100% of original polygons, skin patches, shape keys, and facial/hand/nail features (0 holes!)."""
    bod = bpy.data.objects["Human_Body"]
    me = bod.data

    for m in me.materials:
        if m:
            m.use_backface_culling = False

    nail_slots = {i for i, m in enumerate(me.materials) if m and "nail" in m.name.lower()}

    # 1) Capture PER-FACE imported glTF outward corner normals BEFORE bmesh.to_mesh
    n_polys = len(me.polygons)
    n_init_loops = len(me.loops)
    init_face_outward = np.zeros((n_polys, 3), dtype=np.float64)
    if n_init_loops > 0 and n_polys > 0:
        cn = np.empty(n_init_loops * 3, dtype=np.float32)
        me.corner_normals.foreach_get("vector", cn)
        cn = cn.reshape(-1, 3)
        for pi, poly in enumerate(me.polygons):
            sub = cn[poly.loop_start : poly.loop_start + poly.loop_total]
            avg = sub.mean(axis=0)
            ln = float(np.linalg.norm(avg))
            if ln > 1e-6:
                init_face_outward[pi] = avg / ln

    # 2) Repair reversed-winding Tripo faces in-place WITHOUT deleting ANY skin faces or vertices!
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    for fi, f in enumerate(bm.faces):
        if fi < n_polys and f.calc_area() > 1e-10:
            f.normal_update()
            ref_n = Vector(init_face_outward[fi])
            if ref_n.length > 1e-4 and f.normal.dot(ref_n) < -0.15:
                f.normal_flip()
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()

    # 3) Exact-coincidence KDTree-welded Volume-Preserving Taubin Smoothing WITH strict open-boundary lock
    n_verts = len(me.vertices)
    P = np.empty(n_verts * 3, dtype=np.float64)
    me.vertices.foreach_get("co", P)
    P = P.reshape(-1, 3)

    is_nail_vert = np.zeros(n_verts, dtype=bool)
    if nail_slots:
        for poly in me.polygons:
            if poly.material_index in nail_slots:
                for vi in poly.vertices:
                    is_nail_vert[vi] = True

    wid, W = _kdtree_weld_map(P, tol=2.0e-5)
    Q = np.zeros((W, 3), dtype=np.float64)
    np.add.at(Q, wid, P)
    Q /= np.bincount(wid, minlength=W)[:, None]

    nail_w = np.zeros(W, dtype=bool)
    np.logical_or.at(nail_w, wid, is_nail_vert)

    nb = [set() for _ in range(W)]
    edge_use = {}
    for poly in me.polygons:
        vs = [int(wid[vi]) for vi in poly.vertices]
        m = len(vs)
        for k in range(m):
            a, b = vs[k], vs[(k + 1) % m]
            if a != b:
                nb[a].add(b)
                nb[b].add(a)
                ek = (a, b) if a < b else (b, a)
                edge_use[ek] = edge_use.get(ek, 0) + 1

    # Lock any welded vertex on an open/unwelded UV or chart boundary edge so ZERO gaps can ever open!
    boundary_w = np.zeros(W, dtype=bool)
    for (a, b), cnt in edge_use.items():
        if cnt == 1:
            boundary_w[a] = True
            boundary_w[b] = True

    qx, qy, qz = Q[:, 0], Q[:, 1], Q[:, 2]
    abs_x = np.abs(qx)
    face_protect = smoothstep(1.46, 1.52, qz) * smoothstep(0.02, -0.025, qy)
    skull_soft = smoothstep(1.48, 1.55, qz) * (1.0 - face_protect) * 0.22
    hand_protect = smoothstep(0.195, 0.225, abs_x) * (1.0 - smoothstep(0.90, 0.98, qz))
    foot_protect = 1.0 - smoothstep(0.075, 0.115, qz)

    base_w = 0.38 * np.ones(W, dtype=np.float64)
    if gender == "male":
        torso_boost = (
            smoothstep(0.76, 0.84, qz)
            * (1.0 - smoothstep(1.34, 1.42, qz))
            * (1.0 - smoothstep(0.165, 0.205, abs_x))
        )
        base_w = np.maximum(base_w, 0.70 * torso_boost)

    w = base_w * (1.0 - smoothstep(1.46, 1.53, qz)) + skull_soft
    w *= (1.0 - face_protect) * (1.0 - hand_protect) * (1.0 - foot_protect)
    w[nail_w] = 0.0
    w[boundary_w] = 0.0

    active_idx = np.where(w > 1e-3)[0]
    nbl = {i: np.array(sorted(nb[i]), dtype=np.int64) for i in active_idx if len(nb[i]) >= 2}
    active_idx = np.array(sorted(nbl.keys()), dtype=np.int64)

    X = Q.copy()
    n_iters = 8 if gender == "male" else 6
    for _ in range(n_iters):
        for lam in (0.44, -0.456):
            L = np.zeros_like(X)
            for i in active_idx:
                L[i] = X[nbl[i]].mean(axis=0) - X[i]
            X[active_idx] += lam * w[active_idx, None] * L[active_idx]

    delta_P = (X - Q)[wid]
    new_P = (P + delta_P).astype(np.float32)

    if me.shape_keys and len(me.shape_keys.key_blocks) > 0:
        # Apply the exact surface refinement delta to Basis and all shape keys (preserving morph deltas 100%!)
        for kb in me.shape_keys.key_blocks:
            kp = np.empty(n_verts * 3, dtype=np.float32)
            kb.data.foreach_get("co", kp)
            kp = (kp.reshape(-1, 3) + delta_P).astype(np.float32)
            kb.data.foreach_set("co", kp.ravel())
            kb.value = 0.0
    me.vertices.foreach_set("co", new_P.ravel())

    # 4) Seamless welded custom vertex normals across UV borders (oriented strictly with outward glTF reference)
    me.polygons.foreach_set("use_smooth", np.ones(len(me.polygons), dtype=bool))
    me.update()
    WN = np.zeros((W, 3), dtype=np.float64)
    for pi, poly in enumerate(me.polygons):
        vs = poly.vertices
        if len(vs) < 3:
            continue
        ref = init_face_outward[pi] if pi < n_polys else np.zeros(3)
        p0 = X[wid[vs[0]]]
        for k in range(1, len(vs) - 1):
            p1 = X[wid[vs[k]]]
            p2 = X[wid[vs[k + 1]]]
            fn = np.cross(p1 - p0, p2 - p0)
            if np.dot(fn, ref) < 0.0:
                fn = -fn
            WN[wid[vs[0]]] += fn
            WN[wid[vs[k]]] += fn
            WN[wid[vs[k + 1]]] += fn
    wn_norm = np.linalg.norm(WN, axis=1, keepdims=True)
    orig_vn = np.empty(n_verts * 3, dtype=np.float32)
    me.vertices.foreach_get("normal", orig_vn)
    orig_vn = orig_vn.reshape(-1, 3)
    WN_unit = np.where(wn_norm > 1e-10, WN / np.maximum(wn_norm, 1e-10), 0.0)
    custom_vn = WN_unit[wid].astype(np.float32)
    fallback_mask = is_nail_vert | (np.linalg.norm(custom_vn, axis=1) < 0.5)
    custom_vn[fallback_mask] = orig_vn[fallback_mask]
    me.normals_split_custom_set_from_vertices([tuple(v) for v in custom_vn])

    # 5) Enforce zero poke-through on Perm_Underwear and Full_Dress against upgraded Human_Body
    for aux_name, min_gap in [("Perm_Underwear", 0.0032), ("Full_Dress", 0.0048)]:
        aux = bpy.data.objects.get(aux_name)
        if aux and aux.type == "MESH":
            enforce_garment_clearance(aux, bod, min_gap=min_gap, exclude_hands=True)


# ==============================================================================
# 3. CRISP MODERN MINIMALIST STUDIO FOOTWEAR (`Perm_Shoes`)
# ==============================================================================

def _assign_box_uv(f, uv_layer, u0, v0, u1, v1):
    """Assign non-zero rectangular/fan UV coordinates to any 3- or 4-vertex trim face (0 zero-area UVs!)."""
    pts = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
    for idx, lp in enumerate(f.loops):
        lp[uv_layer].uv = pts[idx % 4]


def build_studio_shoes(gender):
    """Upgrade Perm_Shoes to crisp modern minimalist footwear with 0 z-fighting & 0 zero-area UVs:
      - Male: Refine & upgrade the sculpted leather court sneakers (smooth rounded toe bumper removing
              the two blocky front notches, deduplicate faces, separate Left/Right UVs, enforce ankle clearance).
      - Female: Build sleek closed rounded-almond-toe minimalist calfskin leather loafers with low stacked
                walnut block heel & brushed-brass horsebit clasp (Shoe_NudeLeather, Shoe_WoodHeel, Trim_Brass).
    """
    bod = bpy.data.objects["Human_Body"]
    bme = bod.data
    bco = np.empty(len(bme.vertices) * 3, dtype=np.float32)
    bme.vertices.foreach_get("co", bco)
    bco = bco.reshape(-1, 3)

    if gender == "male" and "Perm_Shoes" in bpy.data.objects:
        shoes = bpy.data.objects["Perm_Shoes"]
        sme = shoes.data
        ensure_simple_pbr_material("Shoe_WhiteLeather", (0.94, 0.935, 0.92, 1.0), roughness=0.36, metallic=0.0)
        ensure_simple_pbr_material("Shoe_Sole", (0.89, 0.88, 0.855, 1.0), roughness=0.56, metallic=0.0)
        ensure_simple_pbr_material("Shoe_Outsole", (0.22, 0.21, 0.20, 1.0), roughness=0.78, metallic=0.0)
        ensure_simple_pbr_material("Shoe_Lace", (0.96, 0.96, 0.95, 1.0), roughness=0.84, metallic=0.0)
        ensure_simple_pbr_material("Shoe_Lining", (0.78, 0.75, 0.71, 1.0), roughness=0.72, metallic=0.0)
        ensure_simple_pbr_material("Trim_Silver", (0.86, 0.88, 0.90, 1.0), roughness=0.22, metallic=0.94)

        # Smooth out the blocky front toe-bumper notches on Male's sneaker cupsole (y < -0.10, z in 0.003..0.042)
        n_sv = len(sme.vertices)
        SP = np.empty(n_sv * 3, dtype=np.float64)
        sme.vertices.foreach_get("co", SP)
        SP = SP.reshape(-1, 3)

        wid, W = _kdtree_weld_map(SP, tol=1.5e-4)
        Q = np.zeros((W, 3), dtype=np.float64)
        np.add.at(Q, wid, SP)
        Q /= np.bincount(wid, minlength=W)[:, None]

        nb = [set() for _ in range(W)]
        edge_cnt = {}
        for poly in sme.polygons:
            vs = [int(wid[vi]) for vi in poly.vertices]
            for k in range(len(vs)):
                a, b = vs[k], vs[(k + 1) % len(vs)]
                if a != b:
                    nb[a].add(b)
                    nb[b].add(a)
                    ek = (a, b) if a < b else (b, a)
                    edge_cnt[ek] = edge_cnt.get(ek, 0) + 1

        bnd_s = np.zeros(W, dtype=bool)
        for (a, b), cnt in edge_cnt.items():
            if cnt == 1:
                bnd_s[a] = True
                bnd_s[b] = True

        # Smooth ONLY the front rubber cupsole bumper notches (Shoe_Sole, y < -0.10, z < 0.036) with boundary lock!
        w_toe = smoothstep(-0.085, -0.130, Q[:, 1]) * smoothstep(0.002, 0.007, Q[:, 2]) * (1.0 - smoothstep(0.032, 0.042, Q[:, 2])) * 0.78
        w_toe[bnd_s] = 0.0
        act = [i for i in range(W) if w_toe[i] > 1e-3 and len(nb[i]) >= 2]
        nbl = {i: np.array(sorted(nb[i]), dtype=np.int64) for i in act}
        X = Q.copy()
        for _ in range(10):
            for lam in (0.45, -0.462):
                L = np.zeros_like(X)
                for i in act:
                    L[i] = X[nbl[i]].mean(axis=0) - X[i]
                X[act] += lam * w_toe[act, None] * L[act]

        new_SP = (SP + (X - Q)[wid]).astype(np.float32)
        sme.vertices.foreach_set("co", new_SP.ravel())

        # Clean degenerate/duplicate faces + separate Left/Right UVs + 0 zero-area UVs (NO body denting!)
        bm_s = bmesh.new()
        bm_s.from_mesh(sme)
        bm_s.verts.ensure_lookup_table()
        bm_s.faces.ensure_lookup_table()
        drop_f = [f for f in bm_s.faces if f.calc_area() < 1e-9]
        if drop_f:
            bmesh.ops.delete(bm_s, geom=drop_f, context="FACES")
        uv_l = bm_s.loops.layers.uv.active or bm_s.loops.layers.uv.new("UVMap")
        for fi, f in enumerate(bm_s.faces):
            c = f.calc_center_median()
            u_base = 0.02 if c.x >= 0 else 0.52
            pts = [lp[uv_l].uv.copy() for lp in f.loops]
            area2 = abs(sum(pts[i].x * pts[(i + 1) % len(pts)].y - pts[(i + 1) % len(pts)].x * pts[i].y for i in range(len(pts))))
            if area2 < 1e-8:
                bu = u_base + 0.01 + (fi % 40) * 0.01
                bv = 0.02 + ((fi // 40) % 40) * 0.02
                _assign_box_uv(f, uv_l, bu, bv, bu + 0.006, bv + 0.006)
            else:
                for lp in f.loops:
                    u_old = min(0.99, max(0.01, lp[uv_l].uv.x))
                    v_old = min(0.99, max(0.01, lp[uv_l].uv.y))
                    lp[uv_l].uv = (u_base + 0.45 * u_old, v_old)
            f.smooth = True
        bm_s.to_mesh(sme)
        bm_s.free()
        sme.update()
        return shoes

    # FEMALE: Minimalist White Leather Court Sneakers matching Reference Photo 2 (`media_1797529096571_1097c02c.jpg`)!
    if gender == "female":
        return vn_char.build_female_white_court_sneakers(bod)

    lfoot = bco[(bco[:, 0] > 0.01) & (bco[:, 2] < 0.105)]
    fx_min, fx_max = float(lfoot[:, 0].min()), float(lfoot[:, 0].max())
    fy_min, fy_max = float(lfoot[:, 1].min()), float(lfoot[:, 1].max())
    fx_mid = 0.5 * (fx_min + fx_max)

    foot_kd = KDTree(len(lfoot))
    for idx, pt in enumerate(lfoot):
        foot_kd.insert(Vector((float(pt[0]), float(pt[1]), float(pt[2]))), idx)
    foot_kd.balance()

    old_shoes = bpy.data.objects.get("Perm_Shoes")
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    mat_names = ["Shoe_NudeLeather", "Shoe_WoodHeel", "Trim_Brass"]
    ensure_simple_pbr_material("Shoe_NudeLeather", (0.85, 0.74, 0.65, 1.0), roughness=0.34, metallic=0.0)
    ensure_simple_pbr_material("Shoe_WoodHeel", (0.21, 0.13, 0.08, 1.0), roughness=0.42, metallic=0.0)
    ensure_simple_pbr_material("Trim_Brass", (0.86, 0.70, 0.34, 1.0), roughness=0.23, metallic=0.94)
    IDX_UPPER, IDX_SOLE, IDX_METAL = 0, 1, 2

    def loafer_last_xy(theta_arr, side_sign, y_toe, y_heel, half_w_fore, cx_base):
        """True smooth superellipse rounded-almond loafer contour (|cos t|^0.82 -> lush rounded toe, ZERO cusp!)."""
        c_t = np.cos(theta_arr)   # +1 lateral, -1 medial
        s_t = np.sin(theta_arr)   # -1 toe, +1 heel
        u01 = 0.5 * (s_t + 1.0)   # 0 at toe, 1 at heel
        y = y_toe + u01 * (y_heel - y_toe)

        # Smooth superellipse width: |cos t|^0.74 gives a fuller rounded almond toe box covering the medial big toe!
        lat_shape = np.sign(c_t) * (np.maximum(1e-6, np.abs(c_t)) ** 0.74)
        half_w = half_w_fore * (1.0 - 0.18 * smoothstep(0.45, 0.96, u01))
        arch_in = 0.0040 * np.exp(-(((u01 - 0.60) / 0.17) ** 2)) * np.maximum(0.0, -c_t)
        dx = lat_shape * half_w + arch_in
        x = side_sign * (cx_base + dx)
        return x, y, u01, c_t

    N_SEG = 56
    thetas = np.linspace(0.0, TAU, N_SEG, endpoint=False)

    for side_sign in (1.0, -1.0):
        u_off = 0.02 if side_sign > 0 else 0.52

        def add_ring(xs, ys, zs):
            pts = [bm.verts.new((float(xs[k]), float(ys[k]), float(zs[k]))) for k in range(N_SEG)]
            if side_sign < 0:
                pts.reverse()
            return pts

        def bridge_rings(r_low, r_high, mat_idx, v0, v1):
            n = len(r_low)
            for k in range(n):
                kn = (k + 1) % n
                f = bm.faces.new((r_low[k], r_low[kn], r_high[kn], r_high[k]))
                f.material_index = mat_idx
                f.smooth = True
                u0 = u_off + 0.44 * (k / float(n))
                u1 = u_off + 0.44 * ((k + 1) / float(n))
                f.loops[0][uv_layer].uv = (u0, v0)
                f.loops[1][uv_layer].uv = (u1, v0)
                f.loops[2][uv_layer].uv = (u1, v1)
                f.loops[3][uv_layer].uv = (u0, v1)

        def cap_ring(ring, mat_idx, flip=False, v_center=0.10):
            cx_c = sum(v.co.x for v in ring) / len(ring)
            cy_c = sum(v.co.y for v in ring) / len(ring)
            cz_c = sum(v.co.z for v in ring) / len(ring)
            cv = bm.verts.new((cx_c, cy_c, cz_c))
            n = len(ring)
            for k in range(n):
                kn = (k + 1) % n
                tri = (ring[kn], ring[k], cv) if flip else (ring[k], ring[kn], cv)
                f = bm.faces.new(tri)
                f.material_index = mat_idx
                f.smooth = True
                a0 = TAU * (k / float(n))
                a1 = TAU * ((k + 1) / float(n))
                p_uv = [
                    (u_off + 0.22 + 0.06 * math.cos(a0), v_center + 0.06 * math.sin(a0)),
                    (u_off + 0.22 + 0.06 * math.cos(a1), v_center + 0.06 * math.sin(a1)),
                    (u_off + 0.22, v_center),
                ]
                if flip:
                    p_uv[0], p_uv[1] = p_uv[1], p_uv[0]
                for lp, uv_pt in zip(f.loops, p_uv):
                    lp[uv_layer].uv = uv_pt

        y_toe, y_heel = fy_min - 0.018, fy_max + 0.009
        hw_fore = max(0.0485, 0.5 * (fx_max - fx_min) + 0.0075)
        cx_b = fx_mid

        xs_s, ys_s, u01, c_t = loafer_last_xy(thetas, side_sign, y_toe, y_heel, hw_fore + 0.0022, cx_b)
        arch_rise = 0.018 * smoothstep(0.42, 0.75, u01)
        z_sole_bot = arch_rise * (1.0 - smoothstep(0.66, 0.72, u01))
        z_sole_top = 0.0070 + arch_rise

        r_bot = add_ring(xs_s * 0.985, ys_s, z_sole_bot)
        r_welt = add_ring(xs_s, ys_s, z_sole_top)
        cap_ring(r_bot, IDX_SOLE, flip=True, v_center=0.08)
        bridge_rings(r_bot, r_welt, IDX_SOLE, 0.16, 0.26)

        # ANKLE-CENTERED POLAR SHOE-LAST UPPER:
        # Interpolate smoothly from sole welt (frac=0) to the oval ankle collar ring (frac=1) centered around
        # Female's ankle shaft! That sweeps the forefoot vamp smoothly backward as parallel quad strips with
        # ZERO center ridge and ZERO fan triangles on the toe box!
        lank = bco[(bco[:, 0] > 0.01) & (bco[:, 2] >= 0.065) & (bco[:, 2] <= 0.088)]
        ax_mid = float(np.median(lank[:, 0])) if len(lank) else fx_mid
        ay_mid = float(np.median(lank[:, 1])) if len(lank) else (y_heel - 0.042)
        rx_col = (0.5 * (float(lank[:, 0].max()) - float(lank[:, 0].min())) if len(lank) else 0.026) + 0.0045
        ry_col = (0.5 * (float(lank[:, 1].max()) - float(lank[:, 1].min())) if len(lank) else 0.032) + 0.0075

        xs_col = side_sign * (ax_mid + rx_col * c_t)
        ys_col = ay_mid + ry_col * np.sin(thetas)
        # Loafer tongue peak in front (sin=-1 -> z=0.076), low sleek sides (c_t=±1 -> z=0.062), heel counter (sin=+1 -> z=0.082)
        s_t = np.sin(thetas)
        z_col = 0.070 + 0.009 * np.maximum(0.0, s_t) + 0.007 * np.maximum(0.0, -s_t) - 0.007 * (c_t * c_t)

        upper_rings = [r_welt]
        for frac, v_uv in [(0.26, 0.40), (0.54, 0.54), (0.80, 0.68), (1.00, 0.80)]:
            # Bulge outward gently at low frac (rounded toe box wall!) before sweeping smoothly to ankle collar
            wall_dome = math.sin(frac * math.pi)
            ease_xy = frac ** 1.18
            xs_u = (1.0 - ease_xy) * xs_s + ease_xy * xs_col
            ys_u = (1.0 - ease_xy) * ys_s + ease_xy * ys_col
            # Convex rounded toe box & smooth arched vamp profile
            vamp_arch = 0.0175 * wall_dome * (1.0 - 0.50 * u01)
            zs_u = (1.0 - (frac ** 0.74)) * z_sole_top + (frac ** 0.74) * z_col + vamp_arch

            for k in range(N_SEG):
                if frac < 0.88 and u01[k] < 0.58:
                    lx, ly, lz = abs(float(xs_u[k])), float(ys_u[k]), float(zs_u[k])
                    co_near, _, dist = foot_kd.find(Vector((lx, ly, lz)))
                    if dist < 0.016 and lz < co_near.z + 0.0045:
                        zs_u[k] = co_near.z + 0.0045

            r_cur = add_ring(xs_u, ys_u, zs_u)
            bridge_rings(upper_rings[-1], r_cur, IDX_UPPER, v_uv - 0.12, v_uv)
            upper_rings.append(r_cur)

        # Rolled inner ankle collar tucked 3mm inward & 10mm down inside the ankle shaft (hidden inside leg!)
        xs_in = side_sign * (ax_mid + max(0.010, rx_col - 0.0032) * c_t)
        ys_in = ay_mid + max(0.012, ry_col - 0.0032) * s_t
        r_in = add_ring(xs_in, ys_in, z_col - 0.008)
        bridge_rings(upper_rings[-1], r_in, IDX_UPPER, 0.80, 0.88)
        cap_ring(r_in, IDX_UPPER, flip=False, v_center=0.92)

        # Sleek Brushed-Brass Horsebit Clasp seated cleanly across the arched loafer vamp
        k_front = int(np.argmin(s_t))
        by = 0.46 * float(ys_s[k_front]) + 0.54 * float(ys_col[k_front])
        bz = 0.42 * float(z_sole_top[k_front]) + 0.58 * float(z_col[k_front]) + 0.0125
        bx_c = side_sign * cx_b
        bar_f, bar_b = [], []
        for si in range(7):
            sf = -1.0 + 2.0 * (si / 6.0)
            az = bz - 0.0042 * (sf * sf)
            px = bx_c + sf * 0.0165
            bar_f.append(bm.verts.new((px, by - 0.0022, az)))
            bar_b.append(bm.verts.new((px, by + 0.0022, az + 0.0008)))
        for si in range(6):
            f = bm.faces.new((bar_f[si], bar_f[si + 1], bar_b[si + 1], bar_b[si]))
            f.material_index = IDX_METAL
            f.smooth = True
            bu = u_off + 0.36 + si * 0.01
            _assign_box_uv(f, uv_layer, bu, 0.96, bu + 0.008, 0.98)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    new_me = bpy.data.meshes.new("Perm_Shoes_53")
    for mn in mat_names:
        new_me.materials.append(bpy.data.materials[mn])
    bm.to_mesh(new_me)
    bm.free()

    if old_shoes is None:
        old_shoes = bpy.data.objects.new("Perm_Shoes", new_me)
        bpy.context.scene.collection.objects.link(old_shoes)
    else:
        old_me = old_shoes.data
        old_shoes.data = new_me
        if old_me.users == 0:
            bpy.data.meshes.remove(old_me)
    old_shoes.matrix_world.identity()
    new_me.update()

    # Guarantee 0 toe/instep poke-through: verify every foot vertex (z < 0.064) sits strictly inside the loafer upper!
    for _pass in range(2):
        bpy.context.view_layer.update()
        bm_sh = bmesh.new()
        bm_sh.from_mesh(new_me)
        bvh_sh = BVHTree.FromBMesh(bm_sh)
        bm_sh.free()

        poked_foot = []
        for fv in bme.vertices:
            fp = fv.co
            if fp.z > 0.064 or fp.z < 0.004:
                continue
            fn = fv.normal.normalized()
            if fn.length < 1e-4 or fn.z < -0.55:
                continue
            hit_o, loc_o, _, _ = bvh_sh.ray_cast(fp, fn, 0.06)
            hit_i, loc_i, _, _ = bvh_sh.ray_cast(fp, -fn, 0.04)
            if (hit_i and (not hit_o or (loc_i - fp).length < (loc_o - fp).length)) or (hit_o and (loc_o - fp).length < 0.0022):
                poked_foot.append((fp.copy(), fn.copy()))
        if not poked_foot:
            break
        for sv in new_me.vertices:
            if sv.co.z < 0.0065:
                continue  # Keep flat ground outsole intact
            best_push = Vector((0.0, 0.0, 0.0))
            for fp, fn in poked_foot:
                d = (sv.co - fp).length
                if d < 0.022:
                    w_p = 1.0 - (d / 0.022)
                    push = fn * (0.0042 * w_p)
                    if push.length > best_push.length:
                        best_push = push
            if best_push.length > 0.0:
                sv.co += best_push
                if sv.co.z < 0.007:
                    sv.co.z = 0.007
        new_me.update()

    return old_shoes


# ==============================================================================
# 4. ANATOMICAL BODY ENVELOPE & QUAD-SADDLE TAILORED LOWER-BODY GARMENT BUILDER
# ==============================================================================

def _is_arm_or_hand_vert(x, z, gender):
    """True if (x, z) belongs to hanging arms/elbows/hands rather than torso/hips/legs!"""
    ax = abs(x)
    if z <= 0.66:
        return False
    if gender == "male":
        # Male waist at z=0.96..1.12 has |x| <= 0.138 (elbows sit at |x| >= 0.172!); hips z=0.66..0.96 have |x| <= 0.174
        lim = 0.148 if z >= 0.94 else (0.160 if z >= 0.86 else 0.182)
        return ax > lim
    else:
        lim = 0.138 if z >= 0.96 else (0.166 if z >= 0.82 else 0.176)
        return ax > lim


class BodyLowerProfiler:
    """Measures exact smooth anatomical cross-sections of Human_Body across Z slices
    (excluding hanging arms/elbows/hands!) for precision tailored garment drafting."""

    def __init__(self, bod, gender):
        self.bod = bod
        self.gender = gender
        me = bod.data
        co = np.empty(len(me.vertices) * 3, dtype=np.float32)
        me.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3)

        keep = np.array(
            [(0.05 <= float(p[2]) <= 1.16) and not _is_arm_or_hand_vert(float(p[0]), float(p[2]), gender) for p in co],
            dtype=bool,
        )
        self.pts = co[keep].astype(np.float64)

        self.z_crotch = 0.790 if gender == "male" else 0.812
        self.z_waist = 1.056 if gender == "male" else 1.100

        # Build BVHTree of lower body ONLY (pelvis + legs, excluding hanging hands) for true poke checks & clearance
        bm_low = bmesh.new()
        bm_low.from_mesh(me)
        bm_low.verts.ensure_lookup_table()
        hand_verts = [v for v in bm_low.verts if _is_arm_or_hand_vert(v.co.x, v.co.z, gender) or v.co.z > 1.18]
        if hand_verts:
            bmesh.ops.delete(bm_low, geom=hand_verts, context="VERTS")
        self.bvh_low = BVHTree.FromBMesh(bm_low)
        self.low_verts = np.array([[v.co.x, v.co.y, v.co.z] for v in bm_low.verts], dtype=np.float64)
        self.kd_low = KDTree(len(self.low_verts))
        for idx, p in enumerate(self.low_verts):
            self.kd_low.insert(Vector((float(p[0]), float(p[1]), float(p[2]))), idx)
        self.kd_low.balance()
        bm_low.free()

    def leg_center(self, z):
        """(cx_pos, cy) of Left leg (x > 0) at height z."""
        band = self.pts[(np.abs(self.pts[:, 2] - z) < 0.022) & (self.pts[:, 0] > 0.004)]
        if len(band) < 8:
            band = self.pts[(np.abs(self.pts[:, 2] - z) < 0.045) & (self.pts[:, 0] > 0.004)]
        cx = 0.5 * (float(np.percentile(band[:, 0], 5)) + float(np.percentile(band[:, 0], 95)))
        cy = 0.5 * (float(np.percentile(band[:, 1], 5)) + float(np.percentile(band[:, 1], 95)))
        return cx, cy

    def leg_polar_radii(self, z, angles):
        """Smooth polar envelope around Left leg center (cx, cy) at height z for given angles."""
        cx, cy = self.leg_center(z)
        band = self.pts[(np.abs(self.pts[:, 2] - z) < 0.024) & (self.pts[:, 0] > 0.002)]
        dx = band[:, 0] - cx
        dy = band[:, 1] - cy
        ang = np.arctan2(dy, dx)
        rad = np.hypot(dx, dy)

        out = np.zeros(len(angles), dtype=np.float64)
        for i, a in enumerate(angles):
            da = np.abs(((ang - a + math.pi) % TAU) - math.pi)
            sel = rad[da < 0.34]
            if len(sel) > 0:
                out[i] = float(np.percentile(sel, 97))
            else:
                out[i] = float(np.percentile(rad, 85))
        if len(out) >= 5:
            pad = np.pad(out, 2, mode="wrap")
            smooth_r = 0.12 * pad[:-4] + 0.24 * pad[1:-3] + 0.28 * pad[2:-2] + 0.24 * pad[3:-1] + 0.12 * pad[4:]
            return cx, cy, np.maximum(out * 0.985, smooth_r)
        return cx, cy, out

    def pelvis_polar_radii(self, z, angles):
        """True Cartesian-oval pelvis cross-section (preserves exact hip width vs front-back depth
        ratio without radial circular inflation, while bridging the narrow back gluteal cleft!)."""
        band = self.pts[np.abs(self.pts[:, 2] - z) < 0.020]
        if len(band) < 12:
            band = self.pts[np.abs(self.pts[:, 2] - z) < 0.040]
        cy = 0.5 * (float(np.percentile(band[:, 1], 3)) + float(np.percentile(band[:, 1], 97)))
        rx_max = float(np.percentile(np.abs(band[:, 0]), 98.5))
        y_front = float(np.percentile(band[:, 1], 2.0)) - cy   # negative (-Y is front)
        y_back = float(np.percentile(band[:, 1], 98.0)) - cy   # positive (+Y is back)

        dx = band[:, 0]
        dy = band[:, 1] - cy
        ang = np.arctan2(dy, dx)
        rad = np.hypot(dx, dy)

        # Asymmetric superellipse envelope guarantees smooth convex bridge across gluteal cleft & pubic dip
        # without EVER inflating front/back depth toward lateral hip width!
        ry_dir = np.where(np.sin(angles) < 0.0, abs(y_front), abs(y_back))
        r_oval = (rx_max * ry_dir) / np.sqrt((ry_dir * np.cos(angles)) ** 2 + (rx_max * np.sin(angles)) ** 2 + 1e-12)

        raw = np.zeros(len(angles), dtype=np.float64)
        for i, a in enumerate(angles):
            a_sym = math.pi - a
            da1 = np.abs(((ang - a + math.pi) % TAU) - math.pi)
            da2 = np.abs(((ang - a_sym + math.pi) % TAU) - math.pi)
            sel = np.concatenate([rad[da1 < 0.18], rad[da2 < 0.18]])
            raw[i] = float(np.percentile(sel, 96)) if len(sel) > 0 else float(r_oval[i])

        # Bridge cleft dips smoothly up to r_oval while capping any outlier at r_oval * 1.04
        merged = np.minimum(np.maximum(raw, r_oval * 0.97), r_oval * 1.05)
        if len(merged) >= 7:
            # Smooth in Cartesian XY (NOT radial max!) so oval aspect ratio stays 100% true!
            xs = merged * np.cos(angles)
            ys = merged * np.sin(angles)
            for _ in range(3):
                px = np.pad(xs, 1, mode="wrap")
                py = np.pad(ys, 1, mode="wrap")
                xs = 0.22 * px[:-2] + 0.56 * px[1:-1] + 0.22 * px[2:]
                ys = 0.22 * py[:-2] + 0.56 * py[1:-1] + 0.22 * py[2:]
            merged = np.maximum(np.hypot(xs, ys), raw * 0.985)
        return cy, merged


def _add_trim_belt(bm, uv_layer, profiler, z_belt_mid, belt_h, ease_belt, idx_leather, idx_brass, idx_loops=None, add_rivets=False):
    """Add a sculpted 3D leather belt (Trim_Leather), rectangular frame buckle + prong (Trim_Brass),
    5 structured belt loops, and optional denim brass rivets."""
    N = 72
    angs = np.linspace(0.0, TAU, N, endpoint=False)
    cy, r_body = profiler.pelvis_polar_radii(z_belt_mid, angs)
    r_in = r_body + ease_belt + 0.0014
    r_out = r_in + 0.0028

    z0 = z_belt_mid - belt_h * 0.5
    z1 = z_belt_mid + belt_h * 0.5

    ring_bi = [bm.verts.new((float(r_in[k] * math.cos(angs[k])), float(cy + r_in[k] * math.sin(angs[k])), z0)) for k in range(N)]
    ring_bo = [bm.verts.new((float(r_out[k] * math.cos(angs[k])), float(cy + r_out[k] * math.sin(angs[k])), z0)) for k in range(N)]
    ring_to = [bm.verts.new((float(r_out[k] * math.cos(angs[k])), float(cy + r_out[k] * math.sin(angs[k])), z1)) for k in range(N)]
    ring_ti = [bm.verts.new((float(r_in[k] * math.cos(angs[k])), float(cy + r_in[k] * math.sin(angs[k])), z1)) for k in range(N)]

    # Belt mapped into dedicated non-overlapping UV band V in [0.954..0.986] (0 overlap with leg panels!)
    for r_a, r_b, v0, v1 in [
        (ring_bi, ring_bo, 0.954, 0.960),
        (ring_bo, ring_to, 0.960, 0.976),
        (ring_to, ring_ti, 0.976, 0.981),
        (ring_ti, ring_bi, 0.981, 0.986),
    ]:
        for k in range(N):
            kn = (k + 1) % N
            f = bm.faces.new((r_a[k], r_a[kn], r_b[kn], r_b[k]))
            f.material_index = idx_leather
            f.smooth = True
            u0 = 0.02 + 0.96 * (k / float(N))
            u1 = 0.02 + 0.96 * ((k + 1) / float(N))
            f.loops[0][uv_layer].uv = (u0, v0)
            f.loops[1][uv_layer].uv = (u1, v0)
            f.loops[2][uv_layer].uv = (u1, v1)
            f.loops[3][uv_layer].uv = (u0, v1)

    # Brushed Brass Frame Buckle centered at front (theta = -pi/2 -> x = 0, y = min)
    idx_front = int(np.argmin(np.sin(angs)))
    yf = cy + float(r_out[idx_front]) * math.sin(float(angs[idx_front])) - 0.0018
    bw, bh, bt, bar = 0.022, belt_h * 0.58, 0.0032, 0.0045
    oc = [(-bw, z_belt_mid - bh), (bw, z_belt_mid - bh), (bw, z_belt_mid + bh), (-bw + 0.0, z_belt_mid + bh)]
    ic = [
        (-bw + bar, z_belt_mid - bh + bar),
        (bw - bar, z_belt_mid - bh + bar),
        (bw - bar, z_belt_mid + bh - bar),
        (-bw + bar, z_belt_mid + bh - bar),
    ]
    fo = [bm.verts.new((x, yf - bt, z)) for x, z in oc]
    fi = [bm.verts.new((x, yf - bt, z)) for x, z in ic]
    bo = [bm.verts.new((x, yf + bt * 0.5, z)) for x, z in oc]
    bi = [bm.verts.new((x, yf + bt * 0.5, z)) for x, z in ic]
    b_slot = 0
    for k in range(4):
        kn = (k + 1) % 4
        for q in [
            (fo[k], fo[kn], fi[kn], fi[k]),
            (bo[kn], bo[k], bi[k], bi[kn]),
            (bo[k], bo[kn], fo[kn], fo[k]),
            (fi[k], fi[kn], bi[kn], bi[k]),
        ]:
            f = bm.faces.new(q)
            f.material_index = idx_brass
            f.smooth = False
            bu = 0.02 + b_slot * 0.012
            _assign_box_uv(f, uv_layer, bu, 0.988, bu + 0.009, 0.996)
            b_slot += 1

    # 5 Tailored Belt Loops wrapping cleanly over the belt
    if idx_loops is not None:
        loop_angles = [-math.pi * 0.34, -math.pi * 0.06, math.pi * 0.50, -math.pi * 0.94, -math.pi * 0.66]
        for li_idx, la in enumerate(loop_angles):
            ki = int(np.argmin(np.abs(((angs - la + math.pi) % TAU) - math.pi)))
            ca, sa = math.cos(float(angs[ki])), math.sin(float(angs[ki]))
            tx, ty = -sa, ca
            ro_l = float(r_out[ki]) + 0.0018
            ri_l = float(r_in[ki]) - 0.0010
            lw = 0.0055
            lz0, lz1 = z0 - 0.004, z1 + 0.004
            c8 = []
            for rr in (ri_l, ro_l):
                for sgn in (-1.0, 1.0):
                    for zz in (lz0, lz1):
                        px = rr * ca + sgn * lw * tx
                        py = cy + rr * sa + sgn * lw * ty
                        c8.append(bm.verts.new((px, py, zz)))
            # Keep only the 4 visible outer/top/bottom/side quads of each belt loop (omit hidden inner face against waistband -> 0 z-fighting!)
            for qi, (a, b, c, d) in enumerate([(4, 6, 7, 5), (2, 6, 4, 0), (3, 7, 6, 2), (1, 3, 7, 5)]):
                f = bm.faces.new((c8[a], c8[b], c8[c], c8[d]))
                f.material_index = idx_loops
                f.smooth = True
                bu = 0.25 + (li_idx * 5 + qi) * 0.010
                _assign_box_uv(f, uv_layer, bu, 0.988, bu + 0.008, 0.996)

    # Optional denim copper/brass pocket corner rivets anchored directly onto post-smoothed denim vertices!
    if add_rivets:
        bm.verts.ensure_lookup_table()
        fabric_verts = [v for v in bm.verts if (z_belt_mid - 0.11) <= v.co.z <= (z_belt_mid - 0.02)]
        rv_idx = 0
        for side_s in (-1.0, 1.0):
            for ang_off, z_off in [(0.34, -0.042), (0.14, -0.074)]:
                ang_r = -math.pi * 0.5 + side_s * ang_off
                cy_r, rr_arr = profiler.pelvis_polar_radii(z_belt_mid + z_off, np.array([ang_r]))
                rr = float(rr_arr[0]) + ease_belt
                tx_goal = rr * math.cos(ang_r)
                ty_goal = cy_r + rr * math.sin(ang_r)
                tz_goal = z_belt_mid + z_off
                goal_v = Vector((tx_goal, ty_goal, tz_goal))
                if fabric_verts:
                    anchor = min(fabric_verts, key=lambda v: (v.co - goal_v).length_squared)
                    rx, ry, rz = anchor.co.x, anchor.co.y, anchor.co.z
                else:
                    rx, ry, rz = tx_goal, ty_goal, tz_goal
                nx, ny = math.cos(ang_r), math.sin(ang_r)
                tx, ty = -ny, nx
                # Steep 55-deg 3D domed rivet (+3.4mm apex, 2.5mm radius seated -0.1mm into denim -> 0 floating, 0 coplanar z-fighting!)
                cv = bm.verts.new((rx + nx * 0.0034, ry + ny * 0.0034, rz))
                ring_r = [
                    bm.verts.new((
                        rx - nx * 0.0001 + 0.0025 * (math.cos(TAU * m / 10.0) * tx),
                        ry - ny * 0.0001 + 0.0025 * (math.cos(TAU * m / 10.0) * ty),
                        rz + 0.0025 * math.sin(TAU * m / 10.0),
                    ))
                    for m in range(10)
                ]
                uc = 0.56 + rv_idx * 0.025
                vc = 0.992
                for m in range(10):
                    mn = (m + 1) % 10
                    f = bm.faces.new((ring_r[m], ring_r[mn], cv))
                    f.material_index = idx_brass
                    f.smooth = True
                    a0, a1 = TAU * m / 10.0, TAU * mn / 10.0
                    f.loops[0][uv_layer].uv = (uc + 0.004 * math.cos(a0), vc + 0.004 * math.sin(a0))
                    f.loops[1][uv_layer].uv = (uc + 0.004 * math.cos(a1), vc + 0.004 * math.sin(a1))
                    f.loops[2][uv_layer].uv = (uc, vc)
                rv_idx += 1


def _add_denim_5pocket_hardware(bm, uv_layer, cloth_bvh, profiler, z_waist, z_crotch_g, idx_denim=0, idx_brass=1):
    """Add authentic 3D 5-pocket denim hardware directly onto the cloth-simulated jeans surface
    (matching Reference Photos 1 & 2 — NO chunky brown dress belt!):
      1) 5 sculpted 3D folded denim belt loops (idx_denim)
      2) 1 sculpted 3D metal shank tack button on center-front waistband (idx_brass)
      3) 1 real 3D raised Right-Front coin/watch pocket with top welt lip (idx_denim)
      4) 2 real 3D extruded 5-sided back patch pockets (+3.0mm raised 3D quad geometry, idx_denim)
      5) 6 sculpted 3D copper/brass pocket-corner rivets (idx_brass)
    """
    def snap_pt(ang, z_val):
        cy_p, r_arr = profiler.pelvis_polar_radii(z_val, np.array([ang]))
        ca, sa = math.cos(ang), math.sin(ang)
        origin = Vector((0.46 * ca, float(cy_p) + 0.46 * sa, float(z_val)))
        direction = Vector((-ca, -sa, 0.0))
        hit_loc, hit_nrm, _idx, _dist = cloth_bvh.ray_cast(origin, direction, 0.48)
        if hit_loc is not None and hit_nrm is not None and hit_nrm.length > 1e-4:
            n_out = Vector((hit_nrm.x, hit_nrm.y, hit_nrm.z)).normalized()
            if n_out.x * ca + n_out.y * sa < 0.0:
                n_out = -n_out
            return hit_loc, n_out
        rr = float(r_arr[0]) + 0.0085
        return Vector((rr * ca, float(cy_p) + rr * sa, float(z_val))), Vector((ca, sa, 0.0))

    def emit_hw_quad(v0, v1, v2, v3, u0, v0_uv, u1, v1_uv, midx, smooth=True):
        f = bm.faces.new((v0, v1, v2, v3))
        f.material_index = midx
        f.smooth = smooth
        f.loops[0][uv_layer].uv = (u0, v0_uv)
        f.loops[1][uv_layer].uv = (u1, v0_uv)
        f.loops[2][uv_layer].uv = (u1, v1_uv)
        f.loops[3][uv_layer].uv = (u0, v1_uv)
        return f

    # 1) 5 Sculpted 3D Folded Denim Belt Loops (front-left, left-hip, center-back, right-hip, front-right)
    loop_angles = [-0.36 * math.pi, -0.08 * math.pi, 0.50 * math.pi, -0.92 * math.pi, -0.64 * math.pi]
    z_lb, z_lt = z_waist - 0.046, z_waist - 0.003
    for li, la in enumerate(loop_angles):
        _, nrm_m = snap_pt(la, 0.5 * (z_lb + z_lt))
        t_vec = Vector((-nrm_m.y, nrm_m.x, 0.0)).normalized()
        hw_w = 0.0056
        rows = []
        for zf, arch in [(0.0, 0.0008), (0.20, 0.0032), (0.80, 0.0032), (1.0, 0.0008)]:
            zz = z_lb + zf * (z_lt - z_lb)
            loc_z, nrm_z = snap_pt(la, zz)
            p_lb = bm.verts.new(loc_z - nrm_z * 0.0002 - t_vec * hw_w)
            p_lc = bm.verts.new(loc_z + nrm_z * arch - t_vec * (hw_w * 0.72))
            p_rc = bm.verts.new(loc_z + nrm_z * arch + t_vec * (hw_w * 0.72))
            p_rb = bm.verts.new(loc_z - nrm_z * 0.0002 + t_vec * hw_w)
            rows.append((p_lb, p_lc, p_rc, p_rb, 0.892 + 0.052 * zf))
        u_base = 0.08 + li * 0.06
        for si in range(3):
            r0, r1 = rows[si], rows[si + 1]
            emit_hw_quad(r0[0], r0[1], r1[1], r1[0], u_base, r0[4], u_base + 0.008, r1[4], idx_denim)
            emit_hw_quad(r0[1], r0[2], r1[2], r1[1], u_base + 0.008, r0[4], u_base + 0.024, r1[4], idx_denim)
            emit_hw_quad(r0[2], r0[3], r1[3], r1[2], u_base + 0.024, r0[4], u_base + 0.032, r1[4], idx_denim)
        rb0, rt3 = rows[0], rows[-1]
        emit_hw_quad(rb0[3], rb0[2], rb0[1], rb0[0], u_base, 0.890, u_base + 0.024, 0.894, idx_denim)
        emit_hw_quad(rt3[0], rt3[1], rt3[2], rt3[3], u_base, 0.942, u_base + 0.024, 0.946, idx_denim)

    # 2) 1 Sculpted 3D Brushed-Brass Shank Tack Button on Center-Front Waistband Overlap
    ang_btn = -0.5 * math.pi + 0.022
    loc_b, nrm_b = snap_pt(ang_btn, z_waist - 0.021)
    tb = Vector((-nrm_b.y, nrm_b.x, 0.0)).normalized()
    bb = nrm_b.cross(tb).normalized()
    N_BTN = 14
    r_shank, r_cap, r_rim = 0.0032, 0.0082, 0.0064
    ring_s0, ring_s1, ring_c0, ring_c1, ring_dish = [], [], [], [], []
    for m in range(N_BTN):
        a = TAU * m / float(N_BTN)
        off = tb * math.cos(a) + bb * math.sin(a)
        ring_s0.append(bm.verts.new(loc_b - nrm_b * 0.0003 + off * r_shank))
        ring_s1.append(bm.verts.new(loc_b + nrm_b * 0.0012 + off * r_shank))
        ring_c0.append(bm.verts.new(loc_b + nrm_b * 0.0014 + off * r_cap))
        ring_c1.append(bm.verts.new(loc_b + nrm_b * 0.0026 + off * (r_cap * 0.94)))
        ring_dish.append(bm.verts.new(loc_b + nrm_b * 0.0021 + off * r_rim))
    cv_btn = bm.verts.new(loc_b + nrm_b * 0.0023)
    for m in range(N_BTN):
        mn = (m + 1) % N_BTN
        u0, u1 = 0.04 + 0.02 * (m / float(N_BTN)), 0.04 + 0.02 * ((m + 1) / float(N_BTN))
        for ra, rb in [(ring_s0, ring_s1), (ring_s1, ring_c0), (ring_c0, ring_c1), (ring_c1, ring_dish)]:
            emit_hw_quad(ra[m], ra[mn], rb[mn], rb[m], u0, 0.988, u1, 0.995, idx_brass)
        ft = bm.faces.new((ring_dish[m], ring_dish[mn], cv_btn))
        ft.material_index = idx_brass
        ft.smooth = True
        _assign_box_uv(ft, uv_layer, u0, 0.990, u1, 0.996)

    # Helper: build a surface-conforming 3D extruded open-backed patch pocket with beveled perimeter walls
    def add_3d_patch_pocket(angs_cols, z_bot_cols, z_top_val, u_cols, v_bot_cols, v_top_val, thick=0.0028):
        nc = len(angs_cols)
        nr = 4
        v_fracs = [0.0, 0.36, 0.84, 1.0]
        front_grid = []
        base_grid = []
        uv_grid = []
        for ri, vf in enumerate(v_fracs):
            frow, brow, uvrow = [], [], []
            h_ext = thick + (0.0005 if ri >= 2 else 0.0)
            for ci in range(nc):
                zz = z_bot_cols[ci] + vf * (z_top_val - z_bot_cols[ci])
                vv_uv = v_bot_cols[ci] + vf * (v_top_val - v_bot_cols[ci])
                loc_p, nrm_p = snap_pt(angs_cols[ci], zz)
                frow.append(bm.verts.new(loc_p + nrm_p * h_ext))
                brow.append(bm.verts.new(loc_p - nrm_p * 0.0003))
                uvrow.append((u_cols[ci], vv_uv))
            front_grid.append(frow)
            base_grid.append(brow)
            uv_grid.append(uvrow)

        p00, p01, p10 = front_grid[0][0].co, front_grid[0][1].co, front_grid[1][0].co
        _, n_ref = snap_pt(angs_cols[nc // 2], 0.5 * (z_bot_cols[nc // 2] + z_top_val))
        flip_w = (p01 - p00).cross(p10 - p00).dot(n_ref) < 0.0

        for ri in range(nr - 1):
            for ci in range(nc - 1):
                q = (front_grid[ri][ci], front_grid[ri][ci + 1], front_grid[ri + 1][ci + 1], front_grid[ri + 1][ci])
                q_uv = (uv_grid[ri][ci], uv_grid[ri][ci + 1], uv_grid[ri + 1][ci + 1], uv_grid[ri + 1][ci])
                if flip_w:
                    q = (q[1], q[0], q[3], q[2])
                    q_uv = (q_uv[1], q_uv[0], q_uv[3], q_uv[2])
                f = bm.faces.new(q)
                f.material_index = idx_denim
                f.smooth = True
                for lp, uv_pt in zip(f.loops, q_uv):
                    lp[uv_layer].uv = uv_pt

        perim = (
            [(0, ci) for ci in range(nc - 1)]
            + [(ri, nc - 1) for ri in range(nr - 1)]
            + [(nr - 1, ci) for ci in range(nc - 1, 0, -1)]
            + [(ri, 0) for ri in range(nr - 1, 0, -1)]
        )
        for pi_idx in range(len(perim)):
            r_a, c_a = perim[pi_idx]
            r_b, c_b = perim[(pi_idx + 1) % len(perim)]
            fa, fb = front_grid[r_a][c_a], front_grid[r_b][c_b]
            ba, bb_v = base_grid[r_a][c_a], base_grid[r_b][c_b]
            uva, uvb = uv_grid[r_a][c_a], uv_grid[r_b][c_b]
            wq = (ba, bb_v, fb, fa) if not flip_w else (bb_v, ba, fa, fb)
            wf = bm.faces.new(wq)
            wf.material_index = idx_denim
            wf.smooth = True
            wf.loops[0][uv_layer].uv = uva
            wf.loops[1][uv_layer].uv = uvb
            wf.loops[2][uv_layer].uv = uvb
            wf.loops[3][uv_layer].uv = uva

    # 3) Real 3D Raised Right-Front Coin / Watch Pocket (U in [0.403..0.457], V in [0.775..0.832])
    coin_angs = np.linspace(-0.825 * math.pi, -0.685 * math.pi, 4)
    coin_u = np.linspace(0.457, 0.403, 4)
    z_coin_bot = z_waist - 0.104
    z_coin_top = z_waist - 0.056
    add_3d_patch_pocket(
        coin_angs,
        [z_coin_bot] * 4,
        z_coin_top,
        coin_u,
        [0.775] * 4,
        0.832,
        thick=0.0022,
    )

    # 4) 2 Real 3D Extruded 5-Sided Back Patch Pockets (+3.0mm raised 3D shield geometry, Left & Right seat!)
    z_pelv_lo = z_crotch_g + 0.011
    z_pelv_hi = z_waist - 0.042
    span_z = max(0.08, z_pelv_hi - z_pelv_lo)
    z_bp_top = z_pelv_lo + ((0.778 - 0.620) / 0.245) * span_z
    z_bp_bot_mid = z_pelv_lo + ((0.642 - 0.620) / 0.245) * span_z
    z_bp_bot_side = z_pelv_lo + ((0.660 - 0.620) / 0.245) * span_z

    lb_angs = np.linspace(0.135 * math.pi, 0.365 * math.pi, 5)
    lb_u = np.linspace(0.679, 0.571, 5)
    bp_z_bots = [
        z_bp_bot_side,
        0.5 * (z_bp_bot_side + z_bp_bot_mid),
        z_bp_bot_mid,
        0.5 * (z_bp_bot_side + z_bp_bot_mid),
        z_bp_bot_side,
    ]
    bp_v_bots = [0.659, 0.650, 0.642, 0.650, 0.659]
    add_3d_patch_pocket(lb_angs, bp_z_bots, z_bp_top, lb_u, bp_v_bots, 0.778, thick=0.0030)

    rb_angs = np.linspace(0.635 * math.pi, 0.865 * math.pi, 5)
    rb_u = np.linspace(0.811, 0.919, 5)
    add_3d_patch_pocket(rb_angs, bp_z_bots, z_bp_top, rb_u, bp_v_bots, 0.778, thick=0.0030)

    # 5) 6 Sculpted 3D Copper/Brass Pocket-Corner Rivets (4 front scoop corners + 2 coin-pocket top corners)
    rivet_specs = [
        (-0.145 * math.pi, z_waist - 0.052, 0.0),
        (-0.345 * math.pi, z_waist - 0.095, 0.0),
        (-0.855 * math.pi, z_waist - 0.052, 0.0),
        (-0.655 * math.pi, z_waist - 0.095, 0.0),
        (-0.822 * math.pi, z_coin_top - 0.002, 0.0022),
        (-0.688 * math.pi, z_coin_top - 0.002, 0.0022),
    ]
    for rv_idx, (ang_r, zr, lift_r) in enumerate(rivet_specs):
        loc_r, nrm_r = snap_pt(ang_r, zr)
        base_c = loc_r + nrm_r * lift_r
        tr = Vector((-nrm_r.y, nrm_r.x, 0.0)).normalized()
        br = nrm_r.cross(tr).normalized()
        ring_rb = []
        ring_rm = []
        for m in range(10):
            a = TAU * m / 10.0
            off = tr * math.cos(a) + br * math.sin(a)
            ring_rb.append(bm.verts.new(base_c - nrm_r * 0.0002 + off * 0.0026))
            ring_rm.append(bm.verts.new(base_c + nrm_r * 0.0015 + off * 0.0021))
        cv_r = bm.verts.new(base_c + nrm_r * 0.0026)
        uc = 0.56 + rv_idx * 0.025
        vc = 0.992
        for m in range(10):
            mn = (m + 1) % 10
            emit_hw_quad(ring_rb[m], ring_rb[mn], ring_rm[mn], ring_rm[m], uc - 0.003, vc - 0.003, uc + 0.003, vc, idx_brass)
            ft = bm.faces.new((ring_rm[m], ring_rm[mn], cv_r))
            ft.material_index = idx_brass
            ft.smooth = True
            _assign_box_uv(ft, uv_layer, uc - 0.003, vc, uc + 0.003, vc + 0.003)


def build_lower_collision_proxy(bod, gender):
    """Build a fast lower-body + Perm_Shoes collision mesh (`z <= 1.18`, excluding hanging arms/hands)
    so full-length trousers, jeans, and joggers drape against the legs and stack physically atop Perm_Shoes!"""
    bm_c = bmesh.new()
    bm_c.from_mesh(bod.data)
    bm_c.verts.ensure_lookup_table()
    drop = [v for v in bm_c.verts if _is_arm_or_hand_vert(v.co.x, v.co.z, gender) or v.co.z > 1.18]
    if drop:
        bmesh.ops.delete(bm_c, geom=drop, context="VERTS")

    shoes = bpy.data.objects.get("Perm_Shoes")
    if shoes and shoes.type == "MESH":
        bm_s = bmesh.new()
        bm_s.from_mesh(shoes.data)
        s_drop = [v for v in bm_s.verts if v.co.z < 0.020]
        if s_drop:
            bmesh.ops.delete(bm_s, geom=s_drop, context="VERTS")
        tmp_me = bpy.data.meshes.new("_tmp_shoe_col")
        bm_s.to_mesh(tmp_me)
        bm_s.free()
        bm_c.from_mesh(tmp_me)
        bpy.data.meshes.remove(tmp_me)

    bm_c.normal_update()
    col_me = bpy.data.meshes.new("_LowerCollider_53_me")
    bm_c.to_mesh(col_me)
    bm_c.free()
    col_ob = bpy.data.objects.new("_LowerCollider_53", col_me)
    bpy.context.scene.collection.objects.link(col_ob)
    col_ob.modifiers.new("Collision", "COLLISION")
    col_ob.collision.thickness_outer = 0.0042
    col_ob.collision.thickness_inner = 0.0020
    col_ob.collision.damping = 0.85
    col_ob.collision.cloth_friction = 18.0
    return col_ob


def _bake_subsurf_cloth_normal_and_ao(me_hi, me_low_sub, prefix, is_denim=False):
    """Vectorized High-to-Low Tangent-Space Normal + 3D Curvature Cavity AO baker (~50ms in pure NumPy,
    ZERO ray-cast cage bleed across inner thighs!). Composites real simulated 28k-vert cloth folds
    with the existing micro-weave/seam/topstitch maps on T_{prefix}_normal, _orm, and _albedo."""
    im_nrm = bpy.data.images.get(f"T_{prefix}_normal")
    im_orm = bpy.data.images.get(f"T_{prefix}_orm")
    im_alb = bpy.data.images.get(f"T_{prefix}_albedo")
    if not im_nrm or not im_orm or len(me_hi.loops) != len(me_low_sub.loops) or len(me_hi.polygons) == 0:
        return

    S = im_nrm.size[0]
    me_hi.polygons.foreach_set("use_smooth", np.ones(len(me_hi.polygons), dtype=bool))
    me_low_sub.polygons.foreach_set("use_smooth", np.ones(len(me_low_sub.polygons), dtype=bool))
    me_hi.update()
    me_low_sub.update()
    me_low_sub.calc_tangents()

    n_loops = len(me_low_sub.loops)
    n_verts_hi = len(me_hi.vertices)

    T = np.empty(n_loops * 3, dtype=np.float32)
    B_sign = np.empty(n_loops, dtype=np.float32)
    N_low = np.empty(n_loops * 3, dtype=np.float32)
    N_hi = np.empty(n_loops * 3, dtype=np.float32)
    loop_vi = np.empty(n_loops, dtype=np.int32)
    uvs = np.empty(n_loops * 2, dtype=np.float32)

    me_low_sub.loops.foreach_get("tangent", T)
    me_low_sub.loops.foreach_get("bitangent_sign", B_sign)
    me_low_sub.corner_normals.foreach_get("vector", N_low)
    me_hi.corner_normals.foreach_get("vector", N_hi)
    me_hi.loops.foreach_get("vertex_index", loop_vi)
    me_low_sub.uv_layers.active.data.foreach_get("uv", uvs)

    T = T.reshape(-1, 3)
    N_low = N_low.reshape(-1, 3)
    N_hi = N_hi.reshape(-1, 3)
    uvs = uvs.reshape(-1, 2)
    B = np.cross(N_low, T) * B_sign[:, None]
    B /= np.maximum(np.linalg.norm(B, axis=1, keepdims=True), 1e-8)

    tx = np.sum(N_hi * T, axis=1)
    ty = np.sum(N_hi * B, axis=1)
    tz = np.maximum(0.15, np.sum(N_hi * N_low, axis=1))

    P_hi = np.empty(n_verts_hi * 3, dtype=np.float32)
    VN_hi = np.empty(n_verts_hi * 3, dtype=np.float32)
    me_hi.vertices.foreach_get("co", P_hi)
    me_hi.vertices.foreach_get("normal", VN_hi)
    P_hi = P_hi.reshape(-1, 3)
    VN_hi = VN_hi.reshape(-1, 3)

    edges = np.empty(len(me_hi.edges) * 2, dtype=np.int32)
    me_hi.edges.foreach_get("vertices", edges)
    edges = edges.reshape(-1, 2)
    deg = np.zeros(n_verts_hi, dtype=np.float32)
    np.add.at(deg, edges[:, 0], 1.0)
    np.add.at(deg, edges[:, 1], 1.0)
    deg = np.maximum(deg, 1.0)

    P_avg = P_hi.copy()
    for _ in range(5):
        acc = np.zeros_like(P_avg)
        np.add.at(acc, edges[:, 0], P_avg[edges[:, 1]])
        np.add.at(acc, edges[:, 1], P_avg[edges[:, 0]])
        P_avg = 0.35 * P_avg + 0.65 * (acc / deg[:, None])

    concavity_v = np.sum((P_avg - P_hi) * VN_hi, axis=1)
    cav_loop = np.clip(concavity_v[loop_vi] / 0.0024, -1.0, 1.0)

    VN_macro = VN_hi.copy()
    for _ in range(8):
        n_acc = np.zeros_like(VN_macro)
        np.add.at(n_acc, edges[:, 0], VN_macro[edges[:, 1]])
        np.add.at(n_acc, edges[:, 1], VN_macro[edges[:, 0]])
        VN_macro = n_acc / deg[:, None]
        VN_macro /= np.maximum(np.linalg.norm(VN_macro, axis=1, keepdims=True), 1e-8)
    dN_macro = VN_hi[loop_vi] - VN_macro[loop_vi]
    tx_slope = (tx / tz) * 1.15 + np.sum(dN_macro * T, axis=1) * 0.95
    ty_slope = (ty / tz) * 1.15 + np.sum(dN_macro * B, axis=1) * 0.95

    n_polys = len(me_low_sub.polygons)
    loop_starts = np.empty(n_polys, dtype=np.int32)
    loop_totals = np.empty(n_polys, dtype=np.int32)
    me_low_sub.polygons.foreach_get("loop_start", loop_starts)
    me_low_sub.polygons.foreach_get("loop_total", loop_totals)
    q_starts = loop_starts[loop_totals == 4]
    if len(q_starts) == 0:
        return

    i0, i1, i2, i3 = q_starts, q_starts + 1, q_starts + 2, q_starts + 3
    uv0, uv1, uv2, uv3 = uvs[i0], uvs[i1], uvs[i2], uvs[i3]
    vmin_q = np.minimum(np.minimum(uv0[:, 1], uv1[:, 1]), np.minimum(uv2[:, 1], uv3[:, 1]))
    vmax_q = np.maximum(np.maximum(uv0[:, 1], uv1[:, 1]), np.maximum(uv2[:, 1], uv3[:, 1]))
    uspan_q = np.maximum(np.maximum(uv0[:, 0], uv1[:, 0]), np.maximum(uv2[:, 0], uv3[:, 0])) - np.minimum(
        np.minimum(uv0[:, 0], uv1[:, 0]), np.minimum(uv2[:, 0], uv3[:, 0])
    )
    keep_q = (vmin_q >= 0.044) & (vmax_q <= 0.944) & (uspan_q < 0.14)
    i0, i1, i2, i3 = i0[keep_q], i1[keep_q], i2[keep_q], i3[keep_q]
    if len(i0) == 0:
        return

    G = 7
    ga = np.linspace(0.05, 0.95, G, dtype=np.float32)
    gb = np.linspace(0.05, 0.95, G, dtype=np.float32)
    aa, bb = np.meshgrid(ga, gb)
    w0 = ((1.0 - aa) * (1.0 - bb)).ravel()[None, :]
    w1 = (aa * (1.0 - bb)).ravel()[None, :]
    w2 = (aa * bb).ravel()[None, :]
    w3 = ((1.0 - aa) * bb).ravel()[None, :]

    u_s = uvs[i0, 0:1] * w0 + uvs[i1, 0:1] * w1 + uvs[i2, 0:1] * w2 + uvs[i3, 0:1] * w3
    v_s = uvs[i0, 1:2] * w0 + uvs[i1, 1:2] * w1 + uvs[i2, 1:2] * w2 + uvs[i3, 1:2] * w3
    tx_s = tx_slope[i0, None] * w0 + tx_slope[i1, None] * w1 + tx_slope[i2, None] * w2 + tx_slope[i3, None] * w3
    ty_s = ty_slope[i0, None] * w0 + ty_slope[i1, None] * w1 + ty_slope[i2, None] * w2 + ty_slope[i3, None] * w3
    cv_s = cav_loop[i0, None] * w0 + cav_loop[i1, None] * w1 + cav_loop[i2, None] * w2 + cav_loop[i3, None] * w3

    cols = np.clip((u_s.ravel() * (S - 1)).astype(np.int32), 0, S - 1)
    rows = np.clip((v_s.ravel() * (S - 1)).astype(np.int32), 0, S - 1)
    flat_idx = rows * S + cols

    acc_w = np.zeros(S * S, dtype=np.float32)
    acc_tx = np.zeros(S * S, dtype=np.float32)
    acc_ty = np.zeros(S * S, dtype=np.float32)
    acc_cv = np.zeros(S * S, dtype=np.float32)
    np.add.at(acc_w, flat_idx, 1.0)
    np.add.at(acc_tx, flat_idx, tx_s.ravel())
    np.add.at(acc_ty, flat_idx, ty_s.ravel())
    np.add.at(acc_cv, flat_idx, cv_s.ravel())

    valid = acc_w > 0.0
    map_tx = np.zeros((S, S), dtype=np.float32)
    map_ty = np.zeros((S, S), dtype=np.float32)
    map_cv = np.zeros((S, S), dtype=np.float32)
    map_v = valid.reshape(S, S)
    map_tx.ravel()[valid] = acc_tx[valid] / acc_w[valid]
    map_ty.ravel()[valid] = acc_ty[valid] / acc_w[valid]
    map_cv.ravel()[valid] = acc_cv[valid] / acc_w[valid]

    for _ in range(4):
        empty = ~map_v
        if not np.any(empty):
            break
        w_nb = box_blur_2d(map_v.astype(np.float32), radius=1, passes=1)
        can_fill = empty & (w_nb > 1e-4)
        if not np.any(can_fill):
            break
        map_tx[can_fill] = box_blur_2d(map_tx * map_v, radius=1, passes=1)[can_fill] / w_nb[can_fill]
        map_ty[can_fill] = box_blur_2d(map_ty * map_v, radius=1, passes=1)[can_fill] / w_nb[can_fill]
        map_cv[can_fill] = box_blur_2d(map_cv * map_v, radius=1, passes=1)[can_fill] / w_nb[can_fill]
        map_v[can_fill] = True

    map_tx = box_blur_2d(map_tx, radius=1, passes=1)
    map_ty = box_blur_2d(map_ty, radius=1, passes=1)
    map_cv = box_blur_2d(map_cv, radius=2, passes=1)

    px_n = np.empty(S * S * 4, dtype=np.float32)
    im_nrm.pixels.foreach_get(px_n)
    n_img = px_n.reshape(S, S, 4)
    mnx = n_img[:, :, 0] * 2.0 - 1.0
    mny = n_img[:, :, 1] * 2.0 - 1.0
    mnz = np.maximum(0.20, n_img[:, :, 2] * 2.0 - 1.0)

    cnx = (mnx / mnz) + map_tx
    cny = (mny / mnz) + map_ty
    cnz = np.ones((S, S), dtype=np.float32)
    inv_l = 1.0 / np.sqrt(cnx * cnx + cny * cny + cnz * cnz + 1e-12)
    n_img[:, :, 0] = (cnx * inv_l) * 0.5 + 0.5
    n_img[:, :, 1] = (cny * inv_l) * 0.5 + 0.5
    n_img[:, :, 2] = (cnz * inv_l) * 0.5 + 0.5
    im_nrm.pixels.foreach_set(n_img.ravel())
    im_nrm.pack()

    px_o = np.empty(S * S * 4, dtype=np.float32)
    im_orm.pixels.foreach_get(px_o)
    o_img = px_o.reshape(S, S, 4)
    valley_ao = 1.0 - 0.34 * np.maximum(0.0, map_cv) + 0.04 * np.maximum(0.0, -map_cv)
    o_img[:, :, 0] = np.clip(o_img[:, :, 0] * valley_ao, 0.44, 1.0)
    im_orm.pixels.foreach_set(o_img.ravel())
    im_orm.pack()

    if is_denim and im_alb is not None:
        px_a = np.empty(S * S * 4, dtype=np.float32)
        im_alb.pixels.foreach_get(px_a)
        a_img = px_a.reshape(S, S, 4)
        crest = np.maximum(0.0, -map_cv)
        valley = np.maximum(0.0, map_cv)
        wash_mod = (0.055 * crest - 0.058 * valley)[:, :, None]
        a_img[:, :, :3] = np.clip(a_img[:, :, :3] + wash_mod, 0.44, 1.0)
        im_alb.pixels.foreach_set(a_img.ravel())
        im_alb.pack()


def simulate_and_bake_bottom_cloth(ob, style, profiler, col_ob, z_hem, z_crotch_g, z_waist):
    """Run real High-Poly (`SUBSURF(1)` ~26k verts) Blender 5.3 C++ `CLOTH` physics (`s.shrink_min`)
    against the lower-body + sneaker collider, transfer exact Lagrangian 3D cloth drape back onto `ob`,
    and bake High-to-Low Tangent-Space Normal + 3D Cavity AO maps!"""
    scene = bpy.context.scene
    gender = profiler.gender
    is_denim = style in ("jeans", "jeans_wide")

    ob_hi = ob.copy()
    ob_hi.data = ob.data.copy()
    ob_hi.name = f"_ClothSim_{ob.name}"
    scene.collection.objects.link(ob_hi)

    z_knee = 0.485 if gender == "male" else 0.495
    is_full_leg = style in ("jeans", "jeans_wide", "trousers", "jogger")

    vg_pin = ob_hi.vertex_groups.new(name="ClothPin")
    for idx, v in enumerate(ob_hi.data.vertices):
        x, y, z = float(v.co.x), float(v.co.y), float(v.co.z)
        w_top = smoothstep_scalar(z_crotch_g + 0.020, z_waist - 0.052, z) * 0.96
        if z >= z_waist - 0.045:
            w_top = 1.0
        w_cr = 0.88 if (abs(x) < 0.036 and abs(z - z_crotch_g) < 0.036) else 0.0
        w_kn = 0.0
        if is_full_leg:
            w_bot = (1.0 - smoothstep_scalar(0.006, 0.032, z - z_hem)) * 0.88
            if z <= z_hem + 0.006:
                w_bot = 0.98
            # Soft behind-knee crease driver patch (+Y back of knee) so realistic oblique knee breaks form!
            if y > 0.015 and abs(z - z_knee) < 0.028:
                w_kn = (1.0 - abs(z - z_knee) / 0.028) * 0.52
        else:
            w_bot = (1.0 - smoothstep_scalar(0.004, 0.020, z - z_hem)) * 0.25
        w = max(w_top, w_cr, w_bot, w_kn)
        if w > 1e-3:
            vg_pin.add([idx], float(min(1.0, w)), "REPLACE")

    # J Derinor physical ankle-stacking & knee-break driver: animate a +11mm upward shoe-contact lift on the
    # ankle cuff + subtle 4.5mm forward knee-crook flex from frame 1 -> frame 10 (ZERO vertical curtain flutes!)
    if is_full_leg:
        sk_basis = ob_hi.shape_key_add(name="Basis", from_mix=False)
        sk_stack = ob_hi.shape_key_add(name="ShoeStack", from_mix=False)
        lift_amp = 0.0125 if is_denim else (0.0135 if style == "jogger" else 0.0085)
        for idx, v in enumerate(ob_hi.data.vertices):
            p = sk_basis.data[idx].co.copy()
            # Upward shoe-top compression on bottom 4.5cm of each leg (with subtle L/R natural asymmetry!)
            if p.z < z_hem + 0.045:
                w_l = 1.0 - smoothstep_scalar(0.005, 0.045, p.z - z_hem)
                asym = 1.08 if p.x >= 0 else 0.92
                p.z += lift_amp * asym * w_l
                # Slight forward resting bias over sneaker tongue (-Y is forward)
                p.y -= 0.0025 * w_l
            # Subtle forward knee-crook flex behind knee (+Y -> -Y)
            if p.y > 0.010 and abs(p.z - z_knee) < 0.036:
                wk = math.exp(-(((p.z - z_knee) / 0.022) ** 2))
                asym_k = 1.0 if p.x >= 0 else 0.85
                p.y -= 0.0048 * wk * asym_k
            sk_stack.data[idx].co = p
        sk_stack.value = 0.0
        sk_stack.keyframe_insert(data_path="value", frame=1)
        sk_stack.value = 1.0
        sk_stack.keyframe_insert(data_path="value", frame=10)

    mod_sub = ob_hi.modifiers.new("Subsurf", "SUBSURF")
    mod_sub.levels = 1
    mod_sub.render_levels = 1

    # Capture exact frame-1 Subsurf vertex mapping BEFORE Cloth modifier moves vertices (prevents inner-wall / inner-thigh crossover!)
    scene.frame_set(1)
    bpy.context.view_layer.update()
    dg_f1 = bpy.context.evaluated_depsgraph_get()
    me_f1 = bpy.data.meshes.new_from_object(ob_hi.evaluated_get(dg_f1))
    n_hi_f1 = len(me_f1.vertices)
    P_f1 = np.empty(n_hi_f1 * 3, dtype=np.float64)
    me_f1.vertices.foreach_get("co", P_f1)
    P_f1 = P_f1.reshape(-1, 3)

    kd_f1 = KDTree(n_hi_f1)
    for idx_h, p in enumerate(P_f1):
        kd_f1.insert(Vector((float(p[0]), float(p[1]), float(p[2]))), idx_h)
    kd_f1.balance()

    me_low = ob.data
    n_lv = len(me_low.vertices)
    LP = np.empty(n_lv * 3, dtype=np.float64)
    me_low.vertices.foreach_get("co", LP)
    LP = LP.reshape(-1, 3)
    hi_map = np.array(
        [kd_f1.find(Vector((float(LP[i, 0]), float(LP[i, 1]), float(LP[i, 2]))))[1] for i in range(n_lv)],
        dtype=np.int64,
    )
    bpy.data.meshes.remove(me_f1)

    mod_cloth = ob_hi.modifiers.new("Cloth", "CLOTH")
    s = mod_cloth.settings
    c = mod_cloth.collision_settings
    s.quality = 6
    s.mass = 0.38 if is_denim else (0.34 if style == "jogger" else 0.30)
    s.tension_stiffness = 28.0
    s.compression_stiffness = 16.0
    s.shear_stiffness = 16.0
    s.bending_stiffness = 0.72 if is_denim else (0.45 if style == "jogger" else 0.62)
    # Keep circumferential expansion low (-0.0040) so legs NEVER form vertical curtain flutes; folds come from axial ShoeStack compression!
    s.shrink_min = -0.0042 if is_denim else (-0.0055 if style == "jogger" else (-0.0030 if style == "trousers" else -0.0040))
    s.vertex_group_mass = "ClothPin"
    s.pin_stiffness = 1.0
    s.tension_damping = 8.0
    s.compression_damping = 8.0
    s.bending_damping = 0.8

    c.use_collision = True
    c.distance_min = 0.0034
    c.use_self_collision = False

    n_frames = 14
    scene.frame_start = 1
    scene.frame_end = n_frames
    for f in range(1, n_frames + 1):
        scene.frame_set(f)

    dg = bpy.context.evaluated_depsgraph_get()
    ob_hi_eval = ob_hi.evaluated_get(dg)
    me_hi = bpy.data.meshes.new_from_object(ob_hi_eval)

    if len(me_hi.vertices) == n_hi_f1:
        P_fN = np.empty(n_hi_f1 * 3, dtype=np.float64)
        me_hi.vertices.foreach_get("co", P_fN)
        P_fN = P_fN.reshape(-1, 3)
        LP = LP + (P_fN[hi_map] - P_f1[hi_map])

    # Gentle 2-pass Taubin macro-filter on free leg cloth so low-poly silhouette never shows triangle faceting,
    # while me_hi retains 100% sharp creases for High-to-Low Tangent Normal & Cavity AO baking!
    edges_l = np.empty(len(me_low.edges) * 2, dtype=np.int32)
    me_low.edges.foreach_get("vertices", edges_l)
    edges_l = edges_l.reshape(-1, 2)
    deg_l = np.zeros(n_lv, dtype=np.float64)
    np.add.at(deg_l, edges_l[:, 0], 1.0)
    np.add.at(deg_l, edges_l[:, 1], 1.0)
    deg_l = np.maximum(deg_l, 1.0)
    free_m = ((LP[:, 2] > z_hem + 0.018) & (LP[:, 2] < z_waist - 0.048)).astype(np.float64)[:, None]
    for _ in range(2):
        for lam in (0.32, -0.33):
            acc = np.zeros_like(LP)
            np.add.at(acc, edges_l[:, 0], LP[edges_l[:, 1]])
            np.add.at(acc, edges_l[:, 1], LP[edges_l[:, 0]])
            LP += lam * free_m * ((acc / deg_l[:, None]) - LP)

    me_low.vertices.foreach_set("co", LP.astype(np.float32).ravel())
    me_low.update()

    mod_tmp_sub = ob.modifiers.new("_TmpSubBake", "SUBSURF")
    mod_tmp_sub.levels = 1
    mod_tmp_sub.render_levels = 1
    bpy.context.view_layer.update()
    dg2 = bpy.context.evaluated_depsgraph_get()
    me_low_sub = bpy.data.meshes.new_from_object(ob.evaluated_get(dg2))
    ob.modifiers.remove(mod_tmp_sub)

    prefix = f"{gender}_{style}_53"
    _bake_subsurf_cloth_normal_and_ao(me_hi, me_low_sub, prefix, is_denim=is_denim)

    bpy.data.meshes.remove(me_low_sub)
    bpy.data.meshes.remove(me_hi)
    if ob_hi.data.shape_keys and ob_hi.data.shape_keys.animation_data:
        act = ob_hi.data.shape_keys.animation_data.action
        ob_hi.data.shape_keys.animation_data_clear()
        if act and act.users == 0:
            bpy.data.actions.remove(act)
    ob_hi.shape_key_clear()
    hi_data = ob_hi.data
    bpy.data.objects.remove(ob_hi, do_unlink=True)
    if hi_data and hi_data.users == 0:
        bpy.data.meshes.remove(hi_data)
    scene.frame_set(1)


def _add_rear_pearl_buttons(bm, uv_layer, profiler, z_btn, ease_hip, idx_pearl):
    """Twin rear welt pocket buttons (Trim_Pearl) seated flush on back seat."""
    for bi_idx, side_s in enumerate((-1.0, 1.0)):
        ang_b = math.pi * 0.5 + side_s * 0.36
        cy_b, rr_arr = profiler.pelvis_polar_radii(z_btn, np.array([ang_b]))
        rr = float(rr_arr[0]) + ease_hip + 0.0004
        bx_p = rr * math.cos(ang_b)
        by_p = cy_b + rr * math.sin(ang_b)
        nx, ny = math.cos(ang_b), math.sin(ang_b)
        tx, ty = -ny, nx
        cv = bm.verts.new((bx_p + nx * 0.0018, by_p + ny * 0.0018, z_btn))
        ring = [
            bm.verts.new((
                bx_p + 0.0046 * math.cos(TAU * m / 12.0) * tx,
                by_p + 0.0046 * math.cos(TAU * m / 12.0) * ty,
                z_btn + 0.0046 * math.sin(TAU * m / 12.0),
            ))
            for m in range(12)
        ]
        uc = 0.72 + bi_idx * 0.03
        vc = 0.992
        for m in range(12):
            mn = (m + 1) % 12
            f = bm.faces.new((ring[m], ring[mn], cv))
            f.material_index = idx_pearl
            f.smooth = True
            a0, a1 = TAU * m / 12.0, TAU * mn / 12.0
            f.loops[0][uv_layer].uv = (uc + 0.004 * math.cos(a0), vc + 0.004 * math.sin(a0))
            f.loops[1][uv_layer].uv = (uc + 0.004 * math.cos(a1), vc + 0.004 * math.sin(a1))
            f.loops[2][uv_layer].uv = (uc, vc)


def _add_jogger_drawstring(bm, uv_layer, profiler, z_wb_mid, ease_wb, idx_cord, idx_silver):
    """Woven front drawstring cords (Trim_Cord) + brushed silver metal aglet tips (Trim_Silver) anchored in waistband."""
    cy_f, rr_arr = profiler.pelvis_polar_radii(z_wb_mid, np.array([-math.pi * 0.5]))
    y_front = cy_f - float(rr_arr[0]) - ease_wb - 0.0006
    for ci_idx, side_s in enumerate((-1.0, 1.0)):
        u_base = 0.04 + ci_idx * 0.48
        x0 = side_s * 0.014
        N_SEG_C = 8
        cord_rings = []
        L_CORD = 0.105
        for si in range(N_SEG_C + 1):
            t = si / float(N_SEG_C)
            zc = z_wb_mid - t * L_CORD
            xc = x0 + side_s * (0.007 * math.sin(t * math.pi * 0.85))
            yc = y_front - 0.0045 * math.sin(t * math.pi * 0.7)
            rc = 0.0026 if si < N_SEG_C - 1 else 0.0029
            ring = [
                bm.verts.new((xc + rc * math.cos(TAU * m / 8.0), yc + rc * math.sin(TAU * m / 8.0), zc))
                for m in range(8)
            ]
            cord_rings.append((ring, si >= N_SEG_C - 2))
        for si in range(N_SEG_C):
            r_top, _ = cord_rings[si]
            r_bot, is_aglet = cord_rings[si + 1]
            midx = idx_silver if is_aglet else idx_cord
            v0 = 0.955 + 0.032 * (si / float(N_SEG_C))
            v1 = 0.955 + 0.032 * ((si + 1) / float(N_SEG_C))
            for m in range(8):
                mn = (m + 1) % 8
                f = bm.faces.new((r_bot[m], r_bot[mn], r_top[mn], r_top[m]))
                f.material_index = midx
                f.smooth = True
                u0 = u_base + 0.36 * (m / 8.0)
                u1 = u_base + 0.36 * ((m + 1) / 8.0)
                f.loops[0][uv_layer].uv = (u0, v0)
                f.loops[1][uv_layer].uv = (u1, v0)
                f.loops[2][uv_layer].uv = (u1, v1)
                f.loops[3][uv_layer].uv = (u0, v1)
        tip_ring = cord_rings[-1][0]
        cx_t = sum(v.co.x for v in tip_ring) / 8.0
        cy_t = sum(v.co.y for v in tip_ring) / 8.0
        cz_t = sum(v.co.z for v in tip_ring) / 8.0 - 0.001
        cv = bm.verts.new((cx_t, cy_t, cz_t))
        uc = u_base + 0.42
        vc = 0.992
        for m in range(8):
            mn = (m + 1) % 8
            f = bm.faces.new((tip_ring[mn], tip_ring[m], cv))
            f.material_index = idx_silver
            f.smooth = True
            a0, a1 = TAU * mn / 8.0, TAU * m / 8.0
            f.loops[0][uv_layer].uv = (uc + 0.004 * math.cos(a0), vc + 0.004 * math.sin(a0))
            f.loops[1][uv_layer].uv = (uc + 0.004 * math.cos(a1), vc + 0.004 * math.sin(a1))
            f.loops[2][uv_layer].uv = (uc, vc)


def build_bifurcated_bottom(name, style, profiler, col_ob=None):
    """Build a 100%-quad manifold tailored bifurcated lower-body garment (`Bottom_Jeans`,
    `Bottom_Jeans_Wide`, `Bottom_Trousers`, `Bottom_Jogger`, `Bottom_Shorts`) with:
      - Exact quad-saddle crotch junction (52-vert Left leg + 52-vert Right leg -> 84-vert Pelvis!)
      - Clean tailored base pattern + real 26k-vert Blender 5.3 CLOTH drape + High-to-Low Tangent Normal & AO bake
      - 3.4mm solid hem/cuff thickness + deep interior return facing
      - Authentic 3D 5-pocket denim hardware (raised 3D back pockets, 3D coin pocket, copper rivets, shank button, belt loops)
      - Dead-straight vertical warp / horizontal weft UV panels.
    """
    gender = profiler.gender
    z_crotch = profiler.z_crotch
    z_waist = profiler.z_waist

    if style == "shorts":
        z_hem = 0.525 if gender == "male" else 0.568
        n_leg_rings = 22
    elif style == "jogger":
        z_hem = 0.118 if gender == "male" else 0.114
        n_leg_rings = 52
    elif style == "jeans_wide":
        z_hem = 0.098 if gender == "male" else 0.094
        n_leg_rings = 54
    elif style == "jeans":
        # Full-length straight-leg denim resting cleanly atop white court sneakers (matching Reference Photos 1 & 2!)
        z_hem = 0.100 if gender == "male" else 0.096
        n_leg_rings = 54
    else:
        # Full-length tailored trousers
        z_hem = 0.102 if gender == "male" else 0.098
        n_leg_rings = 54

    # Tailored garment crotch drop below anatomical body crotch (eliminates high pinched U-arch!)
    crotch_drop = {
        "trousers": 0.015,
        "jeans": 0.016,
        "shorts": 0.016,
        "jeans_wide": 0.018,
        "jogger": 0.021,
    }.get(style, 0.016)
    z_crotch_g = z_crotch - crotch_drop

    n_pelvis_rings = 16

    # Materials per garment matching avatar-studio-3d.js conventions
    if style == "jeans":
        build_tailored_bottom_pbr_material("M_Bottom_Jeans", "jeans", gender)
        ensure_simple_pbr_material("Trim_Brass", (0.85, 0.66, 0.34, 1.0), roughness=0.25, metallic=0.94)
        mat_list = ["M_Bottom_Jeans", "Trim_Brass"]
    elif style == "jeans_wide":
        build_tailored_bottom_pbr_material("M_Bottom_Jeans_Wide", "jeans_wide", gender)
        ensure_simple_pbr_material("Trim_Brass", (0.85, 0.66, 0.34, 1.0), roughness=0.25, metallic=0.94)
        mat_list = ["M_Bottom_Jeans_Wide", "Trim_Brass"]
    elif style == "trousers":
        build_tailored_bottom_pbr_material("M_Bottom_Trousers", "trousers", gender)
        ensure_simple_pbr_material("Trim_Leather", (0.16, 0.09, 0.05, 1.0), roughness=0.38, metallic=0.0)
        ensure_simple_pbr_material("Trim_Brass", (0.85, 0.68, 0.32, 1.0), roughness=0.23, metallic=0.94)
        ensure_simple_pbr_material("Trim_Pearl", (0.93, 0.91, 0.87, 1.0), roughness=0.26, metallic=0.0)
        mat_list = ["M_Bottom_Trousers", "Trim_Leather", "Trim_Brass", "Trim_Pearl"]
    elif style == "jogger":
        build_tailored_bottom_pbr_material("M_Bottom_Jogger", "jogger", gender)
        ensure_simple_pbr_material("Trim_Cord", (0.92, 0.91, 0.89, 1.0), roughness=0.86, metallic=0.0)
        ensure_simple_pbr_material("Trim_Silver", (0.86, 0.88, 0.90, 1.0), roughness=0.22, metallic=0.94)
        mat_list = ["M_Bottom_Jogger", "Trim_Cord", "Trim_Silver"]
    elif style == "shorts":
        build_tailored_bottom_pbr_material("M_Bottom_Shorts", "shorts", gender)
        ensure_simple_pbr_material("Trim_Leather", (0.17, 0.10, 0.06, 1.0), roughness=0.40, metallic=0.0)
        ensure_simple_pbr_material("Trim_Brass", (0.85, 0.68, 0.32, 1.0), roughness=0.24, metallic=0.94)
        ensure_simple_pbr_material("Trim_Pearl", (0.93, 0.91, 0.87, 1.0), roughness=0.26, metallic=0.0)
        mat_list = ["M_Bottom_Shorts", "Trim_Leather", "Trim_Brass", "Trim_Pearl"]

    # Angular parameterization for 52-vertex Left leg ring (x > 0):
    # Index 0: front-inner crotch corner (phi = -0.72*pi)
    # Index 1..11: 11 medial inner-thigh stations going front -> back (-0.72*pi -> -1.28*pi = +0.72*pi)
    # Index 12: back-inner crotch corner (phi = +0.72*pi)
    # Index 13..51: 39 outer perimeter stations going back-inner (+0.72*pi) -> back (+0.5*pi) -> lateral (0) -> front (-0.5*pi) -> front-inner (-0.72*pi)
    phi_medial = np.linspace(-0.72 * math.pi, -1.28 * math.pi, 13, endpoint=True)  # indices 0..12
    phi_outer = np.linspace(0.72 * math.pi, -0.72 * math.pi, 41, endpoint=True)[1:-1]  # indices 13..51 (39 pts)
    phi_leg = np.concatenate([phi_medial, phi_outer])  # 52 points total!

    # Reference upper thigh & ankle cross-sections for anatomical tailored leg lines
    cx_top, cy_top, r_top_leg = profiler.leg_polar_radii(z_crotch - 0.032, phi_leg)
    cx_ank, cy_ank, r_ank_leg = profiler.leg_polar_radii(max(z_hem, 0.14), phi_leg)
    z_knee = 0.485 if gender == "male" else 0.495

    z_legs = np.linspace(z_hem, z_crotch_g - 0.004, n_leg_rings)
    z_pelv = np.linspace(z_crotch_g + 0.011, z_waist, n_pelvis_rings)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    # Precompute straight circumferential UV coordinate `u_param` for each leg vertex 0..51
    # Front half of leg -> Front panel; Back half of leg -> Back panel
    def leg_vert_uv_u(k, is_left):
        phi = ((float(phi_leg[k]) + math.pi) % TAU) - math.pi  # [-pi, pi]
        # Front half: phi in [-pi, 0], Back half: phi in [0, pi]
        if phi <= 0.0:
            # Map front inner (-pi) .. lateral (0) linearly to panel U!
            s01 = (phi + math.pi) / math.pi  # 0 at medial, 0.5 at center front (-pi/2), 1 at lateral (0)
            return (0.035 + 0.200 * s01) if is_left else (0.275 + 0.200 * s01)
        else:
            s01 = (math.pi - phi) / math.pi  # 0 at medial (+pi), 0.5 at center back (+pi/2), 1 at lateral (0)
            return (0.525 + 0.200 * s01) if is_left else (0.765 + 0.200 * s01)

    left_rings = []
    right_rings = []
    v_crotch_uv = 0.62
    cos_phi = np.cos(phi_leg)
    sin_phi = np.sin(phi_leg)
    d_front_ang = np.abs(((phi_leg + 0.5 * math.pi + math.pi) % TAU) - math.pi)
    d_back_ang = np.abs(((phi_leg - 0.5 * math.pi + math.pi) % TAU) - math.pi)
    d_out_ang = np.abs(((phi_leg + math.pi) % TAU) - math.pi)
    d_in_ang = np.abs(((phi_leg - math.pi + math.pi) % TAU) - math.pi)

    for ri, z in enumerate(z_legs):
        t_up = (z - z_hem) / max(1e-5, ((z_crotch_g - 0.004) - z_hem))  # 0 at hem, 1 at crotch fork
        # Leave 0.014 UV headroom below v_crotch_uv so all 24 crotch-saddle quads have positive UV area (0 zero-area UVs!)
        v_uv = 0.05 + (v_crotch_uv - 0.014 - 0.05) * t_up
        cx_b, cy_b, r_body = profiler.leg_polar_radii(min(z, z_crotch - 0.018), phi_leg)

        # Follow natural human leg stance with subtle column smoothing (eliminates rigid vertical stovepipe look!)
        col_blend = 0.36 if style == "jeans_wide" else (0.26 if style in ("trousers", "shorts") else 0.20)
        cx_line = cx_ank + (cx_top - cx_ank) * t_up
        cy_line = cy_ank + (cy_top - cy_ank) * t_up
        cx_use = (1.0 - col_blend) * cx_b + col_blend * cx_line
        cy_use = (1.0 - col_blend) * cy_b + col_blend * cy_line

        # Clean anatomical tailored leg silhouette (ZERO fake sin/cos accordion waves — real folds come from Blender 5.3 CLOTH!)
        knee_zone = math.exp(-(((z - z_knee) / 0.110) ** 2))
        lat_bias = 0.35 + 0.65 * (cos_phi ** 2)
        r_asym_delta = np.zeros(52, dtype=np.float64)

        if style == "shorts":
            r_cyl = r_top_leg * (0.93 + 0.07 * t_up) + 0.0102
            r_tar = np.maximum(r_body + 0.0092, r_cyl)
            crease_s = 0.0028 * (np.exp(-((d_front_ang / 0.085) ** 2)) + 0.7 * np.exp(-((d_back_ang / 0.090) ** 2)))
            r_tar += crease_s * smoothstep_scalar(0.03, 0.18, t_up)
        elif style == "jeans_wide":
            r_col = (r_top_leg + 0.0092) * (1.040 - 0.045 * (t_up ** 0.85))
            r_tar = np.maximum(r_body + 0.0080, r_col) - 0.0016 * knee_zone * lat_bias
            hem_lip = 1.0 - smoothstep_scalar(0.014, 0.020, z - z_hem)
            r_tar += 0.0016 * hem_lip + 0.0018 * (np.exp(-((d_out_ang / 0.065) ** 2)) + np.exp(-((d_in_ang / 0.065) ** 2)))
        elif style == "trousers":
            r_ankle_goal = np.full(52, 0.0625 if gender == "male" else 0.0545)
            r_col = r_ankle_goal + (r_top_leg + 0.0076 - r_ankle_goal) * (t_up ** 0.76)
            r_tar = np.maximum(r_body + 0.0064, r_col) - 0.0030 * knee_zone * lat_bias
            crease = 0.0046 * (np.exp(-((d_front_ang / 0.065) ** 2)) + 0.85 * np.exp(-((d_back_ang / 0.072) ** 2)))
            r_tar += crease * smoothstep_scalar(0.02, 0.10, t_up)
        elif style == "jeans":
            r_ankle_goal = np.full(52, 0.0650 if gender == "male" else 0.0575)
            r_col = r_ankle_goal + (r_top_leg + 0.0084 - r_ankle_goal) * (t_up ** 0.73)
            r_tar = np.maximum(r_body + 0.0066, r_col) - 0.0024 * knee_zone * lat_bias
            hem_lip = 1.0 - smoothstep_scalar(0.014, 0.020, z - z_hem)
            r_tar += 0.0015 * hem_lip + 0.0018 * (np.exp(-((d_out_ang / 0.065) ** 2)) + np.exp(-((d_in_ang / 0.065) ** 2)))
        elif style == "jogger":
            cuff_h = 0.040
            in_cuff = 1.0 - smoothstep_scalar(cuff_h - 0.005, cuff_h + 0.006, z - z_hem)
            billow = math.exp(-(((z - (z_hem + 0.070)) / 0.042) ** 2)) * smoothstep_scalar(cuff_h - 0.001, cuff_h + 0.014, z - z_hem)
            r_cuff = np.maximum(r_body + 0.0042, np.full(52, 0.050 if gender == "male" else 0.042))
            r_relax = np.maximum(r_body + 0.0096, (r_top_leg + 0.0106) * (0.69 + 0.31 * (t_up ** 0.80))) - 0.0022 * knee_zone * lat_bias
            r_tar = in_cuff * r_cuff + (1.0 - in_cuff) * r_relax + 0.0065 * billow
            r_tar += 0.0011 * np.sin(24.0 * phi_leg) * in_cuff

        def _make_leg_xy(r_arr):
            xl = cx_use + r_arr * cos_phi
            yl = cy_use + r_arr * sin_phi
            dxb = xl - cx_b
            dyb = yl - cy_b
            rb = np.hypot(dxb, dyb) + 1e-8
            pb = np.maximum(0.0, (r_body + 0.0055) - rb)
            xl += (dxb / rb) * pb
            yl += (dyb / rb) * pb
            z_vs = (z_hem + 0.010) if style == "shorts" else (z_crotch_g - 0.235)
            uv_s = max(0.0, min(1.0, (z - z_vs) / max(1e-4, (z_crotch_g - 0.004) - z_vs)))
            if uv_s > 0.0:
                vp = 0.42 * (uv_s ** 1.12) + 0.58 * (uv_s ** 1.75)
                mw_s = smoothstep(0.04, 0.50, -cos_phi)
                xl = np.minimum(xl, (1.0 - vp * mw_s) * xl + (vp * mw_s) * 0.0018)
                yfr = float(np.min(yl))
                ybk = float(np.max(yl))
                ryw = 0.48 * (uv_s ** 1.45) * smoothstep(0.02, 0.55, -cos_phi) * (np.abs(sin_phi) ** 0.75)
                ypl = np.where(sin_phi < 0.0, yfr, ybk)
                yl = (1.0 - ryw) * yl + ryw * ypl
            xl = np.maximum(xl, 0.0018 + 0.0022 * (1.0 - uv_s))
            return xl, yl

        # Fade asymmetry to 0 near top crotch ring (t_up > 0.85) so crotch saddle bridge stays 100% seamless!
        asym_fade = 1.0 - smoothstep_scalar(0.80, 0.96, t_up)
        xs_L, ys_L = _make_leg_xy(r_tar)
        xs_R_pos, ys_R = _make_leg_xy(r_tar + r_asym_delta * asym_fade)

        ring_L = [bm.verts.new((float(xs_L[k]), float(ys_L[k]), float(z))) for k in range(52)]
        ring_R = [bm.verts.new((float(-xs_R_pos[k]), float(ys_R[k]), float(z))) for k in range(52)]
        left_rings.append((ring_L, v_uv, float(z)))
        right_rings.append((ring_R, v_uv, float(z)))

    def emit_quad(v0, v1, v2, v3, u0, u1, va, vb, mat_idx=0):
        f = bm.faces.new((v0, v1, v2, v3))
        f.material_index = mat_idx
        f.smooth = True
        f.loops[0][uv_layer].uv = (u0, va)
        f.loops[1][uv_layer].uv = (u1, va)
        f.loops[2][uv_layer].uv = (u1, vb)
        f.loops[3][uv_layer].uv = (u0, vb)

    # Bridge leg quad rings (CCW outward winding!)
    for ri in range(n_leg_rings - 1):
        rL0, va, _ = left_rings[ri]
        rL1, vb, _ = left_rings[ri + 1]
        rR0, _, _ = right_rings[ri]
        rR1, _, _ = right_rings[ri + 1]
        for k in range(52):
            kn = (k + 1) % 52
            # Left leg: phi_leg goes clockwise in (x,y) for k=0..12..51? Wait: let's check winding!
            # We call bmesh.ops.recalc_face_normals at end, AND keep consistent loop orientation across every ring!
            u0_L = leg_vert_uv_u(k, True)
            u1_L = u0_L + 0.004 if abs(leg_vert_uv_u(kn, True) - u0_L) > 0.12 else leg_vert_uv_u(kn, True)
            emit_quad(rL0[k], rL1[k], rL1[kn], rL0[kn], u0_L, u1_L, va, vb, 0)

            u0_R = leg_vert_uv_u(k, False)
            u1_R = u0_R + 0.004 if abs(leg_vert_uv_u(kn, False) - u0_R) > 0.12 else leg_vert_uv_u(kn, False)
            emit_quad(rR0[kn], rR1[kn], rR1[k], rR0[k], u1_R, u0_R, va, vb, 0)

    # 3.2mm Solid Hem / Turned-Up Cuff Return Wall at bottom of both legs (NO paper-thin single-sided hems!)
    hem_thick = 0.0034 if style != "jogger" else 0.0040
    hem_depth = 0.036 if style in ("shorts", "jeans_wide") else 0.026
    idx_cuff_mat = 0

    for is_left, rings_arr in [(True, left_rings), (False, right_rings)]:
        r_bot, v_bot, z0 = rings_arr[0]
        cx_h = sum(v.co.x for v in r_bot) / 52.0
        cy_h = sum(v.co.y for v in r_bot) / 52.0
        r_rim = []
        r_inner = []
        for v in r_bot:
            dx = v.co.x - cx_h
            dy = v.co.y - cy_h
            rl = math.hypot(dx, dy) + 1e-6
            rin = max(0.015, rl - hem_thick)
            r_rim.append(bm.verts.new((cx_h + (dx / rl) * rin, cy_h + (dy / rl) * rin, z0)))
            r_inner.append(bm.verts.new((cx_h + (dx / rl) * max(0.014, rin - 0.001), cy_h + (dy / rl) * max(0.014, rin - 0.001), z0 + hem_depth)))
        for k in range(52):
            kn = (k + 1) % 52
            u0 = leg_vert_uv_u(k, is_left)
            u1 = u0 + 0.004 if abs(leg_vert_uv_u(kn, is_left) - u0) > 0.12 else leg_vert_uv_u(kn, is_left)
            if is_left:
                emit_quad(r_rim[k], r_bot[k], r_bot[kn], r_rim[kn], u0, u1, 0.02, 0.05, idx_cuff_mat)
                emit_quad(r_inner[k], r_rim[k], r_rim[kn], r_inner[kn], u0, u1, 0.02, 0.04, idx_cuff_mat)
            else:
                emit_quad(r_rim[kn], r_bot[kn], r_bot[k], r_rim[k], u1, u0, 0.02, 0.05, idx_cuff_mat)
                emit_quad(r_inner[kn], r_rim[kn], r_rim[k], r_inner[k], u1, u0, 0.02, 0.04, idx_cuff_mat)

    # 100%-QUAD TAILORED V-INSEAM CROTCH SADDLE BRIDGE (acute V-fork at lowered z_crotch_g, 0 Lego U-archway!):
    rL_top, v_top_leg, z_leg_top = left_rings[-1]
    rR_top, _, _ = right_rings[-1]
    y_front_tan = min(v.co.y for v in rL_top) - 0.0015
    y_back_tan = max(v.co.y for v in rL_top) + 0.0015
    # Pull medial corners k=0 (front) & k=12 (back) smoothly forward/backward toward front/back fly tangents
    rL_top[0].co.y = 0.35 * rL_top[0].co.y + 0.65 * y_front_tan
    rR_top[0].co.y = rL_top[0].co.y
    rL_top[12].co.y = 0.35 * rL_top[12].co.y + 0.65 * y_back_tan
    rR_top[12].co.y = rL_top[12].co.y

    crotch_center = []
    for k in range(13):
        s_fb = k / 12.0  # 0 at front fly base, 0.5 at bottom V-apex, 1 at center back seat
        yk_tan = (1.0 - s_fb) * y_front_tan + s_fb * y_back_tan
        yk_leg = 0.5 * (rL_top[k].co.y + rR_top[k].co.y)
        end_w = (2.0 * abs(s_fb - 0.5)) ** 1.45  # 1 at front/back fly seam, 0 at perineum V-apex
        yk = (1.0 - end_w * 0.85) * yk_leg + (end_w * 0.85) * yk_tan
        arch_k = 0.0095 * ((2.0 * abs(s_fb - 0.5)) ** 1.45)
        zk = z_crotch_g + arch_k
        crotch_center.append(bm.verts.new((0.0, yk, zk)))
        z_med = (z_crotch_g - 0.0025) + 0.86 * arch_k
        rL_top[k].co.z = z_med
        rR_top[k].co.z = z_med

    # Smooth Z transition along outer ring neighbors adjacent to front (k=51,50) & back (k=13,14) corners
    for k_nb, w_nb in [(51, 0.58), (50, 0.26), (13, 0.58), (14, 0.26)]:
        z_nb = (z_crotch_g - 0.004) + w_nb * (0.86 * 0.0095)
        rL_top[k_nb].co.z = z_nb
        rR_top[k_nb].co.z = z_nb

    for k in range(12):
        kn = k + 1
        emit_quad(rL_top[k], rL_top[kn], crotch_center[kn], crotch_center[k], 0.035, 0.045, v_top_leg, v_crotch_uv, 0)
        emit_quad(crotch_center[k], crotch_center[kn], rR_top[kn], rR_top[k], 0.275, 0.285, v_crotch_uv, v_top_leg, 0)

    # Assemble the 84-vertex unified Pelvis boundary loop (CCW around pelvis in XY plane!):
    # Let's trace angles in XY plane (looking down from +Z):
    # - crotch_center[0] is Front Center (x=0, y<0, angle = -pi/2)
    # - rL_top[0] -> rL_top[51] -> rL_top[50] -> ... -> rL_top[13] -> rL_top[12] goes Front-Left (-pi/2) -> Left Lateral (0) -> Back-Left (+pi/2) (CCW!)
    # - crotch_center[12] is Back Center (x=0, y>0, angle = +pi/2)
    # - rR_top[12] -> rR_top[13] -> ... -> rR_top[51] -> rR_top[0] goes Back-Right (+pi/2) -> Right Lateral (pi) -> Front-Right (-pi/2) (CCW!)
    pelvis_ring_0 = (
        [crotch_center[0], rL_top[0]]
        + [rL_top[k] for k in range(51, 11, -1)]
        + [crotch_center[12]]
        + [rR_top[k] for k in range(12, 52)]
        + [rR_top[0]]
    )
    assert len(pelvis_ring_0) == 84

    # Angular positions & straight panel UVs for the 84 pelvis stations
    cy_p0 = sum(v.co.y for v in pelvis_ring_0) / 84.0
    pelvis_angs_0 = np.array([math.atan2(v.co.y - cy_p0, v.co.x) for v in pelvis_ring_0], dtype=np.float64)
    # Target uniform-ish CCW pelvis angles starting at -pi/2 (Front Center = index 0, Back Center = index 42)
    pelvis_angs_ideal = -0.5 * math.pi + TAU * (np.arange(84, dtype=np.float64) / 84.0)

    def pelvis_station_uv_u(idx):
        # 0..21: Left Front (-pi/2 .. 0), 21..42: Left Back (0 .. +pi/2),
        # 42..63: Right Back (+pi/2 .. pi), 63..84: Right Front (pi .. 3pi/2)
        if idx <= 21:
            return 0.035 + 0.200 * (idx / 21.0)
        elif idx <= 42:
            return 0.525 + 0.200 * (1.0 - (idx - 21) / 21.0)
        elif idx <= 63:
            return 0.765 + 0.200 * ((idx - 42) / 21.0)
        else:
            return 0.275 + 0.200 * (1.0 - (idx - 63) / 21.0)

    pelvis_rings = [(pelvis_ring_0, v_crotch_uv)]

    for pi, z in enumerate(z_pelv):
        t_p = (pi + 1) / float(n_pelvis_rings)  # 0->1 from crotch to waistband top
        in_wb = z >= (z_waist - 0.042)
        v_uv = (0.885 + 0.055 * ((z - (z_waist - 0.042)) / 0.042)) if in_wb else (v_crotch_uv + (0.865 - v_crotch_uv) * t_p)

        # Smoothly relax station angles from saddle corners to pure circular polar stations
        blend_ang = smoothstep_scalar(0.0, 0.45, t_p)
        # Unwrap angle difference safely
        da = ((pelvis_angs_ideal - pelvis_angs_0 + math.pi) % TAU) - math.pi
        angs_use = pelvis_angs_0 + blend_ang * da

        cy_p, r_body_p = profiler.pelvis_polar_radii(z, angs_use)

        # Tailored ease over hips & snug waistband!
        if style == "jogger":
            ease_p = 0.0085 * (1.0 - 0.25 * smoothstep_scalar(0.75, 1.0, t_p))
        elif style in ("jeans_wide", "shorts"):
            ease_p = 0.0090 * (1.0 - 0.30 * smoothstep_scalar(0.75, 1.0, t_p))
        else:
            ease_p = 0.0075 * (1.0 - 0.22 * smoothstep_scalar(0.78, 1.0, t_p))

        r_p = r_body_p + ease_p

        # 3D Structured Waistband step (+1.8mm), Fly ridge, Pocket lips, or Jogger elastic waist gathers
        wb_step = smoothstep_scalar(z_waist - 0.044, z_waist - 0.038, z)
        r_p += 0.0018 * wb_step

        if style == "jogger":
            # Sculpted vertical elastic gathers on waistband
            r_p += 0.0012 * np.sin(32.0 * angs_use) * wb_step
        else:
            # Subtle 3D raised center front fly J-overlap ridge (idx near 0..2)
            d_fly = np.abs(((angs_use + 0.5 * math.pi - 0.03 + math.pi) % TAU) - math.pi)
            fly_3d = 0.0016 * np.exp(-((d_fly / 0.055) ** 2)) * (1.0 - wb_step) * smoothstep_scalar(0.15, 0.35, t_p)
            r_p += fly_3d
            # Subtle 3D front pocket lip & back patch/welt pocket relief
            for sgn in (-1.0, 1.0):
                d_pkt = np.abs(((angs_use - (-0.5 * math.pi + sgn * 0.82) + math.pi) % TAU) - math.pi)
                r_p += 0.0016 * np.exp(-((d_pkt / 0.18) ** 2)) * np.exp(-(((t_p - 0.62) / 0.12) ** 2))
            if style in ("jeans", "jeans_wide"):
                for sgn in (-1.0, 1.0):
                    d_bp = np.abs(((angs_use - (0.5 * math.pi + sgn * 0.42) + math.pi) % TAU) - math.pi)
                    in_bp_z = smoothstep_scalar(0.22, 0.28, t_p) * (1.0 - smoothstep_scalar(0.66, 0.72, t_p))
                    r_p += 0.0018 * (1.0 - smoothstep(0.18, 0.24, d_bp)) * in_bp_z

        # Smooth transition from crotch ring 0 over bottom 2 pelvis rings so crotch saddle is silky-smooth!
        xs_p = r_p * np.cos(angs_use)
        ys_p = cy_p + r_p * np.sin(angs_use)
        if pi < 3:
            w_s = (pi + 1) / 4.0
            x0_arr = np.array([v.co.x for v in pelvis_ring_0])
            y0_arr = np.array([v.co.y for v in pelvis_ring_0])
            xs_p = (1.0 - w_s) * x0_arr + w_s * xs_p
            ys_p = (1.0 - w_s) * y0_arr + w_s * ys_p
            # Re-verify body clearance after saddle blend
            dx_c = xs_p
            dy_c = ys_p - cy_p
            rc = np.hypot(dx_c, dy_c) + 1e-8
            need = r_body_p + 0.0055
            push = np.maximum(0.0, need - rc)
            xs_p += (dx_c / rc) * push
            ys_p += (dy_c / rc) * push

        ring_p = [bm.verts.new((float(xs_p[k]), float(ys_p[k]), float(z))) for k in range(84)]
        pelvis_rings.append((ring_p, v_uv))

    for pi in range(len(pelvis_rings) - 1):
        r0, va = pelvis_rings[pi]
        r1, vb = pelvis_rings[pi + 1]
        for k in range(84):
            kn = (k + 1) % 84
            u0 = pelvis_station_uv_u(k)
            u1 = u0 + 0.005 if abs(pelvis_station_uv_u(kn) - u0) > 0.12 else pelvis_station_uv_u(kn)
            emit_quad(r0[k], r0[kn], r1[kn], r1[k], u0, u1, va, vb, 0)

    # 3mm Top Waistband Return Rim (tucks 3mm inward & 1.6cm down inside the waist so top edge has real thickness!)
    r_wb_top, _ = pelvis_rings[-1]
    cy_wt = sum(v.co.y for v in r_wb_top) / 84.0
    r_wb_lip = []
    r_wb_in = []
    for v in r_wb_top:
        dx = v.co.x
        dy = v.co.y - cy_wt
        rl = math.hypot(dx, dy) + 1e-6
        rin = max(0.03, rl - 0.0032)
        r_wb_lip.append(bm.verts.new(((dx / rl) * rin, cy_wt + (dy / rl) * rin, z_waist)))
        r_wb_in.append(bm.verts.new(((dx / rl) * rin, cy_wt + (dy / rl) * rin, z_waist - 0.016)))
    for k in range(84):
        kn = (k + 1) % 84
        u0 = pelvis_station_uv_u(k)
        u1 = u0 + 0.005 if abs(pelvis_station_uv_u(kn) - u0) > 0.12 else pelvis_station_uv_u(kn)
        emit_quad(r_wb_top[k], r_wb_top[kn], r_wb_lip[kn], r_wb_lip[k], u0, u1, 0.940, 0.948, 0)
        emit_quad(r_wb_lip[k], r_wb_lip[kn], r_wb_in[kn], r_wb_in[k], u0, u1, 0.948, 0.932, 0)

    # Smooth cloth tension relaxation across hip/fly/seat rise while preserving the crisp V-inseam apex!
    bm.verts.ensure_lookup_table()
    crotch_set = set(crotch_center)
    rise_verts = [
        v for v in bm.verts
        if (z_crotch_g - 0.09) <= v.co.z <= (z_waist - 0.046) and len(v.link_edges) >= 3
    ]
    for _ in range(7):
        for lam in (0.44, -0.452):
            moves = []
            for v in rise_verts:
                wz = math.exp(-(((v.co.z - (z_crotch_g + 0.02)) / 0.060) ** 2))
                nbs = [e.other_vert(v).co for e in v.link_edges]
                avg = sum(nbs, Vector((0.0, 0.0, 0.0))) / float(len(nbs))
                d = (avg - v.co) * (lam * wz)
                if v in crotch_set:
                    # Keep center crotch seam strictly at x = 0 and preserve its lowered V-apex height!
                    moves.append((v, Vector((0.0, d.y * 0.85, d.z * 0.10))))
                elif abs(v.co.x) < 0.030 and v.co.z <= (z_crotch_g + 0.010):
                    # Preserve acute V-inseam X-taper & Z-apex while smoothing front-to-back Y curvature!
                    moves.append((v, Vector((0.0, d.y * 0.85, d.z * 0.12))))
                else:
                    moves.append((v, Vector((d.x * 0.60, d.y, d.z * 0.40))))
            for v, dv in moves:
                v.co += dv

    # 1) Convert clean base cloth shell to mesh FIRST, run High-Poly Blender 5.3 CLOTH simulation +
    #    High-to-Low Tangent Normal & Cavity AO baking, THEN attach sculpted 3D pockets/rivets/hardware
    #    flush onto the settled cloth surface!
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    new_me = bpy.data.meshes.new(f"{name}_53")
    for mn in mat_list:
        new_me.materials.append(bpy.data.materials[mn])
    bm.to_mesh(new_me)
    bm.free()

    ob = bpy.data.objects.get(name)
    if ob is None:
        ob = bpy.data.objects.new(name, new_me)
        bpy.context.scene.collection.objects.link(ob)
    else:
        old_me = ob.data
        ob.data = new_me
        if old_me.users == 0:
            bpy.data.meshes.remove(old_me)
    ob.matrix_world.identity()
    new_me.polygons.foreach_set("use_smooth", np.ones(len(new_me.polygons), dtype=bool))
    new_me.update()

    if col_ob is not None:
        simulate_and_bake_bottom_cloth(ob, style, profiler, col_ob, z_hem, z_crotch_g, z_waist)

    # 2) Attach sculpted 3D pockets, rivets, buttons, belt loops, or drawstring onto the settled cloth shell
    bm_hw = bmesh.new()
    bm_hw.from_mesh(ob.data)
    bm_hw.verts.ensure_lookup_table()
    bm_hw.faces.ensure_lookup_table()
    cloth_bvh = BVHTree.FromBMesh(bm_hw)
    uv_hw = bm_hw.loops.layers.uv.active or bm_hw.loops.layers.uv.new("UVMap")
    n_cloth_faces = len(bm_hw.faces)

    z_belt_mid = z_waist - 0.021
    if style in ("jeans", "jeans_wide"):
        _add_denim_5pocket_hardware(bm_hw, uv_hw, cloth_bvh, profiler, z_waist, z_crotch_g, idx_denim=0, idx_brass=1)
    elif style in ("trousers", "shorts"):
        ease_b = 0.0070 if style == "trousers" else 0.0080
        _add_trim_belt(bm_hw, uv_hw, profiler, z_belt_mid, 0.028, ease_b, 1, 2, idx_loops=0, add_rivets=False)
        _add_rear_pearl_buttons(bm_hw, uv_hw, profiler, z_waist - 0.088, ease_b + 0.001, 3)
    elif style == "jogger":
        _add_jogger_drawstring(bm_hw, uv_hw, profiler, z_belt_mid, 0.0088, 1, 2)

    bm_hw.faces.ensure_lookup_table()
    if len(bm_hw.faces) > n_cloth_faces:
        bmesh.ops.recalc_face_normals(bm_hw, faces=bm_hw.faces[n_cloth_faces:])
    bm_hw.to_mesh(ob.data)
    bm_hw.free()

    ob.data.polygons.foreach_set("use_smooth", np.ones(len(ob.data.polygons), dtype=bool))
    ob.data.update()
    return ob


def build_female_skirt(profiler):
    """Build `Bottom_Skirt` on avatar_female: Tailored High-Waisted A-Line Mini-Pleated Skirt
    with monotonic downward A-line silhouette (0 hip/crotch bump!), structured 4.2cm waistband,
    side brushed-brass buckle tab, 12 vertical couture pleats, straight warp/weft UVs, and 3.2mm solid hem."""
    z_waist = profiler.z_waist
    z_hem = 0.560
    N = 96
    N_Z = 34
    angs = -0.5 * math.pi + TAU * (np.arange(N, dtype=np.float64) / float(N))
    zs = np.linspace(z_hem, z_waist, N_Z)

    build_tailored_bottom_pbr_material("M_Bottom_Skirt", "skirt", "female")
    ensure_simple_pbr_material("Trim_Brass", (0.85, 0.68, 0.32, 1.0), roughness=0.23, metallic=0.94)
    mat_list = ["M_Bottom_Skirt", "Trim_Brass"]

    # Sample unified Cartesian oval envelope across ALL Z slices from waist down to hem,
    # then enforce monotonic downward A-line expansion below the waist (skirt NEVER pinches back in below hips!)
    cys = np.zeros(N_Z, dtype=np.float64)
    radii_grid = np.zeros((N_Z, N), dtype=np.float64)
    for zi, z in enumerate(zs):
        band = profiler.pts[np.abs(profiler.pts[:, 2] - z) < 0.022]
        cy = 0.5 * (float(np.percentile(band[:, 1], 3)) + float(np.percentile(band[:, 1], 97)))
        rx_b = float(np.percentile(np.abs(band[:, 0]), 98.5))
        yf_b = abs(float(np.percentile(band[:, 1], 2.0)) - cy)
        yb_b = abs(float(np.percentile(band[:, 1], 98.0)) - cy)
        ry_dir = np.where(np.sin(angs) < 0.0, yf_b, yb_b)
        r_oval = (rx_b * ry_dir) / np.sqrt((ry_dir * np.cos(angs)) ** 2 + (rx_b * np.sin(angs)) ** 2 + 1e-12)
        cys[zi] = cy
        radii_grid[zi, :] = r_oval

    # Smooth cys & enforce monotonic downward A-line expansion from top (zi = N_Z-1) down to hem (zi = 0)!
    for _ in range(4):
        cys[1:-1] = 0.25 * cys[:-2] + 0.50 * cys[1:-1] + 0.25 * cys[2:]
    # Accumulate maximum downward from waist -> hip -> hem so cloth drapes straight over fullest hip/seat!
    for zi in range(N_Z - 2, -1, -1):
        radii_grid[zi, :] = np.maximum(radii_grid[zi, :], radii_grid[zi + 1, :])
    # Smooth vertical silhouette curve gently
    for _ in range(4):
        radii_grid[1:-1, :] = np.maximum(
            radii_grid[1:-1, :],
            0.25 * radii_grid[:-2, :] + 0.50 * radii_grid[1:-1, :] + 0.25 * radii_grid[2:, :],
        )

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    rings = []

    for zi, z in enumerate(zs):
        t_up = (z - z_hem) / (z_waist - z_hem)  # 0 at hem, 1 at waist
        in_wb = z >= (z_waist - 0.042)
        v_uv = (0.885 + 0.055 * ((z - (z_waist - 0.042)) / 0.042)) if in_wb else (0.05 + 0.815 * t_up)

        flare_t = (1.0 - smoothstep_scalar(0.0, 0.78, t_up)) ** 1.18
        r_tar = radii_grid[zi, :] + 0.0075 + 0.038 * flare_t

        wb_step = smoothstep_scalar(z_waist - 0.044, z_waist - 0.038, z)
        r_tar += 0.0018 * wb_step

        # 12 Crisp Tailored Vertical Knife/Box Pleats emerging smoothly below the fitted high-hip yoke
        pleat_amp = 0.0068 * ((1.0 - smoothstep_scalar(0.0, 0.72, t_up)) ** 1.18)
        pleat_wave = 0.70 * np.sin(12.0 * angs) + 0.24 * np.sin(24.0 * angs + 0.35) + 0.06 * np.cos(6.0 * angs - 0.4)
        r_tar += pleat_amp * pleat_wave

        xs = r_tar * np.cos(angs)
        ys = cys[zi] + r_tar * np.sin(angs)
        ring = [bm.verts.new((float(xs[k]), float(ys[k]), float(z))) for k in range(N)]
        rings.append((ring, v_uv))

    def emit_q(v0, v1, v2, v3, u0, u1, va, vb, midx=0):
        f = bm.faces.new((v0, v1, v2, v3))
        f.material_index = midx
        f.smooth = True
        f.loops[0][uv_layer].uv = (u0, va)
        f.loops[1][uv_layer].uv = (u1, va)
        f.loops[2][uv_layer].uv = (u1, vb)
        f.loops[3][uv_layer].uv = (u0, vb)

    for zi in range(N_Z - 1):
        r0, va = rings[zi]
        r1, vb = rings[zi + 1]
        for k in range(N):
            kn = (k + 1) % N
            u0 = 0.03 + 0.94 * (k / float(N))
            u1 = 0.03 + 0.94 * ((k + 1) / float(N))
            emit_q(r0[k], r0[kn], r1[kn], r1[k], u0, u1, va, vb, 0)

    # 3.2mm Hem Thickness + Deep 6.5cm Interior Skirt Lining Return (zero hollow underside!)
    r_bot, _ = rings[0]
    cy_h = sum(v.co.y for v in r_bot) / float(N)
    r_rim, r_in = [], []
    for v in r_bot:
        dx, dy = v.co.x, v.co.y - cy_h
        rl = math.hypot(dx, dy) + 1e-6
        rin = max(0.04, rl - 0.0032)
        r_rim.append(bm.verts.new(((dx / rl) * rin, cy_h + (dy / rl) * rin, z_hem)))
        r_in.append(bm.verts.new(((dx / rl) * (rin - 0.012), cy_h + (dy / rl) * (rin - 0.012), z_hem + 0.065)))
    for k in range(N):
        kn = (k + 1) % N
        u0 = 0.03 + 0.94 * (k / float(N))
        u1 = 0.03 + 0.94 * ((k + 1) / float(N))
        emit_q(r_rim[k], r_rim[kn], r_bot[kn], r_bot[k], u0, u1, 0.02, 0.05, 0)
        emit_q(r_in[k], r_in[kn], r_rim[kn], r_rim[k], u0, u1, 0.04, 0.02, 0)

    # Top Waistband 3mm Return Rim
    r_top, _ = rings[-1]
    cy_wt = sum(v.co.y for v in r_top) / float(N)
    rw_lip, rw_in = [], []
    for v in r_top:
        dx, dy = v.co.x, v.co.y - cy_wt
        rl = math.hypot(dx, dy) + 1e-6
        rin = max(0.03, rl - 0.0032)
        rw_lip.append(bm.verts.new(((dx / rl) * rin, cy_wt + (dy / rl) * rin, z_waist)))
        rw_in.append(bm.verts.new(((dx / rl) * rin, cy_wt + (dy / rl) * rin, z_waist - 0.016)))
    for k in range(N):
        kn = (k + 1) % N
        u0 = 0.03 + 0.94 * (k / float(N))
        u1 = 0.03 + 0.94 * ((k + 1) / float(N))
        emit_q(r_top[k], r_top[kn], rw_lip[kn], rw_lip[k], u0, u1, 0.940, 0.948, 0)
        emit_q(rw_lip[k], rw_lip[kn], rw_in[kn], rw_in[k], u0, u1, 0.948, 0.932, 0)

    # Minimalist Brushed-Brass Side-Waist Couture Tab Clasp (Trim_Brass) seated flush on skirt waistband
    ang_clasp = -math.pi * 0.28
    cy_c, rc_arr = profiler.pelvis_polar_radii(z_waist - 0.021, np.array([ang_clasp]))
    rc = float(rc_arr[0]) + 0.0092
    cx_c, cy_c2 = rc * math.cos(ang_clasp), cy_c + rc * math.sin(ang_clasp)
    nx, ny = math.cos(ang_clasp), math.sin(ang_clasp)
    tx, ty = -ny, nx
    c_verts = []
    for dn in (0.0, 0.0022):
        for dt in (-0.010, 0.010):
            for dz in (-0.006, 0.006):
                c_verts.append(bm.verts.new((cx_c + nx * dn + tx * dt, cy_c2 + ny * dn + ty * dt, z_waist - 0.021 + dz)))
    for qi, (a, b, c, d) in enumerate([(4, 6, 7, 5), (0, 1, 5, 4), (2, 6, 4, 0), (3, 7, 6, 2), (1, 3, 7, 5)]):
        bu = 0.10 + qi * 0.02
        emit_q(c_verts[a], c_verts[b], c_verts[c], c_verts[d], bu, bu + 0.015, 0.985, 0.996, 1)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    new_me = bpy.data.meshes.new("Bottom_Skirt_53")
    for mn in mat_list:
        new_me.materials.append(bpy.data.materials[mn])
    bm.to_mesh(new_me)
    bm.free()

    ob = bpy.data.objects.get("Bottom_Skirt")
    if ob is None:
        ob = bpy.data.objects.new("Bottom_Skirt", new_me)
        bpy.context.scene.collection.objects.link(ob)
    else:
        old_me = ob.data
        ob.data = new_me
        if old_me.users == 0:
            bpy.data.meshes.remove(old_me)
    ob.matrix_world.identity()
    new_me.polygons.foreach_set("use_smooth", np.ones(len(new_me.polygons), dtype=bool))
    new_me.update()
    return ob


# ==============================================================================
# 5. MORPH TARGET TRANSFER, ARMATURE WEIGHTS (IF PRESENT) & ZERO POKE-THROUGH
# ==============================================================================

def transfer_weights_if_rigged(garment_ob, bod, max_inf=4):
    """If Human_Body has an Armature & vertex groups, transfer 4-weight normalized skinning."""
    arm = next((m.object for m in bod.modifiers if m.type == "ARMATURE" and m.object), None)
    if not bod.vertex_groups:
        return None
    for vg in bod.vertex_groups:
        if vg.name not in garment_ob.vertex_groups:
            garment_ob.vertex_groups.new(name=vg.name)
    dt = garment_ob.modifiers.new("Weights", "DATA_TRANSFER")
    dt.object = bod
    dt.use_object_transform = True
    dt.use_vert_data = True
    dt.data_types_verts = {"VGROUP_WEIGHTS"}
    dt.vert_mapping = "POLYINTERP_NEAREST"
    dt.layers_vgroup_select_src = "ALL"
    dt.layers_vgroup_select_dst = "NAME"

    for o in bpy.context.scene.objects:
        o.select_set(False)
    garment_ob.select_set(True)
    bpy.context.view_layer.objects.active = garment_ob
    with bpy.context.temp_override(
        object=garment_ob,
        active_object=garment_ob,
        selected_objects=[garment_ob],
        selected_editable_objects=[garment_ob],
    ):
        bpy.ops.object.modifier_apply(modifier=dt.name)
        bpy.ops.object.vertex_group_limit_total(group_select_mode="ALL", limit=max_inf)
        bpy.ops.object.vertex_group_normalize_all(group_select_mode="ALL", lock_active=False)
        bpy.ops.object.vertex_group_clean(group_select_mode="ALL", limit=0.001)

    if arm is not None:
        am = garment_ob.modifiers.new("Armature", "ARMATURE")
        am.object = arm
        garment_ob.parent = arm
        garment_ob.matrix_parent_inverse = arm.matrix_world.inverted()
    return arm.name if arm else None


def transfer_body_morphs(garment_ob, bod, target_keys=None):
    """Transfer specified body shape keys onto garment_ob via Surface Deform bound in rest pose,
    setting every shape key .value = 0.0."""
    bkeys = bod.data.shape_keys
    if bkeys is None or len(bkeys.key_blocks) < 2:
        return []
    wanted = target_keys or SHAPE_KEYS_BOTTOM
    for kb in bkeys.key_blocks:
        kb.value = 0.0

    # Clear any old shape keys on garment_ob first
    if garment_ob.data.shape_keys is not None:
        garment_ob.shape_key_clear()

    sd = garment_ob.modifiers.new("FollowBody", "SURFACE_DEFORM")
    sd.target = bod

    for o in bpy.context.scene.objects:
        o.select_set(False)
    garment_ob.select_set(True)
    bpy.context.view_layer.objects.active = garment_ob

    done = []
    with bpy.context.temp_override(
        object=garment_ob,
        active_object=garment_ob,
        selected_objects=[garment_ob],
        selected_editable_objects=[garment_ob],
    ):
        bpy.context.view_layer.update()
        bpy.ops.object.surfacedeform_bind(modifier=sd.name)
        if not sd.is_bound:
            bpy.ops.object.modifier_remove(modifier=sd.name)
            return _fallback_nearest_morph_transfer(garment_ob, bod, wanted)

        garment_ob.shape_key_add(name="Basis", from_mix=False)
        for kname in wanted:
            kb = bkeys.key_blocks.get(kname)
            if kb is None:
                continue
            kb.value = 1.0
            bpy.context.view_layer.update()
            bpy.ops.object.modifier_apply_as_shapekey(modifier=sd.name, keep_modifier=True)
            gk = garment_ob.data.shape_keys.key_blocks[-1]
            gk.name = kname
            gk.value = 0.0
            kb.value = 0.0
            done.append(kname)
        bpy.ops.object.modifier_remove(modifier=sd.name)

    bpy.context.view_layer.update()
    return done


def _fallback_nearest_morph_transfer(garment_ob, bod, wanted):
    """Smooth KDTree k=6 inverse-distance morph delta transfer fallback if SurfaceDeform cannot bind."""
    bme = bod.data
    nb_v = len(bme.vertices)
    basis_b = np.empty(nb_v * 3, dtype=np.float32)
    bme.shape_keys.key_blocks["Basis"].data.foreach_get("co", basis_b)
    basis_b = basis_b.reshape(-1, 3)

    # Exclude hanging hands so pants pockets don't inherit finger morphs
    valid_idx = np.where(~((basis_b[:, 2] > 0.66) & (np.abs(basis_b[:, 0]) > 0.186)))[0]
    kd = KDTree(len(valid_idx))
    for i, vi in enumerate(valid_idx):
        p = basis_b[vi]
        kd.insert(Vector((float(p[0]), float(p[1]), float(p[2]))), int(vi))
    kd.balance()

    gme = garment_ob.data
    ng_v = len(gme.vertices)
    gp = np.empty(ng_v * 3, dtype=np.float32)
    gme.vertices.foreach_get("co", gp)
    gp = gp.reshape(-1, 3)

    garment_ob.shape_key_add(name="Basis", from_mix=False)
    done = []
    for kname in wanted:
        kb = bme.shape_keys.key_blocks.get(kname)
        if kb is None:
            continue
        kp = np.empty(nb_v * 3, dtype=np.float32)
        kb.data.foreach_get("co", kp)
        deltas = kp.reshape(-1, 3) - basis_b

        g_new = gp.copy()
        for gi in range(ng_v):
            hits = kd.find_n(Vector((float(gp[gi, 0]), float(gp[gi, 1]), float(gp[gi, 2]))), 6)
            w_sum = 0.0
            d_acc = np.zeros(3, dtype=np.float64)
            for _co, b_idx, dist in hits:
                w = 1.0 / (dist + 0.004) ** 2
                d_acc += w * deltas[b_idx]
                w_sum += w
            if w_sum > 0:
                g_new[gi] += (d_acc / w_sum).astype(np.float32)
        gk = garment_ob.shape_key_add(name=kname, from_mix=False)
        gk.data.foreach_set("co", g_new.ravel())
        gk.value = 0.0
        done.append(kname)
    return done


def enforce_garment_clearance(garment_ob, bod, min_gap=0.0032, exclude_hands=True):
    """Ensure 0 poke-through on Basis AND every transferred body morph key (`Fat`, `WaistWidth`, `HipWidth`, etc.)!"""
    bme = bod.data
    gme = garment_ob.data
    nb_v = len(bme.vertices)
    ng_v = len(gme.vertices)
    is_male = "tripo" in (bme.materials[0].name.lower() if bme.materials and bme.materials[0] else "")
    g_label = "male" if is_male else "female"

    def fix_coords_against_body(g_coords, b_coords, b_normals_mesh):
        bm_b = bmesh.new()
        bm_b.from_mesh(b_normals_mesh)
        bm_b.verts.ensure_lookup_table()
        for i, v in enumerate(bm_b.verts):
            v.co = Vector((float(b_coords[i, 0]), float(b_coords[i, 1]), float(b_coords[i, 2])))
        if exclude_hands:
            drop = [v for v in bm_b.verts if _is_arm_or_hand_vert(v.co.x, v.co.z, g_label) or v.co.z > 1.50]
            if drop:
                bmesh.ops.delete(bm_b, geom=drop, context="VERTS")
        bm_b.normal_update()
        bvh = BVHTree.FromBMesh(bm_b)
        bm_b.free()

        edges_g = np.empty(len(gme.edges) * 2, dtype=np.int32)
        gme.edges.foreach_get("vertices", edges_g)
        edges_g = edges_g.reshape(-1, 2)
        deg_g = np.zeros(len(g_coords), dtype=np.float32)
        np.add.at(deg_g, edges_g[:, 0], 1.0)
        np.add.at(deg_g, edges_g[:, 1], 1.0)
        deg_g = np.maximum(deg_g, 1.0)

        out = g_coords.copy()
        pushed = 0
        for i in range(len(out)):
            pt = Vector((float(out[i, 0]), float(out[i, 1]), float(out[i, 2])))
            loc, nrm, _idx, dist = bvh.find_nearest(pt, 0.045)
            if loc is None:
                continue
            axis_x = 0.0 if loc.z > 0.78 else (0.10 if loc.x >= 0 else -0.10)
            rad_dir = Vector((loc.x - axis_x, loc.y, 0.0))
            if rad_dir.length > 1e-4 and nrm.dot(rad_dir) < -0.25:
                nrm = -nrm
            diff = pt - loc
            signed_d = diff.dot(nrm)
            if signed_d < min_gap:
                cand_x = loc.x + nrm.x * min_gap
                cand_y = loc.y + nrm.y * min_gap
                cand_z = loc.z + nrm.z * min_gap
                if loc.z < 0.775:
                    if pt.x > 0.001:
                        cand_x = max(0.0020, cand_x)
                    elif pt.x < -0.001:
                        cand_x = min(-0.0020, cand_x)
                old_r2 = (pt.x - axis_x) ** 2 + pt.y ** 2
                new_r2 = (cand_x - axis_x) ** 2 + cand_y ** 2
                if new_r2 >= old_r2:
                    out[i, 0] = cand_x
                    out[i, 1] = cand_y
                    out[i, 2] = cand_z
                    pushed += 1

        # Smoothly diffuse clearance push across 4 neighbor rings so zero single-vertex dimples or spikes occur!
        if pushed > 0 and len(edges_g) > 0:
            raw_d = out - g_coords
            sm_d = raw_d.copy()
            for _ in range(4):
                acc = np.zeros_like(sm_d)
                np.add.at(acc, edges_g[:, 0], sm_d[edges_g[:, 1]])
                np.add.at(acc, edges_g[:, 1], sm_d[edges_g[:, 0]])
                avg_d = acc / deg_g[:, None]
                sm_mag = np.linalg.norm(sm_d, axis=1, keepdims=True)
                avg_mag = np.linalg.norm(avg_d, axis=1, keepdims=True) * 0.72
                sm_d = np.where(avg_mag > sm_mag, avg_d * 0.72, sm_d)
            out = g_coords + sm_d
        return out, pushed

    b_basis = np.empty(nb_v * 3, dtype=np.float32)
    if bme.shape_keys and "Basis" in bme.shape_keys.key_blocks:
        bme.shape_keys.key_blocks["Basis"].data.foreach_get("co", b_basis)
    else:
        bme.vertices.foreach_get("co", b_basis)
    b_basis = b_basis.reshape(-1, 3)

    g_basis = np.empty(ng_v * 3, dtype=np.float32)
    if gme.shape_keys and "Basis" in gme.shape_keys.key_blocks:
        gme.shape_keys.key_blocks["Basis"].data.foreach_get("co", g_basis)
    else:
        gme.vertices.foreach_get("co", g_basis)
    g_basis = g_basis.reshape(-1, 3)

    g_fixed, n_push_basis = fix_coords_against_body(g_basis, b_basis, bme)
    basis_delta = g_fixed - g_basis
    gme.vertices.foreach_set("co", g_fixed.ravel())

    if gme.shape_keys and bme.shape_keys:
        gme.shape_keys.key_blocks["Basis"].data.foreach_set("co", g_fixed.ravel())
        for gk in gme.shape_keys.key_blocks[1:]:
            kp = np.empty(ng_v * 3, dtype=np.float32)
            gk.data.foreach_get("co", kp)
            kp = kp.reshape(-1, 3) + basis_delta
            bk = bme.shape_keys.key_blocks.get(gk.name)
            if bk is not None and gk.name in ("Fat", "Thin", "WaistWidth", "HipWidth", "ChestSize"):
                bp = np.empty(nb_v * 3, dtype=np.float32)
                bk.data.foreach_get("co", bp)
                kp, _ = fix_coords_against_body(kp, bp.reshape(-1, 3), bme)
            gk.data.foreach_set("co", kp.ravel())
            gk.value = 0.0

    gme.update()
    return n_push_basis


def check_true_lower_poke(garment_ob, bod, tol=0.0003, reach=0.045):
    """Exact normal-ray poke-through check on covered pelvis & leg body vertices (excluding uncovered
    hanging fingers/arms |x| > 0.186 above z = 0.66 so hand-to-pocket lateral rays don't false-trigger)."""
    dg = bpy.context.evaluated_depsgraph_get()
    ge = garment_ob.evaluated_get(dg)
    bme = bod.data
    z_vals = [(garment_ob.matrix_world @ v.co).z for v in garment_ob.data.vertices]
    z_lo, z_hi = min(z_vals) + 0.005, max(z_vals) - 0.005

    is_male = "tripo" in (bme.materials[0].name.lower() if bme.materials and bme.materials[0] else "")
    g_label = "male" if is_male else "female"
    poke_verts = 0
    covered = 0
    worst = 0.0
    for v in bme.vertices:
        p = v.co
        if p.z < z_lo or p.z > z_hi:
            continue
        if _is_arm_or_hand_vert(p.x, p.z, g_label):
            continue  # Uncovered hanging arm/elbow/hand
        n = v.normal.normalized()
        if n.length < 1e-4:
            continue
        axis_x = 0.0 if p.z > 0.78 else (0.10 if p.x >= 0 else -0.10)
        if Vector((p.x - axis_x, p.y, 0.0)).dot(n) < -0.25:
            continue  # Skip internal cavity vertex
        hit_o, loc_o, _, _ = ge.ray_cast(p, n, distance=reach)
        hit_i, loc_i, _, _ = ge.ray_cast(p, -n, distance=reach * 0.5)
        d_o = (loc_o - p).length if hit_o else None
        d_i = (loc_i - p).length if hit_i else None
        if d_o is None and d_i is None:
            continue
        covered += 1
        if d_i is not None and (d_o is None or d_i < d_o):
            poke_verts += 1
            worst = max(worst, d_i)
        elif d_o is not None and d_o < tol:
            poke_verts += 1
            worst = max(worst, tol - d_o)
    return {"covered_verts": covered, "poke_verts": poke_verts, "poke_max_m": round(worst, 5)}


# ==============================================================================
# 6. FULL PIPELINE PER GENDER + EXPORT STAGING GLB (EXCLUDING Top_*)
# ==============================================================================

def process_gender(gender):
    # Prefer pristine pre-assembly backup_avatar_<gender>.glb when present so repeated runs stay 100% idempotent
    backup_glb = os.path.join(STAGING_DIR, f"backup_avatar_{gender}.glb")
    src_glb = backup_glb if os.path.exists(backup_glb) else os.path.join(MODELS_DIR, f"avatar_{gender}.glb")
    out_glb = os.path.join(STAGING_DIR, f"avatar_bottoms_{gender}.glb")
    os.makedirs(STAGING_DIR, exist_ok=True)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=src_glb)

    # 1) Remove all Top_* objects and any glTF bone-widget helper (Icosphere) right away
    top_obs = [
        o for o in list(bpy.data.objects)
        if o.name.startswith("Top_") or o.name.startswith("Icosphere")
    ]
    for o in top_obs:
        me = o.data if o.type == "MESH" else None
        bpy.data.objects.remove(o, do_unlink=True)
        if me and me.users == 0:
            bpy.data.meshes.remove(me)

    # 2) Upgrade Studio Skin Textures + Human_Body + Vietnamese Facial/Eye/Hair Sculpt + Perm_Underwear + Full_Dress
    refine_skin_textures(gender)
    upgrade_human_body_and_perms(gender)
    vn_report = vn_char.apply_full_vietnamese_character_upgrade(gender)
    bod = bpy.data.objects["Human_Body"]
    for aux_name, min_gap in [("Perm_Underwear", 0.0032), ("Full_Dress", 0.0048)]:
        aux = bpy.data.objects.get(aux_name)
        if aux and aux.type == "MESH":
            enforce_garment_clearance(aux, bod, min_gap=min_gap, exclude_hands=True)

    # 3) Rebuild Modern Minimalist White Studio Court Sneakers (`Perm_Shoes`)
    build_studio_shoes(gender)

    # 4) Rebuild All Tailored Lower-Body Garments (`Bottom_*`) with High-Poly Blender 5.3 Cloth Simulation & Bake
    bod = bpy.data.objects["Human_Body"]
    profiler = BodyLowerProfiler(bod, gender)
    col_low = build_lower_collision_proxy(bod, gender)

    bottom_specs = [
        ("Bottom_Jeans", "jeans"),
        ("Bottom_Jeans_Wide", "jeans_wide"),
        ("Bottom_Trousers", "trousers"),
        ("Bottom_Jogger", "jogger"),
        ("Bottom_Shorts", "shorts"),
    ]
    built_bottoms = []
    for bname, style in bottom_specs:
        ob = build_bifurcated_bottom(bname, style, profiler, col_ob=col_low)
        built_bottoms.append(ob)

    if col_low is not None:
        col_me = col_low.data
        bpy.data.objects.remove(col_low, do_unlink=True)
        if col_me and col_me.users == 0:
            bpy.data.meshes.remove(col_me)

    if gender == "female":
        sk = build_female_skirt(profiler)
        built_bottoms.append(sk)

    # 5) Transfer Body Morph Shape Keys (+ Armature weights if present) & Enforce 0 Poke-Through!
    bottom_report = {}
    for ob in built_bottoms:
        arm_name = transfer_weights_if_rigged(ob, bod, max_inf=4)
        morphs = transfer_body_morphs(ob, bod, SHAPE_KEYS_BOTTOM)
        gap_m = 0.0045 if ob.name == "Bottom_Skirt" else 0.0036
        pushed = enforce_garment_clearance(ob, bod, min_gap=gap_m, exclude_hands=True)
        bpy.context.view_layer.update()
        poke = check_true_lower_poke(ob, bod)
        # If any stray ray poke remains, push one extra millimeter locally
        if poke["poke_verts"] > 0:
            enforce_garment_clearance(ob, bod, min_gap=0.0046, exclude_hands=True)
            bpy.context.view_layer.update()
            poke = check_true_lower_poke(ob, bod)

        me = ob.data
        tris = sum(max(0, len(p.vertices) - 2) for p in me.polygons)
        bottom_report[ob.name] = {
            "verts": len(me.vertices),
            "faces": len(me.polygons),
            "tris": tris,
            "materials": [m.name for m in me.materials if m],
            "morphs": morphs,
            "armature": arm_name,
            "clearance_pushed": pushed,
            "poke": poke,
        }

    # 6) Purge orphaned meshes/materials/images from removed Top_* so staging GLB is lean and crisp
    bpy.ops.outliner.orphans_purge(do_local_ids=True, do_linked_ids=True, do_recursive=True)

    # Ensure every object is visible & selectable for glTF export, with all shape key values = 0.0
    export_obs = [o for o in bpy.data.objects if o.type in {"MESH", "ARMATURE", "EMPTY"}]
    for o in bpy.data.objects:
        o.select_set(False)
    for o in export_obs:
        o.hide_viewport = False
        o.hide_render = False
        o.hide_set(False)
        o.select_set(True)
        if o.type == "MESH" and o.data.shape_keys:
            for kb in o.data.shape_keys.key_blocks:
                kb.value = 0.0
    bpy.context.view_layer.objects.active = bod

    bpy.ops.export_scene.gltf(
        filepath=out_glb,
        use_selection=True,
        export_format="GLB",
        export_yup=True,
        export_apply=False,  # Keep shape keys intact (no unapplied modifiers exist on meshes)
        export_texcoords=True,
        export_normals=True,
        export_tangents=True,
        export_materials="EXPORT",
        export_image_format="WEBP",
        export_image_quality=90,
        export_skins=True,
        export_morph=True,
        export_morph_normal=True,
        export_morph_tangent=False,
        export_lights=False,
        export_cameras=False,
    )

    all_meshes = {}
    for o in sorted(export_obs, key=lambda x: x.name):
        if o.type == "MESH":
            me = o.data
            all_meshes[o.name] = {
                "verts": len(me.vertices),
                "tris": sum(max(0, len(p.vertices) - 2) for p in me.polygons),
                "shape_keys": [k.name for k in me.shape_keys.key_blocks[1:]] if me.shape_keys else [],
                "materials": [m.name for m in me.materials if m],
            }

    return {
        "gender": gender,
        "out_glb": out_glb,
        "size_kb": round(os.path.getsize(out_glb) / 1024.0, 1),
        "mesh_count": len(all_meshes),
        "meshes": all_meshes,
        "bottoms": bottom_report,
    }


def run(gender: str = "all", **_):
    out = {"ok": True}
    if gender in ("all", "male"):
        out["male"] = process_gender("male")
    if gender in ("all", "female"):
        out["female"] = process_gender("female")
    return out


if __name__ == "__main__":
    import argparse
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--gender", default="all", choices=["all", "male", "female"])
    ns = ap.parse_args(argv)
    res = run(gender=ns.gender)
    print("@@JSON@@" + json.dumps(res))
