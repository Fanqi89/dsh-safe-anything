# dsh-safe-anything probe: load the plugin in an isolated DSH profile and prove it works.
$ErrorActionPreference = 'Continue'
$probeHome = 'C:\Users\fanqi\.dsh-probe-safe'
$probe = Join-Path $probeHome 'profiles\probe'
$desktopNm = 'C:\Users\fanqi\.dsh\profiles\desktop\node_modules'
$source = 'C:\Users\fanqi\Desktop\dsh-safe-anything'
$safeRoot = 'C:\Users\fanqi\AppData\Local\Temp\dsh-sa-e2e-qN6Gyf\plugins-data\dsh-safe-anything'
$port = 53991
$cli = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"

# 1. fresh probe profile (node_modules scope junctions: @deepseek-ai from the desktop profile,
#    the plugin from its source directory)
if (Test-Path $probe) { Remove-Item -Recurse -Force $probe -ErrorAction SilentlyContinue }
New-Item -ItemType Directory -Force -Path (Join-Path $probe 'node_modules') | Out-Null
$pkg = @{
  name = 'dsh-profile-probe'
  private = $true
  dsh = @{ profile = @{ bundles = @('@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-safe-anything') } }
  dependencies = @{ 'dsh-safe-anything' = "link:$source" }
} | ConvertTo-Json -Depth 8
[IO.File]::WriteAllText((Join-Path $probe 'package.json'), $pkg, (New-Object Text.UTF8Encoding($false)))
[IO.File]::WriteAllText((Join-Path $probe 'cordis.patch.yml'), "[]`n", (New-Object Text.UTF8Encoding($false)))
cmd /c mklink /J "$probe\node_modules\@deepseek-ai" "$desktopNm\@deepseek-ai" | Out-Null
cmd /c mklink /J "$probe\node_modules\dsh-safe-anything" "$source" | Out-Null

$env:DSH_HOME = $probeHome
$env:DSH_SAFE_ROOT = $safeRoot
$stdout = Join-Path $probeHome 'probe.stdout.log'
$stderr = Join-Path $probeHome 'probe.stderr.log'
Remove-Item $stdout, $stderr -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $safeRoot 'mcp-launcher.log') -Force -ErrorAction SilentlyContinue

Write-Output "=== starting DSH probe on port $port ==="
$proc = Start-Process -FilePath $cli -ArgumentList @('--profile', 'probe', '--no-open', '--port', "$port") -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru -WindowStyle Hidden
$ready = $false
for ($i = 0; $i -lt 90; $i++) {
  Start-Sleep -Milliseconds 700
  if (Test-Path $stdout) {
    $text = Get-Content $stdout -Raw -ErrorAction SilentlyContinue
    if ($text -and $text -match 'dsh web:\s*http') { $ready = $true; break }
  }
  if ($proc.HasExited) { break }
}
Write-Output "ready=$ready exited=$($proc.HasExited)"

Write-Output "=== stdout ==="
if (Test-Path $stdout) { Get-Content $stdout -Raw }
Write-Output "=== stderr ==="
if (Test-Path $stderr) { Get-Content $stderr | Select-Object -First 60 }

# 2. the MCP row should have started the scanner: launcher log + live child process
Start-Sleep -Seconds 3
$log = Join-Path $safeRoot 'mcp-launcher.log'
Write-Output "=== mcp launcher log (tail) ==="
if (Test-Path $log) { Get-Content $log -Tail 10 } else { Write-Output 'missing launcher log' }
Write-Output "=== scanner child ==="
$scanProcs = Get-CimInstance Win32_Process -Filter "Name='safe-anything.exe'" | Where-Object { $_.CommandLine -match 'mcp' }
$scanProcs | Select-Object ProcessId,ParentProcessId,@{n='cmd';e={$_.CommandLine}} | Format-Table -AutoSize -Wrap

# 3. management routes: unauthenticated requests must be rejected, which itself proves the routes
#    exist; a forged Host must be refused by the Host fence.
function Probe-Status([string]$url, [string]$hostHeader) {
  try {
    $req = [Net.HttpWebRequest]::Create($url)
    $req.Host = $hostHeader
    $req.Timeout = 8000
    $req.AllowAutoRedirect = $false
    $resp = $req.GetResponse()
    $code = [int]$resp.StatusCode
    $resp.Close()
    return "$code"
  } catch [Net.WebException] {
    if ($_.Exception.Response) { return "$([int]$_.Exception.Response.StatusCode)" }
    return "ERR $($_.Exception.Message)"
  } catch {
    return "ERR $($_.Exception.Message)"
  }
}
Write-Output "=== HTTP routes ==="
foreach ($route in @('/dsh-safe-anything/api/token', '/dsh-safe-anything/api/status', '/dsh-safe-anything/api/tools', '/dsh-safe-anything/api/update', '/dsh-safe-anything/api/ui')) {
  $loop = Probe-Status "http://127.0.0.1:$port$route" "127.0.0.1:$port"
  $forged = Probe-Status "http://127.0.0.1:$port$route" "evil.example:$port"
  Write-Output ("{0,-38} loopback={1,-4} forgedHost={2}" -f $route, $loop, $forged)
}

# 4. stop only the probe Harness (the process owning the probe port), then any scanner child
Write-Output "=== stopping probe ==="
try {
  $owner = (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction Stop | Select-Object -First 1).OwningProcess
  if ($owner) { Stop-Process -Id $owner -Force -ErrorAction SilentlyContinue; Write-Output "stopped pid $owner" }
} catch { Write-Output "no listener to stop: $($_.Exception.Message)" }
Start-Sleep -Seconds 2
Get-CimInstance Win32_Process -Filter "Name='safe-anything.exe'" | Where-Object { $_.CommandLine -match 'mcp' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
Write-Output "done"
