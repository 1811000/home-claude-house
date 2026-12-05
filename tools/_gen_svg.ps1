$ErrorActionPreference = 'Stop'
$inv = [Globalization.CultureInfo]::InvariantCulture
function N($v) { ([double]$v).ToString('0.####', $inv) }
$dir = Join-Path (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)) 'plan'
$Plan = Get-Content "$dir\plan.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$EM = [string][char]0x2014; $TIMES = [string][char]0x00D7; $SQ = [string][char]0x00B2
$sb = New-Object Text.StringBuilder
function Emit($s) { [void]$sb.AppendLine($s) }

# ---- lookup of rooms for door swing side ----
$areas = @()
foreach ($r in $Plan.rooms) {
  $areas += , @{ name = $r.name; rect = $r.rect }
  if ($r.extra_rect) { $areas += , @{ name = $r.name; rect = $r.extra_rect } }
}
foreach ($o in $Plan.outdoor) { $areas += , @{ name = $o.name; rect = $o.rect } }
function RoomAt($x, $y) {
  foreach ($a in $areas) {
    $r = $a.rect
    if ($x -ge $r[0] -and $x -le $r[2] -and $y -ge $r[1] -and $y -le $r[3]) { return $a.name }
  }
  return $null
}

# ---- bounds of the built walls ----
$bx0 = 1e9; $by0 = 1e9; $bx1 = -1e9; $by1 = -1e9
foreach ($w in $Plan.walls) {
  $h = [double]$w.thickness / 2
  foreach ($p in @($w.start, $w.end)) {
    $bx0 = [math]::Min($bx0, [double]$p[0] - $h); $bx1 = [math]::Max($bx1, [double]$p[0] + $h)
    $by0 = [math]::Min($by0, [double]$p[1] - $h); $by1 = [math]::Max($by1, [double]$p[1] + $h)
  }
}
$bw = $bx1 - $bx0; $bh = $by1 - $by0

$VX = -1.9; $VY = -2.4; $VW = 14.9; $VH = 12.0
Emit '<?xml version="1.0" encoding="UTF-8"?>'
Emit ('<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="{0}" viewBox="{1} {2} {3} {4}" font-family="Arial, Helvetica, sans-serif">' -f [math]::Round(1400 * $VH / $VW), (N $VX), (N $VY), (N $VW), (N $VH))
Emit ('<rect x="{0}" y="{1}" width="{2}" height="{3}" fill="#ffffff"/>' -f (N $VX), (N $VY), (N $VW), (N $VH))

# ---- title ----
Emit ('<text x="-1.3" y="-1.75" font-size="0.42" font-weight="700" fill="#000">Home_Claude {0} Ground floor</text>' -f $EM)
Emit '<text x="-1.3" y="-1.42" font-size="0.16" fill="#555">Units: metres. Room sizes and areas are clear (face-to-face) dimensions. Dashed outlines are outdoor areas (EXTRAS). Blue dimensions are written on the photo.</text>'

