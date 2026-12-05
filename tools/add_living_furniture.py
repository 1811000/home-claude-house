"""Add the reference-photo living-room furniture to the house model in Blender.

Run headless from the project folder:
  blender.exe -b plan\house_blender.blend --python tools\add_living_furniture.py

Coordinates match viewer/app_living_empty.js (plan metres: x east, z = plan y south).
Blender mapping, same as build_house_blender.py: X = plan x, Y = -plan z, Z = height.
Sizes are estimates read from the photo; the photo gives no furniture dimensions.
Re-running removes the previous LV_ objects first, so the script is idempotent.
"""
import bpy
import math
import os
from mathutils import Vector

COLL_NAME = "Living_Furniture"
PARENT_NAME = "Home_Claude"
HEX = {
    "cream": "e8e1d2", "grey": "8b8d90", "greyLight": "a9aaaa", "pillowDark": "55585a",
    "mustard": "c79a45", "rug": "b9b9b6", "wood": "c9a276", "woodDark": "6b4f38",
    "taupe": "b9ad9b", "taupeDark": "8f8575", "mat": "4a3b33", "plate": "8a8d8c",
    "plateIn": "6f7372", "green": "4d6b3f", "greenTray": "6f8f4a", "tray": "26262a",
    "black": "1f2124", "blackGlass": "0d0e10", "white": "f1efea", "steel": "c9ced2",
    "pot": "5a4a3e", "leaf": "5f8a4c",
}


def hex_lin(h):
    # sRGB hex -> approximate linear RGB for Blender's Principled BSDF
    return tuple((int(h[i:i + 2], 16) / 255.0) ** 2.2 for i in (0, 2, 4))


MATS = {}


def mat(key):
    if key in MATS:
        return MATS[key]
    m = bpy.data.materials.get("LV_" + key) or bpy.data.materials.new("LV_" + key)
    m.use_nodes = True
    b = m.node_tree.nodes.get("Principled BSDF")
    b.inputs["Base Color"].default_value = (*hex_lin(HEX[key]), 1.0)
    b.inputs["Roughness"].default_value = 0.5 if key in ("steel", "black", "blackGlass") else 0.85
    MATS[key] = m
    return m


# ---- collection setup (replace previous run)
scene = bpy.context.scene
root = bpy.data.collections.get(PARENT_NAME) or scene.collection
coll = bpy.data.collections.get(COLL_NAME)
if coll is None:
    coll = bpy.data.collections.new(COLL_NAME)
if root.children.get(coll.name) is None:
    root.children.link(coll)
for o in list(coll.objects):
    bpy.data.objects.remove(o, do_unlink=True)


def link_here(o):
    for c in list(o.users_collection):
        c.objects.unlink(o)
    coll.objects.link(o)
    return o


def bbox(name, x0, x1, z0, z1, y0, y1, m):
    # plan-space box: x0..x1 east, z0..z1 plan-south, y0..y1 height
    bpy.ops.mesh.primitive_cube_add(size=1, location=((x0 + x1) / 2, -(z0 + z1) / 2, (y0 + y1) / 2))
    o = bpy.context.active_object
    o.name = name
    o.scale = (x1 - x0, z1 - z0, y1 - y0)
    o.data.materials.append(m)
    return link_here(o)


def cyl(name, cx, cz, r, y0, y1, m, verts=28):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=y1 - y0,
                                        location=(cx, -cz, (y0 + y1) / 2))
    o = bpy.context.active_object
    o.name = name
    o.data.materials.append(m)
    return link_here(o)


def group(name_prefix, ox, oz, rot_deg=0.0, yb=0.0):
    """Local-frame helpers like viewer placeG(): local +z is south (plan y), rot in degrees about vertical axis."""
    th = math.radians(rot_deg)
    swap = abs(((rot_deg % 180) + 180) % 180 - 90) < 1e-6
    counter = [0]

    def world(lx, lz):
        return (ox + lx * math.cos(th) + lz * math.sin(th),
                oz - lx * math.sin(th) + lz * math.cos(th))

    def P(w, h, d, x, y, z, key):
        cx, cz = world(x, z)
        ww, dd = (d, w) if swap else (w, d)
        counter[0] += 1
        return bbox(f"{name_prefix}_{counter[0]:02d}", cx - ww / 2, cx + ww / 2, cz - dd / 2, cz + dd / 2,
                    yb + y, yb + y + h, mat(key))

    def C(r, h, x, y, z, key, seg=28):
        cx, cz = world(x, z)
        counter[0] += 1
        return cyl(f"{name_prefix}_{counter[0]:02d}", cx, cz, r, yb + y, yb + y + h, mat(key), seg)

    return P, C


