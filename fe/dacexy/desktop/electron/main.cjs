const { app, BrowserWindow, shell, ipcMain, safeStorage } = require("electron");
const { execFile, spawn } = require("child_process");
const http = require("http");
const https = require("https");
const path = require("path");
const fs = require("fs");
const os = require("os");
const net = require("net");
const crypto = require("crypto");

// LOCAL QA MODE — internal test builds only. Activated exclusively by the
// DACEXY_QA_MODE=1 environment variable at process launch; it cannot be
// enabled from the UI or persisted config, so a production build without the
// env var is unaffected. Gives the test build an isolated userData directory
// so it never touches the customer/FIX2 profile.
const QA_MODE = process.env.DACEXY_QA_MODE === "1";
const QA_FORCE_ONBOARDING = process.env.DACEXY_QA_FORCE_ONBOARDING === "1";
// QA mode runs a fully isolated OpenClaw state: dedicated profile directory
// (~/.openclaw-dacexy-qa) and dedicated gateway port, so QA settings, sessions,
// approvals and credentials never touch the customer/FIX2 runtime.
const OPENCLAW_STATE_DIR = QA_MODE
  ? path.join(os.homedir(), ".openclaw-dacexy-qa")
  : path.join(os.homedir(), ".openclaw");
const GATEWAY_PORT = QA_MODE ? 18790 : 18789;
const GATEWAY_URL = `ws://127.0.0.1:${GATEWAY_PORT}`;
const AUTOMATION_WEBHOOK_PORT_QA = 18792;
if (QA_MODE) {
  try { app.setPath("userData", path.join(app.getPath("appData"), "DACEXY AI QA")); } catch (_) {}
}

let gateway = null;
const AUTOMATION_WEBHOOK_PORT = QA_MODE ? AUTOMATION_WEBHOOK_PORT_QA : 18791;
let automationServer = null;
const automationResultsFile = path.join(app.getPath("userData"), "state", "automation-results.json");
const automationMapFile = path.join(app.getPath("userData"), "state", "automation-conversations.json");
const automationDeliveredFile = path.join(app.getPath("userData"), "state", "automation-delivered.json");
let automationPollTimer = null;
let automationPollBusy = false;
let gatewayState = { connected: false, error: "" };
let seq = 0;
let sessionKey = null;
let connectWait = null;
const pending = new Map();
let gatewayFastPathDisabledUntil = 0;
let gatewayFastPathFailure = "";
let foregroundAgentRuns = 0;
const activeGatewayRuns = new Map();
const pendingExecApprovals = new Map();
// Task-level approval grants: ONE user decision authorizes all exec approvals
// belonging to the same agent run/session, bounded by TTL and run identity.
// Every underlying call still goes through exec.approval.resolve individually,
// so OpenClaw policy/allowlist enforcement and per-call audit are preserved.
// QA-only override for grant-expiry testing; ignored outside QA mode so it can
// never weaken production grants.
const TASK_GRANT_TTL_MS = QA_MODE && process.env.DACEXY_QA_GRANT_TTL_MS
  ? Math.max(5000, Number(process.env.DACEXY_QA_GRANT_TTL_MS) || 15 * 60 * 1000)
  : 15 * 60 * 1000;
const TASK_GRANT_MAX_AUTO_APPROVALS = 100;
const taskGrants = new Map(); // sessionKey -> grant
const lastTaskPromptBySession = new Map(); // sessionKey -> user task text
const performanceLogFile = path.join(app.getPath("userData"), "state", "performance.ndjson");

function sendToRenderer(channel, payload) {
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, payload);
    }
  } catch (_) {}
}

function safeText(value, max = 1200) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max);
}

function normalizeAgentEvent(payload) {
  const data = payload?.data && typeof payload.data === "object" ? payload.data : {};
  const stream = String(payload?.stream || data?.stream || "").toLowerCase();
  const phase = String(data?.phase || data?.state || data?.status || "").toLowerCase();
  const session = String(payload?.sessionKey || data?.sessionKey || "");
  const runId = String(payload?.runId || data?.runId || "");
  const tool = safeText(data?.name || data?.toolName || data?.tool || data?.command || "", 160);
  let stage = "Agent working";
  let current = "OpenClaw is processing the request";
  let kind = "activity";
  if (stream === "tool" || stream === "tools") {
    if (phase === "start" || phase === "running") {
      kind = "tool-start"; stage = "Using tool"; current = tool ? `Running ${tool}` : "Running an OpenClaw tool";
    } else if (phase === "end" || phase === "complete" || phase === "completed" || phase === "error") {
      kind = phase === "error" ? "tool-error" : "tool-end"; stage = phase === "error" ? "Tool needs attention" : "Tool step complete"; current = tool ? `${tool} ${phase === "error" ? "failed" : "finished"}` : `Tool ${phase}`;
    } else {
      kind = "tool-update"; stage = "Using tool"; current = tool ? `Working with ${tool}` : "OpenClaw tool activity";
    }
  } else if (stream === "lifecycle") {
    kind = `lifecycle-${phase || "update"}`; stage = phase === "end" ? "Finishing" : "Agent lifecycle"; current = phase === "end" ? "Agent run is finishing" : "Agent run is active";
  } else if (stream === "assistant") {
    kind = "assistant-update"; stage = "Reasoning"; current = "Agent is preparing the next step";
  }
  return { kind, sessionKey: session, runId, stream, phase, stage, current, tool };
}

// Orphaned exec approvals survive abort_embedded_run: the agent run dies but
// the exec tool's pending approval wait keeps running, and a later decision
// still executes the command with no live run to receive the result. When a
// run reaches a terminal state, deny every still-pending approval that was
// created for that session during the run window. Deny is always an allowed
// decision; failures are best-effort and never block the run's own result.
async function retireOrphanedExecApprovals(sessionKey, runStartedAtMs) {
  const key = String(sessionKey || "");
  if (!key || !gateway?.authenticated) return;
  const cutoff = Number(runStartedAtMs) || 0;
  for (const [id, item] of [...pendingExecApprovals]) {
    if (item.sessionKey !== key) continue;
    if (cutoff && item.createdAtMs < cutoff - 5000) continue;
    try {
      await rpc("exec.approval.resolve", { id, decision: "deny" }, 10000);
    } catch (_) {}
    pendingExecApprovals.delete(id);
    sendToRenderer("dacexy:exec-approval-resolved", { id, decision: "deny", reason: "run-ended" });
  }
}

function taskGrantFor(sessionKey) {
  const grant = taskGrants.get(String(sessionKey || ""));
  if (!grant) return null;
  if (grant.state !== "active" || Date.now() > grant.expiresAt) {
    taskGrants.delete(grant.sessionKey);
    return null;
  }
  return grant;
}

