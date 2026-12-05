param([int]$Port = 8765)
# Tiny static file server for previewing model.html (no Python or Node on this machine).
$root = Join-Path (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)) 'plan'
$types = @{ '.html'='text/html; charset=utf-8'; '.svg'='image/svg+xml'; '.json'='application/json'; '.png'='image/png'; '.jpg'='image/jpeg'; '.js'='text/javascript'; '.css'='text/css' }
$l = New-Object System.Net.HttpListener
$l.Prefixes.Add("http://localhost:$Port/")
$l.Start()
Write-Host "Serving $root on http://localhost:$Port/"
while ($l.IsListening) {
  $c = $l.GetContext()
  $rel = [Uri]::UnescapeDataString($c.Request.Url.AbsolutePath.TrimStart('/'))
  if ($rel -eq '') { $rel = 'model.html' }
  $p = [IO.Path]::GetFullPath((Join-Path $root $rel))
  if ($p.StartsWith($root) -and (Test-Path -LiteralPath $p -PathType Leaf)) {
    $b = [IO.File]::ReadAllBytes($p)
    $ext = [IO.Path]::GetExtension($p).ToLower()
    $c.Response.ContentType = if ($types.ContainsKey($ext)) { $types[$ext] } else { 'application/octet-stream' }
    $c.Response.OutputStream.Write($b, 0, $b.Length)
  } else { $c.Response.StatusCode = 404 }
  $c.Response.Close()
}
