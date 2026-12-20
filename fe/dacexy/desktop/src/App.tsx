import { useEffect, useMemo, useRef, useState } from "react";
import markUrl from "./assets/dacexy-mark.png";
import {
  IconArrowUp,
  IconBell,
  IconBolt,
  IconBranch,
  IconBroom,
  IconChart,
  IconChat,
  IconCheck,
  IconChevron,
  IconClock,
  IconCode,
  IconDownload,
  IconFolder,
  IconGear,
  IconGrid,
  IconHelp,
  IconInfo,
  IconMail,
  IconMic,
  IconPlug,
  IconPlus,
  IconSearch,
  IconShield,
  IconSidebar,
  IconSpark,
} from "./components/icons";
import {
  AGENT_MODELS,
  APP_VERSION,
  DEFAULT_SETTINGS,
  createConversation,
  createMessage,
  connectAgent,
  getStatus,
  sendMessage,
  type AgentSettings,
  type Conversation,
} from "./services/agent";
import { initials, restore, signIn, signOut, type Account } from "./services/auth";

type View = "chat" | "automations" | "integrations" | "settings" | "about";

const runtime = (window as unknown as { dacexy?: Record<string, string> }).dacexy;
const QA_MODE = (window as any).dacexy?.qaMode === true;
const QA_ACCOUNT: Account = { name: "QA Tester", email: "qa@localhost", plan: "LOCAL QA", token: "qa-local" };

const QUICK = [
  { icon: IconFolder, label: "Organise and\nsummarise files" },
  { icon: IconMail, label: "Draft a reply\nto an email" },
  { icon: IconChart, label: "Research and\nbuild a report" },
  { icon: IconBroom, label: "Automate a\ndesktop routine" },
] as const;

const AGENT_FEATURES = [
  {
    icon: IconBolt,
    title: "Desktop automation",
    body: "Opens apps, moves files and completes multi-step routines while you watch the activity trail.",
  },
  {
    icon: IconCode,
    title: "Tooling & plugins",
    body: "Browser, terminal, files, mail and data tools exposed through OpenClaw capabilities and configured policies.",
  },
  {
    icon: IconShield,
    title: "Local-first security",
    body: "Runs on your machine. OpenClaw host-command approvals can require a one-time review; other tools follow their own configured policies.",
  },
  {
    icon: IconClock,
    title: "Scheduled runs",
    body: "Give the agent recurring work and it reports results back into your workspace threads.",
  },
] as const;

const INSTALL_STEPS = [
  "Downloading DACEXY Agent runtime",
  "Verifying package signature",
  "Installing agent service",
  "Registering desktop permissions",
  "Finishing up",
] as const;

function clock(ts: number) {
  return new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function displayMessageContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  if (Array.isArray(value)) return value.map(displayMessageContent).filter(Boolean).join("\n");
  if (typeof value === "object") {
    const v = value as Record<string, unknown>;
    for (const key of ["text", "content", "message", "summary", "output", "result", "error"]) {
      if (v[key] != null) {
        const rendered = displayMessageContent(v[key]);
        if (rendered) return rendered;
      }
    }
    try { return JSON.stringify(value, null, 2); } catch { return String(value); }
  }
  return String(value);
}

function Mark({ size = 30, halo = false }: { size?: number; halo?: boolean }) {
  return (
    <span className="mark" style={{ width: size, height: size }}>
      {halo && <span className="halo" aria-hidden="true" />}
      <img src={markUrl} alt="DACEXY" />
    </span>
  );
}

function Backdrop() {
  return (
    <div className="backdrop" aria-hidden="true">
      <div className="aurora" />
      <div className="aurora two" />
      <div className="grid-backdrop" />
    </div>
  );
}

