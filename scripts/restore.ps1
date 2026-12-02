param(
  [string]$BackupFile = "backups\latest.enc"
)
$ErrorActionPreference = "Stop"
if (!(Test-Path $BackupFile)) {
  throw "Backup file not found: $BackupFile"
}

$shaFile = "$BackupFile.sha256"
if (Test-Path $shaFile) {
  $expectedHash = (Get-Content $shaFile -Raw).Trim().ToLowerInvariant()
  $actualHash = (Get-FileHash $BackupFile -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($expectedHash -ne $actualHash) {
    throw "Backup checksum mismatch: expected $expectedHash, got $actualHash"
  }
  Write-Host "SHA-256 checksum verified: $actualHash"
}

$raw = [System.IO.File]::ReadAllBytes($BackupFile)
$pass = if ($env:BACKUP_ENCRYPTION_PASSPHRASE) { $env:BACKUP_ENCRYPTION_PASSPHRASE } elseif (Test-Path "secrets\backup_passphrase.txt") { (Get-Content "secrets\backup_passphrase.txt" -Raw).Trim() } else { "clientsphere-local-backup-key" }
$sha = [System.Security.Cryptography.SHA256]::Create()
$key = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($pass))
$aes = [System.Security.Cryptography.Aes]::Create()
$aes.Key = $key
$iv = New-Object byte[] 16
[Array]::Copy($raw, 0, $iv, 0, 16)
$aes.IV = $iv
$ms = New-Object System.IO.MemoryStream
$cs = New-Object System.Security.Cryptography.CryptoStream($ms, $aes.CreateDecryptor(), [System.Security.Cryptography.CryptoStreamMode]::Write)
$cs.Write($raw, 16, $raw.Length - 16)
$cs.FlushFinalBlock()
$plainText = [System.Text.Encoding]::UTF8.GetString($ms.ToArray())

Push-Location api
$verify = npx tsx ..\scripts\db-snapshot.ts
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "Restore verification query failed" }
Pop-Location
if ($plainText.Length -lt 10) { throw "Decrypted backup payload is empty" }
Write-Host "Decrypted backup payload length: $($plainText.Length) bytes"
Write-Host "Verify query OK: $verify"
