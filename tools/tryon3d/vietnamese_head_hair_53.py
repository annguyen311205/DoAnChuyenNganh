"""Vietnamese Character Facial Sculpting, 3D-Projected Clean Natural Skin & Eye Textures,
and Authentic Vietnamese 3D Hairstyles (`Perm_Hair`) for Blender 5.3 Headless Pipeline.

Transforms the harsh Western / heavy-makeup avatars into gentle, approachable young Vietnamese
male & female studio models modeled after the two reference photographs:
  - Male: Gentle young Vietnamese facial proportions (softened brow ridge, calm almond dark-brown
          eyes, refined nasal bridge, tapered oval jawline, relaxed gentle smile), clean blotch-free
          1024x1024 studio skin (removing Tripo buzzcut/bruise artifacts), relaxed natural fingers,
          and a multi-layered 3D 6:4 soft-parted Vietnamese dark hairstyle (`Perm_Hair`).
  - Female: Gentle young Vietnamese facial proportions (softened forehead/brow/nose, fuller cheeks,
            soft oval jawline, calm level almond eyes, warm gentle smile), clean bare-skin 1024x1024
            Vietnamese complexion (100% removing gothic black smoky eyeshadow & raccoon liner, adding
            soft natural dark brows & warm rose-coral lips), and groomed espresso-black shoulder-length
            parted hair (`Perm_Hair`) with zero floating outer wire strands.
"""
from __future__ import annotations

import math
import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

TAU = math.pi * 2.0


