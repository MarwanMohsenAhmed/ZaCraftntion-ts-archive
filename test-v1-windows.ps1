# Minecraft animation engine v1 - Windows/Vega acceptance test
# Run from the extracted Phase 5 project folder:
#   powershell -ExecutionPolicy Bypass -File .\test-v1-windows.ps1
# Add -SkipInstall on later runs to skip npm ci.

param([switch]$SkipInstall)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
if (-not (Test-Path ".\package.json") -or -not (Test-Path ".\packages\cli")) {
    throw "Put this script in the extracted Phase 5 project folder (next to package.json) and run it from there."
}

function Step($name, $command) {
    Write-Host ""
    Write-Host "=== $name ===" -ForegroundColor Cyan
    Invoke-Expression $command
    if ($LASTEXITCODE -ne 0) { throw "$name failed with exit code $LASTEXITCODE" }
    Write-Host "OK: $name" -ForegroundColor Green
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "Node.js 18+ is not on PATH." }
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw "npm is not on PATH." }
Write-Host "Node: $(node --version)  npm: $(npm --version)"

if (-not $SkipInstall) { Step "Install (npm ci)" "npm ci --no-audit --no-fund" }
Step "Typecheck (4 packages)" "npm run typecheck"
Step "Build (4 packages)" "npm run build"
Step "Tests (expect 84/84)" "npm run test"
Step "Phase 5 demo (expect 4/4)" "npm run demo:phase5"

# Demo scene for the visual check, then a 2,000-block scene for the Vega check.
Step "Create demo scene" "npm run demo:serve"
Step "Create bench-2000 scene" "node packages/cli/dist/bin.js scene init bench-2000.scene.json --fps 24 --duration-frames 120 --force"
Step "Fill bench-2000 (20x5x20 = 2000 blocks)" "node packages/cli/dist/bin.js block fill bench-2000.scene.json -10 -5 -10 9 -1 9 minecraft:stone_bricks"

Write-Host ""
Write-Host "=== Starting editor on the demo scene ===" -ForegroundColor Cyan
Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$PSScriptRoot'; node packages/cli/dist/bin.js serve demo-serve.scene.json"
Start-Sleep -Seconds 2
Start-Process "http://127.0.0.1:4173"

Write-Host @"

All automated checks passed. Now the part only your eyes and Vega can judge:

VISUAL (demo scene, already open in the browser)
  [ ] Steve proportions look right, feet flush on the floor (y=0)
  [ ] Press 2, hover a block face: green ghost preview, click places it
  [ ] Ctrl+Z removes it, Ctrl+Y brings it back, Alt+Click quick-removes
  [ ] Drag to orbit in Place mode: no block gets placed by the drag
  [ ] Press 1, click Steve's head: Inspector opens, scrub to frame 20,
      change Y rotation, Enter / Set Keyframe, drag the diamond to 35,
      drag onto an occupied frame: warning, no overwrite
  [ ] Editor/Scene camera toggle both look sane

LIVE RELOAD (second terminal, editor still open)
  node packages/cli/dist/bin.js block set demo-serve.scene.json 3 1 3 minecraft:emerald_block
  [ ] Block appears in the browser immediately, Undo clears with a notice

VEGA FPS (stop the demo server with Ctrl+C, then)
  node packages/cli/dist/bin.js serve bench-2000.scene.json
  [ ] Record HUD: FPS / Blocks: 2000 / Draw calls / Geometries
  [ ] Orbit + scrub + place/remove 5 blocks: record steady FPS
  [ ] 50 external edits, then record Geometries again (must not grow):
      0..49 | ForEach-Object { node packages/cli/dist/bin.js block set bench-2000.scene.json `$_ 0 0 minecraft:emerald_block }

Send me the FPS / Draw calls / Geometries numbers and anything that looked
wrong, and that closes v1 acceptance.
"@