# ---- walls ----
Emit '<g id="walls" fill="#000" stroke="#000" stroke-width="0.004" stroke-linejoin="miter">'
$openSyms = New-Object Text.StringBuilder
foreach ($w in $Plan.walls) {
  $sx = [double]$w.start[0]; $sy = [double]$w.start[1]; $ex = [double]$w.end[0]; $ey = [double]$w.end[1]
  $dx = $ex - $sx; $dy = $ey - $sy; $L = [math]::Sqrt($dx * $dx + $dy * $dy)
  $ux = $dx / $L; $uy = $dy / $L; $nx = -$uy; $ny = $ux
  $t = [double]$w.thickness; $h = $t / 2
  if ($w.kind -eq 'opening') { continue }
  if ($w.kind -eq 'stub') {   # full-height tiled wall block: solid black, ends not extended
    $x0 = [math]::Min($sx, $ex); $x1 = [math]::Max($sx, $ex)
    $y0 = [math]::Min($sy, $ey) - $h; $y1 = [math]::Max($sy, $ey) + $h
    Emit ('<polygon points="{0},{1} {2},{1} {2},{3} {0},{3}"/>' -f (N $x0), (N $y0), (N $x1), (N $y1))
    continue
  }
  if ($w.kind -eq 'bar') {   # counter: worktop over base cabinets on the kitchen side, overhang on the living side
    $x0 = [math]::Min($sx, $ex); $x1 = [math]::Max($sx, $ex)
    $y0 = [math]::Min($sy, $ey) - $h; $y1 = [math]::Max($sy, $ey) + $h
    [void]$openSyms.AppendLine(('<rect x="{0}" y="{1}" width="{2}" height="{3}" fill="#e4e4e4" stroke="#000" stroke-width="0.03"/>' -f (N $x0), (N $y0), (N ($x1 - $x0)), (N ($y1 - $y0))))
    $barTy = $y0 - 0.07; $barFill = '#000'
    if (($y1 - $y0) -ge 0.4) { $barTy = ($y0 + $y1) / 2 + 0.05; $barFill = '#444' }   # deep counter: label inside it
    if ($w.cabinet_depth) {
      $yc = $y1 - [double]$w.cabinet_depth   # cabinet front edge on the living side, dashed (below the worktop)
      [void]$openSyms.AppendLine(('<line x1="{0}" y1="{1}" x2="{2}" y2="{1}" stroke="#000" stroke-width="0.012" stroke-dasharray="0.06 0.04"/>' -f (N $x0), (N $yc), (N $x1)))
      $barTy = ($yc + $y1) / 2 + 0.05
    }
    [void]$openSyms.AppendLine(('<text x="{0}" y="{1}" font-size="0.13" font-weight="700" text-anchor="middle" fill="{2}">Counter / bar</text>' -f (N (($x0 + $x1) / 2)), (N $barTy), $barFill))
    continue
  }
  $ops = @()
  foreach ($o in @($w.openings)) {
    if ($null -ne $o) { $ops += [pscustomobject]@{ a = [double]$o.offset; b = [double]$o.offset + [double]$o.width; o = $o } }
  }
  $ops = @($ops | Sort-Object a)
  $segs = @(); $cur = -$h
  foreach ($op in $ops) {
    if ($op.a -gt $cur) { $segs += , @($cur, $op.a) }
    $cur = [math]::Max($cur, $op.b)
  }
  if ($cur -lt $L + $h) { $segs += , @($cur, ($L + $h)) }
  foreach ($s in $segs) {
    $a = $s[0]; $b = $s[1]
    $pts = @(
      @(($sx + $ux * $a + $nx * $h), ($sy + $uy * $a + $ny * $h)),
      @(($sx + $ux * $b + $nx * $h), ($sy + $uy * $b + $ny * $h)),
      @(($sx + $ux * $b - $nx * $h), ($sy + $uy * $b - $ny * $h)),
      @(($sx + $ux * $a - $nx * $h), ($sy + $uy * $a - $ny * $h))
    )
    $ps = ($pts | ForEach-Object { (N $_[0]) + ',' + (N $_[1]) }) -join ' '
    Emit ('<polygon points="{0}"/>' -f $ps)
  }
  # opening symbols
  foreach ($op in $ops) {
    $o = $op.o; $a = $op.a; $b = $op.b; $wd = $b - $a
    $ax = $sx + $ux * $a; $ay = $sy + $uy * $a; $bxp = $sx + $ux * $b; $byp = $sy + $uy * $b
    if ($o.type -match 'window') {
      $d = $t * 0.25
      foreach ($sg in @(1, -1)) {
        [void]$openSyms.AppendLine(('<line x1="{0}" y1="{1}" x2="{2}" y2="{3}" stroke="#000" stroke-width="0.014"/>' -f (N ($ax + $nx * $d * $sg)), (N ($ay + $ny * $d * $sg)), (N ($bxp + $nx * $d * $sg)), (N ($byp + $ny * $d * $sg))))
      }
    }
    elseif ($o.type -match 'arch') { }
    elseif ($o.type -match 'sliding') {
      # two overlapping sliding panels, one on each side of the wall centre line
      $d = $t * 0.22; $pw = $wd * 0.55
      $p1ex = $ax + $ux * $pw; $p1ey = $ay + $uy * $pw
      $p2sx = $bxp - $ux * $pw; $p2sy = $byp - $uy * $pw
      [void]$openSyms.AppendLine(('<line x1="{0}" y1="{1}" x2="{2}" y2="{3}" stroke="#000" stroke-width="0.02"/>' -f (N ($ax + $nx * $d)), (N ($ay + $ny * $d)), (N ($p1ex + $nx * $d)), (N ($p1ey + $ny * $d))))
      [void]$openSyms.AppendLine(('<line x1="{0}" y1="{1}" x2="{2}" y2="{3}" stroke="#000" stroke-width="0.02"/>' -f (N ($p2sx - $nx * $d)), (N ($p2sy - $ny * $d)), (N ($bxp - $nx * $d)), (N ($byp - $ny * $d))))
    }
    else {
      $cxm = $sx + $ux * ($a + $wd / 2); $cym = $sy + $uy * ($a + $wd / 2)
      $rA = RoomAt ($cxm + $nx * $wd / 2) ($cym + $ny * $wd / 2)
      $rB = RoomAt ($cxm - $nx * $wd / 2) ($cym - $ny * $wd / 2)
      $sgn = 1
      if ($o.swing) {
        $dv = @{ north = @(0,-1); south = @(0,1); east = @(1,0); west = @(-1,0) }[[string]$o.swing]
        if (($nx * $dv[0] + $ny * $dv[1]) -lt 0) { $sgn = -1 }
      } elseif ($rA -and $rA -ne 'Corridor') { $sgn = 1 }
      elseif ($rB -and $rB -ne 'Corridor') { $sgn = -1 }
      $snx = $nx * $sgn; $sny = $ny * $sgn
      $cross = $ux * $sny - $uy * $snx
      if ($o.hinge -eq 'end') {
        $p1x = $bxp + $snx * $wd; $p1y = $byp + $sny * $wd
        $sweep = 1; if ($cross -gt 0) { $sweep = 0 }
        $lx1 = $bxp; $ly1 = $byp; $mx0 = $ax; $my0 = $ay
      } else {
        $p1x = $ax + $snx * $wd; $p1y = $ay + $sny * $wd
        $sweep = 0; if ($cross -gt 0) { $sweep = 1 }
        $lx1 = $ax; $ly1 = $ay; $mx0 = $bxp; $my0 = $byp
      }
      [void]$openSyms.AppendLine(('<line x1="{0}" y1="{1}" x2="{2}" y2="{3}" stroke="#000" stroke-width="0.03"/>' -f (N $lx1), (N $ly1), (N $p1x), (N $p1y)))
      [void]$openSyms.AppendLine(('<path d="M {0} {1} A {2} {2} 0 0 {3} {4} {5}" fill="none" stroke="#000" stroke-width="0.012"/>' -f (N $mx0), (N $my0), (N $wd), $sweep, (N $p1x), (N $p1y)))
    }
  }
}
Emit '</g>'
Emit '<g id="openings">'
Emit $openSyms.ToString().TrimEnd()
Emit '</g>'

