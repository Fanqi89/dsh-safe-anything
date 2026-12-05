#Requires -Version 5.1
<#
.SYNOPSIS
  Validate and publish a dsh-safe-anything release: checks, annotated tag, push, GitHub release.

.DESCRIPTION
  Run from anywhere inside the repository (usually the repo root):

      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1 -CheckOnly
      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1

  The script never moves or deletes a tag. If a tag for the current version already exists it
  stops and tells you to bump the version: released tags are immutable.

.PARAMETER Message
  Commit message. Defaults to "Release v<version>".

.PARAMETER Token
  GitHub token. Defaults to $env:GITHUB_TOKEN, then the token git's credential helper has for
  github.com (git credential fill).

.PARAMETER Proxy
  Proxy for curl. Defaults to $env:HTTPS_PROXY, then $env:http_proxy.

.PARAMETER NotesFile
  Release body file. Defaults to the "## [v<version>]" section of CHANGELOG.md.

.PARAMETER SkipTests
  Do not run node tests/run.mjs.

.PARAMETER SkipPush
  Create the commit and the annotated tag locally, skip push and the GitHub release.

.PARAMETER CheckOnly
  Run every validation (versions, engines, syntax, tests, git state, tags, notes) and stop before
  changing anything.

.PARAMETER Resume
  Recovery path for a release whose tag was already pushed but whose GitHub release was not
  created (for example an API/network failure). Skips the tag checks and the commit/tag/push
  steps, verifies the tag exists on origin, and creates or updates only the GitHub release.
  Never moves or deletes a tag.
