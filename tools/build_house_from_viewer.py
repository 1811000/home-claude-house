"""Rebuild the three.js viewer scene (viewer/app.js, build 23) inside Blender.

The source of truth is a JSON dump of the live three.js scene (window.__house.scene), made by
loading viewer/ in a headless browser. The dump holds, for every mesh, its world-space vertices,
normals, UVs and triangle indices, its material parameters and canvas textures, and the lights,
renderer settings and the eight camera presets. This script turns that into a Blender scene.

Coordinate mapping: three (x, y, z) with Y up  ->  Blender (x, -z, y) with Z up. Metres throughout.

Run:
  blender -b --factory-startup --python tools/build_house_from_viewer.py -- <scene.json>

Environment overrides (optional):
  VIEWER_RENDER_VIEWS   comma list of camera presets (0-based, as in viewer VIEWS) to render, default "0,3,5,7"
  VIEWER_SAMPLES        Cycles samples, default 64
  VIEWER_POINT_SCALE    multiplier on the ceiling-lamp light power, default 1.0

Outputs: plan/house_viewer_match.blend and plan/viewer_match_view<N>.png
"""
import base64
import json
import math
import os
import sys
import tempfile

import bpy
import numpy as np
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, ".."))
PLAN_DIR = os.path.join(ROOT, "plan")
OUT_BLEND = os.path.join(PLAN_DIR, "house_viewer_match.blend")

ARGV = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
if not ARGV:
    raise SystemExit("usage: blender -b --python build_house_from_viewer.py -- <scene.json>")
SCENE_JSON = os.path.abspath(ARGV[0])

RENDER_VIEWS = [v.strip() for v in os.environ.get("VIEWER_RENDER_VIEWS", "0,3,5,7").split(",") if v.strip()]
SAMPLES = int(os.environ.get("VIEWER_SAMPLES", "64"))
POINT_SCALE = float(os.environ.get("VIEWER_POINT_SCALE", "1.0"))
RES_X, RES_Y = 1280, 800
TMP = tempfile.mkdtemp(prefix="viewer_match_")

# three.js constants from viewer/app.js
EXPOSURE = 0.95                      # renderer.toneMappingExposure
ENV_INTENSITY = 0.55                 # scene.environmentIntensity
SKY = {                              # skyU colours (hex)
    "cTop": 0x33508F,
    "cMid": 0xE48F86,
    "cHorizon": 0xFFC57D,
    "cGround": 0x6D5A45,
}
POINT_W_PER_CD = 4.0 * math.pi       # three candela -> Blender watts (radiant intensity = P / 4pi)


