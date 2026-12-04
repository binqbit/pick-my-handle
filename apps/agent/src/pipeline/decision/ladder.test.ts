import { describe, expect, it } from 'vitest';
import {
  LADDER_ORDER,
  advance,
  currentStep,
  initLadder,
  isExhausted,
  pickAnotherOption,
  recordAttempt,
  restart,
  wouldRepeatFailedAction,
  type LadderState,
} from './ladder.js';
import type { FormActionCmd, InteractableSnapshot } from './types.js';

type Item = InteractableSnapshot['items'][number];
const item = (ref: string, label: string, extra: Partial<Item> = {}): Item => ({
  ref,
  kind: 'button',
  label,
  ...extra,
});

describe('ladder step ordering', () => {
  it('defines the order click, scroll, wait, tryAnotherPath, useAnotherOption', () => {
    expect([...LADDER_ORDER]).toEqual([
      'click',
      'scroll',
      'wait',
      'tryAnotherPath',
      'useAnotherOption',
    ]);
  });

  it('walks through the steps in order via advance', () => {
    let s = initLadder('sig');
    const seen = [currentStep(s)];
    for (let i = 0; i < 4; i++) {
      s = advance(s, 'sig');
      seen.push(currentStep(s));
    }
    expect(seen).toEqual([...LADDER_ORDER]);
    expect(isExhausted(s)).toBe(false);
  });
});

describe('exhaustion', () => {
  it('is exhausted after advancing past the last step and clamps currentStep', () => {
    let s = initLadder('sig');
    for (let i = 0; i < LADDER_ORDER.length; i++) s = advance(s, 'sig');
    expect(isExhausted(s)).toBe(true);
    expect(currentStep(s)).toBe('useAnotherOption');
    expect(advance(s, 'sig').stepIndex).toBe(LADDER_ORDER.length);
  });

  it('clamps a negative index to the first step', () => {
    const s: LadderState = { ...initLadder('sig'), stepIndex: -3 };
    expect(currentStep(s)).toBe('click');
  });
});

describe('advance vs restart', () => {
  it('restart returns to step 0 with a fresh state', () => {
    let s = initLadder('a');
    s = recordAttempt(s, { kind: 'click', ref: 'r1' }, false);
    s = advance(s, 'a');
    const r = restart(s, 'b');
    expect(r).toEqual({ stepIndex: 0, attemptedActions: [], signatureAtStepStart: 'b' });
  });
});

describe('attempted actions and signature', () => {
  const failed: FormActionCmd = { kind: 'click', ref: 'r1' };

  it('resets attempts when the signature changes', () => {
    const s = recordAttempt(initLadder('a'), failed, false);
    const next = advance(s, 'b');
    expect(next.attemptedActions).toEqual([]);
    expect(next.signatureAtStepStart).toBe('b');
  });

  it('keeps attempts when the signature repeats', () => {
    const s = recordAttempt(initLadder('a'), failed, false);
    const next = advance(s, 'a');
    expect(next.attemptedActions).toEqual([failed]);
    expect(next.stepIndex).toBe(1);
  });

  it('does not mutate the input state', () => {
    const s = initLadder('a');
    advance(s, 'b');
    recordAttempt(s, failed, false);
    expect(s).toEqual({ stepIndex: 0, attemptedActions: [], signatureAtStepStart: 'a' });
  });
});

describe('recordAttempt', () => {
  const act: FormActionCmd = { kind: 'fill', ref: 'r1', value: 'x' };

  it('stores a non-progressed action', () => {
    const s = recordAttempt(initLadder('a'), act, false);
    expect(s.attemptedActions).toEqual([act]);
  });

  it('ignores progressed actions and undefined actions', () => {
    const s = initLadder('a');
    expect(recordAttempt(s, act, true)).toBe(s);
    expect(recordAttempt(s, undefined, false)).toBe(s);
  });

  it('does not duplicate an identical action', () => {
    const s1 = recordAttempt(initLadder('a'), act, false);
    const s2 = recordAttempt(s1, { ...act }, false);
    expect(s2).toBe(s1);
    expect(s2.attemptedActions).toHaveLength(1);
  });

  it('stores actions that differ in kind, ref or value', () => {
    let s = recordAttempt(initLadder('a'), act, false);
    s = recordAttempt(s, { ...act, value: 'y' }, false);
    s = recordAttempt(s, { ...act, ref: 'r2' }, false);
    s = recordAttempt(s, { ...act, kind: 'select' }, false);
    expect(s.attemptedActions).toHaveLength(4);
  });
});

describe('wouldRepeatFailedAction', () => {
  it('matches on kind, ref and value', () => {
    const s = recordAttempt(initLadder('a'), { kind: 'fill', ref: 'r1', value: 'x' }, false);
    expect(wouldRepeatFailedAction(s, { kind: 'fill', ref: 'r1', value: 'x' })).toBe(true);
    expect(wouldRepeatFailedAction(s, { kind: 'fill', ref: 'r1', value: 'y' })).toBe(false);
    expect(wouldRepeatFailedAction(s, { kind: 'fill', ref: 'r2', value: 'x' })).toBe(false);
    expect(wouldRepeatFailedAction(s, { kind: 'click', ref: 'r1', value: 'x' })).toBe(false);
  });

  it('treats missing ref/value as empty strings', () => {
    const s = recordAttempt(initLadder('a'), { kind: 'scroll' }, false);
    expect(wouldRepeatFailedAction(s, { kind: 'scroll', ref: '', value: '' })).toBe(true);
    expect(wouldRepeatFailedAction(s, { kind: 'scroll', dy: 100 })).toBe(true);
    expect(wouldRepeatFailedAction(s, { kind: 'scroll', ref: 'r1' })).toBe(false);
  });

  it('is false on an empty list', () => {
    expect(wouldRepeatFailedAction(initLadder('a'), { kind: 'click', ref: 'r1' })).toBe(false);
  });
});

describe('pickAnotherOption', () => {
  it('prefers email over google/apple/phone regardless of order', () => {
    const google = item('g', 'Continue with Google');
    const email = item('e', 'Use Email instead');
    expect(pickAnotherOption([google, email])).toBe(email);
  });

  it('falls back to google, apple or phone when no email', () => {
    const apple = item('a', 'Sign in with Apple');
    expect(pickAnotherOption([item('x', 'Help'), apple])).toBe(apple);
    const phone = item('p', 'Use phone number');
    expect(pickAnotherOption([phone])).toBe(phone);
  });

  it('ignores disabled and non-button items', () => {
    const items = [
      item('e1', 'Email', { disabled: true }),
      item('e2', 'Email', { kind: 'input' }),
      item('g', 'Google', { disabled: true }),
    ];
    expect(pickAnotherOption(items)).toBeUndefined();
  });

  it('returns undefined when nothing matches', () => {
    expect(pickAnotherOption([])).toBeUndefined();
    expect(pickAnotherOption([item('x', 'Next'), item('y', 'Cancel')])).toBeUndefined();
  });
});
