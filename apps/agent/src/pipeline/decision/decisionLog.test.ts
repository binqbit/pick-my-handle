import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadTrace, TraceLogger } from '../../debug/trace.js';
import { createDecisionLogger, redactSecrets } from './decisionLog.js';
import type { VerifierResult, VisibilityFacts } from './types.js';

const facts: VisibilityFacts = {
  rendered: true,
  visible: true,
  inViewport: true,
  nonZeroSize: true,
  ariaHiddenAncestor: false,
  isInvisibleRecaptchaBadge: false,
};

let dir: string;
let trace: TraceLogger;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'declog-'));
  trace = new TraceLogger(dir, 'run_test', false);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('createDecisionLogger', () => {
  it('plannerDecision writes all required fields (and redacts facts.password)', async () => {
    const log = createDecisionLogger(trace);
    await log.plannerDecision(
      3,
      'node1',
      {
        actions: [],
        blockerClaim: { type: 'captcha', evidenceRef: 'e1' },
        credentialsRequest: { service: 'GitHub' },
        done: false,
        note: 'because',
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ...({ facts: { password: 'hunter2', name: 'bob' } } as any),
      },
      'scroll',
      'https://x.test/',
    );
    const r = trace.getRecords()[0]!;
    expect(r.kind).toBe('plan-decision');
    const d = r.detail!;
    for (const k of [
      'turn',
      'nodeId',
      'actions',
      'blockerClaim',
      'credentialsRequest',
      'done',
      'ladderStep',
      'url',
      'reason',
    ]) {
      expect(d).toHaveProperty(k);
    }
    expect(d).toMatchObject({
      turn: 3,
      nodeId: 'node1',
      ladderStep: 'scroll',
      url: 'https://x.test/',
      reason: 'because',
    });
    expect(JSON.stringify(d)).not.toContain('hunter2');
  });

  it('blockerClaimed writes all required fields', async () => {
    await createDecisionLogger(trace).blockerClaimed(
      'n',
      { type: 'code', evidenceRef: 'r1' },
      facts,
    );
    const r = trace.getRecords()[0]!;
    expect(r.kind).toBe('blocker-claim');
    expect(r.detail).toMatchObject({ nodeId: 'n', type: 'code', evidenceRef: 'r1', facts });
  });

  it('verificationCompleted writes all required fields', async () => {
    const res: VerifierResult = {
      verdict: 'confirmed',
      type: 'payment',
      whatIsVisible: 'form',
      reason: 'why',
    };
    await createDecisionLogger(trace).verificationCompleted('n', res);
    const r = trace.getRecords()[0]!;
    expect(r.kind).toBe('verification');
    expect(r.detail).toEqual({
      nodeId: 'n',
      verdict: 'confirmed',
      reason: 'why',
      type: 'payment',
      whatIsVisible: 'form',
    });
  });

  it('handoffRequested writes all required fields', async () => {
    await createDecisionLogger(trace).handoffRequested('n', 'deviceVerification', 'hello');
    const r = trace.getRecords()[0]!;
    expect(r.kind).toBe('handoff');
    expect(r.detail).toEqual({
      nodeId: 'n',
      verifiedBlocker: 'deviceVerification',
      message: 'hello',
    });
  });

  it('ladderAdvanced writes all required fields', async () => {
    await createDecisionLogger(trace).ladderAdvanced('n', 'click', 'scroll', 'noProgress');
    const r = trace.getRecords()[0]!;
    expect(r.kind).toBe('ladder-advance');
    expect(r.detail).toMatchObject({
      nodeId: 'n',
      fromStep: 'click',
      step: 'scroll',
      toStep: 'scroll',
      cause: 'noProgress',
    });
  });

  it('records land in the JSONL run file', async () => {
    const log = createDecisionLogger(trace);
    await log.ladderAdvanced('n', 'wait', 'tryAnotherPath', 'exhausted');
    await log.handoffRequested('n', 'captcha', 'msg');
    const loaded = await loadTrace(dir, 'run_test');
    expect(loaded.map((r) => r.kind)).toEqual(['ladder-advance', 'handoff']);
    expect(loaded[1]!.detail).toMatchObject({ verifiedBlocker: 'captcha' });
  });
});

describe('redactSecrets', () => {
  it('redacts named secret keys at any depth', () => {
    const out = redactSecrets({
      apiKey: 'a',
      password: 'b',
      openAiApiKey: 'c',
      token: 'd',
      secret: 'e',
      userPassword: 'f',
      MY_SECRET_X: 'g',
      nested: { deep: [{ password: 'h', ok: 1 }] },
      keep: 'visible',
    });
    expect(out).toEqual({
      apiKey: '[redacted]',
      password: '[redacted]',
      openAiApiKey: '[redacted]',
      token: '[redacted]',
      secret: '[redacted]',
      userPassword: '[redacted]',
      MY_SECRET_X: '[redacted]',
      nested: { deep: [{ password: '[redacted]', ok: 1 }] },
      keep: 'visible',
    });
  });

  it('replaces data:image strings with placeholders', () => {
    const img = 'data:image/png;base64,' + 'A'.repeat(100);
    const out = redactSecrets({ shot: img, list: [img] });
    expect(JSON.stringify(out)).not.toContain('AAAA');
    expect(out.shot).not.toBe(img);
  });
});