// Canonicalize a command for grant binding: trim, collapse whitespace, and
// normalize quoting so trivially-reformatted duplicates still match, while any
// semantic change (different args, different command) produces a different key.
function canonicalCommand(command) {
  return String(command || "")
    .replace(/\s+/g, " ")
    .replace(/^["']+|["']+$/g, "")
    .trim()
    .slice(0, 2000);
}

function activateTaskGrant(sessionKey, approvalId, command) {
  const key = String(sessionKey || "");
  if (!key) return;
  const run = activeGatewayRuns.get(key);
  const canon = canonicalCommand(command);
  const existing = taskGrants.get(key);
  if (existing && existing.state === "active" && Date.now() <= existing.expiresAt) {
    if (canon) existing.commands.add(canon);
    return;
  }
  taskGrants.set(key, {
    grantId: crypto.randomUUID(),
    sessionKey: key,
    runId: String(run?.runId || ""),
    firstApprovalId: String(approvalId || ""),
    state: "active",
    createdAt: Date.now(),
    expiresAt: Date.now() + TASK_GRANT_TTL_MS,
    autoApprovals: 0,
    commands: new Set(canon ? [canon] : []),
  });
}

// Revoke the grant and deny every still-pending approval for the session so a
// rejected/cancelled/finished task cannot execute through delayed or orphaned
// tool calls. Deny is always an allowed decision; failures are best-effort.
async function revokeTaskGrant(sessionKey, reason) {
  const key = String(sessionKey || "");
  const grant = taskGrants.get(key);
  if (grant) {
    grant.state = "revoked";
    taskGrants.delete(key);
  }
  if (!key || !gateway?.authenticated) return;
  for (const [id, item] of [...pendingExecApprovals]) {
    if (item.sessionKey !== key) continue;
    try { await rpc("exec.approval.resolve", { id, decision: "deny" }, 10000); } catch (_) {}
    pendingExecApprovals.delete(id);
    sendToRenderer("dacexy:exec-approval-resolved", { id, decision: "deny", reason: reason || "task-revoked" });
  }
}

// Auto-approve an incoming approval when a live task grant covers it. Returns
// true when the approval was resolved without user interaction.
async function maybeAutoApproveTaskGrant(item) {
  const key = String(item?.sessionKey || "");
  const grant = taskGrantFor(key);
  if (!grant) return false;
  const run = activeGatewayRuns.get(key);
  if (grant.runId && run?.runId && grant.runId !== run.runId) return false;
  if (grant.autoApprovals >= TASK_GRANT_MAX_AUTO_APPROVALS) return false;
  const canon = canonicalCommand(item?.command);
  // Auto-approve only an exact canonical match of a command the user already
  // approved in this task. Any modified, extended, or unrelated command must
  // be approved on its own — fail closed.
  if (!canon || !grant.commands || !grant.commands.has(canon)) return false;
  try {
    await rpc("exec.approval.resolve", { id: item.id, decision: "allow-once" }, 15000);
  } catch (_) {
    return false; // leave pending so the user can still decide manually
  }
  grant.autoApprovals += 1;
  pendingExecApprovals.delete(item.id);
  sendToRenderer("dacexy:exec-approval-resolved", { id: item.id, decision: "allow-once", autoApproved: true, taskGrantId: grant.grantId });
  sendToRenderer("dacexy:agent-progress", { kind: "task-grant-progress", sessionKey: key, runId: grant.runId, stage: "Executing approved task", current: `Auto-approved operation ${grant.autoApprovals} under task grant` });
  return true;
}

function publishExecApproval(payload) {
  const id = String(payload?.id || payload?.requestId || payload?.approvalId || "").trim();
  if (!id || id.length > 256) return;
  const request = payload?.request && typeof payload.request === "object" ? payload.request : payload;
  const key = safeText(request?.sessionKey || payload?.sessionKey || "", 300);
  const item = {
    id,
    sessionKey: key,
    taskGrantEligible: true,
    taskLabel: safeText(lastTaskPromptBySession.get(key) || "", 500),
    createdAtMs: Number(payload?.createdAtMs || request?.createdAtMs || 0) || Date.now(),
    command: safeText(request?.command || request?.rawCommand || request?.systemRunPlan?.rawCommand || "Command details unavailable", 4000),
    cwd: safeText(request?.cwd || request?.systemRunPlan?.cwd || "", 1000),
    agentId: safeText(request?.agentId || "main", 120),
    host: safeText(request?.host || "gateway", 80),
    expiresAt: Number(request?.expiresAt || request?.deadlineMs || 0) || null,
    createdAt: Date.now(),
  };
  pendingExecApprovals.set(id, item);
  maybeAutoApproveTaskGrant(item)
    .then((handled) => { if (!handled) sendToRenderer("dacexy:exec-approval", item); })
    .catch(() => sendToRenderer("dacexy:exec-approval", item));
}

// ---------------------------------------------------------------------------
// Provider onboarding: DeepSeek API key capture, validation and storage.
// The key is validated against the real provider, stored encrypted with
// Windows DPAPI (Electron safeStorage), and written to OpenClaw's config so
// the gateway can use it. The key is never logged, never placed on a command
// line, and never returned to the renderer (masked form only).
// ---------------------------------------------------------------------------
const PROVIDER_ID = "custom-api-deepseek-com";
const PROVIDER_BASE_URL = "https://api.deepseek.com/v1";
const providerKeyFile = path.join(app.getPath("userData"), "state", "provider-key.bin");
const openClawConfigPath = path.join(OPENCLAW_STATE_DIR, "openclaw.json");

function maskProviderKey(key) {
  const k = String(key || "");
  return k.length > 8 ? `${k.slice(0, 3)}…${k.slice(-4)}` : "";
}

function readStoredProviderKey() {
  try {
    if (!safeStorage.isEncryptionAvailable()) return null;
    return safeStorage.decryptString(fs.readFileSync(providerKeyFile));
  } catch (_) { return null; }
}

function storeProviderKey(key) {
  if (!safeStorage.isEncryptionAvailable()) return false;
  fs.mkdirSync(path.dirname(providerKeyFile), { recursive: true });
  fs.writeFileSync(providerKeyFile, safeStorage.encryptString(String(key)));
  return true;
}

function readOpenClawProviderKey() {
  try {
    const cfg = JSON.parse(fs.readFileSync(openClawConfigPath, "utf8"));
    return String(cfg?.models?.providers?.[PROVIDER_ID]?.apiKey || "");
  } catch (_) { return ""; }
}

function validateDeepSeekKey(key) {
  return new Promise((resolve) => {
    const k = String(key || "").trim();
    if (!k) return resolve({ ok: false, error: "Enter your DeepSeek API key first." });
    const req = https.request(`${PROVIDER_BASE_URL}/models`, {
      method: "GET",
      headers: { "Authorization": `Bearer ${k}`, "Accept": "application/json" },
      timeout: 15000,
    }, (res) => {
      res.resume();
      if (res.statusCode === 200) return resolve({ ok: true });
      if (res.statusCode === 401 || res.statusCode === 403) return resolve({ ok: false, error: "DeepSeek rejected this API key. Check that it is correct and active." });
      resolve({ ok: false, error: `DeepSeek returned HTTP ${res.statusCode}. Try again in a moment.` });
    });
    req.on("timeout", () => { req.destroy(); resolve({ ok: false, error: "Timed out reaching DeepSeek. Check your internet connection." }); });
    req.on("error", () => resolve({ ok: false, error: "Could not reach DeepSeek. Check your internet connection." }));
    req.end();
  });
}

// Merge the key into ~/.openclaw/openclaw.json preserving every other setting.
// Backs up the previous config first, matching install.ps1's protection model.
function writeProviderKeyToOpenClaw(key) {
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(openClawConfigPath, "utf8"));
  } catch (_) {
    cfg = {};
  }
  if (!cfg.models || typeof cfg.models !== "object") cfg.models = {};
  if (!cfg.models.providers || typeof cfg.models.providers !== "object") cfg.models.providers = {};
  if (!cfg.models.providers[PROVIDER_ID] || typeof cfg.models.providers[PROVIDER_ID] !== "object") cfg.models.providers[PROVIDER_ID] = {};
  cfg.models.providers[PROVIDER_ID].apiKey = String(key);
  if (!cfg.models.providers[PROVIDER_ID].baseUrl) cfg.models.providers[PROVIDER_ID].baseUrl = PROVIDER_BASE_URL;
  try {
    const backupDir = path.join(OPENCLAW_STATE_DIR, "backups");
    fs.mkdirSync(backupDir, { recursive: true });
    if (fs.existsSync(openClawConfigPath)) {
      fs.copyFileSync(openClawConfigPath, path.join(backupDir, `openclaw.json.bak-${Date.now()}`));
    }
    const tmp = `${openClawConfigPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), "utf8");
    fs.renameSync(tmp, openClawConfigPath);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: safeText(err?.message || "Could not update OpenClaw configuration.", 300) };
  }
}

// DACEXY Hosted AI (Mode B): route the OpenClaw provider through the backend
// relay so customers do not need their own DeepSeek key. The provider apiKey
// slot carries a scoped agent token minted by /api/v1/agent/token; the real
// provider key never leaves the backend. Local mode (customer key) is
// preserved: disabling restores baseUrl and clears the agent token.
const HOSTED_PROVIDER_ID = PROVIDER_ID;

function writeHostedProviderToOpenClaw(backendBaseUrl, agentToken) {
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(openClawConfigPath, "utf8")); } catch (_) { cfg = {}; }
  if (!cfg.models || typeof cfg.models !== "object") cfg.models = {};
  if (!cfg.models.providers || typeof cfg.models.providers !== "object") cfg.models.providers = {};
  const prev = cfg.models.providers[HOSTED_PROVIDER_ID] && typeof cfg.models.providers[HOSTED_PROVIDER_ID] === "object"
    ? cfg.models.providers[HOSTED_PROVIDER_ID] : {};
  cfg.models.providers[HOSTED_PROVIDER_ID] = {
    ...prev,
    baseUrl: `${String(backendBaseUrl).replace(/\/+$/, "")}/api/v1/agent/v1`,
    api: "openai-completions",
    apiKey: String(agentToken),
    models: prev.models && prev.models.length ? prev.models : [{
      id: "deepseek-chat", name: "deepseek-chat (DACEXY Hosted)", contextWindow: 128000,
      maxTokens: 4096, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, reasoning: false,
    }],
  };
  try {
    const backupDir = path.join(OPENCLAW_STATE_DIR, "backups");
    fs.mkdirSync(backupDir, { recursive: true });
    if (fs.existsSync(openClawConfigPath)) {
      fs.copyFileSync(openClawConfigPath, path.join(backupDir, `openclaw.json.bak-${Date.now()}`));
    }
    const tmp = `${openClawConfigPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), "utf8");
    fs.renameSync(tmp, openClawConfigPath);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: safeText(err?.message || "Could not update OpenClaw configuration.", 300) };
  }
}

function restoreLocalProviderInOpenClaw() {
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(openClawConfigPath, "utf8")); } catch (_) { return { ok: false, error: "No OpenClaw config found." }; }
  const p = cfg?.models?.providers?.[HOSTED_PROVIDER_ID];
  if (!p || typeof p !== "object") return { ok: false, error: "Provider not configured." };
  p.baseUrl = PROVIDER_BASE_URL;
  delete p.apiKey;
  try {
    const tmp = `${openClawConfigPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), "utf8");
    fs.renameSync(tmp, openClawConfigPath);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: safeText(err?.message || "Could not restore provider config.", 300) };
  }
}

function hostedAiStatus() {
  try {
    const cfg = JSON.parse(fs.readFileSync(openClawConfigPath, "utf8"));
    const p = cfg?.models?.providers?.[HOSTED_PROVIDER_ID];
    const hosted = typeof p?.baseUrl === "string" && p.baseUrl.includes("/api/v1/agent/v1");
    return { mode: hosted ? "hosted" : "local", baseUrl: hosted ? p.baseUrl : PROVIDER_BASE_URL, hasKey: !!p?.apiKey };
  } catch (_) { return { mode: "unknown" }; }
}

async function enableHostedAi(backendUrl, accessToken) {
  const base = String(backendUrl || readBackendConfig().backendUrl || "").trim().replace(/\/+$/, "");
  const token = String(accessToken || "").trim();
  if (!base || !token) return { ok: false, error: "Sign in to DACEXY first." };
  let agentToken;
  try {
    const resp = await fetch(`${base}/api/v1/agent/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: "{}",
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok || !data?.token) return { ok: false, error: data?.detail || `Could not get hosted AI token (HTTP ${resp.status}).` };
    agentToken = data.token;
  } catch (_) {
    return { ok: false, error: "Could not reach the DACEXY backend." };
  }
  const w = writeHostedProviderToOpenClaw(base, agentToken);
  if (!w.ok) return w;
  const r = await restartGatewayForProviderKey();
  return { ok: true, restarted: !!r?.restarted, expiresInDays: 7 };
}

