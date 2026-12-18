"""Rebuild all 8 upper-body 3D garments (Top_*) for Male & Female avatars in headless Blender 5.3.

Produces studio-grade, tailored retail upper-body garments (NOT shrink-wrapped inflated body tubes):
  - Top_TShirt
  - Top_TShirt_Oversize
  - Top_Polo
  - Top_Shirt
  - Top_Sweater
  - Top_Hoodie
  - Top_Jacket
  - Top_Blazer

Outputs:
  - c:/DoAnCoSo/DoAnCoSo/tools/tryon3d/staging/tops_male.glb
  - c:/DoAnCoSo/DoAnCoSo/tools/tryon3d/staging/tops_female.glb
  - c:/DoAnCoSo/DoAnCoSo/DoAnCoSo/wwwroot/textures/fabric/garment_bakes/T_Top_*_{BC,N,ORM}.png

Run via headless Blender 5.3:
  python c:/DoAnCoSo/.agents/skills/blender-core/scripts/run_in_blender.py c:/DoAnCoSo/DoAnCoSo/tools/tryon3d/rebuild_tops_53.py
"""
import json
import math
import os
import sys
import tempfile

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
from mathutils.geometry import convex_hull_2d
from mathutils.kdtree import KDTree

REPO_ROOT = r"c:\DoAnCoSo"
MODELS_DIR = os.path.join(REPO_ROOT, "DoAnCoSo", "DoAnCoSo", "wwwroot", "models")
BAKES_DIR = os.path.join(REPO_ROOT, "DoAnCoSo", "DoAnCoSo", "wwwroot", "textures", "fabric", "garment_bakes")
STAGING_DIR = os.path.join(REPO_ROOT, "DoAnCoSo", "tools", "tryon3d", "staging")
QA_SCRIPTS_DIR = os.path.join(REPO_ROOT, ".agents", "skills", "blender-asset-qa", "scripts")
if QA_SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, QA_SCRIPTS_DIR)
import qa_check  # noqa: E402

TARGET_MORPHS = [
    "Fat",
    "Thin",
    "ShoulderWidth",
    "ChestSize",
    "WaistWidth",
    "HipWidth",
    "BreathChest",
]

TOP_NAMES = [
    "Top_TShirt",
    "Top_TShirt_Oversize",
    "Top_Polo",
    "Top_Shirt",
    "Top_Sweater",
    "Top_Hoodie",
    "Top_Jacket",
    "Top_Blazer",
]


def gaussian_filter1d_np(arr, sigma, mode="nearest"):
    if sigma <= 1e-4 or len(arr) < 2:
        return arr.copy()
    rad = max(1, int(math.ceil(3.0 * sigma)))
    xs = np.arange(-rad, rad + 1, dtype=np.float64)
    k = np.exp(-0.5 * (xs / sigma) ** 2)
    k /= k.sum()
    pad_mode = "wrap" if mode == "wrap" else "edge"
    padded = np.pad(arr, rad, mode=pad_mode)
    return np.convolve(padded, k, mode="valid")


def gaussian_filter2d_np(grid, sigma=(1.0, 1.0), mode=("nearest", "wrap")):
    out = np.empty_like(grid, dtype=np.float64)
    for j in range(grid.shape[1]):
        out[:, j] = gaussian_filter1d_np(grid[:, j], sigma[0], mode=mode[0])
    for i in range(grid.shape[0]):
        out[i, :] = gaussian_filter1d_np(out[i, :], sigma[1], mode=mode[1])
    return out


