/**
 * Startup smoke test: the shipped `.env.example` loads into a complete config,
 * and the agent server starts listening with an empty OpenAI key (offline path).
 * No network calls are made.
 *
 * **Validates: Requirements 1.3, 3.2**
 */
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebSocketServer } from 'ws';
import type { AgentDriver } from './drivers/types.js';

// OpenAI client boundary: the Suggester records its options; nothing is sent.
const suggesterOpts = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock('./suggest/suggester.js', () => ({
  Suggester: class {
    constructor(opts: Record<string, unknown>) {
      suggesterOpts.calls.push(opts);
    }
  },
}));

const { loadConfig } = await import('./config.js');
const { startAgentServer } = await import('./server.js');

const ENV_EXAMPLE = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../.env.example');

const savedEnv = { ...process.env };
let wss: WebSocketServer | undefined;

afterEach(async () => {
  for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
  Object.assign(process.env, savedEnv);
  await new Promise<void>((r) => (wss ? wss.close(() => r()) : r()));
  wss = undefined;
  suggesterOpts.calls.length = 0;
  vi.restoreAllMocks();
});

function applyExampleEnv(overrides: Record<string, string>): void {
  const parsed = { ...parse(readFileSync(ENV_EXAMPLE)), ...overrides };
  for (const [k, v] of Object.entries(parsed)) process.env[k] = v;
}

describe('startup smoke (.env.example)', () => {
  it('loads .env.example into a complete config in playwright mode', () => {
    applyExampleEnv({ OPENAI_API_KEY: 'sk-test-not-real' });
    const config = loadConfig();

    expect(config.mode).toBe('playwright');
    expect(config.openAiApiKey).toBe('sk-test-not-real');
    for (const [name, value] of Object.entries(config)) {
      expect(value, name).not.toBeUndefined();
      expect(typeof value === 'number' && Number.isNaN(value), name).toBe(false);
    }
  });

  it('listens within 10s with an empty key and gives the suggester a null key', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        throw new Error('network call not allowed in smoke test');
      }),
    );
    applyExampleEnv({ OPENAI_API_KEY: '' });
    const config = { ...loadConfig(), port: 0 };
    expect(config.openAiApiKey).toBeNull();

    const driver = {
      kind: 'mock',
      async dispose() {},
    } as unknown as AgentDriver;
    wss = startAgentServer(config, driver);
    await new Promise<void>((resolveListening, reject) => {
      const timer = setTimeout(() => reject(new Error('not listening within 10s')), 10_000);
      wss!.once('listening', () => {
        clearTimeout(timer);
        resolveListening();
      });
    });

    expect((wss.address() as AddressInfo).port).toBeGreaterThan(0);
    expect(suggesterOpts.calls).toHaveLength(1);
    expect(suggesterOpts.calls[0]!.openAiApiKey).toBeNull();
    vi.unstubAllGlobals();
  });
});
