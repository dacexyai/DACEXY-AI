$ErrorActionPreference = 'SilentlyContinue'
$port = 18789
$taskName = 'OpenClaw Gateway'
$gatewayCmd = Join-Path $env:USERPROFILE '.openclaw\gateway.cmd'
$openclawCmd = Join-Path $env:LOCALAPPDATA 'DACEXY\npm-global\openclaw.cmd'
$lockFile = Join-Path $env:LOCALAPPDATA 'DACEXY\gateway-watchdog.lock'
$logDir = Join-Path $env:LOCALAPPDATA 'DACEXY\logs'
$logFile = Join-Path $logDir 'gateway-watchdog.log'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

# Timing policy: the managed scheduled task gets a full cold-start window per
# attempt. The watchdog never launches gateway.cmd directly while the task is
# still starting; a direct launch is a verified last resort only.
$ColdStartTimeoutSec   = 300   # max wait for the scheduled task to bring the port up
$TaskStartMinInterval  = 30    # min seconds between Start-ScheduledTask requests
$DirectLaunchCooldown  = 300   # min seconds between last-resort direct launches
$DirectLaunchWaitSec   = 90    # how long to wait after a direct launch
$StaleGatewayMaxAgeSec = 600   # gateway node older than this with port down = stalled

function Log($m) { try { Add-Content -Path $logFile -Value ("{0} {1}" -f (Get-Date -Format o),$m) } catch {} }
function PortUp {
  try {
    $c = New-Object System.Net.Sockets.TcpClient
    try {
      $iar = $c.BeginConnect('127.0.0.1', $port, $null, $null)
      $ok = $iar.AsyncWaitHandle.WaitOne(2000)
      if ($ok) { $c.EndConnect($iar) }
      return [bool]$ok
    } finally { $c.Close() }
  } catch { return $false }
}
function WaitForPort([int]$seconds) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) { if (PortUp) { return $true }; Start-Sleep -Seconds 3 }
  return (PortUp)
}
function GetGatewayTask { Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue }
function GetGatewayNodeProcs {
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object {
    $_.CommandLine -and $_.CommandLine -match 'openclaw' -and $_.CommandLine -match 'gateway' -and $_.CommandLine -notmatch '18790'
  }
}
function GatewayProcessRunning {
  # A start is in progress if the gateway node exists OR the launcher chain
  # (wscript -> cmd -> gateway.cmd) is still spawning it. Process creation on
  # slow machines can take minutes, so checking only node.exe causes duplicate
  # task starts.
  if (GetGatewayNodeProcs | Select-Object -First 1) { return $true }
  $launchers = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    $_.CommandLine -and ($_.CommandLine -match 'gateway\.cmd' -or $_.CommandLine -match 'gateway\.vbs')
  }
  return [bool]($launchers | Select-Object -First 1)
}

# OpenClaw's generated gateway.cmd leaves stdin attached to the hidden
# scheduled-task console; the gateway then stalls before "loading
# configuration". Patch the launcher once so stdin comes from NUL and console
# output goes to a log file. Idempotent; safe to re-apply after OpenClaw
# regenerates the file.
function RepairGatewayLauncher {
  if (-not (Test-Path $gatewayCmd)) { return $false }
  $raw = Get-Content -Raw -Path $gatewayCmd
  if ($raw -match '<nul') { return $true }
  $consoleLog = Join-Path $logDir 'gateway-console.log'
  $patched = ($raw -split "`r?`n" | ForEach-Object {
    if ($_ -match 'node\.exe.*index\.js.*gateway') {
      $line = $_.TrimEnd()
      if ($line -notmatch '<nul') { $line = $line + (' <nul >> "{0}" 2>&1' -f $consoleLog) }
      $line
    } else { $_ }
  }) -join "`r`n"
  Set-Content -Path $gatewayCmd -Value $patched -Encoding ASCII
  Log 'patched gateway.cmd for hidden-session launch (stdin NUL + console log)'
  return $true
}

