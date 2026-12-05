#!/usr/bin/env python3
"""
Stdio MCP server that forwards tool calls to the Blender Lab "MCP" add-on.

The add-on (blender_manifest id "mcp") listens on a local TCP socket
(default localhost:9876). Protocol, one request per connection:

    request : {"type": "execute", "code": "<python>", "strict_json": <bool>} + "\\0"
    response: {"status": "ok"|"error", "result": {...}, "message": "...",
               "stdout": "...", "stderr": "..."} + "\\0"

The code runs inside Blender with a `result` dict in scope; whatever the code
leaves in `result` is returned.

Standard library only, so any Python 3.9+ works (including Blender's bundled one).
"""

import base64
import json
import os
import socket
import sys
import tempfile

HOST = os.environ.get("BLENDER_MCP_HOST") or "localhost"
PORT = int(os.environ.get("BLENDER_MCP_PORT") or 9876)

SERVER_NAME = "blender"
SERVER_VERSION = "0.1.0"
DEFAULT_PROTOCOL = "2025-06-18"

# Seconds to wait for Blender to answer. Renders can be slow.
EXEC_TIMEOUT = 120.0
RENDER_TIMEOUT = 3600.0
MAX_RESPONSE_BYTES = 256 * 1024 * 1024


# ---------------------------------------------------------------------------
# Bridge to Blender


class BlenderError(Exception):
    pass


def blender_execute(code, strict_json=False, timeout=EXEC_TIMEOUT):
    """Run *code* in Blender and return the parsed response dict."""
    payload = (json.dumps({"type": "execute", "code": code, "strict_json": strict_json}) + "\0").encode("utf-8")
    try:
        sock = socket.create_connection((HOST, PORT), timeout=5.0)
    except OSError as ex:
        raise BlenderError(
            "Cannot connect to Blender at {}:{} ({}). Make sure Blender is running, the 'MCP' add-on is "
            "enabled, and its bridge server is started (Preferences > Add-ons > MCP > Start).".format(HOST, PORT, ex)
        )
    try:
        sock.settimeout(timeout)
        sock.sendall(payload)
        buf = bytearray()
        while True:
            chunk = sock.recv(65536)
            if not chunk:
                break
            buf.extend(chunk)
            if b"\0" in chunk:
                break
            if len(buf) > MAX_RESPONSE_BYTES:
                raise BlenderError("Response from Blender is too large.")
    except socket.timeout:
        raise BlenderError("Timed out after {:.0f}s waiting for Blender. The operation may still be running.".format(timeout))
    except OSError as ex:
        raise BlenderError("Connection to Blender failed: {}".format(ex))
    finally:
        sock.close()

    if not buf:
        raise BlenderError("Blender closed the connection without a response.")
    raw = bytes(buf).split(b"\0", 1)[0]
    try:
        return json.loads(raw.decode("utf-8"))
    except ValueError as ex:
        raise BlenderError("Invalid response from Blender: {}".format(ex))


def format_response(resp):
    """Turn a Blender response into (text, is_error)."""
    parts = []
    is_error = resp.get("status") != "ok"
    if is_error:
        parts.append("Error: " + str(resp.get("message", "unknown error")))
    elif "result" in resp:
        parts.append("result: " + json.dumps(resp["result"], indent=2, default=repr))
    if resp.get("stdout"):
        parts.append("stdout:\n" + resp["stdout"])
    if resp.get("stderr"):
        parts.append("stderr:\n" + resp["stderr"])
    return "\n\n".join(parts) or "ok", is_error


# ---------------------------------------------------------------------------
# Tools

