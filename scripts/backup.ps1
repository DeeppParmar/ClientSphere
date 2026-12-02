param(
  [string]$OutDir = "backups"
)
$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$ts = Get-Date -Format "yyyyMMdd-HHmmss"
$plain = Join-Path $OutDir "clientsphere-$ts.json"
$enc = Join-Path $OutDir "clientsphere-$ts.enc"

$hasDocker = Get-Command docker -ErrorAction SilentlyContinue
$dockerRunning = $false
if ($hasDocker) {
  docker info *> $null
  if ($LASTEXITCODE -eq 0) { $dockerRunning = $true }
}

if ($dockerRunning -and (docker compose ps -q postgres 2>$null)) {
  $sqlPath = Join-Path $OutDir "clientsphere-$ts.sql"
  docker compose exec -T postgres pg_dump -U postgres clientsphere | Out-File -Encoding utf8 $sqlPath
  $bytes = [System.IO.File]::ReadAllBytes($sqlPath)
  Remove-Item $sqlPath
} else {
  Push-Location api
  $snapshot = npx tsx ..\scripts\db-snapshot.ts
  if ($LASTEXITCODE -ne 0) { Pop-Location; throw "Snapshot export failed" }
  Pop-Location
  $snapshot | Out-File -Encoding utf8 $plain
  $bytes = [System.IO.File]::ReadAllBytes($plain)
  Remove-Item $plain
}

$pass = if ($env:BACKUP_ENCRYPTION_PASSPHRASE) { $env:BACKUP_ENCRYPTION_PASSPHRASE } elseif (Test-Path "secrets\backup_passphrase.txt") { (Get-Content "secrets\backup_passphrase.txt" -Raw).Trim() } else { "clientsphere-local-backup-key" }
$sha = [System.Security.Cryptography.SHA256]::Create()
$key = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($pass))
$aes = [System.Security.Cryptography.Aes]::Create()
$aes.Key = $key
$aes.GenerateIV()
$ms = New-Object System.IO.MemoryStream
$ms.Write($aes.IV, 0, $aes.IV.Length)
$cs = New-Object System.Security.Cryptography.CryptoStream($ms, $aes.CreateEncryptor(), [System.Security.Cryptography.CryptoStreamMode]::Write)
$cs.Write($bytes, 0, $bytes.Length)
$cs.FlushFinalBlock()
$encBytes = $ms.ToArray()
[System.IO.File]::WriteAllBytes($enc, $encBytes)
Copy-Item $enc (Join-Path $OutDir "latest.enc") -Force

$hashHex = (Get-FileHash $enc -Algorithm SHA256).Hash.ToLowerInvariant()
$hashHex | Out-File -Encoding ascii "$enc.sha256"
$hashHex | Out-File -Encoding ascii (Join-Path $OutDir "latest.enc.sha256")

# Retention policy: keep last 7 daily snapshots (+ up to 4 Sunday weekly snapshots)
$allBackups = Get-ChildItem -Path $OutDir -Filter "clientsphere-*.enc" | Sort-Object CreationTime -Descending
$dailyKeep = $allBackups | Select-Object -First 7
$weeklyKeep = $allBackups | Where-Object { $_.CreationTime.DayOfWeek -eq 'Sunday' } | Select-Object -First 4
$keepSet = @{}
foreach ($f in ($dailyKeep + $weeklyKeep)) { if ($f) { $keepSet[$f.FullName] = $true } }
foreach ($f in $allBackups) {
  if (-not $keepSet.ContainsKey($f.FullName)) {
    Remove-Item $f.FullName -Force -ErrorAction SilentlyContinue
    Remove-Item "$($f.FullName).sha256" -Force -ErrorAction SilentlyContinue
  }
}

Write-Host "Encrypted backup written: $enc (SHA-256: $hashHex)"