class FastKDTree:
    """Vectorized query wrapper over Blender's C++ mathutils.kdtree.KDTree."""

    def __init__(self, pts):
        n = len(pts)
        kd = KDTree(n)
        for i, p in enumerate(pts):
            kd.insert((float(p[0]), float(p[1]), float(p[2])), i)
        kd.balance()
        self._kd = kd

    def query(self, q):
        arr = np.asarray(q, dtype=np.float64)
        if arr.ndim == 1:
            _, idx, dist = self._kd.find((float(arr[0]), float(arr[1]), float(arr[2])))
            return float(dist), int(idx)
        m = len(arr)
        dists = np.empty(m, dtype=np.float64)
        idxs = np.empty(m, dtype=np.int64)
        find = self._kd.find
        for i in range(m):
            p = arr[i]
            _, idx, dist = find((float(p[0]), float(p[1]), float(p[2])))
            dists[i] = dist
            idxs[i] = idx
        return dists, idxs


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / np.maximum(1e-6, e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def select_only(objs):
    vl = bpy.context.view_layer
    for o in vl.objects:
        o.select_set(False)
    for o in objs:
        if vl.objects.get(o.name) == o:
            o.hide_set(False)
            o.hide_viewport = False
            o.select_set(True)
    if objs:
        vl.objects.active = objs[0]


# ==============================================================================
# 1. ANATOMICAL AVATAR ENVELOPE & CURVED DELTOID-TO-WRIST ARM EXTRACTOR
# ==============================================================================
class AvatarEnvelope:
    """Extracts 2D-convex-bridged torso slices, shoulder ridge, and curved shoulder-to-wrist Bishop frame."""

    def __init__(self, body_obj, bottom_objs, gender="male", watch_obj=None):
        self.body_obj = body_obj
        self.watch_obj = watch_obj
        self.gender = gender
        self.is_female = (gender == "female")

        if body_obj.data.shape_keys:
            for kb in body_obj.data.shape_keys.key_blocks:
                kb.value = 0.0
        bpy.context.view_layer.update()

        mw = body_obj.matrix_world
        nmat = mw.to_3x3().inverted().transposed()
        self.body_V = np.array([tuple(mw @ v.co) for v in body_obj.data.vertices], dtype=np.float64)
        self.body_N = np.array([tuple((nmat @ v.normal).normalized()) for v in body_obj.data.vertices], dtype=np.float64)

        V_mir = self.body_V.copy()
        V_mir[:, 0] *= -1.0
        self.sym_body_V = np.vstack([self.body_V, V_mir])

        ub_mask = (self.body_V[:, 2] > 0.72) & (self.body_V[:, 2] < 1.54) & ~(
            (self.body_V[:, 2] < (0.886 if self.is_female else 0.892)) & (np.abs(self.body_V[:, 0]) > 0.205)
        )
        self.ub_V = self.body_V[ub_mask]
        self.ub_N = self.body_N[ub_mask]
        self.body_tree = FastKDTree(self.ub_V)

        # Collect full waistband + belt envelope from Bottom_Trousers & Bottom_Jeans
        bot_pts = []
        for bo in bottom_objs:
            if bo is None:
                continue
            bmw = bo.matrix_world
            bv = np.array([tuple(bmw @ v.co) for v in bo.data.vertices], dtype=np.float64)
            z_top = float(bv[:, 2].max())
            m = (bv[:, 2] > 0.74) & (bv[:, 2] <= z_top + 0.005) & (np.abs(bv[:, 0]) < 0.176)
            if m.any():
                sub = bv[m].copy()
                bot_pts.append(sub)
                sub_m = sub.copy()
                sub_m[:, 0] *= -1.0
                bot_pts.append(sub_m)
        self.bot_V = np.vstack(bot_pts) if bot_pts else np.zeros((0, 3), dtype=np.float64)

        extra_V, extra_N = [], []
        if len(self.bot_V):
            bot_rad_n = np.column_stack([self.bot_V[:, 0], self.bot_V[:, 1] - 0.01, np.zeros(len(self.bot_V))])
            bot_rad_n /= np.maximum(1e-8, np.linalg.norm(bot_rad_n, axis=1, keepdims=True))
            extra_V.append(self.bot_V)
            extra_N.append(bot_rad_n)

        # Include Male left-wrist Perm_Watch (asymmetric +X only!) so left sleeve eases +3.5mm cleanly over watch!
        self.watch_V = np.zeros((0, 3), dtype=np.float64)
        if watch_obj is not None:
            wmw = watch_obj.matrix_world
            wv = np.array([tuple(wmw @ v.co) for v in watch_obj.data.vertices], dtype=np.float64)
            if len(wv):
                self.watch_V = wv
                wc = np.array([0.272, -0.060, 0.0])
                wn = np.column_stack([wv[:, 0] - wc[0], wv[:, 1] - wc[1], np.zeros(len(wv))])
                wn /= np.maximum(1e-8, np.linalg.norm(wn, axis=1, keepdims=True))
                extra_V.append(wv)
                extra_N.append(wn)

        if extra_V:
            self.clear_V = np.vstack([self.ub_V] + extra_V)
            self.clear_N = np.vstack([self.ub_N] + extra_N)
        else:
            self.clear_V = self.ub_V
            self.clear_N = self.ub_N
        self.clear_tree = FastKDTree(self.clear_V)

        self._build_torso_hull_field()
        self._build_shoulder_neck_metrics()
        self._build_arm_skeleton()

    def _torso_x_limit(self, z):
        """Include full hip width below z=1.02 while strictly excluding hanging arms above z=1.02."""
        hip_w = 0.168 if self.is_female else 0.176
        # On Male, muscular lats & inner biceps sit within 8mm for z in [1.14, 1.24]; keep rib_w=0.139 strictly on torso!
        rib_w = 0.145 if self.is_female else (0.139 if z < 1.24 else 0.152)
        if z < 0.99:
            return hip_w
        elif z < 1.05:
            t = (z - 0.99) / 0.06
            return hip_w * (1.0 - t) + rib_w * t
        elif z < 1.39:
            return rib_w
        else:
            t = np.clip((z - 1.39) / 0.10, 0.0, 1.0)
            base_top = 0.145 if self.is_female else 0.152
            neck = 0.050 if self.is_female else 0.065
            return base_top * (1.0 - t) + neck * t

    def _build_torso_hull_field(self):
        self.nz = 52
        self.nt = 96
        self.z_grid = np.linspace(0.74, 1.50, self.nz)
        self.theta_grid = np.linspace(-math.pi, math.pi, self.nt, endpoint=False)
        cos_t = np.cos(self.theta_grid)
        sin_t = np.sin(self.theta_grid)

        yc_raw = np.zeros(self.nz, dtype=np.float64)
        for iz, z in enumerate(self.z_grid):
            xlim = self._torso_x_limit(z)
            m = (np.abs(self.sym_body_V[:, 2] - z) < 0.018) & (np.abs(self.sym_body_V[:, 0]) < xlim)
            if m.sum() < 8:
                m = (np.abs(self.sym_body_V[:, 2] - z) < 0.035) & (np.abs(self.sym_body_V[:, 0]) < xlim + 0.02)
            pts = self.sym_body_V[m]
            yc_raw[iz] = 0.5 * (np.percentile(pts[:, 1], 4) + np.percentile(pts[:, 1], 96))
        self.yc_grid = gaussian_filter1d_np(yc_raw, sigma=2.2)

        R_hull = np.zeros((self.nz, self.nt), dtype=np.float64)
        for iz, z in enumerate(self.z_grid):
            xlim = self._torso_x_limit(z)
            yc = self.yc_grid[iz]
            m = (np.abs(self.sym_body_V[:, 2] - z) < 0.017) & (np.abs(self.sym_body_V[:, 0]) < xlim)
            pts_list = [self.sym_body_V[m, :2]]
            if len(self.bot_V) and z <= (1.112 if self.is_female else 1.072):
                mb = (np.abs(self.bot_V[:, 2] - z) < 0.020) & (np.abs(self.bot_V[:, 0]) < xlim)
                if mb.any():
                    pts_list.append(self.bot_V[mb, :2])
            xy = np.vstack(pts_list)
            rel = np.column_stack([xy[:, 0], xy[:, 1] - yc])
            if len(rel) >= 6:
                hull_indices = convex_hull_2d([(float(p[0]), float(p[1])) for p in rel])
                if len(hull_indices) >= 3:
                    verts = rel[hull_indices]
                    nv = len(verts)
                    for it in range(self.nt):
                        dx, dy = sin_t[it], -cos_t[it]
                        best_r = 0.04
                        for k in range(nv):
                            ax, ay = verts[k]
                            bx_p, by_p = verts[(k + 1) % nv]
                            ex, ey = bx_p - ax, by_p - ay
                            det = dx * (-ey) - dy * (-ex)
                            if abs(det) < 1e-12:
                                continue
                            r_ray = (ax * (-ey) - ay * (-ex)) / det
                            u_seg = (dx * ay - dy * ax) / det
                            if r_ray > 0 and -1e-4 <= u_seg <= 1.0001:
                                if r_ray > best_r:
                                    best_r = r_ray
                        R_hull[iz, it] = best_r
                else:
                    R_hull[iz, :] = np.linalg.norm(rel, axis=1).max()
            else:
                R_hull[iz, :] = 0.08

        R_smooth = gaussian_filter2d_np(R_hull, sigma=(1.3, 1.5), mode=("nearest", "wrap"))
        self.R_hull = np.maximum(R_smooth, R_hull)

        # Gravity-drape envelope from chest/bust apex down to waistband/hip
        self.R_boxy = self.R_hull.copy()
        z_apex = 1.255 if self.is_female else 1.295
        iz_apex = int(np.argmin(np.abs(self.z_grid - z_apex)))
        iz_hip = int(np.argmin(np.abs(self.z_grid - (0.88 if self.is_female else 0.86))))
        for it in range(self.nt):
            col = self.R_hull[:, it].copy()
            r_top = np.max(col[max(0, iz_apex - 2):min(self.nz, iz_apex + 4)])
            r_bot = np.max(col[max(0, iz_hip - 2):min(self.nz, iz_hip + 4)])
            for iz in range(0, iz_apex + 1):
                u = (self.z_grid[iz] - self.z_grid[iz_hip]) / max(1e-4, self.z_grid[iz_apex] - self.z_grid[iz_hip])
                u = np.clip(u, 0.0, 1.0)
                r_line = r_bot * (1.0 - u) + r_top * u
                self.R_boxy[iz, it] = max(col[iz], r_line)
        self.R_boxy = np.maximum(self.R_hull, gaussian_filter2d_np(self.R_boxy, sigma=(1.5, 1.4), mode=("nearest", "wrap")))

    def _build_shoulder_neck_metrics(self):
        # Measure TRUE cylindrical neck column above trapezius flare (below chin: z=1.468 Female, z=1.484 Male)!
        zn = 1.468 if self.is_female else 1.484
        mn = (np.abs(self.sym_body_V[:, 2] - zn) < 0.008) & (np.abs(self.sym_body_V[:, 0]) < (0.065 if self.is_female else 0.078))
        npts = self.sym_body_V[mn]
        self.neck_yc = float(0.5 * (np.percentile(npts[:, 1], 5) + np.percentile(npts[:, 1], 95)))
        self.neck_rx = float(np.percentile(np.abs(npts[:, 0]), 96))
        self.neck_ry_front = float(self.neck_yc - np.percentile(npts[:, 1], 4))
        self.neck_ry_back = float(np.percentile(npts[:, 1], 96) - self.neck_yc)

        self.sh_xs = np.linspace(0.04, 0.235, 34)
        self.sh_zs = np.zeros_like(self.sh_xs)
        self.sh_ys = np.zeros_like(self.sh_xs)
        z_sh_cap = 1.472 if self.is_female else 1.488
        for k, xv in enumerate(self.sh_xs):
            ms = (np.abs(np.abs(self.sym_body_V[:, 0]) - xv) < 0.011) & (self.sym_body_V[:, 2] > 1.20) & (self.sym_body_V[:, 2] < z_sh_cap)
            if ms.sum() > 3:
                sub = self.sym_body_V[ms]
                z98 = float(np.percentile(sub[:, 2], 97))
                top_sub = sub[sub[:, 2] >= z98 - 0.018]
                self.sh_zs[k] = z98
                self.sh_ys[k] = float(np.median(top_sub[:, 1]))
            else:
                self.sh_zs[k] = self.sh_zs[max(0, k - 1)]
                self.sh_ys[k] = self.sh_ys[max(0, k - 1)]
        self.sh_zs = gaussian_filter1d_np(self.sh_zs, sigma=1.25)
        self.sh_ys = gaussian_filter1d_np(self.sh_ys, sigma=1.4)

    def shoulder_ridge(self, abs_x):
        z = float(np.interp(abs_x, self.sh_xs, self.sh_zs))
        y = float(np.interp(abs_x, self.sh_xs, self.sh_ys))
        return y, z

    def sample_torso(self, z, theta, boxiness=0.70, ease=0.012):
        z_cl = float(np.clip(z, self.z_grid[0], self.z_grid[-1]))
        f_iz = (z_cl - self.z_grid[0]) / (self.z_grid[1] - self.z_grid[0])
        i0 = int(np.clip(math.floor(f_iz), 0, self.nz - 2))
        wz = f_iz - i0

        th_norm = ((theta + math.pi) % (2.0 * math.pi)) / (2.0 * math.pi) * self.nt
        j0 = int(math.floor(th_norm)) % self.nt
        j1 = (j0 + 1) % self.nt
        wt = th_norm - math.floor(th_norm)

        def bilerp(grid):
            v0 = grid[i0, j0] * (1.0 - wt) + grid[i0, j1] * wt
            v1 = grid[i0 + 1, j0] * (1.0 - wt) + grid[i0 + 1, j1] * wt
            return v0 * (1.0 - wz) + v1 * wz

        rh = bilerp(self.R_hull)
        rb = bilerp(self.R_boxy)
        r = rh * (1.0 - boxiness) + rb * boxiness + ease
        yc = float(self.yc_grid[i0] * (1.0 - wz) + self.yc_grid[i0 + 1] * wz)
        x = r * math.sin(theta)
        y = yc - r * math.cos(theta)
        return x, y, yc, r

    def _build_arm_skeleton(self):
        """Build curved shoulder-socket -> deltoid -> biceps -> elbow -> TRUE WRIST JOINT centerline + tight 360-deg skin radii."""
        # True anatomical wrist joint (1.2cm above palm/thumb flare: z=0.892 Female, z=0.898 Male)!
        z_wrist = 0.892 if self.is_female else 0.898
        # Female armpit splits at z=1.275; Male muscular lat-biceps cleft splits lower at z=1.205!
        z_free_top = 1.275 if self.is_female else 1.205
        n_free = 28 if self.is_female else 26
        zs_free = np.linspace(z_free_top, z_wrist, n_free)
        free_c = np.zeros((n_free, 3), dtype=np.float64)

        for k, z in enumerate(zs_free):
            u = (z_free_top - z) / (z_free_top - z_wrist)
            x_cut = (0.146 if self.is_female else 0.154) + u * (0.088 if self.is_female else 0.082)
            m = (np.abs(self.body_V[:, 2] - z) < 0.012) & (self.body_V[:, 0] > x_cut)
            if m.sum() < 6:
                m = (np.abs(self.body_V[:, 2] - z) < 0.024) & (self.body_V[:, 0] > x_cut - 0.015)
            pts = self.body_V[m]
            cx = 0.5 * (np.percentile(pts[:, 0], 6) + np.percentile(pts[:, 0], 94))
            cy = 0.5 * (np.percentile(pts[:, 1], 6) + np.percentile(pts[:, 1], 94))
            free_c[k] = [cx, cy, z]

        # Prepend curved shoulder-head / deltoid-turn stations curving cleanly out of the scye plane!
        cy0 = float(free_c[0, 1])
        y_sh_mid, _ = self.shoulder_ridge(0.150 if self.is_female else 0.160)
        if self.is_female:
            cap_c = np.array([
                [0.138, y_sh_mid * 0.7 + cy0 * 0.3, 1.350],
                [0.154, y_sh_mid * 0.5 + cy0 * 0.5, 1.334],
                [0.168, y_sh_mid * 0.3 + cy0 * 0.7, 1.315],
                [0.178, y_sh_mid * 0.15 + cy0 * 0.85, 1.295],
            ], dtype=np.float64)
        else:
            cap_c = np.array([
                [0.146, y_sh_mid * 0.75 + cy0 * 0.25, 1.354],
                [0.164, y_sh_mid * 0.60 + cy0 * 0.40, 1.334],
                [0.177, y_sh_mid * 0.45 + cy0 * 0.55, 1.310],
                [0.184, y_sh_mid * 0.30 + cy0 * 0.70, 1.284],
                [0.188, y_sh_mid * 0.18 + cy0 * 0.82, 1.258],
                [0.190, y_sh_mid * 0.08 + cy0 * 0.92, 1.231],
            ], dtype=np.float64)

        c_raw = np.vstack([cap_c, free_c])
        ns = len(c_raw)
        for d in range(3):
            c_raw[:, d] = gaussian_filter1d_np(c_raw[:, d], sigma=1.35)
        self.arm_t = np.linspace(0.0, 1.0, ns)
        self.arm_C = c_raw

        # Consistent right-handed frame:
        #   T: tangent down the arm (from shoulder socket out over deltoid and down to wrist)
        #   U: Forward (-Y projected perpendicular to T)
        #   V = U x T: Outer-Top (+X, +Z over deltoid cap & outer arm!)
        T = np.zeros_like(c_raw)
        for k in range(ns):
            if k == 0:
                v = c_raw[1] - c_raw[0]
            elif k == ns - 1:
                v = c_raw[-1] - c_raw[-2]
            else:
                v = c_raw[k + 1] - c_raw[k - 1]
            T[k] = v / max(1e-9, np.linalg.norm(v))

        U = np.zeros_like(c_raw)
        V = np.zeros_like(c_raw)
        for k in range(ns):
            fwd = np.array([0.0, -1.0, 0.0])
            u_vec = fwd - np.dot(fwd, T[k]) * T[k]
            u_vec /= max(1e-9, np.linalg.norm(u_vec))
            v_vec = np.cross(u_vec, T[k])
            v_vec /= max(1e-9, np.linalg.norm(v_vec))
            if v_vec[0] < 0:
                v_vec = -v_vec
            U[k] = u_vec
            V[k] = v_vec
        self.arm_T = T
        self.arm_U = U
        self.arm_V = V

        self.n_phi = 36
        self.phi_grid = np.linspace(-math.pi, math.pi, self.n_phi, endpoint=False)
        R_arm = np.zeros((ns, self.n_phi), dtype=np.float64)

        arm_only_mask = (self.body_V[:, 2] > z_wrist - 0.018) & (self.body_V[:, 2] < 1.455) & (self.body_V[:, 0] > (0.132 if self.is_female else 0.138))
        arm_pts = self.body_V[arm_only_mask]

        for k in range(ns):
            c = c_raw[k]
            t_vec = T[k]
            rel = arm_pts - c
            along = rel @ t_vec
            perp = rel - along[:, None] * t_vec[None, :]
            rad = np.linalg.norm(perp, axis=1)
            max_rad = 0.092 if c[2] > 1.25 else (0.072 if c[2] > 0.96 else 0.052)
            sel = (np.abs(along) < 0.015) & (rad < max_rad) & (rad > 0.008)
            if sel.sum() < 6:
                sel = (np.abs(along) < 0.028) & (rad < max_rad + 0.012) & (rad > 0.008)
            if sel.sum() < 4:
                R_arm[k, :] = 0.032
                continue
            p_u = perp[sel] @ U[k]
            p_v = perp[sel] @ V[k]
            angs = np.arctan2(p_u, p_v)
            rs = rad[sel]
            fallback_r = float(np.percentile(rs, 90))
            for ip, ph in enumerate(self.phi_grid):
                da = np.abs(((angs - ph + math.pi) % (2.0 * math.pi)) - math.pi)
                near = rs[da < 0.38]
                if len(near):
                    r_val = float(np.percentile(near, 96))
                else:
                    r_val = fallback_r
                # In upper shoulder/axillary zone, prevent inner-armpit angle (cos(ph) < -0.25) from grabbing deep torso ribs
                z_ax_split = 1.26 if self.is_female else 1.20
                if c[2] > z_ax_split and math.cos(ph) < -0.25:
                    r_val = min(r_val, 0.062 if self.is_female else 0.046)
                R_arm[k, ip] = r_val

        R_arm_s = gaussian_filter2d_np(R_arm, sigma=(1.0, 1.1), mode=("nearest", "wrap"))
        self.R_arm = np.maximum(R_arm, R_arm_s)
        self.arm_r_mean = gaussian_filter1d_np(np.percentile(self.R_arm, 82, axis=1), sigma=1.2)

    def sample_arm_frame(self, t, side=1):
        t_cl = float(np.clip(t, 0.0, 1.0))
        ft = t_cl * (len(self.arm_t) - 1)
        i0 = int(np.clip(math.floor(ft), 0, len(self.arm_t) - 2))
        wt = ft - i0
        c = self.arm_C[i0] * (1.0 - wt) + self.arm_C[i0 + 1] * wt
        u_vec = self.arm_U[i0] * (1.0 - wt) + self.arm_U[i0 + 1] * wt
        v_vec = self.arm_V[i0] * (1.0 - wt) + self.arm_V[i0 + 1] * wt
        t_vec = self.arm_T[i0] * (1.0 - wt) + self.arm_T[i0 + 1] * wt
        u_vec /= max(1e-9, np.linalg.norm(u_vec))
        v_vec /= max(1e-9, np.linalg.norm(v_vec))
        t_vec /= max(1e-9, np.linalg.norm(t_vec))
        r_slice = float(self.arm_r_mean[i0] * (1.0 - wt) + self.arm_r_mean[i0 + 1] * wt)
        if side < 0:
            c = np.array([-c[0], c[1], c[2]])
            u_vec = np.array([-u_vec[0], u_vec[1], u_vec[2]])
            v_vec = np.array([-v_vec[0], v_vec[1], v_vec[2]])
            t_vec = np.array([-t_vec[0], t_vec[1], t_vec[2]])
        return c, u_vec, v_vec, t_vec, r_slice

    def sample_arm(self, t, phi, side=1):
        """Sample arm centerline, outward radial unit dir at angle phi in (V=OuterTop, U=Front), tangent, and skin radius."""
        t_cl = float(np.clip(t, 0.0, 1.0))
        ft = t_cl * (len(self.arm_t) - 1)
        i0 = int(np.clip(math.floor(ft), 0, len(self.arm_t) - 2))
        wt = ft - i0
        c, u_vec, v_vec, t_vec, r_slice = self.sample_arm_frame(t_cl, side=side)

        fp = (((phi + math.pi) % (2.0 * math.pi)) / (2.0 * math.pi)) * self.n_phi
        j0 = int(math.floor(fp)) % self.n_phi
        j1 = (j0 + 1) % self.n_phi
        wp = fp - math.floor(fp)
        r0 = self.R_arm[i0, j0] * (1.0 - wp) + self.R_arm[i0, j1] * wp
        r1 = self.R_arm[i0 + 1, j0] * (1.0 - wp) + self.R_arm[i0 + 1, j1] * wp
        r_skin = float(r0 * (1.0 - wt) + r1 * wt)

        radial_dir = math.cos(phi) * v_vec + math.sin(phi) * u_vec
        radial_dir /= max(1e-9, np.linalg.norm(radial_dir))
        return c, radial_dir, t_vec, r_skin, r_slice


# ==============================================================================
# 2. GARMENT SPECIFICATIONS (ALL 8 TOP_* ARCHETYPES)
# ==============================================================================
def get_garment_specs(is_female=False):
    zf = 0.024 if is_female else 0.0
    return {
        "Top_TShirt": {
            "family": "tshirt",
            "mats": ["M_Top_TShirt"],
            "z_hem": (0.922 if is_female else 0.896),
            "torso_ease": (0.0078 if is_female else 0.0088),
            "boxiness": (0.30 if is_female else 0.44),
            "drop_shoulder": (0.0 if is_female else 0.002),
            "shoulder_pad": 0.0,
            "sleeve_t_end": (0.31 if is_female else 0.34),
            "sleeve_rings": 18,
            "sleeve_ease_top": (0.0078 if is_female else 0.0092),
            "sleeve_ease_cuff": (0.0068 if is_female else 0.0080),
            "cuff_band_h": 0.019,
            "cuff_relief": 0.0014,
            "cuff_thick": 0.0036,
            "hem_band_h": 0.021,
            "hem_gather": 0.0,
            "hem_thick": 0.0036,
            "collar_type": "crew_rib",
            "collar_w": (0.0155 if is_female else 0.0170),
            "collar_relief": 0.0042,
            "neck_ease": (0.0090 if is_female else 0.0096),
            "neck_drop_front": (0.046 if is_female else 0.044),
            "fold_amp": 0.0,
        },
        "Top_TShirt_Oversize": {
            "family": "tshirt_oversize",
            "mats": ["M_Top_TShirt_Oversize"],
            "z_hem": 0.860 + zf,
            "torso_ease": (0.0165 if is_female else 0.0185),
            "boxiness": (0.78 if is_female else 0.86),
            "drop_shoulder": (0.020 if is_female else 0.025),
            "shoulder_pad": 0.0,
            "sleeve_t_end": (0.47 if is_female else 0.50),
            "sleeve_rings": 20,
            "sleeve_ease_top": (0.0172 if is_female else 0.0190),
            "sleeve_ease_cuff": (0.0158 if is_female else 0.0178),
            "cuff_band_h": 0.022,
            "cuff_relief": 0.0016,
            "cuff_thick": 0.0038,
            "hem_band_h": 0.024,
            "hem_gather": 0.0,
            "hem_thick": 0.0038,
            "collar_type": "crew_rib",
            "collar_w": 0.018,
            "collar_relief": 0.0045,
            "neck_ease": 0.0102,
            "neck_drop_front": 0.042,
            "fold_amp": 0.0,
        },
        "Top_Polo": {
            "family": "polo",
            "mats": ["M_Top_Polo", "Trim_Pearl"],
            "z_hem": 0.896 + zf,
            "torso_ease": (0.0084 if is_female else 0.0094),
            "boxiness": (0.40 if is_female else 0.56),
            "drop_shoulder": 0.0,
            "shoulder_pad": 0.0,
            "sleeve_t_end": (0.32 if is_female else 0.34),
            "sleeve_rings": 14,
            "sleeve_ease_top": 0.0082,
            "sleeve_ease_cuff": 0.0060,
            "cuff_band_h": 0.022,
            "cuff_relief": 0.0016,
            "cuff_thick": 0.0035,
            "cuff_ribbed": True,
            "hem_band_h": 0.020,
            "hem_gather": 0.0,
            "hem_thick": 0.0035,
            "collar_type": "turndown",
            "placket_len": 0.138,
            "n_buttons": 2,
            "neck_ease": 0.0090,
            "neck_drop_front": 0.034,
            "fold_amp": 0.0,
        },
        "Top_Shirt": {
            "family": "shirt",
            "mats": ["M_Top_Shirt", "Trim_Pearl"],
            "z_hem": 0.882 + zf,
            "torso_ease": (0.0094 if is_female else 0.0104),
            "boxiness": (0.38 if is_female else 0.50),
            "drop_shoulder": 0.0,
            "shoulder_pad": 0.0015,
            "sleeve_t_end": 1.0,
            "sleeve_rings": 28,
            "sleeve_ease_top": 0.0090,
            "sleeve_ease_cuff": 0.0054,
            "sleeve_taper_power": 1.25,
            "cuff_band_h": 0.048,
            "cuff_relief": 0.0012,
            "cuff_thick": 0.0035,
            "cuff_deep_lining": True,
            "hem_band_h": 0.018,
            "hem_gather": 0.0,
            "hem_thick": 0.0035,
            "shirttail": 0.015,
            "yoke_seam": True,
            "collar_type": "turndown",
            "placket_len": 0.99,
            "n_buttons": 7,
            "cuff_buttons": True,
            "neck_ease": 0.0088,
            "neck_drop_front": 0.032,
            "fold_amp": 0.0,
        },
        "Top_Sweater": {
            "family": "sweater",
            "mats": ["M_Top_Sweater"],
            "z_hem": 0.890 + zf,
            "torso_ease": (0.0116 if is_female else 0.0128),
            "boxiness": (0.54 if is_female else 0.68),
            "drop_shoulder": 0.007,
            "shoulder_pad": 0.0,
            "sleeve_t_end": 1.0,
            "sleeve_rings": 28,
            "sleeve_ease_top": 0.0106,
            "sleeve_ease_cuff": 0.0054,
            "sleeve_taper_power": 1.20,
            "cuff_band_h": 0.050,
            "cuff_relief": 0.0008,
            "cuff_thick": 0.0038,
            "cuff_ribbed": True,
            "cuff_blouson": 0.0024,
            "cuff_deep_lining": True,
            "hem_band_h": 0.054,
            "hem_gather": 0.0034,
            "hem_thick": 0.0038,
            "hem_ribbed": True,
            "collar_type": "crew_rib",
            "collar_w": 0.022,
            "collar_relief": 0.0038,
            "neck_ease": 0.0095,
            "neck_drop_front": 0.036,
            "fold_amp": 0.0,
        },
        "Top_Hoodie": {
            "family": "hoodie",
            "mats": ["M_Top_Hoodie", "Trim_Silver", "Trim_Cord"],
            "z_hem": 0.886 + zf,
            "torso_ease": (0.0145 if is_female else 0.0160),
            "boxiness": (0.70 if is_female else 0.82),
            "drop_shoulder": (0.013 if is_female else 0.016),
            "shoulder_pad": 0.0,
            "sleeve_t_end": 1.0,
            "sleeve_rings": 28,
            "sleeve_ease_top": 0.0130,
            "sleeve_ease_cuff": 0.0056,
            "sleeve_taper_power": 1.15,
            "cuff_band_h": 0.052,
            "cuff_relief": 0.0008,
            "cuff_thick": 0.0040,
            "cuff_ribbed": True,
            "cuff_blouson": 0.0034,
            "cuff_deep_lining": True,
            "hem_band_h": 0.058,
            "hem_gather": 0.0045,
            "hem_thick": 0.0040,
            "hem_ribbed": True,
            "collar_type": "hood",
            "neck_ease": 0.0120,
            "neck_drop_front": 0.038,
            "fold_amp": 0.0,
        },
        "Top_Jacket": {
            "family": "jacket",
            "mats": ["M_Top_Jacket", "Trim_Zipper", "Trim_Silver"],
            "z_hem": 0.888 + zf,
            "torso_ease": (0.0132 if is_female else 0.0145),
            "boxiness": (0.64 if is_female else 0.76),
            "drop_shoulder": 0.005,
            "shoulder_pad": 0.0025,
            "sleeve_t_end": 1.0,
            "sleeve_rings": 28,
            "sleeve_ease_top": 0.0118,
            "sleeve_ease_cuff": 0.0055,
            "sleeve_taper_power": 1.18,
            "cuff_band_h": 0.048,
            "cuff_relief": 0.0010,
            "cuff_thick": 0.0038,
            "cuff_ribbed": True,
            "cuff_blouson": 0.0028,
            "cuff_deep_lining": True,
            "hem_band_h": 0.050,
            "hem_gather": 0.0036,
            "hem_thick": 0.0038,
            "hem_ribbed": True,
            "collar_type": "bomber",
            "neck_ease": 0.0095,
            "neck_drop_front": 0.034,
            "fold_amp": 0.0,
        },
        "Top_Blazer": {
            "family": "blazer",
            "mats": ["M_Top_Blazer", "M_Top_Blazer_Lapel", "Trim_ShirtInner", "Trim_Horn"],
            "z_hem": 0.785 + (0.028 if is_female else 0.0),
            "torso_ease": (0.0108 if is_female else 0.0120),
            "boxiness": (0.44 if is_female else 0.55),
            "drop_shoulder": 0.0,
            "shoulder_pad": (0.0048 if is_female else 0.0060),
            "sleeve_t_end": 1.0,
            "sleeve_rings": 28,
            "sleeve_ease_top": 0.0086,
            "sleeve_ease_cuff": 0.0054,
            "sleeve_taper_power": 1.35,
            "cuff_band_h": 0.044,
            "cuff_relief": 0.0005,
            "cuff_thick": 0.0036,
            "cuff_deep_lining": True,
            "hem_band_h": 0.020,
            "hem_gather": 0.0,
            "hem_thick": 0.0036,
            "collar_type": "blazer",
            "neck_ease": 0.0105,
            "neck_drop_front": 0.034,
            "fold_amp": 0.0,
        },
    }


# ==============================================================================
# 3. ALL-QUAD TAILORED BODICE + DELTOID-CAP SLEEVES + SURFACE-LOCKED DETAILS
# ==============================================================================
def add_quad(bm, v0, v1, v2, v3, uv_lay, uv0, uv1, uv2, uv3, mat_idx=0):
    if len({v0, v1, v2, v3}) < 4:
        return None
    try:
        f = bm.faces.new((v0, v1, v2, v3))
    except ValueError:
        f = bm.faces.get((v0, v1, v2, v3))
        if f is None:
            return None
    f.material_index = mat_idx
    f.smooth = True
    for lp, uv in zip(f.loops, (uv0, uv1, uv2, uv3)):
        lp[uv_lay].uv = uv
    return f


def build_strip_box(bm, uv_lay, path_pts, normals, widths, thickness, uv_rect, mat_idx=0, cap_ends=True):
    """Open-backed 3D tailored strip sitting proud of parent cloth surface (>=3.2mm thick -> 0 z-fighting!)."""
    u0, v0, u1, v1 = uv_rect
    n = len(path_pts)
    thick = max(0.0032, float(thickness))
    base_l, base_r, top_l, top_r = [], [], [], []
    for k in range(n):
        p = np.asarray(path_pts[k], dtype=np.float64)
        nrm = np.asarray(normals[k], dtype=np.float64)
        nrm /= max(1e-9, np.linalg.norm(nrm))
        if k == 0:
            tang = np.asarray(path_pts[1], dtype=np.float64) - p
        elif k == n - 1:
            tang = p - np.asarray(path_pts[k - 1], dtype=np.float64)
        else:
            tang = np.asarray(path_pts[k + 1], dtype=np.float64) - np.asarray(path_pts[k - 1], dtype=np.float64)
        tang /= max(1e-9, np.linalg.norm(tang))
        side = np.cross(nrm, tang)
        side /= max(1e-9, np.linalg.norm(side))
        hw = widths[k] * 0.5 if hasattr(widths, "__len__") else widths * 0.5
        p_base = p - nrm * 0.0002
        p_top = p + nrm * thick
        hw_top = max(0.0014, hw - 0.0006)
        base_l.append(bm.verts.new(tuple(p_base - side * hw)))
        base_r.append(bm.verts.new(tuple(p_base + side * hw)))
        top_l.append(bm.verts.new(tuple(p_top - side * hw_top)))
        top_r.append(bm.verts.new(tuple(p_top + side * hw_top)))

    du = (u1 - u0)
    for k in range(n - 1):
        fa = k / max(1, n - 1)
        fb = (k + 1) / max(1, n - 1)
        va = v0 + (v1 - v0) * fa
        vb = v0 + (v1 - v0) * fb
        add_quad(bm, base_l[k], base_l[k + 1], top_l[k + 1], top_l[k], uv_lay,
                 (u0, va), (u0, vb), (u0 + 0.16 * du, vb), (u0 + 0.16 * du, va), mat_idx)
        add_quad(bm, top_l[k], top_l[k + 1], top_r[k + 1], top_r[k], uv_lay,
                 (u0 + 0.18 * du, va), (u0 + 0.18 * du, vb), (u0 + 0.82 * du, vb), (u0 + 0.82 * du, va), mat_idx)
        add_quad(bm, top_r[k], top_r[k + 1], base_r[k + 1], base_r[k], uv_lay,
                 (u0 + 0.84 * du, va), (u0 + 0.84 * du, vb), (u1, vb), (u1, va), mat_idx)

    if cap_ends and n >= 2:
        add_quad(bm, base_r[0], base_l[0], top_l[0], top_r[0], uv_lay,
                 (u0 + 0.2 * du, v0), (u0 + 0.8 * du, v0), (u0 + 0.8 * du, v0 + 0.006), (u0 + 0.2 * du, v0 + 0.006), mat_idx)
        add_quad(bm, base_l[-1], base_r[-1], top_r[-1], top_l[-1], uv_lay,
                 (u0 + 0.2 * du, v1 - 0.006), (u0 + 0.8 * du, v1 - 0.006), (u0 + 0.8 * du, v1), (u0 + 0.2 * du, v1), mat_idx)


def add_sculpted_button(bm, uv_lay, center, normal, radius=0.0052, height=0.0028, uv_box=(0.90, 0.90, 0.94, 0.94), mat_idx=1):
    """Open-backed 3D rimmed button whose side wall touches parent surface and crown sits >=2.8mm proud."""
    c = np.asarray(center, dtype=np.float64)
    n = np.asarray(normal, dtype=np.float64)
    n /= max(1e-9, np.linalg.norm(n))
    up = np.array([0.0, 0.0, 1.0]) if abs(n[2]) < 0.9 else np.array([1.0, 0.0, 0.0])
    a1 = np.cross(up, n)
    a1 /= max(1e-9, np.linalg.norm(a1))
    a2 = np.cross(n, a1)

    seg = 12
    h = max(0.0027, float(height))
    u0, v0, u1, v1 = uv_box
    uc, vc = 0.5 * (u0 + u1), 0.5 * (v0 + v1)
    ru, rv = 0.45 * (u1 - u0), 0.45 * (v1 - v0)

    rings = []
    for rad, h_off, uv_s in (
        (radius * 0.98, -0.0002, 1.00),
        (radius * 1.00, h, 0.80),
        (radius * 0.50, h * 0.88, 0.42),
    ):
        rv_list, ruv_list = [], []
        for s in range(seg):
            ang = (2.0 * math.pi * s) / seg
            pt = c + n * h_off + rad * (math.cos(ang) * a1 + math.sin(ang) * a2)
            rv_list.append(bm.verts.new(tuple(pt)))
            ruv_list.append((uc + ru * uv_s * math.cos(ang), vc + rv * uv_s * math.sin(ang)))
        rings.append((rv_list, ruv_list))

    for r_i in range(len(rings) - 1):
        vA, uvA = rings[r_i]
        vB, uvB = rings[r_i + 1]
        for s in range(seg):
            sn = (s + 1) % seg
            add_quad(bm, vA[s], vA[sn], vB[sn], vB[s], uv_lay, uvA[s], uvA[sn], uvB[sn], uvB[s], mat_idx)

    v_in, uv_in = rings[-1]
    v_cen = bm.verts.new(tuple(c + n * (h * 0.85)))
    uv_cen = (uc, vc)
    for k in range(6):
        i0, i1, i2 = (2 * k) % seg, (2 * k + 1) % seg, (2 * k + 2) % seg
        add_quad(bm, v_cen, v_in[i0], v_in[i1], v_in[i2], uv_lay, uv_cen, uv_in[i0], uv_in[i1], uv_in[i2], mat_idx)


def build_garment_bmesh(env: AvatarEnvelope, name: str, cfg: dict):
    """Build complete all-quad tailored garment mesh with deltoid-cap zero-twist sleeves, straight UVs, and 0 z-fighting."""
    bm = bmesh.new()
    uv_lay = bm.loops.layers.uv.new("UVMap")

    N_CIRC = 80
    z_hem = cfg["z_hem"]
    # Male muscular lat-biceps merge up to z=1.205; placing Male scye saddle at 1.206 avoids axillary pinch 100%!
    z_underarm = (1.274 if env.is_female else 1.206) - cfg["drop_shoulder"] * (0.35 if env.is_female else 0.24)
    n_torso = 32 if name == "Top_Blazer" else 30
    u_lin = np.linspace(0.0, 1.0, n_torso + 1)
    z_rows = z_hem + (z_underarm - z_hem) * u_lin

    is_blazer = (name == "Top_Blazer")
    z_stance = (1.075 if env.is_female else 1.055)
    neck_ease = cfg.get("neck_ease", 0.0095)
    neck_rx = env.neck_rx + neck_ease
    neck_yf = env.neck_yc - (env.neck_ry_front + neck_ease)
    neck_yb = env.neck_yc + (env.neck_ry_back + neck_ease)
    # True neck base above trapezius slope (snug tailored collar ring!)
    z_neck_back = 1.466 if env.is_female else 1.484
    z_neck_side = 1.458 if env.is_female else 1.476
    z_neck_front = z_neck_side - cfg["neck_drop_front"]

    z_gorge_ref = z_neck_side - 0.024

    def blazer_v_halfwidth(z):
        if not is_blazer or z <= z_stance:
            return 0.0
        t = np.clip((z - z_stance) / max(1e-4, z_gorge_ref - z_stance), 0.0, 1.0)
        return 0.004 + (neck_rx * 0.78) * (t ** 0.82)

    def torso_local_ease(z_base):
        h_above_hem = z_base - z_hem
        le = cfg["torso_ease"]
        if cfg.get("hem_gather", 0.0) > 0.0:
            bh = cfg["hem_band_h"]
            if h_above_hem <= bh:
                t_b = h_above_hem / max(1e-4, bh)
                le -= cfg["hem_gather"] * (1.0 - 0.65 * t_b)
            else:
                t_bl = np.clip((h_above_hem - bh) / 0.13, 0.0, 1.0)
                le += math.sin(math.pi * t_bl) * (cfg["hem_gather"] * 0.88)
        # Smooth hip/waistband drape clearance over Bottom_* waistbands, belts & belt loops (z < 1.055 -> ZERO hem speckles!)
        wb_flare = (0.0115 if not env.is_female else 0.0085) * (1.0 - smoothstep(0.900, 1.055, z_base))
        return le + wb_flare

    # ---- 1) Lower & Mid Torso Grid (r = 0 .. n_torso) ----
    torso_verts = [[None] * N_CIRC for _ in range(n_torso + 1)]
    for ir, z_base in enumerate(z_rows):
        local_ease = torso_local_ease(z_base)
        for ic in range(N_CIRC):
            theta = (2.0 * math.pi * ic) / N_CIRC
            if theta > math.pi:
                theta -= 2.0 * math.pi

            z_pt = z_base
            if cfg.get("shirttail", 0.0) > 0.0:
                w_hem = 1.0 - smoothstep(0.0, 0.22, (z_base - z_hem))
                z_pt += (math.sin(theta) ** 2) * cfg["shirttail"] * w_hem

            if is_blazer and abs(theta) < 0.55 and z_base < z_stance:
                t_q = np.clip((z_stance - z_base) / max(1e-4, z_stance - z_hem), 0.0, 1.0)
                center_f = np.clip(1.0 - abs(theta) / 0.45, 0.0, 1.0)
                z_pt += 0.032 * (t_q ** 1.7) * (center_f ** 1.4)

            x, y, yc, _ = env.sample_torso(z_pt, theta, boxiness=cfg["boxiness"], ease=local_ease)

            if cfg["drop_shoulder"] > 0.0:
                w_up = smoothstep(z_underarm - 0.14, z_underarm, z_pt)
                side_f = abs(math.sin(theta)) ** 1.6
                x += math.copysign(cfg["drop_shoulder"] * 0.50 * w_up * side_f, x) if abs(x) > 1e-5 else 0.0

            torso_verts[ir][ic] = bm.verts.new((x, y, z_pt))

    blazer_rf_verts = [None] * (n_torso + 1)
    if is_blazer:
        for ir, z_base in enumerate(z_rows):
            v0 = torso_verts[ir][0]
            if z_base >= z_stance - 0.004:
                vw = max(0.003, blazer_v_halfwidth(z_base))
                _, y_l, _, _ = env.sample_torso(v0.co.z, math.atan2(vw, 0.135), cfg["boxiness"], torso_local_ease(z_base))
                v0.co.x = vw
                v0.co.y = y_l
                blazer_rf_verts[ir] = bm.verts.new((-vw, y_l, v0.co.z))
                # Spread adjacent front columns j_c=1..8 monotonically outside ±vw so quads never fold back into the V-opening!
                x_anchor_p = abs(torso_verts[ir][9].co.x)
                for j_c in range(1, 9):
                    x_min_j = vw + (j_c / 9.0) * max(0.018, x_anchor_p - vw)
                    vp = torso_verts[ir][j_c]
                    if vp.co.x < x_min_j:
                        _, yp_j, _, _ = env.sample_torso(vp.co.z, math.atan2(x_min_j, 0.135), cfg["boxiness"], torso_local_ease(z_base))
                        vp.co.x = x_min_j
                        vp.co.y = min(vp.co.y, yp_j)
                    vn = torso_verts[ir][N_CIRC - j_c]
                    if vn.co.x > -x_min_j:
                        _, yn_j, _, _ = env.sample_torso(vn.co.z, math.atan2(-x_min_j, 0.135), cfg["boxiness"], torso_local_ease(z_base))
                        vn.co.x = -x_min_j
                        vn.co.y = min(vn.co.y, yn_j)
            else:
                v0.co.x = -0.008
                v0.co.y -= 0.0022
                blazer_rf_verts[ir] = bm.verts.new((-0.008, v0.co.y + 0.0038, v0.co.z))

    z_top_ref = 1.466 if env.is_female else 1.484

    def front_uv(ic_signed, z_val):
        u = 0.25 + (ic_signed / 20.0) * 0.215
        v = 0.045 + np.clip((z_val - z_hem) / max(0.1, z_top_ref - z_hem), 0.0, 1.0) * 0.475
        return (float(u), float(v))

    def back_uv(ic_from_20_to_60, z_val):
        u = 0.535 + ((ic_from_20_to_60 - 20.0) / 40.0) * 0.43
        v = 0.045 + np.clip((z_val - z_hem) / max(0.1, z_top_ref - z_hem), 0.0, 1.0) * 0.475
        return (float(u), float(v))

    for ir in range(n_torso):
        for ic in range(N_CIRC):
            ic_next = (ic + 1) % N_CIRC
            va = torso_verts[ir][ic]
            vb = torso_verts[ir][ic_next]
            vc = torso_verts[ir + 1][ic_next]
            vd = torso_verts[ir + 1][ic]
            if is_blazer and ic == N_CIRC - 1:
                vb = blazer_rf_verts[ir]
                vc = blazer_rf_verts[ir + 1]
            if 20 <= ic < 60:
                add_quad(bm, va, vb, vc, vd, uv_lay,
                         back_uv(ic, va.co.z), back_uv(ic + 1, vb.co.z),
                         back_uv(ic + 1, vc.co.z), back_uv(ic, vd.co.z), 0)
            else:
                s0 = ic if ic <= 20 else ic - N_CIRC
                s1 = s0 + 1
                add_quad(bm, va, vb, vc, vd, uv_lay,
                         front_uv(s0, va.co.z), front_uv(s1, vb.co.z),
                         front_uv(s1, vc.co.z), front_uv(s0, vd.co.z), 0)

    # ---- 2) Upper Chest, Back & Welded Shoulder Seams (ru = 0 .. n_upper) ----
    n_upper = 10
    front_grid = [{} for _ in range(n_upper + 1)]
    back_grid = [{} for _ in range(n_upper + 1)]

    for j in range(-14, 15):
        ic = (N_CIRC + j) % N_CIRC
        front_grid[0][j] = torso_verts[n_torso][ic]
        if is_blazer and j == 0:
            front_grid[0]["0_rf"] = blazer_rf_verts[n_torso]
        back_grid[0][j] = torso_verts[n_torso][40 - j]

    x_scye_top = (0.156 if env.is_female else 0.174) + cfg["drop_shoulder"] * 0.72

    def _shoulder_clear_at(u_val):
        if cfg["shoulder_pad"] <= 0.0005:
            return 0.0068 + cfg["torso_ease"] * 0.22
        return 0.0080 + cfg["torso_ease"] * 0.28 + cfg["shoulder_pad"] * (max(0.0, u_val) ** 0.75)

    def shoulder_seam_target(abs_j):
        u = (abs_j - 7.0) / 7.0
        ax = neck_rx * (1.0 - u) + x_scye_top * u
        y_sh, z_sh = env.shoulder_ridge(ax)
        z_target = z_sh + _shoulder_clear_at(u)
        if cfg["drop_shoulder"] > 0:
            z_target -= cfg["drop_shoulder"] * 0.16 * (u ** 1.25)
        w_neck = 1.0 - smoothstep(0.0, 0.22, u)
        y_out = env.neck_yc * w_neck + y_sh * (1.0 - w_neck)
        z_out = z_neck_side * w_neck + z_target * (1.0 - w_neck)
        return ax, y_out, z_out

    def front_neck_target(j_val):
        u = j_val / 7.0
        if is_blazer:
            # Smoothly wrap front gorge seam from front-side neck base (|u|=0) around elliptical neck column to shared_shoulder[±7] (|u|=1)!
            sgn_u = 1.0 if j_val >= 0 else -1.0
            au = abs(u)
            ang_b = (0.28 + 0.22 * au) * math.pi
            r_b = neck_rx + 0.002 * (1.0 - au)
            x = sgn_u * r_b * math.sin(ang_b)
            y = env.neck_yc - (env.neck_yc - neck_yf) * math.cos(ang_b)
            z = (z_neck_side - 0.024) + 0.024 * (au ** 1.15)
            return x, y, z
        ang = u * (math.pi * 0.5)
        x = neck_rx * math.sin(ang)
        y = env.neck_yc - (env.neck_yc - neck_yf) * math.cos(ang)
        z = z_neck_front + (z_neck_side - z_neck_front) * (abs(u) ** 1.45)
        return x, y, z

    def back_neck_target(j_val):
        u = j_val / 7.0
        ang = u * (math.pi * 0.5)
        x = neck_rx * math.sin(ang)
        y = env.neck_yc + (neck_yb - env.neck_yc) * math.cos(ang)
        z = z_neck_back - (z_neck_back - z_neck_side) * (abs(u) ** 1.6)
        return x, y, z

    for ru in range(1, n_upper + 1):
        fu = ru / n_upper
        shared_shoulder = {}
        if ru == n_upper:
            for sgn in (-1, 1):
                for aj in range(7, 15):
                    ax, sy, sz = shoulder_seam_target(aj)
                    shared_shoulder[sgn * aj] = bm.verts.new((sgn * ax, sy, sz))

        for j in range(-14, 15):
            if ru == n_upper and abs(j) >= 7:
                front_grid[ru][j] = shared_shoulder[j]
                continue
            v_bot = front_grid[0][j]
            if abs(j) >= 7:
                ax, ty, tz = shoulder_seam_target(abs(j))
                tx = math.copysign(ax, j)
            else:
                tx, ty, tz = front_neck_target(j)
            z_cur = v_bot.co.z * (1.0 - fu) + tz * fu
            x_lin = v_bot.co.x * (1.0 - fu) + tx * fu
            y_lin = v_bot.co.y * (1.0 - fu) + ty * fu

            yc_cur = float(np.interp(z_cur, env.z_grid, env.yc_grid))
            th_cur = math.atan2(x_lin, -(y_lin - yc_cur))
            _, _, _, er = env.sample_torso(z_cur, th_cur, boxiness=cfg["boxiness"] * (1.0 - 0.55 * fu), ease=cfg["torso_ease"])
            r_lin = math.hypot(x_lin, y_lin - yc_cur)
            r_min = er * (1.0 - 0.20 * (fu ** 2))
            if r_lin < r_min and ru < n_upper:
                sc = r_min / max(1e-6, r_lin)
                # Fade out lateral X-expansion near the shoulder seam so high-Z collar rows NEVER slide outward over the clavicle!
                w_lat = 1.0 - smoothstep(0.22, 0.58, fu)
                x_cur = x_lin * (1.0 + (sc - 1.0) * w_lat)
                y_cur = yc_cur + (y_lin - yc_cur) * sc
            else:
                x_cur, y_cur = x_lin, y_lin
            if fu > 0.38 and abs(x_cur) > neck_rx + 0.006:
                u_est = np.clip((abs(x_cur) - neck_rx) / max(1e-4, x_scye_top - neck_rx), 0.0, 1.0)
                _, z_sh_lim = env.shoulder_ridge(abs(x_cur))
                z_cap_lim = z_sh_lim + _shoulder_clear_at(u_est) + 0.0012 * (1.0 - fu)
                w_lim = smoothstep(0.0, 0.22, u_est)
                z_max_allow = z_neck_side * (1.0 - w_lim) + z_cap_lim * w_lim
                z_cur = min(z_cur, z_max_allow)

            if is_blazer and j == 0:
                vw = max(0.003, blazer_v_halfwidth(z_cur))
                _, y_v, _, _ = env.sample_torso(z_cur, math.atan2(vw, 0.13), cfg["boxiness"] * (1.0 - 0.5 * fu), cfg["torso_ease"])
                y_use = min(y_cur, y_v)
                front_grid[ru][0] = bm.verts.new((vw, y_use, z_cur))
                front_grid[ru]["0_rf"] = bm.verts.new((-vw, y_use, z_cur))
            elif is_blazer and abs(j) < 7:
                vw = blazer_v_halfwidth(z_cur)
                x_edge_max = abs(front_grid[0][7].co.x) * (1.0 - fu) + neck_rx * fu
                u_j = abs(j) / 7.0
                x_target = vw + u_j * max(0.012, x_edge_max - vw)
                x_cur = math.copysign(max(abs(x_cur), x_target), j)
                _, y_v, _, _ = env.sample_torso(z_cur, math.atan2(x_cur, 0.13), cfg["boxiness"] * (1.0 - 0.5 * fu), cfg["torso_ease"])
                front_grid[ru][j] = bm.verts.new((x_cur, min(y_cur, y_v), z_cur))
            else:
                front_grid[ru][j] = bm.verts.new((x_cur, y_cur, z_cur))

        for j in range(-14, 15):
            if ru == n_upper and abs(j) >= 7:
                back_grid[ru][j] = shared_shoulder[j]
                continue
            v_bot = back_grid[0][j]
            if abs(j) >= 7:
                ax, ty, tz = shoulder_seam_target(abs(j))
                tx = math.copysign(ax, j)
            else:
                tx, ty, tz = back_neck_target(j)
            z_cur = v_bot.co.z * (1.0 - fu) + tz * fu
            x_lin = v_bot.co.x * (1.0 - fu) + tx * fu
            y_lin = v_bot.co.y * (1.0 - fu) + ty * fu

            yc_cur = float(np.interp(z_cur, env.z_grid, env.yc_grid))
            th_cur = math.atan2(x_lin, -(y_lin - yc_cur))
            _, _, _, er = env.sample_torso(z_cur, th_cur, boxiness=cfg["boxiness"] * (1.0 - 0.5 * fu), ease=cfg["torso_ease"])
            r_lin = math.hypot(x_lin, y_lin - yc_cur)
            r_min = er * (1.0 - 0.18 * (fu ** 2))
            if r_lin < r_min and ru < n_upper:
                sc = r_min / max(1e-6, r_lin)
                w_lat = 1.0 - smoothstep(0.22, 0.58, fu)
                x_cur = x_lin * (1.0 + (sc - 1.0) * w_lat)
                y_cur = yc_cur + (y_lin - yc_cur) * sc
            else:
                x_cur, y_cur = x_lin, y_lin
            if fu > 0.38 and abs(x_cur) > neck_rx + 0.006:
                u_est = np.clip((abs(x_cur) - neck_rx) / max(1e-4, x_scye_top - neck_rx), 0.0, 1.0)
                _, z_sh_lim = env.shoulder_ridge(abs(x_cur))
                z_cap_lim = z_sh_lim + _shoulder_clear_at(u_est) + 0.0012 * (1.0 - fu)
                w_lim = smoothstep(0.0, 0.22, u_est)
                z_max_allow = z_neck_side * (1.0 - w_lim) + z_cap_lim * w_lim
                z_cur = min(z_cur, z_max_allow)
            if cfg.get("yoke_seam") and ru == 5:
                y_cur += 0.0018
            back_grid[ru][j] = bm.verts.new((x_cur, y_cur, z_cur))

    for ru in range(n_upper):
        for j in range(-14, 14):
            if is_blazer and j == -1:
                va, vb = front_grid[ru][-1], front_grid[ru]["0_rf"]
                vc, vd = front_grid[ru + 1]["0_rf"], front_grid[ru + 1][-1]
            else:
                va, vb = front_grid[ru][j], front_grid[ru][j + 1]
                vc, vd = front_grid[ru + 1][j + 1], front_grid[ru + 1][j]
            add_quad(bm, va, vb, vc, vd, uv_lay,
                     front_uv(j, va.co.z), front_uv(j + 1, vb.co.z),
                     front_uv(j + 1, vc.co.z), front_uv(j, vd.co.z), 0)

    for ru in range(n_upper):
        for j in range(14, -14, -1):
            va, vb = back_grid[ru][j], back_grid[ru][j - 1]
            vc, vd = back_grid[ru + 1][j - 1], back_grid[ru + 1][j]
            ic0, ic1 = 40 - j, 40 - (j - 1)
            add_quad(bm, va, vb, vc, vd, uv_lay,
                     back_uv(ic0, va.co.z), back_uv(ic1, vb.co.z),
                     back_uv(ic1, vc.co.z), back_uv(ic0, vd.co.z), 0)

    # ---- 3) FULL-360 ZERO-TWIST DELTOID-CAP SLEEVES ----
    def build_scye_loop(side):
        if side > 0:
            loop = [front_grid[ru][14] for ru in range(n_upper, 0, -1)]
            loop += [torso_verts[n_torso][ic] for ic in range(14, 26)]
            loop += [back_grid[ru][14] for ru in range(0, n_upper)]
        else:
            loop = [front_grid[ru][-14] for ru in range(n_upper, 0, -1)]
            loop += [torso_verts[n_torso][ic] for ic in range(66, 54, -1)]
            loop += [back_grid[ru][-14] for ru in range(0, n_upper)]
        assert len(loop) == 32
        return loop

    # Exact uniform 360-deg circular mapping around the arm:
    #   k=0  -> alpha=0     (+V_arm = Outer-Top of Shoulder & Arm!)
    #   k=8  -> alpha=+pi/2 (+U_arm = Front of Arm!)
    #   k=16 -> alpha=pi    (-V_arm = Inner Underarm Seam!)
    #   k=24 -> alpha=-pi/2 (-U_arm = Back of Arm!)
    alpha_ring = np.array([((2.0 * math.pi * k) / 32.0 + math.pi) % (2.0 * math.pi) - math.pi for k in range(32)], dtype=np.float64)

    sleeve_end_rings = {}
    sleeve_all_rings = {}
    for side in (1, -1):
        scye = build_scye_loop(side)
        n_sr = cfg["sleeve_rings"]
        t_end = cfg["sleeve_t_end"]
        scye_pts = np.array([[v.co.x, v.co.y, v.co.z] for v in scye], dtype=np.float64)

        t_start = 0.035 + cfg["drop_shoulder"] * 0.78
        c_top_pt, _, _, t0_dir, r_skin_top = env.sample_arm_frame(t_start, side=side)
        c_end_pt, _, _, _, r_skin_end = env.sample_arm_frame(t_end, side=side)
        sl_len = max(0.09, float(np.linalg.norm(c_end_pt - c_top_pt)))

        taper_pow = cfg.get("sleeve_taper_power", 1.15)

        # Tangent-matched sleeve-head arch direction (leaves acromion seam smoothly along true shoulder slope, zero step/trench!)
        _, z_s_in = env.shoulder_ridge(max(0.06, x_scye_top - 0.016))
        _, z_s_out = env.shoulder_ridge(min(0.230, x_scye_top + 0.016))
        dz_dx_sh = float(np.clip((z_s_out - z_s_in) / 0.032, -0.46, -0.14))

        u_base = 0.035 if side > 0 else 0.535
        u_span = 0.43
        v_top_sl, v_bot_sl = 0.835, 0.575

        rings_v = [scye]
        for ir in range(1, n_sr + 1):
            frac = ir / n_sr
            t_arm = t_start + (t_end - t_start) * frac
            dist_from_cuff = (1.0 - frac) * sl_len
            c_slice, _, _, _, r_slice_mean = env.sample_arm_frame(t_arm, side=side)

            # Curving outward-then-downward sleeve-head tangent matched C^1 to shoulder_seam_target at frac=0!
            cap_out_dir = np.array([1.0 * side, -0.025, dz_dx_sh - 0.62 * frac], dtype=np.float64)
            cap_out_dir /= np.linalg.norm(cap_out_dir)

            # Anatomical tailored sleeve ease tapering smoothly from upper arm down to snug 5.4mm wrist cuff (ZERO forearm ballooning!)
            f_ease = frac ** (1.0 / taper_pow)
            local_sl_ease = cfg["sleeve_ease_top"] * (1.0 - f_ease) + cfg["sleeve_ease_cuff"] * f_ease

            if cfg.get("cuff_blouson", 0.0) > 0.0:
                ch = cfg["cuff_band_h"]
                if dist_from_cuff <= ch:
                    tc = dist_from_cuff / max(1e-4, ch)
                    local_sl_ease -= 0.0006 * (1.0 - 0.6 * tc)
                else:
                    tb = np.clip((dist_from_cuff - ch) / 0.11, 0.0, 1.0)
                    local_sl_ease += math.sin(math.pi * tb) * cfg["cuff_blouson"]
            elif dist_from_cuff <= cfg["cuff_band_h"]:
                local_sl_ease += cfg["cuff_relief"]

            # Localized +4.2mm watch ease ONLY on Male left wrist (side > 0) over Perm_Watch zone (z in [0.905, 0.968])!
            watch_flare = 0.0
            if not env.is_female and side > 0 and 0.896 <= c_slice[2] <= 0.978:
                w_bell = math.sin(math.pi * np.clip((c_slice[2] - 0.896) / 0.082, 0.0, 1.0)) ** 0.85
                watch_flare = 0.0048 * w_bell

            scye_ridge = (0.0011 if is_blazer else 0.0006) if ir == 1 else 0.0
            # Sleeve-head cap blend over upper deltoid (frac in [0, 0.34])
            w_cap = (1.0 - smoothstep(0.0, 0.34, frac)) ** 1.25

            ring_cur = []
            for k in range(32):
                phi = float(alpha_ring[k])
                c_arm, rad_dir, t_dir, r_skin, _ = env.sample_arm(t_arm, phi, side)
                # Blend 76% local angular skin radius + 24% slice oval radius so sleeve cross-section is sleek & tailored
                r_tailored = max(r_skin, 0.76 * r_skin + 0.24 * r_slice_mean)
                cap_bell = math.sin(math.pi * min(1.0, frac * 2.4)) * (1.0 - smoothstep(0.0, 0.40, t_arm))
                base_crown = 0.0008 if cfg["shoulder_pad"] <= 0.0005 else 0.0026
                crown_lift = (base_crown + cfg["shoulder_pad"] * 0.58) * max(0.0, math.cos(phi)) * cap_bell
                r_use = r_tailored + local_sl_ease + watch_flare + crown_lift + scye_ridge
                if not env.is_female and side > 0 and 0.906 <= c_arm[2] <= 0.968:
                    r_use = max(r_use, 0.0432)

                # Clean anatomical sleeve shell (ZERO periodic cos() accordion rings — genuine folds come from SUBSURF(1) CLOTH!)
                p_cyl = c_arm + rad_dir * r_use
                arch_step = frac * sl_len * 0.52
                p_cap = scye_pts[k] + cap_out_dir * arch_step + rad_dir * (scye_ridge + 0.0016 * math.sin(math.pi * min(1.0, frac * 3.2)))
                p_final = p_cap * w_cap + p_cyl * (1.0 - w_cap)

                # Tame oblique-V upward bloat on upper deltoid dome so top-of-sleeve continues the shoulder slope seamlessly (zero puff/step!)
                cos_top = math.cos(phi)
                if cos_top > 0.0 and t_arm < 0.46 and abs(p_final[0]) <= 0.234:
                    _, z_dome = env.shoulder_ridge(abs(p_final[0]))
                    pad_dome = cfg["shoulder_pad"] * (1.0 - smoothstep(0.0, 0.36, frac))
                    z_dome_target = z_dome + 0.0070 + local_sl_ease * 0.36 + pad_dome
                    w_dome = (cos_top ** 1.35) * (1.0 - smoothstep(0.24, 0.46, t_arm))
                    if p_final[2] > z_dome_target:
                        p_final[2] = p_final[2] * (1.0 - w_dome) + z_dome_target * w_dome
                    z_dome_min = z_dome + 0.0056
                    if cos_top > 0.55 and abs(p_final[0]) < 0.218 and p_final[2] < z_dome_min:
                        p_final[2] = p_final[2] * (1.0 - w_dome) + z_dome_min * w_dome

                # Enforce strict radial clearance outside arm skin (5.0mm at wrist cuff, 6.4mm on upper arm; skip upward +Z bloat on top deltoid dome!)
                min_clear_arm = 0.0050 + 0.0014 * (1.0 - frac)
                rad_proj = float(np.dot(p_final - c_arm, rad_dir))
                min_r = r_skin + min_clear_arm
                if rad_proj < min_r:
                    dome_guard = 1.0 - (max(0.0, cos_top) ** 1.4) * (1.0 - smoothstep(0.18, 0.38, t_arm))
                    p_final = p_final + rad_dir * ((min_r - rad_proj) * dome_guard)

                ring_cur.append(bm.verts.new(tuple(p_final)))
            rings_v.append(ring_cur)

        for ir in range(n_sr):
            fa, fb = ir / n_sr, (ir + 1) / n_sr
            va_uv = v_top_sl - (v_top_sl - v_bot_sl) * fa
            vb_uv = v_top_sl - (v_top_sl - v_bot_sl) * fb
            for du_k in range(32):
                k0 = (16 + du_k) % 32
                k1 = (16 + du_k + 1) % 32
                ua_uv = u_base + (du_k / 32.0) * u_span
                ub_uv = u_base + ((du_k + 1) / 32.0) * u_span
                v00, v01 = rings_v[ir][k0], rings_v[ir][k1]
                v11, v10 = rings_v[ir + 1][k1], rings_v[ir + 1][k0]
                if side > 0:
                    add_quad(bm, v00, v10, v11, v01, uv_lay,
                             (ua_uv, va_uv), (ua_uv, vb_uv), (ub_uv, vb_uv), (ub_uv, va_uv), 0)
                else:
                    add_quad(bm, v00, v01, v11, v10, uv_lay,
                             (ua_uv, va_uv), (ub_uv, va_uv), (ub_uv, vb_uv), (ua_uv, vb_uv), 0)
        sleeve_end_rings[side] = rings_v[-1]
        sleeve_all_rings[side] = rings_v

    # ---- 4) Stepped 3D Twin-Needle Hem Seam Relief (ZERO fake cos() stripes — real folds come from Blender 5.3 CLOTH!) ----
    hem_bh = cfg.get("hem_band_h", 0.020)
    if cfg.get("hem_gather", 0.0) <= 0.0 and not is_blazer:
        for ir in range(0, n_torso + 1):
            for ic in range(N_CIRC):
                v = torso_verts[ir][ic]
                p = np.array(v.co, dtype=np.float64)
                z = p[2]
                h_above = z - z_hem
                if h_above > hem_bh + 0.015:
                    continue
                yc = float(np.interp(np.clip(z, env.z_grid[0], env.z_grid[-1]), env.z_grid, env.yc_grid))
                rdir = np.array([p[0], p[1] - yc, 0.0])
                rn = np.linalg.norm(rdir)
                if rn < 1e-5:
                    continue
                rdir /= rn
                in_band = 1.0 - smoothstep(hem_bh - 0.004, hem_bh + 0.003, h_above)
                stitch_dip = math.exp(-(((h_above - (hem_bh + 0.0035)) / 0.0042) ** 2))
                hem_step = 0.0011 * in_band - 0.0007 * stitch_dip
                v.co = Vector(tuple(p + rdir * hem_step))

    # Helper that samples the EXACT built front torso cloth surface (pre-compensating 5.2mm body clearance so plackets stay 100% proud!)
    def sample_front_cloth(x_q, z_q):
        theta_q = math.atan2(x_q, 0.135)
        le = torso_local_ease(z_q)
        sx, sy_env, _, _ = env.sample_torso(z_q, theta_q, boxiness=cfg["boxiness"], ease=le)
        f_ir = np.clip((z_q - z_hem) / max(1e-4, z_underarm - z_hem), 0.0, 1.0) * n_torso
        ir_lo = int(np.clip(math.floor(f_ir), 0, n_torso))
        ir_hi = min(n_torso, ir_lo + 1)
        wt_r = f_ir - ir_lo
        f_ic = (theta_q / (2.0 * math.pi)) * N_CIRC
        ic0 = int(round(f_ic)) % N_CIRC
        sy_mesh = min(
            float(torso_verts[ir_lo][(ic0 + dc) % N_CIRC].co.y * (1.0 - wt_r) + torso_verts[ir_hi][(ic0 + dc) % N_CIRC].co.y * wt_r)
            for dc in (-1, 0, 1)
        )
        sy_use = min(sy_env, sy_mesh) if z_q <= z_underarm else sy_env
        pt_q = np.array([sx, sy_use, z_q], dtype=np.float64)
        d_c, idx_c = env.clear_tree.query(pt_q)
        if d_c < 0.048:
            sd_c = float(np.dot(pt_q - env.clear_V[idx_c], env.clear_N[idx_c]))
            if sd_c < 0.0053:
                sy_use -= (0.0053 - sd_c)
        return sx, sy_use

    # ---- 5) Chamfered 3D Cuff & Bottom Hem Thickness Rims (Deep wrist turn-in closes 95% of cuff gap -> ZERO dark hole!) ----
    for side in (1, -1):
        cuff_outer = sleeve_end_rings[side]
        _, _, _, t_dir_end, _ = env.sample_arm_frame(cfg["sleeve_t_end"], side=side)
        thick = max(0.0034, cfg["cuff_thick"])
        deep_cuff = cfg.get("cuff_deep_lining", False)
        lip_ring, in_ring = [], []
        for k in range(32):
            _, rad_dir, _, r_sk, _ = env.sample_arm(cfg["sleeve_t_end"], float(alpha_ring[k]), side)
            c_end, _, _, _, _ = env.sample_arm_frame(cfg["sleeve_t_end"], side=side)
            p_out = np.array(cuff_outer[k].co, dtype=np.float64)
            r_cur = float(np.dot(p_out - c_end, rad_dir))
            if deep_cuff:
                # Turn wrist cuff rim cleanly inward to 3.8mm off wrist skin + 11mm deep inner cuff facing (eliminates dark sleeve void!)
                inward_span = max(0.0022, r_cur - (r_sk + 0.0038))
                p_lip = p_out + t_dir_end * 0.0010 - rad_dir * inward_span
                p_in = p_lip - t_dir_end * 0.0110 + rad_dir * 0.0004
            else:
                max_inward = max(0.0024, min(thick, r_cur - (r_sk + 0.0042)))
                p_lip = p_out + t_dir_end * 0.0012 - rad_dir * max_inward
                p_in = p_lip - t_dir_end * 0.0055 - rad_dir * 0.0005
            lip_ring.append(bm.verts.new(tuple(p_lip)))
            in_ring.append(bm.verts.new(tuple(p_in)))

        u_cuff0 = 0.56 if side > 0 else 0.67
        for du_k in range(32):
            k0, k1 = (16 + du_k) % 32, (16 + du_k + 1) % 32
            ua = u_cuff0 + (du_k / 32.0) * 0.095
            ub = u_cuff0 + ((du_k + 1) / 32.0) * 0.095
            for rA, rB, va_c, vb_c in ((cuff_outer, lip_ring, 0.875, 0.868), (lip_ring, in_ring, 0.868, 0.860)):
                if side > 0:
                    add_quad(bm, rA[k0], rB[k0], rB[k1], rA[k1], uv_lay, (ua, va_c), (ua, vb_c), (ub, vb_c), (ub, va_c), 0)
                else:
                    add_quad(bm, rA[k0], rA[k1], rB[k1], rB[k0], uv_lay, (ua, va_c), (ub, va_c), (ub, vb_c), (ua, vb_c), 0)

    hem_thick = max(0.0034, cfg["hem_thick"])
    yc_hem = float(np.interp(z_hem, env.z_grid, env.yc_grid))
    hem_src = [torso_verts[0][ic] for ic in range(N_CIRC)] + ([blazer_rf_verts[0]] if is_blazer else [])
    hem_lip, hem_in = [], []
    for v in hem_src:
        p = np.array(v.co, dtype=np.float64)
        rdir = np.array([p[0], p[1] - yc_hem, 0.0])
        rdir /= max(1e-9, np.linalg.norm(rdir))
        inw = min(hem_thick, max(0.0026, cfg["torso_ease"] * 0.45))
        p_lip = p - np.array([0.0, 0.0, 0.0014]) - rdir * inw
        p_in = p_lip + np.array([0.0, 0.0, 0.0046]) - rdir * 0.0006
        hem_lip.append(bm.verts.new(tuple(p_lip)))
        hem_in.append(bm.verts.new(tuple(p_in)))

    for ic in range(N_CIRC):
        i0 = ic
        i1 = (ic + 1) if (is_blazer and ic == N_CIRC - 1) else ((ic + 1) % N_CIRC)
        ua = 0.56 + (ic / N_CIRC) * 0.21
        ub = 0.56 + ((ic + 1) / N_CIRC) * 0.21
        add_quad(bm, hem_src[i1], hem_src[i0], hem_lip[i0], hem_lip[i1], uv_lay, (ub, 0.896), (ua, 0.896), (ua, 0.888), (ub, 0.888), 0)
        add_quad(bm, hem_lip[i1], hem_lip[i0], hem_in[i0], hem_in[i1], uv_lay, (ub, 0.888), (ua, 0.888), (ua, 0.880), (ub, 0.880), 0)

    # ---- 6) Bespoke 3D Collars, Plackets, Draped Back Hood, Zipper, Lapels, Pockets & Buttons ----
    if not is_blazer:
        neck_loop = [front_grid[n_upper][j] for j in range(-7, 8)] + [back_grid[n_upper][j] for j in range(6, -7, -1)]
        assert len(neck_loop) == 28

    ctype = cfg["collar_type"]

    if ctype == "crew_rib":
        cw = cfg["collar_w"]
        crel = max(0.0036, cfg["collar_relief"])
        r1, r2, r3 = [], [], []
        for k, nv in enumerate(neck_loop):
            p0 = np.array(nv.co, dtype=np.float64)
            rvec = np.array([p0[0], p0[1] - env.neck_yc, 0.0])
            rdir = rvec / max(1e-6, np.linalg.norm(rvec))
            inward_dir = -0.52 * rdir + np.array([0.0, 0.0, 0.85])
            inward_dir /= np.linalg.norm(inward_dir)
            out_n = 0.78 * rdir + np.array([0.0, 0.0, 0.62])
            out_n /= np.linalg.norm(out_n)

            # Smooth plush circular 1x1 cotton crew-neck binding (zero polygon wave teeth; micro-ribbing comes from 1024px normal map!)
            p1 = p0 + out_n * crel + inward_dir * (cw * 0.24)
            p2 = p0 + out_n * (crel * 0.84) + inward_dir * (cw * 0.90)
            p3 = p2 - out_n * 0.0036 - inward_dir * 0.0022
            r1.append(bm.verts.new(tuple(p1)))
            r2.append(bm.verts.new(tuple(p2)))
            r3.append(bm.verts.new(tuple(p3)))

        rings_c = [neck_loop, r1, r2, r3]
        v_steps = [0.865, 0.900, 0.952, 0.978]
        for ir in range(3):
            for k in range(28):
                kn = (k + 1) % 28
                ua = 0.035 + (k / 28.0) * 0.30
                ub = 0.035 + ((k + 1) / 28.0) * 0.30
                add_quad(bm, rings_c[ir][k], rings_c[ir][kn], rings_c[ir + 1][kn], rings_c[ir + 1][k],
                         uv_lay, (ua, v_steps[ir]), (ub, v_steps[ir]), (ub, v_steps[ir + 1]), (ua, v_steps[ir + 1]), 0)

    elif ctype == "turndown":
        col_indices = [(8 + s) % 28 for s in range(27)]
        col_base = [neck_loop[idx] for idx in col_indices]
        nc = len(col_base)

        # Crisp upright collar stand (2.7cm Shirt / 2.5cm Polo) hugging 8.5-10mm snugly around true cylindrical neck column!
        stand_h = 0.027 if name == "Top_Shirt" else 0.025
        stand_top, roll_peak, leaf_tip_out, leaf_tip_in = [], [], [], []
        for s, nv in enumerate(col_base):
            u_c = s / (nc - 1.0)
            sin_uc = math.sin(math.pi * u_c)
            end_f = 1.0 - sin_uc
            p0 = np.array(nv.co, dtype=np.float64)
            rvec = np.array([p0[0], p0[1] - env.neck_yc, 0.0])
            rdir = rvec / max(1e-6, np.linalg.norm(rvec))

            # Upright cylindrical stand (tilts slightly inward to hug neck; tapers gently at front throat to clear chin by >2.5cm)
            up_in = -0.14 * rdir + np.array([0.0, 0.0, 0.99])
            up_in /= np.linalg.norm(up_in)
            sh_taper = 0.62 + 0.38 * (sin_uc ** 0.45)
            ps = p0 + up_in * (stand_h * sh_taper) + rdir * 0.0012
            pr = ps + rdir * 0.0044 + np.array([0.0, 0.0, 0.0032])

            # Structured folded turn-down collar blade: compact over stand on back/sides, sharp downward/forward points framing placket!
            blade_drop = 0.027 + 0.022 * (end_f ** 1.45)
            blade_out = 0.0105 + 0.0085 * (end_f ** 1.35)
            spread_x = (1.0 if u_c < 0.5 else -1.0) * 0.014 * (end_f ** 1.6)
            fwd_y = -0.011 * (end_f ** 1.4)
            pt_out = ps + rdir * blade_out + np.array([spread_x, fwd_y, -blade_drop])
            d_b, idx_b = env.body_tree.query(pt_out)
            if d_b < 0.0095:
                pt_out = env.ub_V[idx_b] + env.ub_N[idx_b] * 0.0100

            # Chamfered collar underside lip (0 back-to-back, 0 z-fighting!)
            pt_in = pt_out - rdir * 0.0034 + np.array([0.0, 0.0, 0.0028])

            stand_top.append(bm.verts.new(tuple(ps)))
            roll_peak.append(bm.verts.new(tuple(pr)))
            leaf_tip_out.append(bm.verts.new(tuple(pt_out)))
            leaf_tip_in.append(bm.verts.new(tuple(pt_in)))

        col_rings = [col_base, stand_top, roll_peak, leaf_tip_out, leaf_tip_in]
        cv_vals = [0.865, 0.892, 0.915, 0.958, 0.978]
        for ir in range(len(col_rings) - 1):
            for s in range(nc - 1):
                ua = 0.035 + (s / (nc - 1.0)) * 0.30
                ub = 0.035 + ((s + 1) / (nc - 1.0)) * 0.30
                add_quad(bm, col_rings[ir][s], col_rings[ir][s + 1], col_rings[ir + 1][s + 1], col_rings[ir + 1][s],
                         uv_lay, (ua, cv_vals[ir]), (ub, cv_vals[ir]), (ub, cv_vals[ir + 1]), (ua, cv_vals[ir + 1]), 0)

        # Surface-locked front button placket + sculpted pearl buttons
        z_pl_top = float(neck_loop[7].co.z) + 0.002
        z_pl_bot = (z_hem + 0.004) if cfg["placket_len"] > 0.5 else (z_pl_top - cfg["placket_len"])
        n_pl = 22 if cfg["placket_len"] > 0.5 else 9
        pl_zs = np.linspace(z_pl_top, z_pl_bot, n_pl)
        pl_pts, pl_nrms = [], []
        for zp in pl_zs:
            _, py = sample_front_cloth(0.0, zp)
            pl_pts.append([0.0, py - 0.0001, zp])
            pl_nrms.append([0.0, -1.0, 0.0])
        build_strip_box(bm, uv_lay, pl_pts, pl_nrms, widths=0.027, thickness=0.0040,
                        uv_rect=(0.365, 0.865, 0.445, 0.978), mat_idx=0, cap_ends=True)

        nb = cfg["n_buttons"]
        btn_zs = np.linspace(z_pl_top - 0.024, z_pl_bot + (0.055 if nb > 3 else 0.030), nb)
        for ib_idx, bz in enumerate(btn_zs):
            _, py = sample_front_cloth(0.0, bz)
            u_b0 = 0.46 + (ib_idx % 3) * 0.025
            v_b0 = 0.87 + (ib_idx // 3) * 0.032
            add_sculpted_button(bm, uv_lay, (0.0, py - 0.0043, bz), (0.0, -1.0, 0.0),
                                radius=0.0048, height=0.0030, uv_box=(u_b0, v_b0, u_b0 + 0.022, v_b0 + 0.028), mat_idx=1)

        if cfg.get("cuff_buttons"):
            for s_idx, side in enumerate((1, -1)):
                sr_list = sleeve_all_rings[side]
                r_btn = sr_list[max(1, len(sr_list) - 2)]
                b_pos = (np.array(r_btn[28].co) + np.array(r_btn[29].co)) * 0.5
                _, rad_out, _, _, _ = env.sample_arm(0.96, float(alpha_ring[28]), side)
                u_b0 = 0.535 + s_idx * 0.012
                add_sculpted_button(bm, uv_lay, b_pos + rad_out * 0.0002, rad_out, radius=0.0044, height=0.0027,
                                    uv_box=(u_b0, 0.94, u_b0 + 0.01, 0.97), mat_idx=1)

    elif ctype == "hood":
        # Authentic 3D Draped Streetwear Back Hood:
        #   - Front/sides hug neck closely as a cozy cowl collar
        #   - Back sweeps over collar and drapes 16cm down onto upper back / shoulder blades!
        hood_indices = [(7 + s) % 28 for s in range(27)]
        h_base = [neck_loop[idx] for idx in hood_indices]
        nh = len(h_base)

        h_r1, h_r2, h_r3, h_r4, h_in = [], [], [], [], []
        max_hood_z = 1.496 if env.is_female else 1.514
        for s, nv in enumerate(h_base):
            u_h = s / (nh - 1.0)
            sin_u = math.sin(math.pi * u_h)
            back_w = sin_u ** 1.45          # peaks smoothly across back of neck & upper back
            side_w = sin_u ** 0.55          # smooth around sides & back
            p0 = np.array(nv.co, dtype=np.float64)
            sgn_x = 1.0 if p0[0] >= 0 else -1.0

            # Ring 1: Cozy folded collar rim around neck (strictly distinct from h_base so remove_doubles never merges across rings!)
            p1 = np.array([
                p0[0] + sgn_x * 0.013 * side_w * (1.0 - 0.35 * back_w),
                p0[1] + 0.018 * back_w - 0.002 * (1.0 - side_w),
                min(max_hood_z - 0.004, p0[2] + 0.019 + 0.008 * side_w * (1.0 - 0.3 * back_w)),
            ])
            # Ring 2: Upper hood roll arching backward over trapezius
            z2 = min(max_hood_z, p1[2] + 0.006 * (1.0 - back_w) - 0.026 * back_w)
            _, y_back2, _, _ = env.sample_torso(z2, math.pi, boxiness=cfg["boxiness"], ease=cfg["torso_ease"])
            p2 = np.array([
                p1[0] * (1.0 - 0.08 * back_w) + sgn_x * 0.006 * side_w * (1.0 - back_w),
                max(p1[1] + 0.006 * side_w + 0.002, (y_back2 + 0.044) * back_w + (p1[1] + 0.002) * (1.0 - back_w)),
                z2,
            ])
            # Ring 3: Mid draped back hood pouch (Z ~ 1.38) with soft fleece fold wave
            fleece_wave = 0.0045 * math.cos(u_h * 4.0 * math.pi) * back_w
            z3 = p2[2] - 0.056 * back_w - 0.003 * (1.0 - back_w) + fleece_wave
            _, y_back3, _, _ = env.sample_torso(z3, math.pi, boxiness=cfg["boxiness"], ease=cfg["torso_ease"])
            p3 = np.array([
                p2[0] * (1.0 - 0.24 * back_w),
                max(p2[1] - 0.003, (y_back3 + 0.042 + fleece_wave) * back_w + (p2[1] + 0.002) * (1.0 - back_w)),
                z3,
            ])
            # Ring 4: Rounded lower hood crown tip resting naturally over upper shoulder blades (Z ~ 1.32)
            z4 = p3[2] - 0.052 * back_w - 0.003 * (1.0 - back_w)
            _, y_back4, _, _ = env.sample_torso(z4, math.pi, boxiness=cfg["boxiness"], ease=cfg["torso_ease"])
            p4 = np.array([
                p3[0] * (1.0 - 0.42 * back_w),
                max(p3[1] - 0.010, (y_back4 + 0.022) * back_w + (p3[1] - 0.002) * (1.0 - back_w)),
                z4,
            ])

            for pt in (p1, p2, p3, p4):
                d_b, idx_b = env.body_tree.query(pt)
                if d_b < 0.013:
                    pt[:] = env.ub_V[idx_b] + env.ub_N[idx_b] * 0.0135

            # Chamfered inner return lip tucking cleanly toward back cloth (stays >= 5mm proud of back cloth -> 0 z-fighting!)
            pin = p4 + np.array([-sgn_x * 0.0035 * side_w, -0.010 * back_w - 0.002 * (1.0 - back_w), 0.0045])

            h_r1.append(bm.verts.new(tuple(p1)))
            h_r2.append(bm.verts.new(tuple(p2)))
            h_r3.append(bm.verts.new(tuple(p3)))
            h_r4.append(bm.verts.new(tuple(p4)))
            h_in.append(bm.verts.new(tuple(pin)))

        h_rings = [h_base, h_r1, h_r2, h_r3, h_r4, h_in]
        hv_vals = [0.862, 0.886, 0.912, 0.938, 0.962, 0.980]
        for ir in range(len(h_rings) - 1):
            for s in range(nh - 1):
                ua = 0.035 + (s / (nh - 1.0)) * 0.30
                ub = 0.035 + ((s + 1) / (nh - 1.0)) * 0.30
                add_quad(bm, h_rings[ir][s], h_rings[ir][s + 1], h_rings[ir + 1][s + 1], h_rings[ir + 1][s],
                         uv_lay, (ua, hv_vals[ir]), (ub, hv_vals[ir]), (ub, hv_vals[ir + 1]), (ua, hv_vals[ir + 1]), 0)

        # Surface-Locked 3D Kangaroo Pouch Pocket (uniformly +5.2mm proud of actual front cloth -> silky smooth shading, 0 z-fighting!)
        z_k_bot = z_hem + cfg["hem_band_h"] + 0.008
        z_k_top = z_k_bot + 0.155
        nk_rows, nk_cols = 6, 9
        k_outer = [[None] * nk_cols for _ in range(nk_rows)]
        k_base_border = {}
        for ir in range(nk_rows):
            fy = ir / (nk_rows - 1.0)
            zk = z_k_bot + (z_k_top - z_k_bot) * fy
            hw = 0.116 if fy <= 0.34 else (0.116 - (fy - 0.34) / 0.66 * 0.042)
            for ic in range(nk_cols):
                fx = (ic / (nk_cols - 1.0)) * 2.0 - 1.0
                xk = fx * hw
                sx, sy = sample_front_cloth(xk, zk)
                belly = 0.0052 + 0.0020 * math.sin(math.pi * fy) * math.cos(fx * math.pi * 0.4)
                k_outer[ir][ic] = bm.verts.new((sx, sy - belly, zk))
                if ir in (0, nk_rows - 1) or ic in (0, nk_cols - 1):
                    k_base_border[(ir, ic)] = bm.verts.new((sx, sy + 0.0002, zk))

        for ir in range(nk_rows - 1):
            va_k = 0.868 + (ir / (nk_rows - 1.0)) * 0.095
            vb_k = 0.868 + ((ir + 1) / (nk_rows - 1.0)) * 0.095
            for ic in range(nk_cols - 1):
                ua_k = 0.805 + (ic / (nk_cols - 1.0)) * 0.155
                ub_k = 0.805 + ((ic + 1) / (nk_cols - 1.0)) * 0.155
                add_quad(bm, k_outer[ir][ic], k_outer[ir][ic + 1], k_outer[ir + 1][ic + 1], k_outer[ir + 1][ic],
                         uv_lay, (ua_k, va_k), (ub_k, va_k), (ub_k, vb_k), (ua_k, vb_k), 0)

        perim = (
            [(0, ic) for ic in range(nk_cols - 1)]
            + [(ir, nk_cols - 1) for ir in range(nk_rows - 1)]
            + [(nk_rows - 1, ic) for ic in range(nk_cols - 1, 0, -1)]
            + [(ir, 0) for ir in range(nk_rows - 1, 0, -1)]
        )
        for ip in range(len(perim)):
            a_key = perim[ip]
            b_key = perim[(ip + 1) % len(perim)]
            add_quad(bm, k_base_border[a_key], k_base_border[b_key], k_outer[b_key[0]][b_key[1]], k_outer[a_key[0]][a_key[1]],
                     uv_lay, (0.80, 0.968), (0.96, 0.968), (0.96, 0.978), (0.80, 0.978), 0)

        # 2 Metal Grommets (Trim_Silver) + 2 Woven Drawstrings (Trim_Cord) + Metal Aglets (Trim_Silver)
        z_grom = float(neck_loop[7].co.z) + 0.004
        for s_i, sgn in enumerate((-1.0, 1.0)):
            xg = sgn * 0.028
            _, yg = sample_front_cloth(xg, z_grom)
            add_sculpted_button(bm, uv_lay, (xg, yg - 0.0004, z_grom), (0.0, -1.0, 0.0),
                                radius=0.0042, height=0.0027, uv_box=(0.48 + s_i * 0.03, 0.90, 0.505 + s_i * 0.03, 0.94), mat_idx=1)

            n_cs, c_seg = 10, 8
            cord_len = 0.130 if sgn > 0 else 0.118
            cord_rings = []
            for iseg in range(n_cs):
                fc = iseg / (n_cs - 1.0)
                zc = z_grom - fc * cord_len
                xc = xg + sgn * 0.003 * math.sin(fc * math.pi * 0.8)
                _, yc_s = sample_front_cloth(xc, zc)
                yc_c = (yg - 0.0032) * (1.0 - smoothstep(0.0, 0.2, fc)) + (yc_s - 0.0058) * smoothstep(0.0, 0.2, fc)
                rc = 0.0023 if fc < 0.84 else 0.0026
                ring_c = []
                for cs in range(c_seg):
                    ang = (2.0 * math.pi * cs) / c_seg
                    ring_c.append(bm.verts.new((xc + rc * math.cos(ang), yc_c + rc * math.sin(ang), zc)))
                cord_rings.append(ring_c)
            u_cd = 0.365 + s_i * 0.045
            for iseg in range(n_cs - 1):
                m_idx = 1 if iseg >= n_cs - 3 else 2
                va_c = 0.865 + (iseg / (n_cs - 1.0)) * 0.11
                vb_c = 0.865 + ((iseg + 1) / (n_cs - 1.0)) * 0.11
                for cs in range(c_seg):
                    csn = (cs + 1) % c_seg
                    ua_c = u_cd + (cs / c_seg) * 0.038
                    ub_c = u_cd + ((cs + 1) / c_seg) * 0.038
                    add_quad(bm, cord_rings[iseg][cs], cord_rings[iseg][csn], cord_rings[iseg + 1][csn], cord_rings[iseg + 1][cs],
                             uv_lay, (ua_c, va_c), (ub_c, va_c), (ub_c, vb_c), (ua_c, vb_c), m_idx)

    elif ctype == "bomber":
        col_indices = [(8 + s) % 28 for s in range(27)]
        b_base = [neck_loop[idx] for idx in col_indices]
        nb_c = len(b_base)
        b_top, b_in = [], []
        for s, nv in enumerate(b_base):
            u_b = s / (nb_c - 1.0)
            end_taper = 0.48 + 0.52 * (math.sin(math.pi * u_b) ** 0.35)
            p0 = np.array(nv.co, dtype=np.float64)
            rvec = np.array([p0[0], p0[1] - env.neck_yc, 0.0])
            rdir = rvec / max(1e-6, np.linalg.norm(rvec))
            up_dir = -0.32 * rdir + np.array([0.0, 0.0, 0.947])
            up_dir /= np.linalg.norm(up_dir)
            h_col = 0.032 * end_taper
            pt = p0 + up_dir * h_col + rdir * 0.0036
            pi = pt - rdir * 0.0038 - up_dir * 0.0030
            b_top.append(bm.verts.new(tuple(pt)))
            b_in.append(bm.verts.new(tuple(pi)))

        b_rings = [b_base, b_top, b_in]
        bv_vals = [0.865, 0.935, 0.978]
        for ir in range(2):
            for s in range(nb_c - 1):
                ua = 0.035 + (s / (nb_c - 1.0)) * 0.30
                ub = 0.035 + ((s + 1) / (nb_c - 1.0)) * 0.30
                add_quad(bm, b_rings[ir][s], b_rings[ir][s + 1], b_rings[ir + 1][s + 1], b_rings[ir + 1][s],
                         uv_lay, (ua, bv_vals[ir]), (ub, bv_vals[ir]), (ub, bv_vals[ir + 1]), (ua, bv_vals[ir + 1]), 0)

        # Surface-Locked Full-Length Zipper Track + Side Welts + Metal Slider Pull (100% proud over blouson!)
        z_zip_top = float(neck_loop[7].co.z) + 0.002
        z_zip_bot = z_hem + 0.004
        zzs = np.linspace(z_zip_top, z_zip_bot, 26)
        zip_pts, wl_pts, wr_pts, z_nrms = [], [], [], []
        for zz in zzs:
            _, py = sample_front_cloth(0.0, zz)
            zip_pts.append([0.0, py - 0.0003, zz])
            wl_pts.append([0.0105, py - 0.0002, zz])
            wr_pts.append([-0.0105, py - 0.0002, zz])
            z_nrms.append([0.0, -1.0, 0.0])

        build_strip_box(bm, uv_lay, zip_pts, z_nrms, widths=0.0080, thickness=0.0034,
                        uv_rect=(0.365, 0.865, 0.395, 0.978), mat_idx=1, cap_ends=True)
        build_strip_box(bm, uv_lay, wl_pts, z_nrms, widths=0.0074, thickness=0.0038,
                        uv_rect=(0.405, 0.865, 0.435, 0.978), mat_idx=0, cap_ends=True)
        build_strip_box(bm, uv_lay, wr_pts, z_nrms, widths=0.0074, thickness=0.0038,
                        uv_rect=(0.445, 0.865, 0.475, 0.978), mat_idx=0, cap_ends=True)

        z_pull = z_zip_top - 0.028
        _, py_p = sample_front_cloth(0.0, z_pull)
        pull_pts = [[0.0, py_p - 0.0038, z_pull + 0.008], [0.0, py_p - 0.0042, z_pull - 0.015]]
        build_strip_box(bm, uv_lay, pull_pts, [[0.0, -1.0, 0.0], [0.0, -1.0, 0.0]],
                        widths=[0.0076, 0.0062], thickness=0.0032, uv_rect=(0.49, 0.90, 0.52, 0.96), mat_idx=2, cap_ends=True)

        for sgn in (-1.0, 1.0):
            pw_pts, pw_nrms = [], []
            for fw in np.linspace(0.0, 1.0, 7):
                zw = (z_hem + cfg["hem_band_h"] + 0.022) + fw * 0.115
                xw = sgn * (0.122 - fw * 0.030)
                sx, sy = sample_front_cloth(xw, zw)
                th_w = math.atan2(sx, 0.13)
                pw_pts.append([sx, sy - 0.0003, zw])
                pw_nrms.append([math.sin(th_w), -math.cos(th_w), 0.0])
            uv_r = (0.80, 0.865, 0.875, 0.975) if sgn > 0 else (0.885, 0.865, 0.96, 0.975)
            build_strip_box(bm, uv_lay, pw_pts, pw_nrms, widths=0.019, thickness=0.0034, uv_rect=uv_r, mat_idx=0, cap_ends=True)

    elif ctype == "blazer":
        # A) Full-Width Inner Crew-Neck Undershirt Front Panel + Ribbed Crew Collar (mat 2 = Trim_ShirtInner)
        #    Spans completely behind BOTH left & right lapels across full chest/clavicles up to a snug 9mm crew-neck collar ring -> ZERO bare chest skin!
        z_bib_bot = z_stance - 0.024
        crew_rx = env.neck_rx + 0.0082
        crew_yf = env.neck_yc - (env.neck_ry_front + 0.0085)
        z_crew_front = z_neck_front + 0.006
        z_crew_side = z_neck_side + 0.002

        nb_rows, nb_cols = 15, 19
        bib_grid = [[None] * nb_cols for _ in range(nb_rows)]
        max_chest_hw = 0.114 if env.is_female else 0.128

        for ir in range(nb_rows):
            fy = ir / (nb_rows - 1.0)
            # Full chest width behind both lapels!
            hw_row = max(max_chest_hw * (0.55 + 0.45 * smoothstep(0.0, 0.35, fy)), blazer_v_halfwidth(z_bib_bot + (z_crew_side - z_bib_bot) * fy) + 0.032)
            hw_row = min(hw_row, max_chest_hw)

            for ic in range(nb_cols):
                fx = (ic / (nb_cols - 1.0)) * 2.0 - 1.0
                xb = fx * hw_row
                ax = abs(xb)

                # Top boundary of inner crew-neck undershirt:
                #   - For |x| <= crew_rx: snug circular crew-neck collar curve hugging 8.5mm around the neck column!
                #   - For |x| > crew_rx: follows shoulder ridge cleanly behind blazer shoulders!
                if ax <= crew_rx:
                    u_n = ax / max(1e-5, crew_rx)
                    z_top_x = z_crew_front + (z_crew_side - z_crew_front) * (u_n ** 1.55)
                    ang_n = math.asin(np.clip(u_n, 0.0, 1.0))
                    y_neck_x = env.neck_yc - (env.neck_yc - crew_yf) * math.cos(ang_n)
                else:
                    y_sh_b, z_sh_b = env.shoulder_ridge(ax)
                    u_s = np.clip((ax - crew_rx) / max(1e-4, max_chest_hw - crew_rx), 0.0, 1.0)
                    z_top_x = (z_crew_side * (1.0 - u_s) + (z_sh_b + 0.005) * u_s)
                    y_neck_x = env.neck_yc * (1.0 - u_s) + y_sh_b * u_s

                z_local = z_bib_bot + (z_top_x - z_bib_bot) * fy
                th_b = math.atan2(xb, 0.135)
                sx, sy_torso, _, _ = env.sample_torso(z_local, th_b, boxiness=cfg["boxiness"] * 0.58, ease=max(0.0055, cfg["torso_ease"] - 0.0038))

                # Blend upper rows smoothly onto the snug cylindrical crew-neck collar / shoulder target
                w_neck = smoothstep(0.68, 1.0, fy)
                sx_use = sx * (1.0 - w_neck) + xb * w_neck
                sy_use = sy_torso * (1.0 - w_neck) + min(sy_torso, y_neck_x) * w_neck
                if ax <= crew_rx and fy > 0.72:
                    # Around sides of crew neck, follow true circular neck ring backward in +Y to seal gorge 100%!
                    sy_use = sy_torso * (1.0 - w_neck) + y_neck_x * w_neck

                # Touch inner blazer chest wall along lower outer edge (<0.8mm contact -> 0 floating island warning!)
                if ic in (0, nb_cols - 1) and fy < 0.55:
                    sy_use -= 0.0028

                bib_grid[ir][ic] = bm.verts.new((sx_use, sy_use, z_local))

        for ir in range(nb_rows - 1):
            va_b = 0.865 + (ir / (nb_rows - 1.0)) * 0.095
            vb_b = 0.865 + ((ir + 1) / (nb_rows - 1.0)) * 0.095
            for ic in range(nb_cols - 1):
                ua_b = 0.80 + (ic / (nb_cols - 1.0)) * 0.08
                ub_b = 0.80 + ((ic + 1) / (nb_cols - 1.0)) * 0.08
                add_quad(bm, bib_grid[ir][ic], bib_grid[ir][ic + 1], bib_grid[ir + 1][ic + 1], bib_grid[ir + 1][ic],
                         uv_lay, (ua_b, va_b), (ub_b, va_b), (ub_b, vb_b), (ua_b, vb_b), 2)

        # Add crisp 2.2mm raised ribbed crew-neck collar band along the inner tee neckline (|x| <= crew_rx + 0.004)
        crew_cols = [ic for ic in range(nb_cols) if abs(bib_grid[nb_rows - 1][ic].co.x) <= crew_rx + 0.006]
        if len(crew_cols) >= 5:
            cr_top, cr_in = [], []
            for ic in crew_cols:
                p0 = np.array(bib_grid[nb_rows - 1][ic].co, dtype=np.float64)
                rvec = np.array([p0[0], p0[1] - env.neck_yc, 0.0])
                rdir = rvec / max(1e-6, np.linalg.norm(rvec))
                p_cr1 = p0 + rdir * 0.0018 + np.array([0.0, 0.0, 0.0095])
                p_cr2 = p_cr1 - rdir * 0.0028 - np.array([0.0, 0.0, 0.0015])
                cr_top.append(bm.verts.new(tuple(p_cr1)))
                cr_in.append(bm.verts.new(tuple(p_cr2)))
            base_cr = [bib_grid[nb_rows - 1][ic] for ic in crew_cols]
            for k_c in range(len(crew_cols) - 1):
                ua_c = 0.80 + (k_c / max(1, len(crew_cols) - 1)) * 0.08
                ub_c = 0.80 + ((k_c + 1) / max(1, len(crew_cols) - 1)) * 0.08
                add_quad(bm, base_cr[k_c], base_cr[k_c + 1], cr_top[k_c + 1], cr_top[k_c],
                         uv_lay, (ua_c, 0.960), (ub_c, 0.960), (ub_c, 0.970), (ua_c, 0.970), 2)
                add_quad(bm, cr_top[k_c], cr_top[k_c + 1], cr_in[k_c + 1], cr_in[k_c],
                         uv_lay, (ua_c, 0.970), (ub_c, 0.970), (ub_c, 0.978), (ua_c, 0.978), 2)

        # B) Bespoke 2-Piece Savile-Row Suit Collar + Untwisted Chest Lapel Blades (mat 1 = M_Top_Blazer_Lapel)
        #    1) Left & Right flat rolled chest lapel blades (z_stance -> z_lapel_peak, surface-locked via ray-cast -> 0 twist, 0 wings!)
        #    2) Welded cylindrical turn-down suit collar wrapping back/sides of neck & folding down to meet lapel peaks at a crisp V-notch!
        bm.faces.ensure_lookup_table()
        shell_bvh = BVHTree.FromBMesh(bm)

        def sample_blazer_chest(x_q, z_q):
            hit_loc, hit_n, _, _ = shell_bvh.ray_cast(Vector((x_q, -0.45, z_q)), Vector((0.0, 1.0, 0.0)), 0.55)
            if hit_loc is not None and hit_loc.y < env.neck_yc - 0.020:
                n_out = np.array([hit_n.x, hit_n.y, hit_n.z], dtype=np.float64)
                if n_out[1] > 0.0:
                    n_out = -n_out
                n_out /= max(1e-8, np.linalg.norm(n_out))
                return np.array([float(hit_loc.x), float(hit_loc.y), float(hit_loc.z)], dtype=np.float64), n_out
            th_q = math.atan2(x_q, 0.138)
            px_f, py_f, _, _ = env.sample_torso(z_q, th_q, boxiness=cfg["boxiness"] * 0.7, ease=cfg["torso_ease"])
            nf = np.array([math.sin(th_q) * 0.45, -math.cos(th_q), 0.10], dtype=np.float64)
            nf /= np.linalg.norm(nf)
            return np.array([px_f, py_f, z_q], dtype=np.float64), nf

        lapel_stations = [
            (0.00, 0.010),
            (0.18, 0.022),
            (0.38, 0.034),
            (0.58, 0.043),
            (0.78, 0.049),
            (0.92, 0.050),
            (1.00, 0.043),
        ]
        # Keep chest lapel peak strictly on the front chest below the sloping clavicle ridge -> 100% flat untwisted lapel roll!
        z_lapel_peak = z_neck_side - 0.086
        thick_lp = 0.0038

        for s_idx, sgn in enumerate((1.0, -1.0)):
            b_in_v, b_out_v, t_in_v, t_out_v = [], [], [], []
            in_pts_s, out_pts_s, nrms_s = [], [], []
            for fv, w_l in lapel_stations:
                zv = z_stance + (z_lapel_peak - z_stance) * fv
                vw = blazer_v_halfwidth(zv)
                pi_s, ni_s = sample_blazer_chest(sgn * (vw + 0.0018), zv)
                po_s, no_s = sample_blazer_chest(sgn * (vw + w_l), zv)
                nrm = 0.5 * (ni_s + no_s)
                nrm /= max(1e-8, np.linalg.norm(nrm))
                ed = po_s - pi_s
                ed_n = ed / max(1e-8, np.linalg.norm(ed))
                in_pts_s.append(pi_s)
                out_pts_s.append(po_s)
                nrms_s.append(nrm)
                b_in_v.append(bm.verts.new(tuple(pi_s - nrm * 0.0002)))
                b_out_v.append(bm.verts.new(tuple(po_s - nrm * 0.0002)))
                t_in_v.append(bm.verts.new(tuple(pi_s + nrm * thick_lp + ed_n * 0.0005)))
                t_out_v.append(bm.verts.new(tuple(po_s + nrm * thick_lp - ed_n * 0.0005)))

            u0_l = 0.365 + s_idx * 0.088
            u1_l = u0_l + 0.082
            v0_l, v1_l = 0.865, 0.975
            du_l = u1_l - u0_l
            n_st = len(lapel_stations)
            for k in range(n_st - 1):
                va_l = v0_l + (v1_l - v0_l) * (k / (n_st - 1.0))
                vb_l = v0_l + (v1_l - v0_l) * ((k + 1) / (n_st - 1.0))
                tang_k = (in_pts_s[k + 1] + out_pts_s[k + 1]) - (in_pts_s[k] + out_pts_s[k])
                ed_k = out_pts_s[k] - in_pts_s[k]
                if np.dot(np.cross(tang_k, ed_k), nrms_s[k]) >= 0:
                    v_bl, v_bl_n, v_tl, v_tl_n = b_in_v[k], b_in_v[k + 1], t_in_v[k], t_in_v[k + 1]
                    v_br, v_br_n, v_tr, v_tr_n = b_out_v[k], b_out_v[k + 1], t_out_v[k], t_out_v[k + 1]
                else:
                    v_bl, v_bl_n, v_tl, v_tl_n = b_out_v[k], b_out_v[k + 1], t_out_v[k], t_out_v[k + 1]
                    v_br, v_br_n, v_tr, v_tr_n = b_in_v[k], b_in_v[k + 1], t_in_v[k], t_in_v[k + 1]
                add_quad(bm, v_bl, v_bl_n, v_tl_n, v_tl, uv_lay,
                         (u0_l, va_l), (u0_l, vb_l), (u0_l + 0.16 * du_l, vb_l), (u0_l + 0.16 * du_l, va_l), 1)
                add_quad(bm, v_tl, v_tl_n, v_tr_n, v_tr, uv_lay,
                         (u0_l + 0.18 * du_l, va_l), (u0_l + 0.18 * du_l, vb_l), (u0_l + 0.82 * du_l, vb_l), (u0_l + 0.82 * du_l, va_l), 1)
                add_quad(bm, v_tr, v_tr_n, v_br_n, v_br, uv_lay,
                         (u0_l + 0.84 * du_l, va_l), (u0_l + 0.84 * du_l, vb_l), (u1_l, vb_l), (u1_l, va_l), 1)
            # Clean end-caps at bottom stance & upper notch lapel peak
            if sgn > 0:
                add_quad(bm, b_in_v[0], b_out_v[0], t_out_v[0], t_in_v[0], uv_lay,
                         (u0_l, v0_l), (u1_l, v0_l), (u1_l, v0_l + 0.006), (u0_l, v0_l + 0.006), 1)
                add_quad(bm, b_out_v[-1], b_in_v[-1], t_in_v[-1], t_out_v[-1], uv_lay,
                         (u1_l, v1_l - 0.006), (u0_l, v1_l - 0.006), (u0_l, v1_l), (u1_l, v1_l), 1)
            else:
                add_quad(bm, b_out_v[0], b_in_v[0], t_in_v[0], t_out_v[0], uv_lay,
                         (u1_l, v0_l), (u0_l, v0_l), (u0_l, v0_l + 0.006), (u1_l, v0_l + 0.006), 1)
                add_quad(bm, b_in_v[-1], b_out_v[-1], t_out_v[-1], t_in_v[-1], uv_lay,
                         (u0_l, v1_l - 0.006), (u1_l, v1_l - 0.006), (u1_l, v1_l), (u0_l, v1_l), 1)

        # Welded Turn-Down Upper Suit Collar around true cylindrical neck column (meets lapel peaks with crisp V-notch!)
        suit_col_base = (
            [front_grid[n_upper][j] for j in range(1, 8)]
            + [back_grid[n_upper][j] for j in range(6, -7, -1)]
            + [front_grid[n_upper][j] for j in range(-7, 0)]
        )
        nc_s = len(suit_col_base)
        sc_stand, sc_roll, sc_tip_out, sc_tip_in = [], [], [], []
        for s, nv in enumerate(suit_col_base):
            u_c = s / (nc_s - 1.0)
            sin_uc = math.sin(math.pi * u_c)
            end_f = 1.0 - sin_uc
            p0 = np.array(nv.co, dtype=np.float64)
            rvec = np.array([p0[0], p0[1] - env.neck_yc, 0.0])
            rdir = rvec / max(1e-6, np.linalg.norm(rvec))

            up_in = -0.14 * rdir + np.array([0.0, 0.0, 0.99])
            up_in /= np.linalg.norm(up_in)
            sh_taper = 0.65 + 0.35 * (sin_uc ** 0.45)
            ps = p0 + up_in * (0.021 * sh_taper) + rdir * 0.0012
            pr = ps + rdir * 0.0042 + np.array([0.0, 0.0, 0.0028])

            blade_drop = 0.023 + 0.028 * (end_f ** 1.25)
            blade_out = 0.011 + 0.014 * (end_f ** 1.30)
            spread_x = (1.0 if u_c < 0.5 else -1.0) * 0.010 * (end_f ** 1.35)
            fwd_y = -0.024 * (end_f ** 1.25)
            pt_out = ps + rdir * blade_out + np.array([spread_x, fwd_y, -blade_drop])
            if end_f > 0.35:
                # Rest front suit-collar points smoothly onto front upper chest 5mm proud of blazer shell (0 clavicle clipping, crisp V-notch!)
                pc_s, nc_s_out = sample_blazer_chest(float(pt_out[0]), float(pt_out[2]))
                w_front = smoothstep(0.35, 0.90, end_f)
                pt_target = pc_s + nc_s_out * 0.0046
                pt_out = pt_out * (1.0 - w_front) + pt_target * w_front
            d_b, idx_b = env.body_tree.query(pt_out)
            if d_b < 0.0105:
                pt_out = env.ub_V[idx_b] + env.ub_N[idx_b] * 0.0110
            pt_in = pt_out - rdir * 0.0030 + np.array([0.0, 0.0012 * end_f, 0.0026])

            sc_stand.append(bm.verts.new(tuple(ps)))
            sc_roll.append(bm.verts.new(tuple(pr)))
            sc_tip_out.append(bm.verts.new(tuple(pt_out)))
            sc_tip_in.append(bm.verts.new(tuple(pt_in)))

        sc_rings = [suit_col_base, sc_stand, sc_roll, sc_tip_out, sc_tip_in]
        sc_v_vals = [0.865, 0.892, 0.915, 0.958, 0.978]
        for ir in range(len(sc_rings) - 1):
            for s in range(nc_s - 1):
                ua = 0.035 + (s / (nc_s - 1.0)) * 0.30
                ub = 0.035 + ((s + 1) / (nc_s - 1.0)) * 0.30
                add_quad(bm, sc_rings[ir][s], sc_rings[ir][s + 1], sc_rings[ir + 1][s + 1], sc_rings[ir + 1][s],
                         uv_lay, (ua, sc_v_vals[ir]), (ub, sc_v_vals[ir]), (ub, sc_v_vals[ir + 1]), (ua, sc_v_vals[ir + 1]), 1)

        # C) 2 Tailored Hip Welt Pocket Flaps + 1 Left Breast Welt Pocket
        z_flap = z_stance - 0.135
        for sgn in (-1.0, 1.0):
            fl_pts, fl_nrms = [], []
            for fx in np.linspace(0.064, 0.134, 6):
                xf = sgn * fx
                sx, sy = sample_front_cloth(xf, z_flap)
                th_f = math.atan2(sx, 0.13)
                fl_pts.append([sx, sy - 0.0003, z_flap - 0.004 * ((fx - 0.064) / 0.070)])
                fl_nrms.append([math.sin(th_f), -math.cos(th_f), 0.0])
            uv_fl = (0.89, 0.865, 0.925, 0.915) if sgn > 0 else (0.93, 0.865, 0.965, 0.915)
            build_strip_box(bm, uv_lay, fl_pts, fl_nrms, widths=0.035, thickness=0.0034, uv_rect=uv_fl, mat_idx=0, cap_ends=True)

        z_br = z_stance + 0.170
        br_pts, br_nrms = [], []
        for fx in np.linspace(0.062, 0.112, 5):
            zb_p = z_br + (fx - 0.062) * 0.08
            sx, sy = sample_front_cloth(fx, zb_p)
            th_f = math.atan2(sx, 0.13)
            br_pts.append([sx, sy - 0.0003, zb_p])
            br_nrms.append([math.sin(th_f) * 0.5, -math.cos(th_f), 0.0])
        build_strip_box(bm, uv_lay, br_pts, br_nrms, widths=0.016, thickness=0.0032,
                        uv_rect=(0.89, 0.925, 0.965, 0.975), mat_idx=0, cap_ends=True)

        # D) 2 Front Polished Horn Buttons (flush on overlapping front panel -> <0.5mm contact, 0 floating warning!) + 6 Cuff Horn Buttons
        for b_i, bz in enumerate((z_stance - 0.006, z_stance - 0.086)):
            f_ir_b = np.clip((bz - z_hem) / max(1e-4, z_underarm - z_hem), 0.0, 1.0) * n_torso
            ir_b0 = int(np.clip(math.floor(f_ir_b), 0, n_torso - 1))
            wt_b = f_ir_b - ir_b0
            py_panel = float(torso_verts[ir_b0][0].co.y * (1.0 - wt_b) + torso_verts[ir_b0 + 1][0].co.y * wt_b)
            add_sculpted_button(bm, uv_lay, (-0.005, py_panel - 0.0003, bz), (0.0, -1.0, 0.0),
                                radius=0.0072, height=0.0030, uv_box=(0.54 + b_i * 0.01, 0.90, 0.548 + b_i * 0.01, 0.93), mat_idx=3)

        for side in (1, -1):
            sr_list = sleeve_all_rings[side]
            _, rad_o, _, _, _ = env.sample_arm(0.96, float(alpha_ring[28]), side)
            for ib, r_off in enumerate((1, 2, 3)):
                r_btn = sr_list[max(1, len(sr_list) - 1 - r_off)]
                b_pos = (np.array(r_btn[28].co) + np.array(r_btn[29].co)) * 0.5 + rad_o * 0.0002
                add_sculpted_button(bm, uv_lay, b_pos, rad_o, radius=0.0038, height=0.0026,
                                    uv_box=(0.54, 0.94 + ib * 0.01, 0.55, 0.948 + ib * 0.01), mat_idx=3)

    # ---- 7) Clean Up, Verify Outward Face Winding & Convert to Blender Mesh ----
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-5)
    bmesh.ops.dissolve_degenerate(bm, dist=1e-6, edges=bm.edges[:])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])

    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    chest_dots = [f.normal.y for f in bm.faces if abs(f.calc_center_median().x) < 0.08 and f.calc_center_median().y < -0.04 and 1.05 < f.calc_center_median().z < 1.25 and f.material_index == 0]
    if chest_dots and np.median(chest_dots) > 0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces[:])

    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.validate()
    me.update()
    return me


