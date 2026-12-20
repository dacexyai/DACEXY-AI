import { GatewayClient } from "../lib/gateway";

export type Role = "user" | "assistant";
export interface Message { id: string; role: Role; content: string; createdAt: number; }
export interface Conversation { id: string; title: string; messages: Message[]; updatedAt: number; }
export interface AgentSettings { model: string; temperature: number; desktopControl: boolean; telemetry: boolean; gatewayUrl: string; }
export interface AgentStatus { connected: boolean; label: string; }
export const APP_VERSION = "1.1.3";
export const AGENT_MODELS = ["dacexy-core", "dacexy-fast", "dacexy-reasoning"];
export const DEFAULT_SETTINGS: AgentSettings = { model: "dacexy-core", temperature: 0.4, desktopControl: true, telemetry: false, gatewayUrl: "ws://127.0.0.1:18789" };
const uid = () => Math.random().toString(36).slice(2, 10);
let gatewayClient: GatewayClient | null = null;
let lastGatewayUrl = "";
let gwConnected = false;
function clientFor(settings: AgentSettings): GatewayClient {
  if (!gatewayClient || lastGatewayUrl !== settings.gatewayUrl) {
    gatewayClient?.disconnect();
    gatewayClient = new GatewayClient(settings.gatewayUrl);
    gatewayClient.onStatus = (connected) => { gwConnected = connected; };
    lastGatewayUrl = settings.gatewayUrl;
  }
  return gatewayClient;
}

export function createMessage(role: Role, content: string): Message { return { id: uid(), role, content, createdAt: Date.now() }; }
export function createConversation(title = "New conversation"): Conversation { return { id: uid(), title, messages: [], updatedAt: Date.now() }; }

export async function connectAgent(settings: AgentSettings): Promise<void> {
  const client = clientFor(settings);
  await client.connect();
  gwConnected = true;
}

export function disconnectAgent(): void {
  gatewayClient?.disconnect();
  gwConnected = false;
}

export function getStatus(_settings: AgentSettings): AgentStatus {
  return { connected: gwConnected, label: gwConnected ? "🟢 Agent online · ready" : "⚫ Agent offline" };
}

export interface SendOptions { conversation: Conversation; input: string; settings: AgentSettings; signal?: AbortSignal; }
export async function sendMessage({ conversation, input, settings }: SendOptions): Promise<Message> {
  // Status is best-effort. The Electron main process keeps the authenticated
  // Gateway connection warm and owns real task execution, so the renderer never
  // blocks a foreground task on a separate status handshake.
  if (!gwConnected) connectAgent(settings).catch(() => {});
  const api = (window as any).dacexy?.openclaw;
  if (!api?.send) throw new Error("DACEXY agent bridge is unavailable.");
  const sessionKey = `agent:main:dacexy-${String(conversation.id).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48)}`;
  const reply = await api.send(input, sessionKey);
  return createMessage("assistant", reply || "The agent returned no terminal result.");
}
export const SUGGESTIONS = ["Summarise my downloads", "Draft an email", "Research competitors", "Organize my files"];
