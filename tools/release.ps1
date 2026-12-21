# Builds the installer and publishes it as a GitHub release, which installed
# copies of CanvasNotes pick up as an update.
#
#   npm run release                 # publish the version in package.json
#   npm run release -- -Bump patch  # 1.0.0 -> 1.0.1 first (patch | minor | major)
#
# Needs a GitHub token that can write to the repository's contents, in the
# GH_TOKEN environment variable. If it isn't set, you're asked for it; it's
# used for this run only and never saved.
param([ValidateSet('', 'patch', 'minor', 'major')][string]$Bump = '')

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

if ($Bump) {
  npm version $Bump --no-git-tag-version | Out-Null
  $v = (Get-Content package.json -Raw | ConvertFrom-Json).version
  git add package.json package-lock.json
  git commit -m "Release $v" | Out-Null
}
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version

if (-not $env:GH_TOKEN) {
  $secure = Read-Host -AsSecureString 'GitHub token (input hidden)'
  $env:GH_TOKEN = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
}

Write-Host "Building and publishing CanvasNotes $version..."
npx electron-builder --win --publish always
if ($LASTEXITCODE -ne 0) { throw 'Build or upload failed.' }

git tag "v$version" 2>$null
git push origin main --tags
Write-Host "Published v${version}: https://github.com/abdoseadaa/CanvasNotes/releases"
