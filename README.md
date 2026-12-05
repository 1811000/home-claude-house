# Home_Claude

Ground-floor plan traced from the reversed photo.

## Folders

| Path | What it is |
|---|---|
| `source/Floor_plan.jpg` | The original photo the plan was traced from |
| `source/photos/` | The 26 WhatsApp photos (original file names) |
| `plan/plan.json` | **Source of truth**: walls, openings, rooms, outdoor areas, written dimensions |
| `plan/plan.svg` | Clean architectural plan, built from `plan.json` |
| `plan/model.html` | Interactive viewer (reads the JSON embedded in the page) |
| `plan/side_by_side.png` | Photo on the left, `plan.svg` on the right |
| `tools/_gen_svg.ps1` | Builds `plan/plan.svg` from `plan/plan.json` |
| `tools/_side_by_side.ps1` | Builds `plan/side_by_side.png` |
| `tools/_check.ps1` | Checks drawn room sizes against the written numbers and finds wall/room overlaps |
| `tools/_serve.ps1` | Local server for the 2D plan viewer (serves `plan/` on port 8765) |
| `viewer/` | **3D house viewer** (three.js, no build step, works offline), built entirely from `plan/plan.json`. `index.html` + `app.js` is the current layout; `index_prev.html` + `app_prev.js` keep the earlier Bedroom 1 layout (bed on the west wall) for comparison |
| `tools/_serve_viewer.ps1` | Local server for the 3D viewer (serves `viewer/` and `plan/`) |
| `plan/*.blend`, `tools/*.py`, `blender-plugin/` | Optional Blender version of the house and the scripts that build it |
| `archive/` | Earlier Inkscape copies of the plan, kept for reference only |
| `.claude/launch.json` | Preview configuration for the viewer |

## Rebuilding

Run these from the project folder (PowerShell):

```powershell
.\tools\_gen_svg.ps1
```

```powershell
.\tools\_side_by_side.ps1
```

To open the viewer, start the preview named `plan-viewer`, or run `.\tools\_serve.ps1` and open http://localhost:8765/.

## Running the 3D viewer

Needs only Windows PowerShell. From the project folder:

```powershell
.\tools\_serve_viewer.ps1 -Port 8766
```

Then open http://localhost:8766/viewer/index.html (previous Bedroom 1 layout: http://localhost:8766/viewer/index_prev.html).

Controls: drag to look/orbit, right-drag to pan, wheel to zoom to the cursor, WASD / arrow keys to walk, Q/E down/up, Shift for fast, keys 1-8 for the saved views.

Walk inside (POV): press **P** or the **Walk inside (POV)** button. You stand at eye height (1.6 m) and walk through the doorways; walls, columns and the closed entrance door block you; furniture does not, so you can walk straight through it. Drag to look, WASD to walk (A/D sidestep, Q/E turn, Shift to run), keys 4-8 jump to a room, P or Esc to exit. On a phone, use the on-screen stick (bottom left) and drag to look; the **Menu** button opens the panel.

## Rules

- Written dimensions (`dimensions_read` in `plan/plan.json`) win over sketch edits. If a drawn size differs from a written one, flag it rather than changing it silently.
- After editing `plan/plan.json`, rebuild `plan/plan.svg` and update the JSON embedded in `plan/model.html`.
