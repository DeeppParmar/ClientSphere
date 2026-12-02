param(
  [string]$Mode = ""
)
$ErrorActionPreference = "Stop"

$hasDocker = Get-Command docker -ErrorAction SilentlyContinue
$dockerOk = $false
if ($hasDocker) {
  docker info *> $null
  if ($LASTEXITCODE -eq 0) { $dockerOk = $true }
}

$results = @()

function Add-Check($Name, $Ok, $Detail) {
  $script:results += [PSCustomObject]@{ Check = $Name; Status = $(if ($Ok) { "PASS" } else { "FAIL" }); Detail = $Detail }
}

Push-Location "$PSScriptRoot\..\api"
try {
  npm run lint *> $null
  Add-Check "API TypeScript lint" ($LASTEXITCODE -eq 0) "tsc --noEmit"
  npx tsx src/tests/local-runner.ts *> $null
  Add-Check "API Security & CRM suite" ($LASTEXITCODE -eq 0) "6 test groups (auth, access-matrix, tenant/RLS, merge/409, pipeline, imports/webhooks)"
} finally { Pop-Location }

Push-Location "$PSScriptRoot\..\py"
try {
  python -m pytest -q *> $null
  Add-Check "Intelligence pytest suite" ($LASTEXITCODE -eq 0) "8/8 deterministic tests"
} finally { Pop-Location }

Push-Location "$PSScriptRoot\..\web"
try {
  npm run lint *> $null
  $lintOk = ($LASTEXITCODE -eq 0)
  npx tsx src/components/local-ui-check.tsx *> $null
  $uiOk = ($LASTEXITCODE -eq 0)
  Add-Check "Web TypeScript + UI checks" ($lintOk -and $uiOk) "next tsc + StatusChip/EmptyState/formatMoney"
} finally { Pop-Location }

Push-Location "$PSScriptRoot\.."
try {
  node scripts/migration-lint.mjs *> $null
  Add-Check "Migration CHECKSUMS lint" ($LASTEXITCODE -eq 0) "db/migrations/CHECKSUMS verified"
  npx --prefix api tsx scripts/capstone.ts *> $null
  Add-Check "Capstone 12-item check" ($LASTEXITCODE -eq 0) "scripts/capstone.ts"
} finally { Pop-Location }

if ($dockerOk -and $Mode -eq "full") {
  $proj = "csverify_$(Get-Date -Format 'HHmmss')"
  $tmp = Join-Path $env:TEMP $proj
  git clone --depth 1 "$PSScriptRoot\.." $tmp *> $null
  Push-Location $tmp
  try {
    pwsh -File scripts/init-secrets.ps1 *> $null
    docker compose -p $proj up -d --build *> $null
    Add-Check "Fresh-clone Docker Compose" ($LASTEXITCODE -eq 0) "Project $proj"
  } finally {
    docker compose -p $proj down -v *> $null
    Pop-Location
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  }
} elseif ($Mode -eq "full") {
  Add-Check "Fresh-clone Docker Compose" $false "Docker Desktop daemon not installed on host (manual verification required)"
}

Write-Host "`n=== ClientSphere Preflight Check Table ==="
$results | Format-Table -AutoSize
$fails = ($results | Where-Object { $_.Status -eq "FAIL" }).Count
if ($fails -gt 0) { exit 1 }
