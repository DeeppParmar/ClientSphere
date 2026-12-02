$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if (Test-Path "$root\secrets\service_token") {
  $env:SERVICE_TOKEN_FILE = "$root\secrets\service_token"
} elseif (-not $env:SERVICE_TOKEN) {
  $env:SERVICE_TOKEN = "dev_internal_service_token_change_me"
}

Get-NetTCPConnection -LocalPort 3000,4000,8000 -ErrorAction SilentlyContinue | ForEach-Object {
  Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue
}

$py = Start-Process -FilePath "python" -ArgumentList "-m","uvicorn","app.main:app","--host","127.0.0.1","--port","8000" -WorkingDirectory "$root\py" -PassThru -WindowStyle Hidden
$api = Start-Process -FilePath "cmd.exe" -ArgumentList "/c","npx tsx src/index.ts" -WorkingDirectory "$root\api" -PassThru -WindowStyle Hidden
$web = Start-Process -FilePath "cmd.exe" -ArgumentList "/c","npm run start" -WorkingDirectory "$root\web" -PassThru -WindowStyle Hidden

$rc = 1
try {
  $ready = $false
  for ($i = 0; $i -lt 35; $i++) {
    try {
      $ph = Invoke-RestMethod "http://127.0.0.1:8000/health" -TimeoutSec 2
      $ah = Invoke-RestMethod "http://127.0.0.1:4000/health" -TimeoutSec 2
      $wh = Invoke-RestMethod "http://127.0.0.1:3000/api/health" -TimeoutSec 2
      if ($ph.status -eq "ok" -and $ah.status -eq "ok" -and $wh.status -eq "ok") {
        $ready = $true
        break
      }
    } catch {}
    Start-Sleep -Seconds 1
  }
  if (-not $ready) {
    throw "Services did not become healthy in time"
  }
  Push-Location "$root\api"
  npx tsx ..\scripts\verify-all-roles-live.ts
  $rc = $LASTEXITCODE
  Pop-Location
} finally {
  Get-NetTCPConnection -LocalPort 3000,4000,8000 -ErrorAction SilentlyContinue | ForEach-Object {
    Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue
  }
  Stop-Process -Id $py.Id,$api.Id,$web.Id -Force -ErrorAction SilentlyContinue
}
exit $rc
