$ErrorActionPreference = "Stop"
$Desktop = $PSScriptRoot
Push-Location $Desktop
try {
    $node = (node -p "process.versions.node").Trim()
    if ($LASTEXITCODE -ne 0) { throw "Node.js is required." }
    $major = [int]$node.Split('.')[0]
    if ($major -lt 22) { throw "Node.js 22 or newer is required to package DACEXY. Detected $node." }
    Write-Host "[1/4] Installing exact locked desktop dependencies..." -ForegroundColor Cyan
    npm ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed." }
    Write-Host "[2/4] Building the React renderer..." -ForegroundColor Cyan
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "Renderer build failed." }
    Write-Host "[3/4] Packaging Windows x64 Electron application..." -ForegroundColor Cyan
    npm run package:win
    if ($LASTEXITCODE -ne 0) { throw "Electron packaging failed." }
    $AppDir = Join-Path $Desktop "release\DACEXY AI-win32-x64"
    if (-not (Test-Path (Join-Path $AppDir "DACEXY AI.exe"))) { throw "Packaged EXE was not produced at $AppDir" }
    if (-not (Test-Path (Join-Path $AppDir "resources\app\dist\index.html"))) { throw "Renderer output is missing from packaged application." }
    Write-Host "[4/4] Verifying NSIS source inputs..." -ForegroundColor Cyan
    if (-not (Test-Path (Join-Path $Desktop "installer.nsi"))) { throw "installer.nsi is missing." }
    if (-not (Test-Path (Join-Path $Desktop "build\icon.ico"))) { throw "build\icon.ico is missing." }
    if (-not (Test-Path (Join-Path $Desktop "..\..\..\..\03-OPENCLAW-RUNTIME\inst2\installer\install.ps1"))) { throw "Bundled runtime installer is missing." }
    Write-Host "SUCCESS: Windows app package and NSIS source inputs are present." -ForegroundColor Green
    Write-Host "Next compile the setup executable with NSIS:"
    Write-Host '  makensis -DSRCDIR="release\DACEXY AI-win32-x64" -DOUTFILE="DACEXY-AI-Setup-1.1.2.exe" installer.nsi'
    Write-Host "Run that command from: $Desktop"
} finally { Pop-Location }
