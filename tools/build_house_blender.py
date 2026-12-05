"""Rebuild the Home_Claude ground floor (plan/plan.json) as a 3D model in Blender.

Run (background, no UI):
  blender -b --factory-startup -P tools/build_house_blender.py

Coordinates: plan x -> Blender X, plan y (page-down) -> Blender -Y, so the
Blender top view matches plan/plan.svg orientation.

Outputs (in plan/):
  house_blender.blend, blender_iso.png, blender_top.png
"""
import bpy
import bmesh
import json
import math
import os
from mathutils import Vector

PLAN_DIR = r"C:\Users\AsserSameh\Downloads\Home_Claude\plan"
PLAN_JSON = os.path.join(PLAN_DIR, "plan.json")
WALL_H = 2.8  # ASSUMED ceiling height: not written on the plan
RENDER_W, RENDER_H = 1600, 1000
SAMPLES = 64

with open(PLAN_JSON, encoding="utf-8") as f:
    plan = json.load(f)

for ob in list(bpy.data.objects):
    bpy.data.objects.remove(ob, do_unlink=True)

scene = bpy.context.scene
COLL = bpy.data.collections.new("Home_Claude")
scene.collection.children.link(COLL)


# ---------------------------------------------------------------- materials
_mat_cache = {}


def material(key, rgb, rough=0.6, metal=0.0, glass=False):
    if key in _mat_cache:
        return _mat_cache[key]
    m = bpy.data.materials.new(key)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*rgb, 1.0)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if glass:
        b.inputs["Transmission Weight"].default_value = 1.0
        b.inputs["Roughness"].default_value = 0.05
        b.inputs["IOR"].default_value = 1.45
    _mat_cache[key] = m
    return m


M = {
    "wall_ext": material("wall_ext", (0.93, 0.91, 0.86), 0.8),
    "wall_int": material("wall_int", (0.97, 0.97, 0.96), 0.8),
    "tile": material("tile", (0.78, 0.76, 0.72), 0.35),
    "door": material("door_wood", (0.42, 0.27, 0.16), 0.5),
    "glass": material("glass", (0.72, 0.87, 0.97), 0.05, glass=True),
    "column": material("column", (0.9, 0.9, 0.89), 0.6),
    "cabinet": material("cabinet", (0.86, 0.82, 0.74), 0.6),
    "worktop": material("worktop", (0.09, 0.09, 0.10), 0.25),
    "white_app": material("white_appliance", (0.93, 0.93, 0.92), 0.4),
    "stainless": material("stainless", (0.7, 0.72, 0.74), 0.3, metal=1.0),
    "pipe": material("pipe", (0.09, 0.37, 0.65), 0.4),
}
FLOOR_RGB = {
    "marble": (0.88, 0.87, 0.84),
    "wood": (0.62, 0.44, 0.27),
    "tile": (0.78, 0.76, 0.72),
    "stone": (0.55, 0.55, 0.53),
}


# ---------------------------------------------------------------- finishes
# All colours and finishes below are DESIGN CHOICES (the plan does not state any).
def paint(key, rgb, rough=0.75):
    return material(key, rgb, rough)


def _setup_coords(m):
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])
    return nt, bsdf, mp