async function disableHostedAi() {
  const w = restoreLocalProviderInOpenClaw();
  if (!w.ok) return w;
  const r = await restartGatewayForProviderKey();
  return { ok: true, restarted: !!r?.restarted };
}
// Restart only the OpenClaw gateway process; the scheduled-task watchdog
// brings it back with the new configuration. Never touches unrelated node.
// In QA mode only the QA gateway (port 18790 / dacexy-qa state) is restarted —
// the customer gateway is never touched.
async function restartGatewayForProviderKey() {
  try {
    const portMatch = QA_MODE ? "18790" : "gateway";
    const portExclude = QA_MODE ? "" : "-and $_.CommandLine -notmatch '18790'";
    await new Promise((resolve) => {
      execFile("powershell.exe", ["-NoProfile", "-Command",
        `Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^node' -and $_.CommandLine -match 'openclaw' -and $_.CommandLine -match 'gateway' -and $_.CommandLine -match '${portMatch}' ${portExclude} } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
        { timeout: 20000 }, () => resolve());
    });
  } catch (_) {}
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    if (await new Promise((r) => { const s = net.connect(GATEWAY_PORT, "127.0.0.1"); s.once("connect", () => { s.destroy(); r(true); }); s.once("error", () => r(false)); s.setTimeout(2000, () => { s.destroy(); r(false); }); })) {
      return { restarted: true };
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  if (!QA_MODE) {
    try { execFile("wscript.exe", [path.join(os.homedir(), ".openclaw", "gateway.vbs")], { windowsHide: true }, () => {}); } catch (_) {}
  } else {
    try { await startQaGateway(); } catch (_) {}
  }
  return { restarted: false };
}

function readBackendConfig() {
  const backendUrl = String(process.env.DACEXY_BACKEND_URL || "https://dacexy-ai.onrender.com").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(backendUrl)) throw new Error("Invalid DACEXY_BACKEND_URL");
  return { backendUrl };
}

function perfLog(event, fields = {}) {
  if (process.env.DACEXY_PERF_LOG !== "1") return;
  try {
    fs.mkdirSync(path.dirname(performanceLogFile), { recursive: true });
    fs.appendFileSync(performanceLogFile, JSON.stringify({ ts: new Date().toISOString(), event, ...fields }) + "\n", "utf8");
  } catch (_) {}
}

// The Gateway only delivers exec/plugin approval events to clients that carry
// the operator approval-runtime identity. OpenClaw derives that token as
// HMAC-SHA256(execApprovals.socket.token, "openclaw:gateway-approval-runtime-token:v1")
// (see dist/operator-approval-runtime-token-*). The socket token lives in the
// per-user ~/.openclaw/exec-approvals.json, so DACEXY can derive the same token
// locally without weakening auth: the connect still requires the gateway
// shared secret and loopback locality.
function readApprovalRuntimeToken() {
  try {
    const file = path.join(OPENCLAW_STATE_DIR, "exec-approvals.json");
    const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
    const socketToken = String(cfg?.socket?.token || "").trim();
    if (!socketToken) return null;
    return crypto.createHmac("sha256", socketToken)
      .update("openclaw:gateway-approval-runtime-token:v1")
      .digest("base64url");
  } catch (_) {
    return null;
  }
}

function readGatewayCredential() {
  const token = process.env.OPENCLAW_GATEWAY_TOKEN?.trim();
  if (token) return { token };
  const password = process.env.OPENCLAW_GATEWAY_PASSWORD?.trim();
  if (password) return { password };
  try {
    const file = path.join(OPENCLAW_STATE_DIR, "openclaw.json");
    const raw = fs.readFileSync(file, "utf8");
    const authBlock = raw.match(/"gateway"\s*:\s*\{[\s\S]{0,12000}?"auth"\s*:\s*\{([\s\S]{0,4000}?)\}/);
    const authRaw = authBlock?.[1] || raw;
    const tm = authRaw.match(/"token"\s*:\s*"([^"\r\n]+)"/);
    if (tm?.[1] && tm[1] !== "__OPENCLAW_REDACTED__") return { token: tm[1] };
    const pm = authRaw.match(/"password"\s*:\s*"([^"\r\n]+)"/);
    if (pm?.[1] && pm[1] !== "__OPENCLAW_REDACTED__") return { password: pm[1] };
  } catch (_) {}
  return null;
}

// Optional Ed25519 identity/pairing helpers are retained for a standard
// operator-client migration. The current DACEXY connection uses the reserved
// direct-loopback `gateway-client` / `backend` shared-secret path below; these
// helper functions are not called by that handshake and are not evidence that
// device pairing is implemented.
function loadOrCreateDeviceIdentity() {
  const dir = path.join(app.getPath("userData"), "openclaw");
  const file = path.join(dir, "device-identity.json");
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    if (saved?.deviceId && saved?.privateKeyPem && saved?.publicKeyPem) {
      const pub = crypto.createPublicKey(saved.publicKeyPem);
      const der = pub.export({ type: "spki", format: "der" });
      const raw = der.subarray(-32);
      const deviceId = crypto.createHash("sha256").update(raw).digest("hex");
      if (deviceId === saved.deviceId && raw.length === 32) {
        return { deviceId, privateKeyPem: saved.privateKeyPem, publicKeyPem: saved.publicKeyPem };
      }
    }
  } catch (_) {}

  fs.mkdirSync(dir, { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const raw = publicKey.export({ type: "spki", format: "der" }).subarray(-32);
  if (raw.length !== 32) throw new Error("Unexpected Ed25519 public key length");
  const deviceId = crypto.createHash("sha256").update(raw).digest("hex");
  fs.writeFileSync(file, JSON.stringify({ version: 1, deviceId, publicKeyPem, privateKeyPem }, null, 2), { mode: 0o600 });
  return { deviceId, privateKeyPem, publicKeyPem };
}

function deviceAuthStorePath() {
  return path.join(app.getPath("userData"), "openclaw", "device-auth.json");
}

function loadDeviceAuthToken(deviceId) {
  try {
    const saved = JSON.parse(fs.readFileSync(deviceAuthStorePath(), "utf8"));
    if (saved?.deviceId === deviceId && typeof saved.token === "string" && saved.token.trim()) return saved;
  } catch (_) {}
  return null;
}

function storeDeviceAuthToken(deviceId, role, token, scopes) {
  const file = deviceAuthStorePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1, deviceId, role, token, scopes: Array.isArray(scopes) ? scopes : [] }, null, 2), { mode: 0o600 });
}

function clearDeviceAuthToken(deviceId) {
  try {
    const saved = JSON.parse(fs.readFileSync(deviceAuthStorePath(), "utf8"));
    if (!deviceId || saved?.deviceId === deviceId) fs.rmSync(deviceAuthStorePath(), { force: true });
  } catch (_) {}
}

function isGatewayUnavailableError(err) {
  return err && (err.code === "ECONNREFUSED" || /ECONNREFUSED|Gateway connection refused/i.test(String(err.message || err)));
}

let qaGatewayChild = null;
let qaGatewaySpawnInFlight = false;
let qaGatewayBackoffMs = 5000;
let qaGatewayNextAttemptAt = 0;
let qaGatewaySupervisorTimer = null;
const QA_GATEWAY_MAX_BACKOFF_MS = 5 * 60 * 1000;

function qaGatewayPortOpen() {
  return new Promise((r) => {
    const s = net.connect(GATEWAY_PORT, "127.0.0.1");
    s.once("connect", () => { s.destroy(); r(true); });
    s.once("error", () => r(false));
    s.setTimeout(2000, () => { s.destroy(); r(false); });
  });
}

// Independent QA-gateway supervisor: the app only respawned the gateway lazily
// on the next connect attempt, so a mid-session exit left the runtime dead
// until user action. Poll the port; respawn with bounded backoff and never
// spawn a duplicate while one is already starting.
async function superviseQaGateway() {
  if (!QA_MODE || qaGatewaySpawnInFlight) return;
  if (await qaGatewayPortOpen()) { qaGatewayBackoffMs = 5000; qaGatewayNextAttemptAt = 0; return; }
  if (Date.now() < qaGatewayNextAttemptAt) return;
  qaGatewaySpawnInFlight = true;
  try {
    perfLog("qa_gateway_respawn", { backoffMs: qaGatewayBackoffMs });
    await startQaGateway();
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      if (await qaGatewayPortOpen()) { qaGatewayBackoffMs = 5000; return; }
      await new Promise((r) => setTimeout(r, 3000));
    }
    qaGatewayBackoffMs = Math.min(qaGatewayBackoffMs * 2, QA_GATEWAY_MAX_BACKOFF_MS);
  } catch (_) {
    qaGatewayBackoffMs = Math.min(qaGatewayBackoffMs * 2, QA_GATEWAY_MAX_BACKOFF_MS);
  } finally {
    qaGatewayNextAttemptAt = Date.now() + qaGatewayBackoffMs;
    qaGatewaySpawnInFlight = false;
  }
}

function startQaGatewaySupervisor() {
  if (!QA_MODE || qaGatewaySupervisorTimer) return;
  qaGatewaySupervisorTimer = setInterval(() => { superviseQaGateway().catch(() => {}); }, 15000);
  qaGatewaySupervisorTimer.unref?.();
}

// QA mode: dedicated OpenClaw gateway on its own port with an isolated state
// dir. Seed the QA config once from the customer profile so the QA runtime has
// the same provider configuration, then spawn the gateway detached.
function startQaGateway() {
  return new Promise((resolve, reject) => {
    try {
      const entry = findOpenClawEntry();
      const nodeExe = findSystemNode();
      if (!entry || !nodeExe) return reject(new Error("Agent runtime entrypoint or Node.js not found"));
      fs.mkdirSync(OPENCLAW_STATE_DIR, { recursive: true });
      const qaConfig = path.join(OPENCLAW_STATE_DIR, "openclaw.json");
      const srcConfig = path.join(os.homedir(), ".openclaw", "openclaw.json");
      if (!fs.existsSync(qaConfig) && fs.existsSync(srcConfig)) {
        fs.copyFileSync(srcConfig, qaConfig);
      }
      const logDir = path.join(OPENCLAW_STATE_DIR, "logs");
      fs.mkdirSync(logDir, { recursive: true });
      const logStream = fs.openSync(path.join(logDir, "gateway-console.log"), "a");
      const child = spawn(nodeExe, [entry, "gateway", "--port", String(GATEWAY_PORT)], {
        windowsHide: true,
        detached: true,
        stdio: ["ignore", logStream, logStream],
        env: {
          ...process.env,
          OPENCLAW_STATE_DIR,
          OPENCLAW_CONFIG_PATH: qaConfig,
        },
      });
      child.unref();
      qaGatewayChild = child;
      resolve(true);
    } catch (err) {
      reject(err);
    }
  });
}

function startOpenClawGateway() {
  if (QA_MODE) return startQaGateway();
  return new Promise((resolve, reject) => {
    execFile("cmd.exe", ["/d", "/s", "/c", "openclaw gateway start"], { windowsHide: true, timeout: 30000 }, (error, stdout, stderr) => {
      if (error) return reject(new Error(String(stderr || stdout || error.message).trim() || "Unable to start OpenClaw Gateway"));
      resolve(String(stdout || "").trim());
    });
  });
}

function waitForGatewayPort(host = "127.0.0.1", port = GATEWAY_PORT, timeoutMs = 30000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.connect({ host, port });
      let done = false;
      const finish = (ok, err) => {
        if (done) return;
        done = true;
        try { socket.destroy(); } catch (_) {}
        if (ok) return resolve(true);
        if (Date.now() - started >= timeoutMs) return reject(err || new Error("Local agent runtime did not become reachable"));
        setTimeout(attempt, 500);
      };
      socket.once("connect", () => finish(true));
      socket.once("error", (e) => finish(false, e));
      socket.setTimeout(1500, () => finish(false, new Error("Gateway probe timeout")));
    };
    attempt();
  });
}

function publicKeyRawBase64UrlFromPem(publicKeyPem) {
  const pub = crypto.createPublicKey(publicKeyPem);
  const der = pub.export({ type: "spki", format: "der" });
  const raw = der.subarray(-32);
  if (raw.length !== 32) throw new Error("Invalid Ed25519 public key");
  return raw.toString("base64url");
}

function signDevicePayload(privateKeyPem, payload) {
  return crypto.sign(null, Buffer.from(payload, "utf8"), crypto.createPrivateKey(privateKeyPem)).toString("base64url");
}

function buildDeviceAuthPayloadV3({ deviceId, clientId, clientMode, role, scopes, signedAtMs, token, nonce, platform, deviceFamily }) {
  return [
    "v3", deviceId, clientId, clientMode, role, scopes.join(","), String(signedAtMs),
    token ?? "", nonce, String(platform ?? "").trim().toLowerCase(), String(deviceFamily ?? "").trim().toLowerCase(),
  ].join("|");
}

function loadAutomationResults() { return readJsonFile(automationResultsFile, []); }
function saveAutomationResult(result) { const rows = loadAutomationResults(); rows.push({ ...result, receivedAt: new Date().toISOString() }); while (rows.length > 200) rows.shift(); writeJsonFile(automationResultsFile, rows); }
function loadAutomationMap() { return readJsonFile(automationMapFile, {}); }
function saveAutomationMap(map) { writeJsonFile(automationMapFile, map); }
function loadAutomationDelivered() { return readJsonFile(automationDeliveredFile, {}); }
function saveAutomationDelivered(map) { writeJsonFile(automationDeliveredFile, map); }
function runRowsFromJson(value) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.runs)) return value.runs;
  if (Array.isArray(value?.history)) return value.history;
  if (Array.isArray(value?.items)) return value.items;
  return [];
}
function automationRunText(run) {
  return extractText(run?.summary) || extractText(run?.output) || extractText(run?.result) || extractText(run?.payload) || extractText(run?.message) || extractText(run?.error) || "";
}
async function pollAutomationResults() {
  if (automationPollBusy || foregroundAgentRuns > 0) return;
  automationPollBusy = true;
  try {
    const map = loadAutomationMap();
    const delivered = loadAutomationDelivered();
    for (const [jobId, meta] of Object.entries(map)) {
      if (!meta?.conversationId) continue;
      try {
        const out = await runSchedulerCli(["runs", "--id", jobId, "--limit", "20", "--json"], 30000);
        const rows = runRowsFromJson(JSON.parse(out));
        for (const run of rows) {
          const runId = String(run?.runId || run?.id || run?.run?.runId || "");
          const completion = String(run?.completionStatus || run?.status || "").toLowerCase();
          const terminal = ["succeeded", "failed", "error", "skipped", "unknown", "ok"].includes(completion);
          if (!runId || !terminal || delivered[runId]) continue;
          const result = {
            jobId, runId, conversationId: meta.conversationId,
            name: meta.name || "OpenClaw automation",
            status: completion,
            text: automationRunText(run) || `OpenClaw automation finished with status: ${completion}`,
          };
          delivered[runId] = true;
          saveAutomationResult(result);
          for (const win of BrowserWindow.getAllWindows()) win.webContents.send("dacexy:automation-result", result);
        }
      } catch (_) {
        // Gateway may be restarting. Durable OpenClaw history will be checked again.
      }
    }
    saveAutomationDelivered(delivered);
  } finally {
    automationPollBusy = false;
  }
}
function startAutomationPoller() {
  if (automationPollTimer) return;
  pollAutomationResults().catch(() => {});
  automationPollTimer = setInterval(() => pollAutomationResults().catch(() => {}), 10000);
}
function stopAutomationPoller() { if (automationPollTimer) clearInterval(automationPollTimer); automationPollTimer = null; }
function setState(connected, error = "") {
  gatewayState = { connected, error };
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send("dacexy:openclaw-status", gatewayState);
}

function rejectAll(err) {
  for (const [id, p] of pending) { clearTimeout(p.timer); p.reject(err); pending.delete(id); }
}

function clearFastPathFailure() {
  gatewayFastPathDisabledUntil = 0;
  gatewayFastPathFailure = "";
}

function disableGatewayFastPath(err, ms = 5 * 60 * 1000) {
  gatewayFastPathDisabledUntil = Date.now() + ms;
  gatewayFastPathFailure = String(err?.message || err || "Gateway agent RPC unavailable");
  perfLog("gateway_fast_path_disabled", { until: gatewayFastPathDisabledUntil, reason: gatewayFastPathFailure });
}

function isFastPathDisabled() {
  return Date.now() < gatewayFastPathDisabledUntil;
}

function handleGatewaySocketClosed(g, reason = "OpenClaw Gateway connection closed") {
  if (gateway !== g) return;
  gateway = null;
  sessionKey = null;
  const err = new Error(reason || "OpenClaw Gateway connection closed");
  rejectAll(err);
  setState(false, err.message);
}

function closeGateway(reason = "OpenClaw Gateway disconnected") {
  const g = gateway;
  gateway = null;
  sessionKey = null;
  connectWait = null;
  rejectAll(new Error(reason));
  setState(false, reason === "OpenClaw Gateway disconnected" ? "" : reason);
  try { g?.socket?.destroy(); } catch (_) {}
}

function wsFrame(text) {
  const payload = Buffer.from(text, "utf8");
  const mask = crypto.randomBytes(4);
  let header;
  if (payload.length < 126) header = Buffer.from([0x81, 0x80 | payload.length]);
  else if (payload.length < 65536) { header = Buffer.alloc(4); header[0] = 0x81; header[1] = 0xfe; header.writeUInt16BE(payload.length, 2); }
  else { header = Buffer.alloc(10); header[0] = 0x81; header[1] = 0xff; header.writeBigUInt64BE(BigInt(payload.length), 2); }
  const out = Buffer.allocUnsafe(header.length + 4 + payload.length);
  header.copy(out, 0); mask.copy(out, header.length);
  for (let i = 0; i < payload.length; i++) out[header.length + 4 + i] = payload[i] ^ mask[i % 4];
  return out;
}

function wsPong(payload) {
  const p = Buffer.from(payload || "");
  const mask = crypto.randomBytes(4);
  if (p.length >= 126) {
    // Control-frame payloads are limited to 125 bytes by RFC 6455. Rejecting a
    // malformed oversized ping is safer than emitting a malformed frame.
    return Buffer.from([0x88, 0x80, 0, 0, 0, 0]);
  }
  const header = Buffer.from([0x8a, 0x80 | p.length]);
  const out = Buffer.allocUnsafe(header.length + 4 + p.length);
  header.copy(out, 0); mask.copy(out, header.length);
  for (let i = 0; i < p.length; i++) out[header.length + 4 + i] = p[i] ^ mask[i % 4];
  return out;
}

function handleFrame(buf, onText) {
  let offset = 0;
  while (offset + 2 <= buf.length) {
    const b1 = buf[offset], b2 = buf[offset + 1];
    const opcode = b1 & 0x0f, masked = !!(b2 & 0x80);
    let len = b2 & 0x7f, pos = offset + 2;
    if (len === 126) { if (pos + 2 > buf.length) return buf.slice(offset); len = buf.readUInt16BE(pos); pos += 2; }
    else if (len === 127) { if (pos + 8 > buf.length) return buf.slice(offset); const n = buf.readBigUInt64BE(pos); if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("WebSocket frame too large"); len = Number(n); pos += 8; }
    let mask;
    if (masked) { if (pos + 4 > buf.length) return buf.slice(offset); mask = buf.slice(pos, pos + 4); pos += 4; }
    if (pos + len > buf.length) return buf.slice(offset);
    let payload = buf.slice(pos, pos + len);
    if (mask) { const u = Buffer.allocUnsafe(len); for (let i = 0; i < len; i++) u[i] = payload[i] ^ mask[i % 4]; payload = u; }
    offset = pos + len;
    if (opcode === 0x1) onText(payload.toString("utf8"));
    else if (opcode === 0x8) {
      const reason = payload.length >= 2 ? `Gateway closed (${payload.readUInt16BE(0)}): ${payload.slice(2).toString()}` : "Gateway closed";
      if (gateway) gateway.closeReason = reason;
      throw new Error(reason);
    } else if (opcode === 0x9 && gateway?.socket) {
      gateway.socket.write(wsPong(payload));
    }
  }
  return buf.slice(offset);
}

function extractText(v) {
  if (typeof v === "string") return v;
  if (!v) return "";
  if (Array.isArray(v)) return v.map(extractText).filter(Boolean).join("");
  if (typeof v === "object") {
    if (typeof v.text === "string") return v.text;
    if (typeof v.deltaText === "string") return v.deltaText;
    if (typeof v.delta === "string") return v.delta;
    if (typeof v.content === "string") return v.content;
    if (Array.isArray(v.content)) return extractText(v.content);
    if (v.message) return extractText(v.message);
    if (v.terminalReply) return extractText(v.terminalReply);
    if (v.reply) return extractText(v.reply);
    if (v.output) return extractText(v.output);
    if (v.result) return extractText(v.result);
  }
  return "";
}

function handleGatewayText(g, text) {
  let message;
  try { message = JSON.parse(text); } catch (_) { return; }
  if (message?.type === "res") {
    const waiter = pending.get(message.id);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    pending.delete(message.id);
    if (message.ok === false) {
      const err = new Error(String(message?.error?.message || message?.error?.code || `OpenClaw Gateway request failed: ${waiter.method || "request"}`));
      if (message?.error?.code) err.code = message.error.code;
      if (message?.error?.details) err.details = message.error.details;
      waiter.reject(err);
    } else waiter.resolve(message.payload);
    return;
  }
  if (message?.type !== "event") return;
  if (message.event === "agent") {
    const progress = normalizeAgentEvent(message.payload || message.data || {});
    if (progress.sessionKey) sendToRenderer("dacexy:agent-progress", progress);
    return;
  }
  if (message.event === "exec.approval.requested") {
    publishExecApproval(message.payload || message.data || {});
    return;
  }
  if (message.event === "exec.approval.resolved") {
    const approvalId = String(message.payload?.id || message.payload?.requestId || "");
    if (approvalId) { pendingExecApprovals.delete(approvalId); sendToRenderer("dacexy:exec-approval-resolved", { id: approvalId }); }
    return;
  }
  if (message.event === "connect.challenge") {
    if (g.connectStarted || g.authenticated) return;
    g.connectStarted = true;
    const credential = readGatewayCredential();
    const approvalRuntimeToken = readApprovalRuntimeToken();
    const scopes = ["operator.read", "operator.write", "operator.approvals"];
    const params = {
      minProtocol: 4,
      maxProtocol: 4,
      client: { id: "gateway-client", version: "1.1.2", platform: process.platform, mode: "backend" },
      role: "operator",
      scopes,
      caps: [],
      commands: [],
      permissions: {},
      locale: "en-US",
      userAgent: "dacexy-ai/1.1.3",
      ...(credential ? { auth: { ...credential, ...(approvalRuntimeToken ? { approvalRuntimeToken } : {}) } } : approvalRuntimeToken ? { auth: { approvalRuntimeToken } } : {}),
    };
    rpc("connect", params, 10000).then(() => {
      if (gateway !== g) return;
      g.authenticated = true;
      g.reachable = true;
      sessionKey = "agent:main:main";
      clearFastPathFailure();
      setState(true, "");
      perfLog("gateway_connected", { elapsedMs: Date.now() - g.startedAt });
      g.handshakeResolve?.({ connected: true });
      g.handshakeResolve = null;
      g.handshakeReject = null;
      rpc("exec.approval.list", {}, 10000).then((result) => {
        const rows = Array.isArray(result) ? result : (result?.requests || result?.items || result?.approvals || []);
        for (const row of rows) publishExecApproval(row);
      }).catch((err) => perfLog("exec_approval_backfill_unavailable", { error: String(err?.message || err) }));
    }).catch((err) => {
      if (gateway !== g) return;
      g.handshakeReject?.(err);
      g.handshakeResolve = null;
      g.handshakeReject = null;
      try { g.socket.destroy(); } catch (_) {}
    });
  }
}

function rpc(method, params, timeout = 30000) {
  if (!gateway?.socket || (!gateway.authenticated && method !== "connect")) return Promise.reject(new Error("OpenClaw Gateway is not connected"));
  const id = `dacexy-${++seq}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out waiting for ${method}`)); }, timeout);
    pending.set(id, { resolve, reject, timer, method });
    try { gateway.socket.write(wsFrame(JSON.stringify({ type: "req", id, method, params }))); }
    catch (e) { clearTimeout(timer); pending.delete(id); reject(e); }
  });
}

function gatewayConnectSocket(url) {
  const parsed = new URL(url);
  const host = parsed.hostname || "127.0.0.1";
  const port = Number(parsed.port || GATEWAY_PORT);
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString("base64");
    const socket = net.connect({ host, port });
    socket.setNoDelay?.(true);
    const g = { socket, closed: false, reachable: true, authenticated: false, upgraded: false, rxBuffer: Buffer.alloc(0), httpBuffer: Buffer.alloc(0), startedAt: Date.now(), connectStarted: false, handshakeResolve: null, handshakeReject: null };
    gateway = g;
    let settled = false;
    const settleReject = (err) => { if (settled) return; settled = true; try { socket.destroy(); } catch (_) {} reject(err); };
    const settleResolve = (value) => { if (settled) return; settled = true; resolve(value); };
    g.handshakeResolve = settleResolve;
    g.handshakeReject = settleReject;
    const upgradeTimer = setTimeout(() => settleReject(new Error("OpenClaw Gateway WebSocket handshake timed out")), 10000);
    socket.once("connect", () => {
      const request = [
        `GET ${parsed.pathname || "/"}${parsed.search || ""} HTTP/1.1`,
        `Host: ${host}:${port}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${key}`,
        "Sec-WebSocket-Version: 13",
        "\r\n",
      ].join("\r\n");
      socket.write(request);
    });
    socket.on("data", (chunk) => {
      try {
        if (!g.upgraded) {
          g.httpBuffer = Buffer.concat([g.httpBuffer, chunk]);
          const marker = g.httpBuffer.indexOf("\r\n\r\n");
          if (marker < 0) return;
          const headerText = g.httpBuffer.slice(0, marker + 4).toString("utf8");
          if (!/^HTTP\/1\.[01] 101 /i.test(headerText)) throw new Error(`OpenClaw Gateway WebSocket upgrade failed: ${headerText.split("\r\n")[0] || "invalid response"}`);
          const acceptMatch = headerText.match(/(?:^|\r\n)Sec-WebSocket-Accept:\s*([^\r\n]+)/i);
          const expectedAccept = crypto.createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
          if (!acceptMatch || acceptMatch[1].trim() !== expectedAccept) throw new Error("OpenClaw Gateway WebSocket accept validation failed");
          clearTimeout(upgradeTimer);
          g.upgraded = true;
          g.rxBuffer = g.httpBuffer.slice(marker + 4);
          g.httpBuffer = Buffer.alloc(0);
          if (g.rxBuffer.length) g.rxBuffer = handleFrame(g.rxBuffer, (t) => handleGatewayText(g, t));
          return;
        }
        g.rxBuffer = Buffer.concat([g.rxBuffer, chunk]);
        g.rxBuffer = handleFrame(g.rxBuffer, (t) => handleGatewayText(g, t));
      } catch (err) {
        if (!settled) settleReject(err); else handleGatewaySocketClosed(g, String(err?.message || err));
        try { socket.destroy(); } catch (_) {}
      }
    });
    socket.once("error", (err) => {
      clearTimeout(upgradeTimer);
      if (!settled) settleReject(err); else handleGatewaySocketClosed(g, String(err?.message || err));
    });
    socket.once("close", () => {
      clearTimeout(upgradeTimer);
      g.closed = true;
      if (!settled) settleReject(new Error("OpenClaw Gateway WebSocket closed during handshake"));
      else handleGatewaySocketClosed(g, g.closeReason || "OpenClaw Gateway WebSocket closed");
    });
  });
}

function connectOpenClaw(url = GATEWAY_URL) {
  if (QA_MODE) url = GATEWAY_URL; // QA always uses the isolated QA gateway
  const parsed = new URL(url);
  if (parsed.protocol !== "ws:") throw new Error("DACEXY requires the local agent runtime ws:// endpoint");
  if (parsed.username || parsed.password) throw new Error("Gateway URL must not contain credentials");
  const host = (parsed.hostname || "127.0.0.1").toLowerCase().replace(/^\[|\]$/g, "");
  // The Gateway credential is read from the local OpenClaw profile. Never send
  // it to a user-supplied remote host (including DNS names resolving remotely).
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
    throw new Error("For security, DACEXY only connects to the local OpenClaw Gateway");
  }
  const port = Number(parsed.port || GATEWAY_PORT);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error("Invalid OpenClaw Gateway port");
  if (gatewayState.connected && gateway?.authenticated && !gateway?.closed) return Promise.resolve({ connected: true });
  if (connectWait) return connectWait;
  connectWait = (async () => {
    const started = Date.now();
    try {
      try { await waitForGatewayPort(host, port, 5000); }
      catch (_) {
        await startOpenClawGateway();
        // Cold gateway start (skill/plugin load) can exceed 30s; give it room
        // so a send during startup fails less often.
        await waitForGatewayPort(host, port, QA_MODE ? 120000 : 60000);
      }
      await gatewayConnectSocket(parsed.toString());
      return { connected: true };
    } catch (err) {
      setState(false, `Local agent runtime unavailable at ${host}:${port}: ${err.message}`);
      perfLog("gateway_connect_failed", { elapsedMs: Date.now() - started, error: String(err?.message || err) });
      throw err;
    } finally {
      connectWait = null;
    }
  })();
  return connectWait;
}

function isGatewayTransientError(err) {
  const msg = String(err?.message || err || "").toLowerCase();
  return /econnrefused|connection refused|gateway.*(closed|unavailable|disconnect)|websocket.*(closed|handshake)|socket.*(closed|hang up)|timed? ?out|etimedout|econnreset|eai_again/.test(msg);
}

async function fetchLastAssistantReply(sessionKey) {
  try {
    const history = await rpc("chat.history", { sessionKey, limit: 20, maxChars: 200000 }, 30000);
    const messages = Array.isArray(history) ? history : (history?.messages || history?.items || []);
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (String(m?.role || "").toLowerCase() !== "assistant") continue;
      const text = extractText(m?.content ?? m?.message ?? m);
      if (text.trim()) return text;
    }
  } catch (_) {}
  return "";
}

// Verified OpenClaw 2026.7.1-2 agent.wait semantics (dist/agent-*.js handler):
// - runIds live only in the gateway process's in-memory registries; a gateway
//   restart orphans every in-flight runId.
// - agent.wait on an unknown runId blocks for the full timeoutMs, then returns
//   {status:"timeout", timeoutPhase:"queue", providerStarted:false}.
// - A registered, still-running run times out with timeoutPhase
//   "gateway_draining" instead — so a short probe distinguishes dead runs
//   (~8s) from live ones without touching the 30-minute wait window.
// The probe returns early on terminal states, so it adds ~zero latency to
// normal tasks; it only short-circuits runs that would otherwise wedge.
const AGENT_WAIT_PROBE_MS = 8000;
const AGENT_WAIT_CONTINUE = Symbol("agent-wait-continue");

function isDeadRunWaitResult(result) {
  return String(result?.status || "").toLowerCase() === "timeout"
    && result?.timeoutPhase === "queue"
    && result?.providerStarted === false;
}

// Shared terminal-state handling for agent.wait results.
// Returns reply text, AGENT_WAIT_CONTINUE for a still-live timeout, or throws.
async function handleAgentWaitResult(result, runId, sessionKey, started, timeoutMs) {
  const status = String(result?.status || "").toLowerCase();
  if (status === "timeout") {
    if (Date.now() - started < timeoutMs + 15000) return AGENT_WAIT_CONTINUE;
    throw new Error("OpenClaw agent wait timed out");
  }
  if (status === "error" || status === "failed") throw new Error(extractText(result?.error) || "OpenClaw agent run failed");
  if (["aborted", "cancelled", "canceled"].includes(status)) throw new Error("Task stopped by user.");
  if (status !== "ok" && status !== "completed" && status !== "succeeded" && status !== "pending") {
    // Unknown terminal-ish status: treat conservatively as still running only
    // for "pending"; anything else unrecognized is a failure, not success.
    if (status !== "pending") throw new Error(`OpenClaw agent run ended with unrecognized status: ${status || "none"}`);
    return AGENT_WAIT_CONTINUE;
  }
  if (status === "pending") return AGENT_WAIT_CONTINUE;
  // agent.wait only returns lifecycle metadata (status/stopReason/error);
  // the terminal assistant text lives in the session transcript. Recover it
  // via chat.history so a completed run is never reported as false success.
  let reply = extractText(result?.terminalReply ?? result?.reply ?? result?.result?.terminalReply ?? result?.result);
  if (!reply.trim() && sessionKey) reply = await fetchLastAssistantReply(sessionKey);
  if (!reply.trim()) throw new Error("OpenClaw completed without a terminal result; DACEXY will not report a false success.");
  return reply;
}

// One liveness probe. Returns {kind:"done",reply} | {kind:"alive"}.
// Throws err.interrupted when the runId is confirmed dead with no verified
// terminal output. A first "dead" verdict is confirmed by a second probe so a
// registration race can never kill a live run.
async function probeAgentRun(runId, sessionKey, started, timeoutMs) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const probe = await rpc("agent.wait", { runId: String(runId), timeoutMs: AGENT_WAIT_PROBE_MS }, AGENT_WAIT_PROBE_MS + 20000);
    if (!isDeadRunWaitResult(probe)) {
      const st = String(probe?.status || "").toLowerCase();
      if (["ok", "completed", "succeeded", "error", "failed", "aborted", "cancelled", "canceled", "pending"].includes(st)) {
        const out = await handleAgentWaitResult({ ...probe, status: st === "completed" || st === "succeeded" ? "ok" : st }, runId, sessionKey, started, timeoutMs);
        if (out !== AGENT_WAIT_CONTINUE) return { kind: "done", reply: out };
      }
      return { kind: "alive" };
    }
    if (attempt === 0) await new Promise((r) => setTimeout(r, 1500));
  }
  // Confirmed dead: the run may have finished just before the gateway died.
  // Only declare interruption when no terminal assistant reply exists.
  const reply = sessionKey ? await fetchLastAssistantReply(sessionKey) : "";
  if (reply.trim()) return { kind: "done", reply };
  const err = new Error("OpenClaw runtime restarted while this task was running; the run was interrupted before producing a result. Please resend the task.");
  err.interrupted = true;
  throw err;
}

async function waitForAgentCompletion(runId, sessionKey = "") {
  const started = Date.now();
  const timeoutMs = 30 * 60 * 1000 + 10000;
  while (true) {
    try {
      const probe = await probeAgentRun(runId, sessionKey, started, timeoutMs);
      if (probe.kind === "done") return probe.reply;
      // Keep the transport request alive slightly longer than the Gateway's own
      // wait window. The old 30s default caused false timeouts/reconnect loops
      // while a legitimate long-running task was still executing.
      const result = await rpc("agent.wait", { runId: String(runId), timeoutMs }, timeoutMs + 60000);
      const out = await handleAgentWaitResult(result, runId, sessionKey, started, timeoutMs);
      if (out !== AGENT_WAIT_CONTINUE) return out;
      // Live-run timeout: loop re-probes (catches a mid-wait gateway restart
      // within ~8s instead of re-waiting a dead runId for 30 minutes).
    } catch (err) {
      if (err?.interrupted) throw err;
      if (!isGatewayTransientError(err)) throw err;
      // The run was already admitted. Never submit it again after a disconnect.
      await connectOpenClaw();
      perfLog("agent_wait_reconnected", { runId: String(runId) });
    }
  }
}

const { DEFAULT_THINKING_LEVEL, parseSuggestedThinking } = require("./thinking-level.cjs");

async function sendOpenClawViaGateway(prompt, sessionKey) {
  await connectOpenClaw();
  // Thinking level: default "low". If the configured model rejects it (e.g.
  // custom DeepSeek deepseek-chat only supports "off"), the runtime error is
  // parsed for the suggested value and the run is retried ONCE with it. Other
  // providers keep "low"; nothing is silently downgraded.
  let thinkingLevel = DEFAULT_THINKING_LEVEL;
  for (let thinkingAttempt = 0; thinkingAttempt < 2; thinkingAttempt += 1) {
    const idempotencyKey = crypto.randomUUID();
    const params = {
      agentId: "main",
      sessionKey,
      message: prompt,
      thinking: thinkingLevel,
      deliver: false,
      timeout: 1800,
      idempotencyKey,
    };

    // The agent RPC is side-effecting. A network timeout after dispatch is
    // ambiguous: the Gateway may already have admitted the run. Re-submit the
    // exact same request with the SAME idempotency key after reconnect so the
    // Gateway can reconcile the original run instead of DACEXY launching a
    // second real task through the CLI fallback.
    const runSubmitStartedAt = Date.now();
    let ack = null;
    let submissionError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        perfLog("agent_rpc_submit_start", { sessionKey, attempt: attempt + 1, thinking: thinkingLevel });
        ack = await rpc("agent", params, 120000);
        submissionError = null;
        break;
      } catch (err) {
        submissionError = err;
        if (!isGatewayTransientError(err) || attempt === 1) break;
        perfLog("agent_rpc_submit_reconnect", { sessionKey, attempt: attempt + 1 });
        await connectOpenClaw();
      }
    }
    if (!ack) throw submissionError || new Error("OpenClaw Gateway agent request failed");

    const runId = String(ack?.runId || ack?.run?.runId || "");
    if (!runId) throw new Error("OpenClaw Gateway accepted the agent task without returning a run id");
    perfLog("agent_rpc_accepted", { sessionKey, runId, status: ack?.status || "", thinking: thinkingLevel });
    activeGatewayRuns.set(sessionKey, { runId, startedAt: Date.now(), path: "gateway" });
    sendToRenderer("dacexy:agent-progress", { kind: "run-start", sessionKey, runId, stage: "Agent accepted task", current: "OpenClaw accepted the task and is executing it" });
    try {
      const reply = await waitForAgentCompletion(runId, sessionKey);
      sendToRenderer("dacexy:agent-progress", { kind: "run-complete", sessionKey, runId, stage: "Completed", current: "OpenClaw returned the final result" });
      return reply;
    } catch (err) {
      const suggested = parseSuggestedThinking(err);
      if (suggested && thinkingAttempt === 0) {
        perfLog("agent_thinking_level_fallback", { sessionKey, runId, from: thinkingLevel, to: suggested });
        thinkingLevel = suggested;
        continue;
      }
      try { err.runId = runId; err.accepted = true; } catch (_) {}
      sendToRenderer("dacexy:agent-progress", { kind: "run-error", sessionKey, runId, stage: "Needs attention", current: safeText(err?.message || "Agent run failed", 500) });
      throw err;
    } finally {
      const current = activeGatewayRuns.get(sessionKey);
      if (current?.runId === runId) activeGatewayRuns.delete(sessionKey);
      // The run is over (completed, failed, or aborted). Any exec approval it
      // spawned is now orphaned: retire the task grant and pending approvals
      // so a late decision cannot execute.
      revokeTaskGrant(sessionKey, "run-ended").catch(() => {});
      retireOrphanedExecApprovals(sessionKey, runSubmitStartedAt).catch(() => {});
    }
  }
  throw new Error("OpenClaw Gateway agent request failed");
}

function quoteCmdArg(arg) {
  const s = String(arg ?? "");
  if (!/[\s"&|<>^()]/.test(s)) return s;
  return '"' + s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1') + '"';
}

function findOpenClawEntry() {
  const candidates = [
    process.env.OPENCLAW_CLI,
    path.join(process.env.LOCALAPPDATA || "", "DACEXY", "npm-global", "node_modules", "openclaw", "openclaw.mjs"),
    path.join(process.env.APPDATA || "", "npm", "node_modules", "openclaw", "openclaw.mjs"),
    path.join(os.homedir(), "AppData", "Roaming", "npm", "node_modules", "openclaw", "openclaw.mjs"),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function findSystemNode() {
  const candidates = [
    process.env.DACEXY_NODE,
    process.env.NODE_EXE,
    path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe"),
    path.join(process.env.ProgramW6432 || "", "nodejs", "node.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "nodejs", "node.exe"),
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch (_) {}
  }
  return null;
}

function runOpenClawCli(args, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const entry = findOpenClawEntry();
    if (!entry) return reject(new Error("Agent runtime entrypoint not found."));

    // Always invoke OpenClaw with a real, supported system Node runtime.
    // DACEXY/Electron may be launched with an older Node on PATH; OpenClaw
    // requires Node >=22.22.3 <23, >=24.15.0 <25, or >=25.9.0.
    const nodeExe = findSystemNode();
    if (!nodeExe) return reject(new Error("Compatible system Node.js executable not found. Expected C:\\Program Files\\nodejs\\node.exe."));
    // Never build a cmd.exe command string. Each DACEXY message remains one
    // argv element, preventing Windows argument splitting.
    const child = execFile(nodeExe, [entry, ...args.map((v) => String(v))], {
      windowsHide: true,
      timeout,
      maxBuffer: 16 * 1024 * 1024,
      env: QA_MODE ? {
        ...process.env,
        OPENCLAW_STATE_DIR,
        OPENCLAW_CONFIG_PATH: openClawConfigPath,
      } : process.env,
    }, (error, stdout, stderr) => {
      const out = String(stdout || "").trim();
      const err = String(stderr || "").trim();
      if (error) {
        // OpenClaw re-execs itself with --stack-size=8192; execFile's timeout
        // kills only the wrapper, leaving the real worker orphaned forever.
        // Kill the whole tree on timeout/kill so hung commands (e.g. `tasks
        // list`) cannot accumulate.
        if (child.killed || error.killed || error.signal) {
          try { execFile("taskkill.exe", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 10000 }, () => {}); } catch (_) {}
        }
        return reject(new Error(err || out || error.message || `Agent runtime command failed: ${args.join(" ")}`));
      }
      resolve(out);
    });
  });
}

