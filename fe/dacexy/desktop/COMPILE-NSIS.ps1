$ErrorActionPreference = "Stop"
$Desktop = $PSScriptRoot
$AppDir = Join-Path $Desktop "release\DACEXY AI-win32-x64"
$Icon = Join-Path $Desktop "build\icon.ico"
$RuntimeInstaller = Join-Path $Desktop "..\..\..\..\03-OPENCLAW-RUNTIME\inst2\installer\install.ps1"
$Output = Join-Path $Desktop "DACEXY-AI-Setup-1.1.2.exe"

if (-not (Get-Command makensis -ErrorAction SilentlyContinue)) {
    throw "NSIS 3.x is required. Install NSIS and add makensis.exe to PATH, then rerun this script."
}
if (-not (Test-Path (Join-Path $AppDir "DACEXY AI.exe"))) { throw "Packaged app is missing. Run PREPARE-WINDOWS-RELEASE.ps1 first." }
if (-not (Test-Path (Join-Path $AppDir "resources\app\dist\index.html"))) { throw "Packaged renderer is missing." }
if (-not (Test-Path $Icon)) { throw "Installer icon is missing: $Icon" }
if (-not (Test-Path $RuntimeInstaller)) { throw "Runtime installer is missing: $RuntimeInstaller" }

Push-Location $Desktop
try {
    & makensis "-DSRCDIR=$AppDir" "-DOUTFILE=$Output" "installer.nsi"
    if ($LASTEXITCODE -ne 0) { throw "NSIS compilation failed (exit $LASTEXITCODE)." }
    if (-not (Test-Path $Output)) { throw "NSIS reported success but the installer file was not created." }
    $hash = (Get-FileHash -Path $Output -Algorithm SHA256).Hash
    Write-Host "Installer compiled: $Output" -ForegroundColor Green
    Write-Host "SHA256: $hash"
    Write-Host "NOTE: The installer is not Authenticode-signed by this script. Sign it with your organization's code-signing certificate before public distribution."
} finally { Pop-Location }