# ---- columns ----
Emit '<g id="columns" fill="#000">'
foreach ($c in $Plan.columns) {
  $cw = [double]$c.w; $ch = [double]$c.h
  Emit ('<rect x="{0}" y="{1}" width="{2}" height="{3}"/>' -f (N ([double]$c.centre[0] - $cw / 2)), (N ([double]$c.centre[1] - $ch / 2)), (N $cw), (N $ch))
}
Emit '</g>'

# ---- kitchen fixtures (plan.json kitchen_fixtures + kitchen_drain; all estimated) ----
$zoneStyle = @{ water = @('#E6F1FB', '#185FA5'); gas = @('#FAECE7', '#993C1D'); storage = @('#F5F4EE', '#5F5E5A'); fridge = @('#F1EFE8', '#888780') }
Emit '<g id="kitchen-fixtures" stroke-width="0.02">'
foreach ($k in $Plan.kitchen_fixtures) {
  $kr = $k.rect
  $kx0 = [double]$kr[0]; $ky0 = [double]$kr[1]; $kx1 = [double]$kr[2]; $ky1 = [double]$kr[3]
  if ($k.zone -eq 'hood') {
    Emit ('<rect x="{0}" y="{1}" width="{2}" height="{3}" fill="none" stroke="#993C1D" stroke-width="0.015" stroke-dasharray="0.06 0.04"/>' -f (N $kx0), (N $ky0), (N ($kx1 - $kx0)), (N ($ky1 - $ky0)))
    continue
  }
  $st = $zoneStyle[$k.zone]
  Emit ('<rect x="{0}" y="{1}" width="{2}" height="{3}" fill="{4}" stroke="{5}"/>' -f (N $kx0), (N $ky0), (N ($kx1 - $kx0)), (N ($ky1 - $ky0)), $st[0], $st[1])
  # label: plan.json "label" (or the name), '|' splits it onto lines, optional label_dy moves it vertically
  $lbl = if ($k.label) { [string]$k.label } else { [string]$k.name }
  $lblDy = 0; if ($k.label_dy) { $lblDy = [double]$k.label_dy }
  $lblY = (($ky0 + $ky1) / 2) + 0.04 + $lblDy
  $parts = $lbl.Split('|')
  for ($pi = 0; $pi -lt $parts.Count; $pi++) {
    Emit ('<text x="{0}" y="{1}" font-size="0.1" text-anchor="middle" fill="#222">{2}</text>' -f (N (($kx0 + $kx1) / 2)), (N ($lblY + ($pi - ($parts.Count - 1) / 2) * 0.11)), $parts[$pi])
  }
}
$dr = $Plan.kitchen_drain
Emit ('<line x1="{0}" y1="{1}" x2="{2}" y2="{1}" stroke="#185FA5" stroke-width="0.02" stroke-dasharray="0.08 0.05"/>' -f (N $dr.from[0]), (N $dr.from[1]), (N $dr.to[0]))
Emit ('<circle cx="{0}" cy="{1}" r="0.05" fill="#185FA5"/>' -f (N $dr.from[0]), (N $dr.from[1]))
Emit ('<circle cx="{0}" cy="{1}" r="0.08" fill="none" stroke="#185FA5" stroke-width="0.02"/>' -f (N $dr.stack[0]), (N $dr.stack[1]))
Emit '</g>'

