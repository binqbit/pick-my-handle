import { describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import { SandboxManager } from './manager.js';

const DATA = '/tmp/pmh-ws-test';
const m = new SandboxManager({ headed: false, dataDir: DATA });

describe('SandboxManager.profileDir(workspaceId)', () => {
  it('depends only on the workspace identifier', () => {
    expect(m.profileDir('alice')).toBe(resolve(DATA, 'profiles', 'alice'));
    expect(m.profileDir('alice')).toBe(m.profileDir('alice'));
    expect(m.profileDir('alice')).not.toBe(m.profileDir('bob'));
  });

  it('keeps the existing sanitization', () => {
    expect(m.profileDir('a/../b c')).toBe(resolve(DATA, 'profiles', 'a_.._b_c'));
  });
});
