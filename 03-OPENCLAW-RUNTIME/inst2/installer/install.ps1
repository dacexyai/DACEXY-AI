$ErrorActionPreference = "Stop"
$Host.UI.RawUI.WindowTitle = "Dacexy Setup"
# Persist an install transcript so silent/headless failures are diagnosable.
try {
    $logDir = Join-Path $env:LOCALAPPDATA "DACEXY\logs"
    New-Item -ItemType Directory -Force -Path $logDir | Out-Null
    Start-Transcript -Path (Join-Path $logDir "install-$(Get-Date -Format 'yyyyMMdd-HHmmss').log") -Append | Out-Null
} catch {}

$OpenClawVersion = "2026.7.1-2"
$NodeVersion = "22.22.3"
$DeepSeekModel = if ($env:DACEXY_DEEPSEEK_MODEL) { $env:DACEXY_DEEPSEEK_MODEL } else { "deepseek-chat" }
$DeepSeekBaseUrl = if ($env:DACEXY_DEEPSEEK_BASE_URL) { $env:DACEXY_DEEPSEEK_BASE_URL } else { "https://api.deepseek.com/v1" }
$OpenClawPort = 18789
$NodeMsiSha256 = "f453126a7d40a3e0b5ce3e53cba86a441eaf76b3345563c2b707955c4f1818e1"

function Step($n,$total,$msg){ Write-Host "`n[$n/$total] $msg" -ForegroundColor Cyan }
function Run($FilePath, [string[]]$Arguments){
    & $FilePath @Arguments
    if ($LASTEXITCODE -ne 0) {
        # Never leak credentials into installer failure messages or logs.
        $detail = "$FilePath $($Arguments -join ' ')"
        foreach ($secretName in @("DACEXY_DEEPSEEK_API_KEY","DEEPSEEK_API_KEY","OPENCLAW_GATEWAY_TOKEN")) {
            $secret = [Environment]::GetEnvironmentVariable($secretName)
            if ($secret -and $secret.Length -ge 8) { $detail = $detail.Replace($secret, "***REDACTED***") }
        }
        throw "Command failed (exit $LASTEXITCODE): $detail"
    }
}
function Require-Command($Name){
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "$Name is required but was not found after installation. Please restart the installer and try again."
    }
}

# ---- OpenClaw configuration protection -------------------------------------
# Validates ~/.openclaw/openclaw.json before onboarding mutates it, keeps a
# timestamped backup, and restores the newest valid backup when the live file
# is corrupt. Never silently overwrites or deletes user configuration.
function Protect-OpenClawConfig {
    $configPath = Join-Path $env:USERPROFILE ".openclaw\openclaw.json"
    if (-not (Test-Path $configPath)) { return $true }
    $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
    $backupDir = Join-Path $env:USERPROFILE ".openclaw\backups"
    New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
    Copy-Item -Path $configPath -Destination (Join-Path $backupDir "openclaw.json.bak-$stamp") -Force

    function Test-ConfigJson([string]$Path) {
        try {
            $cfg = Get-Content -Raw -Path $Path | ConvertFrom-Json
            $nonNull = @($cfg.PSObject.Properties | Where-Object { $null -ne $_.Value -and "$($_.Value)".Trim() -ne "" })
            return ($nonNull.Count -gt 0)
        } catch { return $false }
    }

    if (Test-ConfigJson $configPath) { return $true }
    Write-Host "  WARNING: openclaw.json is invalid or corrupted; searching backups..." -ForegroundColor Yellow

    $candidates = @()
    $candidates += Get-ChildItem -Path $backupDir -Filter "openclaw.json.bak-*" -File -ErrorAction SilentlyContinue
    $candidates += Get-ChildItem -Path (Split-Path $configPath) -Filter "openclaw.json.bak*" -File -ErrorAction SilentlyContinue
    $candidates += Get-ChildItem -Path (Split-Path $configPath) -Filter "openclaw.json.last-good*" -File -ErrorAction SilentlyContinue
    foreach ($candidate in ($candidates | Sort-Object LastWriteTime -Descending)) {
        if (Test-ConfigJson $candidate.FullName) {
            Copy-Item -Path $candidate.FullName -Destination $configPath -Force
            Write-Host "  Restored valid configuration from $($candidate.Name)" -ForegroundColor Green
            return $true
        }
    }
    $corruptPath = "$configPath.corrupt-$stamp"
    Move-Item -Path $configPath -Destination $corruptPath -Force
    throw "openclaw.json is corrupted and no valid backup could be recovered. The damaged file was preserved at $corruptPath for manual recovery. Setup stopped to protect your configuration."
}