const activeAgentRuns = new Map();

async function sendOpenClaw(text, requestedSessionKey = "") {
  const prompt = String(text || "").trim();
  if (!prompt) throw new Error("Agent task is empty");
  const sessionKey = String(requestedSessionKey || "agent:main:dacexy-default");
  lastTaskPromptBySession.set(sessionKey, String(text || "").slice(0, 500));
  const previous = activeAgentRuns.get(sessionKey) || Promise.resolve();
  const run = previous.then(async () => {
    foregroundAgentRuns += 1;
    const startedAt = Date.now();
    activeGatewayRuns.set(sessionKey, { runId: null, startedAt, path: "pending" });
    sendToRenderer("dacexy:agent-progress", { kind: "run-start", sessionKey, stage: "Starting", current: "Connecting to the local OpenClaw runtime" });
    perfLog("task_start", { sessionKey });
    try {
      if (!isFastPathDisabled()) {
        try {
          const result = await sendOpenClawViaGateway(prompt, sessionKey);
          if (!String(result || "").trim()) throw new Error("The OpenClaw Gateway returned no terminal result");
          perfLog("task_complete", { sessionKey, path: "gateway-agent-rpc", totalMs: Date.now() - startedAt });
          return result;
        } catch (fastErr) {
          perfLog("gateway_agent_path_failed", { sessionKey, error: String(fastErr?.message || fastErr) });
          const msg = String(fastErr?.message || fastErr || "").toLowerCase();
          if (/unknown method|invalid.?request|unsupported|not.?implemented|unauthorized|forbidden|missing scope/.test(msg)) {
            disableGatewayFastPath(fastErr);
          } else if (fastErr?.accepted || fastErr?.runId) {
            // An admitted run is never safely replayed by the compatibility CLI.
            throw fastErr;
          }
        }
      }

      const buildCliArgs = (thinking) => ["agent", "--agent", "main", "--session-key", sessionKey, "--thinking", thinking, "--message", prompt, "--timeout", "1800"];
      let cliThinking = DEFAULT_THINKING_LEVEL;
      let cliArgs = buildCliArgs(cliThinking);
      const runCliWithThinkingFallback = async () => {
        try {
          return await runOpenClawCli(cliArgs, 30 * 60 * 1000 + 30000);
        } catch (firstErr) {
          const suggested = parseSuggestedThinking(firstErr);
          if (!suggested || suggested === cliThinking) throw firstErr;
          perfLog("cli_thinking_level_fallback", { sessionKey, from: cliThinking, to: suggested });
          cliThinking = suggested;
          cliArgs = buildCliArgs(cliThinking);
          return runOpenClawCli(cliArgs, 30 * 60 * 1000 + 30000);
        }
      };
      try {
        const result = await runCliWithThinkingFallback();
        if (!result.trim()) throw new Error("The agent returned no terminal result; DACEXY will not report a false success.");
        perfLog("task_complete", { sessionKey, path: "cli_fallback", totalMs: Date.now() - startedAt });
        return result;
      } catch (cliErr) {
        // Only retry a CLI launch when the first process failed before a
        // Gateway dispatch could plausibly occur. Never duplicate side effects.
        const message = String(cliErr?.message || cliErr).toLowerCase();
        if (!/econnrefused|connection refused/.test(message)) throw cliErr;
        gateway = null;
        gatewayState = { connected: false, error: "" };
        try { await connectOpenClaw(); } catch (_) {}
        const result = await runCliWithThinkingFallback();
        if (!result.trim()) throw new Error("The agent returned no terminal result; DACEXY will not report a false success.");
        perfLog("task_complete", { sessionKey, path: "cli_fallback_retry", totalMs: Date.now() - startedAt });
        return result;
      }
    } finally {
      const current = activeGatewayRuns.get(sessionKey);
      if (current && current.runId == null) activeGatewayRuns.delete(sessionKey);
      foregroundAgentRuns = Math.max(0, foregroundAgentRuns - 1);
    }
  });
  const tracked = run.catch(() => {});
  activeAgentRuns.set(sessionKey, tracked);
  tracked.finally(() => {
    if (activeAgentRuns.get(sessionKey) === tracked) activeAgentRuns.delete(sessionKey);
    revokeTaskGrant(sessionKey, "run-ended").catch(() => {});
  }).catch(() => {});
  return run;
}

