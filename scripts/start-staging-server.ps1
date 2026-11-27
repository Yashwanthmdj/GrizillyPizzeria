# Start isolated staging Node server with 2-core affinity (approx KVM2 CPU).
# Does NOT touch production.
param(
  [int]$Port = 3100,
  [string]$DataDir = ""
)

$root = Split-Path -Parent $PSScriptRoot
if (-not $DataDir) { $DataDir = Join-Path $root "staging\data" }

$env:GRIZZLY_DATA_DIR = (Resolve-Path $DataDir).Path
$env:PORT = "$Port"
$env:NODE_ENV = "production"
$env:INTERAKT_ENABLED = "false"
# Keep Razorpay in test mode; harness never starts live captures.
if (-not $env:RAZORPAY_MODE) { $env:RAZORPAY_MODE = "test" }

$server = Join-Path $root ".output\server\index.mjs"
if (-not (Test-Path $server)) {
  Write-Error "Build missing. Run npm run build first."
  exit 1
}

Write-Host "Starting staging server"
Write-Host "  GRIZZLY_DATA_DIR=$env:GRIZZLY_DATA_DIR"
Write-Host "  PORT=$Port"
Write-Host "  ProcessorAffinity=0x3 (cores 0-1)"

$p = Start-Process -FilePath "node" -ArgumentList $server -WorkingDirectory $root -PassThru -NoNewWindow
# Limit to two logical processors to approximate Hostinger KVM 2 (2 vCPU).
try { $p.ProcessorAffinity = [IntPtr]3 } catch { Write-Warning "Could not set ProcessorAffinity: $_" }
Write-Host "PID=$($p.Id)"
Wait-Process -Id $p.Id