def srgb_to_linear_channel(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_linear(h):
    """three.js Color.getHex() (sRGB) -> Blender scene-linear RGB tuple."""
    return tuple(srgb_to_linear_channel(((h >> s) & 255) / 255.0) for s in (16, 8, 0))


def three_to_blender(p):
    return Vector((p[0], -p[2], p[1]))


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def mix(a, b, t):
    return a + (b - a) * t


# ---------------------------------------------------------------------------------------------
# scene
# ---------------------------------------------------------------------------------------------
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

with open(SCENE_JSON, "r", encoding="utf-8") as fh:
    DATA = json.load(fh)

print(f"[viewer] meshes={len(DATA['meshes'])} lights={len(DATA['lights'])} "
      f"materials={len(DATA['materials'])} textures={len(DATA['textures'])}")


# ---------------------------------------------------------------------------------------------
# colour management, matching the viewer's renderer (ACES filmic, exposure 0.95)
# ---------------------------------------------------------------------------------------------
VIEW_TRANSFORM = None
for cand in ("ACES 2.0", "ACES 1.3", "ACES", "AgX"):
    try:
        scene.view_settings.view_transform = cand
        VIEW_TRANSFORM = cand
        break
    except TypeError:
        continue
if VIEW_TRANSFORM is None:
    raise SystemExit("no ACES or AgX view transform available in this Blender build")
scene.view_settings.look = "None"
# three.js toneMappingExposure multiplies linear light before tone mapping; Blender exposure is in stops
scene.view_settings.exposure = math.log2(EXPOSURE)
print(f"[viewer] view transform: {VIEW_TRANSFORM}")

scene.render.engine = "CYCLES"
scene.cycles.device = "CPU"
scene.cycles.samples = SAMPLES
scene.cycles.use_denoising = True
scene.render.resolution_x = RES_X
scene.render.resolution_y = RES_Y
scene.render.resolution_percentage = 100
scene.render.film_transparent = False


# ---------------------------------------------------------------------------------------------
# textures and materials
# ---------------------------------------------------------------------------------------------
IMAGE_CACHE = {}


def load_texture_image(tid):
    if tid in IMAGE_CACHE:
        return IMAGE_CACHE[tid]
    tex = DATA["textures"][tid]
    if not tex.get("url"):
        IMAGE_CACHE[tid] = None
        return None
    raw = base64.b64decode(tex["url"].split(",", 1)[1])
    path = os.path.join(TMP, f"{tid}.png")
    with open(path, "wb") as fh:
        fh.write(raw)
    img = bpy.data.images.load(path, check_existing=False)
    img.colorspace_settings.name = "sRGB"
    IMAGE_CACHE[tid] = img
    return img


def make_uv_mapping(nodes, links, tex):
    """uv -> (uv * repeat + offset) -> image texture vector, as three.js applies texture.repeat/offset."""
    uvn = nodes.new("ShaderNodeUVMap")
    uvn.uv_map = "UVMap"
    mp = nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (tex["repeat"][0], tex["repeat"][1], 1.0)
    mp.inputs["Location"].default_value = (tex["offset"][0], tex["offset"][1], 0.0)
    links.new(uvn.outputs["UV"], mp.inputs["Vector"])
    return mp


def image_node(nodes, img, tid, mapping_out, links):
    tn = nodes.new("ShaderNodeTexImage")
    tn.image = img
    tex = DATA["textures"][tid]
    tn.extension = "EXTEND" if tex.get("wrapS") == 1001 else "REPEAT"
    links.new(mapping_out, tn.inputs["Vector"])
    return tn


MATERIAL_CACHE = {}


def build_material(mid):
    if mid in MATERIAL_CACHE:
        return MATERIAL_CACHE[mid]
    m = DATA["materials"][mid]
    mat = bpy.data.materials.new(f"V{mid}_{m['ctor']}")
    mat.use_nodes = True
    nt = mat.node_tree
    nodes, links = nt.nodes, nt.links
    nodes.clear()
    out = nodes.new("ShaderNodeOutputMaterial")
    out.location = (600, 0)
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (250, 0)
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    col = hex_linear(m["color"]) if m["color"] is not None else (1.0, 1.0, 1.0)
    bsdf.inputs["Base Color"].default_value = (*col, 1.0)
    # the dump omits keys that are undefined in three.js (e.g. ShaderMaterial has no roughness)
    rough = m.get("roughness")
    metal = m.get("metalness")
    bsdf.inputs["Roughness"].default_value = rough if rough is not None else 0.5
    bsdf.inputs["Metallic"].default_value = metal if metal is not None else 0.0

    # MeshBasicMaterial (unlit, used for the translucent black overlays) -> black, alpha only
    if m["type"] == "MeshBasicMaterial":
        bsdf.inputs["Base Color"].default_value = (0.0, 0.0, 0.0, 1.0)
        bsdf.inputs["Roughness"].default_value = 1.0

    if m.get("emissive") and m.get("emissive") != 0:
        bsdf.inputs["Emission Color"].default_value = (*hex_linear(m["emissive"]), 1.0)
        bsdf.inputs["Emission Strength"].default_value = m.get("emissiveIntensity") or 1.0

    if m.get("transparent") or (m.get("opacity") is not None and m["opacity"] < 1.0):
        bsdf.inputs["Alpha"].default_value = m["opacity"] if m["opacity"] is not None else 1.0
        try:
            mat.surface_render_method = "BLENDED"
        except (AttributeError, TypeError):
            pass

    # colour map (multiplied by the material colour, as three.js does)
    if m.get("map") and DATA["textures"].get(m["map"], {}).get("url"):
        img = load_texture_image(m["map"])
        tex = DATA["textures"][m["map"]]
        mp = make_uv_mapping(nodes, links, tex)
        tn = image_node(nodes, img, m["map"], mp.outputs["Vector"], links)
        tn.location = (-250, 200)
        if m["color"] not in (None, 0xFFFFFF):
            mix_node = nodes.new("ShaderNodeMix")
            mix_node.data_type = "RGBA"
            mix_node.blend_type = "MULTIPLY"
            mix_node.inputs["Factor"].default_value = 1.0
            rgba_in = [s for s in mix_node.inputs if s.type == "RGBA" and s.enabled]
            rgba_out = [s for s in mix_node.outputs if s.type == "RGBA" and s.enabled]
            links.new(tn.outputs["Color"], rgba_in[0])
            rgba_in[1].default_value = (*col, 1.0)
            links.new(rgba_out[0], bsdf.inputs["Base Color"])
        else:
            links.new(tn.outputs["Color"], bsdf.inputs["Base Color"])

    # bump map (three.js bumpMap is a height field; bumpScale is its strength)
    if m.get("bumpMap") and DATA["textures"].get(m["bumpMap"], {}).get("url"):
        img = load_texture_image(m["bumpMap"])
        tex = DATA["textures"][m["bumpMap"]]
        mp = make_uv_mapping(nodes, links, tex)
        tn = image_node(nodes, img, m["bumpMap"], mp.outputs["Vector"], links)
        tn.location = (-250, -150)
        bump = nodes.new("ShaderNodeBump")
        bump.location = (0, -200)
        bump.inputs["Strength"].default_value = min(max((m.get("bumpScale") or 1.0) * 0.25, 0.0), 1.0)
        bump.inputs["Distance"].default_value = 0.02
        links.new(tn.outputs["Color"], bump.inputs["Height"])
        links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    MATERIAL_CACHE[mid] = mat
    return mat


# ---------------------------------------------------------------------------------------------
# collections and meshes
# ---------------------------------------------------------------------------------------------
COLLECTIONS = {}
GROUP_OBJECTS = {}      # viewer group name -> [objects], used to reproduce the per-view toggles


def collection_for(name):
    if name in COLLECTIONS:
        return COLLECTIONS[name]
    col = bpy.data.collections.new(name)
    scene.collection.children.link(col)
    COLLECTIONS[name] = col
    return col


def build_mesh(idx, md):
    mids = md["mats"]
    if all(DATA["materials"][mid]["type"] == "ShaderMaterial" for mid in mids):
        return None  # the viewer's sky dome: replaced by the world below

    P = np.asarray(md["P"], dtype=np.float64).reshape(-1, 3)
    Pb = np.stack([P[:, 0], -P[:, 2], P[:, 1]], axis=1)
    faces = np.asarray(md["I"], dtype=np.int64).reshape(-1, 3)

    # the viewer's toggleable groups (roof, ceil, furn, lamps, walls, floors, glass, fixtures) are the
    # top-level ancestors of each mesh; the dump records which one (null = not inside a group)
    group = md.get("group") or "ungrouped"
    name = f"{group}_{idx:03d}"
    me = bpy.data.meshes.new(name)
    me.from_pydata(Pb.tolist(), [], faces.tolist())

    if md.get("N"):
        N = np.asarray(md["N"], dtype=np.float64).reshape(-1, 3)
        Nb = np.stack([N[:, 0], -N[:, 2], N[:, 1]], axis=1)
        me.polygons.foreach_set("use_smooth", np.ones(len(me.polygons), dtype=np.bool_))
        try:
            me.normals_split_custom_set_from_vertices(Nb.tolist())
        except AttributeError:
            pass

    if md.get("UV"):
        UV = np.asarray(md["UV"], dtype=np.float64).reshape(-1, 2)
        uvl = me.uv_layers.new(name="UVMap")
        loop_v = np.zeros(len(me.loops), dtype=np.int32)
        me.loops.foreach_get("vertex_index", loop_v)
        uvl.data.foreach_set("uv", UV[loop_v].ravel())

    slot_mats = []
    for mid in mids:
        mat = build_material(mid)
        me.materials.append(mat)
        slot_mats.append(mid)

    if md.get("groups") and len(mids) > 1:
        poly_mat = np.zeros(len(me.polygons), dtype=np.int32)
        for g in md["groups"]:
            f0 = g["start"] // 3
            f1 = (g["start"] + g["count"]) // 3
            poly_mat[f0:f1] = g["materialIndex"]
        me.polygons.foreach_set("material_index", poly_mat)

    me.update(calc_edges=True)
    ob = bpy.data.objects.new(name, me)
    collection_for(group).objects.link(ob)
    GROUP_OBJECTS.setdefault(group, []).append(ob)
    ob.hide_render = not md.get("visible", True)
    ob.hide_viewport = not md.get("visible", True)
    try:
        ob.visible_shadow = bool(md.get("castShadow"))
    except AttributeError:
        pass
    return ob


mesh_count = 0
for i, md in enumerate(DATA["meshes"]):
    if build_mesh(i, md) is not None:
        mesh_count += 1
print(f"[viewer] built {mesh_count} mesh objects")

# shadow casting statistics, so mismatches are visible in the log
cast = sum(1 for md in DATA["meshes"] if md.get("castShadow"))
recv = sum(1 for md in DATA["meshes"] if md.get("receiveShadow"))
print(f"[viewer] castShadow={cast} receiveShadow={recv} of {len(DATA['meshes'])}")


# ---------------------------------------------------------------------------------------------
# lights
# ---------------------------------------------------------------------------------------------
sun_light = next(L for L in DATA["lights"] if L["type"] == "DirectionalLight")
sun_dir_three = np.asarray(sun_light["pos"], float) - np.asarray(sun_light["target"], float)
sun_dir_three /= np.linalg.norm(sun_dir_three)

for k, L in enumerate(DATA["lights"]):
    if L["type"] == "DirectionalLight":
        data = bpy.data.lights.new("ViewerSun", "SUN")
        data.energy = L["intensity"]
        data.color = hex_linear(L["color"])
        data.angle = math.radians(0.6)
        ob = bpy.data.objects.new("ViewerSun", data)
        ob.location = three_to_blender(L["pos"])
        d = (three_to_blender(L["target"]) - ob.location).normalized()
        ob.rotation_mode = "QUATERNION"
        ob.rotation_quaternion = Vector((0.0, 0.0, -1.0)).rotation_difference(d)
        collection_for("Lights").objects.link(ob)
    elif L["type"] == "PointLight":
        data = bpy.data.lights.new(f"ViewerLamp_{k:02d}", "POINT")
        data.energy = L["intensity"] * POINT_W_PER_CD * POINT_SCALE
        data.color = hex_linear(L["color"])
        data.shadow_soft_size = 0.05
        data.use_shadow = False        # three.js point lights do not cast shadows here
        ob = bpy.data.objects.new(f"ViewerLamp_{k:02d}", data)
        ob.location = three_to_blender(L["pos"])
        collection_for("Lights").objects.link(ob)


# ---------------------------------------------------------------------------------------------
# sky: the viewer's gradient dome, baked to an equirectangular HDR for world lighting + background
# ---------------------------------------------------------------------------------------------
def build_sky_image():
    W, H = 1024, 512
    cTop, cMid, cHorizon, cGround = (np.array(hex_linear(SKY[k])) for k in ("cTop", "cMid", "cHorizon", "cGround"))
    sun_col = np.array(hex_linear(sun_light["color"]))

    u = (np.arange(W) + 0.5) / W
    v = (np.arange(H) + 0.5) / H
    U, V = np.meshgrid(u, v)
    az = (0.5 - U) * 2.0 * np.pi           # Blender equirectangular: u = 0.5 - atan2(y, x) / 2pi
    el = (V - 0.5) * np.pi                 # v = 0.5 + asin(z) / pi
    bx = np.cos(el) * np.cos(az)
    by = np.cos(el) * np.sin(az)
    bz = np.sin(el)
    tx, ty, tz = bx, bz, -by               # blender -> three direction
    h = ty

    t1 = smoothstep(0.0, 0.2, h)[..., None]
    t2 = smoothstep(0.14, 0.9, h)[..., None]
    col_up = mix(mix(cHorizon, cMid, t1), cTop, t2)
    t3 = smoothstep(0.0, -0.25, h)[..., None]
    col_dn = mix(cHorizon * 0.8, cGround, t3)
    col = np.where((h >= 0.0)[..., None], col_up, col_dn)

    s = np.maximum(tx * sun_dir_three[0] + ty * sun_dir_three[1] + tz * sun_dir_three[2], 0.0)
    glow = s ** 5 * 0.30 + s ** 48 * 0.70 + s ** 700 * 5.0
    col = col + sun_col * glow[..., None]

    rgba = np.ones((H, W, 4), dtype=np.float32)
    rgba[..., :3] = col.astype(np.float32)
    img = bpy.data.images.new("viewer_sky_raw", W, H, alpha=True, float_buffer=True)
    img.pixels.foreach_set(rgba.ravel())
    path = os.path.join(TMP, "viewer_sky.exr")
    img.filepath_raw = path
    img.file_format = "OPEN_EXR"
    img.save()
    bpy.data.images.remove(img)
    return bpy.data.images.load(path, check_existing=False)


world = bpy.data.worlds.new("ViewerWorld")
scene.world = world
world.use_nodes = True
wnodes, wlinks = world.node_tree.nodes, world.node_tree.links
wnodes.clear()
sky_img = build_sky_image()
env = wnodes.new("ShaderNodeTexEnvironment")
env.image = sky_img
env.location = (-600, 0)
bg_light = wnodes.new("ShaderNodeBackground")          # lighting (environmentIntensity)
bg_light.inputs["Strength"].default_value = ENV_INTENSITY
bg_cam = wnodes.new("ShaderNodeBackground")            # visible backdrop (the sky dome is drawn at full strength)
bg_cam.inputs["Strength"].default_value = 1.0
lp = wnodes.new("ShaderNodeLightPath")
lp.location = (-600, 300)
mix_sh = wnodes.new("ShaderNodeMixShader")
mix_sh.location = (200, 0)
wout = wnodes.new("ShaderNodeOutputWorld")
wout.location = (450, 0)
wlinks.new(env.outputs["Color"], bg_light.inputs["Color"])
wlinks.new(env.outputs["Color"], bg_cam.inputs["Color"])
wlinks.new(lp.outputs["Is Camera Ray"], mix_sh.inputs["Fac"])
wlinks.new(bg_light.outputs["Background"], mix_sh.inputs[1])
wlinks.new(bg_cam.outputs["Background"], mix_sh.inputs[2])
wlinks.new(mix_sh.outputs["Shader"], wout.inputs["Surface"])


# ---------------------------------------------------------------------------------------------
# cameras: viewer presets 1..8 (pos, target, vertical fov)
# ---------------------------------------------------------------------------------------------
cams = {}
VIEW_VIS = {}           # view key -> {group: bool}, from the viewer's goView() toggles
for key in sorted(DATA["views"], key=lambda s: int(s)):
    view = DATA["views"][key]
    if not isinstance(view, dict):
        continue
    VIEW_VIS[key] = view.get("vis", {})
    cdata = bpy.data.cameras.new(f"ViewCam{key}")
    cdata.sensor_fit = "VERTICAL"
    cdata.sensor_height = 24.0
    cdata.lens = (cdata.sensor_height / 2.0) / math.tan(math.radians(view["fov"]) / 2.0)
    cdata.clip_start = 0.05
    cdata.clip_end = 500.0
    ob = bpy.data.objects.new(f"View{key}", cdata)
    ob.location = three_to_blender(view["pos"])
    d = (three_to_blender(view["target"]) - ob.location).normalized()
    ob.rotation_mode = "QUATERNION"
    ob.rotation_quaternion = d.to_track_quat("-Z", "Y")
    collection_for("Cameras").objects.link(ob)
    cams[key] = ob
scene.camera = cams.get("0") or next(iter(cams.values()))


# ---------------------------------------------------------------------------------------------
# save and render
# ---------------------------------------------------------------------------------------------
os.makedirs(PLAN_DIR, exist_ok=True)
bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND)
print(f"[viewer] saved {OUT_BLEND}")

def apply_view_visibility(key):
    """Show/hide each viewer group the way goView(key) does. Groups not listed stay visible."""
    vis = VIEW_VIS.get(key, {})
    for group, objs in GROUP_OBJECTS.items():
        if group not in vis:
            continue
        for ob in objs:
            ob.hide_render = not vis[group]
            ob.hide_viewport = not vis[group]


for key in RENDER_VIEWS:
    if key not in cams:
        print(f"[viewer] skip unknown view {key}")
        continue
    apply_view_visibility(key)
    scene.camera = cams[key]
    scene.render.filepath = os.path.join(PLAN_DIR, f"viewer_match_view{key}.png")
    bpy.ops.render.render(write_still=True)
    print(f"[viewer] rendered view {key} -> {scene.render.filepath}")

print("[viewer] done")