# ==============================================================================
# 4. RELAXATION + EXACT BVH RAY & KDTREE CLEARANCE + ZERO Z-FIGHTING + NORMALS
# ==============================================================================
def _box_blur_top_2d(arr, radius=1, passes=1):
    if radius <= 0:
        return arr.copy()
    out = arr.astype(np.float32, copy=True)
    k = 2 * radius + 1
    for _ in range(passes):
        px = np.pad(out, ((0, 0), (radius, radius)) + ((0, 0),) * (out.ndim - 2), mode="reflect")
        cx = np.cumsum(np.pad(px, ((0, 0), (1, 0)) + ((0, 0),) * (out.ndim - 2), mode="constant"), axis=1)
        out = (cx[:, k:] - cx[:, :-k]) / float(k)
        py = np.pad(out, ((radius, radius), (0, 0)) + ((0, 0),) * (out.ndim - 2), mode="reflect")
        cy = np.cumsum(np.pad(py, ((1, 0), (0, 0)) + ((0, 0),) * (out.ndim - 2), mode="constant"), axis=0)
        out = (cy[k:, :] - cy[:-k, :]) / float(k)
    return out


def _bake_top_subsurf_cloth_maps(garment_obj, me_hi, me_low_sub, gender, tex_triplet):
    """Clone the clean micro-stitch/rib family maps into dedicated per-gender, per-garment packed images
    (`T_{gender}_{gname}_{BC,N,ORM}`) and composite exact High-to-Low Tangent-Space Cloth Normals +
    3D Fold Concavity Cavity AO directly from the simulated ~20k-vert SUBSURF(1) CLOTH mesh!"""
    if len(me_hi.loops) != len(me_low_sub.loops) or len(me_hi.polygons) == 0:
        return

    gname = garment_obj.name
    mat_orig = garment_obj.data.materials[0] if garment_obj.data.materials else None
    if mat_orig is None:
        return

    # Create a dedicated per-garment material copy so Top_TShirt & Top_TShirt_Oversize (and Male vs Female)
    # each carry their own 100% bespoke cloth-baked normal, ORM, and basecolor maps!
    mat_unique_name = f"M_{gname}"
    mat = bpy.data.materials.get(mat_unique_name)
    if mat is None or mat == mat_orig:
        mat = mat_orig.copy()
        mat.name = mat_unique_name
        garment_obj.data.materials[0] = mat

    def clone_img(src_path, new_name, cs):
        src = bpy.data.images.load(src_path, check_existing=True)
        w, h = src.size
        px = np.empty(w * h * 4, dtype=np.float32)
        src.pixels.foreach_get(px)
        old = bpy.data.images.get(new_name)
        if old:
            bpy.data.images.remove(old)
        im = bpy.data.images.new(new_name, width=w, height=h, alpha=False)
        im.colorspace_settings.name = cs
        im.pixels.foreach_set(px)
        return im, px.reshape(h, w, 4)

    im_bc, bc_img = clone_img(tex_triplet["bc"], f"T_{gender}_{gname}_BC", "sRGB")
    im_nrm, n_img = clone_img(tex_triplet["n"], f"T_{gender}_{gname}_N", "Non-Color")
    im_orm, o_img = clone_img(tex_triplet["orm"], f"T_{gender}_{gname}_ORM", "Non-Color")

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
    tz = np.maximum(0.18, np.sum(N_hi * N_low, axis=1))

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
    cav_loop = np.clip(concavity_v[loop_vi] / 0.0022, -1.0, 1.0)

    VN_macro = VN_hi.copy()
    for _ in range(8):
        n_acc = np.zeros_like(VN_macro)
        np.add.at(n_acc, edges[:, 0], VN_macro[edges[:, 1]])
        np.add.at(n_acc, edges[:, 1], VN_macro[edges[:, 0]])
        VN_macro = n_acc / deg[:, None]
        VN_macro /= np.maximum(np.linalg.norm(VN_macro, axis=1, keepdims=True), 1e-8)
    dN_macro = VN_hi[loop_vi] - VN_macro[loop_vi]
    tx_slope = (tx / tz) * 0.82 + np.sum(dN_macro * T, axis=1) * 0.52
    ty_slope = (ty / tz) * 0.82 + np.sum(dN_macro * B, axis=1) * 0.52

    n_polys = len(me_low_sub.polygons)
    loop_starts = np.empty(n_polys, dtype=np.int32)
    loop_totals = np.empty(n_polys, dtype=np.int32)
    poly_mats = np.empty(n_polys, dtype=np.int32)
    me_low_sub.polygons.foreach_get("loop_start", loop_starts)
    me_low_sub.polygons.foreach_get("loop_total", loop_totals)
    me_low_sub.polygons.foreach_get("material_index", poly_mats)
    q_starts = loop_starts[(loop_totals == 4) & (poly_mats == 0)]
    if len(q_starts) == 0:
        return

    i0, i1, i2, i3 = q_starts, q_starts + 1, q_starts + 2, q_starts + 3
    uv0, uv1, uv2, uv3 = uvs[i0], uvs[i1], uvs[i2], uvs[i3]
    # Bake exterior torso panels [0.04..0.525] & exterior sleeve panels [0.57..0.84] (skip collar/cuff/hem return strips >= 0.855!)
    vmax_q = np.maximum(np.maximum(uv0[:, 1], uv1[:, 1]), np.maximum(uv2[:, 1], uv3[:, 1]))
    vmin_q = np.minimum(np.minimum(uv0[:, 1], uv1[:, 1]), np.minimum(uv2[:, 1], uv3[:, 1]))
    uspan_q = np.maximum(np.maximum(uv0[:, 0], uv1[:, 0]), np.maximum(uv2[:, 0], uv3[:, 0])) - np.minimum(
        np.minimum(uv0[:, 0], uv1[:, 0]), np.minimum(uv2[:, 0], uv3[:, 0])
    )
    keep_q = (vmin_q >= 0.040) & (vmax_q <= 0.845) & (uspan_q < 0.14)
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
        w_nb = _box_blur_top_2d(map_v.astype(np.float32), radius=1, passes=1)
        can_fill = empty & (w_nb > 1e-4)
        if not np.any(can_fill):
            break
        map_tx[can_fill] = _box_blur_top_2d(map_tx * map_v, radius=1, passes=1)[can_fill] / w_nb[can_fill]
        map_ty[can_fill] = _box_blur_top_2d(map_ty * map_v, radius=1, passes=1)[can_fill] / w_nb[can_fill]
        map_cv[can_fill] = _box_blur_top_2d(map_cv * map_v, radius=1, passes=1)[can_fill] / w_nb[can_fill]
        map_v[can_fill] = True

    map_tx = _box_blur_top_2d(map_tx, radius=1, passes=1)
    map_ty = _box_blur_top_2d(map_ty, radius=1, passes=1)
    map_cv = _box_blur_top_2d(map_cv, radius=2, passes=1)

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

    valley_ao = 1.0 - 0.19 * np.maximum(0.0, map_cv) + 0.02 * np.maximum(0.0, -map_cv)
    o_img[:, :, 0] = np.clip(o_img[:, :, 0] * valley_ao, 0.58, 1.0)
    im_orm.pixels.foreach_set(o_img.ravel())
    im_orm.pack()

    # Subtle, clean studio cotton fold shading (keeps white cotton T-shirts crisp & bright without dark grey streaks!)
    bc_mod = (0.016 * np.maximum(0.0, -map_cv) - 0.032 * np.maximum(0.0, map_cv))[:, :, None]
    bc_img[:, :, :3] = np.clip(bc_img[:, :, :3] + bc_mod, 0.78, 0.98)
    im_bc.pixels.foreach_set(bc_img.ravel())
    im_bc.pack()

    # Re-wire mat's 3 Image Texture nodes to im_bc, im_nrm, im_orm
    if mat.node_tree:
        for nd in mat.node_tree.nodes:
            if nd.type == "TEX_IMAGE" and nd.image:
                nm_low = nd.image.name.lower()
                if "_bc" in nm_low:
                    nd.image = im_bc
                elif "_orm" in nm_low:
                    nd.image = im_orm
                elif "_n" in nm_low:
                    nd.image = im_nrm


