import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseAutoConsentCommand } from './autoConsentCommand.js';
import { SessionRegistry } from './sessionRegistry.js';

describe('parseAutoConsentCommand', () => {
  it.each([
    'accept terms for me',
    'Accept the terms on my behalf',
    'you can accept terms',
    'agree to terms for me',
    'auto-consent on',
    'enable autoconsent',
    'погоджуйся з умовами',
    'Погоджуйся з умовами, будь ласка',
    'приймай умови',
    'соглашайся с условиями',
  ])('"%s" -> on', (t) => {
    expect(parseAutoConsentCommand(t)).toBe('on');
  });

  it.each([
    'ask me before accepting terms',
    'Ask me first before accepting the terms',
    "don't accept terms",
    'stop accepting terms',
    'auto-consent off',
    'disable auto-consent',
    'не погоджуйся з умовами',
    'питай мене перед тим як погоджуватись',
    'не соглашайся с условиями',
  ])('"%s" -> off', (t) => {
    expect(parseAutoConsentCommand(t)).toBe('off');
  });

  it.each(['continue', 'stop', 'login: me pass: x', 'use the name Nightjar', 'terms', ''])(
    '"%s" -> null',
    (t) => {
      expect(parseAutoConsentCommand(t)).toBeNull();
    },
  );
});

describe('SessionRegistry.updateRunPreparation', () => {
  it('sets autoConsent in _run.json and keeps every other field', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pmh-run-'));
    await mkdir(join(dir, 'pipeline'), { recursive: true });
    const run = {
      handle: 'h',
      preparation: {
        email: 'gmail',
        profile: { brandName: 'B', birthDate: '2000-01-01' },
        emailLogin: 'x',
      },
      services: ['x'],
      domains: [],
      updatedAt: 1,
    };
    await writeFile(join(dir, 'pipeline', '_run.json'), JSON.stringify(run), 'utf8');
    const reg = new SessionRegistry(dir);

    expect(await reg.updateRunPreparation({ autoConsent: true })).toBe(true);
    const saved = JSON.parse(await readFile(join(dir, 'pipeline', '_run.json'), 'utf8'));
    expect(saved.preparation).toEqual({ ...run.preparation, autoConsent: true });
    expect(saved.handle).toBe('h');
    expect(saved.services).toEqual(['x']);

    await reg.updateRunPreparation({ autoConsent: false });
    expect((await reg.loadRun())!.preparation.autoConsent).toBe(false);
  });

  it('is a no-op without a saved run', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pmh-run-'));
    expect(await new SessionRegistry(dir).updateRunPreparation({ autoConsent: true })).toBe(false);
  });
});
