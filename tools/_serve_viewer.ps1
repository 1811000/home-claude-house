param([int]$Port = 8766)
# Static server for the three.js house viewer: serves only viewer/ and plan/ from the project root
# (the viewer fetches ../plan/plan.json). No Python or Node needed.
$base = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$sep = [string][IO.Path]::DirectorySeparatorChar
$allowed = @(
  ([IO.Path]::GetFullPath((Join-Path $base 'viewer')) + $sep),
  ([IO.Path]::GetFullPath((Join-Path $base 'plan')) + $sep)
)
$types = @{ '.html'='text/html; charset=utf-8'; '.svg'='image/svg+xml'; '.json'='application/json'; '.png'='image/png'; '.jpg'='image/jpeg';
            '.js'='text/javascript; charset=utf-8'; '.mjs'='text/javascript; charset=utf-8'; '.css'='text/css; charset=utf-8'; '.map'='application/json' }
$l = New-Object System.Net.HttpListener
$l.Prefixes.Add("http://localhost:$Port/")
$l.Start()
Write-Host "Serving viewer/ and plan/ on http://localhost:$Port/viewer/"
while ($l.IsListening) {
  $c = $l.GetContext()
  try {
    $rel = [Uri]::UnescapeDataString($c.Request.Url.AbsolutePath.TrimStart('/'))
    if ($c.Request.HttpMethod -eq 'POST' -and $rel -eq '__note') {
      # A saved note from the viewer: append it as one JSON line to tools/_notes_inbox.log (watched from the chat)
      $rd = New-Object IO.StreamReader($c.Request.InputStream, [Text.Encoding]::UTF8)
      $body = $rd.ReadToEnd()
      if ($body.Length -gt 20000) { $c.Response.StatusCode = 413 }
      else {
        $obj = $body | ConvertFrom-Json
        $line = ($obj | ConvertTo-Json -Compress -Depth 6)
        [IO.File]::AppendAllText((Join-Path $base 'tools\_notes_inbox.log'), $line + "`n", (New-Object Text.UTF8Encoding($false)))
        $c.Response.StatusCode = 204
      }
    } elseif ($rel -eq '') {
      $c.Response.StatusCode = 302
      $c.Response.RedirectLocation = '/viewer/index.html'
    } else {
      if ($rel.EndsWith('/')) { $rel += 'index.html' }
      $p = [IO.Path]::GetFullPath((Join-Path $base $rel))
      $ok = $false
      foreach ($a in $allowed) { if ($p.StartsWith($a, [StringComparison]::OrdinalIgnoreCase)) { $ok = $true } }
      if ($ok -and (Test-Path -LiteralPath $p -PathType Leaf)) {
        $b = [IO.File]::ReadAllBytes($p)
        $ext = [IO.Path]::GetExtension($p).ToLower()
        $c.Response.ContentType = if ($types.ContainsKey($ext)) { $types[$ext] } else { 'application/octet-stream' }
        $c.Response.Headers.Add('Cache-Control', 'no-store')
        $c.Response.OutputStream.Write($b, 0, $b.Length)
      } else { $c.Response.StatusCode = 404 }
    }
  } catch { $c.Response.StatusCode = 500 }
  $c.Response.Close()
}