function runPowerShell(command) {
  return new Promise((resolve, reject) => {
    if (process.env.DACEXY_DEV_AGENT !== '1') return reject(new Error('Developer shell is disabled'));
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], { windowsHide: true, timeout: 120000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => resolve({ ok: !error, code: error?.code ?? 0, stdout, stderr }));
  });
}

const dacexyStateDir = path.join(app.getPath("userData"), "state");
const permissionsFile = path.join(dacexyStateDir, "permissions.json");
function readJsonFile(file, fallback) { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return fallback; } }
function writeJsonFile(file, value) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 }); }
function getPermissions() { const v = readJsonFile(permissionsFile, { grants: {} }); return v && v.grants ? v : { grants: {} }; }
function grantPermission(scope) { const v = getPermissions(); v.grants[String(scope)] = { grantedAt: new Date().toISOString() }; writeJsonFile(permissionsFile, v); return v; }
function revokePermission(scope) { const v = getPermissions(); delete v.grants[String(scope)]; writeJsonFile(permissionsFile, v); return v; }
let schedulerCommand = null;
const schedulerCommandFile = path.join(dacexyStateDir, "scheduler-command.json");

function isUnknownSchedulerCommandError(err) {
  const msg = String(err?.message || err || "").toLowerCase();
  return /unknown command|unknown option|invalid choice|no built-in command|does not own|command .* not found/.test(msg);
}