# ---- OpenClaw Gateway scheduled-task management ----------------------------
function Test-OpenClawGatewayPort {
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        try {
            $iar = $client.BeginConnect("127.0.0.1", $OpenClawPort, $null, $null)
            $connected = $iar.AsyncWaitHandle.WaitOne(2000)
            if ($connected) { $client.EndConnect($iar) }
            return [bool]$connected
        } finally { $client.Close() }
    } catch { return $false }
}
function Get-OpenClawGatewayTask {
    Get-ScheduledTask -TaskName "OpenClaw Gateway" -ErrorAction SilentlyContinue
}
# OpenClaw's generated gateway.cmd launches node with an inherited stdin. When
# the Gateway is started by the hidden scheduled-task chain (wscript -> cmd),
# that stdin never reaches EOF and the Gateway stalls before "loading
# configuration". Redirecting stdin from NUL and console output to a log file
# makes the hidden launch behave exactly like a verified interactive launch.
function Repair-OpenClawGatewayLauncher {
    $cmdPath = Join-Path $env:USERPROFILE ".openclaw\gateway.cmd"
    if (-not (Test-Path $cmdPath)) { return $false }
    $raw = Get-Content -Raw -Path $cmdPath
    if ($raw -match '<nul') { return $true }
    $logDir = Join-Path $env:LOCALAPPDATA "DACEXY\logs"
    New-Item -ItemType Directory -Force -Path $logDir | Out-Null
    $logPath = Join-Path $logDir "gateway-console.log"
    $patched = ($raw -split "`r?`n" | ForEach-Object {
        if ($_ -match 'node\.exe.*index\.js.*gateway') {
            $line = $_.TrimEnd()
            if ($line -notmatch '<nul') { $line = $line + (' <nul >> "{0}" 2>&1' -f $logPath) }
            $line
        } else { $_ }
    }) -join "`r`n"
    Set-Content -Path $cmdPath -Value $patched -Encoding ASCII
    Write-Host "  Patched gateway.cmd for hidden-session launch (stdin NUL + console log)" -ForegroundColor Green
    return $true
}
# A gateway node process that has been alive far longer than a cold start but
# never bound the port is stalled (e.g. pre-fix hidden launch). It still holds
# the OpenClaw gateway lock, which makes every later start fail. Only processes
# older than the cold-start budget are stopped, and only while the port is down.
function Stop-StaleGatewayProcesses([int]$MaxAgeSeconds = 600) {
    if (Test-OpenClawGatewayPort) { return }
    $procs = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object {
        $_.CommandLine -and $_.CommandLine -match 'openclaw' -and $_.CommandLine -match 'gateway'
    }
    foreach ($p in @($procs)) {
        $age = ((Get-Date) - $p.CreationDate).TotalSeconds
        if ($age -gt $MaxAgeSeconds) {
            Write-Host "  Stopping stalled gateway process PID $($p.ProcessId) (age $([int]$age)s, port $OpenClawPort down)" -ForegroundColor Yellow
            Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
        }
    }
}
function Write-OpenClawGatewayDiagnostics {
    Write-Host "  --- Gateway failure diagnostics ---" -ForegroundColor Yellow
    try {
        $t = Get-ScheduledTask -TaskName "OpenClaw Gateway" -ErrorAction Stop
        Write-Host "  Scheduled task state: $($t.State)"
        foreach ($a in @($t.Actions)) { Write-Host "  Task action: $($a.Execute) $($a.Arguments)" }
        $info = $t | Get-ScheduledTaskInfo
        Write-Host "  Last run: $($info.LastRunTime)  Last result: $($info.LastTaskResult)  Next run: $($info.NextRunTime)"
    } catch { Write-Host "  Scheduled task query failed: $($_.Exception.Message)" }
    $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        $_.CommandLine -and ($_.CommandLine -match "openclaw" -or $_.CommandLine -match "gateway\.(cmd|vbs)")
    }
    if ($procs) {
        foreach ($p in $procs) { Write-Host "  Process: PID=$($p.ProcessId) Name=$($p.Name) Cmd=$($p.CommandLine)" }
    } else { Write-Host "  No openclaw/gateway processes found." }
    $watchdogLog = Join-Path $env:LOCALAPPDATA "DACEXY\logs\gateway-watchdog.log"
    if (Test-Path $watchdogLog) {
        Write-Host "  Watchdog log tail:"
        Get-Content $watchdogLog -Tail 15 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "    $_" }
    }
}
# Registers the managed scheduled task only when needed, verifies its action,
# then starts it. Registration success is reported separately from readiness.
function Ensure-OpenClawGatewayTask {
    $task = Get-OpenClawGatewayTask
    if (-not $task) {
        Write-Host "  Registering OpenClaw Gateway scheduled task..." -ForegroundColor Yellow
        try {
            Run "openclaw" @("gateway", "install")
        } catch {
            Write-Host "  'gateway install' reported an issue; checking registration and retrying once with --force..." -ForegroundColor Yellow
            if (-not (Get-OpenClawGatewayTask)) { Run "openclaw" @("gateway", "install", "--force") }
        }
        $task = Get-OpenClawGatewayTask
        if (-not $task) { throw "OpenClaw Gateway scheduled task registration failed." }
        $action = @($task.Actions)[0]
        if (-not $action -or -not $action.Execute) { throw "OpenClaw Gateway task registered without a valid action." }
        Write-Host "  Gateway scheduled task registered: $($action.Execute)" -ForegroundColor Green
    } else {
        $action = @($task.Actions)[0]
        if (-not $action -or -not $action.Execute) {
            Write-Host "  Existing Gateway task has no valid action; reinstalling..." -ForegroundColor Yellow
            Run "openclaw" @("gateway", "install", "--force")
        } else {
            Write-Host "  Existing OpenClaw Gateway task found ($($action.Execute)); reusing it." -ForegroundColor Green
        }
    }
    # Patch the generated launcher for hidden-session launches, clear any
    # stalled gateway still holding the OpenClaw lock, then start through the
    # managed scheduled task; never launch the gateway process directly here.
    [void](Repair-OpenClawGatewayLauncher)
    Stop-StaleGatewayProcesses
    $task = Get-OpenClawGatewayTask
    if ($task -and $task.State -ne "Running") {
        try { Start-ScheduledTask -TaskName "OpenClaw Gateway" -ErrorAction Stop }
        catch { Write-Host "  Start-ScheduledTask reported: $($_.Exception.Message)" -ForegroundColor Yellow }
    }
}
# Polls the real endpoint 127.0.0.1:$OpenClawPort for up to $TimeoutSeconds.
# Gives the managed task time for a cold start and only re-requests the task
# start at a controlled interval - it never launches gateway processes itself.
function Wait-OpenClawGateway([int]$TimeoutSeconds = 300) {
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    $lastStartRequest = [DateTime]::MinValue
    $lastState = ""
    while ((Get-Date) -lt $deadline) {
        if (Test-OpenClawGatewayPort) { return $true }
        $task = Get-OpenClawGatewayTask
        $state = if ($task) { [string]$task.State } else { "Missing" }
        if ($state -ne $lastState) {
            Write-Host "  Gateway task state: $state" -ForegroundColor DarkGray
            $lastState = $state
        }
        # The task reports Ready as soon as its launcher exits, while the
        # gateway node is still initializing - so "Ready" does NOT mean idle.
        # Only re-request a start when no gateway node process exists at all;
        # a live node means a cold start is already in progress.
        $gatewayProcAlive = [bool](Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
            ($_.Name -eq "node.exe" -and $_.CommandLine -and $_.CommandLine -match 'openclaw' -and $_.CommandLine -match 'gateway') -or
            ($_.CommandLine -and ($_.CommandLine -match 'gateway\.cmd' -or $_.CommandLine -match 'gateway\.vbs'))
        } | Select-Object -First 1)
        if ($task -and $state -notin @("Running", "Starting", "Queued") -and -not $gatewayProcAlive -and
            ((Get-Date) - $lastStartRequest).TotalSeconds -gt 30) {
            try { Start-ScheduledTask -TaskName "OpenClaw Gateway" -ErrorAction Stop; $lastStartRequest = Get-Date }
            catch { Write-Host "  Start-ScheduledTask reported: $($_.Exception.Message)" -ForegroundColor DarkYellow }
        }
        Start-Sleep -Seconds 3
    }
    return (Test-OpenClawGatewayPort)
}

