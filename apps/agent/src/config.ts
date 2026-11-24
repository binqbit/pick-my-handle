import 'dotenv/config';

export type AgentMode = 'mock' | 'playwright';

export interface AgentConfig {
  host: string;
  port: number;
  mode: AgentMode;
  headed: boolean;
  dataDir: string;
  openAiApiKey: string | null;
  openAiModel: string;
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
  const mode = envStr('AGENT_MODE', 'mock') as AgentMode;
  const key = process.env.OPENAI_API_KEY;
  return {
    host: envStr('AGENT_HOST', '127.0.0.1'),
    port: Number(envStr('AGENT_PORT', '6767')),
    mode: mode === 'playwright' ? 'playwright' : 'mock',
    headed: envBool('AGENT_HEADED', true),
    dataDir: envStr('PMH_DATA_DIR', '.pmh'),
    openAiApiKey: key && key !== '' ? key : null,
    openAiModel: envStr('OPENAI_MODEL', 'gpt-4o-mini'),
  };
}