SCENE_INFO_CODE = r'''
import bpy

def _obj(o):
    d = {
        "name": o.name,
        "type": o.type,
        "location": [round(v, 4) for v in o.location],
        "rotation_euler": [round(v, 4) for v in o.rotation_euler],
        "scale": [round(v, 4) for v in o.scale],
        "parent": o.parent.name if o.parent else None,
        "visible": o.visible_get(),
        "collections": [c.name for c in o.users_collection],
    }
    if o.type == "MESH" and o.data:
        d["mesh"] = {"vertices": len(o.data.vertices), "faces": len(o.data.polygons)}
    d["materials"] = [s.material.name for s in o.material_slots if s.material]
    return d

scene = bpy.context.scene
objs = list(scene.objects)
limit = __LIMIT__
result = {
    "blender_version": bpy.app.version_string,
    "file": bpy.data.filepath or None,
    "scene": scene.name,
    "render_engine": scene.render.engine,
    "resolution": [scene.render.resolution_x, scene.render.resolution_y],
    "frame": {"current": scene.frame_current, "start": scene.frame_start, "end": scene.frame_end},
    "camera": scene.camera.name if scene.camera else None,
    "active_object": bpy.context.view_layer.objects.active.name if bpy.context.view_layer.objects.active else None,
    "selected": [o.name for o in objs if o.select_get()],
    "object_count": len(objs),
    "objects": [_obj(o) for o in objs[:limit]],
    "objects_truncated": len(objs) > limit,
    "collections": [c.name for c in bpy.data.collections],
    "materials": [m.name for m in bpy.data.materials],
}
'''

RENDER_CODE = r'''
import bpy

scene = bpy.context.scene
r = scene.render
saved = (r.filepath, r.resolution_percentage, r.image_settings.file_format)
if __ENGINE__ is not None:
    saved_engine = r.engine
    r.engine = __ENGINE__
else:
    saved_engine = None
saved_samples = None
try:
    if __SAMPLES__ is not None:
        if r.engine == "CYCLES":
            saved_samples = ("cycles", scene.cycles.samples)
            scene.cycles.samples = __SAMPLES__
        elif hasattr(scene, "eevee") and hasattr(scene.eevee, "taa_render_samples"):
            saved_samples = ("eevee", scene.eevee.taa_render_samples)
            scene.eevee.taa_render_samples = __SAMPLES__
    r.filepath = __PATH__
    r.resolution_percentage = __PERCENT__
    r.image_settings.file_format = "PNG"
    bpy.ops.render.render(write_still=True)
finally:
    r.filepath, r.resolution_percentage, r.image_settings.file_format = saved
    if saved_engine is not None:
        r.engine = saved_engine
    if saved_samples is not None:
        if saved_samples[0] == "cycles":
            scene.cycles.samples = saved_samples[1]
        else:
            scene.eevee.taa_render_samples = saved_samples[1]
result = {"path": __PATH__}
'''


def _tool_execute(args):
    code = args.get("code")
    if not isinstance(code, str) or not code.strip():
        return [text_block("`code` must be a non-empty string.")], True
    timeout = float(args.get("timeout_seconds") or EXEC_TIMEOUT)
    resp = blender_execute(code, strict_json=False, timeout=timeout)
    text, is_error = format_response(resp)
    return [text_block(text)], is_error


def _tool_scene_info(args):
    limit = int(args.get("max_objects") or 100)
    resp = blender_execute(SCENE_INFO_CODE.replace("__LIMIT__", str(max(1, limit))), strict_json=True)
    text, is_error = format_response(resp)
    return [text_block(text)], is_error


def _tool_render(args):
    percent = int(args.get("resolution_percent") or 50)
    percent = min(max(percent, 1), 200)
    samples = args.get("samples")
    engine = args.get("engine")
    if engine is not None and engine not in ("CYCLES", "BLENDER_EEVEE", "BLENDER_EEVEE_NEXT", "BLENDER_WORKBENCH"):
        return [text_block("Unsupported engine {!r}.".format(engine))], True
    fd, path = tempfile.mkstemp(prefix="blender_mcp_render_", suffix=".png")
    os.close(fd)
    code = (
        RENDER_CODE
        .replace("__PATH__", repr(path))
        .replace("__PERCENT__", str(percent))
        .replace("__SAMPLES__", repr(int(samples)) if samples else "None")
        .replace("__ENGINE__", repr(engine) if engine else "None")
    )
    try:
        resp = blender_execute(code, strict_json=False, timeout=RENDER_TIMEOUT)
        text, is_error = format_response(resp)
        if is_error:
            return [text_block(text)], True
        with open(path, "rb") as fh:
            data = fh.read()
        if not data:
            return [text_block("Render finished but produced no image (is there an active camera?).\n" + text)], True
        return [
            {"type": "image", "data": base64.b64encode(data).decode("ascii"), "mimeType": "image/png"},
            text_block("Rendered at {}% resolution.".format(percent)),
        ], False
    finally:
        try:
            os.remove(path)
        except OSError:
            pass


