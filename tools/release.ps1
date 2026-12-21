# Builds the installer and publishes it as a GitHub release, which installed
# copies of CanvasNotes pick up as an update.
#
#   npm run release                 # publish the version in package.json
#   npm run release -- -Bump patch  # 1.0.0 -> 1.0.1 first (patch | minor | major)
#   npm run release -- -NoBuild     # publish the installer already in dist\ (after testing it)
#
# Needs a GitHub token that can write to the repository's contents. It comes
# from the GH_TOKEN environment variable, else the GitHub sign-in Git
# Credential Manager saved on this PC, else you're asked for it. It's used for
# this run only and never saved or printed.
#
# The release is created as a draft, gets all three files, and is published
# only at the end, so nobody downloads a half-uploaded release.
param([ValidateSet('', 'patch', 'minor', 'major')][string]$Bump = '', [switch]$NoBuild)

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$repo = 'abdoseadaa/CanvasNotes'

if ($Bump) {
  npm version $Bump --no-git-tag-version | Out-Null
  $v = (Get-Content package.json -Raw | ConvertFrom-Json).version
  git add package.json package-lock.json
  git commit -m "Release $v" | Out-Null
}
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$tag = "v$version"

# ---- token ----
$token = $env:GH_TOKEN
if (-not $token) {
  # Windows PowerShell puts a byte-order mark in front of text it pipes to a
  # program, and git then can't read the request. So the request (no secret
  # in it) goes in a plain ASCII file that cmd feeds to git.
  $req = [IO.Path]::GetTempFileName()
  try {
    [IO.File]::WriteAllText($req, "protocol=https`nhost=github.com`n`n", [Text.Encoding]::ASCII)
    $env:GIT_TERMINAL_PROMPT = '0'
    $out = cmd /c "git -c credential.interactive=false credential fill < `"$req`" 2>nul"
    $line = $out | Where-Object { $_ -like 'password=*' } | Select-Object -First 1
    if ($line) { $token = $line.Substring(9) }
  } catch { } finally { Remove-Item $req -ErrorAction SilentlyContinue }
  Remove-Variable out, line -ErrorAction SilentlyContinue
}
if (-not $token) {
  $secure = Read-Host -AsSecureString 'GitHub token (input hidden)'
  $token = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
}
$headers = @{ Authorization = "Bearer $token"; 'User-Agent' = 'canvasnotes-release'; Accept = 'application/vnd.github+json' }
$api = "https://api.github.com/repos/$repo"

$existing = $null
try { $existing = Invoke-RestMethod -Headers $headers "$api/releases/tags/$tag" } catch { }
if ($existing -and -not $existing.draft) { throw "Release $tag is already published. Bump the version first." }

# ---- build ----
if ($NoBuild) {
  Write-Host "Publishing the CanvasNotes $version installer already in dist\..."
} else {
  Write-Host "Building CanvasNotes $version..."
  npx electron-builder --win --publish never
  if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }
}

$exe = "dist\CanvasNotes Setup $version.exe"
$files = @(
  @{ path = $exe; name = "CanvasNotes-Setup-$version.exe"; type = 'application/octet-stream' },
  @{ path = "$exe.blockmap"; name = "CanvasNotes-Setup-$version.exe.blockmap"; type = 'application/octet-stream' },
  @{ path = 'dist\latest.yml'; name = 'latest.yml'; type = 'text/yaml' }
)
foreach ($f in $files) { if (-not (Test-Path $f.path)) { throw "Missing $($f.path)" } }
if ((Get-Content 'dist\latest.yml' -Raw) -notmatch "version: $([regex]::Escape($version))") { throw 'dist\latest.yml is for another version.' }

# ---- tag ----
git push origin main
if ($LASTEXITCODE -ne 0) { throw 'git push failed.' }
git tag -f $tag | Out-Null
git push -f origin $tag
if ($LASTEXITCODE -ne 0) { throw 'Pushing the tag failed.' }

# ---- draft release, files, publish ----
if ($existing) {
  $release = $existing
  foreach ($a in $release.assets) { Invoke-RestMethod -Method Delete -Headers $headers "$api/releases/assets/$($a.id)" | Out-Null }
} else {
  $body = @{ tag_name = $tag; name = "CanvasNotes $version"; draft = $true } | ConvertTo-Json
  $release = Invoke-RestMethod -Method Post -Headers $headers -ContentType 'application/json' -Body $body "$api/releases"
}
foreach ($f in $files) {
  Write-Host "Uploading $($f.name)..."
  $uri = "https://uploads.github.com/repos/$repo/releases/$($release.id)/assets?name=$($f.name)"
  Invoke-RestMethod -Method Post -Headers $headers -ContentType $f.type -InFile $f.path -TimeoutSec 3600 -Uri $uri | Out-Null
}
$body = @{ draft = $false; make_latest = 'true' } | ConvertTo-Json
Invoke-RestMethod -Method Patch -Headers $headers -ContentType 'application/json' -Body $body "$api/releases/$($release.id)" | Out-Null
Remove-Variable token, headers

Write-Host "Published ${tag}: https://github.com/$repo/releases/tag/$tag"