# A gateway node that outlives the cold-start budget without binding the port
# is stalled and still holds the OpenClaw gateway lock, which makes every
# later start fail. Stop only processes older than the budget while the port
# is down.
function StopStaleGatewayProcs {
  if (PortUp) { return }
  foreach ($p in @(GetGatewayNodeProcs)) {
    $age = ((Get-Date) - $p.CreationDate).TotalSeconds
    if ($age -gt $StaleGatewayMaxAgeSec) {
      Log ("stopping stalled gateway process PID " + $p.ProcessId + " (age " + [int]$age + "s, port down)")
      Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
  }
}

function RequestTaskStart {
  try { Start-ScheduledTask -TaskName $taskName -ErrorAction Stop; Log 'requested scheduled Gateway task start'; return $true }
  catch { Log ('Start-ScheduledTask failed: ' + $_.Exception.Message); return $false }
}
function TryRegisterTask {
  # Last-resort registration through the managed OpenClaw CLI. Throttled by the
  # caller; never runs while a gateway start is already in progress.
  [void](RepairGatewayLauncher)
  if (Test-Path $openclawCmd) {
    try {
      & cmd.exe /c "`"$openclawCmd`" gateway install" 2>&1 | Out-Null
      Log 'attempted gateway task registration via openclaw gateway install'
    } catch { Log ('gateway install attempt failed: ' + $_.Exception.Message) }
  }
}

# Recovery state machine. Exactly one recovery path is active at a time; the
# single-instance file lock below prevents a second watchdog from competing.
$script:taskStartRequestedAt = [DateTime]::MinValue
$script:lastDirectLaunchAt   = [DateTime]::MinValue
$script:lastRegisterAttempt  = [DateTime]::MinValue
$script:directLaunched       = $false
$script:taskWasRunning       = $false

function ManageGateway {
  if (PortUp) {
    if ($script:taskWasRunning -or $script:directLaunched) {
      Log 'Gateway is healthy on port ' + $port
      $script:directLaunched = $false
      $script:taskWasRunning = $false
    }
    return $true
  }

  # Free the gateway lock from any stalled previous instance before starting.
  StopStaleGatewayProcs
  [void](RepairGatewayLauncher)

  $task = GetGatewayTask

  # 1) Scheduled task missing: try to (re)register it, throttled.
  if (-not $task) {
    if (((Get-Date) - $script:lastRegisterAttempt).TotalSeconds -gt 300) {
      $script:lastRegisterAttempt = Get-Date
      TryRegisterTask
      $task = GetGatewayTask
    }
    if (-not $task) {
      Log 'Gateway scheduled task is missing and could not be registered'
      return $false
    }
    Log 'Gateway scheduled task found after registration attempt'
  }

  $state = [string]$task.State
  $action = @($task.Actions)[0]
  if (-not $action -or -not $action.Execute) {
    Log 'Gateway task has no valid action; requesting reinstall via CLI'
    if (((Get-Date) - $script:lastRegisterAttempt).TotalSeconds -gt 300) {
      $script:lastRegisterAttempt = Get-Date
      TryRegisterTask
    }
    return $false
  }

  # 2) A gateway node process exists: a start (task or direct) is already in
  #    progress. Give it the full cold-start window before doing anything
  #    else - never run a parallel startup attempt.
  $procAlive = GatewayProcessRunning
  if ($procAlive) {
    if (-not $script:taskWasRunning) {
      $script:taskWasRunning = $true
      if ($script:taskStartRequestedAt -eq [DateTime]::MinValue) { $script:taskStartRequestedAt = Get-Date }
      Log "gateway node process present; waiting up to $ColdStartTimeoutSec s for cold start"
    }
    $oldest = @(GetGatewayNodeProcs) | Sort-Object CreationDate | Select-Object -First 1
    $procAge = if ($oldest) { ((Get-Date) - $oldest.CreationDate).TotalSeconds } else { 0 }
    if ($procAge -gt $ColdStartTimeoutSec) {
      Log "gateway process did not bind port $port within $ColdStartTimeoutSec s; it will be treated as stalled"
      $script:taskWasRunning = $false
      $script:taskStartRequestedAt = [DateTime]::MinValue
    } else {
      return $false   # keep polling; no parallel start attempts
    }
  }

  # 3) Task registered but no gateway process: request start through the
  #    managed task only, at a controlled interval. Never launch gateway.cmd
  #    here.
  if (-not $procAlive) {
    $script:taskWasRunning = $false
    if (((Get-Date) - $script:taskStartRequestedAt).TotalSeconds -gt $TaskStartMinInterval) {
      if (RequestTaskStart) { $script:taskStartRequestedAt = Get-Date }
    }
    # Fall through: if the managed path has already been exhausted, the
    # last-resort direct launch below may still apply.
    if (((Get-Date) - $script:taskStartRequestedAt).TotalSeconds -le $ColdStartTimeoutSec) { return $false }
  }

  # 4) Last-resort direct launch: only after the managed task path has been
  #    exhausted, the port is still down, and no gateway process already owns
  #    the runtime. Final duplicate check immediately before launching.
  if (((Get-Date) - $script:lastDirectLaunchAt).TotalSeconds -gt $DirectLaunchCooldown) {
    if (PortUp) { return $true }
    if (GatewayProcessRunning) {
      Log 'gateway node process already exists; skipping direct launch to avoid duplicates'
      $script:lastDirectLaunchAt = Get-Date
      return $false
    }
    if (Test-Path $gatewayCmd) {
      Log 'managed task path exhausted; attempting last-resort direct gateway.cmd launch (stdin NUL)'
      try {
        # <nul gives the hidden gateway the same stdin-EOF an interactive
        # console provides; without it the gateway stalls before startup.
        Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c',('"{0}" <nul' -f $gatewayCmd)) -WorkingDirectory (Split-Path $gatewayCmd) -WindowStyle Hidden
        $script:lastDirectLaunchAt = Get-Date
        $script:directLaunched = $true
        if (WaitForPort $DirectLaunchWaitSec) { Log 'Gateway recovered via direct gateway.cmd'; return $true }
        Log 'direct gateway.cmd launch did not bring the port up within ' + $DirectLaunchWaitSec + 's'
      } catch { Log ('direct gateway.cmd start failed: ' + $_.Exception.Message) }
    } else {
      Log "gateway.cmd not found at $gatewayCmd; cannot direct launch"
      $script:lastDirectLaunchAt = Get-Date
    }
  }
  return $false
}

# Prevent two watchdog copies from launching competing gateway processes.
try {
  $lockStream = [System.IO.File]::Open($lockFile, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
} catch {
  exit 0
}
try {
  [void](RepairGatewayLauncher)
  Log 'watchdog started'
  while ($true) {
    try {
      if (PortUp) { Start-Sleep -Seconds 5 } else { [void](ManageGateway); Start-Sleep -Seconds 3 }
    } catch { Log ('watchdog error: ' + $_.Exception.Message); Start-Sleep -Seconds 5 }
  }
} finally {
  try { $lockStream.Dispose() } catch {}
}