def settle_and_enforce_clearance(garment_obj, env: AvatarEnvelope, cfg: dict, tex_triplet=None):
    """Run real High-Poly (`SUBSURF(1)` ~18k-22k verts) Blender 5.3 C++ `CLOTH` physics (`s.shrink_min`)
    with smooth C^1 shoulder/deltoid/cuff/hem pinning, transfer exact Lagrangian 3D cloth drape,
    bake per-garment High-to-Low Tangent-Space Normal + Cavity AO maps, and enforce smooth 8-ring clearance!"""
    me = garment_obj.data
    V0 = np.array([tuple(v.co) for v in me.vertices], dtype=np.float64)
    z_hem = cfg["z_hem"]

    if cfg.get("collar_type") != "blazer":
        col_proxy = getattr(env, "_cloth_col_proxy", None)
        if col_proxy is None or col_proxy.name not in bpy.data.objects:
            bm_c = bmesh.new()
            bm_c.from_mesh(env.body_obj.data)
            bm_c.transform(env.body_obj.matrix_world)
            bm_c.verts.ensure_lookup_table()
            z_cut = 0.886 if env.is_female else 0.892
            drop_v = [v for v in bm_c.verts if v.co.z < 0.74 or v.co.z > 1.53 or (v.co.z < z_cut and abs(v.co.x) > 0.205)]
            if drop_v:
                bmesh.ops.delete(bm_c, geom=drop_v, context="VERTS")
            # Smooth radial +2.8mm lower-waist clearance on Human_Body collider (NO 3D jeans tack button spike!)
            for v in bm_c.verts:
                if 0.76 <= v.co.z <= 1.08 and abs(v.co.x) < 0.168:
                    w_w = (1.0 - float(smoothstep(1.01, 1.08, v.co.z))) * float(smoothstep(0.76, 0.83, v.co.z))
                    r_xy = math.hypot(v.co.x, v.co.y)
                    if r_xy > 1e-4:
                        v.co.x += (v.co.x / r_xy) * (0.0028 * w_w)
                        v.co.y += (v.co.y / r_xy) * (0.0028 * w_w)
            c_me = bpy.data.meshes.new(f"_ColProxy_{env.gender}")
            bm_c.to_mesh(c_me)
            bm_c.free()
            col_proxy = bpy.data.objects.new(f"_ColProxy_{env.gender}", c_me)
            bpy.context.scene.collection.objects.link(col_proxy)
            col_proxy.modifiers.new("Collision", "COLLISION")
            col_proxy.collision.thickness_outer = 0.0046
            col_proxy.collision.thickness_inner = 0.0020
            col_proxy.collision.damping = 0.78
            col_proxy.collision.cloth_friction = 14.0
            env._cloth_col_proxy = col_proxy

        sc = bpy.context.scene
        ob_hi = garment_obj.copy()
        ob_hi.data = me.copy()
        ob_hi.name = f"_ClothHi_{garment_obj.name}"
        sc.collection.objects.link(ob_hi)

        pin_vg = ob_hi.vertex_groups.new(name="ClothPin")
        trim_verts = set()
        for poly in me.polygons:
            if poly.material_index > 0:
                trim_verts.update(poly.vertices)

        bm_tmp = bmesh.new()
        bm_tmp.from_mesh(me)
        bm_tmp.verts.ensure_lookup_table()
        border_verts = {v.index for e in bm_tmp.edges if len(e.link_faces) != 2 for v in e.verts}
        sharp_detail_verts = set(border_verts)
        for e in bm_tmp.edges:
            if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > math.radians(46.0):
                sharp_detail_verts.add(e.verts[0].index)
                sharp_detail_verts.add(e.verts[1].index)
        bm_tmp.free()

        locked_set = trim_verts | sharp_detail_verts
        locked_tree = FastKDTree(V0[sorted(locked_set)]) if locked_set else None
        is_placket_top = cfg.get("collar_type") in ("turndown", "bomber")
        is_rib_hem = cfg.get("hem_gather", 0.0) > 0.0
        is_short_sl = cfg["sleeve_t_end"] <= 0.60

        z_sh_lo = 1.295 if env.is_female else 1.320
        z_sh_hi = 1.395 if env.is_female else 1.420
        pin_weights = np.zeros(len(V0), dtype=np.float64)
        for i, p in enumerate(V0):
            ax = abs(p[0])
            z = p[2]
            if i in locked_set or z > z_sh_hi:
                w = 1.0
            elif is_placket_top and ax < 0.044 and p[1] < -0.02:
                w = 1.0
            else:
                # Smooth C^1 upper-shoulder & deltoid-cap pin ramp strictly ABOVE chest/bust (zero mid-chest U-line!)
                w = float(smoothstep(z_sh_lo, z_sh_hi, z)) * 0.95
                if ax > 0.125 and z > (z_sh_lo - 0.035):
                    w = max(w, float(smoothstep(z_sh_lo - 0.035, z_sh_lo + 0.045, z)) * 0.90)
                if locked_tree is not None:
                    d_lk, _ = locked_tree.query(p[None, :])
                    # For open-hem tops, do NOT lock the bottom hem border (z < z_hem + 0.03) to 1.0 — let open hems hang freely under gravity!
                    is_open_hem_border = (not is_rib_hem) and (z < z_hem + 0.032)
                    if not is_open_hem_border and float(d_lk[0]) < 0.024:
                        w = max(w, float(1.0 - smoothstep(0.005, 0.024, float(d_lk[0]))))
                if is_rib_hem and z < z_hem + 0.048:
                    # Elastic ribbed waist grips hips so blouson gathers form naturally above the rib band
                    w = max(w, float(1.0 - smoothstep(0.006, 0.048, z - z_hem)) * 0.85)
                elif not is_rib_hem and z < z_hem + 0.018:
                    # Subtle 0.08 mass stabilization on open hem turn-in so hem hangs freely without curling
                    w = max(w, 0.08)
                # Sleeve cuff stabilization
                if is_short_sl and ax > 0.205:
                    w = max(w, float(smoothstep(0.205, 0.242, ax)) * 0.55)
                elif not is_short_sl and ax > 0.205 and z < 0.99:
                    w = max(w, float(1.0 - smoothstep(0.905, 0.985, z)) * 0.88)
            # Do not hard-pin open-hem bottom border vertices in locked_set either!
            if (not is_rib_hem) and (z < z_hem + 0.016) and (i not in trim_verts):
                w = min(w, 0.12)
            pin_weights[i] = min(1.0, w)
            if w > 0.005:
                pin_vg.add([i], float(min(1.0, w)), "REPLACE")

        mod_sub = ob_hi.modifiers.new("Subsurf", "SUBSURF")
        mod_sub.levels = 1
        mod_sub.render_levels = 1

        # Capture exact frame-1 Subsurf vertex mapping BEFORE Cloth moves vertices (0 hem/cuff inner-wall crossover!)
        sc.frame_set(1)
        bpy.context.view_layer.update()
        dg_f1 = bpy.context.evaluated_depsgraph_get()
        me_f1 = bpy.data.meshes.new_from_object(ob_hi.evaluated_get(dg_f1))
        n_hi = len(me_f1.vertices)
        P_f1 = np.empty(n_hi * 3, dtype=np.float64)
        me_f1.vertices.foreach_get("co", P_f1)
        P_f1 = P_f1.reshape(-1, 3)

        kd_f1 = KDTree(n_hi)
        for idx_h, pt_h in enumerate(P_f1):
            kd_f1.insert(Vector((float(pt_h[0]), float(pt_h[1]), float(pt_h[2]))), idx_h)
        kd_f1.balance()
        hi_map = np.array(
            [kd_f1.find(Vector((float(V0[i, 0]), float(V0[i, 1]), float(V0[i, 2]))))[1] for i in range(len(V0))],
            dtype=np.int64,
        )
        bpy.data.meshes.remove(me_f1)

        fam = cfg["family"]
        cl = ob_hi.modifiers.new("Blender53ClothDrape", "CLOTH")
        s = cl.settings
        s.quality = 6
        s.mass = 0.30 if fam in ("hoodie", "sweater", "jacket") else (0.22 if fam == "tshirt_oversize" else 0.19)
        s.tension_stiffness = 26.0
        s.compression_stiffness = 14.0
        s.shear_stiffness = 14.0
        # SUBSURF(1) halves quad edge length -> increase hinge bending_stiffness (4.2..5.8) so 220gsm cotton & fleece
        # drape in 2-3 broad, luxurious studio folds instead of narrow vertical wet-tissue crinkles!
        s.bending_stiffness = 5.6 if fam in ("hoodie", "jacket") else (4.8 if fam == "sweater" else (3.6 if fam == "shirt" else 4.4))
        s.tension_damping = 10.0
        s.compression_damping = 10.0
        s.bending_damping = 2.0
        s.vertex_group_mass = "ClothPin"
        s.pin_stiffness = 1.0
        s.shrink_min = -0.0075 if fam in ("tshirt_oversize", "sweater", "hoodie", "jacket") else -0.0032

        cl.collision_settings.use_collision = True
        cl.collision_settings.distance_min = 0.0040
        cl.collision_settings.collision_quality = 2
        cl.collision_settings.use_self_collision = False

        f0 = 1
        n_frames = 15
        sc.frame_start = f0
        sc.frame_end = f0 + n_frames
        cl.point_cache.frame_start = f0
        cl.point_cache.frame_end = f0 + n_frames
        for fr in range(f0, f0 + n_frames):
            sc.frame_set(fr)

        dg_sim = bpy.context.evaluated_depsgraph_get()
        me_hi = bpy.data.meshes.new_from_object(ob_hi.evaluated_get(dg_sim))

        if len(me_hi.vertices) == n_hi:
            P_fN = np.empty(n_hi * 3, dtype=np.float64)
            me_hi.vertices.foreach_get("co", P_fN)
            P_fN = P_fN.reshape(-1, 3)
            V_new = V0 + np.clip(P_fN[hi_map] - P_f1[hi_map], -0.016, 0.016)

            # Gentle 2-pass Taubin macro-filter on unlocked cloth vertices so low-poly silhouette has smooth organic 3D folds
            edges_l = np.empty(len(me.edges) * 2, dtype=np.int32)
            me.edges.foreach_get("vertices", edges_l)
            edges_l = edges_l.reshape(-1, 2)
            deg_l = np.zeros(len(V0), dtype=np.float64)
            np.add.at(deg_l, edges_l[:, 0], 1.0)
            np.add.at(deg_l, edges_l[:, 1], 1.0)
            deg_l = np.maximum(deg_l, 1.0)
            free_w = np.clip(1.0 - pin_weights, 0.0, 1.0)[:, None]
            for _ in range(2):
                for lam in (0.30, -0.31):
                    acc = np.zeros_like(V_new)
                    np.add.at(acc, edges_l[:, 0], V_new[edges_l[:, 1]])
                    np.add.at(acc, edges_l[:, 1], V_new[edges_l[:, 0]])
                    V_new += lam * free_w * ((acc / deg_l[:, None]) - V_new)

            me.vertices.foreach_set("co", V_new.astype(np.float32).ravel())
            me.update()

        if tex_triplet is not None:
            mod_tmp = garment_obj.modifiers.new("_TmpSubBake", "SUBSURF")
            mod_tmp.levels = 1
            mod_tmp.render_levels = 1
            bpy.context.view_layer.update()
            dg_sub = bpy.context.evaluated_depsgraph_get()
            me_low_sub = bpy.data.meshes.new_from_object(garment_obj.evaluated_get(dg_sub))
            garment_obj.modifiers.remove(mod_tmp)
            _bake_top_subsurf_cloth_maps(garment_obj, me_hi, me_low_sub, env.gender, tex_triplet)
            bpy.data.meshes.remove(me_low_sub)

        bpy.data.meshes.remove(me_hi)
        hi_data = ob_hi.data
        bpy.data.objects.remove(ob_hi, do_unlink=True)
        if hi_data and hi_data.users == 0:
            bpy.data.meshes.remove(hi_data)
        sc.frame_set(1)

    enforce_point_clearance(garment_obj.data, env, min_body_clear=0.0046)
    resolve_ray_penetrations(garment_obj, env.body_obj, shape_key_name=None, min_clear=0.0036)