function readCachedSchedulerCommand() {
  try {
    const v = JSON.parse(fs.readFileSync(schedulerCommandFile, "utf8"));
    return v === "automations" || v === "cron" ? v : null;
  } catch (_) { return null; }
}

async function resolveSchedulerCommand() {
  if (schedulerCommand) return schedulerCommand;
  const cached = readCachedSchedulerCommand();
  if (cached) { schedulerCommand = cached; return schedulerCommand; }
  // The OpenClaw CLI takes ~60-90s to cold-start, so a 15s probe always
  // timed out and broke every automation call. Probe both candidates in
  // parallel with a realistic timeout, then persist the winner.
  const probe = (cmd) => runOpenClawCli([cmd, "--help"], 180000).then(() => cmd).catch(() => null);
  const [auto, cron] = await Promise.all([probe("automations"), probe("cron")]);
  const winner = auto || cron;
  if (!winner) throw new Error("OpenClaw scheduler CLI not found (tried 'automations' and 'cron').");
  schedulerCommand = winner;
  try { writeJsonFile(schedulerCommandFile, winner); } catch (_) {}
  return schedulerCommand;
}

async function runSchedulerCli(args, timeout = 180000) {
  const command = await resolveSchedulerCommand();
  return runOpenClawCli([command, ...args], timeout);
}

