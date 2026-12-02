$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path "secrets" | Out-Null
$names = @("db_app_password","db_admin_password","jwt_secret","service_token","encryption_key","telephony_secret","outbound_webhook_secret","backup_passphrase","grafana_password")
foreach ($n in $names) {
  $p = Join-Path "secrets" $n
  if (!(Test-Path $p)) {
    $bytes = New-Object byte[] 32
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $hex = -join ($bytes | ForEach-Object { $_.ToString("x2") })
    [System.IO.File]::WriteAllText($p, $hex)
  }
}
if (!(Test-Path ".env")) { Copy-Item ".env.example" ".env" }
Write-Host "Secrets & .env initialized."