TOOLS = {
    "execute_python": {
        "handler": _tool_execute,
        "description": (
            "Execute Python (bpy) code inside the running Blender session. The code runs in the main thread "
            "with a `result` dict already defined: assign JSON-serializable values to it (e.g. "
            "`result['count'] = len(bpy.data.objects)`) to get data back. print() output is returned as stdout. "
            "Do not store Blender objects in `result`; store names/values. sys.exit and a few destructive "
            "operators (wm.quit_blender, wm.read_factory_settings, ...) are blocked. "
            "This runs arbitrary code with the user's privileges."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "code": {"type": "string", "description": "Python source to execute in Blender."},
                "timeout_seconds": {
                    "type": "number",
                    "description": "How long to wait for Blender to finish (default 120).",
                },
            },
            "required": ["code"],
        },
        "annotations": {"title": "Execute Blender Python", "readOnlyHint": False, "destructiveHint": True,
                        "openWorldHint": False},
    },
    "get_scene_info": {
        "handler": _tool_scene_info,
        "description": (
            "Summarize the current Blender scene: version, file, render engine, camera, selection, and each "
            "object's type/transform/parent/materials/mesh size."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "max_objects": {"type": "integer", "description": "Max objects to list (default 100)."},
            },
        },
        "annotations": {"title": "Get Blender scene info", "readOnlyHint": True, "openWorldHint": False},
    },
    "render_preview": {
        "handler": _tool_render,
        "description": (
            "Render the current scene from the active camera and return it as a PNG image. This blocks "
            "Blender's UI while rendering. Use a low resolution_percent / samples for quick previews. "
            "Scene render settings are restored afterwards."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "resolution_percent": {"type": "integer", "description": "Percent of scene resolution (1-200, default 50)."},
                "samples": {"type": "integer", "description": "Override render samples for this render (Cycles/EEVEE)."},
                "engine": {
                    "type": "string",
                    "enum": ["CYCLES", "BLENDER_EEVEE", "BLENDER_EEVEE_NEXT", "BLENDER_WORKBENCH"],
                    "description": "Override the render engine for this render only. Engine ids vary by Blender version.",
                },
            },
        },
        "annotations": {"title": "Render preview", "readOnlyHint": False, "openWorldHint": False},
    },
}


def text_block(text):
    return {"type": "text", "text": text}


# ---------------------------------------------------------------------------
# MCP stdio plumbing (newline-delimited JSON-RPC 2.0)


def send(msg):
    sys.stdout.write(json.dumps(msg) + "\n")
    sys.stdout.flush()


def reply(req_id, result):
    send({"jsonrpc": "2.0", "id": req_id, "result": result})


def reply_error(req_id, code, message):
    send({"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}})


def handle(msg):
    method = msg.get("method")
    req_id = msg.get("id")
    is_request = "id" in msg and method is not None

    if method == "initialize":
        params = msg.get("params") or {}
        reply(req_id, {
            "protocolVersion": params.get("protocolVersion") or DEFAULT_PROTOCOL,
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
        })
    elif method == "ping":
        reply(req_id, {})
    elif method == "tools/list":
        reply(req_id, {"tools": [
            {"name": n, "description": t["description"], "inputSchema": t["inputSchema"],
             "annotations": t.get("annotations", {})}
            for n, t in TOOLS.items()
        ]})
    elif method == "tools/call":
        params = msg.get("params") or {}
        tool = TOOLS.get(params.get("name"))
        if tool is None:
            reply_error(req_id, -32602, "Unknown tool: {}".format(params.get("name")))
            return
        try:
            content, is_error = tool["handler"](params.get("arguments") or {})
        except BlenderError as ex:
            content, is_error = [text_block(str(ex))], True
        except Exception as ex:  # keep the server alive on any tool bug
            content, is_error = [text_block("Internal server error: {!r}".format(ex))], True
        reply(req_id, {"content": content, "isError": is_error})
    elif is_request:
        reply_error(req_id, -32601, "Method not found: {}".format(method))
    # Notifications (e.g. notifications/initialized) need no reply.


def main():
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
        sys.stdout.reconfigure(encoding="utf-8")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        if isinstance(msg, dict):
            handle(msg)


if __name__ == "__main__":
    main()
