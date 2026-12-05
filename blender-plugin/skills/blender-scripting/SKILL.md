---
name: blender-scripting
description: Use when the user wants to create, modify, inspect, or render something in Blender through the blender MCP tools (execute_python, get_scene_info, render_preview). Covers the bridge's conventions and safe bpy practices.
---

# Working with Blender through the MCP bridge

Tools (prefixed `mcp__plugin_blender_blender__`): `get_scene_info`, `execute_python`, `render_preview`.

## Workflow
1. Call `get_scene_info` first so you know what already exists (don't assume the default cube).
2. Make changes with `execute_python` in small steps; check results after each one.
3. Call `render_preview` (low `resolution_percent`, few `samples`) to look at the result before reporting success.

## How `execute_python` behaves
- Code runs on Blender's main thread, inside the live session. A `result` dict is predefined; put
  JSON-serializable values in it to return data. `print()` goes to `stdout`.
- Never put Blender objects in `result`; use `.name`, tuples, floats.
- A long-running call freezes Blender's UI; keep loops bounded.
- `sys.exit` and `bpy.ops.wm.quit_blender`/`read_factory_settings`/`read_userpref` are blocked. This is a weak
  guard, not a security boundary: the code has full user privileges, so confirm before anything that touches
  files outside the project, deletes data, or saves/overwrites the user's .blend.

## bpy practices
- Prefer the data API (`bpy.data.objects.new`, `mesh.from_pydata`) over `bpy.ops` when possible; operators depend
  on context (active object, mode, area) and fail in odd ways.
- Operators that need a mode: `bpy.ops.object.mode_set(mode='OBJECT')` first.
- Name things you create, link them to a collection (`bpy.context.collection.objects.link(obj)`), and report
  the names back.
- Materials: `mat = bpy.data.materials.new("Name"); mat.use_nodes = True`, then edit
  `mat.node_tree.nodes["Principled BSDF"].inputs[...]`. Input names can change between versions; list them if unsure.
- Check `bpy.app.version_string` before using version-specific API (EEVEE engine ids differ between versions).
- Do not save, quit, or overwrite files unless the user asked.

## If the connection fails
The tools return a message saying Blender is unreachable. The user needs Blender running with the "MCP" add-on
enabled and its bridge server started (Preferences > Add-ons > MCP; auto-start is on by default, and it needs
"Allow Online Access" in Preferences > System). Default endpoint is `localhost:9876`.
