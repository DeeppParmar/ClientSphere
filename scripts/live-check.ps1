$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

# Clean any stale processes on 3000, 4000, 8000 first
Get-NetTCPConnection -LocalPort 3000,4000,8000 -ErrorAction SilentlyContinue | ForEach-Object {
  Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue
}

$py = Start-Process -FilePath "python" -ArgumentList "-m","uvicorn","app.main:app","--host","127.0.0.1","--port","8000" -WorkingDirectory "$root\py" -PassThru -WindowStyle Hidden
$api = Start-Process -FilePath "cmd.exe" -ArgumentList "/c","npx tsx src/index.ts" -WorkingDirectory "$root\api" -PassThru -WindowStyle Hidden
$web = Start-Process -FilePath "cmd.exe" -ArgumentList "/c","npm run start" -WorkingDirectory "$root\web" -PassThru -WindowStyle Hidden

$ok = $false
try {
  for ($i = 0; $i -lt 35; $i++) {
    try {
      $ph = Invoke-RestMethod "http://127.0.0.1:8000/health" -TimeoutSec 2
      $pr = Invoke-RestMethod "http://127.0.0.1:8000/ready" -TimeoutSec 2
      $ah = Invoke-RestMethod "http://127.0.0.1:4000/health" -TimeoutSec 2
      $ar = Invoke-RestMethod "http://127.0.0.1:4000/ready" -TimeoutSec 2
      $wh = Invoke-RestMethod "http://127.0.0.1:3000/api/health" -TimeoutSec 2
      if ($ph.status -eq "ok" -and $pr.status -eq "ready" -and $ah.status -eq "ok" -and $ar.status -eq "ready" -and $wh.status -eq "ok") {
        Write-Host "Health & Ready OK: py=$($ph.status)/$($pr.status) api=$($ah.status)/$($ar.status) web=$($wh.status)"
        $body = @{ email = "globex.rep@clientsphere.local"; password = "ClientSphere!2026"; orgSlug = "globex-iso" } | ConvertTo-Json
        $login = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4000/api/v1/auth/login" -ContentType "application/json" -Body $body
        try {
          Invoke-RestMethod -Uri "http://127.0.0.1:4000/api/v1/opportunities/11111111-1111-4111-8111-500000000001" -Headers @{ Authorization = "Bearer $($login.accessToken)" } | Out-Null
          Write-Host "ERROR: Cross-org read succeeded unexpectedly!"
          $ok = $false
        } catch {
          $code = $_.Exception.Response.StatusCode.value__
          Write-Host "Cross-org read attempt HTTP status: $code"
          if ($code -eq 404) { $ok = $true }
        }
        break
      }
    } catch {}
    Start-Sleep -Seconds 1
  }
} finally {
  Get-NetTCPConnection -LocalPort 3000,4000,8000 -ErrorAction SilentlyContinue | ForEach-Object {
    Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue
  }
  Stop-Process -Id $py.Id,$api.Id,$web.Id -Force -ErrorAction SilentlyContinue
}

if (-not $ok) { exit 1 }
exit 0