# Setup remains safe to rerun: configuration, skills, and gateway health are re-applied,
# but an already-correct OpenClaw runtime is reused instead of being downloaded again.

Clear-Host
Write-Host @"
 _____                              
|  __ \                             
| |  | | __ _  ___ _____  ___   _  
| |  | |/ _` |/ __/ _ \ \/ / | | | 
| |__| | (_| | (_|  __/>  <| |_| | 
|_____/ \__,_|\___\___/_/\_\\__, | 
                             __/ |  
                            |___/   
"@ -ForegroundColor Magenta
Write-Host "  Your Local AI Business Agent - Setup" -ForegroundColor DarkCyan
Write-Host "------------------------------------------------------`n"
Write-Host "Full installation mode: every phase runs on every installer launch" -ForegroundColor Yellow

$total = 7

# 1. Runtime check/install. Existing supported Node is reused because reinstalling Node itself is unsafe/unnecessary; this is not a checkpoint skip. OpenClaw currently requires Node 22.22.3+, 24.15+, or 25.9+.
Step 1 $total "Checking Node.js runtime..."
$node = Get-Command node -ErrorAction SilentlyContinue
$needsNode = $true
if ($node) {
    $current = (node -p "process.versions.node").Trim()
    $parts = $current.Split('.') | ForEach-Object {[int]$_}
    $major,$minor,$patch = $parts[0],$parts[1],$parts[2]
    $supportedNode = (($major -eq 22 -and ($minor -gt 22 -or ($minor -eq 22 -and $patch -ge 3))) -or
                      ($major -eq 24 -and ($minor -gt 15 -or ($minor -eq 15 -and $patch -ge 0))) -or
                      ($major -eq 25 -and ($minor -gt 9 -or ($minor -eq 9 -and $patch -ge 0))))
    $needsNode = -not $supportedNode
    if (-not $needsNode) { Write-Host "  Supported Node $current found" -ForegroundColor Green }
}
if ($needsNode) {
    Write-Host "  Installing Node.js $NodeVersion..." -ForegroundColor Yellow
    $nodeMsi = Join-Path $env:TEMP "node-$NodeVersion-x64.msi"
    Invoke-WebRequest -Uri "https://nodejs.org/dist/v$NodeVersion/node-v$NodeVersion-x64.msi" -OutFile $nodeMsi -UseBasicParsing
    if (-not (Test-Path $nodeMsi)) { throw "Node.js installer download failed." }
    $actualHash = (Get-FileHash -Path $nodeMsi -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne $NodeMsiSha256) { Remove-Item $nodeMsi -Force -ErrorAction SilentlyContinue; throw "Node.js checksum verification failed." }
    $proc = Start-Process msiexec.exe -ArgumentList "/i `"$nodeMsi`" /quiet /norestart" -Wait -PassThru
    if ($proc.ExitCode -ne 0) { throw "Node.js installation failed with exit code $($proc.ExitCode)." }
    Remove-Item $nodeMsi -Force -ErrorAction SilentlyContinue
    $env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")
    Require-Command "node"
    Write-Host "  Node $(node -v) installed" -ForegroundColor Green
}

# 2. Ensure the exact tested OpenClaw version is installed.
# IMPORTANT: Do NOT reinstall OpenClaw on every installer launch. Reinstalling the
# same package was the main source of very long (20-30+ minute) setup times.
# If the exact version is already installed, reuse it immediately. This keeps
# repeat setup/reconfiguration fast while still repairing a missing/wrong runtime.
Step 2 $total "Checking DACEXY agent engine OpenClaw $OpenClawVersion..."
$npmPrefix = Join-Path $env:LOCALAPPDATA "DACEXY\npm-global"
New-Item -ItemType Directory -Force -Path $npmPrefix | Out-Null

# Put the managed npm prefix first so DACEXY always uses its own OpenClaw runtime.
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
$pathParts = @($userPath -split ';' | Where-Object { $_ -and $_.Trim() })
if ($pathParts -notcontains $npmPrefix) {
    [Environment]::SetEnvironmentVariable("Path", (($pathParts + $npmPrefix) -join ';'), "User")
}
$env:Path = "$npmPrefix;" + $env:Path

# Check the managed OpenClaw installation without invoking npm install.
$managedOpenClaw = Join-Path $npmPrefix "openclaw.cmd"
$openClawReady = $false
if (Test-Path $managedOpenClaw) {
    try {
        $installedVersion = (& $managedOpenClaw --version 2>&1 | Out-String).Trim()
        if ($installedVersion -match [regex]::Escape($OpenClawVersion)) {
            $openClawReady = $true
            Write-Host "  OpenClaw $installedVersion already installed - reusing existing runtime" -ForegroundColor Green
        }
    } catch {}
}

if (-not $openClawReady) {
    Write-Host "  Installing OpenClaw $OpenClawVersion (first install or version repair)..." -ForegroundColor Yellow
    Run "npm" @("config", "set", "prefix", $npmPrefix)
    $npmMajor = [int]((npm -v).Trim().Split('.')[0])
    $npmMinor = [int]((npm -v).Trim().Split('.')[1])
    $npmArgs = @("install", "-g", "openclaw@$OpenClawVersion", "--silent")
    if (($npmMajor -gt 11) -or ($npmMajor -eq 11 -and $npmMinor -ge 16)) { $npmArgs += "--allow-scripts=openclaw" }
    Run "npm" $npmArgs
}

Require-Command "openclaw"
$installedVersion = (openclaw --version 2>&1 | Out-String).Trim()
if ($installedVersion -notmatch [regex]::Escape($OpenClawVersion)) {
    throw "OpenClaw version verification failed. Expected $OpenClawVersion, got: $installedVersion"
}
Write-Host "  OpenClaw $installedVersion ready" -ForegroundColor Green

# 3. ALWAYS apply provider/runtime configuration for this installer run.
Step 3 $total "Configuring AI provider..."
# Protect existing OpenClaw configuration before onboarding touches it:
# timestamped backup + corruption detection + valid-backup restore.
[void](Protect-OpenClawConfig)
$providerKey = $env:DACEXY_DEEPSEEK_API_KEY
if (-not $providerKey) { $providerKey = $env:DEEPSEEK_API_KEY }
# Never treat template placeholders as real credentials.
if ($providerKey -and $providerKey -match "YOUR[_-]?REAL|YOUR[_-]?DEEPSEEK|REPLACE|CHANGE[_-]?ME") { $providerKey = $null }
if ($providerKey) {
    $env:DEEPSEEK_API_KEY = $providerKey
    # --skip-health avoids OpenClaw's gateway probe, which times out during a
    # cold start before the managed scheduled task has brought the Gateway up.
    # --no-install-daemon keeps onboarding from registering the service here;
    # step 7 owns gateway task registration so it is never installed twice.
    Run "openclaw" @(
        "onboard", "--non-interactive", "--accept-risk", "--mode", "local",
        "--auth-choice", "custom-api-key",
        "--custom-base-url", $DeepSeekBaseUrl,
        "--custom-model-id", $DeepSeekModel,
        "--custom-api-key", $providerKey,
        "--secret-input-mode", "plaintext",
        "--gateway-bind", "loopback",
        "--gateway-port", $OpenClawPort,
        "--skip-health",
        "--no-install-daemon",
        "--skip-bootstrap",
        "--skip-skills"
    )
    Write-Host "  DeepSeek configured as $DeepSeekModel" -ForegroundColor Green
} else {
    # Do not ship or manufacture a provider secret. Preserve an existing local
    # provider config on installer reruns; only establish a baseline on first install.
    $openClawConfig = Join-Path $env:USERPROFILE ".openclaw\openclaw.json"
    if (-not (Test-Path $openClawConfig)) { Run "openclaw" @("setup", "--baseline") }
    else { Write-Host "  Existing provider configuration preserved; no new API key supplied." -ForegroundColor Yellow }
    Run "openclaw" @("config", "set", "gateway.mode", "local")
    Run "openclaw" @("config", "set", "gateway.port", $OpenClawPort)
    # Gateway task registration/startup is owned by step 7 on every run, so it
    # is intentionally not performed here (avoids duplicate registration).
    Write-Host "  OpenClaw runtime installed; no provider key was supplied." -ForegroundColor Yellow
    Write-Host "  Set DACEXY_DEEPSEEK_API_KEY and rerun setup to enable AI inference." -ForegroundColor Yellow
}

# 4. ALWAYS apply DACEXY branding/configuration for this installer run (display-only).
Step 4 $total "Applying DACEXY branding..."
Write-Host "  Branded as DACEXY" -ForegroundColor Green

# 5. ALWAYS synchronize the bundled business skills. Current OpenClaw workspace skills path is ~/.openclaw/workspace/skills.
$skillsSrc = Join-Path $PSScriptRoot "skills"
$expectedSkills = @(Get-ChildItem -Path $skillsSrc -Recurse -Filter "SKILL.md" -File -ErrorAction SilentlyContinue).Count
Step 5 $total "Installing $expectedSkills business skills..."
$skillsDst = Join-Path $env:USERPROFILE ".openclaw\workspace\skills"
if (-not (Test-Path $skillsSrc)) { throw "Bundled skills directory not found: $skillsSrc" }
New-Item -ItemType Directory -Force -Path $skillsDst | Out-Null
Copy-Item -Recurse -Force (Join-Path $skillsSrc "*") $skillsDst
$skillCount = @(Get-ChildItem -Path $skillsDst -Recurse -Filter "SKILL.md" -File -ErrorAction SilentlyContinue).Count
if ($skillCount -lt $expectedSkills) { throw "Skill installation verification failed: expected at least $expectedSkills SKILL.md files, found $skillCount." }
Write-Host "  Skills installed and verified: $skillCount" -ForegroundColor Green

# 5B. Persist Windows exec/path guidance into the OpenClaw workspace so agent
# runs use forward-slash or quoted paths. Unquoted Windows backslash paths are
# mangled by the exec shell layer and caused script execution failures.
$agentsMd = Join-Path $env:USERPROFILE ".openclaw\workspace\AGENTS.md"
$winRules = @"

## Windows Exec Rules (DACEXY)
- In exec/shell commands ALWAYS use forward slashes for paths (C:/Users/...) or fully quoted paths. Never emit unquoted Windows backslash paths - backslashes are stripped by the shell layer.
- Before running python scripts that need packages, verify the interpreter has them (py -c 'import openpyxl') and install with py -m pip install <pkg> if missing.
- Prefer writing scripts with the file tool then executing them, over inline -c commands.
"@
if (Test-Path $agentsMd) {
    $existing = Get-Content $agentsMd -Raw -ErrorAction SilentlyContinue
    if ($existing -notmatch "Windows Exec Rules") { Add-Content -Path $agentsMd -Value $winRules -Encoding UTF8 }
} else {
    New-Item -ItemType Directory -Force -Path (Split-Path $agentsMd) | Out-Null
    Set-Content -Path $agentsMd -Value ("# AGENTS.md`n" + $winRules) -Encoding UTF8
}