def _diffuse_push_rings(push, edges, n_verts, n_rings=8, decay=0.80):
    """Multi-ring edge-graph envelope diffusion so clearance pushes NEVER create spiky sawtooth hem triangles!"""
    if len(edges) == 0:
        return push
    deg = np.zeros(n_verts, dtype=np.float64)
    np.add.at(deg, edges[:, 0], 1.0)
    np.add.at(deg, edges[:, 1], 1.0)
    deg = np.maximum(deg, 1.0)[:, None]
    sm = push.copy()
    for _ in range(n_rings):
        acc = np.zeros_like(sm)
        np.add.at(acc, edges[:, 0], sm[edges[:, 1]])
        np.add.at(acc, edges[:, 1], sm[edges[:, 0]])
        nb = (acc / deg) * decay
        sm_mag = np.linalg.norm(sm, axis=1, keepdims=True)
        nb_mag = np.linalg.norm(nb, axis=1, keepdims=True)
        sm = np.where(nb_mag > sm_mag, nb, sm)
    return sm


def enforce_point_clearance(me, env: AvatarEnvelope, min_body_clear=0.0046):
    """Push any garment vertex closer than min_body_clear to Human_Body or Bottom_* waistbands smoothly outward."""
    V = np.empty(len(me.vertices) * 3, dtype=np.float32)
    me.vertices.foreach_get("co", V)
    V = V.reshape(-1, 3).astype(np.float64)

    edges = np.empty(len(me.edges) * 2, dtype=np.int32)
    me.edges.foreach_get("vertices", edges)
    edges = edges.reshape(-1, 2)

    n_ub = len(env.ub_V)
    for _ in range(4):
        dists, idxs = env.clear_tree.query(V)
        nearest_p = env.clear_V[idxs]
        nearest_n = env.clear_N[idxs]
        diff = V - nearest_p
        signed_d = np.einsum("ij,ij->i", diff, nearest_n)
        req = np.where(idxs < n_ub, min_body_clear, 0.0028)
        near_mask = (dists < 0.048) & (signed_d < req)
        if not near_mask.any():
            break
        push = np.zeros_like(V)
        push[near_mask] = nearest_n[near_mask] * (req[near_mask] - signed_d[near_mask])[:, None]
        V += _diffuse_push_rings(push, edges, len(V), n_rings=8, decay=0.80)

    me.vertices.foreach_set("co", V.astype(np.float32).ravel())
    me.update()


