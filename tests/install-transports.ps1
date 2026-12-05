# dsh-safe-anything — install-transport check (GitHub URL and extracted ZIP folder).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File tests\install-transports.ps1 [-Tag v0.1.2]
#
# Installs the plugin into two throwaway DSH_HOMEs (never the real profile):
#   A. from the GitHub repository tag (`dsh plugin add github:Fanqi89/dsh-safe-anything#<tag>`)
#   B. from the tag's ZIP archive, extracted to a temp folder and installed by path
# and prints the installed version/file count. Needs GitHub access (proxy via HTTPS_PROXY).
# The DSH probe boot is covered separately by tests/probe-load.ps1.

param([string]$Tag = 'v0.1.2')

$ErrorActionPreference = 'Continue'
$cli = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"
$work = Join-Path $env:TEMP 'dsh-safe-anything-transports'
$env:NODE_TLS_REJECT_UNAUTHORIZED = '0'
$env:NO_PROXY = 'registry.npmjs.org,.npmjs.org'

function New-Probe([string]$probeHome) {
  if (Test-Path $probeHome) { Remove-Item -Recurse -Force $probeHome -ErrorAction SilentlyContinue }
  New-Item -ItemType Directory -Force -Path (Join-Path $probeHome 'profiles\probe') | Out-Null
  [IO.File]::WriteAllText((Join-Path $probeHome 'profiles\probe\package.json'), (@{ name = 'dsh-profile-probe'; private = $true } | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
}

function Show-Installed([string]$probeHome, [string]$label) {
  $dir = Join-Path $probeHome 'profiles\probe\node_modules\dsh-safe-anything'
  if (-not (Test-Path $dir)) { Write-Host "$label MISSING"; return $false }
  $pkg = Get-Content (Join-Path $dir 'package.json') -Raw | ConvertFrom-Json
  $files = (Get-ChildItem $dir -Recurse -File).Count
  Write-Host "$label version=$($pkg.version) files=$files node_modules=$(Test-Path (Join-Path $dir 'node_modules'))"
  return $true
}

# --- A. GitHub tag ---------------------------------------------------------------------------
Write-Output "=== A. GitHub URL install ($Tag) ==="
$urlHome = Join-Path $env:TEMP 'dsh-safe-anything-probe-url'
New-Probe $urlHome
$env:DSH_HOME = $urlHome
$sw = [Diagnostics.Stopwatch]::StartNew()
& $cli plugin --profile probe add "github:Fanqi89/dsh-safe-anything#$Tag" --config.minimumReleaseAge=0 2>&1 | Select-Object -Last 3
$okUrl = Show-Installed $urlHome 'url:'
Write-Output "url: exit=$LASTEXITCODE elapsed=$([Math]::Round($sw.Elapsed.TotalSeconds,1))s"

# --- B. ZIP archive --------------------------------------------------------------------------
Write-Output "=== B. ZIP archive install ==="
if (Test-Path $work) { Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue }
New-Item -ItemType Directory -Force -Path $work | Out-Null
$version = $Tag.TrimStart('v')
$zip = Join-Path $work "dsh-safe-anything-$version.zip"
curl.exe --ssl-no-revoke -sS -L --max-time 180 --retry 3 --retry-delay 2 -o $zip "https://github.com/Fanqi89/dsh-safe-anything/archive/refs/tags/$Tag.zip"
if (-not (Test-Path $zip) -or (Get-Item $zip).Length -lt 1000) {
  Write-Output "zip: download failed (curl exit $LASTEXITCODE); set HTTPS_PROXY if GitHub needs a proxy"
  Write-Output '=== TRANSPORTS FAIL ==='; exit 1
}
Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $work 'extracted') -Force
$folder = Get-ChildItem (Join-Path $work 'extracted') -Directory | Select-Object -First 1
Write-Output "zip: $((Get-Item $zip).Length) bytes, extracted $($folder.Name)"
$zipHome = Join-Path $env:TEMP 'dsh-safe-anything-probe-zip'
New-Probe $zipHome
$env:DSH_HOME = $zipHome
$sw2 = [Diagnostics.Stopwatch]::StartNew()
& $cli plugin --profile probe add $folder.FullName --config.minimumReleaseAge=0 2>&1 | Select-Object -Last 3
$okZip = Show-Installed $zipHome 'zip:'
Write-Output "zip: exit=$LASTEXITCODE elapsed=$([Math]::Round($sw2.Elapsed.TotalSeconds,1))s"

Write-Output ""
if ($okUrl -and $okZip) { Write-Output '=== TRANSPORTS PASS ==='; exit 0 } else { Write-Output '=== TRANSPORTS FAIL ==='; exit 1 }