function schedulerCreateArgs(command, { cron, at, prompt, name, timezone, agent = "main" }) {
  const schedule = at || cron;
  if (!schedule) throw new Error("Automation requires a schedule.");
  // Both modern `automations create` and the legacy `cron add` surface the
  // same Gateway scheduler. Keep the execution payload inside OpenClaw.
  const args = ["create", schedule, prompt, "--name", name, "--agent", agent, "--session", "isolated", "--no-deliver", "--json"];
  if (timezone && cron) args.push("--tz", timezone);
  if (at && command === "cron") {
    // Older OpenClaw releases use the flag form for one-shot jobs.
    return ["add", "--at", at, "--message", prompt, "--name", name, "--agent", agent, "--session", "isolated", "--json"];
  }
  if (command === "cron") {
    return ["add", cron ? "--cron" : "--at", schedule, "--message", prompt, "--name", name, "--agent", agent, "--session", "isolated", ...(timezone && cron ? ["--tz", timezone] : []), "--json"];
  }
  return args;
}

async function listAutomations() {
  const out = await runSchedulerCli(["list", "--all", "--json"]);
  try { return JSON.parse(out); } catch (_) { throw new Error(`Invalid automation JSON: ${out.slice(0, 500)}`); }
}

async function createAutomation({ cron, at, prompt, name, timezone, agent = "main", conversationId = "" }) {
  if ((!cron && !at) || !prompt || !name) throw new Error("Automation requires a schedule, task, and name.");
  const command = await resolveSchedulerCommand();
  const out = await runOpenClawCli([command, ...schedulerCreateArgs(command, { cron, at, prompt, name, timezone, agent })], 180000);
  let created;
  try { created = JSON.parse(out); } catch (_) { throw new Error(`Invalid automation JSON: ${out.slice(0, 500)}`); }
  const jobId = String(created?.id || created?.jobId || created?.job?.id || created?.job?.jobId || "");
  if (!jobId) throw new Error("Automation created without a job id; DACEXY cannot track its result safely.");
  const map = loadAutomationMap();
  map[jobId] = { conversationId: String(conversationId || ""), name, createdAt: Date.now() };
  saveAutomationMap(map);
  startAutomationPoller();
  return created;
}

async function editAutomation({ id, cron, at, prompt, name, timezone, agent = "main" }) {
  if (!id || (!cron && !at) || !prompt || !name) throw new Error("Automation edit requires id, schedule, task, and name.");
  const command = await resolveSchedulerCommand();
  const args = ["edit", String(id)];
  if (at) args.push("--at", at);
  else args.push("--cron", cron);
  args.push("--message", prompt, "--name", name, "--agent", agent, "--session", "isolated", "--no-deliver", "--json");
  if (timezone && cron) args.push("--tz", timezone);
  const out = await runOpenClawCli([command, ...args], 180000);
  try { return JSON.parse(out); } catch (_) { throw new Error(`Invalid automation JSON: ${out.slice(0, 500)}`); }
}

function automationMutationArgs(action, id) {
  const normalized = action === "delete" ? "remove" : action;
  return [normalized, String(id || ""), "--json"];
}

