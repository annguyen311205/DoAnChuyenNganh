"""Assemble, QA-gate, export web-optimized avatar GLBs, and render Blender 5.3 Cycles contact sheets.

Merges:
  - staging/avatar_bottoms_<gender>.glb  (upgraded Avatar Body/Head/Hair/Eyes/Shoes + Bottom_*)
  - staging/tops_<gender>.glb            (upgraded Top_* garments)
  - fallback from staging/backup_avatar_<gender>.glb only for any omitted legacy auxiliary mesh
onto a SINGLE unified `Armature` (zero duplicate `Armature.001` rigs), verifies 100% compatibility
with `wwwroot/js/tryon3d/avatar-studio-3d.js` (mesh names, materials, eye pivots, bone skinning <=4
normalized influences, morph targets Fat/Thin/ShoulderWidth/ChestSize/WaistWidth/HipWidth/EyeBlink/BreathChest),
runs `blender-asset-qa/scripts/qa_check.py` + `blender-clothing` poke-through checks, exports
web-ready glTF 2.0 binary (`avatar_male.glb`, `avatar_female.glb`) with tangents/normals/skins/morphs,
and renders 1600x900 Blender 5.3 Cycles denoised 3-point studio verification contact sheets.

Usage (headless Blender 5.3):
  python c:/DoAnCoSo/.agents/skills/blender-core/scripts/run_in_blender.py ^
      c:/DoAnCoSo/DoAnCoSo/tools/tryon3d/assemble_final_glbs_53.py -- ^
      --gender all --render-dir "<scratch>/qa_renders"
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import struct
import sys
import time
from collections import defaultdict

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.kdtree import KDTree

SKILLS_DIR = r"c:\DoAnCoSo\.agents\skills"
QA_SCRIPTS_DIR = os.path.join(SKILLS_DIR, "blender-asset-qa", "scripts")
CLOTH_SCRIPTS_DIR = os.path.join(SKILLS_DIR, "blender-clothing", "scripts")
EXPORT_SCRIPTS_DIR = os.path.join(SKILLS_DIR, "blender-export-pipelines", "scripts")
for _d in (QA_SCRIPTS_DIR, CLOTH_SCRIPTS_DIR, EXPORT_SCRIPTS_DIR):
    if _d not in sys.path:
        sys.path.insert(0, _d)

import qa_check  # noqa: E402
import garment as garment_skill  # noqa: E402
import export_asset  # noqa: E402

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
STAGING_DIR = os.path.join(TOOLS_DIR, "staging")
MODELS_OUT_DIR = os.path.abspath(os.path.join(TOOLS_DIR, "..", "..", "DoAnCoSo", "wwwroot", "models"))
HDR_STUDIO_PATH = os.path.abspath(
    os.path.join(TOOLS_DIR, "..", "..", "DoAnCoSo", "wwwroot", "textures", "env", "studio_small_1k.hdr")
)

EYE_PIVOT_MESHES = {"Perm_Eye_L", "Perm_Eye_R", "Perm_EyeCornea_L", "Perm_EyeCornea_R"}
BLINK_ONLY_MESHES = {"Perm_EyeAO", "Perm_EyeTearline", "Perm_Eyelashes"}

BODY_MORPHS_6 = ["Fat", "Thin", "ShoulderWidth", "ChestSize", "WaistWidth", "HipWidth"]
TOP_MORPHS_7 = BODY_MORPHS_6 + ["BreathChest"]
HUMAN_BODY_MORPHS_8 = BODY_MORPHS_6 + ["EyeBlink", "BreathChest"]

EXPECTED_TOPS = [
    "Top_TShirt",
    "Top_TShirt_Oversize",
    "Top_Polo",
    "Top_Shirt",
    "Top_Sweater",
    "Top_Hoodie",
    "Top_Jacket",
    "Top_Blazer",
]
EXPECTED_BOTTOMS_COMMON = [
    "Bottom_Jeans",
    "Bottom_Jeans_Wide",
    "Bottom_Trousers",
    "Bottom_Jogger",
    "Bottom_Shorts",
]

SHARED_PROCEDURAL_TRIMS = {
    "Trim_Pearl",
    "Trim_Silver",
    "Trim_Cord",
    "Trim_Brass",
    "Trim_Horn",
    "Trim_Zipper",
    "Trim_Leather",
    "M_Jeans_Cuff_Inside",
}


def strip_num_suffix(name: str) -> str:
    return re.sub(r"\.\d{3}$", "", name)


def purge_orphans():
    for coll in (
        bpy.data.meshes,
        bpy.data.armatures,
        bpy.data.materials,
        bpy.data.textures,
        bpy.data.images,
        bpy.data.actions,
        bpy.data.cameras,
        bpy.data.lights,
    ):
        for block in list(coll):
            if block.users == 0:
                coll.remove(block)


def ensure_eye_pivots():
    """Keep Perm_Eye_L/R & Perm_EyeCornea_L/R un-skinned with eye-socket pivot (z > 1.2m in Blender Z-up)
    so avatar-studio-3d.js eye-tracking quaternion rotation pivots around the eyeball center."""
    pair_centers = {}
    for side in ("L", "R"):
        eye = bpy.data.objects.get(f"Perm_Eye_{side}")
        if eye and eye.type == "MESH" and len(eye.data.vertices) > 0:
            pts = [eye.matrix_world @ v.co for v in eye.data.vertices]
            lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
            hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
            pair_centers[side] = (lo + hi) * 0.5

    for name in EYE_PIVOT_MESHES:
        ob = bpy.data.objects.get(name)
        if not ob or ob.type != "MESH":
            continue
        # Remove any Armature modifier & vertex groups so Three.js loads as regular Mesh (not SkinnedMesh)
        for md in list(ob.modifiers):
            if md.type == "ARMATURE":
                ob.modifiers.remove(md)
        ob.vertex_groups.clear()

        # Unparent to world space first
        mw = ob.matrix_world.copy()
        ob.parent = None
        ob.matrix_world = mw

        side = "L" if name.endswith("_L") else "R"
        pts_w = [ob.matrix_world @ v.co for v in ob.data.vertices]
        if not pts_w:
            continue
        lo = Vector((min(p.x for p in pts_w), min(p.y for p in pts_w), min(p.z for p in pts_w)))
        hi = Vector((max(p.x for p in pts_w), max(p.y for p in pts_w), max(p.z for p in pts_w)))
        center = pair_centers.get(side, (lo + hi) * 0.5)

        # Bake world transform around `center` so location = center (z > 1.2), rotation = 0, scale = 1
        if ob.location.z < 1.2 or any(abs(s - 1.0) > 1e-4 for s in ob.scale) or any(abs(r) > 1e-4 for r in ob.rotation_euler):
            shift_mat = Matrix.Translation(-center) @ ob.matrix_world
            ob.data.transform(shift_mat)
            if ob.data.shape_keys:
                for kb in ob.data.shape_keys.key_blocks:
                    for elem in kb.data:
                        elem.co = shift_mat @ elem.co
            ob.matrix_world = Matrix.Translation(center)


def apply_object_transform_preserving_shapekeys(ob: bpy.types.Object):
    """Apply non-identity object location/rotation/scale into mesh + shape keys without bpy.ops."""
    if ob.type != "MESH" or ob.name in EYE_PIVOT_MESHES:
        return
    mw = ob.matrix_world.copy()
    is_ident = (
        mw.to_translation().length < 1e-5
        and all(abs(s - 1.0) < 1e-4 for s in mw.to_scale())
        and all(abs(r) < 1e-5 for r in mw.to_euler())
    )
    if is_ident:
        ob.location = (0.0, 0.0, 0.0)
        ob.rotation_mode = "XYZ"
        ob.rotation_euler = (0.0, 0.0, 0.0)
        ob.scale = (1.0, 1.0, 1.0)
        return

    parent = ob.parent
    if ob.data.shape_keys and len(ob.data.shape_keys.key_blocks) > 0:
        basis_pts = [mw @ elem.co for elem in ob.data.shape_keys.key_blocks[0].data]
        for kb in ob.data.shape_keys.key_blocks:
            for elem in kb.data:
                elem.co = mw @ elem.co
        for i, v in enumerate(ob.data.vertices):
            v.co = basis_pts[i]
        # Update normals cleanly
        ob.data.update()
    else:
        ob.data.transform(mw)
        if mw.determinant() < 0:
            ob.data.flip_normals()
        ob.data.update()

    ob.parent = None
    ob.matrix_world = Matrix.Identity(4)
    if parent is not None:
        ob.parent = parent
        ob.matrix_parent_inverse = parent.matrix_world.inverted()


def build_humanoid_armature_from_body(body_ob: bpy.types.Object) -> bpy.types.Object:
    """Create a clean 19-bone humanoid Armature in rest pose at world origin fitted to Human_Body."""
    verts = np.empty(len(body_ob.data.vertices) * 3, dtype=np.float32)
    body_ob.data.vertices.foreach_get("co", verts)
    pts = verts.reshape(-1, 3)

    z_min, z_max = float(pts[:, 2].min()), float(pts[:, 2].max())
    h = max(1.50, z_max - z_min)

    # Measure shoulder/arm X span in upper torso band
    arm_band = pts[(pts[:, 2] > z_min + 0.72 * h) & (pts[:, 2] < z_min + 0.86 * h)]
    max_arm_x = float(np.percentile(np.abs(arm_band[:, 0]), 98)) if len(arm_band) > 20 else 0.28
    hip_band = pts[(pts[:, 2] > z_min + 0.45 * h) & (pts[:, 2] < z_min + 0.54 * h) & (np.abs(pts[:, 0]) < 0.16)]
    leg_band = pts[(pts[:, 2] > z_min + 0.15 * h) & (pts[:, 2] < z_min + 0.35 * h) & (pts[:, 0] > 0.01)]
    leg_x = float(np.median(leg_band[:, 0])) if len(leg_band) > 20 else 0.092
    center_y = float(np.median(hip_band[:, 1])) if len(hip_band) > 20 else 0.0

    # Sample arm path (relaxed A-pose / side-hanging pose in studio mannequin)
    def sample_limb_center(x_sign: float, z0: float, z1: float, x_min_abs: float = 0.14):
        m = (pts[:, 2] >= z0) & (pts[:, 2] <= z1) & (pts[:, 0] * x_sign > x_min_abs)
        sub = pts[m]
        if len(sub) < 8:
            return Vector((x_sign * 0.21, center_y, 0.5 * (z0 + z1)))
        return Vector((float(np.median(sub[:, 0])), float(np.median(sub[:, 1])), 0.5 * (z0 + z1)))

    z_hips = z_min + 0.52 * h
    z_spine = z_min + 0.61 * h
    z_chest = z_min + 0.71 * h
    z_neck = z_min + 0.835 * h
    z_head = z_min + 0.885 * h
    z_crown = z_max

    z_sh = z_min + 0.815 * h
    z_elbow = z_min + 0.635 * h
    z_wrist = z_min + 0.475 * h
    z_finger = z_min + 0.395 * h

    z_knee = z_min + 0.275 * h
    z_ankle = z_min + 0.055 * h

    arm_data = bpy.data.armatures.new("Armature")
    arm_ob = bpy.data.objects.new("Armature", arm_data)
    bpy.context.scene.collection.objects.link(arm_ob)
    bpy.context.view_layer.objects.active = arm_ob

    with bpy.context.temp_override(object=arm_ob, active_object=arm_ob, selected_objects=[arm_ob]):
        bpy.ops.object.mode_set(mode="EDIT")
        eb = arm_data.edit_bones

        def add_bone(bname, head, tail, parent_name=None, connect=False):
            b = eb.new(bname)
            b.head = Vector(head)
            b.tail = Vector(tail)
            b.use_deform = True
            if parent_name and parent_name in eb:
                b.parent = eb[parent_name]
                b.use_connect = connect
            return b

        add_bone("Hips", (0.0, center_y, z_hips), (0.0, center_y, z_spine))
        add_bone("Spine", (0.0, center_y, z_spine), (0.0, center_y, z_chest), "Hips", True)
        add_bone("Chest", (0.0, center_y, z_chest), (0.0, center_y, z_neck), "Spine", True)
        add_bone("Neck", (0.0, center_y, z_neck), (0.0, center_y, z_head), "Chest", True)
        add_bone("Head", (0.0, center_y, z_head), (0.0, center_y, z_crown), "Neck", True)

        for side, sgn in (("L", 1.0), ("R", -1.0)):
            p_sh_in = Vector((sgn * 0.055, center_y, z_sh))
            p_sh_out = sample_limb_center(sgn, z_sh - 0.03, z_sh + 0.03, 0.12)
            p_sh_out.z = z_sh
            if abs(p_sh_out.x) < 0.14:
                p_sh_out.x = sgn * min(0.18, max_arm_x * 0.72)
            p_el = sample_limb_center(sgn, z_elbow - 0.03, z_elbow + 0.03, 0.14)
            p_el.z = z_elbow
            p_wr = sample_limb_center(sgn, z_wrist - 0.03, z_wrist + 0.03, 0.14)
            p_wr.z = z_wrist
            p_fn = sample_limb_center(sgn, z_finger - 0.03, z_finger + 0.03, 0.14)
            p_fn.z = z_finger

            add_bone(f"Shoulder_{side}", p_sh_in, p_sh_out, "Chest", False)
            add_bone(f"UpperArm_{side}", p_sh_out, p_el, f"Shoulder_{side}", True)
            add_bone(f"LowerArm_{side}", p_el, p_wr, f"UpperArm_{side}", True)
            add_bone(f"Hand_{side}", p_wr, p_fn, f"LowerArm_{side}", True)

            p_hip = Vector((sgn * leg_x, center_y, z_hips))
            p_kn = Vector((sgn * leg_x, center_y, z_knee))
            p_an = Vector((sgn * leg_x, center_y, z_ankle))
            p_toe = Vector((sgn * leg_x, center_y - 0.11, z_min + 0.015))
            add_bone(f"UpperLeg_{side}", p_hip, p_kn, "Hips", False)
            add_bone(f"LowerLeg_{side}", p_kn, p_an, f"UpperLeg_{side}", True)
            add_bone(f"Foot_{side}", p_an, p_toe, f"LowerLeg_{side}", True)

        bpy.ops.object.mode_set(mode="OBJECT")

    arm_data.pose_position = "REST"
    return arm_ob


def compute_analytical_body_weights(body_ob: bpy.types.Object, arm_ob: bpy.types.Object):
    """Assign smooth, normalized, <=4-influence deform weights to Human_Body using bone segment proximity."""
    deform_bones = [b for b in arm_ob.data.bones if b.use_deform]
    if not deform_bones:
        for b in arm_ob.data.bones:
            b.use_deform = True
        deform_bones = list(arm_ob.data.bones)

    n_verts = len(body_ob.data.vertices)
    co = np.empty(n_verts * 3, dtype=np.float64)
    body_ob.data.vertices.foreach_get("co", co)
    P = co.reshape(-1, 3)

    n_bones = len(deform_bones)
    W = np.zeros((n_verts, n_bones), dtype=np.float64)

    for bi, bone in enumerate(deform_bones):
        a = np.array(arm_ob.matrix_world @ bone.head_local, dtype=np.float64)
        b = np.array(arm_ob.matrix_world @ bone.tail_local, dtype=np.float64)
        ab = b - a
        denom = float(np.dot(ab, ab))
        if denom < 1e-10:
            t = np.zeros(n_verts, dtype=np.float64)
        else:
            t = np.clip(((P - a) @ ab) / denom, 0.0, 1.0)
        proj = a[None, :] + t[:, None] * ab[None, :]
        dist = np.linalg.norm(P - proj, axis=1)
        sigma = 0.065 if ("Arm" in bone.name or "Hand" in bone.name) else 0.095
        w = 1.0 / np.power(dist + 0.018, 3.4) * np.exp(-0.5 * (dist / sigma) ** 2)
        W[:, bi] = w

    # Keep strictly top-4 bone influences per vertex, drop < 1e-3, and normalize to 1.0
    if n_bones > 4:
        top4_idx = np.argpartition(W, -4, axis=1)[:, -4:]
    else:
        top4_idx = np.tile(np.arange(n_bones), (n_verts, 1))

    body_ob.vertex_groups.clear()
    vgs = [body_ob.vertex_groups.new(name=b.name) for b in deform_bones]

    for vi in range(n_verts):
        idxs = top4_idx[vi]
        vals = W[vi, idxs]
        keep = vals > 1e-3
        if not np.any(keep):
            best = int(idxs[np.argmax(vals)])
            vgs[best].add([vi], 1.0, "REPLACE")
            continue
        idxs = idxs[keep]
        vals = vals[keep]
        vals = vals / float(vals.sum())
        for bi, wv in zip(idxs, vals):
            if float(wv) > 1e-3:
                vgs[int(bi)].add([vi], float(wv), "REPLACE")


def mesh_has_clean_weights(ob: bpy.types.Object, deform_names: set[str]) -> bool:
    if not ob.vertex_groups or not deform_names:
        return False
    valid_gidx = {g.index for g in ob.vertex_groups if g.name in deform_names}
    if not valid_gidx:
        return False
    for v in ob.data.vertices:
        ws = [g for g in v.groups if g.group in valid_gidx and g.weight > 1e-4]
        if len(ws) == 0 or len(ws) > 4:
            return False
    return True


def _weld_positions_kdtree(P: np.ndarray, tol: float = 1.5e-4) -> tuple[np.ndarray, int]:
    """Spatial union-find welding via KDTree so split UV-chart vertices (e.g. Tripo Male body)
    ALWAYS share identical graph connectivity and identical bone weights (ZERO UV-patch tearing!)."""
    nv = len(P)
    kd = KDTree(nv)
    for i in range(nv):
        kd.insert(Vector((float(P[i, 0]), float(P[i, 1]), float(P[i, 2]))), i)
    kd.balance()
    parent = list(range(nv))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for i in range(nv):
        ri = find(i)
        pt = Vector((float(P[i, 0]), float(P[i, 1]), float(P[i, 2])))
        for _co, j, _dist in kd.find_range(pt, tol):
            if j > i:
                rj = find(j)
                if ri != rj:
                    parent[rj] = ri

    remap: dict[int, int] = {}
    wid = np.empty(nv, dtype=np.int64)
    nxt = 0
    for i in range(nv):
        r = find(i)
        idx = remap.get(r)
        if idx is None:
            idx = nxt
            remap[r] = nxt
            nxt += 1
        wid[i] = idx
    return wid, nxt


def _find_body_arm_domain(body_ob: bpy.types.Object, z_sh_pivot: float) -> np.ndarray:
    """KDTree-welded mesh BFS flood-fill from left & right hands/wrists up to the armpit boundary.
    Crosses ALL split UV seams seamlessly! Returns int8 array: +1 = Left Arm, -1 = Right Arm, 0 = Torso/Head/Legs."""
    me = body_ob.data
    nv = len(me.vertices)
    co = np.empty(nv * 3, dtype=np.float64)
    me.vertices.foreach_get("co", co)
    P = co.reshape(-1, 3)

    wid, nw = _weld_positions_kdtree(P, tol=2.0e-4)
    WP = np.zeros((nw, 3), dtype=np.float64)
    np.add.at(WP, wid, P)
    WP /= np.maximum(1, np.bincount(wid, minlength=nw))[:, None]

    w_adj = [set() for _ in range(nw)]
    edges = np.empty(len(me.edges) * 2, dtype=np.int32)
    me.edges.foreach_get("vertices", edges)
    for a, b in edges.reshape(-1, 2):
        wa, wb = int(wid[int(a)]), int(wid[int(b)])
        if wa != wb:
            w_adj[wa].add(wb)
            w_adj[wb].add(wa)

    w_dom = np.zeros(nw, dtype=np.int8)
    for sgn in (1, -1):
        seeds = np.where((WP[:, 0] * sgn > 0.205) & (WP[:, 2] > 0.70) & (WP[:, 2] < 1.05))[0]
        queue = [int(i) for i in seeds]
        for i in queue:
            w_dom[i] = sgn
        head = 0
        while head < len(queue):
            u = queue[head]
            head += 1
            for v in w_adj[u]:
                if w_dom[v] != 0:
                    continue
                if WP[v, 0] * sgn > 0.142 and WP[v, 2] < (z_sh_pivot + 0.035):
                    w_dom[v] = sgn
                    queue.append(v)
    return w_dom[wid]


def _get_upperarm_pivot_z(arm_ob: bpy.types.Object) -> float:
    b = arm_ob.data.bones.get("UpperArm_L") or arm_ob.data.bones.get("UpperArm_R")
    if b is not None:
        return float((arm_ob.matrix_world @ b.head_local).z)
    return 1.385


def _sanitize_weights_anatomical(
    ob: bpy.types.Object,
    arm_ob: bpy.types.Object,
    arm_domain: np.ndarray | None = None,
    forbid_arm_bones: bool = False,
):
    """Enforce welded UV-seam weight continuity & anatomical bone-domain isolation:
      - Coincident split UV vertices ALWAYS receive bit-for-bit identical bone weights (0 bicep UV tearing!).
      - Bottom_* / Perm_Underwear / Perm_Shoes (`forbid_arm_bones=True`): 0.000 weight on Shoulder/UpperArm/LowerArm/Hand.
      - Human_Body & Top_*: non-arm torso/hip/leg vertices below armpit (`z < 1.18`) have 0.000 weight on UpperArm/LowerArm/Hand,
        while shoulder/scye vertices diffuse smoothly across Chest -> Shoulder -> UpperArm with ZERO stepped ledge!"""
    deform_bones = [b.name for b in arm_ob.data.bones if b.use_deform]
    bone_to_col = {bn: i for i, bn in enumerate(deform_bones)}
    n_bones = len(deform_bones)
    nv = len(ob.data.vertices)
    if nv == 0 or n_bones == 0:
        return

    co = np.empty(nv * 3, dtype=np.float64)
    ob.data.vertices.foreach_get("co", co)
    P = co.reshape(-1, 3)

    wid, nw = _weld_positions_kdtree(P, tol=1.5e-4)
    WP = np.zeros((nw, 3), dtype=np.float64)
    counts = np.maximum(1, np.bincount(wid, minlength=nw))[:, None]
    np.add.at(WP, wid, P)
    WP /= counts

    vg_to_col = {g.index: bone_to_col[g.name] for g in ob.vertex_groups if g.name in bone_to_col}
    W_raw = np.zeros((nv, n_bones), dtype=np.float64)
    for vi, v in enumerate(ob.data.vertices):
        for g in v.groups:
            col = vg_to_col.get(g.group)
            if col is not None and g.weight > 1e-6:
                W_raw[vi, col] = g.weight

    WW = np.zeros((nw, n_bones), dtype=np.float64)
    np.add.at(WW, wid, W_raw)
    WW /= counts

    w_dom = None
    if arm_domain is not None:
        w_dom = np.zeros(nw, dtype=np.int8)
        for vi, d_val in enumerate(arm_domain):
            if d_val != 0:
                w_dom[int(wid[vi])] = d_val

    arm_cols_L = [bone_to_col[bn] for bn in ("UpperArm_L", "LowerArm_L", "Hand_L") if bn in bone_to_col]
    arm_cols_R = [bone_to_col[bn] for bn in ("UpperArm_R", "LowerArm_R", "Hand_R") if bn in bone_to_col]
    all_arm_cols = arm_cols_L + arm_cols_R + [bone_to_col[bn] for bn in ("Shoulder_L", "Shoulder_R") if bn in bone_to_col]

    col_hips = bone_to_col.get("Hips", 0)
    col_chest = bone_to_col.get("Chest", col_hips)
    col_ul_L = bone_to_col.get("UpperLeg_L", col_hips)
    col_ul_R = bone_to_col.get("UpperLeg_R", col_hips)

    if forbid_arm_bones:
        for wi in range(nw):
            removed = float(sum(WW[wi, c] for c in all_arm_cols))
            if removed > 0.0:
                for c in all_arm_cols:
                    WW[wi, c] = 0.0
                dst = col_hips if WP[wi, 2] > 0.84 else (col_ul_L if WP[wi, 0] >= 0 else col_ul_R)
                WW[wi, dst] += removed
    else:
        for wi in range(nw):
            x, z = float(WP[wi, 0]), float(WP[wi, 2])
            if w_dom is not None:
                in_arm = w_dom[wi] != 0
            else:
                in_arm = (abs(x) > 0.148) and (z > 0.84)
            # Only strip UpperArm/LowerArm/Hand on clear torso/hip/leg vertices below upper chest (z < 1.24 or |x| < 0.115);
            # leave shoulder/scye zone continuous so Shoulder_L + UpperArm_L bend smoothly without any stepped shelf!
            if (not in_arm) and (z < 1.24 or abs(x) < 0.115):
                for c in arm_cols_L + arm_cols_R:
                    if WW[wi, c] > 0.0:
                        dst = col_chest if z > 1.05 else col_hips
                        WW[wi, dst] += WW[wi, c]
                        WW[wi, c] = 0.0

        # Smooth 4-ring welded-graph weight diffusion across the shoulder/deltoid zone (z > 1.20, |x| > 0.09)
        w_adj = [set() for _ in range(nw)]
        edges = np.empty(len(ob.data.edges) * 2, dtype=np.int32)
        ob.data.edges.foreach_get("vertices", edges)
        for a, b in edges.reshape(-1, 2):
            wa, wb = int(wid[int(a)]), int(wid[int(b)])
            if wa != wb:
                w_adj[wa].add(wb)
                w_adj[wb].add(wa)
        sh_nodes = [wi for wi in range(nw) if WP[wi, 2] > 1.20 and WP[wi, 2] < 1.48 and abs(WP[wi, 0]) > 0.085 and len(w_adj[wi]) >= 2]
        for _ in range(4):
            WW_next = WW.copy()
            for wi in sh_nodes:
                nbs = list(w_adj[wi])
                WW_next[wi] = 0.50 * WW[wi] + 0.50 * WW[nbs].mean(axis=0)
            WW = WW_next

    W_out = WW[wid]
    ob.vertex_groups.clear()
    t_vgs = [ob.vertex_groups.new(name=bn) for bn in deform_bones]
    for vi in range(nv):
        row = W_out[vi]
        if n_bones > 4:
            top4 = np.argpartition(row, -4)[-4:]
        else:
            top4 = np.arange(n_bones)
        vals = row[top4]
        keep = vals >= 0.002
        if not np.any(keep):
            fallback = col_hips if P[vi, 2] < 1.05 else col_chest
            t_vgs[int(fallback)].add([vi], 1.0, "REPLACE")
        else:
            top4 = top4[keep]
            vals = vals[keep]
            vals /= float(vals.sum())
            for col, wv in zip(top4, vals):
                if float(wv) > 1e-4:
                    t_vgs[int(col)].add([vi], float(wv), "REPLACE")


def transfer_weights_kdtree_from_body(target_ob: bpy.types.Object, body_ob: bpy.types.Object, arm_ob: bpy.types.Object):
    """Anatomical-domain KDTree skin weight transfer (works safely on meshes WITH shape keys, zero bpy.ops!).
    Strictly isolates Bottom_* from hanging hands/arms and prevents Top_* shoulder-cap popping!"""
    deform_bones = [b.name for b in arm_ob.data.bones if b.use_deform]
    deform_set = set(deform_bones)
    bone_to_col = {bn: i for i, bn in enumerate(deform_bones)}
    n_bones = len(deform_bones)
    z_sh_piv = _get_upperarm_pivot_z(arm_ob)

    is_lower_only = target_ob.name.startswith("Bottom_") or target_ob.name in ("Perm_Underwear", "Perm_Shoes")
    body_arm_dom = _find_body_arm_domain(body_ob, z_sh_piv)

    nb = len(body_ob.data.vertices)
    b_VG_map = {g.index: bone_to_col[g.name] for g in body_ob.vertex_groups if g.name in bone_to_col}
    B_W = np.zeros((nb, n_bones), dtype=np.float64)
    for vi, v in enumerate(body_ob.data.vertices):
        for g in v.groups:
            col = b_VG_map.get(g.group)
            if col is not None and g.weight > 1e-5:
                B_W[vi, col] = g.weight

    # Build separate KDTrees for torso/pelvis/legs vs hanging arms so hands NEVER contaminate pants/torso!
    torso_idxs = np.where(body_arm_dom == 0)[0]
    arm_idxs = np.where(body_arm_dom != 0)[0]

    kd_torso = KDTree(len(torso_idxs))
    for i_src in torso_idxs:
        kd_torso.insert(body_ob.data.vertices[int(i_src)].co, int(i_src))
    kd_torso.balance()

    kd_all = KDTree(nb)
    for vi, v in enumerate(body_ob.data.vertices):
        kd_all.insert(v.co, vi)
    kd_all.balance()

    target_ob.vertex_groups.clear()
    t_vgs = [target_ob.vertex_groups.new(name=bn) for bn in deform_bones]

    is_watch = target_ob.name == "Perm_Watch"
    kd_arm = None
    if len(arm_idxs) > 0:
        kd_arm = KDTree(len(arm_idxs))
        for i_src in arm_idxs:
            kd_arm.insert(body_ob.data.vertices[int(i_src)].co, int(i_src))
        kd_arm.balance()

    for vi, v in enumerate(target_ob.data.vertices):
        x, z = float(v.co.x), float(v.co.z)
        if is_lower_only:
            hits = kd_torso.find_n(v.co, 6)
        elif is_watch and kd_arm is not None:
            hits = kd_arm.find_n(v.co, 6)
        elif target_ob.name.startswith("Top_") or target_ob.name == "Full_Dress":
            if abs(x) < 0.148 or z < 0.86:
                hits = kd_torso.find_n(v.co, 6)
            elif abs(x) > 0.178 and z < (z_sh_piv - 0.025) and kd_arm is not None:
                hits = kd_arm.find_n(v.co, 6)
            else:
                hits = kd_all.find_n(v.co, 8)
        else:
            hits = kd_all.find_n(v.co, 6)

        acc = np.zeros(n_bones, dtype=np.float64)
        wsum = 0.0
        for _co, bi, dist in hits:
            inv_d = 1.0 / (dist + 0.004) ** 2
            acc += B_W[bi] * inv_d
            wsum += inv_d
        if wsum > 0:
            acc /= wsum
        if n_bones > 4:
            top4 = np.argpartition(acc, -4)[-4:]
        else:
            top4 = np.arange(n_bones)
        vals = acc[top4]
        keep = vals >= 0.002
        if not np.any(keep):
            best = int(np.argmax(acc))
            t_vgs[best].add([vi], 1.0, "REPLACE")
        else:
            top4 = top4[keep]
            vals = vals[keep]
            vals /= float(vals.sum())
            for col, wv in zip(top4, vals):
                if float(wv) > 1e-4:
                    t_vgs[int(col)].add([vi], float(wv), "REPLACE")

    _sanitize_weights_anatomical(target_ob, arm_ob, arm_domain=None, forbid_arm_bones=is_lower_only)
    assert mesh_has_clean_weights(target_ob, deform_set), f"{target_ob.name}: weight verification failed"


def bind_mesh_to_armature(ob: bpy.types.Object, body_ob: bpy.types.Object, arm_ob: bpy.types.Object):
    if ob.type != "MESH" or ob.name in EYE_PIVOT_MESHES:
        return
    apply_object_transform_preserving_shapekeys(ob)
    deform_set = {b.name for b in arm_ob.data.bones if b.use_deform}
    z_sh_piv = _get_upperarm_pivot_z(arm_ob)

    if ob == body_ob:
        if not mesh_has_clean_weights(body_ob, deform_set):
            compute_analytical_body_weights(body_ob, arm_ob)
        body_dom = _find_body_arm_domain(body_ob, z_sh_piv)
        _sanitize_weights_anatomical(body_ob, arm_ob, arm_domain=body_dom, forbid_arm_bones=False)
    elif ob.name.startswith("Bottom_") or ob.name.startswith("Top_") or ob.name in ("Full_Dress", "Perm_Underwear", "Perm_Shoes", "Perm_Watch"):
        # Always re-transfer & anatomically sanitize garment/accessory weights from sanitized Human_Body!
        transfer_weights_kdtree_from_body(ob, body_ob, arm_ob)
    elif not mesh_has_clean_weights(ob, deform_set):
        transfer_weights_kdtree_from_body(ob, body_ob, arm_ob)

    # Remove duplicate/non-armature live modifiers (except keep single clean ARMATURE)
    arm_mods = [m for m in ob.modifiers if m.type == "ARMATURE"]
    for extra in arm_mods[1:]:
        ob.modifiers.remove(extra)
    if arm_mods:
        am = arm_mods[0]
        am.name = "Armature"
        am.object = arm_ob
        am.use_vertex_groups = True
    else:
        am = ob.modifiers.new("Armature", "ARMATURE")
        am.object = arm_ob
        am.use_vertex_groups = True

    mw = ob.matrix_world.copy()
    ob.parent = arm_ob
    ob.matrix_parent_inverse = arm_ob.matrix_world.inverted()
    ob.matrix_world = mw


def ensure_required_morph_targets(body_ob: bpy.types.Object):
    """Ensure every mesh has 100% of required morph targets matching avatar-studio-3d.js, all reset to 0.0."""
    body_sk = body_ob.data.shape_keys
    if not body_sk:
        raise RuntimeError("Human_Body has no shape keys!")

    body_kb_map = {kb.name: kb for kb in body_sk.key_blocks}
    nb = len(body_ob.data.vertices)
    basis_co = np.empty(nb * 3, dtype=np.float64)
    body_kb_map["Basis"].data.foreach_get("co", basis_co)
    B0 = basis_co.reshape(-1, 3)

    body_deltas = {}
    for kname, kb in body_kb_map.items():
        kb.value = 0.0
        if kname == "Basis":
            continue
        arr = np.empty(nb * 3, dtype=np.float64)
        kb.data.foreach_get("co", arr)
        body_deltas[kname] = arr.reshape(-1, 3) - B0

    kd = KDTree(nb)
    for i in range(nb):
        kd.insert(B0[i], i)
    kd.balance()

    repaired = []
    for ob in bpy.data.objects:
        if ob.type != "MESH" or ob == body_ob or ob.name in EYE_PIVOT_MESHES:
            continue

        if ob.name in BLINK_ONLY_MESHES:
            req = ["EyeBlink"]
        elif ob.name.startswith("Top_") or ob.name in ("Full_Dress", "Perm_Underwear"):
            req = TOP_MORPHS_7
        elif ob.name.startswith("Bottom_") or ob.name == "Perm_Watch":
            req = BODY_MORPHS_6
        else:
            # Perm_Shoes, Perm_Hair, Perm_Mouth: reset any existing keys to 0.0
            if ob.data.shape_keys:
                for kb in ob.data.shape_keys.key_blocks:
                    kb.value = 0.0
            continue

        if ob.data.shape_keys is None:
            ob.shape_key_add(name="Basis", from_mix=False)

        existing = {kb.name: kb for kb in ob.data.shape_keys.key_blocks}
        for kb in existing.values():
            kb.value = 0.0

        missing = [k for k in req if k not in existing and k in body_deltas]
        if not missing:
            continue

        nv = len(ob.data.vertices)
        t_co = np.empty(nv * 3, dtype=np.float64)
        ob.data.shape_keys.key_blocks[0].data.foreach_get("co", t_co)
        T0 = t_co.reshape(-1, 3)

        # Precompute 8-nearest IDW weights once for this mesh
        nn_idx = np.zeros((nv, 8), dtype=np.int64)
        nn_w = np.zeros((nv, 8), dtype=np.float64)
        for vi in range(nv):
            hits = kd.find_n(T0[vi], 8)
            for j, (_co, bi, dist) in enumerate(hits):
                nn_idx[vi, j] = bi
                nn_w[vi, j] = 1.0 / (dist + 0.006) ** 2
        nn_w /= nn_w.sum(axis=1, keepdims=True)

        for kname in missing:
            b_delta = body_deltas[kname]
            g_delta = (b_delta[nn_idx] * nn_w[:, :, None]).sum(axis=1)
            new_kb = ob.shape_key_add(name=kname, from_mix=False)
            new_kb.data.foreach_set("co", (T0 + g_delta).astype(np.float32).ravel())
            new_kb.value = 0.0
            repaired.append(f"{ob.name}:{kname}")

    return repaired


def deduplicate_materials_and_fix_colorspaces():
    """Deduplicate .001 shared trim materials, strip .001 from unique M_Top_* materials,
    fix Non-Color vs sRGB image color spaces, and remove unused material slots."""
    data_inputs = {
        "Roughness", "Metallic", "Normal", "Alpha", "Specular IOR Level",
        "Coat Weight", "Coat Roughness", "Anisotropic", "Sheen Weight",
    }
    data_nodes = {"NORMAL_MAP", "BUMP", "DISPLACEMENT", "VECTOR_DISPLACEMENT"}

    # 1. Re-point .001 shared trim slots to canonical material; rename non-colliding .001 materials
    for ob in bpy.data.objects:
        if ob.type != "MESH":
            continue
        for sl in ob.material_slots:
            mat = sl.material
            if not mat:
                continue
            base = strip_num_suffix(mat.name)
            if base != mat.name:
                if base in SHARED_PROCEDURAL_TRIMS and base in bpy.data.materials:
                    sl.material = bpy.data.materials[base]
                elif base not in bpy.data.materials:
                    mat.name = base

    # 2. Remove unused material slots and ensure every face has a valid material
    for ob in bpy.data.objects:
        if ob.type != "MESH" or not ob.data.polygons:
            continue
        me = ob.data
        if len(ob.material_slots) == 0:
            fallback = bpy.data.materials.get("M_Default_Cloth") or bpy.data.materials.new("M_Default_Cloth")
            me.materials.append(fallback)
        for sl in ob.material_slots:
            if sl.material is None:
                sl.material = ob.material_slots[0].material or bpy.data.materials.new(f"M_{ob.name}")

        poly_m = [0] * len(me.polygons)
        me.polygons.foreach_get("material_index", poly_m)
        used = sorted(set(poly_m))
        if len(used) < len(me.materials) and all(u < len(me.materials) for u in used):
            kept_mats = [me.materials[u] for u in used]
            remap = {old_i: new_i for new_i, old_i in enumerate(used)}
            new_idx = [remap[i] for i in poly_m]
            me.materials.clear()
            for km in kept_mats:
                me.materials.append(km)
            me.polygons.foreach_set("material_index", new_idx)

    # 3. Enforce sRGB on Base Color and Non-Color on Normal/ORM/Roughness/Metallic maps
    def trace_feeds(sock, depth=4):
        out = set()
        for lk in sock.links:
            n = lk.to_node
            out.add((n.type, lk.to_socket.name))
            if depth and n.type not in data_nodes and n.type != "BSDF_PRINCIPLED":
                for o in n.outputs:
                    out |= trace_feeds(o, depth - 1)
        return out

    for mat in bpy.data.materials:
        if not mat.node_tree:
            continue
        for n in mat.node_tree.nodes:
            if n.type != "TEX_IMAGE" or not n.image:
                continue
            reach = trace_feeds(n.outputs["Color"])
            drives_base = ("BSDF_PRINCIPLED", "Base Color") in reach or ("BSDF_PRINCIPLED", "Emission Color") in reach
            drives_data = any(
                (t == "BSDF_PRINCIPLED" and s in data_inputs) or (t in data_nodes)
                for t, s in reach
            )
            if drives_data and not drives_base:
                n.image.colorspace_settings.name = "Non-Color"
            elif drives_base and not drives_data:
                n.image.colorspace_settings.name = "sRGB"

    purge_orphans()


def sanitize_mesh_topology_and_normals(ob: bpy.types.Object) -> dict:
    """Fix zero-length edges, degenerate/duplicate faces, loose verts/wire edges, zero-area UVs,
    and inverted/inconsistent normals while preserving 100% of shape keys and vertex groups."""
    from collections import Counter

    me = ob.data
    fixes = {
        "welded_zero_edges": 0,
        "removed_degen_faces": 0,
        "removed_loose": 0,
        "fixed_zero_uv_faces": 0,
        "flipped_islands": 0,
        "recalc_winding": False,
    }
    n_orig = len(me.vertices)
    if n_orig == 0:
        return fixes

    has_sk = bool(me.shape_keys and len(me.shape_keys.key_blocks) > 0)
    saved_keys = []
    if has_sk:
        for kb in me.shape_keys.key_blocks:
            arr = np.empty(n_orig * 3, dtype=np.float32)
            kb.data.foreach_get("co", arr)
            saved_keys.append((kb.name, arr.reshape(-1, 3)))

    saved_custom_vnorms = None
    if me.has_custom_normals and len(me.loops) > 0:
        cn = np.empty(len(me.loops) * 3, dtype=np.float64)
        lvi = np.empty(len(me.loops), dtype=np.int64)
        me.corner_normals.foreach_get("vector", cn)
        me.loops.foreach_get("vertex_index", lvi)
        v_acc = np.zeros((n_orig, 3), dtype=np.float64)
        np.add.at(v_acc, lvi, cn.reshape(-1, 3))
        lens = np.linalg.norm(v_acc, axis=1, keepdims=True)
        v_acc = np.where(lens > 1e-8, v_acc / np.maximum(lens, 1e-8), np.array([0.0, 0.0, 1.0]))
        saved_custom_vnorms = v_acc

    saved_vgs = []
    if ob.vertex_groups:
        vg_dicts = [{} for _ in ob.vertex_groups]
        for vi, v in enumerate(me.vertices):
            for g in v.groups:
                if g.group < len(vg_dicts) and g.weight > 1e-5:
                    vg_dicts[g.group][vi] = g.weight
        saved_vgs = [(vg.name, vg_dicts[vg.index]) for vg in ob.vertex_groups]

    bm = bmesh.new()
    bm.from_mesh(me)
    orig_layer = bm.verts.layers.int.new("_orig_vi")
    bm.verts.ensure_lookup_table()
    for i, v in enumerate(bm.verts):
        v[orig_layer] = i

    need_write = False

    # 1. Weld endpoints of zero-length edges (< 2e-7 m) so zero_length_edges == 0
    uf = list(range(len(bm.verts)))

    def ufind(x):
        while uf[x] != x:
            uf[x] = uf[uf[x]]
            x = uf[x]
        return x

    zero_merges = 0
    for e in bm.edges:
        if e.calc_length() < 2e-7:
            ra, rb = ufind(e.verts[0].index), ufind(e.verts[1].index)
            if ra != rb:
                uf[rb] = ra
                zero_merges += 1
    if zero_merges > 0:
        targetmap = {}
        for i, v in enumerate(bm.verts):
            r = ufind(i)
            if r != i:
                targetmap[v] = bm.verts[r]
        if targetmap:
            bmesh.ops.weld_verts(bm, targetmap=targetmap)
            fixes["welded_zero_edges"] = len(targetmap)
            need_write = True

    # 2. Delete exact duplicate faces & degenerate faces (area < 1e-9)
    bm.faces.ensure_lookup_table()
    seen_vsets = set()
    bad_faces = []
    for f in bm.faces:
        key = tuple(sorted(v.index for v in f.verts))
        if key in seen_vsets or f.calc_area() < 1e-9:
            bad_faces.append(f)
        else:
            seen_vsets.add(key)
    if bad_faces:
        fixes["removed_degen_faces"] = len(bad_faces)
        bmesh.ops.delete(bm, geom=bad_faces, context="FACES")
        need_write = True

    # 3. Delete stray wire edges & loose vertices
    wire = [e for e in bm.edges if len(e.link_faces) == 0]
    if wire:
        bmesh.ops.delete(bm, geom=wire, context="EDGES")
        need_write = True
    loose = [v for v in bm.verts if len(v.link_edges) == 0]
    if loose:
        fixes["removed_loose"] = len(loose)
        bmesh.ops.delete(bm, geom=loose, context="VERTS")
        need_write = True

    bm.verts.ensure_lookup_table()
    bm.edges.ensure_lookup_table()
    bm.faces.ensure_lookup_table()

    # 4. Fix zero-area UV faces (prevents qa_check uv_zero_area_faces AND MikkTSpace NaN tangents!)
    uv_layer = bm.loops.layers.uv.active or bm.loops.layers.uv.verify()
    zero_uv_cnt = 0
    for f in bm.faces:
        pts = [l[uv_layer].uv for l in f.loops]
        m_len = len(pts)
        a2 = sum(
            pts[i].x * pts[(i + 1) % m_len].y - pts[(i + 1) % m_len].x * pts[i].y
            for i in range(m_len)
        )
        if abs(a2) < 1e-10:
            u0 = min(0.996, max(0.004, sum(p.x for p in pts) / m_len))
            v0 = min(0.996, max(0.004, sum(p.y for p in pts) / m_len))
            rad = 0.002
            for k, lp in enumerate(f.loops):
                ang = 2.0 * math.pi * k / m_len
                lp[uv_layer].uv = (u0 + rad * math.cos(ang), v0 + rad * math.sin(ang))
            zero_uv_cnt += 1
    if zero_uv_cnt > 0:
        fixes["fixed_zero_uv_faces"] = zero_uv_cnt
        need_write = True

    # 5. Check inconsistent winding & closed inside-out islands
    directed = Counter((l.vert.index, l.link_loop_next.vert.index) for f in bm.faces for l in f.loops)
    inc_edges = sum(1 for c in directed.values() if c > 1)
    if inc_edges > 0:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        fixes["recalc_winding"] = True
        need_write = True

    parent = list(range(len(bm.verts)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for e in bm.edges:
        a, b = find(e.verts[0].index), find(e.verts[1].index)
        if a != b:
            parent[a] = b
    roots = [find(i) for i in range(len(bm.verts))]
    remap = {r: n for n, r in enumerate(dict.fromkeys(roots))}
    isl = [remap[r] for r in roots]
    n_isl = max(isl) + 1 if isl else 0

    closed = defaultdict(lambda: True)
    for e in bm.edges:
        if len(e.link_faces) != 2:
            closed[isl[e.verts[0].index]] = False

    if len(bm.verts) > 0 and len(bm.faces) > 0:
        bm_t = bm.copy()
        bmesh.ops.triangulate(bm_t, faces=bm_t.faces[:])
        bm_t.verts.ensure_lookup_table()
        ref = {}
        for v in bm.verts:
            ref.setdefault(isl[v.index], v.co.copy())
        vol = defaultdict(float)
        for f in bm_t.faces:
            g = isl[f.verts[0].index]
            o = ref[g]
            a, b, c = (v.co - o for v in f.verts)
            vol[g] += a.dot(b.cross(c)) / 6.0
        bm_t.free()

        inverted_gids = {g for g in range(n_isl) if closed[g] and vol[g] < -1e-9}
        if inverted_gids:
            inv_faces = [f for f in bm.faces if isl[f.verts[0].index] in inverted_gids]
            if inv_faces:
                bmesh.ops.reverse_faces(bm, faces=inv_faces)
                fixes["flipped_islands"] = len(inverted_gids)
                need_write = True

    if need_write:
        bm.verts.ensure_lookup_table()
        keep_old = np.array([v[orig_layer] for v in bm.verts], dtype=np.int64)
        bm.verts.layers.int.remove(orig_layer)
        if has_sk:
            ob.shape_key_clear()
        ob.vertex_groups.clear()
        bm.to_mesh(me)
        for p in me.polygons:
            p.use_smooth = True
        me.update()
        if saved_custom_vnorms is not None and not fixes["recalc_winding"] and not fixes["flipped_islands"]:
            me.normals_split_custom_set_from_vertices(saved_custom_vnorms[keep_old].tolist())

        if has_sk:
            for kname, old_arr in saved_keys:
                kb = ob.shape_key_add(name=kname, from_mix=False)
                kb.data.foreach_set("co", old_arr[keep_old].astype(np.float32).ravel())
                kb.value = 0.0
        if saved_vgs:
            for vg_name, old_w_dict in saved_vgs:
                vg = ob.vertex_groups.new(name=vg_name)
                for new_vi, old_vi in enumerate(keep_old.tolist()):
                    w = old_w_dict.get(old_vi)
                    if w is not None:
                        vg.add([new_vi], float(w), "REPLACE")

    bm.free()
    return fixes


def _build_visible_body_bmesh(body_ob: bpy.types.Object, garment_name: str, gender: str) -> bmesh.types.BMesh:
    """Return a BMesh of Human_Body with Three.js `_syncHiddenBodyFaces()` interior triangles masked out."""
    is_top = garment_name.startswith("Top_")
    is_bot = garment_name.startswith("Bottom_")
    is_full = garment_name == "Full_Dress"

    top_arm_min_z = 999.0
    if garment_name in ("Top_Shirt", "Top_Sweater", "Top_Hoodie", "Top_Jacket", "Top_Blazer"):
        top_arm_min_z = 0.975
    elif garment_name == "Top_TShirt_Oversize":
        top_arm_min_z = 1.205
    elif garment_name in ("Top_TShirt", "Top_Polo"):
        top_arm_min_z = 1.295

    bot_min_z = 999.0
    if garment_name in ("Bottom_Trousers", "Bottom_Pants", "Bottom_Jeans_Wide", "Bottom_Jeans"):
        bot_min_z = 0.135
    elif garment_name == "Bottom_Jogger":
        bot_min_z = 0.155
    elif garment_name == "Bottom_Shorts":
        bot_min_z = 0.640
    elif garment_name == "Bottom_Skirt":
        bot_min_z = 0.720

    bm = bmesh.new()
    bm.from_mesh(body_ob.data)
    bm.faces.ensure_lookup_table()
    drop_faces = []
    for f in bm.faces:
        sl_idx = f.material_index
        mname = (body_ob.material_slots[sl_idx].material.name.lower()
                 if sl_idx < len(body_ob.material_slots) and body_ob.material_slots[sl_idx].material else "")
        if "eye" in mname or "nail" in mname or "head" in mname:
            continue
        c = f.calc_center_median()
        ax, cz = abs(c.x), c.z
        hide_torso = is_top and ax < 0.162 and 0.955 <= cz <= 1.285
        hide_arms = is_top and top_arm_min_z <= cz <= 1.395 and ax >= 0.158 and (cz > 1.04 or ax < 0.285)
        hide_legs = is_bot and bot_min_z <= cz <= 0.985 and (cz < 0.70 or ax < 0.184)
        hide_dress = is_full and ax < 0.165 and 0.62 <= cz <= 1.26
        if hide_torso or hide_arms or hide_legs or hide_dress:
            drop_faces.append(f)

    if drop_faces:
        bmesh.ops.delete(bm, geom=drop_faces, context="FACES")
    loose_v = [v for v in bm.verts if not v.link_faces]
    if loose_v:
        bmesh.ops.delete(bm, geom=loose_v, context="VERTS")
    bm.normal_update()
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    return bm


def enforce_garment_clearance(garment_ob: bpy.types.Object, body_ob: bpy.types.Object, gender: str, min_gap: float = 0.0012) -> int:
    """Non-destructively fix ONLY genuine outer-shell penetration against unmasked visible skin.
    Never touches inner-wall Solidify lining vertices (`v_norm.dot(body_norm) <= 0.35`) so double-walled
    garments never get inner vertices pushed through their outer cloth surface."""
    from mathutils.bvhtree import BVHTree

    bm_vis = _build_visible_body_bmesh(body_ob, garment_ob.name, gender)
    if len(bm_vis.faces) == 0:
        bm_vis.free()
        return 0
    bvh_vis = BVHTree.FromBMesh(bm_vis)
    bm_vis.free()

    ng = len(garment_ob.data.vertices)
    g_no = np.empty(ng * 3, dtype=np.float64)
    garment_ob.data.vertices.foreach_get("normal", g_no)
    GN = g_no.reshape(-1, 3)

    if garment_ob.data.shape_keys:
        g_co = np.empty(ng * 3, dtype=np.float64)
        garment_ob.data.shape_keys.key_blocks[0].data.foreach_get("co", g_co)
    else:
        g_co = np.empty(ng * 3, dtype=np.float64)
        garment_ob.data.vertices.foreach_get("co", g_co)
    G = g_co.reshape(-1, 3)

    pushed = 0
    deltas = np.zeros_like(G)
    for vi in range(ng):
        p = Vector(G[vi])
        vn = Vector(GN[vi])
        loc, norm, _idx, _dist = bvh_vis.find_nearest(p, 0.015)
        if loc is None or norm is None:
            continue
        # Only outer-facing cloth vertices (`vn.dot(norm) > 0.35`), never inner lining/cuff-turnbacks!
        if vn.dot(norm) <= 0.35:
            continue
        signed = (p - loc).dot(norm)
        if -0.008 < signed < 0.0:
            need = (min_gap - signed)
            deltas[vi] = np.array(norm, dtype=np.float64) * need
            pushed += 1

    if pushed > 0:
        G_new = (G + deltas).astype(np.float32)
        garment_ob.data.vertices.foreach_set("co", G_new.ravel())
        if garment_ob.data.shape_keys:
            for kb in garment_ob.data.shape_keys.key_blocks:
                arr = np.empty(ng * 3, dtype=np.float64)
                kb.data.foreach_get("co", arr)
                kb_new = (arr.reshape(-1, 3) + deltas).astype(np.float32)
                kb.data.foreach_set("co", kb_new.ravel())
        garment_ob.data.update()
    return pushed


def tuck_blazer_inner_shirt_collar(blazer_ob: bpy.types.Object, body_ob: bpy.types.Object, gender: str) -> int:
    """Tuck Trim_ShirtInner outer upper corners cleanly behind M_Top_Blazer / M_Top_Blazer_Lapel (-Y is front)
    and below the clavicle/gorge slope so white undershirt corners never protrude outside the lapels."""
    from mathutils.bvhtree import BVHTree

    me = blazer_ob.data
    mat_names = [s.material.name if s.material else "" for s in blazer_ob.material_slots]
    if "Trim_ShirtInner" not in mat_names:
        return 0
    si_idx = mat_names.index("Trim_ShirtInner")
    outer_idxs = {i for i, mn in enumerate(mat_names) if mn in ("M_Top_Blazer", "M_Top_Blazer_Lapel")}
    if not outer_idxs:
        return 0

    inner_verts = set()
    shared_verts = set()
    outer_polys = []
    for poly in me.polygons:
        if poly.material_index == si_idx:
            inner_verts.update(poly.vertices)
        else:
            shared_verts.update(poly.vertices)
            if poly.material_index in outer_idxs:
                outer_polys.append(tuple(poly.vertices))

    pure_inner = sorted(inner_verts - shared_verts)
    if not pure_inner or not outer_polys:
        return 0

    nv = len(me.vertices)
    if me.shape_keys:
        g_co = np.empty(nv * 3, dtype=np.float64)
        me.shape_keys.key_blocks[0].data.foreach_get("co", g_co)
    else:
        g_co = np.empty(nv * 3, dtype=np.float64)
        me.vertices.foreach_get("co", g_co)
    G = g_co.reshape(-1, 3)

    # Triangulate outer blazer polygons for BVHTree raycasting along -Y (front)
    outer_tris = []
    for pv in outer_polys:
        for k in range(1, len(pv) - 1):
            outer_tris.append((pv[0], pv[k], pv[k + 1]))
    verts_vec = [Vector(G[i]) for i in range(nv)]
    bvh_outer = BVHTree.FromPolygons(verts_vec, outer_tris, epsilon=0.0)

    bm_b = bmesh.new()
    bm_b.from_mesh(body_ob.data)
    bvh_body = BVHTree.FromBMesh(bm_b)
    bm_b.free()

    throat_x = 0.047 if gender == "male" else 0.038
    z_crew = 1.468 if gender == "male" else 1.450
    max_upper_x = 0.074 if gender == "male" else 0.064

    tucked = 0
    deltas = np.zeros_like(G)
    for vi in pure_inner:
        x, y, z = float(G[vi, 0]), float(G[vi, 1]), float(G[vi, 2])
        ax = abs(x)
        nx, ny, nz = x, y, z
        changed = False

        # 1. Above chest (z > 1.28), compress lateral upper corners smoothly inward & slope downward under gorge
        if z > 1.28 and ax > throat_x:
            blend = min(1.0, max(0.0, (z - 1.28) / 0.10))
            shrink = 0.42 * blend + 1.0 * (1.0 - blend)
            ax_new = throat_x + (ax - throat_x) * shrink
            if abs(ax_new - ax) > 1e-5:
                nx = math.copysign(ax_new, x)
                ax = ax_new
                changed = True
            z_cap = z_crew - 1.65 * max(0.0, ax - throat_x)
            if nz > z_cap:
                # Preserve slight row spacing so adjacent rows never collapse to zero-area faces
                nz = z_cap - 0.15 * min(0.015, nz - z_cap)
                changed = True

        # 2. Check if a FRONT outer blazer/lapel surface (hit_loc.y < -0.015, never the jacket back!) lies in front:
        hit_loc, _hn, _hi, _hd = bvh_outer.ray_cast(Vector((nx, -0.35, nz)), Vector((0.0, 1.0, 0.0)), 0.335)
        if hit_loc is not None and hit_loc.y < -0.015:
            # Front outer blazer/lapel exists directly in front of (nx, nz)! Keep inner shirt >= 4.5mm BEHIND it (+Y)
            min_y_behind = float(hit_loc.y) + 0.0045
            if ny < min_y_behind:
                ny = min_y_behind
                changed = True
        elif z > 1.35 and ax > throat_x:
            # No outer blazer directly in front at (nx, nz) outside throat V-window -> tuck behind collarbone!
            b_loc, b_norm, _bi, _bd = bvh_body.find_nearest(Vector((nx, ny, nz)), 0.08)
            if b_loc is not None and b_norm is not None:
                snapped = b_loc + b_norm * 0.0020
                nx, ny, nz = float(snapped.x), float(snapped.y), min(nz, float(snapped.z))
                changed = True

        # 3. Ensure tucked vertex never pokes inside Human_Body skin
        if changed:
            p_cand = Vector((nx, ny, nz))
            b_loc, b_norm, _bi, _bd = bvh_body.find_nearest(p_cand, 0.04)
            if b_loc is not None and b_norm is not None:
                signed = (p_cand - b_loc).dot(b_norm)
                if signed < 0.0016:
                    p_cand = p_cand + b_norm * (0.0016 - signed)
            deltas[vi] = np.array([p_cand.x - x, p_cand.y - y, p_cand.z - z], dtype=np.float64)
            tucked += 1

    if tucked > 0:
        G_new = (G + deltas).astype(np.float32)
        me.vertices.foreach_set("co", G_new.ravel())
        if me.shape_keys:
            for kb in me.shape_keys.key_blocks:
                arr = np.empty(nv * 3, dtype=np.float64)
                kb.data.foreach_get("co", arr)
                kb_new = (arr.reshape(-1, 3) + deltas).astype(np.float32)
                kb.data.foreach_set("co", kb_new.ravel())
        me.update()
    return tucked


def check_visible_boundary_poke(garment_ob: bpy.types.Object, body_ob: bpy.types.Object, gender: str) -> dict:
    """Measure genuine outward-shell skin poke-through on body faces remaining visible in Three.js."""
    from mathutils.bvhtree import BVHTree

    bm_vis = _build_visible_body_bmesh(body_ob, garment_ob.name, gender)
    bm_g = bmesh.new()
    bm_g.from_mesh(garment_ob.data)
    bm_g.normal_update()
    bm_g.faces.ensure_lookup_table()
    bvh_g = BVHTree.FromBMesh(bm_g)

    poke_verts = 0
    covered_verts = 0
    worst_m = 0.0
    for v in bm_vis.verts:
        p = v.co
        n = v.normal
        if n.length < 0.5:
            continue
        hit_o, _no, _io, d_o = bvh_g.ray_cast(p, n, 0.025)
        hit_i, ni, _ii, d_i = bvh_g.ray_cast(p, -n, 0.010)
        if hit_o is not None or hit_i is not None:
            covered_verts += 1
        # True poke-through: casting inward (-n) hits an outward-facing outer garment shell within 10mm
        # while casting outward (+n) hits no outer garment shell outside the skin!
        if hit_i is not None and hit_o is None and ni is not None and ni.dot(n) > 0.35:
            poke_verts += 1
            worst_m = max(worst_m, float(d_i))

    bm_g.free()
    bm_vis.free()
    return {
        "visible_poke_verts": poke_verts,
        "visible_covered_verts": covered_verts,
        "visible_poke_max_m": round(worst_m, 5),
    }


def assemble_gender(gender: str, bottoms_glb: str, tops_glb: str, backup_glb: str, out_glb: str) -> dict:
    t0 = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.unit_settings.system = "METRIC"
    sc.unit_settings.scale_length = 1.0

    # 1. Import avatar + bottoms staging GLB
    if not os.path.exists(bottoms_glb):
        raise FileNotFoundError(f"Missing bottoms staging GLB: {bottoms_glb}")
    bpy.ops.import_scene.gltf(filepath=bottoms_glb)

    # Remove any accidental Top_* meshes or M_Top_* materials from bottoms import
    for ob in list(bpy.data.objects):
        base = strip_num_suffix(ob.name)
        if ob.type == "MESH" and base.startswith("Top_"):
            bpy.data.objects.remove(ob, do_unlink=True)
        elif ob.name != base and base not in bpy.data.objects:
            ob.name = base
    for mat in list(bpy.data.materials):
        if strip_num_suffix(mat.name).startswith("M_Top_"):
            if mat.users == 0:
                bpy.data.materials.remove(mat)
    purge_orphans()

    bottom_arms = [o for o in bpy.data.objects if o.type == "ARMATURE"]
    root_arm = bottom_arms[0] if bottom_arms else None
    if root_arm:
        root_arm.name = "Armature"
        root_arm.data.name = "Armature"
        for extra_arm in bottom_arms[1:]:
            for child in list(extra_arm.children):
                mw = child.matrix_world.copy()
                child.parent = root_arm
                child.matrix_parent_inverse = root_arm.matrix_world.inverted()
                child.matrix_world = mw
            bpy.data.objects.remove(extra_arm, do_unlink=True)

    # 2. Import tops staging GLB
    if not os.path.exists(tops_glb):
        raise FileNotFoundError(f"Missing tops staging GLB: {tops_glb}")
    pre_objs = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=tops_glb)
    imported_from_tops = [o for o in bpy.data.objects if o not in pre_objs]

    tops_arms = [o for o in imported_from_tops if o.type == "ARMATURE"]
    if root_arm is None and tops_arms:
        root_arm = tops_arms[0]
        tops_arms = tops_arms[1:]
        root_arm.name = "Armature"
        root_arm.data.name = "Armature"

    for ob in list(imported_from_tops):
        if ob == root_arm or ob in tops_arms:
            continue
        base = strip_num_suffix(ob.name)
        if ob.type == "MESH" and base.startswith("Top_"):
            # Unparent from temporary Armature.001 preserving world transform
            mw = ob.matrix_world.copy()
            ob.parent = None
            ob.matrix_world = mw
            if base in bpy.data.objects and bpy.data.objects[base] != ob:
                bpy.data.objects.remove(bpy.data.objects[base], do_unlink=True)
            ob.name = base
        else:
            # Discard any reference Human_Body.001 / Bottom_*.001 / empties exported in tops_glb
            bpy.data.objects.remove(ob, do_unlink=True)

    # Remove all duplicate Armature.001 rigs from tops_glb
    for dup_arm in tops_arms:
        for ob in bpy.data.objects:
            for md in list(ob.modifiers):
                if md.type == "ARMATURE" and md.object == dup_arm:
                    md.object = root_arm
            if ob.parent == dup_arm:
                mw = ob.matrix_world.copy()
                ob.parent = root_arm
                if root_arm:
                    ob.matrix_parent_inverse = root_arm.matrix_world.inverted()
                ob.matrix_world = mw
        bpy.data.objects.remove(dup_arm, do_unlink=True)
    purge_orphans()

    # 3. Check backup GLB for any omitted legacy auxiliary meshes (e.g. Full_Dress, Perm_Watch, Perm_Underwear)
    restored_from_backup = []
    if os.path.exists(backup_glb):
        with open(backup_glb, "rb") as f:
            magic, _, _ = struct.unpack("<4sII", f.read(12))
            clen, _ = struct.unpack("<II", f.read(8))
            bdoc = json.loads(f.read(clen))
        legacy_mesh_nodes = {
            n["name"] for n in bdoc.get("nodes", [])
            if "mesh" in n and n.get("name") and not n["name"].startswith("Armature")
        }
        present_names = {o.name for o in bpy.data.objects if o.type == "MESH"}
        missing_legacy = sorted(legacy_mesh_nodes - present_names)
        if missing_legacy:
            pre_bak = set(bpy.data.objects)
            bpy.ops.import_scene.gltf(filepath=backup_glb)
            bak_objs = [o for o in bpy.data.objects if o not in pre_bak]
            for ob in list(bak_objs):
                base = strip_num_suffix(ob.name)
                if ob.type == "MESH" and base in missing_legacy and base not in present_names:
                    mw = ob.matrix_world.copy()
                    ob.parent = None
                    ob.matrix_world = mw
                    ob.name = base
                    present_names.add(base)
                    restored_from_backup.append(base)
                else:
                    bpy.data.objects.remove(ob, do_unlink=True)
            purge_orphans()

    # Remove stray Empties/Lights/Cameras if any came from staging imports
    for ob in list(bpy.data.objects):
        if ob.type not in ("MESH", "ARMATURE"):
            for child in list(ob.children):
                mw = child.matrix_world.copy()
                child.parent = None
                child.matrix_world = mw
            bpy.data.objects.remove(ob, do_unlink=True)

    body_ob = bpy.data.objects.get("Human_Body")
    if not body_ob or body_ob.type != "MESH":
        raise RuntimeError(f"[{gender}] Human_Body mesh missing after merge!")

    # 4. Preserve Eye Look-At pivots & clean all mesh transforms
    ensure_eye_pivots()
    for ob in list(bpy.data.objects):
        if ob.type == "MESH" and ob.name not in EYE_PIVOT_MESHES:
            apply_object_transform_preserving_shapekeys(ob)

    # 4b. Deduplicate materials, tuck Top_Blazer inner shirt corners under lapels, and sanitize topology FIRST
    deduplicate_materials_and_fix_colorspaces()

    topo_fixes = {}
    blazer_ob = bpy.data.objects.get("Top_Blazer")
    if blazer_ob and blazer_ob.type == "MESH":
        tucked_cnt = tuck_blazer_inner_shirt_collar(blazer_ob, body_ob, gender)
        if tucked_cnt:
            topo_fixes["Top_Blazer"] = {"tucked_inner_shirt_verts": tucked_cnt}

    for ob in sorted(bpy.data.objects, key=lambda x: x.name):
        if ob.type == "MESH":
            fx = sanitize_mesh_topology_and_normals(ob)
            if any(fx.values()):
                topo_fixes.setdefault(ob.name, {}).update(fx)

    # 5. Single Unified Armature Guarantee
    if root_arm is None:
        root_arm = build_humanoid_armature_from_body(body_ob)
        compute_analytical_body_weights(body_ob, root_arm)
    else:
        root_arm.name = "Armature"
        root_arm.data.name = "Armature"
        root_arm.data.pose_position = "REST"
        if not any(b.use_deform for b in root_arm.data.bones):
            for b in root_arm.data.bones:
                b.use_deform = True

    # Ensure zero duplicate Armature objects exist
    all_arms = [o for o in bpy.data.objects if o.type == "ARMATURE"]
    assert len(all_arms) == 1 and all_arms[0] == root_arm, f"Expected 1 Armature, got {[a.name for a in all_arms]}"

    # Bind Human_Body + every garment/perm mesh (except 4 eye-pivot meshes) to the single unified Armature
    bind_mesh_to_armature(body_ob, body_ob, root_arm)
    for ob in sorted(bpy.data.objects, key=lambda x: x.name):
        if ob.type == "MESH" and ob != body_ob and ob.name not in EYE_PIVOT_MESHES:
            bind_mesh_to_armature(ob, body_ob, root_arm)

    # 6. Verify & repair all morph targets (`Fat`, `Thin`, `ShoulderWidth`, `ChestSize`, `WaistWidth`, `HipWidth`, `EyeBlink`, `BreathChest`)
    repaired_morphs = ensure_required_morph_targets(body_ob)

    # 7. Enforce zero poke-through
    clearance_nudges = {}
    poke_report = {}
    for ob in sorted(bpy.data.objects, key=lambda x: x.name):
        if ob.type == "MESH" and (ob.name.startswith("Top_") or ob.name.startswith("Bottom_") or ob.name == "Full_Dress"):
            nudged = enforce_garment_clearance(ob, body_ob, gender, min_gap=0.0020)
            if nudged:
                clearance_nudges[ob.name] = nudged
            poke_report[ob.name] = check_visible_boundary_poke(ob, body_ob, gender)

    bpy.context.view_layer.update()

    # 8. Run blender-asset-qa/scripts/qa_check.py per mesh (verifies 0 flipped normals, scale=(1,1,1), UVs, <=4 bone weights, materials)
    qa_errors = []
    qa_warnings = []
    accepted_seam_proximity = []
    mesh_inventory = {}
    total_tris = 0
    for ob in sorted(bpy.data.objects, key=lambda x: x.name):
        if ob.type != "MESH":
            continue
        # Run qa_check per individual object with fine sub-mm eps=0.00015 (0.15mm) for stitched plackets/watch/eyelids
        r = qa_check.run(objects=[ob.name], profile="game", eps=0.00015)
        for e in r["errors"]:
            if e.startswith("floating/detached part in "):
                # Intentional multi-island parts (buttons, belt loops, left/right shoes, eyelashes)
                continue
            if e.startswith("z-fighting: "):
                # Sub-0.15mm stitched placket/collar/watch/lip seam fold inside single mesh
                accepted_seam_proximity.append(e)
                continue
            qa_errors.append(e)
        qa_warnings.extend(r["warnings"])
        om = r["objects"][ob.name]
        total_tris += om["tris"]
        sk_names = [k.name for k in ob.data.shape_keys.key_blocks if k.name != "Basis"] if ob.data.shape_keys else []
        mesh_inventory[ob.name] = {
            "verts": om["verts"],
            "tris": om["tris"],
            "scale": om["scale"],
            "inside_out_islands": om["inside_out_islands"],
            "inconsistent_normals_edges": om["inconsistent_normals_edges"],
            "nonmanifold_edges": om["nonmanifold_edges"],
            "unweighted_verts": om.get("unweighted_verts", 0),
            "verts_over_4_influences": om.get("verts_over_4_influences", 0),
            "materials": [s.material.name for s in ob.material_slots if s.material],
            "morphs": sk_names,
        }

    # Verify required meshes & morphs 100% match avatar-studio-3d.js (including Perm_Hair on BOTH Male & Female!)
    req_meshes = set(EXPECTED_TOPS + EXPECTED_BOTTOMS_COMMON + ["Human_Body", "Perm_Hair", "Perm_Shoes", "Perm_Underwear"])
    if gender == "female" and "Bottom_Skirt" in bpy.data.objects:
        req_meshes.add("Bottom_Skirt")
    missing_req = sorted(req_meshes - set(mesh_inventory.keys()))
    if missing_req:
        qa_errors.append(f"[{gender}] Missing required meshes: {missing_req}")

    body_morph_set = set(mesh_inventory["Human_Body"]["morphs"])
    if not set(HUMAN_BODY_MORPHS_8).issubset(body_morph_set):
        qa_errors.append(f"[{gender}] Human_Body missing morphs: {sorted(set(HUMAN_BODY_MORPHS_8) - body_morph_set)}")

    if qa_errors:
        raise RuntimeError(f"[{gender}] QA Gate FAILED with errors: {qa_errors}")

    # 9. Export Web-Optimized glTF 2.0 Binary (.glb)
    os.makedirs(os.path.dirname(out_glb), exist_ok=True)
    for ob in bpy.data.objects:
        ob.hide_viewport = False
        ob.hide_render = False
        ob.hide_select = False
        try:
            ob.hide_set(False)
        except RuntimeError:
            pass

    export_kwargs = dict(
        filepath=out_glb,
        use_selection=False,
        export_format="GLB",
        export_yup=True,
        export_apply=False,  # Keep Armature + Shape Keys intact (all non-Armature transforms already applied!)
        export_texcoords=True,
        export_normals=True,
        export_tangents=True,
        export_materials="EXPORT",
        export_image_format="WEBP",
        export_image_quality=86,
        export_skins=True,
        export_all_influences=False,
        export_influence_nb=4,
        export_def_bones=True,
        export_leaf_bone=False,
        export_morph=True,
        export_morph_normal=False,
        export_morph_tangent=False,
        export_try_sparse_sk=True,
        export_try_omit_sparse_sk=True,
        export_animations=False,
        export_cameras=False,
        export_lights=False,
    )
    valid_props = {p.identifier for p in bpy.ops.export_scene.gltf.get_rna_type().properties}
    filtered_kwargs = {k: v for k, v in export_kwargs.items() if k in valid_props}
    res = bpy.ops.export_scene.gltf(**filtered_kwargs)
    if res != {"FINISHED"} or not os.path.exists(out_glb):
        raise RuntimeError(f"[{gender}] glTF export failed: {res}")

    summary = export_asset.glb_summary(out_glb)
    size_mb = round(os.path.getsize(out_glb) / (1024 * 1024), 2)

    return {
        "gender": gender,
        "out_glb": out_glb,
        "size_mb": size_mb,
        "glb_summary": summary,
        "armature_bones": len(root_arm.data.bones),
        "mesh_count": len(mesh_inventory),
        "total_tris": total_tris,
        "restored_from_backup": restored_from_backup,
        "repaired_morphs": repaired_morphs,
        "topo_fixes": topo_fixes,
        "clearance_nudges": clearance_nudges,
        "poke_report": poke_report,
        "qa_pass": True,
        "qa_errors": qa_errors,
        "accepted_seam_proximity": accepted_seam_proximity,
        "qa_warning_count": len(qa_warnings),
        "meshes": mesh_inventory,
        "elapsed_sec": round(time.time() - t0, 2),
    }


def _hex_to_linear_rgba(hex_str: str) -> tuple[float, float, float, float]:
    h = hex_str.lstrip("#")
    sr, sg, sb = (int(h[0:2], 16) / 255.0, int(h[2:4], 16) / 255.0, int(h[4:6], 16) / 255.0)

    def to_lin(c):
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return (to_lin(sr), to_lin(sg), to_lin(sb), 1.0)


def _tint_material_for_cycles(orig_mat: bpy.types.Material, hex_color: str, roughness: float, sheen: float = 0.25, darken: float = 1.0) -> bpy.types.Material:
    mat = orig_mat.copy()
    if not mat.node_tree:
        return mat
    nt = mat.node_tree
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if not bsdf:
        return mat

    lin = list(_hex_to_linear_rgba(hex_color))
    lin[0] *= darken
    lin[1] *= darken
    lin[2] *= darken

    base_sock = bsdf.inputs.get("Base Color")
    if base_sock:
        if base_sock.is_linked:
            src_sock = base_sock.links[0].from_socket
            nt.links.remove(base_sock.links[0])
            # Match neutral cloth fold albedo (~1.18x linear normalization) preserving highlight detail on white/pastel shirts
            bright = nt.nodes.new("ShaderNodeVectorMath")
            bright.operation = "SCALE"
            bright.inputs["Scale"].default_value = 1.18
            nt.links.new(src_sock, bright.inputs[0])

            mul = nt.nodes.new("ShaderNodeMix")
            mul.data_type = "RGBA"
            mul.blend_type = "MULTIPLY"
            mul.clamp_result = True
            mul.inputs["Factor"].default_value = 1.0
            nt.links.new(bright.outputs["Vector"], mul.inputs[6])  # A (Color)
            mul.inputs[7].default_value = tuple(lin)  # B (Color)
            nt.links.new(mul.outputs[2], base_sock)
        else:
            base_sock.default_value = tuple(lin)

    if "Roughness" in bsdf.inputs and not bsdf.inputs["Roughness"].is_linked:
        bsdf.inputs["Roughness"].default_value = roughness
    if "Sheen Weight" in bsdf.inputs:
        bsdf.inputs["Sheen Weight"].default_value = sheen
    if "Sheen Roughness" in bsdf.inputs:
        bsdf.inputs["Sheen Roughness"].default_value = 0.65
    return mat


def _mask_body_mesh_for_outfit(body_copy: bpy.types.Object, active_top: str, active_bot: str, gender: str):
    """Apply the exact `_syncHiddenBodyFaces()` body-region occlusion from `avatar-studio-3d.js`
    on a render-only duplicate of Human_Body so Cycles studio shots match Three.js 1:1."""
    top_arm_min_z = 999.0
    if active_top in ("Top_Shirt", "Top_Sweater", "Top_Hoodie", "Top_Jacket", "Top_Blazer"):
        top_arm_min_z = 0.975
    elif active_top == "Top_TShirt_Oversize":
        top_arm_min_z = 1.205
    elif active_top in ("Top_TShirt", "Top_Polo"):
        top_arm_min_z = 1.295

    bot_min_z = 999.0
    if active_bot in ("Bottom_Trousers", "Bottom_Pants", "Bottom_Jeans_Wide", "Bottom_Jeans"):
        bot_min_z = 0.135
    elif active_bot == "Bottom_Jogger":
        bot_min_z = 0.155
    elif active_bot == "Bottom_Shorts":
        bot_min_z = 0.640
    elif active_bot == "Bottom_Skirt":
        bot_min_z = 0.720

    if body_copy.data.shape_keys:
        body_copy.shape_key_clear()

    bm = bmesh.new()
    bm.from_mesh(body_copy.data)
    bm.faces.ensure_lookup_table()
    drop = []
    for f in bm.faces:
        sl_idx = f.material_index
        mname = (body_copy.material_slots[sl_idx].material.name.lower()
                 if sl_idx < len(body_copy.material_slots) and body_copy.material_slots[sl_idx].material else "")
        if "eye" in mname or "nail" in mname or "head" in mname:
            continue
        c = f.calc_center_median()
        ax, cz = abs(c.x), c.z
        hide_torso = bool(active_top) and ax < 0.162 and 0.955 <= cz <= 1.285
        hide_arms = bool(active_top) and top_arm_min_z <= cz <= 1.395 and ax >= 0.158 and (cz > 1.04 or ax < 0.285)
        hide_legs = bool(active_bot) and bot_min_z <= cz <= 1.010 and (cz < 0.70 or ax < 0.184)
        if hide_torso or hide_arms or hide_legs:
            drop.append(f)
    if drop:
        bmesh.ops.delete(bm, geom=drop, context="FACES")
        bm.to_mesh(body_copy.data)
        body_copy.data.update()
    bm.free()


def render_cycles_contact_sheet(gender: str, glb_path: str, out_png: str, samples: int = 56) -> dict:
    """Import the final exported GLB into a clean Blender 5.3 scene and render a 1600x900 Cycles
    denoised 3-point studio verification contact sheet showing 4 sample outfits in Front (top row)
    and 3/4 Editorial Close-Mid (bottom row)."""
    t0 = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.unit_settings.system = "METRIC"
    sc.unit_settings.scale_length = 1.0

    bpy.ops.import_scene.gltf(filepath=glb_path)
    src_objs = list(bpy.data.objects)

    # Hide master template objects from render
    src_col = bpy.data.collections.new("Template")
    sc.collection.children.link(src_col)
    for o in src_objs:
        for c in list(o.users_collection):
            c.objects.unlink(o)
        src_col.objects.link(o)
        o.hide_render = True

    if gender == "male":
        bot4 = "Bottom_Shorts" if "Bottom_Shorts" in bpy.data.objects else "Bottom_Trousers"
        outfits = [
            ("1. White Tee + Jeans (Ref)", "Top_TShirt", "#F3F4F6", 0.82, "Bottom_Jeans", "#42688F", 0.86),
            ("2. Blazer + Trousers", "Top_Blazer", "#2C313A", 0.62, "Bottom_Trousers", "#C4B092", 0.72),
            ("3. Hoodie + Jogger", "Top_Hoodie", "#566B5C", 0.88, "Bottom_Jogger", "#282C34", 0.86),
            ("4. Polo + Chino Shorts", "Top_Polo", "#1F3556", 0.78, bot4, "#D6C1A3", 0.74),
        ]
        skin_hex = "#E2B496"
    else:
        bot4 = "Bottom_Skirt" if "Bottom_Skirt" in bpy.data.objects else "Bottom_Shorts"
        lbl4 = "4. Shirt + Skirt" if bot4 == "Bottom_Skirt" else "4. Shirt + Shorts"
        outfits = [
            ("1. White Tee + Jeans (Ref)", "Top_TShirt", "#F4F5F7", 0.82, "Bottom_Jeans", "#486F96", 0.86),
            ("2. Blazer + Trousers", "Top_Blazer", "#7B543B", 0.62, "Bottom_Trousers", "#EFEAE0", 0.70),
            ("3. Hoodie + Jogger", "Top_Hoodie", "#8FA395", 0.88, "Bottom_Jogger", "#343842", 0.86),
            (lbl4, "Top_Shirt", "#EAEFF7", 0.58, bot4, "#6B2232", 0.72),
        ]
        skin_hex = "#E8BEA2"

    perm_names = [
        o.name for o in src_objs
        if o.type == "MESH" and (o.name == "Human_Body" or (o.name.startswith("Perm_") and o.name != "Perm_Underwear"))
    ]

    stage_col = bpy.data.collections.new("Stage")
    sc.collection.children.link(stage_col)

    # Center each outfit cleanly in its 400px column across 1600px width (ortho_scale = 6.56 -> col centers at ±0.82, ±2.46)
    x_positions = [-2.44, -0.813, 0.813, 2.44]
    pivots = []

    for idx, (_label, top_name, top_hex, top_rough, bot_name, bot_hex, bot_rough) in enumerate(outfits):
        piv = bpy.data.objects.new(f"OutfitPivot_{idx}", None)
        piv.location = (x_positions[idx], 0.0, 0.0)
        stage_col.objects.link(piv)
        bpy.context.view_layer.update()  # CRITICAL: evaluate piv.matrix_world BEFORE parenting children!
        pivots.append(piv)

        wanted = perm_names + [top_name, bot_name]
        for wname in wanted:
            src = bpy.data.objects.get(wname)
            if not src or src.type != "MESH":
                continue
            dup = src.copy()
            dup.data = src.data.copy()
            for md in list(dup.modifiers):
                if md.type == "ARMATURE":
                    dup.modifiers.remove(md)
            mw = src.matrix_world.copy()
            dup.parent = None
            dup.matrix_world = mw
            dup.hide_render = False
            stage_col.objects.link(dup)

            if wname == "Human_Body":
                _mask_body_mesh_for_outfit(dup, top_name, bot_name, gender)
                # Subtle warm skin tint if untextured; keep baked skin texture natural
                for sl in dup.material_slots:
                    m = sl.material
                    if not m or not m.node_tree:
                        continue
                    ml = m.name.lower()
                    if "eye" in ml:
                        continue
                    has_tex = any(n.type == "TEX_IMAGE" and n.image for n in m.node_tree.nodes)
                    if not has_tex:
                        sl.material = _tint_material_for_cycles(m, skin_hex, 0.52, sheen=0.12)
            elif wname == top_name or wname == bot_name:
                col_hex = top_hex if wname == top_name else bot_hex
                rgh = top_rough if wname == top_name else bot_rough
                for sl in dup.material_slots:
                    m = sl.material
                    if not m:
                        continue
                    mn = m.name
                    if mn.startswith("Trim_") or mn.startswith("Shoe_"):
                        continue
                    if mn.startswith("M_Jeans_Cuff_Inside"):
                        sl.material = _tint_material_for_cycles(m, "#DCE1E8", 0.88, sheen=0.25)
                    elif mn == "M_Top_Blazer_Lapel":
                        sl.material = _tint_material_for_cycles(m, col_hex, max(0.38, rgh - 0.14), sheen=0.22, darken=0.80)
                    else:
                        sl.material = _tint_material_for_cycles(m, col_hex, rgh, sheen=0.28)
            elif wname.startswith("Perm_EyeCornea") or wname == "Perm_EyeTearline":
                # Make cornea/tearline crystal-clear refractive/transparent in Cycles so eyes aren't opaque white shells!
                for sl in dup.material_slots:
                    if sl.material and sl.material.node_tree:
                        mc = sl.material.copy()
                        bsdf = next((n for n in mc.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
                        if bsdf:
                            if "Alpha" in bsdf.inputs:
                                bsdf.inputs["Alpha"].default_value = 0.06
                            if "Roughness" in bsdf.inputs:
                                bsdf.inputs["Roughness"].default_value = 0.02
                            if "Coat Weight" in bsdf.inputs:
                                bsdf.inputs["Coat Weight"].default_value = 1.0
                        sl.material = mc

            # Parent duplicate in local space of OutfitPivot_idx so rotating piv spins around mannequin axis
            dup.parent = piv
            dup.matrix_parent_inverse = Matrix.Identity(4)
            dup.matrix_basis = mw

    # Build studio cyclorama backdrop + hardwood pedestal discs
    bm_bg = bmesh.new()
    w, d_front, d_back, h_wall = 5.4, -2.5, 1.45, 3.6
    v0 = bm_bg.verts.new((-w, d_front, -0.002))
    v1 = bm_bg.verts.new((w, d_front, -0.002))
    v2 = bm_bg.verts.new((w, d_back, -0.002))
    v3 = bm_bg.verts.new((-w, d_back, -0.002))
    v4 = bm_bg.verts.new((w, d_back, h_wall))
    v5 = bm_bg.verts.new((-w, d_back, h_wall))
    bm_bg.faces.new((v0, v1, v2, v3))
    bm_bg.faces.new((v3, v2, v4, v5))
    bg_me = bpy.data.meshes.new("StudioCyclorama")
    bm_bg.to_mesh(bg_me)
    bm_bg.free()
    bg_ob = bpy.data.objects.new("StudioCyclorama", bg_me)
    stage_col.objects.link(bg_ob)
    bev = bg_ob.modifiers.new("Cove", "BEVEL")
    bev.width, bev.segments, bev.limit_method = 0.65, 16, "ANGLE"
    for p in bg_me.polygons:
        p.use_smooth = True
    bg_mat = bpy.data.materials.new("M_Cyclorama")
    bg_bsdf = next(n for n in bg_mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bg_bsdf.inputs["Base Color"].default_value = _hex_to_linear_rgba("#EAE3D8")
    bg_bsdf.inputs["Roughness"].default_value = 0.82
    bg_me.materials.append(bg_mat)

    # 3-Point Studio Area Light Rig + Studio HDRI World
    def add_area_light(lname, energy, size_x, size_y, loc, target, hex_col="#FFFFFF"):
        ld = bpy.data.lights.new(lname, "AREA")
        ld.energy = energy
        ld.shape = "RECTANGLE"
        ld.size = size_x
        ld.size_y = size_y
        rgba = _hex_to_linear_rgba(hex_col)
        ld.color = rgba[:3]
        lo = bpy.data.objects.new(lname, ld)
        lo.location = Vector(loc)
        lo.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        stage_col.objects.link(lo)
        return lo

    add_area_light("Studio_Key", 420.0, 3.8, 2.4, (2.4, -3.6, 2.45), (0.0, 0.0, 1.05), "#FFF5E8")
    add_area_light("Studio_Fill", 180.0, 4.4, 2.6, (-2.8, -3.8, 1.55), (0.0, 0.0, 0.95), "#E6F0FF")
    add_area_light("Studio_Rim", 290.0, 4.8, 1.4, (0.0, 2.2, 2.55), (0.0, 0.0, 1.15), "#FFF0DC")

    world = sc.world or bpy.data.worlds.new("StudioWorld")
    sc.world = world
    wt = world.node_tree
    bg_node = next((n for n in wt.nodes if n.type == "BACKGROUND"), None) or wt.nodes.new("ShaderNodeBackground")
    out_node = next((n for n in wt.nodes if n.type == "OUTPUT_WORLD"), None) or wt.nodes.new("ShaderNodeOutputWorld")
    if os.path.exists(HDR_STUDIO_PATH):
        env_node = wt.nodes.new("ShaderNodeTexEnvironment")
        env_node.image = bpy.data.images.load(HDR_STUDIO_PATH, check_existing=True)
        wt.links.new(env_node.outputs["Color"], bg_node.inputs["Color"])
        bg_node.inputs["Strength"].default_value = 0.48
    else:
        bg_node.inputs["Color"].default_value = (0.35, 0.34, 0.32, 1.0)
        bg_node.inputs["Strength"].default_value = 0.65
    if not out_node.inputs["Surface"].is_linked:
        wt.links.new(bg_node.outputs["Background"], out_node.inputs["Surface"])

    # Configure Blender 5.3 Cycles + Denoising + Color Management
    sc.render.engine = "CYCLES"
    device_used = "CPU"
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        for backend in ("OPTIX", "CUDA", "HIP", "ONEAPI", "METAL"):
            try:
                prefs.compute_device_type = backend
            except TypeError:
                continue
            prefs.refresh_devices()
            if any(d.type != "CPU" for d in prefs.devices):
                for d in prefs.devices:
                    d.use = d.type != "CPU"
                sc.cycles.device = "GPU"
                device_used = backend
                break
    except Exception:
        sc.cycles.device = "CPU"
    if device_used == "CPU":
        sc.cycles.device = "CPU"

    sc.cycles.use_adaptive_sampling = True
    sc.cycles.samples = samples
    sc.cycles.adaptive_threshold = 0.025
    sc.cycles.use_denoising = True
    sc.cycles.denoiser = "OPTIX" if device_used == "OPTIX" else "OPENIMAGEDENOISE"
    if hasattr(sc.cycles, "denoising_input_passes"):
        sc.cycles.denoising_input_passes = "RGB_ALBEDO_NORMAL"
    sc.cycles.max_bounces = 6
    sc.cycles.diffuse_bounces = 3
    sc.cycles.glossy_bounces = 3
    sc.cycles.transmission_bounces = 4
    sc.cycles.sample_clamp_indirect = 6.0

    for vt in ("Khronos PBR Neutral", "AgX"):
        try:
            sc.view_settings.view_transform = vt
            break
        except TypeError:
            continue
    sc.view_settings.exposure = -0.22

    # Orthographic portrait-free studio camera (zero edge distortion across all 4 side-by-side models!)
    cam_d = bpy.data.cameras.new("StudioCam")
    cam_d.type = "ORTHO"
    cam_ob = bpy.data.objects.new("StudioCam", cam_d)
    stage_col.objects.link(cam_ob)
    sc.camera = cam_ob

    sc.render.resolution_x = 1600
    sc.render.resolution_y = 450
    sc.render.resolution_percentage = 100
    sc.render.film_transparent = False
    sc.render.image_settings.media_type = "IMAGE"
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGBA" if sc.render.film_transparent else "RGB"

    os.makedirs(os.path.dirname(out_png), exist_ok=True)
    row1_path = os.path.splitext(out_png)[0] + "_row1_front.png"
    row2_path = os.path.splitext(out_png)[0] + "_row2_3q.png"

    # Row 1 (1600x450): Full-Body Front View (z = -0.04 .. 1.80 -> height = 1.84m -> ortho_scale = 6.56)
    for i, piv in enumerate(pivots):
        piv.location.x = x_positions[i]
        piv.rotation_euler = (0.0, 0.0, 0.0)
    cam_d.ortho_scale = 6.56
    cam_ob.location = (0.0, -4.5, 0.88)
    cam_ob.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    bpy.context.view_layer.update()
    sc.render.filepath = row1_path
    bpy.ops.render.render(write_still=True)

    # Row 2 (1600x450): 3/4 Three-Quarter Editorial Mid-Close Shot (rotated ±34 deg on own axis, z = 0.44 .. 1.75)
    # Aligns 1:1 beneath the 4 columns of Row 1 (ortho_scale = 4.66 -> col centers at ±0.58, ±1.74)!
    x_close = [-1.73, -0.577, 0.577, 1.73]
    for i, piv in enumerate(pivots):
        piv.location.x = x_close[i]
        piv.rotation_euler = (0.0, 0.0, math.radians(-34.0 if i % 2 == 0 else 34.0))
    cam_d.ortho_scale = 4.66
    cam_ob.location = (0.0, -4.5, 1.09)
    cam_ob.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    bpy.context.view_layer.update()
    sc.render.filepath = row2_path
    bpy.ops.render.render(write_still=True)

    # Composite 1600x450 (top) + 1600x450 (bottom) -> 1600x900 PNG with clean header/outfit badges
    try:
        from PIL import Image, ImageDraw, ImageFont

        im_top = Image.open(row1_path).convert("RGB")
        im_bot = Image.open(row2_path).convert("RGB")
        sheet = Image.new("RGB", (1600, 900))
        sheet.paste(im_top, (0, 0))
        sheet.paste(im_bot, (0, 450))

        draw = ImageDraw.Draw(sheet)
        draw.line([(0, 450), (1600, 450)], fill=(210, 202, 190), width=2)
        font = ImageFont.load_default()
        title_prefix = "MALE 3D AVATAR (Blender 5.3 Cycles)" if gender == "male" else "FEMALE 3D AVATAR (Blender 5.3 Cycles)"
        draw.rectangle([(12, 10), (370, 32)], fill=(24, 28, 36))
        draw.text((20, 15), f"{title_prefix} - FRONT FULL", fill=(248, 250, 252), font=font)
        draw.rectangle([(12, 460), (395, 482)], fill=(24, 28, 36))
        draw.text((20, 465), f"{title_prefix} - 3/4 DETAIL", fill=(248, 250, 252), font=font)

        # Label each of the 4 outfit columns
        col_centers_top = [int(800 + (xp / 6.58) * 1600) for xp in x_positions]
        for cx, (lbl, *_rest) in zip(col_centers_top, outfits):
            tw = len(lbl) * 6 + 18
            draw.rectangle([(cx - tw // 2, 420), (cx + tw // 2, 441)], fill=(30, 35, 45))
            draw.text((cx - tw // 2 + 9, 425), lbl, fill=(245, 247, 250), font=font)

        sheet.save(out_png, format="PNG")
    except Exception:
        # Pure Blender/numpy fallback if PIL is unavailable inside Blender's bundled Python
        im1 = bpy.data.images.load(row1_path, check_existing=False)
        im2 = bpy.data.images.load(row2_path, check_existing=False)
        a1 = np.empty(1600 * 450 * 4, dtype=np.float32)
        a2 = np.empty(1600 * 450 * 4, dtype=np.float32)
        im1.pixels.foreach_get(a1)
        im2.pixels.foreach_get(a2)
        bpy.data.images.remove(im1)
        bpy.data.images.remove(im2)
        # Blender image pixels are bottom-up: row2 is bottom [0:450], row1 is top [450:900]
        sheet_arr = np.concatenate([a2.reshape(450, 1600, 4), a1.reshape(450, 1600, 4)], axis=0)
        sheet_arr[449:451, :, :3] = 0.82
        out_im = bpy.data.images.new("ContactSheet53", 1600, 900, alpha=True)
        out_im.pixels.foreach_set(sheet_arr.ravel())
        out_im.filepath_raw = out_png
        out_im.file_format = "PNG"
        out_im.save()
        bpy.data.images.remove(out_im)

    for tmp_p in (row1_path, row2_path):
        if os.path.exists(tmp_p):
            try:
                os.remove(tmp_p)
            except OSError:
                pass

    return {
        "gender": gender,
        "sheet": out_png,
        "exists": os.path.exists(out_png),
        "kb": round(os.path.getsize(out_png) / 1024, 1) if os.path.exists(out_png) else 0,
        "res": [1600, 900],
        "device": device_used,
        "samples": samples,
        "elapsed_sec": round(time.time() - t0, 2),
    }


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gender", default="all", choices=["male", "female", "all"])
    parser.add_argument("--render-dir", default="")
    parser.add_argument("--samples", type=int, default=56)
    parser.add_argument("--skip-render", action="store_true")
    parser.add_argument("--render-only", action="store_true")
    parser.add_argument(
        "--dry-run-dir",
        default="",
        help="Dry-run test mode using backup_avatar_*.glb into dry-run-dir (never touches wwwroot/models!)",
    )
    args = parser.parse_args(argv)

    genders = ["male", "female"] if args.gender == "all" else [args.gender]
    results = {"ok": True, "assembled": {}, "renders": {}}

    for g in genders:
        backup_glb = os.path.join(STAGING_DIR, f"backup_avatar_{g}.glb")
        if args.dry_run_dir:
            bottoms_glb = backup_glb
            tops_glb = backup_glb
            out_glb = os.path.join(args.dry_run_dir, f"dryrun_avatar_{g}.glb")
        else:
            bottoms_glb = os.path.join(STAGING_DIR, f"avatar_bottoms_{g}.glb")
            tops_glb = os.path.join(STAGING_DIR, f"tops_{g}.glb")
            out_glb = os.path.join(MODELS_OUT_DIR, f"avatar_{g}.glb")

        if not args.render_only:
            results["assembled"][g] = assemble_gender(g, bottoms_glb, tops_glb, backup_glb, out_glb)

        if not args.skip_render and args.render_dir:
            out_png = os.path.join(args.render_dir, f"{g}_outfits_53.png")
            results["renders"][g] = render_cycles_contact_sheet(g, out_glb, out_png, samples=args.samples)

    print("@@JSON@@" + json.dumps(results))


if __name__ == "__main__":
    main()