# ---- outdoor outlines ----
Emit '<g id="outdoor" fill="none" stroke="#888" stroke-width="0.015" stroke-dasharray="0.09 0.06">'
foreach ($o in $Plan.outdoor) {
  $r = $o.rect
  Emit ('<rect x="{0}" y="{1}" width="{2}" height="{3}"/>' -f (N $r[0]), (N $r[1]), (N ($r[2] - $r[0])), (N ($r[3] - $r[1])))
}
Emit '</g>'

# ---- labels ----
function Label($name, $rect, $extra, $cx, $cy, $fs, $col) {
  $w = [double]$rect[2] - [double]$rect[0]; $d = [double]$rect[3] - [double]$rect[1]
  $area = $w * $d
  if ($extra) { $area += ([double]$extra[2] - [double]$extra[0]) * ([double]$extra[3] - [double]$extra[1]) }
  $sz = ('{0} {1} {2} m' -f $w.ToString('0.00', $inv), $TIMES, $d.ToString('0.00', $inv))
  $ar = ('{0} m{1}' -f $area.ToString('0.00', $inv), $SQ)
  $nm = $name -replace ' \(one room\)', ''
  # narrow areas (under 1.4 m wide): the name is wrapped to one word per line so it stays inside the outline
  $lines = @($nm); if ($w -lt 1.4 -and $nm.Contains(' ')) { $lines = @($nm.Split(' ')) }
  $cy -= ($lines.Count - 1) * $fs * 0.5
  for ($i = 0; $i -lt $lines.Count; $i++) {
    Emit ('<text x="{0}" y="{1}" font-size="{2}" font-weight="700" text-anchor="middle" fill="{4}">{3}</text>' -f (N $cx), (N ($cy - $fs * 0.5 + $i * $fs * 1.15)), (N $fs), $lines[$i], $col)
  }
  $cy += ($lines.Count - 1) * $fs * 1.15
  Emit ('<text x="{0}" y="{1}" font-size="{2}" text-anchor="middle" fill="{4}">{3}</text>' -f (N $cx), (N ($cy + $fs * 0.85)), (N ($fs * 0.78)), $sz, $col)
  Emit ('<text x="{0}" y="{1}" font-size="{2}" text-anchor="middle" fill="{4}">{3}</text>' -f (N $cx), (N ($cy + $fs * 2.0)), (N ($fs * 0.78)), $ar, $col)
}
Emit '<g id="room-labels">'
foreach ($r in $Plan.rooms) {
  $cx = ([double]$r.rect[0] + [double]$r.rect[2]) / 2; $cy = ([double]$r.rect[1] + [double]$r.rect[3]) / 2 - 0.1
  if ($r.label_dy) { $cy += [double]$r.label_dy }
  Label $r.name $r.rect $r.extra_rect $cx $cy 0.21 '#000'
}
Emit '</g>'
Emit '<g id="outdoor-labels">'
foreach ($o in $Plan.outdoor) {
  $cx = ([double]$o.rect[0] + [double]$o.rect[2]) / 2; $cy = ([double]$o.rect[1] + [double]$o.rect[3]) / 2 - 0.1
  $fs = 0.15
  if (([double]$o.rect[2] - [double]$o.rect[0]) -lt 1.4) { $fs = 0.13 }
  Label $o.name $o.rect $null $cx $cy $fs '#666'
}
Emit '</g>'

