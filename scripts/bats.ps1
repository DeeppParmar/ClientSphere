param(
  [Parameter(Mandatory = $true)][ValidateSet("setup", "run", "test", "demo", "incident", "stop")]
  [string]$Action
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Test-Docker {
  $cmd = Get-Command docker -ErrorAction SilentlyContinue
  if (-not $cmd) { return $false }
  docker info *> $null
  return ($LASTEXITCODE -eq 0)
}

function Stop-LocalPorts {
  Get-NetTCPConnection -LocalPort 3000,4000,8000 -ErrorAction SilentlyContinue | ForEach-Object {
    Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue
  }
}

$useDocker = Test-Docker

switch ($Action) {
  "setup" {
    pwsh -NoProfile -ExecutionPolicy Bypass -File scripts\init-secrets.ps1
    if ($LASTEXITCODE -ne 0) { exit 1 }
    if ($useDocker) {
      docker compose up -d --build
      if ($LASTEXITCODE -ne 0) { exit 1 }
      for ($i = 0; $i -lt 30; $i++) {
        try { if ((Invoke-RestMethod "http://127.0.0.1:4000/ready" -TimeoutSec 2).status -eq "ready") { break } } catch {}
        Start-Sleep -Seconds 2
      }
      docker compose exec -T api npm run migrate
      if ($LASTEXITCODE -ne 0) { exit 1 }
      docker compose exec -T api npm run seed
      exit $LASTEXITCODE
    }
    Write-Host "[Local Mode] Docker not available; initializing local PGlite DB + Web build..."
    Push-Location "$root\api"
    npm run migrate; if ($LASTEXITCODE -ne 0) { Pop-Location; exit 1 }
    npm run seed; if ($LASTEXITCODE -ne 0) { Pop-Location; exit 1 }
    Pop-Location
    if (-not (Test-Path "$root\web\.next\BUILD_ID")) {
      Push-Location "$root\web"
      npm run build; $rc = $LASTEXITCODE
      Pop-Location
      if ($rc -ne 0) { exit $rc }
    }
    Write-Host "Setup complete."
  }

  "run" {
    if ($useDocker) {
      docker compose up -d
      if ($LASTEXITCODE -ne 0) { exit 1 }
    } else {
      Write-Host "[Local Mode] Starting intelligence (8000), API (4000), Web (3000)..."
      Stop-LocalPorts
      if (-not (Test-Path "$root\web\.next\BUILD_ID")) {
        Push-Location "$root\web"; npm run build; Pop-Location
      }
      Start-Process "cmd.exe" -WorkingDirectory "$root\py" -ArgumentList "/k", "python -m uvicorn app.main:app --host 0.0.0.0 --port 8000" -WindowStyle Normal | Out-Null
      Start-Process "cmd.exe" -WorkingDirectory "$root\api" -ArgumentList "/k", "npx tsx src/index.ts" -WindowStyle Normal | Out-Null
      Start-Process "cmd.exe" -WorkingDirectory "$root\web" -ArgumentList "/k", "npm run start" -WindowStyle Normal | Out-Null
      for ($i = 0; $i -lt 30; $i++) {
        try {
          $p = Invoke-RestMethod "http://127.0.0.1:8000/health" -TimeoutSec 2
          $a = Invoke-RestMethod "http://127.0.0.1:4000/health" -TimeoutSec 2
          $w = Invoke-RestMethod "http://127.0.0.1:3000/api/health" -TimeoutSec 2
          if ($p.status -eq "ok" -and $a.status -eq "ok" -and $w.status -eq "ok") { break }
        } catch {}
        Start-Sleep -Seconds 1
      }
    }
    Start-Process "http://localhost:3000"
    Write-Host "Web UI:       http://localhost:3000"
    Write-Host "Express API:  http://localhost:4000/docs"
    Write-Host "Python FastAPI (intelligence): http://localhost:8000/docs"
    if ($useDocker) { Write-Host "Mailpit UI:   http://localhost:8025" }
    Write-Host "Demo Logins (password: ClientSphere!2026):"
    Write-Host "  emea.rep1@clientsphere.local | emea.mgr@clientsphere.local | na.rep1@clientsphere.local"
    Write-Host "  marketing@clientsphere.local | support@clientsphere.local  | admin@clientsphere.local"
  }

  "test" {
    New-Item -ItemType Directory -Force -Path "$root\evidence" | Out-Null
    if ($useDocker) {
      docker compose exec -T intelligence pytest -v 2>&1 | Tee-Object -FilePath "$root\evidence\py-test.log"; if ($LASTEXITCODE -ne 0) { exit 1 }
      docker compose exec -T api npm run lint 2>&1 | Tee-Object -FilePath "$root\evidence\api-lint.log"; if ($LASTEXITCODE -ne 0) { exit 1 }
      docker compose exec -T api npm test -- --coverage 2>&1 | Tee-Object -FilePath "$root\evidence\api-test.log"; if ($LASTEXITCODE -ne 0) { exit 1 }
      docker compose exec -T web npm run lint 2>&1 | Tee-Object -FilePath "$root\evidence\web-lint.log"; if ($LASTEXITCODE -ne 0) { exit 1 }
      docker compose exec -T web npm test 2>&1 | Tee-Object -FilePath "$root\evidence\web-test.log"; if ($LASTEXITCODE -ne 0) { exit 1 }
    } else {
      Write-Host "[Local Mode] Running intelligence, API, and Web suites..."
      Push-Location "$root\py"; python -m pytest -v 2>&1 | Tee-Object -FilePath "$root\evidence\py-test.log"; $rc1 = $LASTEXITCODE; Pop-Location
      if ($rc1 -ne 0) { exit $rc1 }
      Push-Location "$root\api"; npm run lint 2>&1 | Tee-Object -FilePath "$root\evidence\api-lint.log"; $rc2 = $LASTEXITCODE
      if ($rc2 -eq 0) { npx tsx src/tests/local-runner.ts 2>&1 | Tee-Object -FilePath "$root\evidence\api-test.log"; $rc2 = $LASTEXITCODE }
      Pop-Location
      if ($rc2 -ne 0) { exit $rc2 }
      Push-Location "$root\web"; npm run lint 2>&1 | Tee-Object -FilePath "$root\evidence\web-lint.log"; $rc3 = $LASTEXITCODE
      if ($rc3 -eq 0) { npx tsx src/components/local-ui-check.tsx 2>&1 | Tee-Object -FilePath "$root\evidence\web-test.log"; $rc3 = $LASTEXITCODE }
      Pop-Location
      if ($rc3 -ne 0) { exit $rc3 }
    }
    Write-Host "All test suites passed. Logs saved to evidence\."
  }

  "demo" {
    if ($useDocker) {
      docker compose exec -T api npx tsx ../scripts/capstone.ts
    } else {
      npx --prefix "$root\api" tsx "$root\scripts\capstone.ts"
    }
    exit $LASTEXITCODE
  }

  "incident" {
    if ($useDocker) {
      docker compose exec -T api npx tsx ../scripts/incident-sim.ts
    } else {
      npx --prefix "$root\api" tsx "$root\scripts\incident-sim.ts"
    }
    exit $LASTEXITCODE
  }

  "stop" {
    if ($useDocker) { docker compose down }
    Stop-LocalPorts
    Write-Host "ClientSphere services stopped."
  }
}
