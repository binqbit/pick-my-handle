/**
 * Regression: the generated password must never reach the Decision_Log
 * (Req 8.7), while the real value is still typed into the page.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TraceLogger } from '../../debug/trace.js';
import { createDecisionLogger } from './decisionLog.js';
import { containsPassword } from './pipeline.js';
import { brandProfile, fakeSandbox, inputItem, makeAgent } from './pipeline.testkit.js';
import type { PlannerStep } from './pipeline.testkit.js';

const PASSWORD = 'Zx9-secret-pw!';

function build() {
  return fakeSandbox({
    interactables: [inputItem('pw', 'Password'), inputItem('nick', 'Nickname')],
  });
}

function fillThenDone(value: string): PlannerStep[] {
  return [{ actions: [{ kind: 'fill', ref: 'pw', value }] }, { actions: [], done: true }];
}

interface LoggedAction {
  kind: string;
  ref?: string;
  value?: string;
}

function loggedActions(records: { event: string; args: unknown[] }[]): LoggedAction[] {
  return records
    .filter((r) => r.event === 'plannerDecision')
    .flatMap((r) => (r.args[2] as { actions: LoggedAction[] }).actions);
}

describe('Decision_Log password redaction', () => {
  it('redacts an exact-match fill value in the logged copy but types the real password', async () => {
    const fake = build();
    const { agent, records } = makeAgent({ planner: fillThenDone(PASSWORD) });
    await agent.drive(fake.sandbox, brandProfile(), { password: PASSWORD, serviceName: 'Fake' }, 4);

    const logged = loggedActions(records);
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.find((a) => a.kind === 'fill')?.value).toBe('[redacted]');
    expect(JSON.stringify(records)).not.toContain(PASSWORD);
    expect(fake.actions.find((a) => a.kind === 'fill' && a.ref === 'pw')?.value).toBe(PASSWORD);
    expect(fake.value('pw')).toBe(PASSWORD);
  });

  it('redacts a value that merely contains the password, and still applies it unchanged', async () => {
    const fake = build();
    const withPw = `prefix-${PASSWORD}-suffix`;
    const { agent, records } = makeAgent({ planner: fillThenDone(withPw) });
    await agent.drive(fake.sandbox, brandProfile(), { password: PASSWORD, serviceName: 'Fake' }, 4);

    expect(loggedActions(records).find((a) => a.kind === 'fill')?.value).toBe('[redacted]');
    expect(JSON.stringify(records)).not.toContain(PASSWORD);
    expect(fake.actions.find((a) => a.kind === 'fill' && a.ref === 'pw')?.value).toBe(withPw);
  });

  it('keeps unrelated values readable in the log', async () => {
    const fake = build();
    const { agent, records } = makeAgent({
      planner: [
        { actions: [{ kind: 'fill', ref: 'nick', value: 'acme_handle' }] },
        { actions: [], done: true },
      ],
    });
    await agent.drive(fake.sandbox, brandProfile(), { password: PASSWORD, serviceName: 'Fake' }, 4);
    expect(loggedActions(records).find((a) => a.kind === 'fill')?.value).toBe('acme_handle');
  });

  it('does not blank values when the password is empty', async () => {
    const fake = build();
    const { agent, records } = makeAgent({ planner: fillThenDone('acme_handle') });
    await agent.drive(fake.sandbox, brandProfile(), { password: '', serviceName: 'Fake' }, 4);
    expect(loggedActions(records).find((a) => a.kind === 'fill')?.value).toBe('acme_handle');
  });

  it('does not corrupt unrelated values for a short password (substring rule needs length >= 4)', async () => {
    const fake = build();
    const { agent, records } = makeAgent({ planner: fillThenDone('banana') });
    await agent.drive(fake.sandbox, brandProfile(), { password: 'a', serviceName: 'Fake' }, 4);
    expect(loggedActions(records).find((a) => a.kind === 'fill')?.value).toBe('banana');
  });

  it('containsPassword rule', () => {
    expect(containsPassword('x', '')).toBe(false);
    expect(containsPassword('x', undefined)).toBe(false);
    expect(containsPassword('a', 'a')).toBe(true); // exact match always redacted
    expect(containsPassword('banana', 'a')).toBe(false);
    expect(containsPassword('banana', 'ban')).toBe(false);
    expect(containsPassword('my-pass-1', 'pass')).toBe(true);
  });
});

describe('Decision_Log JSONL file', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'logredact-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('contains neither the password nor an API-key-looking string', async () => {
    const apiKey = 'sk-proj-ABCDEFGHIJKLMNOPQRSTUV1234567890';
    const trace = new TraceLogger(dir, 'run_redact', false);
    const decisionLogger = createDecisionLogger(trace);
    const fake = build();
    const { agent } = makeAgent({
      planner: fillThenDone(`${PASSWORD}`),
      options: { decisionLogger, openAiApiKey: apiKey },
    });
    await agent.drive(fake.sandbox, brandProfile(), { password: PASSWORD, serviceName: 'Fake' }, 4);
    // API-key-looking value passed through facts.
    await decisionLogger.blockerClaimed(
      'n',
      { type: 'captcha', evidenceRef: 'e1' },
      { apiKey, openAiApiKey: apiKey },
    );

    const file = join(dir, 'debug', 'run_redact.jsonl');
    const text = await readFile(file, 'utf8');
    expect(text).toContain('plan-decision');
    expect(text).toContain('blocker-claim');
    expect(text).toContain('[redacted]');
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(apiKey);
    expect(fake.value('pw')).toBe(PASSWORD);
  });
});