# ---- overall dimensions (top and left) ----
$ty = $by0 - 0.35
Emit '<g id="dimensions" stroke="#000" stroke-width="0.014" fill="#000">'
Emit ('<line x1="{0}" y1="{1}" x2="{0}" y2="{2}"/>' -f (N $bx0), (N ($by0 - 0.1)), (N ($ty - 0.12)))
Emit ('<line x1="{0}" y1="{1}" x2="{0}" y2="{2}"/>' -f (N $bx1), (N ($by0 - 0.1)), (N ($ty - 0.12)))
Emit ('<line x1="{0}" y1="{1}" x2="{2}" y2="{1}"/>' -f (N $bx0), (N $ty), (N $bx1))
Emit ('<line x1="{0}" y1="{1}" x2="{2}" y2="{3}"/>' -f (N ($bx0 - 0.08)), (N ($ty + 0.08)), (N ($bx0 + 0.08)), (N ($ty - 0.08)))
Emit ('<line x1="{0}" y1="{1}" x2="{2}" y2="{3}"/>' -f (N ($bx1 - 0.08)), (N ($ty + 0.08)), (N ($bx1 + 0.08)), (N ($ty - 0.08)))
Emit ('<text x="{0}" y="{1}" font-size="0.22" text-anchor="middle" stroke="none">{2} m</text>' -f (N (($bx0 + $bx1) / 2)), (N ($ty - 0.1)), $bw.ToString('0.00', $inv))
$lx = $bx0 - 0.4
Emit ('<line x1="{0}" y1="{1}" x2="{2}" y2="{1}"/>' -f (N ($bx0 - 0.1)), (N $by0), (N ($lx - 0.12)))
Emit ('<line x1="{0}" y1="{1}" x2="{2}" y2="{1}"/>' -f (N ($bx0 - 0.1)), (N $by1), (N ($lx - 0.12)))
Emit ('<line x1="{0}" y1="{1}" x2="{0}" y2="{2}"/>' -f (N $lx), (N $by0), (N $by1))
Emit ('<line x1="{0}" y1="{1}" x2="{2}" y2="{3}"/>' -f (N ($lx - 0.08)), (N ($by0 + 0.08)), (N ($lx + 0.08)), (N ($by0 - 0.08)))
Emit ('<line x1="{0}" y1="{1}" x2="{2}" y2="{3}"/>' -f (N ($lx - 0.08)), (N ($by1 + 0.08)), (N ($lx + 0.08)), (N ($by1 - 0.08)))
Emit ('<text transform="translate({0} {1}) rotate(-90)" font-size="0.22" text-anchor="middle" stroke="none">{2} m</text>' -f (N ($lx - 0.1)), (N (($by0 + $by1) / 2)), $bh.ToString('0.00', $inv))
Emit '</g>'