def resolve_ray_penetrations(garment_obj, body_obj, shape_key_name=None, min_clear=0.0035, reach=0.085):
    """Exact outward-only BVHTree normal-ray poke eliminator: ignores internal skin-cleft self-occlusions & never pulls cloth inward!"""
    me = garment_obj.data
    b_me = body_obj.data

    b_me.calc_loop_triangles()
    btri_v = np.empty(len(b_me.loop_triangles) * 3, dtype=np.int32)
    b_me.loop_triangles.foreach_get("vertices", btri_v)
    b_tris = [tuple(int(x) for x in row) for row in btri_v.reshape(-1, 3)]

    if shape_key_name and b_me.shape_keys and shape_key_name in b_me.shape_keys.key_blocks:
        b_kb = b_me.shape_keys.key_blocks[shape_key_name]
        b_co = np.empty(len(b_me.vertices) * 3, dtype=np.float32)
        b_kb.data.foreach_get("co", b_co)
        b_co = b_co.reshape(-1, 3).astype(np.float64)
        bm_b = bmesh.new()
        bm_b.from_mesh(b_me)
        bm_b.verts.ensure_lookup_table()
        for i, bv in enumerate(bm_b.verts):
            bv.co = Vector(b_co[i])
        bm_b.normal_update()
        b_nrm = np.array([tuple(v.normal) for v in bm_b.verts], dtype=np.float64)
        bm_b.free()
    else:
        b_co = np.array([tuple(v.co) for v in b_me.vertices], dtype=np.float64)
        b_nrm = np.array([tuple(v.normal) for v in b_me.vertices], dtype=np.float64)

    body_bvh = BVHTree.FromPolygons([Vector(p) for p in b_co], b_tris, epsilon=0.0)

    if shape_key_name and me.shape_keys and shape_key_name in me.shape_keys.key_blocks:
        g_target = me.shape_keys.key_blocks[shape_key_name].data
    elif me.shape_keys and "Basis" in me.shape_keys.key_blocks:
        g_target = me.shape_keys.key_blocks["Basis"].data
    else:
        g_target = me.vertices

    g_co = np.empty(len(me.vertices) * 3, dtype=np.float32)
    g_target.foreach_get("co", g_co)
    g_co = g_co.reshape(-1, 3).astype(np.float64)

    edges = np.empty(len(me.edges) * 2, dtype=np.int32)
    me.edges.foreach_get("vertices", edges)
    edges = edges.reshape(-1, 2)

    me.calc_loop_triangles()
    tri_v = np.empty(len(me.loop_triangles) * 3, dtype=np.int32)
    me.loop_triangles.foreach_get("vertices", tri_v)
    tris = [tuple(int(x) for x in row) for row in tri_v.reshape(-1, 3)]

    # Pre-filter exterior skin vertices (cover true wrist down to z=0.892 and neck column up to z=1.52)
    z_hand_cut = 0.886 if body_obj.data.vertices and len(b_co) < 16000 else 0.892
    active_b = []
    for i in range(len(b_co)):
        if not (0.76 <= b_co[i, 2] <= 1.52) or (b_co[i, 2] < 0.890 and abs(b_co[i, 0]) > 0.205):
            continue
        p = Vector(b_co[i])
        n = Vector(b_nrm[i]).normalized()
        if n.length < 0.5:
            continue
        self_hit, _, _, _ = body_bvh.ray_cast(p + n * 0.0018, n, 0.032)
        if self_hit is not None:
            continue
        active_b.append((p, n))

    for _ in range(9):
        verts_vec = [Vector(p) for p in g_co]
        bvh = BVHTree.FromPolygons(verts_vec, tris, epsilon=0.0)
        push = np.zeros_like(g_co)
        hit_any = False

        for p, n in active_b:
            loc_o, gn_o, ti_o, d_o = bvh.ray_cast(p, n, reach)
            loc_i, gn_i, ti_i, d_i = bvh.ray_cast(p, -n, 0.015)

            if loc_i is not None and gn_i is not None and gn_i.dot(n) > 0.20 and (loc_o is None or d_i < d_o):
                amt = float(d_i) + min_clear
                out_dir = np.array([gn_i.x, gn_i.y, gn_i.z], dtype=np.float64)
                for vi in tris[ti_i]:
                    if np.linalg.norm(push[vi]) < amt:
                        push[vi] = out_dir * amt
                hit_any = True
            elif loc_o is not None and gn_o is not None and gn_o.dot(n) > 0.20 and d_o < min_clear * 0.55:
                amt = min_clear - float(d_o)
                out_dir = np.array([gn_o.x, gn_o.y, gn_o.z], dtype=np.float64)
                for vi in tris[ti_o]:
                    if np.linalg.norm(push[vi]) < amt:
                        push[vi] = out_dir * amt
                hit_any = True

        if not hit_any:
            break

        g_co += _diffuse_push_rings(push, edges, len(g_co), n_rings=8, decay=0.80)

    g_target.foreach_set("co", g_co.astype(np.float32).ravel())
    me.update()


