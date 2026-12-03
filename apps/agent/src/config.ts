import { config as loadDotenv } from 'dotenv';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Load the monorepo-root .env regardless of the process CWD. Walk up from this
// file until a .env is found (apps/agent/src -> ... -> repo root).
(() => {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const candidate = resolve(dir, '.env');
    if (existsSync(candidate)) {
      loadDotenv({ path: candidate });
      return;
    }
    dir = resolve(dir, '..');
  }
  // Fall back to default behavior (CWD .env) if none found.
  loadDotenv();
})();

export type AgentMode = 'mock' | 'playwright' | 'debug';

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
  const rawMode = envStr('AGENT_MODE', 'mock');
  const mode: AgentMode =
    rawMode === 'playwright' || rawMode === 'debug' ? rawMode : 'mock';
  const key = process.env.OPENAI_API_KEY;
  return {
    host: envStr('AGENT_HOST', '127.0.0.1'),
    port: Number(envStr('AGENT_PORT', '6767')),
    mode,
    headed: envBool('AGENT_HEADED', true),
    dataDir: envStr('PMH_DATA_DIR', '.pmh'),
    browserPath: process.env.AGENT_BROWSER_PATH ? process.env.AGENT_BROWSER_PATH : null,
    browserDriver: envStr('AGENT_BROWSER_DRIVER', 'playwright'),
    openAiApiKey: key && key !== '' ? key : null,
    openAiModel: envStr('OPENAI_MODEL', 'gpt-4o-mini'),
    /** Reasoning depth for reasoning-capable models (low | medium | high). */
    openAiReasoningEffort: envStr('OPENAI_REASONING_EFFORT', 'high'),
    vision: envBool('AGENT_VISION', true),
  };
}