# ---- written dimensions from the photo (plan.json drawn_dimensions) ----
Emit '<g id="written-dimensions" stroke="#1a5fb4" stroke-width="0.012" fill="#1a5fb4">'
foreach ($dm in @($Plan.drawn_dimensions)) {
  if ($null -eq $dm) { continue }
  $at = [double]$dm.at; $f = [double]$dm.from; $tt = [double]$dm.to; $mid = ($f + $tt) / 2
  if ($dm.orientation -eq 'h') {
    Emit ('<line x1="{0}" y1="{1}" x2="{2}" y2="{1}"/>' -f (N $f), (N $at), (N $tt))
    Emit ('<line x1="{0}" y1="{1}" x2="{0}" y2="{2}"/>' -f (N $f), (N ($at - 0.08)), (N ($at + 0.08)))
    Emit ('<line x1="{0}" y1="{1}" x2="{0}" y2="{2}"/>' -f (N $tt), (N ($at - 0.08)), (N ($at + 0.08)))
    Emit ('<text x="{0}" y="{1}" font-size="0.17" text-anchor="middle" stroke="none">{2}</text>' -f (N $mid), (N ($at - 0.08)), $dm.text)
  } else {
    Emit ('<line x1="{0}" y1="{1}" x2="{0}" y2="{2}"/>' -f (N $at), (N $f), (N $tt))
    Emit ('<line x1="{0}" y1="{1}" x2="{2}" y2="{1}"/>' -f (N ($at - 0.08)), (N $f), (N ($at + 0.08)))
    Emit ('<line x1="{0}" y1="{1}" x2="{2}" y2="{1}"/>' -f (N ($at - 0.08)), (N $tt), (N ($at + 0.08)))
    Emit ('<text transform="translate({0} {1}) rotate(-90)" font-size="0.17" text-anchor="middle" stroke="none">{2}</text>' -f (N ($at - 0.1)), (N $mid), $dm.text)
  }
}
Emit '</g>'

# ---- scale bar ----
$sy0 = $by1 + 0.7
Emit ('<g id="scalebar" stroke="#000" stroke-width="0.03" fill="#000"><line x1="0" y1="{0}" x2="2" y2="{0}"/><line x1="0" y1="{1}" x2="0" y2="{2}" stroke-width="0.02"/><line x1="1" y1="{1}" x2="1" y2="{2}" stroke-width="0.02"/><line x1="2" y1="{1}" x2="2" y2="{2}" stroke-width="0.02"/>' -f (N $sy0), (N ($sy0 - 0.07)), (N ($sy0 + 0.07)))
Emit ('<text x="0" y="{0}" font-size="0.14" text-anchor="middle" stroke="none">0</text><text x="1" y="{0}" font-size="0.14" text-anchor="middle" stroke="none">1</text><text x="2" y="{0}" font-size="0.14" text-anchor="middle" stroke="none">2 m</text></g>' -f (N ($sy0 + 0.3)))
Emit '</svg>'

[IO.File]::WriteAllText("$dir\plan.svg", $sb.ToString(), (New-Object Text.UTF8Encoding $false))
"bounds: x $bx0..$bx1  y $by0..$by1  => $bw x $bh"
"svg bytes: " + (Get-Item "$dir\plan.svg").Length