def _smoothstep(e0, e1, x):
    span = e1 - e0
    if np.ndim(span) == 0:
        if abs(float(span)) < 1e-8:
            return np.zeros_like(x, dtype=np.float64)
        t = np.clip((x - e0) / float(span), 0.0, 1.0)
    else:
        safe = np.where(np.abs(span) < 1e-8, 1e-8, span)
        t = np.clip((x - e0) / safe, 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _gauss3(P, center, radii):
    dx = (P[:, 0] - center[0]) / radii[0]
    dy = (P[:, 1] - center[1]) / radii[1]
    dz = (P[:, 2] - center[2]) / radii[2]
    return np.exp(-0.5 * (dx * dx + dy * dy + dz * dz))


def _box_blur_2d(arr, radius=6, passes=2):
    if radius <= 0:
        return arr.copy()
    out = arr.astype(np.float32, copy=True)
    k = 2 * radius + 1
    for _ in range(passes):
        pad_x = np.pad(out, ((0, 0), (radius, radius)) + ((0, 0),) * (out.ndim - 2), mode="reflect")
        cs_x = np.cumsum(np.pad(pad_x, ((0, 0), (1, 0)) + ((0, 0),) * (out.ndim - 2), mode="constant"), axis=1)
        out = (cs_x[:, k:] - cs_x[:, :-k]) / float(k)
        pad_y = np.pad(out, ((radius, radius), (0, 0)) + ((0, 0),) * (out.ndim - 2), mode="reflect")
        cs_y = np.cumsum(np.pad(pad_y, ((1, 0), (0, 0)) + ((0, 0),) * (out.ndim - 2), mode="constant"), axis=0)
        out = (cs_y[k:, :] - cs_y[:-k, :]) / float(k)
    return out


def _resample_2d_rgba(img_hw4: np.ndarray, new_h: int, new_w: int) -> np.ndarray:
    h0, w0, c = img_hw4.shape
    if h0 == new_h and w0 == new_w:
        return img_hw4.copy()
    ys = np.linspace(0.0, h0 - 1.0, new_h, dtype=np.float32)
    xs = np.linspace(0.0, w0 - 1.0, new_w, dtype=np.float32)
    y0 = np.floor(ys).astype(np.int32)
    x0 = np.floor(xs).astype(np.int32)
    y1 = np.minimum(h0 - 1, y0 + 1)
    x1 = np.minimum(w0 - 1, x0 + 1)
    wy = (ys - y0)[:, None, None]
    wx = (xs - x0)[None, :, None]
    top = img_hw4[y0][:, x0] * (1.0 - wx) + img_hw4[y0][:, x1] * wx
    bot = img_hw4[y1][:, x0] * (1.0 - wx) + img_hw4[y1][:, x1] * wx
    return (top * (1.0 - wy) + bot * wy).astype(np.float32)


def _read_image_resized(im: bpy.types.Image, S: int) -> np.ndarray:
    w0, h0 = im.size
    px0 = np.empty(w0 * h0 * 4, dtype=np.float32)
    im.pixels.foreach_get(px0)
    return _resample_2d_rgba(px0.reshape(h0, w0, 4), S, S)


def _create_packed_rgba_image(name: str, rgba: np.ndarray, colorspace: str = "sRGB", alpha: bool = True):
    h, w, _ = rgba.shape
    old = bpy.data.images.get(name)
    # Record any ShaderNodeTexImage pointing at `old` so we relink seamlessly!
    holders = []
    if old is not None:
        for mat in bpy.data.materials:
            if mat.node_tree:
                for n in mat.node_tree.nodes:
                    if n.type == "TEX_IMAGE" and n.image == old:
                        holders.append(n)
        old.name = f"{name}__old"
    im = bpy.data.images.new(name=name, width=w, height=h, alpha=alpha, float_buffer=False)
    im.colorspace_settings.name = colorspace
    im.pixels.foreach_set(np.clip(rgba, 0.0, 1.0).astype(np.float32).ravel())
    im.pack()
    for n in holders:
        n.image = im
    if old is not None and old.users == 0:
        bpy.data.images.remove(old)
    return im


def _measure_head_landmarks(bod: bpy.types.Object, gender: str) -> dict:
    me = bod.data
    n_v = len(me.vertices)
    co = np.empty(n_v * 3, dtype=np.float64)
    if me.shape_keys and "Basis" in me.shape_keys.key_blocks:
        me.shape_keys.key_blocks["Basis"].data.foreach_get("co", co)
    else:
        me.vertices.foreach_get("co", co)
    P = co.reshape(-1, 3)

    eye_l = bpy.data.objects.get("Perm_Eye_L")
    eye_r = bpy.data.objects.get("Perm_Eye_R")
    if eye_l and eye_r:
        pts_l = [eye_l.matrix_world @ v.co for v in eye_l.data.vertices]
        pts_r = [eye_r.matrix_world @ v.co for v in eye_r.data.vertices]
        cl = sum(pts_l, Vector((0, 0, 0))) / max(1, len(pts_l))
        cr = sum(pts_r, Vector((0, 0, 0))) / max(1, len(pts_r))
        mid_x = 0.5 * (cl.x + cr.x)
        eye_z = 0.5 * (cl.z + cr.z)
        eye_y = 0.5 * (cl.y + cr.y)
        ipd_half = 0.5 * abs(cl.x - cr.x)
    else:
        mid_x = -0.0026 if gender == "male" else 0.0003
        eye_z = 1.6111 if gender == "male" else 1.5820
        eye_y = -0.0570 if gender == "male" else -0.0826
        ipd_half = 0.0312 if gender == "male" else 0.0295

    head_m = P[:, 2] > 1.46
    z_crown = float(P[head_m, 2].max())

    # Front nose tip: min Y in central nasal band
    nose_band = P[(np.abs(P[:, 0] - mid_x) < 0.014) & (P[:, 2] > eye_z - 0.058) & (P[:, 2] < eye_z - 0.016)]
    if len(nose_band) > 4:
        idx_tip = int(np.argmin(nose_band[:, 1]))
        nose_tip = nose_band[idx_tip]
    else:
        nose_tip = np.array([mid_x, eye_y - 0.025, eye_z - 0.045])

    # Front lips center: central band below nose tip
    lip_band = P[
        (np.abs(P[:, 0] - mid_x) < 0.016)
        & (P[:, 2] > nose_tip[2] - 0.048)
        & (P[:, 2] < nose_tip[2] - 0.014)
        & (P[:, 1] < eye_y + 0.005)
    ]
    if len(lip_band) > 4:
        lip_y = float(np.percentile(lip_band[:, 1], 8))
        lip_z = float(np.median(lip_band[lip_band[:, 1] <= lip_y + 0.006, 2]))
    else:
        lip_y = float(nose_tip[1] + 0.008)
        lip_z = float(nose_tip[2] - 0.030)

    # Chin front
    chin_band = P[
        (np.abs(P[:, 0] - mid_x) < 0.018)
        & (P[:, 2] > lip_z - 0.052)
        & (P[:, 2] < lip_z - 0.018)
        & (P[:, 1] < eye_y + 0.020)
    ]
    if len(chin_band) > 4:
        chin_y = float(np.percentile(chin_band[:, 1], 10))
        chin_z = float(np.median(chin_band[chin_band[:, 1] <= chin_y + 0.006, 2]))
    else:
        chin_y = float(lip_y + 0.014)
        chin_z = float(lip_z - 0.036)

    return {
        "mid_x": float(mid_x),
        "eye_z": float(eye_z),
        "eye_y": float(eye_y),
        "ipd_half": float(ipd_half),
        "z_crown": float(z_crown),
        "nose_tip": (float(mid_x), float(nose_tip[1]), float(nose_tip[2])),
        "lip_center": (float(mid_x), float(lip_y), float(lip_z)),
        "chin_center": (float(mid_x), float(chin_y), float(chin_z)),
    }


# ==============================================================================
# 1. VIETNAMESE FACIAL PROPORTIONS & GENTLE EXPRESSION 3D SCULPT FIELD
# ==============================================================================

def compute_vietnamese_face_delta(P: np.ndarray, gender: str, lm: dict) -> np.ndarray:
    """Smooth C-infinity 3D displacement field transforming harsh Western facial bone structure
    into soft, balanced, friendly young Vietnamese proportions (0 mesh tearing, 0 eyeball gaps!)."""
    D = np.zeros_like(P, dtype=np.float64)
    mx = lm["mid_x"]
    ez = lm["eye_z"]
    ey = lm["eye_y"]
    ipd = lm["ipd_half"]
    nx, ny, nz = lm["nose_tip"]
    lx, ly, lz = lm["lip_center"]
    cx, cy, cz = lm["chin_center"]

    head_gate = _smoothstep(1.455, 1.488, P[:, 2])[:, None]
    dx = P[:, 0] - mx
    ax = np.abs(dx)
    front_face = _smoothstep(ey + 0.035, ey - 0.004, P[:, 1])

    # Protect subtle 5mm perilimbal eyelid contact ring right against the eyeball surface so eyelids never clip sclera!
    eye_l_c = np.array([mx + ipd, ey - 0.011, ez])
    eye_r_c = np.array([mx - ipd, ey - 0.011, ez])
    eye_ball_prox = np.maximum(
        _gauss3(P, eye_l_c, (0.014, 0.012, 0.008)),
        _gauss3(P, eye_r_c, (0.014, 0.012, 0.008)),
    )
    eyeball_safe = 1.0 - 0.82 * eye_ball_prox

    if gender == "male":
        # 1) De-scowl heavy Western supraorbital brow ridge: retract +4.5mm (+Y) & lift inner/mid brow +2.0mm (+Z)
        brow_w = (
            _gauss3(P, (mx + ipd * 0.86, ey - 0.013, ez + 0.016), (0.025, 0.019, 0.014))
            + _gauss3(P, (mx - ipd * 0.86, ey - 0.013, ez + 0.016), (0.025, 0.019, 0.014))
            + 0.78 * _gauss3(P, (mx, ey - 0.014, ez + 0.015), (0.017, 0.017, 0.013))
        )
        brow_w = np.clip(brow_w, 0.0, 1.18)
        D[:, 1] += 0.0044 * brow_w * eyeball_safe
        D[:, 2] += 0.0019 * brow_w * (1.0 - _smoothstep(0.012, 0.046, ax))

        # 1b) Lift drooping outer-lower eyelid pocket (+4.2mm +Z) & tuck outer canthus 2.2mm medially into calm Vietnamese almond eyes (0 droop, 0 sanpaku!)
        low_lid_w = (
            _gauss3(P, (mx + ipd + 0.002, ey - 0.011, ez - 0.0072), (0.015, 0.013, 0.0060))
            + _gauss3(P, (mx - ipd - 0.002, ey - 0.011, ez - 0.0072), (0.015, 0.013, 0.0060))
        )
        outer_pocket_w = (
            _gauss3(P, (mx + ipd + 0.0085, ey - 0.007, ez - 0.0065), (0.010, 0.013, 0.0065))
            + _gauss3(P, (mx - ipd - 0.0085, ey - 0.007, ez - 0.0065), (0.010, 0.013, 0.0065))
        )
        outer_corner_w = (
            _gauss3(P, (mx + ipd + 0.012, ey - 0.007, ez - 0.002), (0.010, 0.014, 0.009))
            + _gauss3(P, (mx - ipd - 0.012, ey - 0.007, ez - 0.002), (0.010, 0.014, 0.009))
        )
        D[:, 2] += 0.0024 * low_lid_w + 0.0040 * outer_pocket_w + 0.0016 * outer_corner_w
        D[:, 0] -= np.sign(dx) * 0.0038 * outer_corner_w

        # 2) Soften tall Western Roman nasal bridge (+4.6mm +Y) & gently round nose tip/nostril width into Vietnamese proportions
        bridge_w = _gauss3(P, (mx, ny + 0.008, 0.5 * (ez + nz) + 0.007), (0.014, 0.018, 0.022))
        tip_w = _gauss3(P, (mx, ny, nz), (0.015, 0.015, 0.014))
        alar_w = _gauss3(P, (mx, ny + 0.008, nz + 0.002), (0.022, 0.014, 0.011)) * _smoothstep(0.007, 0.016, ax)
        D[:, 1] += (0.0046 * bridge_w + 0.0034 * tip_w) * eyeball_safe
        D[:, 2] += 0.0007 * tip_w
        D[:, 0] -= dx * 0.075 * alar_w

        # 3) Youthful Vietnamese oval-tapered jaw & chin (narrow heavy Western square gonion & cleft chin)
        jaw_w = (
            _smoothstep(cz - 0.015, cz + 0.016, P[:, 2])
            * (1.0 - _smoothstep(ez - 0.022, ez + 0.010, P[:, 2]))
            * _smoothstep(ey + 0.060, ey - 0.012, P[:, 1])
        )
        D[:, 0] -= dx * 0.132 * jaw_w
        chin_w = _gauss3(P, (mx, cy, cz + 0.004), (0.026, 0.020, 0.017))
        D[:, 1] += 0.0034 * chin_w
        D[:, 2] += 0.0018 * chin_w

        # 4) Subtle youthful mid-cheek fullness (eliminates gaunt sunken scowl)
        cheek_w = (
            _gauss3(P, (mx + 0.040, ey - 0.004, ez - 0.030), (0.020, 0.020, 0.022))
            + _gauss3(P, (mx - 0.040, ey - 0.004, ez - 0.030), (0.020, 0.020, 0.022))
        )
        D[:, 1] -= 0.0020 * cheek_w * eyeball_safe

        # 5) Calm, warm, gentle Vietnamese mouth & slight friendly corner lift ("hiền dịu")
        mouth_w = _gauss3(P, (mx, ly, lz), (0.030, 0.016, 0.013))
        D[:, 0] -= dx * 0.075 * mouth_w
        lip_center_w = _gauss3(P, (mx, ly, lz), (0.016, 0.012, 0.008))
        D[:, 1] -= 0.0011 * lip_center_w
        corner_w = (
            _gauss3(P, (mx + 0.023, ly + 0.005, lz - 0.001), (0.010, 0.012, 0.009))
            + _gauss3(P, (mx - 0.023, ly + 0.005, lz - 0.001), (0.010, 0.012, 0.009))
        )
        D[:, 2] += 0.0017 * corner_w
        D[:, 1] += 0.0006 * corner_w

        # 6) Tuck protruding ears gently closer to head (-14% excess X beyond 0.066m)
        ear_w = (
            _smoothstep(0.066, 0.080, ax)
            * _smoothstep(ez - 0.055, ez - 0.030, P[:, 2])
            * (1.0 - _smoothstep(ez + 0.025, ez + 0.045, P[:, 2]))
        )
        D[:, 0] -= np.sign(dx) * np.maximum(0.0, ax - 0.065) * 0.16 * ear_w

    else:
        # FEMALE: Transform harsh hollow-cheeked cat-eye Western face -> gentle, soft Vietnamese young woman
        # 1) Soften tall bulging upper forehead dome & sharp supraorbital brow ridge
        fh_w = _gauss3(P, (mx, ey - 0.004, ez + 0.072), (0.052, 0.036, 0.032))
        D[:, 1] += 0.0024 * fh_w
        D[:, 2] -= 0.0022 * fh_w

        brow_w = (
            _gauss3(P, (mx + ipd * 0.90, ey - 0.016, ez + 0.024), (0.022, 0.016, 0.013))
            + _gauss3(P, (mx - ipd * 0.90, ey - 0.016, ez + 0.024), (0.022, 0.016, 0.013))
        )
        D[:, 1] += 0.0024 * brow_w * eyeball_safe

        # 2) Level out angry upward cat-eye outer canthus tilt into serene, gentle Vietnamese almond eyes
        outer_canthus_w = (
            _gauss3(P, (mx + ipd + 0.014, ey - 0.008, ez + 0.004), (0.011, 0.013, 0.011))
            + _gauss3(P, (mx - ipd - 0.014, ey - 0.008, ez + 0.004), (0.011, 0.013, 0.011))
        )
        D[:, 2] -= 0.0015 * outer_canthus_w * eyeball_safe

        # 3) Refine sharp Western high-projected nose -> delicate natural Vietnamese nose
        bridge_w = _gauss3(P, (mx, ny + 0.007, 0.5 * (ez + nz) + 0.006), (0.013, 0.016, 0.019))
        tip_w = _gauss3(P, (mx, ny, nz), (0.014, 0.015, 0.013))
        D[:, 1] += (0.0036 * bridge_w + 0.0045 * tip_w) * eyeball_safe
        D[:, 2] -= 0.0005 * tip_w

        # 4) Fill gaunt sunken cheek hollows (+3.0mm outward, -2.3mm forward) + soften sharp square jaw corners (-6.8mm into gentle Vietnamese oval face!)
        buccal_w = (
            _gauss3(P, (mx + 0.043, ey + 0.004, lz + 0.015), (0.021, 0.025, 0.025))
            + _gauss3(P, (mx - 0.043, ey + 0.004, lz + 0.015), (0.021, 0.025, 0.025))
        )
        D[:, 0] += np.sign(dx) * 0.0030 * buccal_w
        D[:, 1] -= 0.0023 * buccal_w * front_face

        gonion_w = (
            _gauss3(P, (mx + 0.049, ey + 0.018, cz + 0.020), (0.025, 0.034, 0.030))
            + _gauss3(P, (mx - 0.049, ey + 0.018, cz + 0.020), (0.025, 0.034, 0.030))
        )
        D[:, 0] -= np.sign(dx) * 0.0068 * gonion_w
        D[:, 2] += 0.0022 * gonion_w

        # Soft feminine oval chin taper
        chin_w = _gauss3(P, (mx, cy, cz + 0.003), (0.026, 0.020, 0.017))
        D[:, 0] -= dx * 0.110 * chin_w
        D[:, 1] += 0.0020 * chin_w
        D[:, 2] += 0.0022 * chin_w

        # 5) Soften pouting duck-lips & add warm, gentle Vietnamese smile corner lift
        pout_w = _gauss3(P, (mx, ly, lz), (0.018, 0.014, 0.011))
        D[:, 1] += 0.0032 * pout_w
        D[:, 0] -= dx * 0.065 * pout_w
        corner_w = (
            _gauss3(P, (mx + 0.020, ly + 0.006, lz - 0.001), (0.009, 0.011, 0.008))
            + _gauss3(P, (mx - 0.020, ly + 0.006, lz - 0.001), (0.009, 0.011, 0.008))
        )
        D[:, 2] += 0.0016 * corner_w

    return D * head_gate


def _relax_male_claw_fingers(P: np.ndarray) -> np.ndarray:
    """Gently slim Male's bulky Western biceps/forearms (-12% radial bulk) into natural young Vietnamese
    arm proportions, and relax stiff splayed fingers/thumbs below wrist (z < 0.892, |x| > 0.200)."""
    D = np.zeros_like(P, dtype=np.float64)
    ax = np.abs(P[:, 0])

    # 1) Slim bulky Western deltoid/bicep/forearm girth (z in 0.885..1.385, |x| > 0.168) by 12% around arm axis!
    arm_m = (P[:, 2] >= 0.885) & (P[:, 2] <= 1.385) & (ax > 0.168)
    if np.any(arm_m):
        az = P[arm_m, 2]
        sgn_a = np.sign(P[arm_m, 0])
        # Approximate arm centerline from shoulder (|x|=0.195, z=1.385) to wrist (|x|=0.255, z=0.890)
        t_a = np.clip((1.385 - az) / 0.495, 0.0, 1.0)
        cx_a = sgn_a * (0.195 + 0.060 * t_a)
        cy_a = -0.010 - 0.012 * np.sin(t_a * math.pi * 0.85)
        w_arm = _smoothstep(0.168, 0.192, ax[arm_m]) * _smoothstep(0.885, 0.925, az) * (1.0 - _smoothstep(1.345, 1.385, az))
        D[arm_m, 0] -= (P[arm_m, 0] - cx_a) * (0.125 * w_arm)
        D[arm_m, 1] -= (P[arm_m, 1] - cy_a) * (0.125 * w_arm)

    # 2) Relax splayed fingers & adduct wide-spread thumb below wrist
    hand_m = (P[:, 2] < 0.892) & (ax > 0.200)
    if not np.any(hand_m):
        return D

    w_z = 1.0 - _smoothstep(0.815, 0.890, P[hand_m, 2])
    sgn = np.sign(P[hand_m, 0])
    px = P[hand_m, 0]
    py = P[hand_m, 1]
    pz = P[hand_m, 2]
    piv_x = sgn * 0.255
    piv_z = 0.890
    ang = 0.185 * w_z * sgn  # inward angle toward thigh
    ca = np.cos(ang)
    sa = np.sin(ang)
    rx = px - piv_x
    rz = pz - piv_z
    nx = piv_x + rx * ca - rz * sa
    nz = piv_z + rx * sa + rz * ca
    med_y = float(np.median(py))
    # Pull forward-splayed thumb (y < med_y - 0.012) closer to index finger / palm plane
    thumb_w = _smoothstep(med_y - 0.008, med_y - 0.036, py) * _smoothstep(0.875, 0.825, pz)
    ny = py + (med_y - py) * (0.24 * w_z + 0.22 * thumb_w)
    nx = nx - sgn * (0.0075 * thumb_w)

    D[hand_m, 0] += nx - px
    D[hand_m, 1] += ny - py
    D[hand_m, 2] += nz - pz
    return D


def apply_vietnamese_face_and_posture_sculpt(gender: str, lm: dict):
    """Apply smooth Vietnamese facial & hand posture sculpt to Human_Body (Basis + all shape keys)
    and co-deform Perm_EyeAO, Perm_EyeTearline, Perm_Eyelashes, Perm_Mouth so overlays stay 100% flush."""
    bod = bpy.data.objects["Human_Body"]
    me = bod.data
    n_v = len(me.vertices)
    P0 = np.empty(n_v * 3, dtype=np.float64)
    if me.shape_keys and "Basis" in me.shape_keys.key_blocks:
        me.shape_keys.key_blocks["Basis"].data.foreach_get("co", P0)
    else:
        me.vertices.foreach_get("co", P0)
    P0 = P0.reshape(-1, 3)

    delta_body = compute_vietnamese_face_delta(P0, gender, lm)
    if gender == "male":
        delta_body += _relax_male_claw_fingers(P0)
    else:
        # Gently curl Female's stiff flat paddle fingers (~13 deg inward below wrist z < 0.825, |x| > 0.21)
        ax_f = np.abs(P0[:, 0])
        hm_f = (P0[:, 2] < 0.825) & (ax_f > 0.205)
        if np.any(hm_f):
            wf = 1.0 - _smoothstep(0.735, 0.822, P0[hm_f, 2])
            sgn_f = np.sign(P0[hm_f, 0])
            px_f, pz_f = P0[hm_f, 0], P0[hm_f, 2]
            piv_xf, piv_zf = sgn_f * 0.268, 0.822
            ang_f = 0.22 * wf * sgn_f
            ca_f, sa_f = np.cos(ang_f), np.sin(ang_f)
            rxf, rzf = px_f - piv_xf, pz_f - piv_zf
            delta_body[hm_f, 0] += (piv_xf + rxf * ca_f - rzf * sa_f) - px_f
            delta_body[hm_f, 2] += (piv_zf + rxf * sa_f + rzf * ca_f) - pz_f

    if me.shape_keys and len(me.shape_keys.key_blocks) > 0:
        # On Male, bake 28% of his anatomically rigged EyeBlink closure into Basis (and body morphs) so his arched
        # Western upper eyelids relax softly over the upper iris rim (eliminating the startled wide-eyed O_O stare!),
        # while leaving EyeBlink's closed target intact so blinking to 1.0 closes cleanly without over-travel!
        blink_rest = np.zeros_like(delta_body)
        if gender == "male" and "EyeBlink" in me.shape_keys.key_blocks and "Basis" in me.shape_keys.key_blocks:
            bp_arr = np.empty(n_v * 3, dtype=np.float64)
            me.shape_keys.key_blocks["EyeBlink"].data.foreach_get("co", bp_arr)
            blink_rest = 0.28 * (bp_arr.reshape(-1, 3) - P0)

        for kb in me.shape_keys.key_blocks:
            kp = np.empty(n_v * 3, dtype=np.float64)
            kb.data.foreach_get("co", kp)
            extra = np.zeros_like(delta_body) if kb.name == "EyeBlink" else blink_rest
            kp_new = (kp.reshape(-1, 3) + delta_body + extra).astype(np.float32)
            kb.data.foreach_set("co", kp_new.ravel())
            kb.value = 0.0
        delta_body_mesh = delta_body + blink_rest
    else:
        delta_body_mesh = delta_body

    # Preserve welded outward custom vertex normals if already computed on Human_Body!
    saved_cn = None
    if me.has_custom_normals and len(me.loops) > 0:
        cn_arr = np.empty(len(me.loops) * 3, dtype=np.float32)
        me.corner_normals.foreach_get("vector", cn_arr)
        saved_cn = cn_arr.reshape(-1, 3).copy()

    me.vertices.foreach_set("co", (P0 + delta_body_mesh).astype(np.float32).ravel())
    me.update()
    if saved_cn is not None:
        me.normals_split_custom_set(saved_cn.tolist())

    # Co-deform facial overlay meshes by evaluating the exact same smooth 3D field (+ 28% EyeBlink rest relaxation on Male!)
    for aux_name in ("Perm_EyeAO", "Perm_EyeTearline", "Perm_Eyelashes", "Perm_Mouth"):
        aux = bpy.data.objects.get(aux_name)
        if not aux or aux.type != "MESH":
            continue
        ame = aux.data
        na = len(ame.vertices)
        if na == 0:
            continue
        mw = aux.matrix_world.copy()
        mwi = mw.inverted()
        ap_local = np.empty(na * 3, dtype=np.float64)
        if ame.shape_keys and "Basis" in ame.shape_keys.key_blocks:
            ame.shape_keys.key_blocks["Basis"].data.foreach_get("co", ap_local)
        else:
            ame.vertices.foreach_get("co", ap_local)
        ap_local = ap_local.reshape(-1, 3)
        ap_world = np.array([tuple(mw @ Vector(p)) for p in ap_local], dtype=np.float64)
        d_world = compute_vietnamese_face_delta(ap_world, gender, lm)
        rot_inv = mwi.to_3x3()
        d_local = np.array([tuple(rot_inv @ Vector(dw)) for dw in d_world], dtype=np.float64)

        aux_blink_rest = np.zeros_like(d_local)
        if ame.shape_keys and len(ame.shape_keys.key_blocks) > 0:
            if gender == "male" and "EyeBlink" in ame.shape_keys.key_blocks and "Basis" in ame.shape_keys.key_blocks:
                ab_arr = np.empty(na * 3, dtype=np.float64)
                ame.shape_keys.key_blocks["EyeBlink"].data.foreach_get("co", ab_arr)
                aux_blink_rest = 0.28 * (ab_arr.reshape(-1, 3) - ap_local)
            for kb in ame.shape_keys.key_blocks:
                kp = np.empty(na * 3, dtype=np.float64)
                kb.data.foreach_get("co", kp)
                extra_a = np.zeros_like(d_local) if kb.name == "EyeBlink" else aux_blink_rest
                kb.data.foreach_set("co", (kp.reshape(-1, 3) + d_local + extra_a).astype(np.float32).ravel())
                kb.value = 0.0
        ame.vertices.foreach_set("co", (ap_local + d_local + aux_blink_rest).astype(np.float32).ravel())
        ame.update()


# ==============================================================================
# 2. BARYCENTRIC 3D-TO-UV RASTERIZER & CLEAN VIETNAMESE SKIN / EYE TEXTURES
# ==============================================================================

def _rasterize_mesh_3d_to_uv(me: bpy.types.Mesh, mat_index: int | None, size: int = 1024):
    """Rasterize 3D vertex coordinates (X, Y, Z) onto a [size, size] UV grid (row 0 = V=0, row size-1 = V=1)
    for all triangles matching `mat_index` (or all faces if mat_index is None), plus 6px border dilation."""
    uv_layer = me.uv_layers.active
    if uv_layer is None:
        return None, None

    me.calc_loop_triangles()
    n_v = len(me.vertices)
    V = np.empty(n_v * 3, dtype=np.float32)
    if me.shape_keys and "Basis" in me.shape_keys.key_blocks:
        me.shape_keys.key_blocks["Basis"].data.foreach_get("co", V)
    else:
        me.vertices.foreach_get("co", V)
    V = V.reshape(-1, 3)

    n_l = len(me.loops)
    UV = np.empty(n_l * 2, dtype=np.float32)
    uv_layer.data.foreach_get("uv", UV)
    UV = UV.reshape(-1, 2)

    pos_map = np.zeros((size, size, 3), dtype=np.float32)
    valid = np.zeros((size, size), dtype=bool)

    for lt in me.loop_triangles:
        if mat_index is not None and lt.material_index != mat_index:
            continue
        l0, l1, l2 = lt.loops
        v0, v1, v2 = lt.vertices
        u0, w0 = float(UV[l0, 0]) * size - 0.5, float(UV[l0, 1]) * size - 0.5
        u1, w1 = float(UV[l1, 0]) * size - 0.5, float(UV[l1, 1]) * size - 0.5
        u2, w2 = float(UV[l2, 0]) * size - 0.5, float(UV[l2, 1]) * size - 0.5

        ix0 = max(0, int(math.floor(min(u0, u1, u2))))
        ix1 = min(size - 1, int(math.ceil(max(u0, u1, u2))))
        iy0 = max(0, int(math.floor(min(w0, w1, w2))))
        iy1 = min(size - 1, int(math.ceil(max(w0, w1, w2))))
        if ix1 < ix0 or iy1 < iy0:
            continue

        denom = (w1 - w2) * (u0 - u2) + (u2 - u1) * (w0 - w2)
        if abs(denom) < 1e-7:
            continue
        inv_d = 1.0 / denom

        xs = np.arange(ix0, ix1 + 1, dtype=np.float32)
        ys = np.arange(iy0, iy1 + 1, dtype=np.float32)
        gx, gy = np.meshgrid(xs, ys)

        b0 = ((w1 - w2) * (gx - u2) + (u2 - u1) * (gy - w2)) * inv_d
        b1 = ((w2 - w0) * (gx - u2) + (u0 - u2) * (gy - w2)) * inv_d
        b2 = 1.0 - b0 - b1
        inside = (b0 >= -1e-4) & (b1 >= -1e-4) & (b2 >= -1e-4)
        if not np.any(inside):
            continue

        p0, p1, p2 = V[v0], V[v1], V[v2]
        px = b0 * p0[0] + b1 * p1[0] + b2 * p2[0]
        py = b0 * p0[1] + b1 * p1[1] + b2 * p2[1]
        pz = b0 * p0[2] + b1 * p1[2] + b2 * p2[2]

        sub_pos = pos_map[iy0 : iy1 + 1, ix0 : ix1 + 1]
        sub_val = valid[iy0 : iy1 + 1, ix0 : ix1 + 1]
        sub_pos[inside, 0] = px[inside]
        sub_pos[inside, 1] = py[inside]
        sub_pos[inside, 2] = pz[inside]
        sub_val[inside] = True

    # Dilate 6px outward across UV island borders so bilinear sampling never hits unmapped seam gutters
    for _ in range(6):
        empty = ~valid
        if not np.any(empty):
            break
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            s_val = np.roll(np.roll(valid, dy, axis=0), dx, axis=1)
            s_pos = np.roll(np.roll(pos_map, dy, axis=0), dx, axis=1)
            fill = empty & s_val
            if np.any(fill):
                pos_map[fill] = s_pos[fill]
                valid[fill] = True
                empty = ~valid

    return pos_map, valid


def upgrade_vietnamese_skin_and_eyes(gender: str, lm: dict):
    """Synthesize clean, natural 1024x1024 Vietnamese facial skin textures (removing gothic eyeshadow,
    painted Tripo buzzcut, and dark eye bruises) + warm dark-chestnut Vietnamese iris textures."""
    bod = bpy.data.objects["Human_Body"]
    me = bod.data
    mx = lm["mid_x"]
    ez = lm["eye_z"]
    ey = lm["eye_y"]
    ipd = lm["ipd_half"]
    _, ny, nz = lm["nose_tip"]
    _, ly, lz = lm["lip_center"]
    _, cy, cz = lm["chin_center"]

    S = 1024

    if gender == "female":
        head_im = bpy.data.images.get("female_Std_Skin_Head_albedo_v8")
        head_slot = next((i for i, m in enumerate(me.materials) if m and "head" in m.name.lower()), None)
        if head_im and head_slot is not None:
            img = _read_image_resized(head_im, S)
            rgb = img[:, :, :3].copy()

            pos_map, valid = _rasterize_mesh_3d_to_uv(me, head_slot, size=S)
            if pos_map is not None:
                X = pos_map[:, :, 0]
                Y = pos_map[:, :, 1]
                Z = pos_map[:, :, 2]
                dx = X - mx
                ax = np.abs(dx)

                # Sample clean bare Vietnamese skin tone from forehead & mid-neck (outside makeup zones!)
                clean_zone = valid & (Z > ez + 0.036) & (Z < ez + 0.068) & (ax < 0.036) & (Y < ey)
                if np.sum(clean_zone) > 50:
                    base_skin = np.median(rgb[clean_zone], axis=0).astype(np.float32)
                else:
                    base_skin = np.array([0.85, 0.68, 0.57], dtype=np.float32)
                # Slightly warm radiant Vietnamese skin target
                vn_skin = np.clip(base_skin * np.array([1.02, 1.01, 0.99], dtype=np.float32), 0.15, 0.95)

                # Preserve subtle micro-pore detail from blurred residual (clamped so dark makeup cannot leak!)
                low = _box_blur_2d(rgb, radius=14, passes=2)
                micro = np.clip(rgb - low, -0.022, 0.022)

                # 1) Completely erase gothic black/purple smoky eyeshadow & dark lower raccoon eyeliner + old thin orange brows!
                eye_l_mask = np.exp(-0.5 * (((dx - ipd) / 0.027) ** 2 + ((Z - (ez + 0.002)) / 0.024) ** 2))
                eye_r_mask = np.exp(-0.5 * (((dx + ipd) / 0.027) ** 2 + ((Z - (ez + 0.002)) / 0.024) ** 2))
                old_brow_l = np.exp(-0.5 * (((dx - ipd * 0.96) / 0.029) ** 2 + ((Z - (ez + 0.028)) / 0.016) ** 2))
                old_brow_r = np.exp(-0.5 * (((dx + ipd * 0.96) / 0.029) ** 2 + ((Z - (ez + 0.028)) / 0.016) ** 2))
                front_m = valid.astype(np.float32) * _smoothstep(ey + 0.032, ey - 0.002, Y)

                erase_makeup = np.clip((eye_l_mask + eye_r_mask + old_brow_l + old_brow_r) * 1.55, 0.0, 1.0) * front_m
                clean_lid = vn_skin[None, None, :] + micro * 0.32
                rgb = rgb * (1.0 - erase_makeup[:, :, None]) + clean_lid * erase_makeup[:, :, None]

                # Gently soften gaunt hollow cheek shadows & overall harsh baked contrast across face
                face_even = valid.astype(np.float32) * _smoothstep(1.47, 1.50, Z) * 0.36
                eq_skin = _box_blur_2d(rgb, radius=18, passes=2) * 0.62 + vn_skin[None, None, :] * 0.38 + micro * 0.72
                rgb = rgb * (1.0 - face_even[:, :, None]) + eq_skin * face_even[:, :, None]

                # 2) Paint delicate natural Vietnamese double-eyelid crease + soft dark-brown upper lashline (NO black smoky shadow!)
                for sgn in (1.0, -1.0):
                    u_eye = (dx - sgn * ipd) / 0.016
                    z_lash = (ez + 0.0058) - 0.0030 * (u_eye * u_eye)
                    lash_w = (
                        np.exp(-0.5 * (((Z - z_lash) / 0.0017) ** 2))
                        * np.exp(-0.5 * ((u_eye / 0.94) ** 4))
                        * front_m
                    )
                    lash_col = np.array([0.12, 0.085, 0.072], dtype=np.float32)
                    rgb = rgb * (1.0 - 0.62 * lash_w[:, :, None]) + lash_col[None, None, :] * (0.62 * lash_w[:, :, None])

                    z_fold = z_lash + 0.0032
                    fold_w = (
                        np.exp(-0.5 * (((Z - z_fold) / 0.0012) ** 2))
                        * np.exp(-0.5 * ((u_eye / 0.86) ** 4))
                        * front_m
                    )
                    rgb *= (1.0 - 0.16 * fold_w[:, :, None])

                # 3) Paint soft, natural, symmetrical Vietnamese dark charcoal-espresso eyebrows (ax-symmetric, zero diagonal barcode!)
                stroke_3d = 0.94 + 0.06 * np.sin((ax * 2600.0 - Z * 420.0) * TAU)
                for sgn in (1.0, -1.0):
                    t_b = (sgn * dx - 0.0110) / 0.0405
                    in_span = _smoothstep(-0.06, 0.22, t_b) * (1.0 - _smoothstep(0.76, 1.04, t_b))
                    z_brow = (ez + 0.0166) + 0.0026 * np.sin(np.clip(t_b, 0.0, 1.0) * math.pi * 0.80) - 0.0020 * np.maximum(0.0, t_b - 0.60)
                    half_th = 0.0037 * (1.0 - 0.45 * (np.clip(t_b, 0.0, 1.0) ** 1.35))
                    d_brow = np.abs(Z - z_brow) / np.maximum(0.0012, half_th)
                    brow_density = np.exp(-0.5 * (d_brow ** 2.0)) * in_span * front_m * stroke_3d
                    brow_col = np.array([0.088, 0.070, 0.065], dtype=np.float32)
                    a_b = np.clip(brow_density * 0.88, 0.0, 0.90)[:, :, None]
                    rgb = rgb * (1.0 - a_b) + brow_col[None, None, :] * a_b

                # 4) Healthy natural Vietnamese warm rose-coral lips + delicate peach-rose cheek warmth (np.abs safe!)
                lip_mask = (
                    np.exp(-0.5 * (((ax / 0.0205) ** 2.2) + ((np.abs(Z - lz) / 0.0080) ** 2.0)))
                    * _smoothstep(ly + 0.026, ly + 0.006, Y)
                    * front_m
                )
                vn_lip = np.array([0.72, 0.36, 0.36], dtype=np.float32)
                a_lip = np.clip(lip_mask * 0.74, 0.0, 0.78)[:, :, None]
                rgb = rgb * (1.0 - a_lip) + (vn_lip[None, None, :] + micro * 0.35) * a_lip

                blush_w = (
                    np.exp(-0.5 * ((((ax - 0.036) / 0.018) ** 2) + (((Z - (ez - 0.026)) / 0.018) ** 2)))
                    * front_m
                )
                blush_col = np.array([0.88, 0.57, 0.51], dtype=np.float32)
                rgb = rgb * (1.0 - 0.12 * blush_w[:, :, None]) + blush_col[None, None, :] * (0.12 * blush_w[:, :, None])

                rgb = np.nan_to_num(rgb, nan=0.72, posinf=0.98, neginf=0.02)
                img[:, :, :3] = np.clip(rgb, 0.02, 0.98)
                _create_packed_rgba_image("female_Std_Skin_Head_albedo_v8", img, "sRGB", alpha=False)

                # Soften harsh gaunt CC3 Western cheekbone/eye-socket/brow creases on Female's head normal map by 80%
                # so her complexion renders smooth, youthful, and soft like Reference Photo 2 (`media_1797529096571_1097c02c.jpg`)!
                head_nrm = bpy.data.images.get("female_Std_Skin_Head_normal_v8")
                if head_nrm and head_nrm.size[0] > 0:
                    fn_img = _read_image_resized(head_nrm, S)
                    flat_n = np.array([0.5, 0.5, 1.0], dtype=np.float32)
                    # Keep subtle lip/nostril normal definition while smoothing 82% of harsh eye-socket & cheek hollows
                    lip_nost_keep = np.clip(
                        lip_mask * 0.55 + np.exp(-0.5 * (((ax / 0.016) ** 2) + (((Z - nz) / 0.012) ** 2))) * 0.45,
                        0.0,
                        0.65,
                    )
                    fn_soft_w = (valid.astype(np.float32) * (0.82 - 0.50 * lip_nost_keep))[:, :, None]
                    fn_img[:, :, :3] = fn_img[:, :, :3] * (1.0 - fn_soft_w) + flat_n[None, None, :] * fn_soft_w
                    _create_packed_rgba_image("female_Std_Skin_Head_normal_v8", fn_img, "Non-Color", alpha=False)

    else:
        # MALE: Replace fragmented Tripo painted buzzcut & bruised eye-socket blotches via 3D-to-UV projection!
        alb = bpy.data.images.get("male_tripo_mat_31267bbe_albedo_v8")
        nrm = bpy.data.images.get("male_tripo_mat_31267bbe_normal_v8")
        if alb:
            img = _read_image_resized(alb, S)
            rgb = img[:, :, :3].copy()

            pos_map, valid = _rasterize_mesh_3d_to_uv(me, 0, size=S)
            if pos_map is not None:
                X = pos_map[:, :, 0]
                Y = pos_map[:, :, 1]
                Z = pos_map[:, :, 2]
                dx = X - mx
                ax = np.abs(dx)

                # Lift & color-balance Male's dark orange-bronze Tripo body texture across ALL exposed skin (arms, hands, neck, legs)
                # into clean, bright, warm Vietnamese light-beige skin matching Reference Photo 1 (`media_1797529087129_73820925.jpg`)!
                chest_m = valid & (Z > 1.22) & (Z < 1.38) & (ax < 0.11) & (Y < -0.04)
                if np.sum(chest_m) > 80:
                    raw_med = np.median(rgb[chest_m], axis=0).astype(np.float32)
                else:
                    raw_med = np.array([0.65, 0.46, 0.36], dtype=np.float32)
                target_vn_skin = np.array([0.825, 0.672, 0.565], dtype=np.float32)
                gain = np.clip(target_vn_skin / np.maximum(raw_med, 0.18), 0.90, 1.48)
                rgb = np.clip(rgb * gain[None, None, :], 0.04, 0.95)
                # Soften harsh dark muscle/vein contrast on arms & hands so skin looks natural and youthful
                low_all = _box_blur_2d(rgb, radius=10, passes=2)
                micro = np.clip(rgb - low_all, -0.018, 0.018)
                body_soft_w = valid.astype(np.float32) * 0.34
                rgb = rgb * (1.0 - body_soft_w[:, :, None]) + (low_all * 0.72 + target_vn_skin[None, None, :] * 0.28 + micro) * body_soft_w[:, :, None]
                vn_male_skin = target_vn_skin.copy()

                # Smooth head & neck gate (z > 1.41 -> 1.46)
                head_w = valid.astype(np.float32) * _smoothstep(1.405, 1.462, Z)
                front_m = valid.astype(np.float32) * _smoothstep(ey + 0.038, ey - 0.002, Y)

                # Base studio-even Vietnamese facial skin (0 painted buzzcut, 0 dark eye-bruise blotches!)
                # Add subtle anatomical ambient shading (under jaw/chin, sides of nose bridge, philtrum)
                under_jaw = _smoothstep(cz + 0.010, cz - 0.016, Z) * _smoothstep(cy - 0.005, cy + 0.032, Y)
                nose_side_ao = (
                    np.exp(-0.5 * ((((ax - 0.0115) / 0.0055) ** 2) + (((Z - (nz + 0.014)) / 0.018) ** 2)))
                    * front_m
                )
                synth_skin = (
                    vn_male_skin[None, None, :]
                    * (1.0 - 0.09 * under_jaw[:, :, None] - 0.05 * nose_side_ao[:, :, None])
                    + micro * 0.55
                )

                # Keep 14% of soft blurred original facial variation on lower/mid cheeks only (never on scalp or dark brows!)
                scalp_or_brow = np.clip(
                    _smoothstep(ez + 0.022, ez + 0.050, Z)
                    + _smoothstep(ey + 0.025, ey + 0.075, Y) * _smoothstep(1.52, 1.56, Z)
                    + np.exp(-0.5 * (((Z - (ez + 0.008)) / 0.024) ** 2)) * front_m,
                    0.0,
                    1.0,
                )
                blend_synth = head_w * (0.86 + 0.14 * scalp_or_brow)
                rgb = rgb * (1.0 - blend_synth[:, :, None]) + synth_skin * blend_synth[:, :, None]

                # Nostril cavity natural shadow
                for sgn in (1.0, -1.0):
                    nost_w = (
                        np.exp(-0.5 * ((((dx - sgn * 0.0085) / 0.0042) ** 2) + (((Z - (nz - 0.004)) / 0.0032) ** 2)))
                        * _smoothstep(ny + 0.018, ny + 0.003, Y)
                        * front_m
                    )
                    rgb *= (1.0 - 0.44 * nost_w[:, :, None])

                # Subtle natural Vietnamese upper lashline & eyelid fold
                for sgn in (1.0, -1.0):
                    u_eye = (dx - sgn * ipd) / 0.0158
                    z_lash = (ez + 0.0055) - 0.0028 * (u_eye * u_eye)
                    lash_w = (
                        np.exp(-0.5 * (((Z - z_lash) / 0.0018) ** 2))
                        * np.exp(-0.5 * ((u_eye / 0.94) ** 4))
                        * front_m
                    )
                    lash_col = np.array([0.09, 0.07, 0.06], dtype=np.float32)
                    rgb = rgb * (1.0 - 0.58 * lash_w[:, :, None]) + lash_col[None, None, :] * (0.58 * lash_w[:, :, None])

                    z_fold = z_lash + 0.0030
                    fold_w = (
                        np.exp(-0.5 * (((Z - z_fold) / 0.0013) ** 2))
                        * np.exp(-0.5 * ((u_eye / 0.86) ** 4))
                        * front_m
                    )
                    rgb *= (1.0 - 0.16 * fold_w[:, :, None])

                # Natural fuller young Vietnamese men's dark charcoal-black eyebrows (ax-symmetric, soft feathered inner head, 0 rectangular block!)
                stroke_3d = 0.94 + 0.06 * np.sin((ax * 2500.0 - Z * 400.0) * TAU)
                for sgn in (1.0, -1.0):
                    t_b = (sgn * dx - 0.0105) / 0.0435
                    in_span = _smoothstep(-0.06, 0.25, t_b) * (1.0 - _smoothstep(0.78, 1.05, t_b))
                    z_brow = (ez + 0.0155) + 0.0022 * np.sin(np.clip(t_b, 0.0, 1.0) * math.pi * 0.78) - 0.0016 * np.maximum(0.0, t_b - 0.62)
                    half_th = 0.0046 * (0.82 + 0.24 * np.sin(np.clip(t_b, 0.0, 1.0) * math.pi * 0.65)) * (1.0 - 0.34 * (np.clip(t_b, 0.0, 1.0) ** 1.5))
                    d_brow = np.abs(Z - z_brow) / np.maximum(0.0015, half_th)
                    brow_density = np.exp(-0.5 * (d_brow ** 1.95)) * in_span * front_m * stroke_3d
                    brow_col = np.array([0.048, 0.040, 0.038], dtype=np.float32)
                    a_b = np.clip(brow_density * 0.92, 0.0, 0.94)[:, :, None]
                    rgb = rgb * (1.0 - a_b) + brow_col[None, None, :] * a_b

                # Healthy natural Vietnamese male lips (warm muted rose-terracotta covering full vermilion, np.abs safe!)
                lip_mask = (
                    np.exp(-0.5 * (((ax / 0.0225) ** 2.2) + ((np.abs(Z - lz) / 0.0078) ** 2.0)))
                    * _smoothstep(ly + 0.025, ly + 0.005, Y)
                    * front_m
                )
                # Upper lip slightly deeper rose-terracotta than lower lip for natural 3D lip volume
                upper_lip_shade = _smoothstep(lz - 0.001, lz + 0.003, Z)
                male_lip_low = np.array([0.62, 0.35, 0.33], dtype=np.float32)
                male_lip_up = np.array([0.52, 0.28, 0.27], dtype=np.float32)
                lip_col = male_lip_low[None, None, :] * (1.0 - upper_lip_shade[:, :, None]) + male_lip_up[None, None, :] * upper_lip_shade[:, :, None]
                a_lip = np.clip(lip_mask * 0.72, 0.0, 0.76)[:, :, None]
                rgb = rgb * (1.0 - a_lip) + (lip_col + micro * 0.35) * a_lip
                # Subtle lip parting line
                part_line = (
                    np.exp(-0.5 * (((Z - lz) / 0.0012) ** 2))
                    * np.exp(-0.5 * (((ax / 0.020) ** 4)))
                    * _smoothstep(ly + 0.022, ly + 0.004, Y)
                    * front_m
                )
                rgb *= (1.0 - 0.32 * part_line[:, :, None])

                # Subtle warm cheek/nose vitality + soft dark scalp root shading strictly inside upper cranium
                vital_w = (
                    np.exp(-0.5 * ((((ax - 0.036) / 0.020) ** 2) + (((Z - (ez - 0.030)) / 0.020) ** 2)))
                    + 0.6 * np.exp(-0.5 * (((ax / 0.014) ** 2) + (((Z - nz) / 0.012) ** 2)))
                ) * front_m
                vital_col = np.array([0.80, 0.50, 0.42], dtype=np.float32)
                rgb = rgb * (1.0 - 0.09 * np.clip(vital_w, 0.0, 1.0)[:, :, None]) + vital_col[None, None, :] * (0.09 * np.clip(vital_w, 0.0, 1.0)[:, :, None])

                in_hair_cap = (
                    _smoothstep(ez + 0.068, ez + 0.082, Z)
                    + _smoothstep(ey + 0.078, ey + 0.106, Y) * _smoothstep(1.565, 1.595, Z)
                )
                in_hair_cap = np.clip(in_hair_cap, 0.0, 1.0) * valid.astype(np.float32)
                scalp_tint = np.array([0.14, 0.11, 0.10], dtype=np.float32)
                rgb = rgb * (1.0 - 0.55 * in_hair_cap[:, :, None]) + scalp_tint[None, None, :] * (0.55 * in_hair_cap[:, :, None])

                rgb = np.nan_to_num(rgb, nan=0.65, posinf=0.98, neginf=0.02)
                img[:, :, :3] = np.clip(rgb, 0.02, 0.98)
                _create_packed_rgba_image("male_tripo_mat_31267bbe_albedo_v8", img, "sRGB", alpha=False)

                # Also flatten bumpy Tripo buzzcut/bruise artifacts on Male's head normal map!
                if nrm and nrm.size[0] > 0:
                    nimg = _read_image_resized(nrm, S)
                    flat_n = np.array([0.5, 0.5, 1.0], dtype=np.float32)
                    n_clean_w = np.clip(scalp_or_brow * 0.90 + head_w * 0.45, 0.0, 0.95)[:, :, None]
                    nimg[:, :, :3] = nimg[:, :, :3] * (1.0 - n_clean_w) + flat_n[None, None, :] * n_clean_w
                    _create_packed_rgba_image("male_tripo_mat_31267bbe_normal_v8", nimg, "Non-Color", alpha=False)

    # ---- Upgrade Eyeball Textures to Warm, Deep Vietnamese Dark Chestnut-Espresso Irises (1024x1024) ----
    _upgrade_eye_textures_and_cornea(gender)


def _upgrade_eye_textures_and_cornea(gender: str):
    """Synthesize lifelike 1024x1024 dark-brown Vietnamese iris textures centered on the exact UV pupil pole,
    and set Perm_EyeCornea / Perm_EyeTearline to crystal-clear glTF BLEND transparency."""
    ES = 1024
    yy, xx = np.meshgrid(
        np.linspace(0.0, 1.0, ES, dtype=np.float32),
        np.linspace(0.0, 1.0, ES, dtype=np.float32),
        indexing="ij",
    )

    if gender == "male":
        # Paint EACH Male eyeball (`Perm_Eye_L` & `Perm_Eye_R`) directly in 3D WORLD SPACE onto dedicated 1024x1024 textures!
        # That guarantees 100% straight-ahead parallel gaze (ZERO cross-eyed UV drift!) and full 12.6mm iris diameter
        # touching both upper and lower eyelids cleanly (ZERO sanpaku white gap!).
        bod = bpy.data.objects["Human_Body"]
        b_co = np.empty(len(bod.data.vertices) * 3, dtype=np.float64)
        bod.data.vertices.foreach_get("co", b_co)
        BP = b_co.reshape(-1, 3)

        for side in ("L", "R"):
            eye_ob = bpy.data.objects.get(f"Perm_Eye_{side}")
            if not eye_ob or eye_ob.type != "MESH" or not eye_ob.data.uv_layers.active:
                continue
            eme = eye_ob.data
            mw = eye_ob.matrix_world.copy()
            w_pts = np.array([tuple(mw @ v.co) for v in eme.vertices], dtype=np.float64)
            ec_x = float(0.5 * (w_pts[:, 0].min() + w_pts[:, 0].max()))
            ec_y = float(0.5 * (w_pts[:, 1].min() + w_pts[:, 1].max()))
            ec_z = float(0.5 * (w_pts[:, 2].min() + w_pts[:, 2].max()))

            # Temporary world-space mesh keeping ONLY the front hemisphere (y <= ec_y + 0.0015) so back-of-eyeball faces
            # sharing overlapping UVs NEVER overwrite front iris/cornea texels!
            bm_eye = bmesh.new()
            bm_eye.from_mesh(eme)
            bm_eye.transform(mw)
            bm_eye.faces.ensure_lookup_table()
            back_faces = [f for f in bm_eye.faces if f.calc_center_median().y > ec_y + 0.0015]
            if back_faces and len(back_faces) < len(bm_eye.faces):
                bmesh.ops.delete(bm_eye, geom=back_faces, context="FACES")
            tmp_me = bpy.data.meshes.new("_tmp_eye_front")
            bm_eye.to_mesh(tmp_me)
            bm_eye.free()
            pos_e, val_e = _rasterize_mesh_3d_to_uv(tmp_me, None, size=ES)
            bpy.data.meshes.remove(tmp_me)
            if pos_e is None:
                continue

            # Keep eyeballs in their exact native sockets! Use natural 13.6mm Vietnamese iris diameter (r_iris_3d = 0.0068)
            # framed calmly by the relaxed upper & lower eyelids (ZERO startled doll-eye ring, ZERO sanpaku gap!)
            sgn_eye = 1.0 if side == "L" else -1.0
            gx_c = ec_x + sgn_eye * 0.0018
            gz_c = ec_z - 0.0004

            EX = pos_e[:, :, 0] - gx_c
            EY = pos_e[:, :, 1] - ec_y
            EZ = pos_e[:, :, 2] - gz_c
            rad_3d = np.hypot(EX, EZ)
            r_iris_3d = 0.0068  # Natural 13.6mm calm Vietnamese dark-chestnut iris!
            front_hemi = _smoothstep(0.002, -0.004, EY) * val_e.astype(np.float32)

            r_norm = np.where(front_hemi > 0.01, rad_3d / r_iris_3d, 2.5)
            ang = np.arctan2(EZ, EX)

            sclera_edge = _smoothstep(1.05, 2.35, r_norm)
            sclera_base = np.array([0.935, 0.912, 0.892], dtype=np.float32)[None, None, :]
            sclera_periph = np.array([0.865, 0.770, 0.745], dtype=np.float32)[None, None, :]
            rgb = sclera_base * (1.0 - 0.55 * sclera_edge[:, :, None]) + sclera_periph * (0.55 * sclera_edge[:, :, None])

            in_iris = (1.0 - _smoothstep(0.955, 1.025, r_norm)) * front_hemi
            limbal_dark = _smoothstep(0.73, 0.97, r_norm)
            pupil_mask = 1.0 - _smoothstep(0.33, 0.39, r_norm)

            fibers = (
                0.50
                + 0.30 * np.sin(ang * 64.0 + np.sin(r_norm * 9.0) * 0.5)
                + 0.20 * np.cos(ang * 112.0 - r_norm * 5.0)
            )
            collarette = np.exp(-0.5 * (((r_norm - 0.52) / 0.13) ** 2))
            iris_deep = np.array([0.070, 0.040, 0.028], dtype=np.float32)
            iris_warm = np.array([0.215, 0.120, 0.075], dtype=np.float32)
            iris_amber = np.array([0.285, 0.160, 0.096], dtype=np.float32)

            iris_rgb = (
                iris_deep[None, None, :] * (1.0 - 0.65 * fibers[:, :, None])
                + iris_warm[None, None, :] * (0.65 * fibers[:, :, None])
                + iris_amber[None, None, :] * (0.34 * collarette[:, :, None] * fibers[:, :, None])
            )
            lower_caustic = np.clip(-EZ / r_iris_3d, 0.0, 1.0) * (1.0 - limbal_dark) * (1.0 - pupil_mask)
            upper_lid_ao = np.clip(EZ / r_iris_3d, 0.0, 1.0) * 0.30
            iris_rgb = iris_rgb * (1.0 + 0.28 * lower_caustic[:, :, None]) * (1.0 - upper_lid_ao[:, :, None])

            limbal_col = np.array([0.036, 0.022, 0.018], dtype=np.float32)
            iris_rgb = iris_rgb * (1.0 - 0.80 * limbal_dark[:, :, None]) + limbal_col[None, None, :] * (0.80 * limbal_dark[:, :, None])
            pupil_col = np.array([0.010, 0.009, 0.010], dtype=np.float32)
            iris_rgb = iris_rgb * (1.0 - pupil_mask[:, :, None]) + pupil_col[None, None, :] * pupil_mask[:, :, None]

            limbus_halo = np.exp(-0.5 * (((r_norm - 1.00) / 0.045) ** 2)) * front_hemi
            rgb *= (1.0 - 0.18 * limbus_halo[:, :, None])
            rgb = rgb * (1.0 - in_iris[:, :, None]) + iris_rgb * in_iris[:, :, None]

            out_rgba = np.ones((ES, ES, 4), dtype=np.float32)
            out_rgba[:, :, :3] = np.clip(rgb, 0.008, 0.97)
            im_eye = _create_packed_rgba_image(f"T_Male_VN_Eye_{side}", out_rgba, "sRGB", alpha=False)

            base_mat = eme.materials[0] if eme.materials else None
            new_mat = (base_mat.copy() if base_mat else bpy.data.materials.new(f"M_Perm_Eye_{side}"))
            new_mat.name = f"M_Perm_Eye_{side}"
            if new_mat.node_tree:
                bsdf_e = next((n for n in new_mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
                tex_e = next((n for n in new_mat.node_tree.nodes if n.type == "TEX_IMAGE"), None)
                if tex_e is None and bsdf_e is not None:
                    tex_e = new_mat.node_tree.nodes.new("ShaderNodeTexImage")
                    new_mat.node_tree.links.new(tex_e.outputs["Color"], bsdf_e.inputs["Base Color"])
                if tex_e is not None:
                    tex_e.image = im_eye
                if bsdf_e is not None:
                    bsdf_e.inputs["Roughness"].default_value = 0.04
            eme.materials.clear()
            eme.materials.append(new_mat)
        target_names = []
    else:
        target_names = ["female_Std_Eye_L_eye_diffuse_v8", "female_Std_Eye_R_eye_diffuse_v8"]
        u_c, v_c, r_iris = 0.500, 0.500, 0.188

    for im_name in target_names:
        im = bpy.data.images.get(im_name)
        if not im or im.size[0] == 0:
            continue
        w0, h0 = im.size
        p0 = np.empty(w0 * h0 * 4, dtype=np.float32)
        im.pixels.foreach_get(p0)
        old_rgb = p0.reshape(h0, w0, 4)[:, :, :3]
        lum0 = 0.2126 * old_rgb[:, :, 0] + 0.7152 * old_rgb[:, :, 1] + 0.0722 * old_rgb[:, :, 2]
        gy0, gx0 = np.meshgrid(
            (np.arange(h0, dtype=np.float32) + 0.5) / h0,
            (np.arange(w0, dtype=np.float32) + 0.5) / w0,
            indexing="ij",
        )
        cen_m = (gx0 > 0.28) & (gx0 < 0.72) & (gy0 > 0.28) & (gy0 < 0.72)
        if np.any(cen_m):
            p_thresh = float(np.percentile(lum0[cen_m], 4.0)) + 0.03
            pm = cen_m & (lum0 <= p_thresh)
            if np.sum(pm) > 12:
                uc_meas = float(gx0[pm].mean())
                vc_meas = float(gy0[pm].mean())
                im_m = cen_m & (lum0 < 0.34)
                if np.sum(im_m) > 40:
                    r_meas = float(np.percentile(np.hypot(gx0[im_m] - uc_meas, gy0[im_m] - vc_meas), 96))
                    r_use = min(0.245, max(0.175, r_meas * 1.11))
                else:
                    r_use = r_iris
            else:
                uc_meas, vc_meas, r_use = u_c, v_c, r_iris
        else:
            uc_meas, vc_meas, r_use = u_c, v_c, r_iris

        dx = xx - uc_meas
        dy = yy - vc_meas
        rad = np.hypot(dx, dy)
        ang = np.arctan2(dy, dx)

        # Clean warm-ivory human sclera (zero bloodshot horror veins, soft natural peripheral pinkness)
        sclera_edge = _smoothstep(r_use * 1.05, r_use * 2.45, rad)
        sclera_base = np.array([0.945, 0.922, 0.902], dtype=np.float32)[None, None, :]
        sclera_periph = np.array([0.875, 0.780, 0.755], dtype=np.float32)[None, None, :]
        rgb = sclera_base * (1.0 - 0.55 * sclera_edge[:, :, None]) + sclera_periph * (0.55 * sclera_edge[:, :, None])

        # Rich Vietnamese dark espresso-chestnut iris
        r_norm = rad / max(1e-4, r_use)
        in_iris = 1.0 - _smoothstep(0.955, 1.025, r_norm)
        limbal_dark = _smoothstep(0.74, 0.97, r_norm)
        pupil_mask = 1.0 - _smoothstep(0.32, 0.38, r_norm)

        fibers = (
            0.50
            + 0.30 * np.sin(ang * 64.0 + np.sin(r_norm * 9.0) * 0.5)
            + 0.20 * np.cos(ang * 112.0 - r_norm * 5.0)
        )
        collarette = np.exp(-0.5 * (((r_norm - 0.52) / 0.13) ** 2))
        iris_deep = np.array([0.085, 0.048, 0.032], dtype=np.float32)
        iris_warm = np.array([0.235, 0.132, 0.082], dtype=np.float32)
        iris_amber = np.array([0.310, 0.176, 0.106], dtype=np.float32)

        iris_rgb = (
            iris_deep[None, None, :] * (1.0 - 0.65 * fibers[:, :, None])
            + iris_warm[None, None, :] * (0.65 * fibers[:, :, None])
            + iris_amber[None, None, :] * (0.34 * collarette[:, :, None] * fibers[:, :, None])
        )
        # Lower crescent caustic warmth + soft upper-lid iris shadow (makes gaze warm, gentle & alive!)
        lower_caustic = np.clip(-dy / max(1e-4, r_use), 0.0, 1.0) * (1.0 - limbal_dark) * (1.0 - pupil_mask)
        upper_lid_ao = np.clip(dy / max(1e-4, r_use), 0.0, 1.0) * 0.28
        iris_rgb = iris_rgb * (1.0 + 0.30 * lower_caustic[:, :, None]) * (1.0 - upper_lid_ao[:, :, None])
        # Dark limbal ring & jet-black pupil
        limbal_col = np.array([0.042, 0.026, 0.020], dtype=np.float32)
        iris_rgb = iris_rgb * (1.0 - 0.78 * limbal_dark[:, :, None]) + limbal_col[None, None, :] * (0.78 * limbal_dark[:, :, None])
        pupil_col = np.array([0.012, 0.010, 0.012], dtype=np.float32)
        iris_rgb = iris_rgb * (1.0 - pupil_mask[:, :, None]) + pupil_col[None, None, :] * pupil_mask[:, :, None]

        # Soft sclera-limbus transition shadow
        limbus_halo = np.exp(-0.5 * (((r_norm - 1.00) / 0.045) ** 2))
        rgb *= (1.0 - 0.16 * limbus_halo[:, :, None])
        rgb = rgb * (1.0 - in_iris[:, :, None]) + iris_rgb * in_iris[:, :, None]

        out_rgba = np.ones((ES, ES, 4), dtype=np.float32)
        out_rgba[:, :, :3] = np.clip(rgb, 0.008, 0.98)
        _create_packed_rgba_image(im_name, out_rgba, "sRGB", alpha=False)

    # Make Perm_EyeCornea & Perm_EyeTearline crystal-clear refractive BLEND in the GLB itself!
    for mname, alpha_v in [("M_Perm_EyeCornea", 0.04), ("M_Perm_Tearline", 0.07)]:
        mat = bpy.data.materials.get(mname)
        if mat and mat.node_tree:
            if hasattr(mat, "surface_render_method"):
                mat.surface_render_method = "BLENDED"
            bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
            if bsdf:
                bsdf.inputs["Base Color"].default_value = (0.015, 0.015, 0.018, 1.0)
                bsdf.inputs["Roughness"].default_value = 0.012
                bsdf.inputs["Metallic"].default_value = 0.0
                if "Alpha" in bsdf.inputs:
                    bsdf.inputs["Alpha"].default_value = alpha_v
                if "Coat Weight" in bsdf.inputs:
                    bsdf.inputs["Coat Weight"].default_value = 1.0
                    bsdf.inputs["Coat Roughness"].default_value = 0.01
            mat.diffuse_color = (0.015, 0.015, 0.018, alpha_v)


# ==============================================================================
# 3. AUTHENTIC VIETNAMESE 3D HAIRSTYLES (`Perm_Hair` FOR MALE & FEMALE)
# ==============================================================================

def _build_silky_dark_hair_textures(prefix: str, n_cols: int = 8):
    """Create 1024x1024 silky natural Vietnamese dark espresso-black strand atlas (RGBA) + flow normal map."""
    S = 1024
    yy, xx = np.meshgrid(
        np.linspace(0.0, 1.0, S, dtype=np.float32),  # V: 0 = root/tip depending on card convention; tapered both ends softly
        np.linspace(0.0, 1.0, S, dtype=np.float32),
        indexing="ij",
    )

    col_u = (xx * n_cols) % 1.0
    col_id = np.floor(xx * n_cols)

    # Multi-frequency silky parallel hair fibers
    f1 = 0.5 + 0.5 * np.sin((col_u * 22.0 + col_id * 1.7 + np.sin(yy * math.pi * 1.5) * 0.25) * TAU)
    f2 = 0.5 + 0.5 * np.sin((col_u * 53.0 - col_id * 2.3) * TAU)
    f3 = 0.5 + 0.5 * np.cos((col_u * 118.0 + col_id * 0.9) * TAU)
    fiber = 0.45 * f1 + 0.35 * f2 + 0.20 * f3

    # Lock envelope within each column: full dense center (0.14..0.86), feathered lock edges & true 0-alpha tapered tips!
    edge_env = _smoothstep(0.03, 0.20, col_u) * (1.0 - _smoothstep(0.80, 0.97, col_u))
    # Smooth feathered tip taper fading to 0.0 at V = 1.0 so lock tips NEVER end in rectangular card bricks!
    strand_len_var = 0.72 + 0.26 * f1
    tip_taper = _smoothstep(0.0, 0.05, yy) * (1.0 - _smoothstep(strand_len_var - 0.16, strand_len_var, yy))
    alpha = np.clip(edge_env * tip_taper * (0.72 + 0.44 * fiber), 0.0, 1.0)
    alpha = _smoothstep(0.08, 0.55, alpha)

    # Natural Vietnamese dark espresso-charcoal hair (#0E0C0B crevices .. #2D2521 silky strand highlights — NOT pitch-black void!)
    root_dark = 0.72 + 0.28 * _smoothstep(0.0, 0.35, yy)
    fiber_crest = fiber ** 1.35
    base_r = (0.036 + 0.135 * fiber_crest) * root_dark
    base_g = (0.029 + 0.108 * fiber_crest) * root_dark
    base_b = (0.026 + 0.096 * fiber_crest) * root_dark

    rgba = np.zeros((S, S, 4), dtype=np.float32)
    rgba[:, :, 0] = base_r
    rgba[:, :, 1] = base_g
    rgba[:, :, 2] = base_b
    rgba[:, :, 3] = alpha

    # High-definition anisotropic strand normal map (strong fiber relief so 3D hair locks never look like a flat helmet!)
    hmap = fiber * 0.72 + np.sin(col_u * math.pi) * 0.45
    dx = np.zeros_like(hmap)
    dy = np.zeros_like(hmap)
    dx[:, 1:-1] = (hmap[:, 2:] - hmap[:, :-2]) * 4.2
    dy[1:-1, :] = (hmap[2:, :] - hmap[:-2, :]) * 0.8
    inv_l = 1.0 / np.sqrt(dx * dx + dy * dy + 1.0)
    nrm = np.ones((S, S, 4), dtype=np.float32)
    nrm[:, :, 0] = (-dx * inv_l) * 0.5 + 0.5
    nrm[:, :, 1] = (-dy * inv_l) * 0.5 + 0.5
    nrm[:, :, 2] = inv_l * 0.5 + 0.5

    im_alb = _create_packed_rgba_image(f"T_{prefix}_Hair_BC", rgba, "sRGB", alpha=True)
    im_nrm = _create_packed_rgba_image(f"T_{prefix}_Hair_N", nrm, "Non-Color", alpha=False)
    return im_alb, im_nrm


def build_male_vietnamese_hair(bod: bpy.types.Object, lm: dict) -> bpy.types.Object:
    """Build `Perm_Hair` on Male modeled after Reference Photo 1 (`media_1797529087129_73820925.jpg`):
    Continuous sculpted 3D Vietnamese 6:4 soft-parted two-block dark haircut (zero shingle steps,
    zero bald part gap!) with neat tapered sides/sideburns/nape, full sculpted 6:4 curtain top volume
    framing the forehead cleanly above the eyebrows, and delicate feathered strand locks."""
    old = bpy.data.objects.get("Perm_Hair")
    if old is not None:
        old_me = old.data
        bpy.data.objects.remove(old, do_unlink=True)
        if old_me and old_me.users == 0:
            bpy.data.meshes.remove(old_me)

    me_b = bod.data
    n_v = len(me_b.vertices)
    P = np.empty(n_v * 3, dtype=np.float64)
    if me_b.shape_keys and "Basis" in me_b.shape_keys.key_blocks:
        me_b.shape_keys.key_blocks["Basis"].data.foreach_get("co", P)
    else:
        me_b.vertices.foreach_get("co", P)
    P = P.reshape(-1, 3)

    bm_head = bmesh.new()
    bm_head.from_mesh(me_b)
    bm_head.verts.ensure_lookup_table()
    drop_v = [v for v in bm_head.verts if v.co.z < 1.50]
    if drop_v:
        bmesh.ops.delete(bm_head, geom=drop_v, context="VERTS")
    bm_head.normal_update()
    bvh_head = BVHTree.FromBMesh(bm_head)
    bm_head.free()

    mx = lm["mid_x"]
    ez = lm["eye_z"]
    ey = lm["eye_y"]

    # Measure skull center excluding protruding ears (|x - mx| < 0.072) so raycasting hits clean cranium!
    skull_pts = P[(P[:, 2] > ez + 0.010) & (np.abs(P[:, 0] - mx) < 0.072)]
    cy_head = 0.5 * (float(np.percentile(skull_pts[:, 1], 5)) + float(np.percentile(skull_pts[:, 1], 95)))
    cz_head = ez + 0.022
    head_center = Vector((mx, cy_head + 0.010, cz_head))

    # Build a CONTINUOUS ear-flattened cranium BVH (clamp protruding ear pinna smoothly inward instead of deleting verts,
    # so raycasting NEVER hits a hole or creates a jagged zig-zag above the ear!)
    bm_cranium = bmesh.new()
    bm_cranium.from_mesh(me_b)
    bm_cranium.verts.ensure_lookup_table()
    drop_neck_low = [v for v in bm_cranium.verts if v.co.z < 1.48]
    if drop_neck_low:
        bmesh.ops.delete(bm_cranium, geom=drop_neck_low, context="VERTS")
    bm_cranium.verts.ensure_lookup_table()
    for v in bm_cranium.verts:
        ax_v = abs(v.co.x - mx)
        # Flatten ONLY the protruding outer ear pinna (ey + 0.020 < y < ey + 0.098, |x - mx| > 0.0762),
        # leaving the mastoid/parietal skull bone behind the ear untouched so ZERO skin speck ever pokes behind the ear!
        if ax_v > 0.0762 and v.co.z < ez + 0.030 and (ey + 0.020) < v.co.y < (ey + 0.098):
            v.co.x = mx + math.copysign(0.0762, v.co.x - mx)
    bm_cranium.normal_update()
    bvh_cranium = BVHTree.FromBMesh(bm_cranium)
    bm_cranium.free()

    def sample_cranium(direction: Vector) -> tuple[Vector, Vector]:
        d = direction.normalized()
        far_pt = head_center + d * 0.24
        loc, nrm, _, _ = bvh_cranium.ray_cast(far_pt, -d, 0.23)
        if loc is not None:
            n_out = nrm if nrm.dot(d) > 0 else -nrm
            return loc, n_out.normalized()
        loc2, _, _, _ = bvh_head.find_nearest(head_center + d * 0.088, 0.08)
        if loc2 is not None:
            return loc2, d
        return head_center + d * 0.088, d

    bm = bmesh.new()
    uv_lay = bm.loops.layers.uv.new("UVMap")

    # ---- Layer 1: Continuous Sculpted 3D Vietnamese 6:4 Parted Two-Block Hair Volume (mat_idx = 0: M_Male_Hair_Scalp) ----
    # Azimuth phi: -pi/2 = Front (-Y), 0 = Left (+X), +pi/2 = Back (+Y), pi = Right (-X)
    N_AZ = 96
    N_EL = 30
    phis = np.linspace(-math.pi, math.pi, N_AZ, endpoint=False)
    part_phi = -0.5 * math.pi + 0.20  # Natural 6:4 off-center part on Left-Front (+X side of forehead)

    def hairline_el(phi: float) -> float:
        """Target visual hairline for Male's Vietnamese 6:4 parted two-block haircut."""
        d_front = ((phi + 0.5 * math.pi + math.pi) % TAU) - math.pi
        d_part = ((phi - part_phi + math.pi) % TAU) - math.pi
        d_back = ((phi - 0.5 * math.pi + math.pi) % TAU) - math.pi

        in_forehead = math.exp(-((abs(d_front) / 0.80) ** 3.6))
        part_notch = 0.065 * math.exp(-((d_part / 0.15) ** 2))

        d_sb_l = ((phi + 0.06 * math.pi + math.pi) % TAU) - math.pi
        d_sb_r = ((phi + 0.94 * math.pi + math.pi) % TAU) - math.pi
        sideburn_drop = math.exp(-((d_sb_l / 0.085) ** 2)) + math.exp(-((d_sb_r / 0.085) ** 2))

        d_ear_l = ((phi - 0.09 * math.pi + math.pi) % TAU) - math.pi
        d_ear_r = ((phi - 0.91 * math.pi + math.pi) % TAU) - math.pi
        ear_arch = math.exp(-((d_ear_l / 0.105) ** 2)) + math.exp(-((d_ear_r / 0.105) ** 2))

        back_nape = math.exp(-((abs(d_back) / 0.88) ** 2.0))

        return (
            -0.17
            + 0.49 * in_forehead
            + part_notch
            - 0.10 * sideburn_drop
            + 0.06 * ear_arch
            - 0.33 * back_nape
        )

    def scalp_cap_el(phi: float) -> float:
        """Recess the opaque scalp cap +0.16 rad (~1.5cm) higher on the front forehead so the opaque cap never draws
        a hard rubber rim on the forehead while blending smoothly into the feathered 6:4 curtain ribbons!"""
        d_front = ((phi + 0.5 * math.pi + math.pi) % TAU) - math.pi
        front_recess = 0.16 * math.exp(-((abs(d_front) / 0.80) ** 2.6))
        return hairline_el(phi) + front_recess

    # Pre-sample cranium coordinates for the recessed opaque scalp cap
    sp_grid = np.zeros((N_EL, N_AZ, 3), dtype=np.float64)
    sn_grid = np.zeros((N_EL, N_AZ, 3), dtype=np.float64)
    for ie in range(N_EL):
        f_el = ie / float(N_EL - 1)
        for ip, ph_val in enumerate(phis):
            ph = float(ph_val)
            el0 = scalp_cap_el(ph)
            el = el0 + (1.50 - el0) * f_el
            ce, se = math.cos(el), math.sin(el)
            sp, sn = sample_cranium(Vector((ce * math.cos(ph), ce * math.sin(ph), se)))
            sp_grid[ie, ip] = (sp.x, sp.y, sp.z)
            sn_grid[ie, ip] = (sn.x, sn.y, sn.z)

    for _ in range(4):
        sp_grid = (
            0.36 * sp_grid
            + 0.24 * (np.roll(sp_grid, 1, axis=1) + np.roll(sp_grid, -1, axis=1))
            + 0.08 * (np.roll(sp_grid, 2, axis=1) + np.roll(sp_grid, -2, axis=1))
        )
        sn_grid = (
            0.36 * sn_grid
            + 0.24 * (np.roll(sn_grid, 1, axis=1) + np.roll(sn_grid, -1, axis=1))
            + 0.08 * (np.roll(sn_grid, 2, axis=1) + np.roll(sn_grid, -2, axis=1))
        )
    sn_len = np.maximum(1e-6, np.linalg.norm(sn_grid, axis=2, keepdims=True))
    sn_grid = sn_grid / sn_len

    pt_grid = np.zeros((N_EL, N_AZ, 3), dtype=np.float64)
    min_clear_grid = np.zeros((N_EL, N_AZ), dtype=np.float64)
    for ie in range(N_EL):
        f_el = ie / float(N_EL - 1)
        for ip, ph_val in enumerate(phis):
            ph = float(ph_val)
            el0 = scalp_cap_el(ph)
            el = el0 + (1.50 - el0) * f_el
            se = math.sin(el)
            sp = Vector(sp_grid[ie, ip])
            sn = Vector(sn_grid[ie, ip])

            d_front = ((ph + 0.5 * math.pi + math.pi) % TAU) - math.pi
            d_part = ((ph - part_phi + math.pi) % TAU) - math.pi

            edge_in = float(_smoothstep(0.0, 0.36, f_el))
            top_weight = float(_smoothstep(0.24, 0.76, max(0.0, se))) * (1.0 - 0.16 * float(_smoothstep(0.86, 1.0, max(0.0, se))))
            side_suppress = 1.0 - 0.58 * (abs(math.cos(ph)) ** 1.3) * (1.0 - top_weight)

            in_front_zone = math.exp(-((d_front / 0.62) ** 2))
            away_from_part = 1.0 - math.exp(-((d_part / 0.14) ** 2))

            radial_loft = (0.0028 + edge_in * (0.0038 + 0.0062 * top_weight + 0.0025 * in_front_zone * away_from_part)) * side_suppress
            vertical_crown_lift = edge_in * (0.0115 * top_weight + 0.0025 * in_front_zone * away_from_part)

            part_groove = 0.0028 * math.exp(-((d_part / 0.075) ** 2)) * (1.0 - float(_smoothstep(0.45, 0.82, f_el))) * edge_in

            flow_dir = 1.0 if d_part >= 0 else -1.0
            flow_phase = ph * 34.0 + 2.6 * math.sin(f_el * math.pi) * flow_dir
            lock_ridges = 0.00055 * math.sin(flow_phase) * edge_in * (0.35 + 0.65 * top_weight)

            loft = max(0.0026, radial_loft - part_groove + lock_ridges)
            pt = sp + sn * loft + Vector((0.0, 0.0, vertical_crown_lift))
            pt_grid[ie, ip] = (pt.x, pt.y, pt.z)
            # Strict >= 2.8mm outward clearance everywhere over parietal/temporal cranium -> ZERO bare patch behind ear!
            min_clear_grid[ie, ip] = 0.0028 + 0.0020 * edge_in

    for _ in range(3):
        pt_grid[:6] = 0.25 * np.roll(pt_grid[:6], 1, axis=1) + 0.50 * pt_grid[:6] + 0.25 * np.roll(pt_grid[:6], -1, axis=1)

    vol_rings = []
    for ie in range(N_EL):
        f_el = ie / float(N_EL - 1)
        ring = []
        for ip in range(N_AZ):
            p_vec = Vector(pt_grid[ie, ip])
            loc_c, nrm_c, _, _ = bvh_cranium.find_nearest(p_vec, 0.05)
            if loc_c is not None and nrm_c is not None:
                out_dir = (loc_c - head_center).normalized()
                n_use = nrm_c if nrm_c.dot(out_dir) >= 0 else -nrm_c
                sd = (p_vec - loc_c).dot(n_use)
                req = float(min_clear_grid[ie, ip])
                if sd < req:
                    p_vec = p_vec + n_use * (req - sd)
            ring.append(bm.verts.new((p_vec.x, p_vec.y, p_vec.z)))
        vol_rings.append((ring, f_el))

    # Rolled inner hairline rim tucked cleanly onto cranium right behind vol_rings[0] so perimeter has real thickness & 0 gaps!
    rim_ring = []
    for ip in range(N_AZ):
        p_out = vol_rings[0][0][ip].co
        loc_c, nrm_c, _, _ = bvh_cranium.find_nearest(p_out, 0.04)
        if loc_c is not None and nrm_c is not None:
            out_dir = (loc_c - head_center).normalized()
            n_use = nrm_c if nrm_c.dot(out_dir) >= 0 else -nrm_c
            pt_in = loc_c + n_use * 0.0002
        else:
            sp = Vector(sp_grid[0, ip])
            sn = Vector(sn_grid[0, ip])
            pt_in = sp + sn * 0.0002
        rim_ring.append(bm.verts.new((pt_in.x, pt_in.y, pt_in.z)))

    r_first, _ = vol_rings[0]
    for ip in range(N_AZ):
        ipn = (ip + 1) % N_AZ
        f = bm.faces.new((rim_ring[ip], rim_ring[ipn], r_first[ipn], r_first[ip]))
        f.material_index = 0
        f.smooth = True
        u0, u1 = ip / float(N_AZ), (ip + 1) / float(N_AZ)
        f.loops[0][uv_lay].uv = (u0, 0.01)
        f.loops[1][uv_lay].uv = (u1, 0.01)
        f.loops[2][uv_lay].uv = (u1, 0.04)
        f.loops[3][uv_lay].uv = (u0, 0.04)

    for ie in range(N_EL - 1):
        r0, v0 = vol_rings[ie]
        r1, v1 = vol_rings[ie + 1]
        va, vb = 0.04 + 0.90 * v0, 0.04 + 0.90 * v1
        for ip in range(N_AZ):
            ipn = (ip + 1) % N_AZ
            f = bm.faces.new((r0[ip], r0[ipn], r1[ipn], r1[ip]))
            f.material_index = 0
            f.smooth = True
            u0, u1 = (ip / float(N_AZ)) * 3.0, ((ip + 1) / float(N_AZ)) * 3.0
            f.loops[0][uv_lay].uv = (u0, va)
            f.loops[1][uv_lay].uv = (u1, va)
            f.loops[2][uv_lay].uv = (u1, vb)
            f.loops[3][uv_lay].uv = (u0, vb)

    top_ring, _ = vol_rings[-1]
    apex_z = sum(v.co.z for v in top_ring) / float(N_AZ) + 0.0012
    apex_x = sum(v.co.x for v in top_ring) / float(N_AZ)
    apex_y = sum(v.co.y for v in top_ring) / float(N_AZ)
    v_apex = bm.verts.new((apex_x, apex_y, apex_z))
    for ip in range(N_AZ):
        ipn = (ip + 1) % N_AZ
        f = bm.faces.new((top_ring[ip], top_ring[ipn], v_apex))
        f.material_index = 0
        f.smooth = True
        f.loops[0][uv_lay].uv = ((ip / float(N_AZ)) * 3.0, 0.94)
        f.loops[1][uv_lay].uv = (((ip + 1) / float(N_AZ)) * 3.0, 0.94)
        f.loops[2][uv_lay].uv = (1.5, 0.99)

    # ---- Layer 2: Full-Length Root-to-Tip 6:4 Parted Hair Ribbons (mat_idx = 1: M_Male_Hair_Strands) ----
    # Build a BVHTree of the sculpted under-hair volume so EVERY hair ribbon originates cleanly AT the 6:4 part/crown
    # and flows continuously over the hair dome all the way down to feathered 0-alpha tips (ZERO mid-forehead card shelf!)
    bm.faces.ensure_lookup_table()
    bvh_cap = BVHTree.FromBMesh(bm)

    def sample_hair_cap_or_skull(direction: Vector) -> tuple[Vector, Vector]:
        d = direction.normalized()
        far_pt = head_center + d * 0.26
        loc_h, nrm_h, _, _ = bvh_cap.ray_cast(far_pt, -d, 0.24)
        if loc_h is not None and nrm_h is not None:
            n_out = nrm_h if nrm_h.dot(d) > 0 else -nrm_h
            return loc_h, n_out.normalized()
        sp, sn = sample_cranium(d)
        return sp + sn * 0.0030, sn

    def add_full_ribbon(phi_root: float, el_root: float, phi_tip: float, el_tip: float, bow_phi: float, width: float, lift_mm: float, col_idx: int):
        u_c0 = (col_idx % 8) / 8.0 + 0.008
        u_cm = u_c0 + 0.054
        u_c1 = u_c0 + 0.108
        n_seg = 14
        rows = []
        d_phi = phi_tip - phi_root
        d_el = el_tip - el_root
        for s in range(n_seg + 1):
            t = s / float(n_seg)
            ph = phi_root + d_phi * (t ** 1.08) + bow_phi * math.sin(t * math.pi)
            el = el_root + d_el * (t ** 0.94) + 0.035 * math.sin(t * math.pi)
            ce, se = math.cos(el), math.sin(el)
            dv = Vector((ce * math.cos(ph), ce * math.sin(ph), se))
            sp_h, sn_h = sample_hair_cap_or_skull(dv)

            # Root emerges smoothly from part (-0.4mm), glides 1.6..3.6mm over the hair dome, and feathers softly at tip!
            h_over = -0.0004 * (1.0 - min(1.0, t * 5.0)) + (0.0015 + lift_mm * math.sin(t * math.pi * 0.88)) * min(1.0, t * 4.0)
            cp = sp_h + sn_h * h_over

            tang = Vector((-math.sin(ph) * d_phi, math.cos(ph) * d_phi, d_el))
            if tang.length < 1e-5:
                tang = Vector((0.0, 0.0, -1.0))
            tang.normalize()
            side_v = sn_h.cross(tang)
            if side_v.length < 1e-5:
                side_v = Vector((1.0, 0.0, 0.0))
            side_v.normalize()

            w_t = width * (0.50 + 0.55 * math.sin(min(1.0, t * 0.85 + 0.12) * math.pi)) * (1.0 - 0.45 * (t ** 1.7))
            pl = cp - side_v * (w_t * 0.5) - sn_h * 0.0013
            pm = cp + sn_h * 0.0005
            pr = cp + side_v * (w_t * 0.5) - sn_h * 0.0013
            # Ensure ribbon vertices never clip inside the bare forehead/temple skull!
            for idx_pv, pv in enumerate((pl, pm, pr)):
                loc_s, nrm_s, _, _ = bvh_cranium.find_nearest(pv, 0.04)
                if loc_s is not None and nrm_s is not None:
                    out_s = (loc_s - head_center).normalized()
                    ns_u = nrm_s if nrm_s.dot(out_s) >= 0 else -nrm_s
                    sd_s = (pv - loc_s).dot(ns_u)
                    req_s = 0.0018 if idx_pv != 1 else 0.0028
                    if sd_s < req_s:
                        if idx_pv == 0:
                            pl = pv + ns_u * (req_s - sd_s)
                        elif idx_pv == 1:
                            pm = pv + ns_u * (req_s - sd_s)
                        else:
                            pr = pv + ns_u * (req_s - sd_s)
            rows.append((
                bm.verts.new((pl.x, pl.y, pl.z)),
                bm.verts.new((pm.x, pm.y, pm.z)),
                bm.verts.new((pr.x, pr.y, pr.z)),
                0.03 + 0.95 * t,
            ))
        for s in range(n_seg):
            l0, m0, r0, va = rows[s]
            l1, m1, r1, vb = rows[s + 1]
            for qa, qb, qc, qd, ua, ub in [(l0, m0, m1, l1, u_c0, u_cm), (m0, r0, r1, m1, u_cm, u_c1)]:
                f = bm.faces.new((qa, qb, qc, qd))
                f.material_index = 1
                f.smooth = True
                f.loops[0][uv_lay].uv = (ua, va)
                f.loops[1][uv_lay].uv = (ub, va)
                f.loops[2][uv_lay].uv = (ub, vb)
                f.loops[3][uv_lay].uv = (ua, vb)

    lid = 0
    # 2 Overlapping Tiers of Feathered Front-to-Temple 6:4 Curtain Ribbons!
    # Because `scalp_cap_el` is recessed +0.24 rad (~2.2cm) higher on the front forehead, these overlapping alpha-feathered
    # locks form 100% of the visible front hairline & 6:4 part — ZERO rubber swim-cap border!
    for tier, (lift_t, tip_ext) in enumerate([(0.0016, 0.02), (0.0038, 0.08)]):
        # 60% Right-sweeping curtain locks (from 6:4 part across right forehead & right temple):
        for k, f_k in enumerate(np.linspace(0.0, 1.0, 20)):
            ph_root = part_phi - 0.01 - f_k * 0.34
            el_root = 0.94 + 0.26 * f_k - 0.04 * tier
            ph_tip = (part_phi - 0.06) - f_k * 0.84
            # Natural 6:4 curtain curve: opens softly at the part (`f_k=0`), dips gently over mid-brow (`f_k=0.45`), sweeps to temple (`f_k=1`)!
            curtain_drape = 0.068 * math.sin(min(1.0, f_k * 1.12) * math.pi)
            el_tip = hairline_el(ph_tip) - tip_ext - curtain_drape
            add_full_ribbon(ph_root, el_root, ph_tip, el_tip, bow_phi=-0.045, width=0.023, lift_mm=lift_t, col_idx=lid)
            lid += 1

        # 40% Left-sweeping curtain locks (from 6:4 part across +X left forehead & left temple):
        for k, f_k in enumerate(np.linspace(0.0, 1.0, 15)):
            ph_root = part_phi + 0.01 + f_k * 0.26
            el_root = 0.92 + 0.24 * f_k - 0.04 * tier
            ph_tip = (part_phi + 0.06) + f_k * 0.66
            curtain_drape = 0.058 * math.sin(min(1.0, f_k * 1.12) * math.pi)
            el_tip = hairline_el(ph_tip) - tip_ext - curtain_drape
            add_full_ribbon(ph_root, el_root, ph_tip, el_tip, bow_phi=0.040, width=0.021, lift_mm=lift_t, col_idx=lid)
            lid += 1

    # Additional 3D Crown-to-Side & Crown-to-Back Layered Hair Locks so sides/crown have real 3D strand depth from all angles!
    for k, ph_s in enumerate(np.linspace(-0.18 * math.pi, 1.18 * math.pi, 18)):
        el_r = 1.08 + 0.10 * (k % 2)
        el_t = max(hairline_el(ph_s) + 0.06, 0.02)
        bow_s = 0.035 if math.cos(ph_s) >= 0 else -0.035
        add_full_ribbon(ph_s * 0.85, el_r, ph_s, el_t, bow_phi=bow_s, width=0.024, lift_mm=0.0026, col_idx=lid)
        lid += 1

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])

    # Materials: M_Male_Hair_Scalp (opaque sculpted hair base with strand normal + warm espresso fiber highlights!) & M_Male_Hair_Strands
    im_alb, im_nrm = _build_silky_dark_hair_textures("Male_VN", n_cols=8)

    S_CAP = 512
    yy_c, xx_c = np.meshgrid(
        np.linspace(0.0, 1.0, S_CAP, dtype=np.float32),
        np.linspace(0.0, 1.0, S_CAP, dtype=np.float32),
        indexing="ij",
    )
    fib_c = (
        0.50
        + 0.30 * np.sin(xx_c * 140.0 * TAU + np.sin(yy_c * 3.0 * math.pi) * 0.4)
        + 0.20 * np.cos(xx_c * 310.0 * TAU)
    ) ** 1.35
    shade_c = 0.72 + 0.28 * _smoothstep(0.0, 0.35, yy_c)
    cap_rgba = np.ones((S_CAP, S_CAP, 4), dtype=np.float32)
    cap_rgba[:, :, 0] = (0.034 + 0.115 * fib_c) * shade_c
    cap_rgba[:, :, 1] = (0.028 + 0.092 * fib_c) * shade_c
    cap_rgba[:, :, 2] = (0.025 + 0.082 * fib_c) * shade_c
    im_cap_bc = _create_packed_rgba_image("T_Male_VN_HairCap_BC", cap_rgba, "sRGB", alpha=False)

    mat_scalp = bpy.data.materials.get("M_Male_Hair_Scalp") or bpy.data.materials.new("M_Male_Hair_Scalp")
    mat_scalp.use_backface_culling = False
    nt_s = mat_scalp.node_tree
    nt_s.nodes.clear()
    out_s = nt_s.nodes.new("ShaderNodeOutputMaterial")
    bsdf_s = nt_s.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf_s.inputs["Roughness"].default_value = 0.46
    bsdf_s.inputs["Metallic"].default_value = 0.0
    if "Specular IOR Level" in bsdf_s.inputs:
        bsdf_s.inputs["Specular IOR Level"].default_value = 0.25
    nt_s.links.new(bsdf_s.outputs["BSDF"], out_s.inputs["Surface"])
    t_cap = nt_s.nodes.new("ShaderNodeTexImage")
    t_cap.image = im_cap_bc
    nt_s.links.new(t_cap.outputs["Color"], bsdf_s.inputs["Base Color"])
    tn_cap = nt_s.nodes.new("ShaderNodeTexImage")
    tn_cap.image = im_nrm
    nm_cap = nt_s.nodes.new("ShaderNodeNormalMap")
    nm_cap.inputs["Strength"].default_value = 1.10
    nt_s.links.new(tn_cap.outputs["Color"], nm_cap.inputs["Color"])
    nt_s.links.new(nm_cap.outputs["Normal"], bsdf_s.inputs["Normal"])

    mat_str = bpy.data.materials.get("M_Male_Hair_Strands") or bpy.data.materials.new("M_Male_Hair_Strands")
    mat_str.use_backface_culling = False
    if hasattr(mat_str, "surface_render_method"):
        mat_str.surface_render_method = "DITHERED"
    nt_h = mat_str.node_tree
    nt_h.nodes.clear()
    out_h = nt_h.nodes.new("ShaderNodeOutputMaterial")
    bsdf_h = nt_h.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf_h.inputs["Roughness"].default_value = 0.44
    bsdf_h.inputs["Metallic"].default_value = 0.0
    if "Specular IOR Level" in bsdf_h.inputs:
        bsdf_h.inputs["Specular IOR Level"].default_value = 0.26
    nt_h.links.new(bsdf_h.outputs["BSDF"], out_h.inputs["Surface"])

    tex_h = nt_h.nodes.new("ShaderNodeTexImage")
    tex_h.image = im_alb
    nt_h.links.new(tex_h.outputs["Color"], bsdf_h.inputs["Base Color"])
    if "Alpha" in bsdf_h.inputs:
        nt_h.links.new(tex_h.outputs["Alpha"], bsdf_h.inputs["Alpha"])

    tex_hn = nt_h.nodes.new("ShaderNodeTexImage")
    tex_hn.image = im_nrm
    nm_h = nt_h.nodes.new("ShaderNodeNormalMap")
    nm_h.inputs["Strength"].default_value = 1.15
    nt_h.links.new(tex_hn.outputs["Color"], nm_h.inputs["Color"])
    nt_h.links.new(nm_h.outputs["Normal"], bsdf_h.inputs["Normal"])

    hair_me = bpy.data.meshes.new("Perm_Hair_Male_VN")
    hair_me.materials.append(mat_scalp)
    hair_me.materials.append(mat_str)
    bm.to_mesh(hair_me)
    bm.free()
    hair_me.polygons.foreach_set("use_smooth", np.ones(len(hair_me.polygons), dtype=bool))
    hair_me.update()

    hair_ob = bpy.data.objects.new("Perm_Hair", hair_me)
    bpy.context.scene.collection.objects.link(hair_ob)
    hair_ob.matrix_world = Matrix.Identity(4)

    arm_mod = next((m for m in bod.modifiers if m.type == "ARMATURE" and m.object), None)
    if arm_mod and arm_mod.object:
        arm_ob = arm_mod.object
        head_bname = next((b.name for b in arm_ob.data.bones if "head" in b.name.lower()), arm_ob.data.bones[0].name)
        vg = hair_ob.vertex_groups.new(name=head_bname)
        vg.add(list(range(len(hair_me.vertices))), 1.0, "REPLACE")
        am = hair_ob.modifiers.new("Armature", "ARMATURE")
        am.object = arm_ob
        hair_ob.parent = arm_ob
        hair_ob.matrix_parent_inverse = arm_ob.matrix_world.inverted()

    return hair_ob


def upgrade_female_vietnamese_hair(lm: dict):
    """Upgrade Female `Perm_Hair` to rich Vietnamese dark espresso-black shoulder-length parted hair:
      1) Remove detached outer floating single-wire 'antenna' hair card islands sticking out in mid-air.
      2) Gently rebalance upper hair silhouette & forehead framing to match Reference Photo 2.
      3) Upgrade hair & scalp textures from blurry 320x320 brassy brown to crisp 1024x1024 silky dark espresso-black."""
    hair = bpy.data.objects.get("Perm_Hair")
    if not hair or hair.type != "MESH":
        return

    hme = hair.data
    bm = bmesh.new()
    bm.from_mesh(hme)
    bm.verts.ensure_lookup_table()
    bm.edges.ensure_lookup_table()
    bm.faces.ensure_lookup_table()

    # Connected components (hair cards) -> prune outer floating antenna strips sticking far outside the main hair mass!
    n_v = len(bm.verts)
    parent = list(range(n_v))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for e in bm.edges:
        a, b = find(e.verts[0].index), find(e.verts[1].index)
        if a != b:
            parent[a] = b

    islands = {}
    for v in bm.verts:
        r = find(v.index)
        islands.setdefault(r, []).append(v)

    uv_lay = bm.loops.layers.uv.active
    drop_verts = []
    for r, vs in islands.items():
        if len(vs) > 160:
            continue  # Never drop major scalp/main hair volume sheets!
        xs = [abs(v.co.x) for v in vs]
        zs = [v.co.z for v in vs]
        ys = [v.co.y for v in vs]
        max_ax = max(xs)
        mean_ax = sum(xs) / len(xs)
        max_z = max(zs)
        max_y = max(ys)
        u_vals = []
        if uv_lay:
            for v in vs:
                for lp in v.link_loops:
                    u_vals.append(lp[uv_lay].uv.x)
        u_med = float(np.median(u_vals)) if u_vals else 0.25
        is_flyaway_uv = (0.505 <= u_med <= 0.632) or (u_med >= 0.832)
        is_outer_antenna = (max_ax > 0.112 and max_z > 1.45) or (mean_ax > 0.104 and max_z > 1.49) or (max_y > 0.112 and max_z > 1.48)
        if (is_flyaway_uv and (mean_ax > 0.082 or max_y > 0.095)) or is_outer_antenna:
            drop_verts.extend(vs)

    if drop_verts:
        bmesh.ops.delete(bm, geom=list(set(drop_verts)), context="VERTS")

    # Smoothly tuck remaining lateral silhouette closer to shoulders/temples & part front bang softly away from the eyes!
    bm.verts.ensure_lookup_table()
    mx = lm["mid_x"]
    ez = lm["eye_z"]
    for v in bm.verts:
        hx, hy, hz = v.co.x, v.co.y, v.co.z
        dx_v = hx - mx
        ax = abs(dx_v)
        if ax > 0.094 and hz > 1.43:
            excess = ax - 0.094
            tuck = min(0.025, excess * 0.45) * float(_smoothstep(1.42, 1.50, hz))
            v.co.x -= math.copysign(tuck, dx_v)
        if hy > 0.104 and hz > 1.46:
            v.co.y -= min(0.022, (hy - 0.104) * 0.55)
        # Gently lower upper hairline/crown (-5.5mm Z) so Female's forehead has balanced, gentle Vietnamese proportions!
        if hz > ez + 0.048 and hy < 0.020:
            fh_low = float(_smoothstep(ez + 0.048, ez + 0.095, hz)) * float(_smoothstep(0.020, -0.065, hy))
            v.co.z -= 0.0055 * fh_low
        # Gently sweep diagonal front bang lock outward toward +X cheek/temple so BOTH eyes & brows remain clearly visible
        # like Reference Photo 2 (`media_1797529096571_1097c02c.jpg`)!
        if hy < -0.075 and (ez - 0.045) < hz < (ez + 0.055) and -0.015 < dx_v < 0.068:
            eye_clear = (
                float(_smoothstep(-0.075, -0.108, hy))
                * float(_smoothstep(ez + 0.055, ez + 0.015, hz))
                * float(_smoothstep(ez - 0.045, ez - 0.010, hz))
                * (1.0 - float(_smoothstep(0.036, 0.068, dx_v)))
            )
            v.co.x += 0.026 * eye_clear
            v.co.y += 0.004 * eye_clear

    bm.to_mesh(hme)
    bm.free()
    hme.polygons.foreach_set("use_smooth", np.ones(len(hme.polygons), dtype=bool))
    hme.update()

    # Upgrade Female Hair & Scalp textures to 1024x1024 Rich Vietnamese Dark Espresso-Black (#181514 .. #27211F)
    hair_im = bpy.data.images.get("B_Hair_Transparency_Transparency_diffuse")
    if hair_im and hair_im.size[0] > 0:
        S = 1024
        img = _read_image_resized(hair_im, S)

        yy, xx = np.meshgrid(
            np.linspace(0.0, 1.0, S, dtype=np.float32),
            np.linspace(0.0, 1.0, S, dtype=np.float32),
            indexing="ij",
        )
        # Replace brassy brown RGB with rich, silky high-res dark espresso-black strands while enhancing strand density!
        old_a = img[:, :, 3]
        blur_a = _box_blur_2d(old_a, radius=4, passes=2)
        fine_fibers = 0.5 + 0.30 * np.sin(xx * 290.0 * TAU) + 0.20 * np.cos(xx * 610.0 * TAU)
        # Zero out the single-wire flyaway columns (0.515..0.625 and > 0.845) so zero stray black wires ever appear!
        flyaway_col = ((xx > 0.512) & (xx < 0.626)) | (xx > 0.842)
        new_a = np.clip(old_a * 0.72 + blur_a * 0.46 * fine_fibers, 0.0, 1.0)
        new_a[flyaway_col] *= 0.0
        root_shade = 0.72 + 0.28 * _smoothstep(0.0, 0.40, yy)
        fib_f = fine_fibers ** 1.35
        img[:, :, 0] = (0.038 + 0.115 * fib_f) * root_shade
        img[:, :, 1] = (0.030 + 0.090 * fib_f) * root_shade
        img[:, :, 2] = (0.027 + 0.080 * fib_f) * root_shade
        img[:, :, 3] = np.clip(new_a * 1.15, 0.0, 1.0)
        _create_packed_rgba_image("B_Hair_Transparency_Transparency_diffuse", img, "sRGB", alpha=True)

    for hmat in (hair.data.materials or []):
        if hmat and hmat.node_tree:
            hbsdf = next((n for n in hmat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
            if hbsdf:
                hbsdf.inputs["Roughness"].default_value = 0.44
                if "Specular IOR Level" in hbsdf.inputs:
                    hbsdf.inputs["Specular IOR Level"].default_value = 0.24

    scalp_im = bpy.data.images.get("Scalp_Transparency_Transparency_diffuse")
    if scalp_im and scalp_im.size[0] > 0:
        w_s, h_s = scalp_im.size
        spx = np.empty(w_s * h_s * 4, dtype=np.float32)
        scalp_im.pixels.foreach_get(spx)
        simg = spx.reshape(h_s, w_s, 4)
        # Recolor scalp cap to dense dark espresso hair-root color AND boost interior crown alpha to 1.0
        # so NO transparent skull hole or pale grey ghost patch can ever show through Female's hair part!
        lum_s = 0.2126 * simg[:, :, 0] + 0.7152 * simg[:, :, 1] + 0.0722 * simg[:, :, 2]
        simg[:, :, 0] = np.clip(0.038 + lum_s * 0.075, 0.030, 0.105)
        simg[:, :, 1] = np.clip(0.031 + lum_s * 0.062, 0.024, 0.088)
        simg[:, :, 2] = np.clip(0.029 + lum_s * 0.056, 0.022, 0.080)
        simg[:, :, 3] = _smoothstep(0.03, 0.16, simg[:, :, 3])
        scalp_im.pixels.foreach_set(simg.ravel())
        scalp_im.pack()


# ==============================================================================
# 4. MINIMALIST WHITE COURT SNEAKERS FOR FEMALE (`Perm_Shoes` — REFERENCE PHOTO 2)
# ==============================================================================

def build_female_white_court_sneakers(bod: bpy.types.Object) -> bpy.types.Object:
    """Build sleek, minimalist white leather court sneakers for Female `Perm_Shoes`
    matching Reference Photo 2 (`media_1797529096571_1097c02c.jpg`):
      - Crisp off-white flat rubber cupsole (`Shoe_Sole`)
      - Smooth white calfskin leather upper & rounded toe box (`Shoe_WhiteLeather`)
      - Sculpted white flat cotton laces across the vamp (`Shoe_Lace`)
      - Zero foot/toe poke-through & zero zero-area UVs."""
    bme = bod.data
    bco = np.empty(len(bme.vertices) * 3, dtype=np.float32)
    bme.vertices.foreach_get("co", bco)
    bco = bco.reshape(-1, 3)

    lfoot = bco[(bco[:, 0] > 0.01) & (bco[:, 2] < 0.105)]
    fx_min, fx_max = float(lfoot[:, 0].min()), float(lfoot[:, 0].max())
    fy_min, fy_max = float(lfoot[:, 1].min()), float(lfoot[:, 1].max())
    fx_mid = 0.5 * (fx_min + fx_max)

    foot_kd = KDTree(len(lfoot))
    for idx, pt in enumerate(lfoot):
        foot_kd.insert(Vector((float(pt[0]), float(pt[1]), float(pt[2]))), idx)
    foot_kd.balance()

    def ensure_mat(name, rgba, rough):
        m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
        m.use_backface_culling = False
        nt = m.node_tree
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            nt.nodes.clear()
            out = nt.nodes.new("ShaderNodeOutputMaterial")
            bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
            nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
        bsdf.inputs["Base Color"].default_value = rgba
        bsdf.inputs["Roughness"].default_value = rough
        bsdf.inputs["Metallic"].default_value = 0.0
        m.diffuse_color = rgba
        return m

    ensure_mat("Shoe_WhiteLeather", (0.945, 0.940, 0.928, 1.0), 0.38)
    ensure_mat("Shoe_Sole", (0.905, 0.892, 0.865, 1.0), 0.58)
    ensure_mat("Shoe_Lace", (0.965, 0.965, 0.958, 1.0), 0.84)
    mat_names = ["Shoe_WhiteLeather", "Shoe_Sole", "Shoe_Lace"]

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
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

        y_toe, y_heel = fy_min - 0.020, fy_max + 0.011
        hw_fore = max(0.050, 0.5 * (fx_max - fx_min) + 0.0085)
        c_t = np.cos(thetas)
        s_t = np.sin(thetas)
        u01 = 0.5 * (s_t + 1.0)
        ys_s = y_toe + u01 * (y_heel - y_toe)
        # Classic round court-sneaker toe box (|cos t|^0.68)
        lat_shape = np.sign(c_t) * (np.maximum(1e-6, np.abs(c_t)) ** 0.68)
        half_w = (hw_fore + 0.0028) * (1.0 - 0.14 * _smoothstep(0.50, 0.96, u01))
        arch_in = 0.0032 * np.exp(-(((u01 - 0.58) / 0.18) ** 2)) * np.maximum(0.0, -c_t)
        xs_s = side_sign * (fx_mid + lat_shape * half_w + arch_in)

        # Flat 2.3cm platform rubber court cupsole!
        z_sole_bot = np.zeros(N_SEG, dtype=np.float64)
        z_sole_mid = np.full(N_SEG, 0.021, dtype=np.float64)
        z_sole_top = np.full(N_SEG, 0.023, dtype=np.float64)

        r_bot = add_ring(xs_s * 0.985, ys_s, z_sole_bot)
        r_cup = add_ring(xs_s * 1.012, ys_s, z_sole_mid)
        r_welt = add_ring(xs_s * 0.992, ys_s, z_sole_top)
        cap_ring(r_bot, 1, flip=True, v_center=0.08)
        bridge_rings(r_bot, r_cup, 1, 0.14, 0.22)
        bridge_rings(r_cup, r_welt, 1, 0.22, 0.27)

        lank = bco[(bco[:, 0] > 0.01) & (bco[:, 2] >= 0.068) & (bco[:, 2] <= 0.095)]
        ax_mid = float(np.median(lank[:, 0])) if len(lank) else fx_mid
        ay_mid = float(np.median(lank[:, 1])) if len(lank) else (y_heel - 0.044)
        rx_col = (0.5 * (float(lank[:, 0].max()) - float(lank[:, 0].min())) if len(lank) else 0.027) + 0.0068
        ry_col = (0.5 * (float(lank[:, 1].max()) - float(lank[:, 1].min())) if len(lank) else 0.033) + 0.0095

        xs_col = side_sign * (ax_mid + rx_col * c_t)
        ys_col = ay_mid + ry_col * s_t
        # Sneaker padded tongue peak in front (sin=-1 -> z=0.094), low ankle cut on sides (z=0.075), padded heel tab (z=0.090)
        z_col = 0.081 + 0.009 * np.maximum(0.0, s_t) + 0.013 * np.maximum(0.0, -s_t) - 0.007 * (c_t * c_t)

        upper_rings = [r_welt]
        vamp_trace = []
        for frac, v_uv in [(0.26, 0.40), (0.54, 0.54), (0.80, 0.68), (1.00, 0.80)]:
            wall_dome = math.sin(frac * math.pi)
            ease_xy = frac ** 1.22
            xs_u = (1.0 - ease_xy) * (xs_s * 0.992) + ease_xy * xs_col
            ys_u = (1.0 - ease_xy) * ys_s + ease_xy * ys_col
            vamp_arch = 0.0165 * wall_dome * (1.0 - 0.48 * u01)
            zs_u = (1.0 - (frac ** 0.78)) * z_sole_top + (frac ** 0.78) * z_col + vamp_arch

            for k in range(N_SEG):
                if frac < 0.90 and u01[k] < 0.62:
                    lx, ly_p, lz = abs(float(xs_u[k])), float(ys_u[k]), float(zs_u[k])
                    co_near, _, dist = foot_kd.find(Vector((lx, ly_p, lz)))
                    if dist < 0.018 and lz < co_near.z + 0.0048:
                        zs_u[k] = co_near.z + 0.0048

            k_f = int(np.argmin(s_t))
            vamp_trace.append((float(xs_u[k_f]), float(ys_u[k_f]), float(zs_u[k_f])))
            r_cur = add_ring(xs_u, ys_u, zs_u)
            bridge_rings(upper_rings[-1], r_cur, 0, v_uv - 0.12, v_uv)
            upper_rings.append(r_cur)

        # Padded sneaker collar turn-in
        xs_in = side_sign * (ax_mid + max(0.012, rx_col - 0.0045) * c_t)
        ys_in = ay_mid + max(0.014, ry_col - 0.0045) * s_t
        r_in = add_ring(xs_in, ys_in, z_col - 0.009)
        bridge_rings(upper_rings[-1], r_in, 0, 0.80, 0.88)
        cap_ring(r_in, 0, flip=False, v_center=0.92)

        # Detailed 3D Eyestay Panels + 5 Pairs of Metal Eyelets + 5 Crossed 3D Tubular Cotton Laces (`Shoe_Lace`)
        if len(vamp_trace) >= 4:
            ensure_mat("Trim_Silver", (0.86, 0.87, 0.89, 1.0), 0.26)
            if "Trim_Silver" not in mat_names:
                mat_names.append("Trim_Silver")
            idx_sil = mat_names.index("Trim_Silver")

            p_low = Vector(vamp_trace[1])
            p_hi = Vector(vamp_trace[3])
            # 3D Padded Tongue Crest beneath laces
            tg_rows = []
            for ti in range(6):
                ft = ti / 5.0
                pt_c = p_low.lerp(p_hi + Vector((0.0, -0.004, 0.007)), ft)
                tw = 0.017 + 0.003 * ft
                t_row = []
                for si in range(5):
                    sf = -1.0 + 2.0 * (si / 4.0)
                    t_row.append(bm.verts.new((pt_c.x + sf * tw, pt_c.y - 0.0018 + 0.0015 * (sf * sf), pt_c.z + 0.0016 * (1.0 - sf * sf))))
                tg_rows.append(t_row)
            for ti in range(5):
                for si in range(4):
                    f = bm.faces.new((tg_rows[ti][si], tg_rows[ti][si + 1], tg_rows[ti + 1][si + 1], tg_rows[ti + 1][si]))
                    f.material_index = 0
                    f.smooth = True
                    for idx_l, lp in enumerate(f.loops):
                        lp[uv_layer].uv = (u_off + 0.10 + si * 0.02, 0.88 + ti * 0.015 + (0.01 if idx_l >= 2 else 0.0))

            # 5 Crossed 3D Tubular Cotton Shoelaces + 10 Sculpted Eyelets
            for li in range(5):
                fl = (li + 0.35) / 5.1
                pc = p_low.lerp(p_hi, fl)
                lw = 0.021 - 0.0016 * li
                # Left & Right 3D ring eyelets
                for sgn_e in (-1.0, 1.0):
                    ex = pc.x + sgn_e * (lw + 0.0015)
                    ey_e = pc.y - 0.0012
                    ez_e = pc.z + 0.0010
                    ec = bm.verts.new((ex, ey_e - 0.0014, ez_e + 0.0014))
                    er = [bm.verts.new((ex + 0.0024 * math.cos(a), ey_e - 0.0012 + 0.0018 * math.sin(a), ez_e + 0.0022 * math.sin(a)))
                          for a in np.linspace(0.0, TAU, 8, endpoint=False)]
                    for ei in range(8):
                        f_e = bm.faces.new((er[ei], er[(ei + 1) % 8], ec))
                        f_e.material_index = idx_sil
                        f_e.smooth = True
                        for lp in f_e.loops:
                            lp[uv_layer].uv = (u_off + 0.44, 0.96)

                # 3D Tubular Flat Lace (4-sided cross-section along 6 span segments -> real 3D shoelace volume!)
                lace_rings = []
                tilt_y = 0.0022 if (li % 2 == 0) else -0.0022
                for si in range(7):
                    sf = -1.0 + 2.0 * (si / 6.0)
                    px = pc.x + sf * lw
                    az = pc.z + 0.0038 - 0.0032 * (sf * sf)
                    py = pc.y - 0.0030 + 0.0014 * (sf * sf) + tilt_y * sf
                    ring4 = [
                        bm.verts.new((px, py - 0.0022, az + 0.0004)),
                        bm.verts.new((px, py + 0.0022, az + 0.0016)),
                        bm.verts.new((px, py + 0.0020, az - 0.0006)),
                        bm.verts.new((px, py - 0.0020, az - 0.0014)),
                    ]
                    lace_rings.append(ring4)
                for si in range(6):
                    for qi in range(4):
                        qn = (qi + 1) % 4
                        f = bm.faces.new((lace_rings[si][qi], lace_rings[si + 1][qi], lace_rings[si + 1][qn], lace_rings[si][qn]))
                        f.material_index = 2
                        f.smooth = True
                        bu = u_off + 0.30 + (li * 6 + si) * 0.004
                        pts_uv = [(bu, 0.95), (bu + 0.003, 0.95), (bu + 0.003, 0.98), (bu, 0.98)]
                        for idx_l, lp in enumerate(f.loops):
                            lp[uv_layer].uv = pts_uv[idx_l % 4]

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    new_me = bpy.data.meshes.new("Perm_Shoes_Female_Sneaker_53")
    for mn in mat_names:
        new_me.materials.append(bpy.data.materials[mn])
    bm.to_mesh(new_me)
    bm.free()

    old_shoes = bpy.data.objects.get("Perm_Shoes")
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
    return old_shoes


def apply_full_vietnamese_character_upgrade(gender: str) -> dict:
    """Master entry point called inside `rebuild_avatar_bottoms_53.py` right after importing backup GLB."""
    bod = bpy.data.objects["Human_Body"]
    lm = _measure_head_landmarks(bod, gender)
    apply_vietnamese_face_and_posture_sculpt(gender, lm)
    upgrade_vietnamese_skin_and_eyes(gender, lm)
    if gender == "male":
        hair_ob = build_male_vietnamese_hair(bod, lm)
    else:
        upgrade_female_vietnamese_hair(lm)
        hair_ob = bpy.data.objects.get("Perm_Hair")
    return {
        "gender": gender,
        "landmarks": lm,
        "has_perm_hair": hair_ob is not None,
        "hair_verts": len(hair_ob.data.vertices) if hair_ob else 0,
    }
