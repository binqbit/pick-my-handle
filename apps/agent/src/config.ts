import { config as loadDotenv } from 'dotenv';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Load the monorepo-root .env regardless of the process CWD. Walk up from this
// file until a .env is found (apps/agent/src -> ... -> repo root).
/** Absolute path of the .env file that was loaded, or null when none was found. */
export const loadedEnvFilePath: string | null = (() => {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const candidate = resolve(dir, '.env');
    if (existsSync(candidate)) {
      loadDotenv({ path: candidate });
      return candidate;
    }
    dir = resolve(dir, '..');
  }
  // Fall back to default behavior (CWD .env) if none found.
  loadDotenv();
  return null;
})();

export type AgentMode = 'mock' | 'playwright' | 'debug';

export interface ModeResolution {
  mode: AgentMode;
  /** Non-null exactly when the raw value was non-blank and not a valid mode. */
  warning: string | null;
}

/** Resolve a raw AGENT_MODE string to an effective mode (default: playwright). */
export function resolveAgentMode(raw: string | undefined): ModeResolution {
  if (raw === undefined || raw.trim() === '') return { mode: 'playwright', warning: null };
  if (raw === 'mock' || raw === 'playwright' || raw === 'debug') {
    return { mode: raw, warning: null };
  }
  return {
    mode: 'playwright',
    warning: `Invalid AGENT_MODE "${raw}"; falling back to playwright. Valid values: mock, playwright, debug.`,
  };
}

/** True when the key is unset, empty, or whitespace-only. */
export function isKeyMissing(key: string | undefined | null): boolean {
  return key === undefined || key === null || key.trim() === '';
}

/** Single-line startup summary. Takes only key presence, never the key. */
export function formatStartupSummary(info: {
  mode: AgentMode;
  host: string;
  port: number;
  openAiKeyPresent: boolean;
}): string {
  const key = info.openAiKeyPresent ? 'present' : 'absent';
  return `[agent] mode=${info.mode} host=${info.host} port=${info.port} OpenAI_API_Key: ${key}`;
}

/** stderr message for a missing key; null unless mode is playwright and key is missing. */
export function formatMissingKeyMessage(info: {
  mode: AgentMode;
  keyMissing: boolean;
  envFilePath: string | null;
}): string | null {
  if (info.mode !== 'playwright' || !info.keyMissing) return null;
  const where =
    info.envFilePath === null ? 'no .env file was found' : `set it in ${info.envFilePath}`;
  return `[agent] OPENAI_API_KEY is missing or empty (${where}); using the offline suggester.`;
}

export interface AgentConfig {
  host: string;
  port: number;
  mode: AgentMode;
  headed: boolean;
  dataDir: string;
  /** Optional path to a system browser executable (e.g. on NixOS). */
  browserPath: string | null;
  /** Driver_Candidate name (AGENT_BROWSER_DRIVER); validated by drivers/browserDriver.ts. */
  browserDriver: string;
  openAiApiKey: string | null;
  openAiModel: string;
  /** Reasoning depth for reasoning-capable models: 'low' | 'medium' | 'high'. */
  openAiReasoningEffort: string;
  /** Send a viewport screenshot to the form-agent LLM (AGENT_VISION, default true). */
  vision: boolean;
}

function envStr(key: string, fallback: string): string {
  const v = process.env[key];
  return v === undefined || v === '' ? fallback : v;
}

function envBool(key: string, fallback: boolean): boolean {
  const v = process.env[key];
  if (v === undefined || v === '') return fallback;
  return v === 'true' || v === '1';
}

export function loadConfig(): AgentConfig {
  const { mode, warning } = resolveAgentMode(process.env.AGENT_MODE);
  if (warning) console.warn(warning);
  const key = process.env.OPENAI_API_KEY;
  return {
    host: envStr('AGENT_HOST', '127.0.0.1'),
    port: Number(envStr('AGENT_PORT', '6767')),
    mode,
    headed: envBool('AGENT_HEADED', false),
    dataDir: envStr('PMH_DATA_DIR', '.pmh'),
    browserPath: process.env.AGENT_BROWSER_PATH ? process.env.AGENT_BROWSER_PATH : null,
    browserDriver: envStr('AGENT_BROWSER_DRIVER', 'playwright'),
    openAiApiKey: key && key !== '' ? key : null,
    openAiModel: envStr('OPENAI_MODEL', 'gpt-6.2-sol'),
    /** Reasoning depth for reasoning-capable models (low | medium | high). */
    openAiReasoningEffort: envStr('OPENAI_REASONING_EFFORT', 'high'),
    vision: envBool('AGENT_VISION', true),
  };
}