# ================= living zone =================
# rug under the seating (2.0 x 2.9)
P, C = group("LV_rug", 0, 0)
P(2.0, 0.012, 2.9, 1.845, 0.0004, 2.075, "rug")

# L-shaped cream sofa, origin (0.125, 0.125) as in lSofaPhoto()
P, C = group("LV_sofa", 0.125, 0.125)
P(0.92, 0.24, 2.05, 0.46, 0.06, 1.025, "cream")          # long arm base
P(1.70, 0.24, 0.95, 0.85, 0.06, 2.525, "cream")          # chaise base
P(0.22, 0.50, 3.00, 0.11, 0.30, 1.50, "cream")           # back along west wall
P(0.70, 0.50, 0.22, 0.57, 0.30, 0.11, "cream")           # back at north end
P(0.68, 0.15, 0.88, 0.56, 0.30, 0.66, "cream")           # seat cushions, long arm
P(0.68, 0.15, 0.88, 0.56, 0.30, 1.56, "cream")
P(0.68, 0.15, 0.90, 0.56, 0.30, 2.50, "cream")           # corner seat
P(0.76, 0.15, 0.90, 1.30, 0.30, 2.50, "cream")           # chaise seat
for z in (0.75, 1.55, 2.45):
    P(0.14, 0.42, 0.70, 0.32, 0.45, z, "cream")          # back cushions
P(0.38, 0.38, 0.12, 0.40, 0.45, 0.33, "pillowDark")      # scatter cushions
P(0.38, 0.38, 0.12, 0.74, 0.45, 0.33, "mustard")
P(0.12, 0.38, 0.38, 0.33, 0.46, 1.32, "pillowDark")
P(0.40, 0.12, 0.28, 0.50, 0.45, 2.40, "mustard")
P(0.40, 0.12, 0.28, 1.22, 0.45, 2.40, "pillowDark")

# two round-back grey armchairs in front of the window (north wall), origins (1.685, 0.43) and (2.315, 0.43)
for i, ox in enumerate((1.685, 2.315)):
    P, C = group(f"LV_armchair{i + 1}", ox, 0.43)
    for sx in (-1, 1):
        for sz in (-1, 1):
            C(0.014, 0.30, sx * 0.22, 0.0, sz * 0.20, "woodDark", 8)
    P(0.58, 0.14, 0.52, 0, 0.30, 0.02, "grey")
    P(0.48, 0.07, 0.42, 0, 0.44, 0.05, "greyLight")
    P(0.58, 0.40, 0.12, 0, 0.44, -0.22, "grey")          # back (simplified from the round back)

# coffee table with green and dark trays, origin (1.825, 1.575)
P, C = group("LV_coffee", 1.825, 1.575)
P(0.62, 0.40, 1.20, 0, 0.0, 0.0, "wood")
C(0.15, 0.025, 0, 0.40, -0.33, "greenTray", 32)
C(0.125, 0.006, 0, 0.425, -0.33, "green", 32)
P(0.26, 0.03, 0.26, 0, 0.40, 0.24, "tray")

# TV console along the east wall, front faces west (rot -90), origin (3.635, 2.075)
P, C = group("LV_tvconsole", 3.635, 2.075, -90)
for sx in (-1, 1):
    for sz in (-1, 1):
        P(0.04, 0.10, 0.04, sx * 0.9, 0.0, sz * 0.15, "black")
P(2.0, 0.32, 0.4, 0, 0.10, 0, "wood")

# wall-hung TV, origin (3.808, 2.075), rot -90, bottom at 0.95 m
P, C = group("LV_tv", 3.808, 2.075, -90, yb=0.95)
P(1.45, 0.82, 0.045, 0, 0.0, 0, "blackGlass")