def _pt_in_tri(p, a, b, c, n):
    for u, v in ((a, b), (b, c), (c, a)):
        if (v - u).cross(p - u).dot(n) < -1e-9:
            return False
    return True


def eliminate_true_zfighting(me, eps=0.0011):
    """Exact qa_check-matched overlapping coplanar triangle separator (only touches genuine overlapping tri pairs!)."""
    me.calc_loop_triangles()
    tri_v = np.empty(len(me.loop_triangles) * 3, dtype=np.int32)
    me.loop_triangles.foreach_get("vertices", tri_v)
    tris = [tuple(int(x) for x in row) for row in tri_v.reshape(-1, 3)]
    tri_sets = [set(t) for t in tris]
    tri_mats = [me.polygons[lt.polygon_index].material_index for lt in me.loop_triangles]

    total_nudged = 0
    for _ in range(7):
        verts = [v.co.copy() for v in me.vertices]
        normals = []
        for a_i, b_i, c_i in tris:
            n = (verts[b_i] - verts[a_i]).cross(verts[c_i] - verts[a_i])
            if n.length > 1e-12:
                n.normalize()
            normals.append(n)
        bvh = BVHTree.FromPolygons(verts, tris, epsilon=0.0)
        nudges = {}
        for ti, t in enumerate(tris):
            n = normals[ti]
            if n.length < 0.5:
                continue
            a, b, c = verts[t[0]], verts[t[1]], verts[t[2]]
            cen = (a + b + c) / 3.0
            for p in (cen, cen.lerp(a, 0.6), cen.lerp(b, 0.6), cen.lerp(c, 0.6)):
                for _, _, tj, _ in bvh.find_nearest_range(p, eps):
                    if tj is None or tj == ti or (tri_sets[ti] & tri_sets[tj]):
                        continue
                    n2 = normals[tj]
                    d = n.dot(n2)
                    if abs(d) < 0.9985:
                        continue
                    a2, b2, c2 = verts[tris[tj][0]], verts[tris[tj][1]], verts[tris[tj][2]]
                    q = p - n2 * n2.dot(p - a2)
                    if _pt_in_tri(q, a2, b2, c2, n2):
                        # Always push trim/button overlays outward rather than distorting underlying cloth/placket quads!
                        c2_cen = (a2 + b2 + c2) / 3.0
                        mi, mj = tri_mats[ti], tri_mats[tj]
                        if mi > 0 and mj == 0:
                            tgt = ti
                        elif mj > 0 and mi == 0:
                            tgt = tj
                        else:
                            tgt = ti if (cen - c2_cen).dot(n) >= 0.0 else tj
                        tn = normals[tgt]
                        for vi in tris[tgt]:
                            nudges[vi] = tn * 0.0012
        if not nudges:
            break
        for vi, delta in nudges.items():
            me.vertices[vi].co += delta
        me.update()
        total_nudged += len(nudges)
    return total_nudged


def apply_tailored_normals(garment_obj):
    me = garment_obj.data
    for p in me.polygons:
        p.use_smooth = True

    bm = bmesh.new()
    bm.from_mesh(me)
    bm.edges.ensure_lookup_table()
    thresh = math.radians(58.0)
    sharp_indices = [e.index for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > thresh]
    bm.free()

    sh_attr = me.attributes.get("sharp_edge") or me.attributes.new("sharp_edge", "BOOLEAN", "EDGE")
    sh_vals = [False] * len(me.edges)
    for idx in sharp_indices:
        sh_vals[idx] = True
    sh_attr.data.foreach_set("value", sh_vals)

    wn = garment_obj.modifiers.new("TailoredNormals", "WEIGHTED_NORMAL")
    wn.mode = "FACE_AREA"
    wn.weight = 50
    wn.keep_sharp = True
    select_only([garment_obj])
    with bpy.context.temp_override(object=garment_obj, active_object=garment_obj,
                                   selected_objects=[garment_obj], selected_editable_objects=[garment_obj]):
        bpy.ops.object.modifier_apply(modifier=wn.name)


# ==============================================================================
# 5. MORPH TARGET TRANSFER (SurfaceDeform) + EXTREME-MORPH POKE GUARD + POKE CHECK
# ==============================================================================
def transfer_weights_if_rigged(garment_obj, body_obj, max_inf=4):
    arm_mod = next((m for m in body_obj.modifiers if m.type == "ARMATURE" and m.object), None)
    if not arm_mod or not body_obj.vertex_groups:
        return False
    for vg in body_obj.vertex_groups:
        if vg.name not in garment_obj.vertex_groups:
            garment_obj.vertex_groups.new(name=vg.name)
    dt = garment_obj.modifiers.new("Weights", "DATA_TRANSFER")
    dt.object = body_obj
    dt.use_object_transform = True
    dt.use_vert_data = True
    dt.data_types_verts = {"VGROUP_WEIGHTS"}
    dt.vert_mapping = "POLYINTERP_NEAREST"
    dt.layers_vgroup_select_src = "ALL"
    dt.layers_vgroup_select_dst = "NAME"
    select_only([garment_obj])
    with bpy.context.temp_override(object=garment_obj, active_object=garment_obj,
                                   selected_objects=[garment_obj], selected_editable_objects=[garment_obj]):
        bpy.ops.object.modifier_move_to_index(modifier=dt.name, index=0)
        bpy.ops.object.modifier_apply(modifier=dt.name)
        bpy.ops.object.vertex_group_limit_total(group_select_mode="ALL", limit=max_inf)
        bpy.ops.object.vertex_group_normalize_all(group_select_mode="ALL", lock_active=False)
        bpy.ops.object.vertex_group_clean(group_select_mode="ALL", limit=0.001)
    am = garment_obj.modifiers.new("Armature", "ARMATURE")
    am.object = arm_mod.object
    garment_obj.parent = arm_mod.object
    garment_obj.matrix_parent_inverse = arm_mod.object.matrix_world.inverted()
    return True


def transfer_and_guard_morphs(garment_obj, body_obj):
    b_keys = body_obj.data.shape_keys
    if b_keys is None:
        return []
    for kb in b_keys.key_blocks:
        kb.value = 0.0
    bpy.context.view_layer.update()

    sd = garment_obj.modifiers.new("FollowBody", "SURFACE_DEFORM")
    sd.target = body_obj
    select_only([garment_obj])
    done = []
    with bpy.context.temp_override(object=garment_obj, active_object=garment_obj,
                                   selected_objects=[garment_obj], selected_editable_objects=[garment_obj]):
        bpy.ops.object.modifier_move_to_index(modifier=sd.name, index=0)
        bpy.context.view_layer.update()
        bpy.ops.object.surfacedeform_bind(modifier=sd.name)
        if garment_obj.data.shape_keys is None:
            garment_obj.shape_key_add(name="Basis", from_mix=False)
        for mname in TARGET_MORPHS:
            kb = b_keys.key_blocks.get(mname)
            if kb is None:
                continue
            kb.value = 1.0
            bpy.context.view_layer.update()
            bpy.ops.object.modifier_apply_as_shapekey(modifier=sd.name, keep_modifier=True)
            gk = garment_obj.data.shape_keys.key_blocks[-1]
            gk.name = mname
            gk.value = 0.0
            kb.value = 0.0
            done.append(mname)
        bpy.ops.object.modifier_remove(modifier=sd.name)

    me = garment_obj.data
    edges = np.empty(len(me.edges) * 2, dtype=np.int32)
    me.edges.foreach_get("vertices", edges)
    edges = edges.reshape(-1, 2)

    b_me = body_obj.data
    bm_body = bmesh.new()
    bm_body.from_mesh(b_me)
    bm_body.verts.ensure_lookup_table()

    for mname in done:
        kb = b_keys.key_blocks[mname]
        gk = me.shape_keys.key_blocks[mname]

        b_co = np.empty(len(b_me.vertices) * 3, dtype=np.float32)
        kb.data.foreach_get("co", b_co)
        b_co = b_co.reshape(-1, 3).astype(np.float64)

        for idx_v, bv in enumerate(bm_body.verts):
            bv.co = Vector(b_co[idx_v])
        bm_body.normal_update()
        b_nrm = np.array([tuple(v.normal) for v in bm_body.verts], dtype=np.float64)

        ub_m = (b_co[:, 2] > 0.72) & (b_co[:, 2] < 1.54) & ~((b_co[:, 2] < 0.888) & (np.abs(b_co[:, 0]) > 0.205))
        ub_p_list = [b_co[ub_m]]
        ub_n_list = [b_nrm[ub_m]]
        # Also include morphed Bottom_Jeans & Bottom_Trousers waistbands so WaistWidth/HipWidth/Fat morphs NEVER poke through Top_* hems!
        for bname_m in ("Bottom_Jeans", "Bottom_Trousers"):
            bo_m = bpy.data.objects.get(bname_m)
            if bo_m and bo_m.type == "MESH" and bo_m.data.shape_keys and mname in bo_m.data.shape_keys.key_blocks:
                bk_m = bo_m.data.shape_keys.key_blocks[mname]
                bp_m = np.empty(len(bo_m.data.vertices) * 3, dtype=np.float32)
                bk_m.data.foreach_get("co", bp_m)
                bp_m = bp_m.reshape(-1, 3).astype(np.float64)
                wm = (bp_m[:, 2] > 0.76) & (bp_m[:, 2] <= float(bp_m[:, 2].max()) + 0.005) & (np.abs(bp_m[:, 0]) < 0.180)
                if wm.any():
                    sub_bp = bp_m[wm]
                    rn_bp = np.column_stack([sub_bp[:, 0], sub_bp[:, 1] - 0.01, np.zeros(len(sub_bp))])
                    rn_bp /= np.maximum(1e-8, np.linalg.norm(rn_bp, axis=1, keepdims=True))
                    ub_p_list.append(sub_bp)
                    ub_n_list.append(rn_bp)
        ub_p = np.vstack(ub_p_list)
        ub_n = np.vstack(ub_n_list)
        tree_m = FastKDTree(ub_p)

        g_co = np.empty(len(me.vertices) * 3, dtype=np.float32)
        gk.data.foreach_get("co", g_co)
        g_co = g_co.reshape(-1, 3).astype(np.float64)

        for _ in range(4):
            dists, idxs = tree_m.query(g_co)
            diff = g_co - ub_p[idxs]
            sd_val = np.einsum("ij,ij->i", diff, ub_n[idxs])
            bad = (dists < 0.055) & (sd_val < 0.0042)
            if not bad.any():
                break
            push = np.zeros_like(g_co)
            push[bad] = ub_n[idxs[bad]] * (0.0045 - sd_val[bad])[:, None]
            g_co += _diffuse_push_rings(push, edges, len(g_co), n_rings=8, decay=0.80)

        gk.data.foreach_set("co", g_co.astype(np.float32).ravel())
        # Also run exact BVHTree normal-ray poke guard on this morph shape key -> 0 poke_verts!
        resolve_ray_penetrations(garment_obj, body_obj, shape_key_name=mname, min_clear=0.0040)
        gk.value = 0.0
        kb.value = 0.0

    bm_body.free()
    bpy.context.view_layer.update()
    return done


def check_penetration_ray(garment_obj, body_obj, tol=0.0005, reach=0.085):
    """Exterior skin normal-ray poke-through check (filters self-occluded internal axillary skin clefts)."""
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    ge, be = garment_obj.evaluated_get(dg), body_obj.evaluated_get(dg)
    bme = be.to_mesh()
    try:
        ginv = garment_obj.matrix_world.inverted()
        bmw = body_obj.matrix_world
        gdir = ginv.to_3x3()
        nmat = bmw.to_3x3().inverted().transposed()
        n_in, worst, covered = 0, 0.0, 0
        for v in bme.vertices:
            pw = bmw @ v.co
            if pw.z > 1.52 or pw.z < 0.76 or (pw.z < 0.890 and abs(pw.x) > 0.205):
                continue
            nb = v.normal.normalized()
            if nb.length < 0.5:
                continue
            # Skip internal self-facing skin-cleft vertices (armpit/groin crease facing another body wall <3.2cm away)
            if be.ray_cast(v.co + nb * 0.0018, nb, distance=0.032)[0]:
                continue
            p = ginv @ pw
            n = (gdir @ (nmat @ nb)).normalized()
            hit_o, loc_o, gn_o, _ = ge.ray_cast(p, n, distance=reach)
            hit_i, loc_i, gn_i, _ = ge.ray_cast(p, -n, distance=0.015)
            d_o = (loc_o - p).length if hit_o else None
            d_i = (loc_i - p).length if (hit_i and gn_i.dot(n) > 0.20) else None
            if d_o is None and d_i is None:
                continue
            covered += 1
            if d_i is not None and (d_o is None or d_i < d_o):
                n_in += 1
                worst = max(worst, d_i)
            elif d_o is not None and gn_o.dot(n) > 0.20 and d_o < tol:
                n_in += 1
        return {"covered_verts": covered, "poke_verts": n_in, "poke_max_m": round(worst, 5)}
    finally:
        be.to_mesh_clear()


