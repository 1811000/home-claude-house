# Checks plan/plan.json: (1) drawn room sizes vs the written numbers, (2) wall bands overlapping room / outdoor rectangles,
# (3) rooms overlapping each other. Wall bands use the same rule as _gen_svg.ps1: centre line +/- half thickness,
# ends extended by half the thickness (bars are not extended, 'opening' walls draw nothing).
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$P = Get-Content (Join-Path $root 'plan\plan.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$inv = [Globalization.CultureInfo]::InvariantCulture
function F($v) { ([double]$v).ToString('0.000', $inv) }

$areas = @()
foreach ($r in $P.rooms) {
  $areas += , @{ name = $r.name; rect = $r.rect; kind = 'room' }
  if ($r.extra_rect) { $areas += , @{ name = $r.name + ' (extra)'; rect = $r.extra_rect; kind = 'room' } }
}
foreach ($o in $P.outdoor) { $areas += , @{ name = $o.name; rect = $o.rect; kind = 'outdoor' } }

"== Room sizes (clear) =="
foreach ($r in $P.rooms) { "{0,-28} {1} x {2}" -f $r.name, (F ($r.rect[2] - $r.rect[0])), (F ($r.rect[3] - $r.rect[1])) }
"written: Living 3.71x5.51, Bedroom 1 4.09x3.42, Bedroom 2 3.72x3.65, Bathroom 2.58x1.92, Kitchen depth 2.11, corridor 1.10"

"== Wall band vs area overlaps (> 0.001 m) =="
$n = 0
foreach ($w in $P.walls) {
  if ($w.kind -eq 'opening' -or $w.kind -eq 'bar' -or $w.kind -eq 'stub') { continue }   # the bar is a fixture standing in the kitchen, not a wall
  if ($w.inside_room) { "{0} sits inside the {1} rectangle on purpose (inside_room); skipped" -f $w.id, $w.inside_room; continue }
  $sx = [double]$w.start[0]; $sy = [double]$w.start[1]; $ex = [double]$w.end[0]; $ey = [double]$w.end[1]
  $h = [double]$w.thickness / 2
  if ($sx -eq $ex) { # vertical
    $bx0 = $sx - $h; $bx1 = $sx + $h; $by0 = [math]::Min($sy, $ey); $by1 = [math]::Max($sy, $ey)
    if ($w.kind -ne 'bar') { $by0 -= $h; $by1 += $h }
  } else {
    $by0 = $sy - $h; $by1 = $sy + $h; $bx0 = [math]::Min($sx, $ex); $bx1 = [math]::Max($sx, $ex)
    if ($w.kind -ne 'bar') { $bx0 -= $h; $bx1 += $h }
  }
  foreach ($a in $areas) {
    $r = $a.rect
    $ox = [math]::Min($bx1, [double]$r[2]) - [math]::Max($bx0, [double]$r[0])
    $oy = [math]::Min($by1, [double]$r[3]) - [math]::Max($by0, [double]$r[1])
    if ($ox -gt 0.001 -and $oy -gt 0.001) { "{0} {1} into {2}: {3} x {4}" -f $w.id, $w.name, $a.name, (F $ox), (F $oy); $n++ }
  }
}
"wall/area overlaps: $n"

"== Area vs area overlaps =="
$m = 0
for ($i = 0; $i -lt $areas.Count; $i++) { for ($j = $i + 1; $j -lt $areas.Count; $j++) {
  $a = $areas[$i]; $b = $areas[$j]
  if (($a.name -replace ' \(extra\)', '') -eq ($b.name -replace ' \(extra\)', '')) { continue }
  $ox = [math]::Min([double]$a.rect[2], [double]$b.rect[2]) - [math]::Max([double]$a.rect[0], [double]$b.rect[0])
  $oy = [math]::Min([double]$a.rect[3], [double]$b.rect[3]) - [math]::Max([double]$a.rect[1], [double]$b.rect[1])
  if ($ox -gt 0.001 -and $oy -gt 0.001) { "{0} / {1}: {2} x {3}" -f $a.name, $b.name, (F $ox), (F $oy); $m++ }
} }
"area/area overlaps: $m"