ipcMain.handle("dacexy:backend-config", () => readBackendConfig());
ipcMain.handle("dacexy:setup-status", () => {
  const stored = readStoredProviderKey();
  const fromConfig = readOpenClawProviderKey();
  const key = stored || fromConfig;
  const configured = QA_FORCE_ONBOARDING ? !!stored : !!key;
  return {
    configured,
    forceOnboarding: QA_FORCE_ONBOARDING,
    qaMode: QA_MODE,
    maskedKey: maskProviderKey(key),
    storage: stored ? "windows-dpapi" : fromConfig ? "openclaw-config" : "none",
    gatewayConnected: !!gateway?.authenticated,
  };
});
ipcMain.handle("dacexy:setup-validate-key", async (_e, key) => validateDeepSeekKey(key));
ipcMain.handle("dacexy:hosted-ai-enable", async (_e, payload) => enableHostedAi(payload?.backendUrl, payload?.accessToken));
ipcMain.handle("dacexy:hosted-ai-disable", async () => disableHostedAi());
ipcMain.handle("dacexy:hosted-ai-status", () => hostedAiStatus());ipcMain.handle("dacexy:setup-save-key", async (_e, key) => {
  let k = String(key || "").trim();
  // QA-only sentinel: re-save the key already present in openclaw.json so the
  // save/restart path can be tested without exposing the real key in tests.
  if (QA_MODE && k === "__reuse_config__") k = readOpenClawProviderKey();
  if (!k || k.length > 512 || /\s/.test(k)) return { ok: false, error: "Enter a valid DeepSeek API key." };
  const check = await validateDeepSeekKey(k);
  if (!check.ok) return { ok: false, error: check.error };
  const written = writeProviderKeyToOpenClaw(k);
  if (!written.ok) return { ok: false, error: written.error };
  const encrypted = storeProviderKey(k);
  const restart = await restartGatewayForProviderKey();
  return { ok: true, maskedKey: maskProviderKey(k), storage: encrypted ? "windows-dpapi" : "openclaw-config", gatewayRestarted: restart.restarted };
});
ipcMain.handle("dacexy:openclaw-connect", (_e, url) => connectOpenClaw(String(url || GATEWAY_URL)));
ipcMain.handle("dacexy:openclaw-disconnect", () => { closeGateway(); return { connected: false }; });
ipcMain.handle("dacexy:openclaw-status", () => gatewayState);
ipcMain.handle("dacexy:openclaw-send", (_e, text, sessionKey) => sendOpenClaw(String(text || ""), String(sessionKey || "")));
ipcMain.handle("dacexy:openclaw-cancel", async (_e, sessionKey) => {
  const key = String(sessionKey || "").trim();
  if (!key || key.length > 256) throw new Error("A valid active task session is required.");
  const active = activeGatewayRuns.get(key);
  if (!gateway?.authenticated) throw new Error("The local OpenClaw Gateway is not connected; cancellation was not confirmed.");
  const params = { sessionKey: key, ...(active?.runId ? { runId: active.runId } : {}) };
  const result = await rpc("chat.abort", params, 15000);
  const returned = Array.isArray(result?.runIds) ? result.runIds.map(String) : [];
  const confirmed = (active?.runId && (returned.includes(active.runId) || String(result?.abortedRunId || "") === active.runId)) || returned.length > 0 || result?.aborted === true || result?.status === "aborted";
  if (!confirmed) return { cancelled: false, status: String(result?.status || "no-active-run"), runIds: returned };
  await revokeTaskGrant(key, "task-cancelled").catch(() => {});
  sendToRenderer("dacexy:agent-progress", { kind: "run-aborted", sessionKey: key, runId: active?.runId || result?.abortedRunId || "", stage: "Stopped", current: "The Gateway confirmed that the active run was stopped" });
  return { cancelled: true, status: "aborted", runIds: returned };
});
ipcMain.handle("dacexy:exec-approval-resolve", async (_e, id, decision) => {
  const approvalId = String(id || "").trim();
  const allowed = new Set(["allow-once", "deny"]);
  if (!approvalId || approvalId.length > 256 || !allowed.has(String(decision))) throw new Error("Invalid execution approval decision.");
  if (!pendingExecApprovals.has(approvalId)) throw new Error("This execution approval is no longer pending.");
  if (!gateway?.authenticated) throw new Error("The local Gateway is disconnected; approval was not submitted.");
  const result = await rpc("exec.approval.resolve", { id: approvalId, decision: String(decision) }, 30000);
  const approvalItem = pendingExecApprovals.get(approvalId);
  const grantSession = approvalItem?.sessionKey || "";
  pendingExecApprovals.delete(approvalId);
  sendToRenderer("dacexy:exec-approval-resolved", { id: approvalId, decision: String(decision) });
  if (String(decision) === "allow-once" && grantSession) {
    activateTaskGrant(grantSession, approvalId, approvalItem?.command);
  } else if (String(decision) === "deny" && grantSession) {
    await revokeTaskGrant(grantSession, "task-rejected");
  }
  return { resolved: true, result };
});
ipcMain.handle("dacexy:permissions-get", () => getPermissions());
ipcMain.handle("dacexy:permissions-grant", (_e, scope) => grantPermission(String(scope || "")));
ipcMain.handle("dacexy:permissions-revoke", (_e, scope) => revokePermission(String(scope || "")));
ipcMain.handle("dacexy:automations-list", () => listAutomations());
ipcMain.handle("dacexy:automations-create", (_e, spec) => createAutomation(spec || {}));
ipcMain.handle("dacexy:automations-delete", (_e, id) => runSchedulerCli(automationMutationArgs("delete", id)));
ipcMain.handle("dacexy:automations-run", async (_e, id) => {
  const result = await runSchedulerCli(["run", String(id || ""), "--wait", "--wait-timeout", "10m", "--json"], 10 * 60 * 1000 + 30000);
  pollAutomationResults().catch(() => {});
  return result;
});
ipcMain.handle("dacexy:automations-enable", (_e, id) => runSchedulerCli(automationMutationArgs("enable", id)));
ipcMain.handle("dacexy:automations-disable", (_e, id) => runSchedulerCli(automationMutationArgs("disable", id)));
ipcMain.handle("dacexy:automations-edit", (_e, spec) => editAutomation(spec || {}));
ipcMain.handle("dacexy:tasks-list", async () => { const out = await runOpenClawCli(["tasks", "list", "--json"], 180000); return JSON.parse(out); });
ipcMain.handle("dacexy:tasks-cancel", async (_e, lookup) => runOpenClawCli(["tasks", "cancel", String(lookup || "")], 180000));
ipcMain.handle("dacexy:flows-list", async () => { const out = await runOpenClawCli(["tasks", "flow", "list", "--json"], 180000); return JSON.parse(out); });
ipcMain.handle("dacexy:flows-cancel", async (_e, lookup) => runOpenClawCli(["tasks", "flow", "cancel", String(lookup || "")], 180000));

// ---- Integrations: plugin/channel status + channel credential setup ----
// OpenClaw CLI calls are slow (60s-4min cold start), so status is cached to
// disk and refreshed in the background. The renderer always reads the cache.
const integrationsStatusFile = path.join(app.getPath("userData"), "integrations-status.json");
let integrationsRefreshBusy = false;

function readIntegrationsStatus() {
  try { return JSON.parse(fs.readFileSync(integrationsStatusFile, "utf8")); }
  catch (_) { return { plugins: [], channels: [], refreshedAt: null, refreshing: false }; }
}

function parseChannelsList(text) {
  const channels = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = line.match(/^\s*-\s+([A-Za-z ]+?):\s+(.*)$/);
    if (!m) continue;
    const name = m[1].trim();
    const rest = m[2].trim();
    const installed = /installed/i.test(rest);
    const configured = /configured/i.test(rest) && !/not configured/i.test(rest);
    const disabled = /disabled/i.test(rest);
    channels.push({ name, installed, configured, disabled, raw: rest });
  }
  return channels;
}

async function refreshIntegrationsStatus() {
  if (integrationsRefreshBusy) return;
  integrationsRefreshBusy = true;
  try {
    const [pluginsOut, channelsOut] = await Promise.allSettled([
      runOpenClawCli(["plugins", "list", "--json"], 240000),
      runOpenClawCli(["channels", "list", "--all"], 300000),
    ]);
    let plugins = [];
    if (pluginsOut.status === "fulfilled") {
      try {
        const parsed = JSON.parse(pluginsOut.value);
        plugins = (parsed?.plugins || []).map((p) => ({
          id: p.id, name: p.name || p.id, description: String(p.description || "").slice(0, 300),
          status: p.status || "unknown", origin: p.origin || "",
          channels: p.channelIds || [], tools: (p.contracts?.tools || []).length,
          providers: (p.providerIds || []).length,
        }));
      } catch (_) {}
    }
    const channels = channelsOut.status === "fulfilled" ? parseChannelsList(channelsOut.value) : readIntegrationsStatus().channels;
    const status = { plugins, channels, refreshedAt: new Date().toISOString(), refreshing: false,
      pluginsError: pluginsOut.status === "rejected" ? String(pluginsOut.reason?.message || "").slice(0, 200) : null,
      channelsError: channelsOut.status === "rejected" ? String(channelsOut.reason?.message || "").slice(0, 200) : null };
    try { fs.writeFileSync(integrationsStatusFile, JSON.stringify(status, null, 1)); } catch (_) {}
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send("dacexy:integrations-status", status);
  } finally {
    integrationsRefreshBusy = false;
  }
}

ipcMain.handle("dacexy:integrations-status", () => readIntegrationsStatus());
ipcMain.handle("dacexy:integrations-refresh", async () => {
  refreshIntegrationsStatus().catch(() => {});
  return { refreshing: true };
});

// Channel credential setup. The token is passed via the child process
// environment (--use-env), never as a CLI argument, so it does not appear in
// process command lines or logs.
const CHANNEL_ENV_VARS = { telegram: "TELEGRAM_BOT_TOKEN" };
ipcMain.handle("dacexy:channel-setup", async (_e, payload) => {
  const channel = String(payload?.channel || "").toLowerCase();
  const token = String(payload?.token || "").trim();
  if (!CHANNEL_ENV_VARS[channel]) return { ok: false, error: `Unsupported channel: ${channel}` };
  if (token.length < 8 || token.length > 500) return { ok: false, error: "Token format looks invalid" };
  const envVar = CHANNEL_ENV_VARS[channel];
  const nodeExe = findSystemNode();
  const entry = findOpenClawEntry();
  if (!nodeExe || !entry) return { ok: false, error: "Agent runtime not found" };
  return await new Promise((resolve) => {
    execFile(nodeExe, [entry, "channels", "add", "--channel", channel, "--use-env"], {
      windowsHide: true, timeout: 180000, maxBuffer: 4 * 1024 * 1024,
      env: QA_MODE ? { ...process.env, OPENCLAW_STATE_DIR, OPENCLAW_CONFIG_PATH: openClawConfigPath, [envVar]: token }
                   : { ...process.env, [envVar]: token },
    }, (error, stdout, stderr) => {
      const out = `${stdout || ""}\n${stderr || ""}`;
      if (error) return resolve({ ok: false, error: String(stderr || stdout || error.message).replace(new RegExp(token, "g"), "***").slice(0, 400) });
      resolve({ ok: true, message: "Channel configured. Restart may be required for the connection to activate." });
    });
  });
});

ipcMain.handle("dacexy:dev-powershell", (_e, command) => runPowerShell(String(command || "")));

function createWindow() {
  const win = new BrowserWindow({ width: 1280, height: 820, minWidth: 900, minHeight: 620, backgroundColor: "#fbfbfd", title: "DACEXY AI", autoHideMenuBar: true, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(__dirname, "preload.cjs") } });
  win.once("ready-to-show", () => { try { win.maximize(); } catch (_) {} win.show(); });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("console-message", (_event, level, message, line, sourceId) => {
    if (level >= 2) console.error(`[DACEXY renderer] ${message} (${sourceId}:${line})`);
  });
  win.webContents.on("did-fail-load", (_event, code, description, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    console.error(`[DACEXY renderer load failed] ${code} ${description} ${validatedURL}`);
    const html = `<!doctype html><html><body style="font-family:system-ui;padding:32px;background:#fbfbfd;color:#172033"><h1>DACEXY AI could not load</h1><p>Renderer load failed.</p><pre>${String(code)} ${String(description)}\n${String(validatedURL)}</pre><p>Close this window and run START-DACEXY-FIXED.ps1 again. The launcher will rebuild the renderer.</p></body></html>`;
    win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  });
  win.loadFile(path.join(__dirname, "..", "dist", "index.html")).catch((err) => {
    console.error("DACEXY loadFile failed", err);
  });
}
ipcMain.handle("dacexy:automations-results", () => loadAutomationResults());

app.whenReady().then(() => {
  createWindow();
  // OpenClaw remains the sole automation scheduler/executor. DACEXY only
  // reads durable run history so completed automation results can appear in
  // the originating DACEXY conversation.
  startAutomationPoller();
  startQaGatewaySupervisor();
  // Self-heal the local execution runtime automatically. This is intentionally
  // best-effort: the UI must still open if Gateway is temporarily starting.
  connectOpenClaw(GATEWAY_URL).catch((err) => {
    console.error("[DACEXY] initial OpenClaw connection failed:", err.message);
  });
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on("window-all-closed", () => { if (qaGatewaySupervisorTimer) { clearInterval(qaGatewaySupervisorTimer); qaGatewaySupervisorTimer = null; } stopAutomationPoller(); closeGateway(); if (process.platform !== "darwin") app.quit(); });