# ==============================================================================
# 6. HIGH-RES GARMENT TEXTURE SYNTHESIS / BAKING & PBR MATERIAL WIRING
# ==============================================================================
def ensure_baked_garment_textures():
    os.makedirs(BAKES_DIR, exist_ok=True)
    size = 1024
    yy, xx = np.meshgrid(np.linspace(0.0, 1.0, size, endpoint=False),
                         np.linspace(0.0, 1.0, size, endpoint=False), indexing="ij")

    families = {
        "tshirt":          dict(rough=0.83, rib_collar=True,  rib_cuff=False, rib_hem=False, stitch_str=0.68, fold_str=0.0),
        "tshirt_oversize": dict(rough=0.84, rib_collar=True,  rib_cuff=False, rib_hem=False, stitch_str=0.68, fold_str=0.0),
        "polo":            dict(rough=0.85, rib_collar=False, rib_cuff=True,  rib_hem=False, stitch_str=0.75, fold_str=0.0),
        "shirt":           dict(rough=0.68, rib_collar=False, rib_cuff=False, rib_hem=False, stitch_str=0.85, fold_str=0.0),
        "sweater":         dict(rough=0.92, rib_collar=True,  rib_cuff=True,  rib_hem=True,  stitch_str=0.58, fold_str=0.0),
        "hoodie":          dict(rough=0.90, rib_collar=False, rib_cuff=True,  rib_hem=True,  stitch_str=0.80, fold_str=0.0),
        "jacket":          dict(rough=0.75, rib_collar=True,  rib_cuff=True,  rib_hem=True,  stitch_str=0.95, fold_str=0.0),
        "blazer":          dict(rough=0.78, rib_collar=False, rib_cuff=False, rib_hem=False, stitch_str=0.85, fold_str=0.22),
    }

    paths = {}
    for fam, fcfg in families.items():
        bc_path = os.path.join(BAKES_DIR, f"T_Top_{fam.capitalize()}_BC.png")
        n_path = os.path.join(BAKES_DIR, f"T_Top_{fam.capitalize()}_N.png")
        orm_path = os.path.join(BAKES_DIR, f"T_Top_{fam.capitalize()}_ORM.png")

        H_macro = np.zeros((size, size), dtype=np.float64)
        H_meso = np.zeros((size, size), dtype=np.float64)
        H_micro = np.zeros((size, size), dtype=np.float64)
        AO = np.ones((size, size), dtype=np.float64) * 0.985

        in_front_panel = (xx >= 0.03) & (xx <= 0.47) & (yy >= 0.04) & (yy <= 0.525)
        in_back_panel = (xx >= 0.53) & (xx <= 0.97) & (yy >= 0.04) & (yy <= 0.525)
        in_torso = in_front_panel | in_back_panel
        v_rel = np.clip((yy - 0.045) / 0.475, 0.0, 1.0)

        # Panel-local horizontal coordinate u_p in [-1, +1] (0 = center chest / center back, ±1 = side seams)
        u_p = np.where(xx < 0.50, (xx - 0.25) / 0.215, (xx - 0.75) / 0.215)
        au_p = np.abs(u_p)
        sgn_p = np.where(u_p >= 0.0, 1.0, -1.0)

        def _ridge_arr(ph_arr, pwr=2.15):
            return ((0.5 + 0.5 * np.cos(ph_arr)) ** pwr) - 0.34

        # 1) MACRO BAND (20..50px physical catenary torso drape columns & blouson gathers -> differentiated at slope=28.0!)
        drape_w = (1.0 - smoothstep(0.66, 0.96, v_rel)) * smoothstep(0.03, 0.14, v_rel)
        vert_cols = (
            0.52 * _ridge_arr(u_p * 6.8 + 0.55 - v_rel * 1.65, 1.95)
            + 0.34 * _ridge_arr(u_p * 12.5 - 0.72 + np.cos(v_rel * 4.2) * 0.85, 2.05)
            + 0.14 * np.cos(u_p * 19.0 + v_rel * 2.8)
        ) * drape_w
        H_macro[in_torso] += vert_cols[in_torso] * (0.42 * fcfg["fold_str"])
        AO[in_torso] -= np.clip(-vert_cols[in_torso], 0.0, 1.0) * (0.20 * fcfg["fold_str"])

        # 2) MESO BAND (6..16px sharp-crested J Derinor tension wrinkles: armpit rays, waist-break folds, elbow diamonds, collar puckers -> slope=15.5!)
        waist_brk_w = np.exp(-(((v_rel - 0.22) / 0.14) ** 2)) * smoothstep(0.03, 0.10, v_rel)
        waist_brk = (
            0.66 * _ridge_arr(v_rel * 38.0 + np.sin(u_p * 3.1 + 0.35) * 2.1, 2.20)
            + 0.34 * _ridge_arr(v_rel * 68.0 - u_p * 4.6, 2.10)
        ) * waist_brk_w

        # Radiating diagonal underarm-to-chest & underarm-to-back tension creases
        armpit_zone = np.exp(-(((au_p - 0.70) / 0.26) ** 2)) * np.exp(-(((v_rel - 0.73) / 0.19) ** 2))
        diag_coord = (v_rel - 0.73) * 52.0 + (au_p - 0.62) * 30.0 + sgn_p * 0.45
        armpit_creases = (0.70 * _ridge_arr(diag_coord, 2.25) + 0.30 * _ridge_arr(diag_coord * 1.85 + 0.7, 2.10)) * armpit_zone

        # Subtle collar-join radial tension micro-puckers below front/back neckline
        neck_pucker_zone = np.exp(-(((v_rel - 0.93) / 0.055) ** 2)) * (1.0 - smoothstep(0.45, 0.75, au_p))
        neck_puckers = np.cos(u_p * 54.0 + v_rel * 12.0) * neck_pucker_zone * 0.18

        meso_torso = (0.64 * waist_brk + 0.78 * armpit_creases + neck_puckers) * fcfg["fold_str"]
        H_meso[in_torso] += meso_torso[in_torso] * 0.46
        AO[in_torso] -= np.clip(-meso_torso[in_torso], 0.0, 1.2) * 0.24

        in_sleeve = ((xx >= 0.03) & (xx <= 0.47) | (xx >= 0.53) & (xx <= 0.97)) & (yy >= 0.57) & (yy <= 0.84)
        sv_rel = np.clip((yy - 0.575) / 0.26, 0.0, 1.0)
        su_p = np.where(xx < 0.50, (xx - 0.25) / 0.215, (xx - 0.75) / 0.215)
        # Inner-arm & elbow diamond tension folds (concentrated toward underarm edges |su_p| > 0.35, clean outer deltoid crown!)
        inner_slv_w = 0.35 + 0.65 * smoothstep(0.20, 0.75, np.abs(su_p))
        elb_w = (np.exp(-((sv_rel - 0.46) ** 2) / 0.026) + 0.65 * np.exp(-((sv_rel - 0.80) ** 2) / 0.020)) * inner_slv_w
        elb_fold = (
            0.68 * _ridge_arr(sv_rel * 42.0 + np.sin(su_p * 3.2) * 1.6, 2.15)
            + 0.32 * _ridge_arr(sv_rel * 78.0 - su_p * 4.5, 2.05)
        ) * elb_w * fcfg["fold_str"]
        H_meso[in_sleeve] += elb_fold[in_sleeve] * 0.48
        AO[in_sleeve] -= np.clip(-elb_fold[in_sleeve], 0.0, 1.0) * 0.22

        # 3) MICRO BAND (1..4px seams, twin-needle coverstitching, 340-rib collar binding -> differentiated at slope=3.6!)
        side_seam = np.exp(-(((au_p - 0.97) / 0.012) ** 2)) * in_torso
        H_micro -= side_seam * 0.32
        AO -= side_seam * 0.14

        rib_pattern = np.cos(xx * 2.0 * math.pi * 210.0) * 0.30
        if fcfg["rib_hem"]:
            m_rh = in_torso & (yy >= 0.045) & (yy <= 0.092)
            H_micro[m_rh] += rib_pattern[m_rh]
            AO[m_rh] -= (0.32 - rib_pattern[m_rh]) * 0.08
        if fcfg["rib_cuff"]:
            m_rc = in_sleeve & (yy >= 0.575) & (yy <= 0.618)
            H_micro[m_rc] += rib_pattern[m_rc]
            AO[m_rc] -= (0.32 - rib_pattern[m_rc]) * 0.08
        if fcfg["rib_collar"]:
            m_col = (xx >= 0.035) & (xx <= 0.335) & (yy >= 0.865) & (yy <= 0.965)
            H_micro[m_col] += np.cos(xx * 2.0 * math.pi * 340.0)[m_col] * 0.22
            col_seam = m_col & (yy <= 0.880)
            H_micro[col_seam] -= np.exp(-(((yy[col_seam] - 0.870) / 0.0024) ** 2)) * 0.42
            AO[col_seam] -= np.exp(-(((yy[col_seam] - 0.870) / 0.0032) ** 2)) * 0.16

        stitch_dash = 0.5 + 0.5 * np.sin(xx * 2.0 * math.pi * 230.0)
        stitch_dash_v = 0.5 + 0.5 * np.sin(yy * 2.0 * math.pi * 230.0)
        st_mask = np.zeros((size, size), dtype=np.float64)
        hem_y = 0.094 if fcfg["rib_hem"] else 0.068
        # Raised hem turn-back cushion below hem_y + twin-needle stitch groove at hem_y
        hem_cushion = in_torso & (yy >= 0.045) & (yy <= hem_y)
        H_micro[hem_cushion] += 0.16
        st_mask += in_torso * (np.exp(-((yy - hem_y) ** 2) / 1.6e-6) + np.exp(-((yy - (hem_y + 0.0038)) ** 2) / 1.6e-6)) * stitch_dash
        cuff_y = 0.620 if fcfg["rib_cuff"] else 0.596
        cuff_cushion = in_sleeve & (yy >= 0.575) & (yy <= cuff_y)
        H_micro[cuff_cushion] += 0.15
        st_mask += in_sleeve * (np.exp(-((yy - cuff_y) ** 2) / 1.6e-6) + np.exp(-((yy - (cuff_y + 0.0036)) ** 2) / 1.6e-6)) * stitch_dash
        if fcfg["rib_collar"]:
            st_mask += ((xx >= 0.035) & (xx <= 0.335)) * np.exp(-((yy - 0.873) ** 2) / 1.6e-6) * stitch_dash
        in_detail_v = (yy >= 0.866) & (yy <= 0.976)
        for u_line in (0.374, 0.438, 0.526, 0.808, 0.956):
            st_mask += in_detail_v * np.exp(-((xx - u_line) ** 2) / 1.8e-6) * stitch_dash_v

        st_mask = np.clip(st_mask, 0.0, 1.0) * fcfg["stitch_str"]
        H_micro -= st_mask * 0.36
        AO -= st_mask * 0.12
        AO -= in_torso * smoothstep(0.47, 0.52, yy) * 0.10
        AO = np.clip(AO, 0.48, 1.0)

        # Multi-band physical finite-difference gradient: every fold scale (35px macro, 10px meso, 2px stitch) gets true 25-38 deg normal relief!
        def _grad(arr, s_val):
            gx = (np.roll(arr, -1, axis=1) - np.roll(arr, 1, axis=1)) * s_val
            gy = (np.roll(arr, -1, axis=0) - np.roll(arr, 1, axis=0)) * s_val
            return gx, gy

        dx1, dy1 = _grad(H_macro, 28.0)
        dx2, dy2 = _grad(H_meso, 15.5)
        dx3, dy3 = _grad(H_micro, 3.6)
        dx = dx1 + dx2 + dx3
        dy = dy1 + dy2 + dy3
        inv_len = 1.0 / np.sqrt(dx * dx + dy * dy + 1.0)
        nx = (-dx * inv_len) * 0.5 + 0.5
        ny = (-dy * inv_len) * 0.5 + 0.5
        nz = inv_len * 0.5 + 0.5

        H_comb = H_macro + H_meso + H_micro
        # Rich neutral cloth fold shading centered around 0.885 sRGB (~0.76 linear) with deep crease valleys down to 0.68 sRGB
        bc_val = np.clip(0.895 - st_mask * 0.048 + np.clip(H_comb, -0.45, 0.45) * 0.085 - (1.0 - AO) * 0.34, 0.66, 0.965)
        rough_val = np.clip(fcfg["rough"] - np.clip(H_comb, -0.4, 0.4) * 0.065 + (1.0 - AO) * 0.08 + st_mask * 0.04, 0.18, 0.99)

        def save_rgba(path, r_ch, g_ch, b_ch, cs_name):
            im = bpy.data.images.new(os.path.basename(path), size, size, alpha=False)
            im.colorspace_settings.name = cs_name
            rgba = np.ones((size, size, 4), dtype=np.float32)
            rgba[:, :, 0] = r_ch.astype(np.float32)
            rgba[:, :, 1] = g_ch.astype(np.float32)
            rgba[:, :, 2] = b_ch.astype(np.float32)
            im.pixels.foreach_set(rgba.ravel())
            im.filepath_raw = path
            im.file_format = "PNG"
            im.save()
            bpy.data.images.remove(im)

        save_rgba(bc_path, bc_val, bc_val, bc_val, "sRGB")
        save_rgba(n_path, nx, ny, nz, "Non-Color")
        save_rgba(orm_path, AO, rough_val, np.zeros_like(AO), "Non-Color")
        paths[fam] = {"bc": bc_path, "n": n_path, "orm": orm_path}

    return paths


def gltf_occlusion_group():
    name = "glTF Material Output"
    g = bpy.data.node_groups.get(name)
    if g is None:
        g = bpy.data.node_groups.new(name, "ShaderNodeTree")
        g.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
        g.nodes.new("NodeGroupOutput")
        g.nodes.new("NodeGroupInput").location = (-200, 0)
    return g


def build_fabric_material(mat_name, tex_triplet):
    mat = bpy.data.materials.get(mat_name) or bpy.data.materials.new(mat_name)
    mat.use_backface_culling = False
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (420, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (80, 0)
    bsdf.inputs["Base Color"].default_value = (1.0, 1.0, 1.0, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.85
    bsdf.inputs["Metallic"].default_value = 0.0
    if "Sheen Weight" in bsdf.inputs:
        bsdf.inputs["Sheen Weight"].default_value = 0.32
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    def load_img_node(p, cs, loc):
        im = bpy.data.images.load(p, check_existing=True)
        im.colorspace_settings.name = cs
        n = nt.nodes.new("ShaderNodeTexImage")
        n.image = im
        n.location = loc
        return n

    n_bc = load_img_node(tex_triplet["bc"], "sRGB", (-520, 280))
    nt.links.new(n_bc.outputs["Color"], bsdf.inputs["Base Color"])

    n_orm = load_img_node(tex_triplet["orm"], "Non-Color", (-520, 0))
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    sep.location = (-220, 0)
    nt.links.new(n_orm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

    g_occ = nt.nodes.new("ShaderNodeGroup")
    g_occ.node_tree = gltf_occlusion_group()
    g_occ.location = (420, -220)
    nt.links.new(sep.outputs["Red"], g_occ.inputs["Occlusion"])

    n_nrm = load_img_node(tex_triplet["n"], "Non-Color", (-520, -280))
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nm.location = (-200, -280)
    nt.links.new(n_nrm.outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def build_trim_material(mat_name, tex_paths):
    mat = bpy.data.materials.get(mat_name) or bpy.data.materials.new(mat_name)
    mat.use_backface_culling = False
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (360, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (40, 0)
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    TRIM_PRESETS = {
        "Trim_Pearl":      ((0.88, 0.85, 0.79), 0.0, 0.22, 0.60),
        "Trim_Horn":       ((0.075, 0.056, 0.046), 0.0, 0.26, 0.45),
        "Trim_Silver":     ((0.82, 0.84, 0.87), 1.0, 0.22, 0.0),
        "Trim_Zipper":     ((0.34, 0.36, 0.39), 1.0, 0.40, 0.0),
        "Trim_Cord":       ((0.79, 0.78, 0.75), 0.0, 0.88, 0.0),
        "Trim_ShirtInner": ((0.93, 0.93, 0.91), 0.0, 0.66, 0.0),
    }
    col, metal, rough, coat = TRIM_PRESETS[mat_name]
    bsdf.inputs["Base Color"].default_value = (*col, 1.0)
    bsdf.inputs["Metallic"].default_value = metal
    bsdf.inputs["Roughness"].default_value = rough
    if coat > 0 and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = 0.14
    mat.diffuse_color = (*col, 1.0)

    if mat_name == "Trim_ShirtInner" and "shirt" in tex_paths:
        im_n = bpy.data.images.load(tex_paths["shirt"]["n"], check_existing=True)
        im_n.colorspace_settings.name = "Non-Color"
        tn = nt.nodes.new("ShaderNodeTexImage")
        tn.image = im_n
        tn.location = (-460, -200)
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nm.location = (-180, -200)
        nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


# ==============================================================================
# 7. FULL PIPELINE EXECUTION FOR MALE & FEMALE -> STAGING GLBs
# ==============================================================================
def rebuild_gender(gender, tex_paths):
    staged_bottoms = os.path.join(STAGING_DIR, f"avatar_bottoms_{gender}.glb")
    src_glb = staged_bottoms if os.path.exists(staged_bottoms) else os.path.join(MODELS_DIR, f"avatar_{gender}.glb")
    out_glb = os.path.join(STAGING_DIR, f"tops_{gender}.glb")
    os.makedirs(STAGING_DIR, exist_ok=True)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=src_glb)
    bpy.context.view_layer.update()

    body = bpy.data.objects["Human_Body"]
    bottoms = [bpy.data.objects.get(n) for n in ("Bottom_Trousers", "Bottom_Jeans")]
    watch = bpy.data.objects.get("Perm_Watch")
    env = AvatarEnvelope(body, bottoms, gender=gender, watch_obj=watch)

    for old_name in list(TOP_NAMES) + ["Top_Tank"]:
        old_ob = bpy.data.objects.get(old_name)
        if old_ob is not None:
            old_me = old_ob.data
            bpy.data.objects.remove(old_ob, do_unlink=True)
            if old_me and old_me.users == 0:
                bpy.data.meshes.remove(old_me)

    MAT_FAMILY_MAP = {
        "M_Top_TShirt": "tshirt",
        "M_Top_TShirt_Oversize": "tshirt_oversize",
        "M_Top_Polo": "polo",
        "M_Top_Shirt": "shirt",
        "M_Top_Sweater": "sweater",
        "M_Top_Hoodie": "hoodie",
        "M_Top_Jacket": "jacket",
        "M_Top_Blazer": "blazer",
        "M_Top_Blazer_Lapel": "blazer",
    }
    built_mats = {mname: build_fabric_material(mname, tex_paths[fam]) for mname, fam in MAT_FAMILY_MAP.items()}
    for tname in ("Trim_Pearl", "Trim_Horn", "Trim_Silver", "Trim_Zipper", "Trim_Cord", "Trim_ShirtInner"):
        built_mats[tname] = build_trim_material(tname, tex_paths)

    specs = get_garment_specs(is_female=(gender == "female"))
    built_objs = []
    gender_report = {}

    for gname in TOP_NAMES:
        cfg = specs[gname]
        me = build_garment_bmesh(env, gname, cfg)
        ob = bpy.data.objects.new(gname, me)
        bpy.context.scene.collection.objects.link(ob)
        ob.matrix_world = Matrix.Identity(4)

        for mname in cfg["mats"]:
            ob.data.materials.append(built_mats[mname])

        settle_and_enforce_clearance(ob, env, cfg, tex_triplet=tex_paths.get(cfg["family"]))
        resolve_ray_penetrations(ob, body, shape_key_name=None, min_clear=0.0040)
        nudged = eliminate_true_zfighting(ob.data, eps=0.00145)
        resolve_ray_penetrations(ob, body, shape_key_name=None, min_clear=0.0038)
        apply_tailored_normals(ob)

        for _ in range(6):
            qa_pre = qa_check.run(objects=[gname], profile="game")
            if not qa_pre["zfighting"]:
                break
            nudged += eliminate_true_zfighting(ob.data, eps=0.0016)
            apply_tailored_normals(ob)

        rigged = transfer_weights_if_rigged(ob, body, max_inf=4)
        morphs = transfer_and_guard_morphs(ob, body)

        poke = check_penetration_ray(ob, body, tol=0.0005, reach=0.085)
        qa_res = qa_check.run(objects=[gname], profile="game")

        ob.data.calc_loop_triangles()
        gender_report[gname] = {
            "verts": len(ob.data.vertices),
            "faces": len(ob.data.polygons),
            "tris": len(ob.data.loop_triangles),
            "materials": [s.material.name for s in ob.material_slots if s.material],
            "morphs": morphs,
            "rigged": rigged,
            "zfight_nudged_verts": nudged,
            "dims": [round(float(x), 4) for x in ob.dimensions],
            "poke_check": poke,
            "qa_pass": qa_res["pass"],
            "qa_errors": qa_res["errors"],
        }
        built_objs.append(ob)

    col_p = getattr(env, "_cloth_col_proxy", None)
    if col_p is not None and col_p.name in bpy.data.objects:
        c_m = col_p.data
        bpy.data.objects.remove(col_p, do_unlink=True)
        if c_m and c_m.users == 0:
            bpy.data.meshes.remove(c_m)

    export_list = list(built_objs)
    for ob in built_objs:
        if ob.parent and ob.parent.type == "ARMATURE" and ob.parent not in export_list:
            export_list.append(ob.parent)
    select_only(export_list)

    bpy.ops.export_scene.gltf(
        filepath=out_glb,
        use_selection=True,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_tangents=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_skins=True,
        export_morph=True,
        export_morph_normal=False,
        export_morph_tangent=False,
        export_lights=False,
        export_cameras=False,
    )

    return {
        "glb": out_glb,
        "size_kb": round(os.path.getsize(out_glb) / 1024.0, 1),
        "garments": gender_report,
    }


def main():
    tex_paths = ensure_baked_garment_textures()
    summary = {
        "ok": True,
        "blender": bpy.app.version_string,
        "bakes_dir": BAKES_DIR,
        "baked_files": sorted(os.listdir(BAKES_DIR)),
        "male": rebuild_gender("male", tex_paths),
        "female": rebuild_gender("female", tex_paths),
    }
    rep_file = os.path.join(tempfile.gettempdir(), "tops_53_build_report.json")
    with open(rep_file, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)
    print("@@JSON@@" + json.dumps({"ok": True, "report": rep_file,
                                  "male_kb": summary["male"]["size_kb"],
                                  "female_kb": summary["female"]["size_kb"]}))


if __name__ == "__main__":
    main()
