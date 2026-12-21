# Launches CanvasNotes for testing with a throwaway library and DevTools on a port.
#   powershell -File tools\run-test.ps1 -Port 9340 -Name mytest [-FakeMic] [-Fresh]
# Then drive it with: node tools\cdp.mjs <port> eval "..." | shot file.png | click x y | drag ... | type "..." | key Enter [ctrl]
# Page console output is printed to this process's output as [page:level] lines.
param(
  [int]$Port = 9340,
  [string]$Name = 'test',
  [switch]$FakeMic,
  [switch]$Fresh
)
$root = Split-Path -Parent $PSScriptRoot
$base = Join-Path $env:TEMP "canvasnotes-test\$Name"
if ($Fresh -and (Test-Path $base)) { Remove-Item -Recurse -Force $base }
$env:CANVASNOTES_LIBRARY = Join-Path $base 'lib'
$env:CANVASNOTES_USERDATA = Join-Path $base 'userdata'
# AI tests in a git worktree use the main checkout's .env (never copy it).
if (-not (Test-Path (Join-Path $root '.env'))) {
  $common = git -C $root rev-parse --path-format=absolute --git-common-dir 2>$null
  if ($common) {
    $envFile = Join-Path (Split-Path -Parent $common) '.env'
    if (Test-Path $envFile) { $env:CANVASNOTES_ENV_FILE = $envFile }
  }
}
# Keep rendering while the window is behind others, so cdp drags don't stall.
$args = @('.', "--remote-debugging-port=$Port", '--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows')
if ($FakeMic) { $args += '--use-fake-device-for-media-stream'; $args += '--use-fake-ui-for-media-stream' }
Set-Location $root
& (Join-Path $root 'node_modules\.bin\electron.cmd') @args 2>&1
