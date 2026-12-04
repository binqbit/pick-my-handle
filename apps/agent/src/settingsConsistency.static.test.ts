import { beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { parseEnvExample, readEnvExampleText } from './testSupport/parseEnvExample.js';
import { parseReadmeConfigTable, readReadmeText } from './testSupport/parseReadmeConfigTable.js';

interface SettingRow {
  name: string;
  /** null for web-only settings that loadConfig() does not cover. */
  configDefault: string | null;
  envExampleValue: string | null;
  readmeDefault: string | null;
}

const ENV_KEYS = [
  'AGENT_HOST',
  'AGENT_PORT',
  'AGENT_MODE',
  'AGENT_HEADED',
  'AGENT_BROWSER_PATH',
  'AGENT_BROWSER_DRIVER',
  'PMH_DATA_DIR',
  'OPENAI_API_KEY',
  'OPENAI_MODEL',
  'OPENAI_REASONING_EFFORT',
  'AGENT_VISION',
];

function configDefaults(): Record<string, string> {
  // config.ts loads the repo .env at import time; clear it so only code defaults remain.
  const saved: Record<string, string | undefined> = {};
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  try {
    const c = loadConfig();
    return {
      AGENT_HOST: c.host,
      AGENT_PORT: String(c.port),
      AGENT_MODE: c.mode,
      AGENT_HEADED: String(c.headed),
      AGENT_BROWSER_PATH: c.browserPath ?? '',
      AGENT_BROWSER_DRIVER: c.browserDriver,
      PMH_DATA_DIR: c.dataDir,
      OPENAI_API_KEY: c.openAiApiKey ?? '',
      OPENAI_MODEL: c.openAiModel,
      OPENAI_REASONING_EFFORT: c.openAiReasoningEffort,
      AGENT_VISION: String(c.vision),
    };
  } finally {
    for (const k of ENV_KEYS) {
      if (saved[k] !== undefined) process.env[k] = saved[k];
    }
  }
}

function buildRows(): SettingRow[] {
  const defaults = configDefaults();
  const env = parseEnvExample(readEnvExampleText());
  const readme = parseReadmeConfigTable(readReadmeText());
  const names = new Set<string>([...env.settings.map((s) => s.name), ...readme.map((r) => r.name)]);
  return [...names].map((name) => {
    const e = env.settings.find((s) => s.name === name);
    const r = readme.find((x) => x.name === name);
    return {
      name,
      configDefault: defaults[name] ?? null,
      envExampleValue: e ? e.value : null,
      readmeDefault: r ? r.default : null,
    };
  });
}

const show = (v: string | null): string => (v === null ? '<absent>' : JSON.stringify(v));

function report(problems: string[]): void {
  expect(problems, problems.join('\n')).toEqual([]);
}

describe('settings consistency (config.ts / .env.example / README)', () => {
  let rows: SettingRow[];
  beforeAll(() => {
    rows = buildRows();
  });

  it('parses a non-empty README configuration table', () => {
    expect(parseReadmeConfigTable(readReadmeText()).length).toBeGreaterThan(0);
  });

  it('every .env.example value equals its config.ts default', () => {
    const problems = rows
      .filter((r) => r.envExampleValue !== null && r.configDefault !== null)
      .filter((r) => r.envExampleValue !== r.configDefault)
      .map(
        (r) =>
          `${r.name}: .env.example=${show(r.envExampleValue)} config.ts default=${show(r.configDefault)}`,
      );
    report(problems);
  });

  it('every README table row exists in .env.example with a matching default', () => {
    const problems = rows
      .filter((r) => r.readmeDefault !== null)
      .filter((r) => r.envExampleValue === null || r.envExampleValue !== r.readmeDefault)
      .map(
        (r) =>
          `${r.name}: README=${show(r.readmeDefault)} .env.example=${show(r.envExampleValue)} config.ts default=${show(r.configDefault)}`,
      );
    report(problems);
  });

  it('every .env.example setting has a README row', () => {
    const problems = rows
      .filter((r) => r.envExampleValue !== null && r.readmeDefault === null)
      .map((r) => `${r.name}: .env.example=${show(r.envExampleValue)} has no README table row`);
    report(problems);
  });

  it('README defaults match config.ts defaults where config.ts covers the setting', () => {
    const problems = rows
      .filter((r) => r.readmeDefault !== null && r.configDefault !== null)
      .filter((r) => r.readmeDefault !== r.configDefault)
      .map(
        (r) =>
          `${r.name}: README=${show(r.readmeDefault)} config.ts default=${show(r.configDefault)}`,
      );
    report(problems);
  });

  it('web-only settings are checked against README only', () => {
    const web = rows.filter((r) => r.configDefault === null);
    expect(web.map((r) => r.name).sort()).toEqual(['VITE_AGENT_URL', 'WEB_PORT']);
    report(
      web
        .filter((r) => r.readmeDefault !== r.envExampleValue)
        .map(
          (r) =>
            `${r.name}: README=${show(r.readmeDefault)} .env.example=${show(r.envExampleValue)}`,
        ),
    );
  });
});
