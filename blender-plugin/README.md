# blender — Claude Code plugin

Lets Claude drive a running Blender session through the Blender Lab **MCP** add-on (`mcp-1.0.3.zip`).

```
Claude Code ──stdio──> server/blender_mcp_server.py ──TCP localhost:9876──> Blender "MCP" add-on
```

## Tools
| Tool | What it does |
|---|---|
| `get_scene_info` | Version, file, engine, camera, selection, every object's transform/materials/mesh size |
| `execute_python` | Runs `bpy` code in Blender's main thread; fill the predefined `result` dict to return data |
| `render_preview` | Renders from the active camera, returns a PNG (low-res by default) |

Plus a `blender-scripting` skill with conventions for safe bpy usage.

## Setup
1. **Install the add-on in Blender (5.1+)**: Edit > Preferences > Get Extensions > ▾ > *Install from Disk…* > `mcp-1.0.3.zip`.
2. Enable *Allow Online Access* (Preferences > System). The add-on refuses to start without it.
3. The bridge auto-starts about a second after Blender launches (or press *Start* in the add-on's preferences).
   Headless alternative: `blender --background --online-mode file.blend --command blender_mcp`
   (renders with deferred results are unsupported in that mode).
4. Install this plugin: `claude --plugin-dir <path>\blender-plugin` for a trial, or add it to a marketplace.

## Configuration (environment variables)
| Variable | Default |
|---|---|
| `BLENDER_PYTHON` | `C:/Program Files/Blender Foundation/Blender 5.3/5.3/python/bin/python.exe` (any Python 3.9+ works; the server is stdlib-only) |
| `BLENDER_MCP_HOST` | `localhost` |
| `BLENDER_MCP_PORT` | `9876` (must match the add-on's port preference) |

## Security
`execute_python` runs arbitrary code inside Blender with your user's privileges. The add-on's "weak sandbox"
only blocks `sys.exit` and a few operators; it is not a security boundary. The socket binds to localhost with no
authentication, so any local process can send code to it while the bridge is running. Stop the bridge when you
aren't using it, and review the tool calls Claude asks to make.
