# Kill any existing wrangler/node processes
Get-Process -Name wrangler -ErrorAction SilentlyContinue | Stop-Process -Force
Get-Process -Name node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*wrangler*' -or $_.Path -like '*node_modules*' } | Stop-Process -Force
Start-Sleep -Seconds 2

# Regenerate .dev.vars from .env (build wipes .output/, which removes it)
node scripts/prepare-preview-env.mjs

# Nitro regenerates the compat date to today, which may exceed the installed
# workerd binary's max supported date. Pin it to a supported date.
$wranglerConfig = '.output/server/wrangler.json'
if (Test-Path $wranglerConfig) {
    $cfg = Get-Content $wranglerConfig -Raw
    $cfg = $cfg -replace '"compatibility_date":\s*"[^"]+"', '"compatibility_date": "2026-11-23"'
    Set-Content -Path $wranglerConfig -Value $cfg -NoNewline
}

# Start wrangler fully detached via .NET Process.Start with UseShellExecute
$startInfo = New-Object System.Diagnostics.ProcessStartInfo
$startInfo.FileName = (Resolve-Path '.\node_modules\.bin\wrangler.cmd').Path
$startInfo.Arguments = 'dev -c .output/server/wrangler.json --port 5501'
$startInfo.UseShellExecute = $true
$startInfo.CreateNoWindow = $true
$startInfo.WindowStyle = 'Hidden'
$startInfo.WorkingDirectory = (Get-Location).Path
$null = [System.Diagnostics.Process]::Start($startInfo)

"Started wrangler detached process."

Start-Sleep -Seconds 8

# Verify port is listening
$conn = Get-NetTCPConnection -LocalPort 5501 -State Listen -ErrorAction SilentlyContinue
if ($conn) {
    "PORT 5501 LISTENING: $($conn.LocalAddress):$($conn.LocalPort)"
} else {
    "PORT 5501 NOT LISTENING (checking all states):"
    Get-NetTCPConnection -LocalPort 5501 -ErrorAction SilentlyContinue | Select-Object LocalAddress, LocalPort, State
}

# Verify HTTP
$code = try { (Invoke-WebRequest -Uri 'http://127.0.0.1:5501' -UseBasicParsing -TimeoutSec 15).StatusCode } catch { "REQUEST FAILED" }
"HTTP STATUS: $code"

# Show recent log
Get-Content -Path '.\wrangler-detached.log' -Tail 5 -ErrorAction SilentlyContinue