#>
[CmdletBinding()]
param(
  [string]$Message = '',
  [string]$Token = '',
  [string]$Proxy = '',
  [string]$NotesFile = '',
  [switch]$SkipTests,
  [switch]$SkipPush,
  [switch]$CheckOnly,
  [switch]$Resume
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
if ($Resume -and $SkipPush) { throw '-Resume publishes the GitHub release; it cannot be combined with -SkipPush' }

function Read-TextFile([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { throw "missing file: $Path" }
  return [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8)
}

function Invoke-Git {
  param([Parameter(ValueFromRemainingArguments = $true)][string[]]$GitArgs)
  # Git writes harmless warnings to stderr (on this machine the credential helper prints
  # "credential-manager-core is not a git command" but still authenticates). With
  # $ErrorActionPreference = 'Stop' and 2>&1 those become terminating errors, so tolerate
  # native stderr here and decide on the exit code instead.
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $output = & git @GitArgs 2>&1
    $code = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previous
  }
  if ($code -ne 0) {
    throw "git $($GitArgs -join ' ') failed (exit $code):`n$(($output | ForEach-Object { "$_" }) -join "`n")"
  }
  return (($output | ForEach-Object { "$_" }) -join "`n").Trim()
}

function ConvertTo-VersionParts([string]$Version) {
  $value = $Version.Trim().TrimStart('v')
  $main = $value
  $pre = ''
  $dash = $value.IndexOf('-')
  if ($dash -ge 0) {
    $main = $value.Substring(0, $dash)
    $pre = $value.Substring($dash + 1)
  }
  $numbers = @($main.Split('.') | ForEach-Object { [int]$_ })
  while ($numbers.Count -lt 3) { $numbers += 0 }
  return [pscustomobject]@{
    Major = $numbers[0]
    Minor = $numbers[1]
    Patch = $numbers[2]
    Pre = $pre
  }
}

function Compare-Versions([string]$Left, [string]$Right) {
  $a = ConvertTo-VersionParts $Left
  $b = ConvertTo-VersionParts $Right
  foreach ($field in @('Major', 'Minor', 'Patch')) {
    if ($a.$field -lt $b.$field) { return -1 }
    if ($a.$field -gt $b.$field) { return 1 }
  }
  if ($a.Pre -eq $b.Pre) { return 0 }
  if ($a.Pre -eq '') { return 1 }
  if ($b.Pre -eq '') { return -1 }
  $leftParts = @($a.Pre.Split('.'))
  $rightParts = @($b.Pre.Split('.'))
  $count = [Math]::Max($leftParts.Count, $rightParts.Count)
  for ($index = 0; $index -lt $count; $index++) {
    if ($index -ge $leftParts.Count) { return -1 }
    if ($index -ge $rightParts.Count) { return 1 }
    $leftPart = $leftParts[$index]
    $rightPart = $rightParts[$index]
    $leftNumber = 0
    $rightNumber = 0
    $leftIsNumber = [int]::TryParse($leftPart, [ref]$leftNumber)
    $rightIsNumber = [int]::TryParse($rightPart, [ref]$rightNumber)
    if ($leftIsNumber -and $rightIsNumber) {
      if ($leftNumber -lt $rightNumber) { return -1 }
      if ($leftNumber -gt $rightNumber) { return 1 }
    } else {
      $result = [string]::CompareOrdinal($leftPart, $rightPart)
      if ($result -lt 0) { return -1 }
      if ($result -gt 0) { return 1 }
    }
  }
  return 0
}

function Get-GitHubToken {
  if ($Token) { return $Token.Trim() }
  if ($env:GITHUB_TOKEN) { return $env:GITHUB_TOKEN.Trim() }
  $credentialInput = "protocol=https`nhost=github.com`n`n"
  $lines = $credentialInput | & git credential fill 2>$null
  foreach ($line in @($lines)) {
    $text = "$line"
    if ($text -match '^password=(.+)$') { return $Matches[1].Trim() }
  }
  return $null
}

function Get-RepoSlug {
  $url = Invoke-Git remote get-url origin
  $match = [regex]::Match($url, 'github\.com[:/](?<owner>[^/]+)/(?<repo>[^/]+?)(?:\.git)?$')
  if (-not $match.Success) { throw "origin is not a github.com repository URL: $url" }
  return "$($match.Groups['owner'].Value)/$($match.Groups['repo'].Value)"
}

function Get-ChangelogSection([string]$Version) {
  $text = Read-TextFile (Join-Path $Root 'CHANGELOG.md')
  # Skip the rest of the heading line ("- 2026-12-05") so the release body starts at the summary.
  $pattern = '(?ms)^##\s*\[v' + [regex]::Escape($Version) + '\][^\r\n]*\r?\n(.*?)(?=^##\s*\[|\z)'
  $match = [regex]::Match($text, $pattern)
  if (-not $match.Success) { return $null }
  return $match.Groups[1].Value.Trim()
}

function New-TempFile([string]$Suffix) {
  $name = 'dsh-safe-anything-' + [guid]::NewGuid().ToString('N') + $Suffix
  return Join-Path ([IO.Path]::GetTempPath()) $name
}

function Get-CurlPath {
  $candidates = @(
    (Join-Path $env:SystemRoot 'System32\curl.exe'),
    'curl.exe',
    'curl'
  )
  foreach ($candidate in $candidates) {
    try {
      $probe = & $candidate --version 2>$null
      if ($LASTEXITCODE -eq 0) { return $candidate }
    } catch { }
  }
  throw 'curl is required to talk to the GitHub API but was not found'
}

function Invoke-Curl {
  param(
    [string]$Method,
    [string]$Url,
    [string]$BodyFile,
    [string]$ResponseFile
  )
  $curl = Get-CurlPath
  $configFile = New-TempFile '.curlcfg'
  $headers = @(
    "header = `"Authorization: Bearer $script:GitHubToken`"",
    'header = "Accept: application/vnd.github+json"',
    'header = "X-GitHub-Api-Version: 2022-11-28"',
    'user-agent = "dsh-safe-anything-release"'
  )
  if ($BodyFile) {
    # curl's config-file parser treats backslash as an escape character, so a Windows path in
    # "data-binary = @..." must use forward slashes.
    $bodyPath = $BodyFile -replace '\\', '/'
    $headers += "data-binary = `"@$bodyPath`""
  }
  [IO.File]::WriteAllText($configFile, (($headers -join "`n") + "`n"), (New-Object Text.UTF8Encoding($false)))
  try {
    $curlArgs = @('-sS', '--max-time', '180', '-o', $ResponseFile, '-w', '%{http_code}', '-X', $Method, '-K', $configFile)
    if ($script:Proxy) { $curlArgs += @('--proxy', $script:Proxy) }
    if ($env:OS -eq 'Windows_NT') { $curlArgs += '--ssl-no-revoke' }
    $curlArgs += $Url
    # Same native-stderr tolerance as Invoke-Git: curl -sS only writes on failure, but that
    # message must not terminate the script before the status code is inspected.
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      $statusText = & $curl @curlArgs 2>&1
      $code = $LASTEXITCODE
    } finally {
      $ErrorActionPreference = $previous
    }
    if ($code -ne 0) { throw "curl $Method $Url failed (exit $code): $statusText" }
    return [int]$statusText
  } finally {
    Remove-Item -LiteralPath $configFile -Force -ErrorAction SilentlyContinue
  }
}

# ---------------------------------------------------------------------------------------------
# 1. Manifest consistency
# ---------------------------------------------------------------------------------------------
Write-Host '[release] reading manifests'
$packagePath = Join-Path $Root 'package.json'
$metaPath = Join-Path $Root 'dsh.plugin.json'
$package = (Read-TextFile $packagePath) | ConvertFrom-Json
$meta = (Read-TextFile $metaPath) | ConvertFrom-Json
$version = [string]$package.version
if (-not $version) { throw 'package.json has no version' }
if ($version -ne [string]$meta.version) {
  throw "version mismatch: package.json=$version dsh.plugin.json=$($meta.version)"
}
if ([string]$package.engines.dsh -ne [string]$meta.engines.dsh) {
  throw "engines.dsh mismatch: package.json=$($package.engines.dsh) dsh.plugin.json=$($meta.engines.dsh)"
}
if (-not $package.dsh.bundle.patch) { throw 'package.json is missing dsh.bundle.patch' }
if (-not $package.safeVersion) { throw 'package.json is missing safeVersion (the pinned safe-anything release)' }
Write-Host "  version $version, engines.dsh $($package.engines.dsh), safeVersion $($package.safeVersion)"

# ---------------------------------------------------------------------------------------------
# 2. Syntax and JSON checks
# ---------------------------------------------------------------------------------------------
Write-Host '[release] checking shipped files'
$jsonFiles = @(
  'package.json',
  'dsh.plugin.json'
)
foreach ($file in $jsonFiles) {
  $null = (Read-TextFile (Join-Path $Root $file)) | ConvertFrom-Json
}
$scriptFiles = @(
  'host/index.js',
  'host/config.mjs',
  'host/http-auth.mjs',
  'host/install.mjs',
  'host/update.mjs',
  'host/ui-prefs.mjs',
  'client.js',
  'scripts/mcp-launcher.cjs',
  'scripts/restart-dsh.mjs',
  'scripts/make-release-json.mjs',
  'tests/run.mjs',
  'tests/client-registration.mjs'
)
foreach ($file in $scriptFiles) {
  $output = & node --check (Join-Path $Root $file) 2>&1
  if ($LASTEXITCODE -ne 0) { throw "node --check failed for ${file}:`n$($output -join "`n")" }
}
$patch = Read-TextFile (Join-Path $Root 'cordis.patch.yml')
foreach ($needle in @('- id: safe-anything-host', '- id: safe-anything-mcp', 'serverName: safe-anything', 'mcp-launcher.cjs')) {
  if (-not $patch.Contains($needle)) { throw "cordis.patch.yml is missing: $needle" }
}
$icon = Get-Item -LiteralPath (Join-Path $Root 'icon.svg')
if ($icon.Length -gt 262144) { throw 'icon.svg is larger than the 256 KiB display limit' }
if (-not (Test-Path -LiteralPath (Join-Path $Root 'LICENSE'))) { throw 'LICENSE is missing' }
if (-not (Test-Path -LiteralPath (Join-Path $Root 'README.md'))) { throw 'README.md is missing' }
if (-not (Test-Path -LiteralPath (Join-Path $Root 'RELEASING.md'))) { throw 'RELEASING.md is missing' }

if (-not $SkipTests) {
  Write-Host '[release] running unit tests'
  $output = & node (Join-Path $Root 'tests/run.mjs') 2>&1
  if ($LASTEXITCODE -ne 0) { throw "tests/run.mjs failed:`n$($output -join "`n")" }
  Write-Host "  $((@($output) | Select-Object -Last 1))"
}

# ---------------------------------------------------------------------------------------------
# 3. Git state
# ---------------------------------------------------------------------------------------------
Write-Host '[release] checking git state'
Push-Location $Root
try {
  $dirty = Invoke-Git status --porcelain
  if ($dirty) { throw "the working tree is not clean:`n$dirty" }
  $branch = Invoke-Git rev-parse --abbrev-ref HEAD
  if ($branch -ne 'main') { throw "releases are cut from main, current branch is $branch" }
  $remoteTagsOutput = $null
  try {
    $remoteTagsOutput = Invoke-Git ls-remote --tags origin
  } catch {
    if ($CheckOnly) { Write-Host '  no reachable origin; skipping remote tag check (-CheckOnly)' }
    else { throw "cannot read tags from origin: $($_.Exception.Message)" }
  }
  $remoteTags = @()
  if ($remoteTagsOutput) {
    $remoteTags = @($remoteTagsOutput -split "`n" | ForEach-Object {
      $line = $_.Trim()
      if ($line -match 'refs/tags/(v[0-9]+\.[0-9]+\.[0-9]+[^\^]*)$') { $Matches[1] }
    } | Where-Object { $_ })
  }
  $localTags = @((Invoke-Git tag --list 'v*') -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
  $newTag = "v$version"
  if ($Resume) {
    if (-not ($remoteTags -contains $newTag)) { throw "-Resume needs tag $newTag on origin, but it was not found" }
    Write-Host "  resume: tag $newTag already exists on origin; only the GitHub release is missing"
  } else {
    if ($localTags -contains $newTag) { throw "tag $newTag already exists locally; released tags are immutable, bump the version" }
    if ($remoteTags -contains $newTag) { throw "tag $newTag already exists on origin; released tags are immutable, bump the version" }
    $knownTags = @($localTags + $remoteTags | Where-Object { $_ -match '^v[0-9]' } | Sort-Object -Unique)
    if ($knownTags.Count -gt 0) {
      $highest = $knownTags[0]
      foreach ($tag in $knownTags) {
        if ((Compare-Versions $tag $highest) -gt 0) { $highest = $tag }
      }
      if ((Compare-Versions $version $highest) -le 0) {
        throw "version $version is not greater than the highest existing tag $highest"
      }
      Write-Host "  highest existing tag: $highest; new tag: $newTag"
    }
  }
} finally {
  Pop-Location
}

# ---------------------------------------------------------------------------------------------
# 4. Release notes
# ---------------------------------------------------------------------------------------------
Write-Host '[release] resolving release notes'
if ($NotesFile) {
  $notes = Read-TextFile $NotesFile
} else {
  $notes = Get-ChangelogSection $version
  if (-not $notes) { throw "CHANGELOG.md has no '## [v$version]' section; add one or pass -NotesFile" }
}
if ($notes.Trim().Length -lt 40) { throw 'release notes are suspiciously short' }

if ($CheckOnly) {
  Write-Host ''
  Write-Host "=== CHECK-ONLY PASS === version $version, notes $($notes.Length) chars, tag $newTag"
  exit 0
}

# ---------------------------------------------------------------------------------------------
# 5. Commit, tag, push
# ---------------------------------------------------------------------------------------------
if (-not $SkipPush) {
  $script:GitHubToken = Get-GitHubToken
  if (-not $script:GitHubToken) {
    throw 'no GitHub token: pass -Token, set GITHUB_TOKEN, or sign in so git credential fill returns one'
  }
  if (-not $Proxy) {
    $Proxy = if ($env:HTTPS_PROXY) { $env:HTTPS_PROXY } elseif ($env:http_proxy) { $env:http_proxy } else { '' }
  }
  $script:Proxy = $Proxy
}

Write-Host '[release] creating release commit and tag'
Push-Location $Root
try {
  if ($Resume) {
    Write-Host "  resume: keeping tag $newTag where origin has it; no commit, tag or push"
  } else {
    $null = Invoke-Git add -A
    $staged = Invoke-Git diff --cached --name-only
    if ($staged) {
      if (-not $Message) { $Message = "Release v$version" }
      $null = Invoke-Git commit -m $Message
      Write-Host "  committed: $Message"
    } else {
      Write-Host '  nothing to commit (release points at the current HEAD)'
    }
    $null = Invoke-Git tag -a $newTag -m "dsh-safe-anything v$version"
    Write-Host "  tagged $newTag"
    if (-not $SkipPush) {
      $null = Invoke-Git push origin main
      $null = Invoke-Git push origin "refs/tags/$newTag"
      Write-Host '  pushed main and the tag'
    } else {
      Write-Host '  -SkipPush: left the commit and tag local'
    }
  }
} finally {
  Pop-Location
}

if ($SkipPush) {
  Write-Host "=== LOCAL RELEASE PASS === $newTag (not pushed)"
  exit 0
}

# ---------------------------------------------------------------------------------------------
# 6. GitHub release (create or update), then read it back
# ---------------------------------------------------------------------------------------------
Write-Host '[release] publishing the GitHub release'
$slug = Get-RepoSlug
$apiBase = "https://api.github.com/repos/$slug/releases"
$bodyFile = New-TempFile '.md'
$payloadFile = New-TempFile '.json'
$responseFile = New-TempFile '.resp'
[IO.File]::WriteAllText($bodyFile, $notes, (New-Object Text.UTF8Encoding($false)))
try {
  $releaseName = "dsh-safe-anything v$version"
  $null = & node (Join-Path $Root 'scripts/make-release-json.mjs') '--tag' $newTag '--name' $releaseName '--body-file' $bodyFile '--out' $payloadFile
  if ($LASTEXITCODE -ne 0) { throw 'make-release-json.mjs failed' }

  $existingStatus = Invoke-Curl -Method GET -Url "$apiBase/tags/$newTag" -ResponseFile $responseFile
  if ($existingStatus -eq 200) {
    # Update-by-tag does not exist in the GitHub API; PATCH takes the numeric release id.
    $existing = (Read-TextFile $responseFile) | ConvertFrom-Json
    $releaseId = $existing.id
    if (-not $releaseId) { throw 'the existing release has no id in the API response' }
    Write-Host "  release already exists (id $releaseId), updating its notes"
    $status = Invoke-Curl -Method PATCH -Url "$apiBase/$releaseId" -BodyFile $payloadFile -ResponseFile $responseFile
  } elseif ($existingStatus -eq 404) {
    $status = Invoke-Curl -Method POST -Url $apiBase -BodyFile $payloadFile -ResponseFile $responseFile
  } else {
    throw "GET release returned HTTP $existingStatus"
  }
  if ($status -ne 200 -and $status -ne 201) {
    $body = if (Test-Path $responseFile) { Read-TextFile $responseFile } else { '' }
    throw "GitHub release API returned HTTP $status`: $body"
  }

  # Read back: the release must exist for this tag with the notes we sent.
  $verifyStatus = Invoke-Curl -Method GET -Url "$apiBase/tags/$newTag" -ResponseFile $responseFile
  if ($verifyStatus -ne 200) { throw "release read-back failed with HTTP $verifyStatus" }
  $release = (Read-TextFile $responseFile) | ConvertFrom-Json
  if ([string]$release.tag_name -ne $newTag) { throw "release read-back tag mismatch: $($release.tag_name)" }
  if (([string]$release.body).Trim().Length -lt 40) { throw 'release read-back body is empty' }
  $remoteTagLine = Invoke-Git ls-remote --tags origin "refs/tags/$newTag"
  if (-not $remoteTagLine) { throw "tag $newTag was not found on origin after the push" }
  Write-Host ''
  Write-Host "=== RELEASE PASS === $newTag"
  Write-Host "  release: $($release.html_url)"
  Write-Host "  notes:   $(([string]$release.body).Length) chars"
} finally {
  Remove-Item -LiteralPath $bodyFile, $payloadFile, $responseFile -Force -ErrorAction SilentlyContinue
}