function formatTime(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

function Login({ onDone }: { onDone: (a: Account) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      onDone(await signIn(email, password));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign in failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <form className="auth-card" onSubmit={submit}>
        <div className="auth-head">
          <Mark size={54} halo />
          <h1>
            Sign in to <span className="text-cinematic">DACEXY AI</span>
          </h1>
          <p>Your autonomous AI employee, on the desktop.</p>
        </div>

        <label className="field">
          Work email
          <input
            type="email"
            autoFocus
            placeholder="you@company.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <label className="field">
          Password
          <input
            type="password"
            placeholder="••••••••"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>

        {error && <p className="error">{error}</p>}

        <button className="btn-primary flow-gradient sheen" disabled={busy} type="submit">
          {busy ? "Signing in…" : "Sign in"}
        </button>
        <p className="auth-foot">
          Local workspace session · identity provider connects with the agent backend
        </p>
      </form>
    </div>
  );
}

/* ---------------- Agent hub / installer ---------------- */

function OnboardingWizard({ onDone, onSkip }: { onDone: () => void; onSkip: () => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState<"" | "validate" | "save">("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const api = (window as any).dacexy;

  async function validate() {
    if (!key.trim() || busy) return;
    setBusy("validate"); setMessage(null);
    try {
      const r = await api?.setup?.validateKey?.(key.trim());
      setMessage(r?.ok ? { ok: true, text: "DeepSeek accepted this key. You can save it now." } : { ok: false, text: r?.error || "Validation failed." });
    } catch { setMessage({ ok: false, text: "Validation failed. Try again." }); }
    setBusy("");
  }

  async function save() {
    if (!key.trim() || busy) return;
    setBusy("save"); setMessage(null);
    try {
      const r = await api?.setup?.saveKey?.(key.trim());
      if (r?.ok) { setMessage({ ok: true, text: "API key saved securely. Restarting the agent runtime…" }); setTimeout(onDone, 1200); return; }
      setMessage({ ok: false, text: r?.error || "Could not save the API key." });
    } catch { setMessage({ ok: false, text: "Could not save the API key." }); }
    setBusy("");
  }

  return (
    <div className="hub" style={{ minHeight: "100vh", display: "grid", placeItems: "center", position: "relative" }}>
      {QA_MODE && <div className="qa-banner" style={{ position: "absolute", top: 12, right: 12 }}>LOCAL TEST MODE — LOGIN DISABLED</div>}
      <section className="card" style={{ maxWidth: 520, width: "100%" }}>
        <span className="tagline"><IconSpark /> Welcome to DACEXY AI</span>
        <h2>Connect your AI provider</h2>
        <p className="hint">
          DACEXY runs on DeepSeek. Paste your DeepSeek API key from{" "}
          <a href="https://platform.deepseek.com/api_keys" target="_blank" rel="noreferrer">platform.deepseek.com</a>.
          It is validated against DeepSeek, stored encrypted with Windows DPAPI, and never shown again.
        </p>
        <label>
          DeepSeek API key
          <input type="password" autoComplete="off" spellCheck={false} placeholder="sk-…" value={key} onChange={(e) => { setKey(e.target.value); setMessage(null); }} />
        </label>
        {message && <p className="hint" style={{ color: message.ok ? "#3fb950" : "#f85149" }}>{message.text}</p>}
        <div className="hub-actions">
          <button className="btn-outline" disabled={!!busy} onClick={validate}>{busy === "validate" ? "Testing…" : "Test connection"}</button>
          <button className="btn-primary flow-gradient" disabled={!!busy || !key.trim()} onClick={save}>{busy === "save" ? "Saving…" : "Save & continue"}</button>
        </div>
        <p className="hint"><button className="btn-outline" style={{ marginTop: 8 }} onClick={onSkip}>Set up later</button></p>
      </section>
    </div>
  );
}

function ProviderSettingsCard() {
  const [status, setStatus] = useState<any>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const api = (window as any).dacexy;
  useEffect(() => { api?.setup?.status?.().then(setStatus).catch(() => {}); }, []);
  async function save() {
    if (!key.trim() || busy) return;
    setBusy(true); setMessage(null);
    try {
      const r = await api?.setup?.saveKey?.(key.trim());
      if (r?.ok) { setMessage({ ok: true, text: `Key updated (${r.maskedKey}). Agent runtime restarted.` }); setKey(""); api?.setup?.status?.().then(setStatus).catch(() => {}); }
      else setMessage({ ok: false, text: r?.error || "Could not update the API key." });
    } catch { setMessage({ ok: false, text: "Could not update the API key." }); }
    setBusy(false);
  }
  return (
    <section className="card">
      <h2>AI Provider</h2>
      <p className="hint">
        {status?.configured
          ? <>DeepSeek key configured: <b>{status.maskedKey}</b> · stored via {status.storage === "windows-dpapi" ? "Windows DPAPI" : "OpenClaw config"}</>
          : "No DeepSeek API key configured. AI features will not work until a key is added."}
      </p>
      <label>
        Update DeepSeek API key
        <input type="password" autoComplete="off" spellCheck={false} placeholder="sk-… (leave blank to keep current)" value={key} onChange={(e) => { setKey(e.target.value); setMessage(null); }} />
      </label>
      {message && <p className="hint" style={{ color: message.ok ? "#3fb950" : "#f85149" }}>{message.text}</p>}
      <button className="btn-primary flow-gradient" disabled={busy || !key.trim()} onClick={save}>{busy ? "Validating & saving…" : "Update key"}</button>
      <HostedAiRow />
    </section>
  );
}

function HostedAiRow() {
  const [st, setSt] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const api = (window as any).dacexy;
  const acct = restore();
  useEffect(() => { api?.hostedAi?.status?.().then(setSt).catch(() => {}); }, []);
  async function enable() {
    if (!acct?.token || busy) { setMsg("Sign in to DACEXY to enable hosted AI."); return; }
    setBusy(true); setMsg("");
    try {
      const r = await api?.hostedAi?.enable?.({ accessToken: acct.token });
      if (r?.ok) { setMsg("DACEXY Hosted AI enabled — no API key needed."); api?.hostedAi?.status?.().then(setSt).catch(() => {}); }
      else setMsg(r?.error || "Could not enable hosted AI.");
    } catch { setMsg("Could not enable hosted AI."); }
    setBusy(false);
  }
  async function disable() {
    if (busy) return;
    setBusy(true); setMsg("");
    try {
      const r = await api?.hostedAi?.disable?.();
      setMsg(r?.ok ? "Switched back to local provider mode." : (r?.error || "Could not disable hosted AI."));
      api?.hostedAi?.status?.().then(setSt).catch(() => {});
    } catch { setMsg("Could not disable hosted AI."); }
    setBusy(false);
  }
  return (
    <div className="hint" style={{ marginTop: 10 }}>
      <p>{st?.mode === "hosted" ? "Mode: DACEXY Hosted AI (backend-provided model, usage metered to your plan)." : "Mode: Local provider (your own DeepSeek key)."}</p>
      {msg && <p style={{ color: msg.startsWith("DACEXY") || msg.startsWith("Switched") ? "#3fb950" : "#f85149" }}>{msg}</p>}
      {st?.mode === "hosted"
        ? <button className="btn-primary" disabled={busy} onClick={disable}>{busy ? "Switching…" : "Switch to local key"}</button>
        : <button className="btn-primary" disabled={busy} onClick={enable}>{busy ? "Enabling…" : "Enable DACEXY Hosted AI (no key needed)"}</button>}
    </div>
  );
}

function AgentHub({
  connected,
  onConnected,
}: {
  connected: boolean;
  onConnected: (v: boolean) => void;
}) {
  const [installing, setInstalling] = useState(false);
  const [step, setStep] = useState(0);
  const [installed, setInstalled] = useState(connected);
  const [endpoint, setEndpoint] = useState("");

  useEffect(() => {
    if (!installing) return;
    if (step >= INSTALL_STEPS.length) {
      setInstalling(false);
      setInstalled(true);
      return;
    }
    const t = setTimeout(() => setStep((s) => s + 1), 750);
    return () => clearTimeout(t);
  }, [installing, step]);

  const progress = Math.round((step / INSTALL_STEPS.length) * 100);

  return (
    <div className="hub">
      <section className="hub-hero live-border">
        <div className="hub-hero-copy">
          <span className="tagline">
            <IconSpark /> DACEXY Agent
          </span>
          <h2>
            Install the <span className="text-cinematic">DACEXY Agent</span> on this machine
          </h2>
          <p>
            The agent runtime is what gives DACEXY hands: file access, app control, browsing and
            scheduled automation — all local, all permissioned.
          </p>
          <div className="hub-actions">
            <button
              className="btn-primary flow-gradient sheen"
              disabled={installing || installed}
              onClick={() => {
                setStep(0);
                setInstalling(true);
              }}
            >
              <IconDownload />
              {installed ? "Agent installed" : installing ? "Installing…" : "Download agent"}
            </button>
            <button
              className="btn-outline"
              disabled={!installed}
              onClick={async () => {
                try {
                  if (connected) { onConnected(false); return; }
                  await connectAgent(DEFAULT_SETTINGS);
                  onConnected(true);
                } catch { onConnected(false); }
              }}
            >
              <IconPlug />
              {connected ? "Disconnect" : "Connect"}
            </button>
          </div>
          <p className="hint">
            Runtime version {APP_VERSION} · Windows x64 · connects to the locally installed DACEXY
            the local AI agent runtime (direct connection).
          </p>
        </div>
        <div className="hub-hero-art" aria-hidden="true">
          <Mark size={130} halo />
        </div>
      </section>

      {(installing || installed) && (
        <section className="card installer">
          <h2>Installer</h2>
          <div className="progress">
            <span style={{ width: `${installed ? 100 : progress}%` }} className="flow-gradient" />
          </div>
          <ul className="steps">
            {INSTALL_STEPS.map((label, i) => {
              const done = installed || i < step;
              return (
                <li key={label} className={done ? "done" : i === step ? "active" : ""}>
                  <span className="step-dot">{done ? <IconCheck /> : i + 1}</span>
                  {label}
                </li>
              );
            })}
          </ul>
          <div className={`conn-row ${connected ? "on" : ""}`}>
            <span className={`dot ${connected ? "on" : ""}`} />
            {connected
              ? "Agent connected · desktop control available"
              : installed
                ? "Agent installed · not connected"
                : "Installing agent runtime"}
          </div>
        </section>
      )}

      <div className="feature-grid">
        {AGENT_FEATURES.map(({ icon: Icon, title, body }) => (
          <article key={title} className="feature">
            <span className="feature-icon">
              <Icon />
            </span>
            <h3>{title}</h3>
            <p>{body}</p>
          </article>
        ))}
      </div>

      <section className="card">
        <h2>Connection</h2>
        <label>
          Agent endpoint
          <input
            type="text"
            placeholder="http://127.0.0.1:8721"
            value={endpoint}
            onChange={(e) => setEndpoint(e.target.value)}
          />
        </label>
        <p className="hint">
          DACEXY connects directly to the local AI agent runtime. No compatibility bridge is used.
        </p>
      </section>
    </div>
  );
}

type ChatMode = "advisor" | "task" | "automation";
type ApprovalRequest = { scope: string; label: string; input: string; mode: ChatMode; rememberable: boolean };
type AutomationSpec = { cron?: string; at?: string; prompt: string; name: string; timezone?: string; agent?: string; conversationId?: string };

const chatApi = (window as any).dacexy;

function classifyPermission(text: string): { scope: string; label: string; rememberable: boolean } | null {
  const t = text.toLowerCase();
  if (/\b(send|reply|forward)\b/.test(t)) return { scope: "sensitive:send", label: "send or reply to an external message", rememberable: true };
  if (/\b(post|publish|instagram|facebook|linkedin|x\/twitter|tweet|social media)\b/.test(t)) return { scope: "sensitive:publish", label: "publish content to a social account", rememberable: true };
  if (/\b(gmail|email|inbox|mailbox)\b/.test(t) && /\b(open|check|read|summari[sz]e|find|scan|review|draft|compose)\b/.test(t)) return { scope: "private:gmail-read", label: "access private Gmail content", rememberable: true };
  if (/\b(whatsapp|telegram|slack|discord)\b/.test(t) && /\b(read|check|open|scan|review)\b/.test(t)) return { scope: "private:messaging-read", label: "read private messages", rememberable: true };
  if (/\b(delete|erase|remove|wipe|empty|format)\b/.test(t)) return { scope: "destructive:delete", label: "delete or permanently remove data", rememberable: false };
  if (/\b(pay|purchase|buy|transfer money|bank|payment|checkout)\b/.test(t)) return { scope: "financial:payment", label: "perform a financial action", rememberable: false };
  return null;
}

function parseAutomationRequest(text: string): AutomationSpec | null {
  const t = text.replace(/\s+/g, " ").trim();
  const lower = t.toLowerCase();
  let cron = "";
  let at = "";
  let name = "DACEXY Automation";
  const to24 = (hRaw: string, minRaw?: string, apRaw?: string) => {
    let h = Number(hRaw); const min = Number(minRaw || 0); const ap = (apRaw || "").toLowerCase();
    if (ap === "pm" && h < 12) h += 12; if (ap === "am" && h === 12) h = 0;
    return { h, min };
  };
  const localIso = (d: Date) => d.toISOString();

  // Explicit cron expression: `cron 0 9 * * 1-5 | task` or `cron "0 9 * * 1-5" task`.
  const cronMatch = lower.match(/^cron\s+["']?((?:[0-9*/?,\-]+\s+){4}[0-9*/?,\-]+)["']?\s*(?:\||:)\s*(.+)$/i);
  if (cronMatch) {
    cron = cronMatch[1].trim();
    name = "Scheduled Automation";
  }

  // One-shot relative schedules supported by the OpenClaw scheduler.
  if (!cron) {
    const rel = lower.match(/\bin\s+(\d+)\s+(minute|minutes|hour|hours|day|days)\b/i);
    if (rel) {
      const n = Number(rel[1]);
      const ms = /hour/i.test(rel[2]) ? n * 60 * 60 * 1000 : /day/i.test(rel[2]) ? n * 24 * 60 * 60 * 1000 : n * 60 * 1000;
      at = new Date(Date.now() + ms).toISOString();
    }
  }

  if (!cron && !at) {
    const m = lower.match(/(?:today\s+)?at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(today|tomorrow)?/i);
    if (m && /\b(today|tomorrow)\b/i.test(t)) {
      const { h, min } = to24(m[1], m[2], m[3]);
      const d = new Date();
      if (/tomorrow/i.test(m[4] || "")) d.setDate(d.getDate() + 1);
      d.setHours(h, min, 0, 0);
      if (d.getTime() > Date.now()) at = localIso(d);
    }
  }
  if (!at && !cron) {
    let m = lower.match(/every\s+(\d+)\s+(minute|minutes|hour|hours)\b/i);
    if (m) { const n=Number(m[1]); cron=/hour/i.test(m[2]) ? `0 */${n} * * *` : `*/${n} * * * *`; }
  }
  if (!at && !cron) {
    const m = lower.match(/every day(?: at)?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
    if (m) { const {h,min}=to24(m[1],m[2],m[3]); cron=`${min} ${h} * * *`; }
  }
  if (!at && !cron) {
    const m = lower.match(/every weekday(?:s)?(?: at)?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
    if (m) { const {h,min}=to24(m[1],m[2],m[3]); cron=`${min} ${h} * * 1-5`; }
  }
  if (!at && !cron) {
    const m = lower.match(/every\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?: at)?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
    if (m) { const days:any={sunday:0,monday:1,tuesday:2,wednesday:3,thursday:4,friday:5,saturday:6}; const {h,min}=to24(m[2],m[3],m[4]); cron=`${min} ${h} * * ${days[m[1].toLowerCase()]}`; }
  }
  if (!at && !cron) return null;
  if (/gmail|email|inbox/i.test(t)) name = "Gmail Briefing";
  else if (/marketing|instagram|linkedin|social/i.test(t)) name = "Marketing Automation";
  else if (/competitor|research/i.test(t)) name = "Business Research";
  else if (/report/i.test(t)) name = "Scheduled Report";
  const task = cronMatch ? cronMatch[2].trim() : t;
  const prompt = `${task}\n\nDACEXY automation policy: execute this task through the OpenClaw automation scheduler and its available agent tools, skills, browser, files, shell, plugins, subagents, APIs, and task flows as appropriate. Do not turn this into a plan or acknowledgement. Preserve the user's requested outcome exactly. Prefer the fastest reliable execution path, batch or parallelize safe independent work, reuse existing sessions where appropriate, avoid redundant research and narration, and verify critical side effects before reporting success. Use the signed-in browser profile for private sites only when access is available and permitted; use isolated/public sessions for public work. Never expose credentials. If a required capability or private session is unavailable, report that clearly. Do not claim success unless the requested action actually completed.`;
  return { ...(at ? { at } : { cron }), prompt, name, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata", agent: "main" };
}
function formatAutomation(a: any): string {
  const name = a?.displayName || a?.name || "Automation";
  const schedule = a?.schedule?.expr || a?.schedule?.cron || a?.cron || "scheduled";
  const status = a?.status || (a?.enabled === false ? "disabled" : "active");
  return `🔄 ${name}\nSchedule: ${schedule}\nStatus: ${status}`;
}

function AutomationCenter() {
  const api = (window as any).dacexy;
  const [tab, setTab] = useState<"automations" | "tasks" | "flows">("automations");
  const [jobs, setJobs] = useState<any[]>([]);
  const [tasks, setTasks] = useState<any[]>([]);
  const [flows, setFlows] = useState<any[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ name: "", prompt: "", schedule: "daily", time: "09:00", day: "1", interval: "60", cron: "0 9 * * *", at: "", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });
  const loadBusyRef = useRef(false);

  const normalize = (v: any) => Array.isArray(v) ? v : (v?.jobs || v?.automations || v?.tasks || v?.flows || v?.items || []);
  const load = async () => {
    if (loadBusyRef.current) return;
    loadBusyRef.current = true;
    setError("");
    try {
      const settled = await Promise.allSettled([api?.automations?.list?.(), api?.tasks?.list?.(), api?.flows?.list?.()]);
      const val = (r: PromiseSettledResult<any>) => r.status === "fulfilled" ? r.value : null;
      setJobs(normalize(val(settled[0]))); setTasks(normalize(val(settled[1]))); setFlows(normalize(val(settled[2])));
      const failed = settled.filter(r => r.status === "rejected");
      if (failed.length === settled.length) throw failed[0].reason;
      if (settled[0].status === "rejected") setError("Automations could not be loaded; other panes may still work.");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load OpenClaw automation state."); }
    finally { loadBusyRef.current = false; }
  };
  useEffect(() => { load(); const timer = window.setInterval(load, 60000); return () => window.clearInterval(timer); }, []);

  function scheduleValue() {
    if (form.schedule === "once") return { at: form.at ? new Date(form.at).toISOString() : "" };
    if (form.schedule === "daily") { const [h,m] = form.time.split(":"); return { cron: `${Number(m)} ${Number(h)} * * *` }; }
    if (form.schedule === "weekdays") { const [h,m] = form.time.split(":"); return { cron: `${Number(m)} ${Number(h)} * * 1-5` }; }
    if (form.schedule === "weekly") { const [h,m] = form.time.split(":"); return { cron: `${Number(m)} ${Number(h)} * * ${Number(form.day)}` }; }
    if (form.schedule === "interval") { const n = Math.max(1, Number(form.interval) || 60); return { cron: `*/${n} * * * *` }; }
    return { cron: form.cron.trim() };
  }
  async function save() {
    const schedule = scheduleValue();
    if (!form.name.trim() || !form.prompt.trim() || (!schedule.cron && !schedule.at)) { setError("Add a name, an instruction, and a valid schedule."); return; }
    setBusy(true); setError("");
    try {
      const spec = { ...schedule, name: form.name.trim(), prompt: form.prompt.trim(), timezone: form.timezone, agent: "main", ...(editing?.id ? { id: editing.id } : {}) };
      if (editing?.id) await api.automations.edit(spec); else await api.automations.create(spec);
      setShowCreate(false); setEditing(null); await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save automation."); }
    finally { setBusy(false); }
  }
  function edit(job: any) {
    const schedule = String(job?.schedule?.cron || job?.schedule?.expression || job?.cron || "0 9 * * *");
    const message = String(job?.payload?.message || job?.message || job?.prompt || job?.payload?.text || "");
    setEditing(job); setForm({ name: String(job?.displayName || job?.name || "DACEXY Automation"), prompt: message, schedule: "cron", time: "09:00", day: "1", interval: "60", cron: schedule, at: "", timezone: String(job?.schedule?.tz || form.timezone) }); setShowCreate(true);
  }
  async function mutate(fn: () => Promise<any>) { setBusy(true); setError(""); try { await fn(); await load(); } catch (e) { setError(e instanceof Error ? e.message : "OpenClaw operation failed."); } finally { setBusy(false); } }

  return <div className="automation-center">
    <div className="automation-head">
      <div><span className="tagline"><IconClock /> DACEXY Automations</span><h1>Autonomous work, running in the background.</h1><p>OpenClaw remains the execution engine. DACEXY gives you a control center for schedules, background tasks and durable workflows.</p></div>
      <button className="btn-primary flow-gradient" onClick={() => { setEditing(null); setForm({ name: "", prompt: "", schedule: "daily", time: "09:00", day: "1", interval: "60", cron: "0 9 * * *", at: "", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" }); setShowCreate(true); }}>+ New automation</button>
    </div>
    <div className="automation-tabs"><button className={tab === "automations" ? "is-active" : ""} onClick={() => setTab("automations")}>Schedules <b>{jobs.length}</b></button><button className={tab === "tasks" ? "is-active" : ""} onClick={() => setTab("tasks")}>Background tasks <b>{tasks.filter(t => ["running","queued","blocked"].includes(String(t?.status))).length}</b></button><button className={tab === "flows" ? "is-active" : ""} onClick={() => setTab("flows")}>Task flows <b>{flows.length}</b></button></div>
    {error && <div className="automation-error">{error}</div>}
    {tab === "automations" && <div className="automation-list">
      {!jobs.length && <div className="automation-empty"><IconClock /><h3>No automations yet</h3><p>Create a recurring employee-style workflow. It will be stored and executed by the OpenClaw Gateway scheduler.</p><button className="btn-primary flow-gradient" onClick={() => setShowCreate(true)}>Create your first automation</button></div>}
      {jobs.map((job:any) => { const id = String(job?.id || job?.jobId || ""); const enabled = job?.enabled !== false && String(job?.status || "").toLowerCase() !== "disabled"; const status = String(job?.status || (enabled ? "active" : "paused")); const prompt = String(job?.payload?.message || job?.message || job?.prompt || job?.payload?.text || ""); return <article className="automation-card" key={id}>
        <div className="automation-card-main"><div className="automation-icon">⏱</div><div><h3>{job?.displayName || job?.name || "Untitled automation"}</h3><p>{prompt || "OpenClaw agent automation"}</p><div className="automation-meta"><span>{job?.schedule?.cron || job?.schedule?.expression || job?.schedule?.at || job?.cron || job?.at || "Scheduled"}</span><span className={enabled ? "status-pill live" : "status-pill"}>{status}</span></div></div></div>
        <div className="automation-actions"><button onClick={() => mutate(() => api.automations.run(id))}>Run now</button><button onClick={() => mutate(() => enabled ? api.automations.disable(id) : api.automations.enable(id))}>{enabled ? "Pause" : "Resume"}</button><button onClick={() => edit(job)}>Edit</button><button className="danger" onClick={() => mutate(() => api.automations.remove(id))}>Delete</button></div>
      </article>; })}
    </div>}
    {tab === "tasks" && <div className="automation-list"><div className="automation-info">Background tasks are OpenClaw's durable activity ledger. Cancelling here cancels the live execution rather than merely hiding it.</div>{!tasks.length && <div className="automation-empty"><h3>No background tasks</h3><p>Detached automations, subagents and CLI runs will appear here.</p></div>}{tasks.map((task:any) => { const id = String(task?.taskId || task?.id || task?.runId || task?.sessionKey || ""); const state=String(task?.status || task?.state || "unknown"); const live=["running","queued","blocked"].includes(state); return <article className="automation-card" key={id}><div className="automation-card-main"><div className="automation-icon">{live ? "◉" : "✓"}</div><div><h3>{task?.summary || task?.title || task?.taskId || task?.id || "Background task"}</h3><p>{task?.runtime || task?.kind || "OpenClaw task"} · {state}</p><div className="automation-meta"><span>{task?.runId || task?.sessionKey || ""}</span></div></div></div>{live && <div className="automation-actions"><button className="danger" onClick={() => mutate(() => api.tasks.cancel(id))}>Cancel task</button></div>}</article>; })}</div>}
    {tab === "flows" && <div className="automation-list"><div className="automation-info">Task Flows are durable multi-step orchestration. OpenClaw owns the child tasks and cancellation lifecycle.</div>{!flows.length && <div className="automation-empty"><h3>No task flows</h3><p>Multi-step workflows created by the runtime will appear here.</p></div>}{flows.map((flow:any) => { const id=String(flow?.flowId || flow?.id || flow?.ownerKey || ""); const state=String(flow?.status || flow?.state || "unknown"); return <article className="automation-card" key={id}><div className="automation-card-main"><div className="automation-icon">⌁</div><div><h3>{flow?.name || flow?.flowId || "Task flow"}</h3><p>{flow?.summary || flow?.controller || "Durable workflow"}</p><div className="automation-meta"><span>{state}</span><span>{flow?.taskCount ?? flow?.tasks ?? ""} tasks</span></div></div></div>{["running","queued","waiting","blocked"].includes(state) && <div className="automation-actions"><button className="danger" onClick={() => mutate(() => api.flows.cancel(id))}>Cancel flow</button></div>}</article>; })}</div>}
    <div className="automation-capabilities"><div><b>Powered by the existing OpenClaw runtime</b><span>Tools · Skills · Browser · Files · Plugins · Messaging · Sub-agents · Background tasks · Automations · Task Flows</span></div><div className="automation-note">DACEXY does not replace OpenClaw's execution engine.</div></div>
    {showCreate && <div className="modal-backdrop"><div className="automation-modal"><div className="modal-head"><div><h2>{editing ? "Edit automation" : "Create automation"}</h2><p>Describe the work exactly as you want your autonomous employee to perform it.</p></div><button className="tb-icon" onClick={() => { setShowCreate(false); setEditing(null); }}>×</button></div><div className="automation-form"><label>Name<input value={form.name} onChange={e => setForm({...form,name:e.target.value})} placeholder="Daily social content" /></label><label>What should DACEXY do?<textarea value={form.prompt} onChange={e => setForm({...form,prompt:e.target.value})} placeholder="Research today's topic, create the content, publish it using the authorized account, verify the result and report back." /></label><div className="form-grid"><label>Schedule<select value={form.schedule} onChange={e => setForm({...form,schedule:e.target.value})}><option value="once">One time</option><option value="daily">Every day</option><option value="weekdays">Every weekday</option><option value="weekly">Every week</option><option value="interval">Every N minutes</option><option value="cron">Advanced cron</option></select></label>{form.schedule !== "cron" && form.schedule !== "once" && <label>Time<input type="time" value={form.time} onChange={e => setForm({...form,time:e.target.value})} /></label>}{form.schedule === "weekly" && <label>Day<select value={form.day} onChange={e => setForm({...form,day:e.target.value})}><option value="1">Monday</option><option value="2">Tuesday</option><option value="3">Wednesday</option><option value="4">Thursday</option><option value="5">Friday</option><option value="6">Saturday</option><option value="0">Sunday</option></select></label>}{form.schedule === "interval" && <label>Minutes<input type="number" min="1" value={form.interval} onChange={e => setForm({...form,interval:e.target.value})} /></label>}{form.schedule === "once" && <label>Date & time<input type="datetime-local" value={form.at} onChange={e => setForm({...form,at:e.target.value})} /></label>}</div>{form.schedule === "cron" && <label>Cron expression<input value={form.cron} onChange={e => setForm({...form,cron:e.target.value})} placeholder="0 9 * * 1-5" /></label>}<label>Timezone<input value={form.timezone} onChange={e => setForm({...form,timezone:e.target.value})} /></label></div><div className="modal-foot"><button className="btn-outline" onClick={() => setShowCreate(false)}>Cancel</button><button className="btn-primary flow-gradient" disabled={busy} onClick={save}>{busy ? "Saving…" : editing ? "Save changes" : "Create automation"}</button></div></div></div>}
  </div>;
}

/* ---------------- Integrations ---------------- */

function IntegrationsCenter() {
  const api = (window as any).dacexy;
  const [status, setStatus] = useState<any>({ plugins: [], channels: [], refreshedAt: null });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tgToken, setTgToken] = useState("");
  const [tgMsg, setTgMsg] = useState("");

  const load = async () => {
    try { const s = await api?.integrations?.status?.(); if (s) setStatus(s); } catch {}
  };
  useEffect(() => {
    load();
    api?.integrations?.refresh?.().catch(() => {});
    const off = api?.integrations?.onUpdated?.((s: any) => setStatus(s));
    return () => { try { off?.(); } catch {} };
  }, []);

  const plugins: any[] = Array.isArray(status?.plugins) ? status.plugins : [];
  const channels: any[] = Array.isArray(status?.channels) ? status.channels : [];
  const loaded = plugins.filter((p) => p.status === "loaded");
  const disabled = plugins.filter((p) => p.status !== "loaded");
  const telegram = channels.find((c) => /telegram/i.test(c.name || ""));
  const tgConfigured = !!telegram?.configured;

  async function refresh() {
    setBusy(true); setError("");
    try { await api?.integrations?.refresh?.(); } catch (e) { setError(e instanceof Error ? e.message : "Refresh failed"); }
    finally { setBusy(false); }
  }
  async function saveTelegram() {
    setBusy(true); setError(""); setTgMsg("");
    try {
      const r = await api?.integrations?.setupChannel?.("telegram", tgToken.trim());
      if (r?.ok) { setTgMsg("Telegram channel configured. Restart may be required for the gateway to connect."); setTgToken(""); }
      else setTgMsg(r?.error || "Setup failed");
    } catch (e) { setTgMsg(e instanceof Error ? e.message : "Setup failed"); }
    finally { setBusy(false); }
  }

  return <div className="automation-center">
    <div className="automation-head">
      <div><span className="tagline">DACEXY Integrations</span><h1>Plugins, channels and external capabilities.</h1><p>Everything below is provided by the bundled OpenClaw runtime. Credentials stay in the local OpenClaw profile — never in the renderer.</p></div>
      <button className="btn-primary flow-gradient" onClick={refresh} disabled={busy}>{busy ? "Refreshing…" : "Refresh status"}</button>
    </div>
    {error && <div className="automation-error">{error}</div>}
    {status?.refreshedAt && <div className="automation-info">Last refreshed {new Date(status.refreshedAt).toLocaleString()}{busy ? " · refreshing…" : ""}</div>}

    <div className="automation-tabs"><span className="automation-info" style={{ padding: "8px 0" }}>Messaging channels</span></div>
    <div className="automation-list">
      <article className="automation-card">
        <div className="automation-card-main"><div className="automation-icon">✈</div><div>
          <h3>Telegram</h3>
          <p>{telegram ? (telegram.raw || telegram.state || "installed") : "installed, not configured"} — the only channel adapter bundled with this runtime.</p>
          <div className="automation-meta"><span className={tgConfigured ? "status-pill live" : "status-pill"}>{tgConfigured ? "configured" : "needs setup"}</span></div>
        </div></div>
        {!tgConfigured && <div className="automation-actions" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
          <p className="automation-info" style={{ margin: 0 }}>Create a bot via @BotFather in Telegram, then paste its token here. The token is written to the local OpenClaw profile via a temp file — never shown again.</p>
          <input type="password" value={tgToken} onChange={(e) => setTgToken(e.target.value)} placeholder="Bot token (e.g. 123456:ABC…)" style={{ padding: "8px 10px", borderRadius: 8, border: "1px solid #d8dce6" }} />
          <button className="btn-primary flow-gradient" onClick={saveTelegram} disabled={busy || tgToken.trim().length < 10}>Save Telegram bot</button>
          {tgMsg && <div className="automation-info">{tgMsg}</div>}
        </div>}
      </article>
      {channels.filter((c) => !/telegram/i.test(c.name || "")).map((c) => (
        <article className="automation-card" key={c.name}>
          <div className="automation-card-main"><div className="automation-icon">◌</div><div>
            <h3>{c.name}</h3><p>{c.raw || c.state || "not bundled"}</p>
            <div className="automation-meta"><span className="status-pill">not bundled</span></div>
          </div></div>
        </article>
      ))}
      {!channels.length && <div className="automation-empty"><h3>Channel status unavailable</h3><p>Run a status refresh — discovery takes a few minutes on first run.</p></div>}
    </div>

    <div className="automation-tabs"><span className="automation-info" style={{ padding: "8px 0" }}>Runtime plugins — {loaded.length} loaded, {disabled.length} disabled</span></div>
    <div className="automation-list">
      {plugins.map((p) => (
        <article className="automation-card" key={p.id}>
          <div className="automation-card-main"><div className="automation-icon">{p.status === "loaded" ? "●" : "○"}</div><div>
            <h3>{p.name || p.id}</h3>
            <p>{p.description || p.id}</p>
            <div className="automation-meta"><span className={p.status === "loaded" ? "status-pill live" : "status-pill"}>{p.status}</span></div>
          </div></div>
        </article>
      ))}
      {!plugins.length && <div className="automation-empty"><h3>No plugin data yet</h3><p>Plugin discovery runs in the background — click Refresh status.</p></div>}
    </div>
    <div className="automation-capabilities"><div><b>Capability sources</b><span>Tools · Skills · Browser · Files · Plugins · Messaging · Sub-agents · Background tasks · Automations · Task Flows</span></div><div className="automation-note">Channels not bundled with this OpenClaw build (Slack, Discord, WhatsApp, etc.) require a runtime upgrade or external package — they are listed for transparency, not as working features.</div></div>
  </div>;
}

/* ---------------- App ---------------- */

export default function App() {
  const [account, setAccount] = useState<Account | null>(() => restore() ?? (QA_MODE ? QA_ACCOUNT : null));
  const [conversations, setConversations] = useState<Conversation[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("dacexy-conversations-v1") || "null");
      if (Array.isArray(saved) && saved.length) return saved;
    } catch {}
    return [createConversation("Welcome to DACEXY")];
  });
  const [activeId, setActiveId] = useState<string>("");
  const [view, setView] = useState<View>("chat");
  const [activeTaskSessionKey, setActiveTaskSessionKey] = useState<string | null>(null);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [taskProgress, setTaskProgress] = useState<{ elapsed: number; stage: string; completed: string[]; current: string } | null>(null);
  const [execApprovals, setExecApprovals] = useState<any[]>([]);
  const [approvalBusyId, setApprovalBusyId] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [rail, setRail] = useState(false);
  const [query, setQuery] = useState("");
  const [agentConnected, setAgentConnected] = useState(false);
  const [mode, setMode] = useState<ChatMode>("task");
  const [approval, setApproval] = useState<ApprovalRequest | null>(null);
  const [permissions, setPermissions] = useState<Record<string, any>>({});
  const [settings, setSettings] = useState<AgentSettings>(DEFAULT_SETTINGS);
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try { localStorage.setItem("dacexy-conversations-v1", JSON.stringify(conversations)); } catch {}
  }, [conversations]);

  useEffect(() => { chatApi?.permissions?.get?.().then((v: any) => setPermissions(v?.grants || {})).catch(() => {}); }, []);

  useEffect(() => {
    if (!account) { setNeedsSetup(null); return; }
    let cancelled = false;
    chatApi?.setup?.status?.()
      .then((s: any) => { if (!cancelled) setNeedsSetup(!s?.configured); })
      .catch(() => { if (!cancelled) setNeedsSetup(false); });
    return () => { cancelled = true; };
  }, [account]);

  useEffect(() => {
    const offProgress = chatApi?.openclaw?.onProgress?.((event: any) => {
      if (!event || event.sessionKey !== activeTaskSessionKey) return;
      setTaskProgress((prev) => {
        if (event.kind === "run-aborted") return prev ? { ...prev, stage: "Stopped", current: "Gateway confirmed the task was stopped" } : prev;
        if (event.kind === "run-error") return prev ? { ...prev, stage: "Needs attention", current: event.current || "Agent run failed" } : prev;
        const completed = prev?.completed || [];
        const nextCompleted = event.kind === "tool-end" && event.tool ? [...completed.filter((x) => x !== event.tool), event.tool].slice(-8) : completed;
        return { elapsed: prev?.elapsed || 0, stage: event.stage || prev?.stage || "Agent working", current: event.current || prev?.current || "OpenClaw is working", completed: nextCompleted };
      });
    });
    const offApproval = chatApi?.execApprovals?.onRequest?.((item: any) => {
      if (!item?.id) return;
      setExecApprovals((prev) => prev.some((x) => x.id === item.id) ? prev : [...prev, item]);
    });
    const offApprovalResolved = chatApi?.execApprovals?.onResolved?.((item: any) => {
      if (item?.id) setExecApprovals((prev) => prev.filter((x) => x.id !== item.id));
    });
    return () => { try { offProgress?.(); offApproval?.(); offApprovalResolved?.(); } catch {} };
  }, [activeTaskSessionKey]);
  useEffect(() => {
    const addResult = (result: any) => {
      const text = `🔄 Automation result — ${result?.name || "Scheduled task"}

${result?.text || result?.status || "Completed"}`;
      setConversations((prev) => {
        const targetId = result?.conversationId;
        const targetConversation = targetId ? prev.find((c) => c.id === targetId) : prev[0];
        if (!targetConversation) return prev;
        if (result?.runId && targetConversation.messages.some((m) => m.content.includes(String(result.runId)))) return prev;
        return prev.map((c) => c.id === targetConversation.id ? { ...c, messages: [...c.messages, createMessage("assistant", `${text}${result?.runId ? `\n\nRun ID: ${result.runId}` : ""}`)], updatedAt: Date.now() } : c);
      });
    };
    chatApi?.automations?.results?.().then((rows: any[]) => (rows || []).slice(-10).forEach(addResult)).catch(() => {});
    const off = chatApi?.automations?.onResult?.(addResult);
    return () => { try { off?.(); } catch {} };
  }, []);

  const active = useMemo(
    () => conversations.find((c) => c.id === activeId) ?? conversations[0],
    [conversations, activeId],
  );
  const status = getStatus(settings);
  const empty = !!active && active.messages.length === 0;
  const recents = conversations.filter((c) =>
    c.title.toLowerCase().includes(query.trim().toLowerCase()),
  );

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [active?.messages.length, busy, view]);

  useEffect(() => {
    let cancelled = false;
    const poll = () => { chatApi?.openclaw?.status?.().then((s:any)=>{ if(!cancelled) setAgentConnected(!!s?.connected); }).catch(()=>{ if(!cancelled) setAgentConnected(false); }); };
    const off = chatApi?.openclaw?.onStatus?.((s:any)=>{ if(!cancelled) setAgentConnected(!!s?.connected); });
    poll(); const timer = window.setInterval(poll, 5000);
    return () => { cancelled = true; window.clearInterval(timer); try { off?.(); } catch {} };
  }, []);

  function patch(id: string, fn: (c: Conversation) => Conversation) {
    setConversations((prev) => prev.map((c) => (c.id === id ? fn(c) : c)));
  }

  async function executeSend(value: string, sendMode: ChatMode, appendUser = true) {
    const conv = active;
    if (!conv) return;
    setBusy(true);
    setCancelRequested(false);
    const taskSessionKey = `agent:main:dacexy-${String(conv.id).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48)}`;
    setActiveTaskSessionKey(taskSessionKey);
    if (appendUser) patch(conv.id, (c) => ({ ...c, title: c.messages.length === 0 ? value.slice(0, 38) : c.title, messages: [...c.messages, createMessage("user", value)], updatedAt: Date.now() }));
    try {
      if (sendMode === "automation") {
        const lower = value.toLowerCase();
        const automationApi = chatApi?.automations;
        if (/\b(show|list)\b.*\b(automation|automations|jobs)\b|\b(automation|automations|jobs)\b.*\b(show|list)\b/.test(lower)) {
          const listed = await automationApi?.list?.();
          const rows = Array.isArray(listed) ? listed : (listed?.jobs || listed?.automations || []);
          const text = rows.length ? rows.map(formatAutomation).join("\n\n") : "No scheduled automations are currently configured.";
          patch(conv.id, (c) => ({ ...c, messages: [...c.messages, createMessage("assistant", `🔄 Your scheduled automations\n\n${text}`)], updatedAt: Date.now() }));
          return;
        }
        const findAutomation = async () => {
          const listed = await automationApi?.list?.();
          const rows = Array.isArray(listed) ? listed : (listed?.jobs || listed?.automations || []);
          const target = lower.replace(/\b(pause|disable|resume|enable|delete|remove|run|start|automation|automations|job|now)\b/g, " ").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
          return rows.find((a: any) => String(a?.name || a?.displayName || "").toLowerCase().includes(target) || target.includes(String(a?.name || "").toLowerCase()));
        };
        if (/^\s*(pause|disable)\b/.test(lower)) {
          const a = await findAutomation(); if (!a?.id) throw new Error("I couldn't find that automation. Say ‘show automations’ to see the exact names.");
          await automationApi.disable(a.id); patch(conv.id, (c) => ({ ...c, messages: [...c.messages, createMessage("assistant", `⏸️ Paused automation: ${a.displayName || a.name}`)], updatedAt: Date.now() })); return;
        }
        if (/^\s*(resume|enable|start)\b/.test(lower)) {
          const a = await findAutomation(); if (!a?.id) throw new Error("I couldn't find that automation. Say ‘show automations’ to see the exact names.");
          await automationApi.enable(a.id); patch(conv.id, (c) => ({ ...c, messages: [...c.messages, createMessage("assistant", `▶️ Enabled automation: ${a.displayName || a.name}`)], updatedAt: Date.now() })); return;
        }
        if (/^\s*(delete|remove)\b/.test(lower)) {
          const a = await findAutomation(); if (!a?.id) throw new Error("I couldn't find that automation. Say ‘show automations’ to see the exact names.");
          await automationApi.remove(a.id); patch(conv.id, (c) => ({ ...c, messages: [...c.messages, createMessage("assistant", `🗑️ Removed automation: ${a.displayName || a.name}`)], updatedAt: Date.now() })); return;
        }
        if (/^\s*(run|start)\b.*\bnow\b/.test(lower)) {
          const a = await findAutomation(); if (!a?.id) throw new Error("I couldn't find that automation. Say ‘show automations’ to see the exact names.");
          const result = await automationApi.run(a.id); patch(conv.id, (c) => ({ ...c, messages: [...c.messages, createMessage("assistant", `▶️ Queued automation: ${a.displayName || a.name}\n\n${typeof result === "string" ? result : JSON.stringify(result, null, 2)}`)], updatedAt: Date.now() })); return;
        }
        const spec = parseAutomationRequest(value);
        if (!spec) {
          const msg = "I can create this automation, but I need a clear schedule in the chat (for example: ‘every day at 8 AM’, ‘every weekday at 9 AM’, or ‘every 30 minutes’).";
          patch(conv.id, (c) => ({ ...c, messages: [...c.messages, createMessage("assistant", msg)], updatedAt: Date.now() }));
          return;
        }
        const created = await chatApi?.automations?.create?.({ ...spec, conversationId: conv.id });
        patch(conv.id, (c) => ({ ...c, messages: [...c.messages, createMessage("assistant", `✅ Automation created.\n\n${formatAutomation(created)}\n\nIt is now managed by DACEXY and executed by the local automation runtime. The schedule is stored outside the chat app, so it survives DACEXY restarts.`)], updatedAt: Date.now() }));
        return;
      }
      const prefix = sendMode === "advisor"
        ? "DACEXY mode: BUSINESS ADVISOR. Answer as a business advisor. Do not operate the computer, browser, email, files, or external accounts unless the user explicitly asks to execute an action."
        : "DACEXY mode: TASK EXECUTION. Execute the user's requested task with OpenClaw's available tools and skills. Reuse existing sessions where appropriate, batch safe independent work, avoid redundant work and narration, verify critical side effects, and report success only after the real action completes.";
      
      // Elapsed time is local; stage/tool updates arrive separately from the Gateway.
      const startTime = Date.now();
      setTaskProgress({ elapsed: 0, stage: "Waiting for runtime", completed: [], current: "Waiting for OpenClaw execution events" });
      const progressTimer = setInterval(() => {
        setTaskProgress(prev => prev ? { ...prev, elapsed: Math.floor((Date.now() - startTime) / 1000) } : null);
      }, 1000);
      
      try {
        const reply = await sendMessage({ conversation: conv, input: `${prefix}\n\nUser request: ${value}`, settings });
        setAgentConnected(true);
        setTaskProgress(prev => prev ? { ...prev, stage: "Completed", current: "OpenClaw returned the final result" } : null);
        patch(conv.id, (c) => ({ ...c, messages: [...c.messages, reply], updatedAt: Date.now() }));
      } finally {
        clearInterval(progressTimer);
        setTimeout(() => setTaskProgress(null), 3000); // Clear progress after 3 seconds
      }
    } catch (err) {
      setAgentConnected(false);
      const message = err instanceof Error ? err.message : "DACEXY Agent request failed.";
      patch(conv.id, (c) => ({ ...c, messages: [...c.messages, createMessage("assistant", `Agent error: ${message}`)], updatedAt: Date.now() }));
    } finally { setBusy(false); setActiveTaskSessionKey(null); }
  }

  async function cancelCurrentTask() {
    if (!activeTaskSessionKey || !chatApi?.openclaw?.cancel) return;
    setCancelRequested(true);
    try {
      const result = await chatApi.openclaw.cancel(activeTaskSessionKey);
      if (!result?.cancelled) {
        patch(active?.id || "", (c) => ({ ...c, messages: [...c.messages, createMessage("assistant", "OpenClaw did not report an active run to stop. The task may already have finished; check its result before retrying.")], updatedAt: Date.now() }));
        setCancelRequested(false);
        return;
      }
      patch(active?.id || "", (c) => ({ ...c, messages: [...c.messages, createMessage("assistant", "🛑 OpenClaw confirmed the active run was stopped.")], updatedAt: Date.now() }));
    } catch (err) { patch(active?.id || "", (c) => ({ ...c, messages: [...c.messages, createMessage("assistant", `Cancel request failed: ${err instanceof Error ? err.message : "unknown error"}`)], updatedAt: Date.now() })); setCancelRequested(false); return; }
  }

  async function resolveExecApproval(item: any, decision: "allow-once" | "deny") {
    if (!item?.id || !chatApi?.execApprovals?.resolve) return;
    setApprovalBusyId(item.id);
    try {
      await chatApi.execApprovals.resolve(item.id, decision);
      setExecApprovals((prev) => prev.filter((x) => x.id !== item.id));
    } catch (err) {
      patch(active?.id || "", (c) => ({ ...c, messages: [...c.messages, createMessage("assistant", `Execution approval could not be sent: ${err instanceof Error ? err.message : "unknown error"}`)], updatedAt: Date.now() }));
    } finally { setApprovalBusyId(null); }
  }

  async function send(text: string, forcedMode?: ChatMode) {
    const value = text.replace(/\s+/g, " ").trim();
    if (!value || busy || !active) return;
    const sendMode = forcedMode || mode;
    setInput(""); setView("chat");
    const permission = classifyPermission(value);
    if (permission && !permissions[permission.scope]) {
      setApproval({ ...permission, input: value, mode: sendMode });
      patch(active.id, (c) => ({ ...c, messages: [...c.messages, createMessage("user", value)], updatedAt: Date.now() }));
      return;
    }
    await executeSend(value, sendMode);
  }

  async function approveAndRun(remember: boolean) {
    if (!approval) return;
    const pending = approval; setApproval(null);
    if (remember) {
      const next = await chatApi?.permissions?.grant?.(pending.scope);
      setPermissions(next?.grants || { ...permissions, [pending.scope]: { grantedAt: new Date().toISOString() } });
    }
    await executeSend(pending.input, pending.mode, false);
  }


  function newChat() {
    const c = createConversation();
    setConversations((prev) => [c, ...prev]);
    setActiveId(c.id);
    setView("chat");
  }

  if (!account) {
    return (
      <>
        <Backdrop />
        <Login onDone={setAccount} />
      </>
    );
  }

  if (needsSetup === null) {
    return <><Backdrop /><div className="hub" style={{ minHeight: "100vh", display: "grid", placeItems: "center" }}><p className="hint">Checking AI provider setup…</p></div></>;
  }
  if (needsSetup) {
    return (
      <>
        <Backdrop />
        <OnboardingWizard onDone={() => setNeedsSetup(false)} onSkip={() => setNeedsSetup(false)} />
      </>
    );
  }

  const NAV = [
    { key: "chat" as const, label: "New chat", icon: IconPlus, action: newChat },
    { key: "settings" as const, label: "Settings", icon: IconGear },
    { key: "about" as const, label: "About", icon: IconInfo },
  ];

  return (
    <>
      <Backdrop />
      <div className={`shell ${rail ? "is-rail" : ""}`}>
        <div className="titlebar">
          <button className="tb-icon" onClick={() => setRail((r) => !r)} title="Toggle sidebar">
            <IconSidebar />
          </button>
          <span className="tb-brand">
            <Mark size={20} />
            DACEXY AI
            <span className="beta-badge">BETA</span>
          </span>
          {QA_MODE && <span className="qa-banner">LOCAL TEST MODE — LOGIN DISABLED</span>}
          <span className={`tb-status ${agentConnected ? "on" : ""}`}>
            <span className={`dot ${agentConnected ? "on" : ""}`} />
            {agentConnected ? "Agent connected" : status.label}
          </span>
        </div>

        <div className="app">
          <aside className="sidebar">
            <div className="side-head">
              <button className="workspace" onClick={() => setView("chat")} title="DACEXY AI">
                <Mark size={34} />
                <span className="workspace-copy"><strong>DACEXY AI</strong><small>AI Co-Assistant for Business</small></span>
              </button>
            </div>

            <nav className="rail-nav primary-nav" aria-label="Primary">
              <button className={view === "chat" ? "is-active" : ""} onClick={() => setView("chat")}><span className="nav-icon"><IconChat /></span>Chat</button>
              <button className="nav-disabled" disabled><span className="nav-icon"><IconCheck /></span>Tasks <small>Soon</small></button>
              <button className={view === "automations" ? "is-active" : ""} onClick={() => setView("automations")}><span className="nav-icon"><IconClock /></span>Automations</button>
              <button className={view === "integrations" ? "is-active" : ""} onClick={() => setView("integrations")}><span className="nav-icon"><IconGrid /></span>Integrations</button>
              <button className="nav-disabled" disabled><span className="nav-icon"><IconInfo /></span>Knowledge <small>Soon</small></button>
              <button className={view === "settings" ? "is-active" : ""} onClick={() => setView("settings")}><span className="nav-icon"><IconGear /></span>Settings</button>
            </nav>
            <div className="nav-divider" />

            <div className="side-search">
              <IconSearch />
              <input
                placeholder="Search chats"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            <div className="sidebar-scroll">
              <div className="section-heading"><span>Recent Chats</span><span>···</span></div>
              {recents.map((c) => (
                <button
                  key={c.id}
                  className={`conv ${active?.id === c.id && view === "chat" ? "is-active" : ""}`}
                  onClick={() => {
                    setActiveId(c.id);
                    setView("chat");
                  }}
                  title={c.title}
                >
                  <span className="conv-title">{c.title}</span>
                </button>
              ))}
              {recents.length === 0 && <p className="side-empty">No matching chats</p>}
            </div>

            <div className="integration-card">
              <div className="section-heading"><span>Agent Status</span><span className="status-live"><i /> Ready</span></div>
              <div className="integration-row"><span className="status-dot" /><span>Agent runtime</span><strong>Connected</strong></div>
              <div className="integration-row"><span className="status-dot" /><span>Browser</span><strong>Ready</strong></div>
              <div className="integration-row"><span className="status-dot" /><span>Local computer</span><strong>Ready</strong></div>
            </div>

            <div className="account-wrap">
              {menu && (
                <div className="account-menu">
                  <button
                    onClick={() => {
                      signOut();
                      setAccount(null);
                    }}
                  >
                    Sign out
                  </button>
                </div>
              )}
              <button className="account" onClick={() => setMenu((m) => !m)}>
                <span className="avatar-chip flow-gradient">{initials(account)}</span>
                <span className="account-meta">
                  <strong>{account.name}</strong>
                  <span>{account.plan}</span>
                </span>
                <span className="account-chevron">
                  <IconHelp />
                </span>
              </button>
            </div>
          </aside>

          <main className="main">
            {view === "automations" ? (
              <div className="scroll"><AutomationCenter /></div>
            ) : view === "integrations" ? (
              <div className="scroll"><IntegrationsCenter /></div>
            ) : view === "chat" && empty ? (
              <div className="hero-wrap">
                <div className="hero">
                  <Mark size={78} halo />
                  <h1>
                    Hello, I’m <span className="text-cinematic">DACEXY AI</span>
                  </h1>
                  <p className="hero-sub">
                    Your AI co-assistant for business. Research, create files, browse the web, manage work and complete real tasks.
                  </p>
                  <div className="hero-grid">
                    {QUICK.map(({ icon: Icon, label }) => (
                      <button
                        key={label}
                        className="hero-card"
                        onClick={() => send(label.replace("\n", " "), "task")}
                      >
                        <span className="hero-icon">
                          <Icon />
                        </span>
                        <span className="hero-label">{label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="scroll" ref={scrollRef}>
                {view === "chat" && (
                  <div className="thread">
                    {active?.messages.map((m) => (
                      <article key={m.id} className={`msg ${m.role}`}>
                        {m.role === "user" ? (
                          <span className="avatar">{initials(account)}</span>
                        ) : (
                          <span className="avatar agent">
                            <img src={markUrl} alt="DACEXY" />
                          </span>
                        )}
                        <div className="bubble">{displayMessageContent(m.content)}</div>
                      </article>
                    ))}
                    {execApprovals.map((item: any) => (
                      <article className="msg assistant approval-msg" key={item.id}>
                        <span className="avatar agent"><img src={markUrl} alt="DACEXY" /></span>
                        <div className="bubble approval-card exec-approval-card">
                          <strong>🔐 OpenClaw command approval</strong>
                          <p>OpenClaw is asking to run a command on this computer. Review it before allowing.</p>
                          <pre className="exec-approval-command">{item.command}</pre>
                          {item.cwd && <p className="hint">Working folder: {item.cwd}</p>}
                          <p className="hint">Host: {item.host || "gateway"} · Agent: {item.agentId || "main"}</p>
                          <div className="approval-actions">
                            <button className="btn-primary flow-gradient" disabled={approvalBusyId === item.id} onClick={() => resolveExecApproval(item, "allow-once")}>{approvalBusyId === item.id ? "Sending…" : "Allow once"}</button>
                            <button className="btn-outline" disabled={approvalBusyId === item.id} onClick={() => resolveExecApproval(item, "deny")}>Deny</button>
                          </div>
                        </div>
                      </article>
                    ))}
                    {approval && (
                      <article className="msg assistant approval-msg">
                        <span className="avatar agent"><img src={markUrl} alt="DACEXY" /></span>
                        <div className="bubble approval-card">
                          <strong>🔐 Confirm this request</strong>
                          <p>This request may affect <b>{approval.label}</b>.</p>
                          <p className="hint">This is a DACEXY request-level confirmation, not a replacement for OpenClaw tool security. Allow only actions you intended.</p>
                          <div className="approval-actions">
                            {approval.rememberable && <button className="btn-primary flow-gradient" onClick={() => approveAndRun(true)}>Allow & remember</button>}
                            <button className={approval.rememberable ? "btn-outline" : "btn-primary flow-gradient"} onClick={() => approveAndRun(false)}>Allow once</button>
                            <button className="btn-outline" onClick={() => setApproval(null)}>Decline</button>
                          </div>
                        </div>
                      </article>
                    )}
                    {busy && (
                      <article className="msg assistant">
                        <span className="avatar agent">
                          <img src={markUrl} alt="DACEXY" />
                        </span>
                        <div className="bubble">
                          {taskProgress ? (
                            <div className="task-progress">
                              <div className="progress-header">
                                <span className="progress-time">{formatTime(taskProgress.elapsed)}</span>
                                <span className="progress-stage">{taskProgress.stage}</span>
                              </div>
                              <div className="progress-current">{taskProgress.current}</div>
                              <div className="progress-meter progress-indeterminate"><span /></div>
                              <div className="progress-actions"><span>{cancelRequested ? "Stopping task…" : "OpenClaw is executing this task"}</span><button className="cancel-task" disabled={cancelRequested} onClick={cancelCurrentTask}>{cancelRequested ? "Stopping…" : "Cancel task"}</button></div>
                              {taskProgress.completed.length > 0 && (
                                <div className="progress-completed">
                                  {taskProgress.completed.map((item, i) => (
                                    <div key={i} className="progress-item">✓ {item}</div>
                                  ))}
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="typing">
                              <i /> <i /> <i />
                            </div>
                          )}
                        </div>
                      </article>
                    )}
                  </div>
                )}

                {view === "settings" && (
                  <div className="panel">
                    <ProviderSettingsCard />
                    <section className="card"><h2>Runtime</h2><p className="hint">The agent runs locally through OpenClaw on this machine. Model and provider are configured in the AI Provider card above and in the local OpenClaw profile — this build does not expose per-request model overrides.</p></section>
                  </div>
                )}

                {view === "about" && (
                  <div className="panel">
                    <section className="card about">
                      <span className="brand">
                        <Mark size={38} halo />
                        <span className="brand-text">DACEXY AI</span>
                      </span>
                      <p className="lead">The DACEXY desktop agent for Windows.</p>
                      <dl>
                        <div>
                          <dt>Version</dt>
                          <dd>{APP_VERSION}</dd>
                        </div>
                        <div>
                          <dt>Platform</dt>
                          <dd>{runtime?.platform ?? "web"}</dd>
                        </div>
                        <div>
                          <dt>Runtime</dt>
                          <dd>Electron {runtime?.electron ?? "—"}</dd>
                        </div>
                        <div>
                          <dt>Chromium</dt>
                          <dd>{runtime?.chrome ?? "—"}</dd>
                        </div>
                        <div>
                          <dt>Agent backend</dt>
                          <dd>{agentConnected ? "Local runtime" : "Local agent runtime"}</dd>
                        </div>
                      </dl>
                      <p className="hint">© {new Date().getFullYear()} DACEXY. All rights reserved.</p>
                    </section>
                  </div>
                )}
              </div>
            )}

            {view === "chat" && (
              <footer className="composer-wrap">
                <div className="composer-shell">
                  <div className="composer-head">
                    <div className="mode-switch" role="tablist" aria-label="DACEXY mode">
                      <button className={mode === "advisor" ? "mode is-active" : "mode"} onClick={() => setMode("advisor")}>💬 Advisor</button>
                      <button className={mode === "task" ? "mode is-active" : "mode"} onClick={() => setMode("task")}>⚡ Task</button>
                      <button className={mode === "automation" ? "mode is-active" : "mode"} onClick={() => setMode("automation")}>⏱ Automation</button>
                    </div>
                  </div>
                  <textarea
                    value={input}
                    placeholder="Do anything"
                    rows={1}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        send(input);
                      }
                    }}
                  />
                  <div className="composer-foot">
                    <span className="foot-chip">
                      <IconShield /> Sensitive actions ask in chat
                    </span>
                    <span className="foot-spacer" />
                    <button
                      className="send flow-gradient"
                      disabled={busy || !input.trim()}
                      onClick={() => send(input)}
                      title="Send"
                    >
                      <IconArrowUp />
                    </button>
                  </div>
                </div>
                <p className="composer-hint">
                  <IconChat /> Responses are powered by your local AI agent.
                </p>
              </footer>
            )}
          </main>
        </div>
      </div>
    </>
  );
}