# 5A. ALWAYS enforce the complete OpenClaw agent tool surface. OpenClaw local onboarding
# defaults to the "coding" tool profile when no explicit profile is set; that
# profile intentionally excludes the browser tool. DACEXY is a thin OpenClaw
# client, so it must not impose that restriction on the real OpenClaw agent.
# Keep this additive: do not replace or reimplement any OpenClaw capability.
Step 6 $total "Enabling full OpenClaw agent capabilities..."
Run "openclaw" @("config", "set", "tools.profile", "full")
# Keep the full tool surface, but require an allowlist match or an explicit,
# one-shot human approval for gateway-host shell commands. OpenClaw defaults to
# deny when an approval UI is unavailable or times out.
Run "openclaw" @("config", "set", "tools.exec.host", "gateway")
Run "openclaw" @("config", "set", "tools.exec.security", "allowlist")
Run "openclaw" @("config", "set", "tools.exec.ask", "always")
# Confine OpenClaw file tools to the agent workspace; outside-workspace access
# must go through the approval-gated exec path.
Run "openclaw" @("config", "set", "tools.fs.workspaceOnly", "true")
Run "openclaw" @("config", "set", "browser.enabled", "true")
# Use OpenClaw's built-in managed browser profile. It is created by OpenClaw with
# a valid CDP endpoint/port, so setup does not create an invalid hand-written
# existing-session profile on OpenClaw 2026.7.1-2. Signed-in host Chrome attachment
# remains available through OpenClaw's browser tooling when explicitly configured
# later; it is not required for the core DACEXY browser capability.
Run "openclaw" @("config", "set", "browser.defaultProfile", "openclaw")
Run "openclaw" @("config", "set", "plugins.entries.browser.enabled", "true")
# No-credential capability plugins verified live in QA (plugins list: loaded).
# These add web search, memory wiki, sub-agent workboard, background LLM tasks,
# proactive memory, thread ownership, policy and logging.
# None require external accounts; credential-gated plugins (telegram channel,
# voice/media providers) remain setup-gated in the Integrations UI.
# webhooks is intentionally NOT enabled: its inbound HTTP listener bind address
# is unverified, so it stays installed-but-disabled until proven loopback-only.
foreach ($pluginId in @("duckduckgo","memory-wiki","workboard","llm-task","active-memory","thread-ownership","policy","logbook")) {
    Run "openclaw" @("config", "set", "plugins.entries.$pluginId.enabled", "true")
}
Run "openclaw" @("config", "set", "plugins.entries.webhooks.enabled", "false")
# DuckDuckGo web search needs explicit provider selection — its plugin manifest
# declares activation.onStartup=false, so it only registers the provider when
# selected via tools.web.search (verified live on QA: real results returned).
Run "openclaw" @("config", "set", "tools.web.search.provider", "duckduckgo")
Run "openclaw" @("config", "set", "tools.web.search.enabled", "true")
Run "openclaw" @("config", "set", "cron.enabled", "true")
Run "openclaw" @("config", "set", "cron.triggers.enabled", "true")
# OpenClaw 2026.7.1-2 does not support cron.webhookSsrfPolicy; leave the policy unset.
Write-Host "  Full OpenClaw tool profile: PASS" -ForegroundColor Green
Write-Host "  OpenClaw browser tool: PASS" -ForegroundColor Green

