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

# 3b. credential minting must be session-confirmed. Bootstrap the real browser session the way the
#     page does (GET /?token=<launch token> -> 303 + signed session cookie) and prove: with that
#     cookie -> 200 + token, without a session -> 401, forged cookie -> 401. (/connect mints an API
#     operator instead of a browser session, so it is not the surface the panel uses.)
Write-Output "=== token route session check ==="
$launch = $null
if (Test-Path $stdout) {
  $m = [regex]::Match((Get-Content $stdout -Raw), 'dsh web:\s*http://[^/]+/\?token=([A-Za-z0-9._~-]+)')
  if ($m.Success) { $launch = $m.Groups[1].Value }
}
Write-Output "launch token parsed: $([bool]$launch)"
function Get-Cookie([string]$url, [string]$token) {
  $jar = New-Object Net.CookieContainer
  $connect = [Net.HttpWebRequest]::Create("http://127.0.0.1:$port/?token=$token")
  $connect.CookieContainer = $jar
  $connect.AllowAutoRedirect = $false
  $connect.Timeout = 8000
  try { $r = $connect.GetResponse(); $code = [int]$r.StatusCode; $r.Close() } catch [Net.WebException] {
    if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode } else { $code = -1 }
  }
  $cookie = $jar.GetCookies([Uri]"http://127.0.0.1:$port")
  return @{ code = $code; jar = $jar; names = @($cookie | ForEach-Object { $_.Name }) }
}
function Probe-WithJar([string]$path, $jar) {
  try {
    $req = [Net.HttpWebRequest]::Create("http://127.0.0.1:$port$path")
    $req.CookieContainer = $jar
    $req.Timeout = 8000
    $req.AllowAutoRedirect = $false
    $resp = $req.GetResponse()
    $reader = New-Object IO.StreamReader($resp.GetResponseStream())
    $body = $reader.ReadToEnd()
    $code = [int]$resp.StatusCode
    $resp.Close()
    return @{ code = $code; body = $body }
  } catch [Net.WebException] {
    if ($_.Exception.Response) { return @{ code = [int]$_.Exception.Response.StatusCode; body = '' } }
    return @{ code = -1; body = $_.Exception.Message }
  }
}
if ($launch) {
  $sess = Get-Cookie "http://127.0.0.1:$port/?token=$launch" $launch
  Write-Output "browser session bootstrap: status=$($sess.code) cookies=$($sess.names -join ',')"
  $withJar = Probe-WithJar '/dsh-safe-anything/api/token' $sess.jar
  $minted = $withJar.body -match '"(token)":"([A-Za-z0-9._~+/=-]{16,})"'
  Write-Output "token route WITH DSH session: status=$($withJar.code) mintedToken=$minted"
  $anon = Probe-WithJar '/dsh-safe-anything/api/token' (New-Object Net.CookieContainer)
  Write-Output "token route WITHOUT session : status=$($anon.code)"
  $forged = New-Object Net.CookieContainer
  $forged.Add([Uri]"http://127.0.0.1:$port", (New-Object Net.Cookie 'dsh-session', 'AAAA'))
  $bad = Probe-WithJar '/dsh-safe-anything/api/token' $forged
  Write-Output "token route FORGED cookie   : status=$($bad.code)"
} else {
  Write-Output 'no launch token in stdout; skipping the positive control'
}

# 3c. the Bearer path local CLI clients use: read <root>/http.token (0600) and call status with it.
Write-Output "=== bearer status ==="
$tokenFile = Join-Path $safeRoot 'http.token'
if (Test-Path $tokenFile) {
  $bearer = (Get-Content $tokenFile -Raw).Trim()
  $req = [Net.HttpWebRequest]::Create("http://127.0.0.1:$port/dsh-safe-anything/api/status")
  $req.Headers.Add('Authorization', "Bearer $bearer")
  $req.Timeout = 8000
  try {
    $resp = $req.GetResponse()
    $reader = New-Object IO.StreamReader($resp.GetResponseStream())
    $body = $reader.ReadToEnd()
    Write-Output "status with bearer: $([int]$resp.StatusCode)"
    $resp.Close()
    $m = [regex]::Match($body, '"tokenRoute":"([a-z-]+)"')
    Write-Output "status.auth.tokenRoute=$($m.Groups[1].Value) sessionMechanisms=$([regex]::Match($body, '"mechanisms":\[([^\]]*)\]').Groups[1].Value)"
  } catch [Net.WebException] {
    Write-Output "status with bearer failed: $($_.Exception.Message)"
  }
} else {
  Write-Output "missing $tokenFile"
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
