# Builds plan/side_by_side.png: source/Floor_plan.jpg on the left, plan/plan.svg on the right.
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$edge = @('C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe','C:\Program Files\Microsoft\Edge\Application\msedge.exe') | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $edge) { throw 'msedge.exe not found' }
$tmp = Join-Path $root 'plan\_side.html'
$html = @'
<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#fff;display:flex;font:14px Segoe UI,sans-serif}
div{width:1200px;height:860px;display:flex;flex-direction:column;align-items:center;border-right:1px solid #ccc}
h3{margin:6px}img{max-width:1180px;max-height:800px}
</style>
<div><h3>Original photo</h3><img src="../source/Floor_plan.jpg"></div>
<div><h3>Generated plan.svg</h3><img src="plan.svg"></div>
'@
[IO.File]::WriteAllText($tmp, $html, (New-Object Text.UTF8Encoding $false))
$out = Join-Path $root 'plan\side_by_side.png'
& $edge --headless --disable-gpu --allow-file-access-from-files --hide-scrollbars --window-size=2400,860 "--screenshot=$out" ("file:///" + $tmp.Replace('\','/'))
Start-Sleep -Seconds 4
Remove-Item $tmp -ErrorAction SilentlyContinue
"png bytes: " + (Get-Item $out).Length