# 6. Ensure the managed OpenClaw Gateway is installed/running and verified on EVERY installer run.
Step 7 $total "Starting OpenClaw directly on 127.0.0.1:$OpenClawPort..."
$providerKey = $env:DACEXY_DEEPSEEK_API_KEY
if ($providerKey) { Run "openclaw" @("doctor") }
Run "openclaw" @("config", "set", "gateway.mode", "local")
Run "openclaw" @("config", "set", "gateway.bind", "loopback")
Run "openclaw" @("config", "set", "gateway.port", $OpenClawPort)
# DACEXY is a same-machine desktop client. Keep the Gateway loopback-only and
# preserve its existing random token on reruns, so the desktop never races a
# running Gateway with a newly generated credential. Create one only when absent.
$gatewayToken = $null
$configPath = Join-Path $env:USERPROFILE ".openclaw\openclaw.json"
if (Test-Path $configPath) {
    try {
        $existingConfig = Get-Content -Raw -Path $configPath | ConvertFrom-Json
        $candidateToken = [string]$existingConfig.gateway.auth.token
        if ($candidateToken -and $candidateToken.Length -ge 32 -and $candidateToken -notmatch "REDACTED|YOUR[_-]?TOKEN") { $gatewayToken = $candidateToken }
    } catch { Write-Host "  Existing Gateway token could not be parsed; a new token will be generated." -ForegroundColor Yellow }
}
if (-not $gatewayToken) {
    $tokenBytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($tokenBytes) } finally { $rng.Dispose() }
    $gatewayToken = [Convert]::ToBase64String($tokenBytes).TrimEnd('=').Replace('+','-').Replace('/','_')
}
Run "openclaw" @("config", "set", "gateway.auth.mode", "token")
Run "openclaw" @("config", "set", "gateway.auth.token", $gatewayToken)
$env:OPENCLAW_GATEWAY_TOKEN = $gatewayToken
# Register (only if missing) and start the managed scheduled task, then wait
# for the real endpoint. Task registration success is separate from gateway
# readiness; readiness is only PASS when 127.0.0.1:$OpenClawPort accepts TCP.
Ensure-OpenClawGatewayTask
$gatewayReady = Wait-OpenClawGateway -TimeoutSeconds 300
if (-not $gatewayReady) {
    Write-OpenClawGatewayDiagnostics
    throw "OpenClaw Gateway failed to become ready on 127.0.0.1:$OpenClawPort within 300 seconds. See diagnostics above."
}
$gatewayTcpOk = $true