def brick_floor(key, c1, c2, grout, bw, rh, mortar, offset=0.0, rough=0.35):
    """Planks (offset 0.5) or tiles (offset 0) from the Brick texture, sizes in metres."""
    m = bpy.data.materials.new(key)
    m.use_nodes = True
    nt, bsdf, mp = _setup_coords(m)
    br = nt.nodes.new("ShaderNodeTexBrick")
    br.offset = offset
    br.offset_frequency = 2
    br.squash = 1.0
    br.inputs["Color1"].default_value = (*c1, 1)
    br.inputs["Color2"].default_value = (*c2, 1)
    br.inputs["Mortar"].default_value = (*grout, 1)
    br.inputs["Scale"].default_value = 1.0
    br.inputs["Mortar Size"].default_value = mortar
    br.inputs["Mortar Smooth"].default_value = 0.1
    br.inputs["Bias"].default_value = 0.0
    br.inputs["Brick Width"].default_value = bw
    br.inputs["Row Height"].default_value = rh
    nt.links.new(mp.outputs["Vector"], br.inputs["Vector"])
    nt.links.new(br.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = rough
    return m


def marble_floor(key, light, vein, rough=0.12):
    m = bpy.data.materials.new(key)
    m.use_nodes = True
    nt, bsdf, mp = _setup_coords(m)
    wv = nt.nodes.new("ShaderNodeTexWave")
    wv.wave_type = "BANDS"
    wv.bands_direction = "DIAGONAL"
    wv.inputs["Scale"].default_value = 1.1
    wv.inputs["Distortion"].default_value = 9.0
    wv.inputs["Detail"].default_value = 4.0
    wv.inputs["Detail Scale"].default_value = 1.5
    wv.inputs["Detail Roughness"].default_value = 0.6
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.40
    ramp.color_ramp.elements[0].color = (*light, 1)
    ramp.color_ramp.elements[1].position = 0.55
    ramp.color_ramp.elements[1].color = (*vein, 1)
    nt.links.new(mp.outputs["Vector"], wv.inputs["Vector"])
    nt.links.new(wv.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = rough
    return m


def stone_floor(key, c1, c2, rough=0.8):
    m = bpy.data.materials.new(key)
    m.use_nodes = True
    nt, bsdf, mp = _setup_coords(m)
    nz = nt.nodes.new("ShaderNodeTexNoise")
    nz.inputs["Scale"].default_value = 30.0
    nz.inputs["Detail"].default_value = 10.0
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].color = (*c1, 1)
    ramp.color_ramp.elements[1].color = (*c2, 1)
    nt.links.new(mp.outputs["Vector"], nz.inputs["Vector"])
    nt.links.new(nz.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = rough
    return m


M["cabinet"] = paint("cabinet", (0.27, 0.42, 0.46), 0.5)       # teal-grey kitchen units
M["column"] = paint("column", (0.82, 0.8, 0.76), 0.7)
M["wall_top"] = paint("wall_top", (0.97, 0.97, 0.96), 0.8)
M["wall_ext"] = paint("wall_ext", (0.93, 0.9, 0.84), 0.85)     # outside faces
M["ground"] = paint("ground", (0.36, 0.46, 0.27), 0.95)  # darker grass, not a flat pastel


def grass_material(key):
    """Mottled lawn: two greens driven by noise, with a small bump for blade texture."""
    m = bpy.data.materials.new(key)
    m.use_nodes = True
    nt, bsdf, mp = _setup_coords(m)
    nz = nt.nodes.new("ShaderNodeTexNoise")
    nz.inputs["Scale"].default_value = 18.0
    nz.inputs["Detail"].default_value = 8.0
    nz.inputs["Roughness"].default_value = 0.6
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.35
    ramp.color_ramp.elements[0].color = (0.22, 0.32, 0.14, 1)
    ramp.color_ramp.elements[1].position = 0.7
    ramp.color_ramp.elements[1].color = (0.42, 0.52, 0.26, 1)
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.15
    bump.inputs["Distance"].default_value = 0.01
    nt.links.new(mp.outputs["Vector"], nz.inputs["Vector"])
    nt.links.new(nz.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(nz.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    bsdf.inputs["Roughness"].default_value = 0.95
    return m


M["ground"] = grass_material("grass_lawn")

FLOOR_MAT = {
    "Living / Dining (one room)": marble_floor("fl_living_marble", (0.93, 0.91, 0.86), (0.72, 0.68, 0.62)),
    "Bedroom 1": brick_floor("fl_b1_oak", (0.66, 0.46, 0.27), (0.58, 0.39, 0.22), (0.18, 0.11, 0.06),
                             1.2, 0.15, 0.006, offset=0.5, rough=0.4),
    "Bedroom 2": brick_floor("fl_b2_ash", (0.80, 0.66, 0.48), (0.73, 0.59, 0.42), (0.25, 0.18, 0.1),
                             1.2, 0.15, 0.006, offset=0.5, rough=0.4),
    "Bathroom": brick_floor("fl_bath_tile", (0.50, 0.68, 0.72), (0.46, 0.64, 0.69), (0.9, 0.9, 0.88),
                            0.30, 0.30, 0.025, rough=0.12),
    "Kitchen": brick_floor("fl_kitchen_tile", (0.80, 0.78, 0.72), (0.74, 0.72, 0.66), (0.45, 0.43, 0.4),
                           0.45, 0.45, 0.02, rough=0.2),
    "Corridor": marble_floor("fl_corridor_marble", (0.88, 0.85, 0.8), (0.68, 0.63, 0.57)),
    "Balcony": brick_floor("fl_balcony_terracotta", (0.72, 0.38, 0.24), (0.65, 0.32, 0.2), (0.5, 0.46, 0.42),
                           0.30, 0.30, 0.03, rough=0.6),
    "Entrance landing": stone_floor("fl_landing_stone", (0.50, 0.50, 0.48), (0.68, 0.67, 0.64)),
    "Stairs": stone_floor("fl_stairs_stone", (0.46, 0.46, 0.45), (0.64, 0.63, 0.61)),
    "Service shaft": stone_floor("fl_shaft_stone", (0.42, 0.42, 0.42), (0.58, 0.58, 0.57)),
}

# interior wall colour of each room (the faces of walls that look into that room)
WALL_COLOUR = {
    "Living / Dining (one room)": (0.95, 0.89, 0.76),   # warm cream
    "Bedroom 1": (0.62, 0.75, 0.63),                    # sage green
    "Bedroom 2": (0.56, 0.69, 0.83),                    # dusty blue
    "Bathroom": (0.66, 0.86, 0.87),                     # aqua
    "Kitchen": (0.97, 0.84, 0.50),                      # butter yellow
    "Corridor": (0.86, 0.80, 0.72),                     # greige
    "Balcony": (0.86, 0.56, 0.45),                      # terracotta
    "Entrance landing": (0.72, 0.72, 0.70),
    "Stairs": (0.72, 0.72, 0.70),
    "Service shaft": (0.66, 0.66, 0.65),
}
WALL_MAT = {n: paint(f"wall_{n.split(' ')[0].lower()}", c) for n, c in WALL_COLOUR.items()}

# ---------------------------------------------------------------- geometry
def box(name, x0, x1, y0, y1, z0, z1, mat):
    """Axis-aligned box in PLAN coordinates (x, y down, metres, z up)."""
    x0, x1 = sorted((x0, x1))
    y0, y1 = sorted((y0, y1))
    z0, z1 = sorted((z0, z1))
    if x1 - x0 < 1e-6 or y1 - y0 < 1e-6 or z1 - z0 < 1e-6:
        return None
    bx0, bx1 = x0, x1
    by0, by1 = -y1, -y0  # plan y down -> Blender -Y
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co.x = bx0 + (v.co.x + 0.5) * (bx1 - bx0)
        v.co.y = by0 + (v.co.y + 0.5) * (by1 - by0)
        v.co.z = z0 + (v.co.z + 0.5) * (z1 - z0)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    COLL.objects.link(ob)
    return ob


def build_wall(w):
    """Generic straight wall with openings (windows, doors, sliding doors, arches)."""
    wid, a, b, t, kind = w["id"], w["start"], w["end"], w["thickness"], w["kind"]
    wall_h = w.get("height", WALL_H)
    horizontal = abs(a[1] - b[1]) < 1e-9
    vertical = abs(a[0] - b[0]) < 1e-9
    assert horizontal != vertical, f"{wid} is not axis-aligned"
    if horizontal:
        s0, s1, across = a[0], b[0], a[1]
    else:
        s0, s1, across = a[1], b[1], a[0]
    assert s1 > s0, f"{wid} must run from lower to higher coordinate"
    L = s1 - s0
    extend = kind in ("exterior", "interior")  # stub walls end flush, as drawn
    ops = w.get("openings", [])
    wall_mat = {"exterior": M["wall_ext"], "interior": M["wall_int"], "stub": M["tile"]}[kind]

    def at(sa, sb, ca, cb, za, zb, mat, name):
        if horizontal:
            return box(name, sa, sb, ca, cb, za, zb, mat)
        return box(name, ca, cb, sa, sb, za, zb, mat)

    cuts = {0.0, L}
    for o in ops:
        cuts.add(min(max(o["offset"], 0.0), L))
        cuts.add(min(max(o["offset"] + o["width"], 0.0), L))
    cuts = sorted(cuts)

    for i in range(len(cuts) - 1):
        sa, sb = cuts[i], cuts[i + 1]
        if sb - sa < 1e-6:
            continue
        mid = (sa + sb) / 2
        op = next((o for o in ops if o["offset"] <= mid <= o["offset"] + o["width"]), None)
        if op is None:
            zs = [(0.0, wall_h)]
        else:
            zs = []
            if op.get("sill", 0.0) > 1e-6:
                zs.append((0.0, op["sill"]))
            if op["head"] < wall_h - 1e-6:
                zs.append((op["head"], wall_h))
        ga, gb = s0 + sa, s0 + sb
        if extend and i == 0:
            ga -= t / 2
        if extend and i == len(cuts) - 2:
            gb += t / 2
        for k, (za, zb) in enumerate(zs):
            at(ga, gb, across - t / 2, across + t / 2, za, zb, wall_mat, f"{wid}_seg{i}_{k}")

    for j, op in enumerate(ops):
        o0 = s0 + op["offset"]
        o1 = o0 + op["width"]
        if op["type"] == "window":
            at(o0, o1, across - 0.02, across + 0.02, op["sill"], op["head"], M["glass"], f"{wid}_win{j}")
        elif op["type"] == "sliding_door":
            pw = op["width"] * 0.55
            for n, (a0, off) in enumerate(((o0, -0.022), (o1 - pw, 0.022))):
                at(a0, a0 + pw, across + off - 0.01, across + off + 0.01, 0.0, op["head"],
                   M["glass"], f"{wid}_slider{j}{n}")
        elif op["type"] == "door":
            hinge = op.get("hinge", "start")
            swing = op.get("swing", "north" if horizontal else "east")
            hs = o0 if hinge == "start" else o1
            px, py = (hs, across) if horizontal else (across, hs)
            d = {"north": (0, -1), "south": (0, 1), "east": (1, 0), "west": (-1, 0)}[swing]
            ex, ey = px + d[0] * op["width"], py + d[1] * op["width"]
            if d[0] != 0:  # leaf runs along x, thin in y
                x0, x1 = sorted((px, ex))
                y0, y1 = py - 0.02, py + 0.02
            else:          # leaf runs along y, thin in x
                x0, x1 = px - 0.02, px + 0.02
                y0, y1 = sorted((py, ey))
            box(f"{wid}_door{j}_leaf", x0, x1, y0, y1, 0.0, op["head"], M["door"])


def build_bar(w):
    """Kitchen counter: base cabinets on the kitchen (south) side + worktop."""
    a, b, t = w["start"], w["end"], w["thickness"]
    hgt, cd = w["height"], w["cabinet_depth"]
    yc = a[1]
    north, south = yc - t / 2, yc + t / 2
    box(f"{w['id']}_cabinets", a[0], b[0], south - cd, south, 0.0, hgt - 0.03, M["cabinet"])
    box(f"{w['id']}_worktop", a[0], b[0], north, south, hgt - 0.03, hgt, M["worktop"])


# ---------------------------------------------------------------- build
rooms = {r["name"]: r for r in plan["rooms"]}

ROOM_RECTS = {}  # name -> list of rects, rooms and outdoor areas, for wall painting

for r in plan["rooms"]:
    mat = FLOOR_MAT[r["name"]]
    rects = [r["rect"]] + ([r["extra_rect"]] if "extra_rect" in r else [])
    ROOM_RECTS[r["name"]] = rects
    for k, rect in enumerate(rects):
        box(f"floor_{r['name'].split(' (')[0]}_{k}", rect[0], rect[2], rect[1], rect[3], -0.02, 0.0, mat)

for r in plan["outdoor"]:
    mat = FLOOR_MAT[r["name"]]
    rect = r["rect"]
    ROOM_RECTS[r["name"]] = [rect]
    box(f"outdoor_{r['name'].replace(' ', '_')}", rect[0], rect[2], rect[1], rect[3], -0.02, 0.0, mat)

# lawn / ground around the house
box("ground", -4.0, 16.0, -4.0, 12.0, -0.08, -0.03, M["ground"])


def room_at(px, py):
    for name, rects in ROOM_RECTS.items():
        for x0, y0, x1, y1 in rects:
            if x0 - 0.01 <= px <= x1 + 0.01 and y0 - 0.01 <= py <= y1 + 0.01:
                return name
    return None


def paint_walls():
    """Give each wall face the colour of the room it looks into (outside faces: exterior colour)."""
    for ob in COLL.objects:
        if ob.type != "MESH" or not ob.name.startswith("W") or "_seg" not in ob.name:
            continue
        me = ob.data
        slot = {}

        def idx(mat):
            if mat.name not in slot:
                me.materials.append(mat)
                slot[mat.name] = len(me.materials) - 1
            return slot[mat.name]

        me.materials.clear()
        for p in me.polygons:
            n = p.normal
            if n.z > 0.5:
                p.material_index = idx(M["wall_top"])
                continue
            if abs(n.z) > 0.5:
                p.material_index = idx(M["wall_int"])
                continue
            c = p.center
            # Blender (x, y) -> plan (x, -y); step 0.06 m outward from the face
            px, py = c.x + n.x * 0.06, -(c.y + n.y * 0.06)
            room = room_at(px, py)
            p.material_index = idx(WALL_MAT[room] if room else M["wall_ext"])

for w in plan["walls"]:
    if w["kind"] == "opening":          # W13c: open side, no wall drawn
        continue
    if w["kind"] == "bar":
        build_bar(w)
    else:
        build_wall(w)

paint_walls()

FIX_H = {"K01": 2.1, "K02": 1.85, "K03": 0.85, "K04": 0.85, "K05": 0.87,
         "K06": 0.9, "K08": 0.9, "K09": 0.9, "K10": 0.9, "K11": 0.9}
for k in plan["kitchen_fixtures"]:
    x0, y0, x1, y1 = k["rect"]
    kid = k["id"]
    if kid == "K07":  # hood above the cooker
        box(f"{kid}_{k['name']}", x0, x1, y0, y1, 1.6, 1.8, M["stainless"])
        continue
    h = FIX_H[kid]
    if kid in ("K08", "K09", "K10", "K11"):   # counters: cabinet + worktop
        box(f"{kid}_{k['name']}_base", x0, x1, y0, y1, 0.0, h - 0.03, M["cabinet"])
        box(f"{kid}_{k['name']}_top", x0, x1, y0, y1, h - 0.03, h, M["worktop"])
    elif kid in ("K02", "K03", "K04"):        # fridge, washer, dishwasher
        box(f"{kid}_{k['name']}", x0, x1, y0, y1, 0.0, h, M["white_app"])
    elif kid == "K06":                        # cooker
        box(f"{kid}_{k['name']}", x0, x1, y0, y1, 0.0, h, M["stainless"])
    else:                                     # storage cabinets
        box(f"{kid}_{k['name']}", x0, x1, y0, y1, 0.0, h, M["cabinet"])

d = plan["kitchen_drain"]
box("kitchen_drain", d["stack"][0], d["from"][0], d["from"][1] - 0.01, d["from"][1] + 0.01,
    0.0, 0.02, M["pipe"])

for c in plan["columns"]:
    cx, cy = c["centre"]
    box("column", cx - c["w"] / 2, cx + c["w"] / 2, cy - c["h"] / 2, cy + c["h"] / 2,
        0.0, WALL_H, M["column"])


# ---------------------------------------------------------------- checks
def rect_wh(rect):
    return rect[2] - rect[0], rect[3] - rect[1]


kit_run = next(k for k in plan["kitchen_fixtures"] if k["id"] == "K06")["rect"][0], \
    next(k for k in plan["kitchen_fixtures"] if k["id"] == "K01")["rect"][2]
checks = [
    ("Living/Dining width 3.71", rect_wh(rooms["Living / Dining (one room)"]["rect"])[0], 3.71),
    ("Living/Dining depth 5.51", rect_wh(rooms["Living / Dining (one room)"]["rect"])[1], 5.51),
    ("Bedroom 1 width 4.09", rect_wh(rooms["Bedroom 1"]["rect"])[0], 4.09),
    ("Bedroom 1 depth 3.42", rect_wh(rooms["Bedroom 1"]["rect"])[1], 3.42),
    ("Bedroom 2 width 3.72", rect_wh(rooms["Bedroom 2"]["rect"])[0], 3.72),
    ("Bedroom 2 depth 3.65", rect_wh(rooms["Bedroom 2"]["rect"])[1], 3.65),
    ("Bathroom width 2.58", rect_wh(rooms["Bathroom"]["rect"])[0], 2.58),
    ("Bathroom depth 1.92", rect_wh(rooms["Bathroom"]["rect"])[1], 1.92),
    ("Corridor depth 1.10", rect_wh(rooms["Corridor"]["rect"])[1], 1.10),
    ("Kitchen counter run 4.01", kit_run[1] - kit_run[0], 4.01),
    ("Kitchen depth 2.11", rect_wh(rooms["Kitchen"]["rect"])[1], 2.11),
]
print("\n=== SIZE CHECK vs plan.json dimensions_read ===")
all_ok = True
for label, got, want in checks:
    ok = abs(got - want) <= 0.006
    all_ok &= ok
    print(f"{'OK  ' if ok else 'FAIL'} {label:30s} drawn={got:.3f} written={want:.2f}")
print("ALL SIZES MATCH" if all_ok else "SOME SIZES DO NOT MATCH")

# ---------------------------------------------------------------- lighting
world = bpy.data.worlds.new("World")
scene.world = world
world.use_nodes = True
bg = world.node_tree.nodes["Background"]
# Daylight sky: soft blue at the top, pale horizon, so the sky reads as outdoor light.
sky = world.node_tree.nodes.new("ShaderNodeTexSky")
sky.sky_type = "MULTIPLE_SCATTERING"  # Blender 5.x name for the physical Nishita model
sky.sun_elevation = math.radians(48)
sky.sun_rotation = math.radians(25)
sky.air_density = 1.0
world.node_tree.links.new(sky.outputs["Color"], bg.inputs["Color"])
bg.inputs["Strength"].default_value = 0.45  # sky is already bright; this keeps the lawn and walls from clipping

# Warm sun with soft-edged shadows: windows and furniture cast real shadows.
sun_data = bpy.data.lights.new("Sun", "SUN")
sun_data.energy = 1.0  # sky-matched strength; 3.2 blew out the walls and lawn under AgX
sun_data.color = (1.0, 0.96, 0.9)
sun_data.angle = math.radians(2.5)  # soft penumbra, like real sunlight through air
sun_data.use_shadow = True
sun_data.shadow_soft_size = 0.02
sun = bpy.data.objects.new("Sun", sun_data)
COLL.objects.link(sun)
sun.rotation_euler = (math.radians(48), math.radians(8), math.radians(35))

# ---------------------------------------------------------------- cameras
TARGET = Vector((5.9, -3.9, 0.6))  # centre of the house in Blender coords


def aim(cam_ob, loc):
    cam_ob.location = loc
    cam_ob.rotation_euler = (TARGET - loc).to_track_quat("-Z", "Y").to_euler()


cam_iso_data = bpy.data.cameras.new("CamIso")
cam_iso_data.lens = 32
cam_iso = bpy.data.objects.new("CamIso", cam_iso_data)
COLL.objects.link(cam_iso)
aim(cam_iso, TARGET + Vector((-0.55, -0.85, 0.62)).normalized() * 21.0)

cam_top_data = bpy.data.cameras.new("CamTop")
cam_top_data.type = "ORTHO"
cam_top_data.ortho_scale = 15.5
cam_top = bpy.data.objects.new("CamTop", cam_top_data)
COLL.objects.link(cam_top)
cam_top.location = (TARGET.x, TARGET.y, 30.0)
cam_top.rotation_euler = (0.0, 0.0, 0.0)

# ---------------------------------------------------------------- render
scene.render.engine = "CYCLES"
scene.cycles.device = "CPU"
scene.cycles.samples = SAMPLES
scene.cycles.use_denoising = True
scene.render.resolution_x = RENDER_W
scene.render.resolution_y = RENDER_H
scene.render.image_settings.file_format = "PNG"
scene.render.film_transparent = False
# AgX gives natural highlight roll-off and contrast, closer to a camera photo than the default view.
scene.view_settings.view_transform = "AgX"
scene.view_settings.look = "AgX - Medium High Contrast"
scene.view_settings.exposure = -0.6  # pull back the highlights on white walls and lawn

scene.camera = cam_iso
scene.render.filepath = os.path.join(PLAN_DIR, "blender_iso.png")
bpy.ops.render.render(write_still=True)

scene.camera = cam_top
scene.render.filepath = os.path.join(PLAN_DIR, "blender_top.png")
bpy.ops.render.render(write_still=True)

bpy.ops.wm.save_as_mainfile(filepath=os.path.join(PLAN_DIR, "house_blender.blend"))
print("DONE: renders and house_blender.blend written to", PLAN_DIR)
