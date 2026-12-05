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
| `tools/_serve.ps1` | Local server for the viewer (serves `plan/` on port 8765) |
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

## Rules

- Written dimensions (`dimensions_read` in `plan/plan.json`) win over sketch edits. If a drawn size differs from a written one, flag it rather than changing it silently.
- After editing `plan/plan.json`, rebuild `plan/plan.svg` and update the JSON embedded in `plan/model.html`.