# Remove any legacy DACEXY bridge/watchdog tasks and processes from older installs.
$legacyTasks = @("DACEXY OpenClaw Compatibility Bridge", "DACEXY Bridge Watchdog")
foreach ($task in $legacyTasks) {
    # These are optional leftovers from older DACEXY builds. Do not let a missing
    # task (or schtasks.exe's stderr) abort an otherwise successful installation.
    $existingTask = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
    if ($existingTask) {
        try { Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue } catch {}
        try { Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue } catch {}
    }
}
$legacyNames = @("dacexy-gateway-bridge.cjs", "dacexy-bridge-runner.cjs")
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    $_.Name -eq "node.exe" -and $_.CommandLine -and ($legacyNames | ForEach-Object { $_.CommandLine -like "*$_*" } | Where-Object { $_ })
} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

# Dedicated Gateway watchdog only. OpenClaw itself is the agent runtime; no DACEXY bridge exists.
$gatewayWatchdog = Join-Path $PSScriptRoot "dacexy-gateway-watchdog.ps1"
if (-not (Test-Path $gatewayWatchdog)) { throw "Gateway watchdog missing: $gatewayWatchdog" }
$nodeExe = (Get-Command node).Source
# The NSIS installer runs unelevated (RequestExecutionLevel user). A Highest
# run level requires administrator rights and makes Register-ScheduledTask fail
# with Access Denied for standard users; the watchdog only needs the user's
# own session, so Limited is correct.
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
$watchdogSettings = New-ScheduledTaskSettingsSet -Hidden -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
$gatewayWatchdogTask = "DACEXY OpenClaw Gateway Watchdog"
# schtasks.exe writes "file not found" to stderr for absent tasks. Under
# $ErrorActionPreference="Stop", Windows PowerShell 5.1 turns that stderr
# output into a terminating NativeCommandError even with 2>$null, which
# aborted setup before the watchdog was registered. Run it through cmd.exe
# so stderr is consumed by the shell instead.
cmd /c "schtasks.exe /End /TN `"$gatewayWatchdogTask`" 2>nul" | Out-Null
cmd /c "schtasks.exe /Delete /TN `"$gatewayWatchdogTask`" /F 2>nul" | Out-Null
$gatewayWatchdogAction = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$gatewayWatchdog`"" -WorkingDirectory $PSScriptRoot
$gatewayWatchdogTrigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
Register-ScheduledTask -TaskName $gatewayWatchdogTask -Action $gatewayWatchdogAction -Trigger $gatewayWatchdogTrigger -Principal $principal -Settings $watchdogSettings -Force | Out-Null
Start-ScheduledTask -TaskName $gatewayWatchdogTask

Write-Host "  OpenClaw Gateway: PASS ws://127.0.0.1:$OpenClawPort" -ForegroundColor Green
Write-Host "  DACEXY connection: DIRECT -> OpenClaw Gateway (no bridge)" -ForegroundColor Green
Write-Host "  Gateway Watchdog: PASS (hidden, continuous health check)" -ForegroundColor Green
$healthFile = Join-Path $env:LOCALAPPDATA "DACEXY\runtime-health.json"
[pscustomobject]@{
    product = "DACEXY AI"
    openclawVersion = $OpenClawVersion
    gateway = "ws://127.0.0.1:$OpenClawPort"
    gatewayTcpReachable = [bool]$gatewayTcpOk
    watchdogTask = $gatewayWatchdogTask
    watchdogTrigger = "AtLogOn; requires the Windows user session and an awake device"
    updatedAt = (Get-Date).ToUniversalTime().ToString("o")
} | ConvertTo-Json | Set-Content -Path $healthFile -Encoding UTF8
Write-Host "========================================================`n" -ForegroundColor DarkGray