# wall AC unit high on the east wall, north end, origin (3.725, 0.95), rot -90, bottom at 2.1 m
P, C = group("LV_ac", 3.725, 0.95, -90, yb=2.10)
P(0.80, 0.26, 0.22, 0, 0.0, 0, "white")
P(0.50, 0.02, 0.01, 0, 0.12, 0.115, "greyLight")

# round side table with plant, origin (3.52, 3.625)
P, C = group("LV_side", 3.52, 3.625)
C(0.22, 0.45, 0, 0.0, 0, "greyLight", 36)
C(0.12, 0.15, 0, 0.45, 0, "pot", 24)
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.20, location=(3.52, -3.625, 0.85))
pl = bpy.context.active_object
pl.name = "LV_plant_leaves"
pl.data.materials.append(mat("leaf"))
link_here(pl)

# ================= dining zone =================
# table 1.5 x 0.9, origin (1.425, 4.345)
DX, DZ = 1.425, 4.345
P, C = group("LV_dining", DX, DZ)
P(1.50, 0.035, 0.90, 0, 0.715, 0, "taupe")
for lx in (-0.70, 0.70):
    for lz in (-0.40, 0.40):
        P(0.05, 0.715, 0.05, lx, 0.0, lz, "taupeDark")
for sx, sz in [(-0.43, -0.19), (0.45, -0.19), (-0.43, 0.19), (0.45, 0.19)]:
    P(0.40, 0.006, 0.28, sx, 0.75, sz, "mat")              # placemat
    C(0.12, 0.012, sx, 0.756, sz, "plate", 28)
    C(0.075, 0.016, sx, 0.768, sz, "plateIn", 24)
C(0.04, 0.13, 0, 0.75, 0, "green", 16)                    # vase


def dining_chair(i, cx, cz, deg):
    P, C = group(f"LV_chair{i}", cx, cz, deg)
    P(0.50, 0.10, 0.48, 0, 0.43, 0, "grey")                # seat
    P(0.50, 0.42, 0.07, 0, 0.50, -0.22, "grey")            # back
    for sx in (-1, 1):
        P(0.06, 0.20, 0.34, sx * 0.25, 0.50, -0.04, "grey")  # arms
    for sx in (-1, 1):
        for sz in (-1, 1):
            P(0.03, 0.43, 0.03, sx * 0.20, 0.0, sz * 0.19, "woodDark")


CHAIRS = [(DX - 0.40, 3.74, 0), (DX + 0.40, 3.74, 0),
          (DX - 0.40, 4.945, 180), (DX + 0.40, 4.945, 180),
          (0.525, DZ, 90), (2.325, DZ, -90)]
for i, (cx, cz, deg) in enumerate(CHAIRS, 1):
    dining_chair(i, cx, cz, deg)

# ================= report and render =================
bpy.context.view_layer.update()
made = list(coll.objects)
print(f"[add_living_furniture] created {len(made)} objects in '{COLL_NAME}'")

# bounds check: living clear rect is x 0.125..3.835, plan z 0.125..5.635 -> Blender X 0.125..3.835, Y -5.635..-0.125
out_of_room = []
for o in made:
    for corner in o.bound_box:
        wc = o.matrix_world @ Vector(corner)
        if not (0.10 <= wc.x <= 3.86 and -5.66 <= wc.y <= -0.10):
            out_of_room.append((o.name, round(wc.x, 3), round(-wc.y, 3)))
            break
print(f"[add_living_furniture] objects reaching outside the living rect: {len(out_of_room)}")
for item in out_of_room[:12]:
    print("   ", item)

blend_dir = os.path.dirname(bpy.data.filepath)
scene.render.resolution_x = 960
scene.render.resolution_y = 540
scene.render.resolution_percentage = 100
if scene.render.engine == "CYCLES":
    scene.cycles.samples = 48
for cam_name, fname in (("CamTop", "living_furnished_top.png"), ("CamIso", "living_furnished_iso.png")):
    cam = bpy.data.objects.get(cam_name)
    if cam is None:
        print("[add_living_furniture] missing camera", cam_name)
        continue
    scene.camera = cam
    scene.render.filepath = os.path.join(blend_dir, fname)
    bpy.ops.render.render(write_still=True)
    print("[add_living_furniture] rendered", scene.render.filepath)

bpy.ops.wm.save_mainfile()
print("[add_living_furniture] saved", bpy.data.filepath)
