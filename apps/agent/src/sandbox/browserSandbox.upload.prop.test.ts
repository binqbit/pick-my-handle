/**
 * Property 15: the temporary avatar file is deleted after an `upload` action.
 *
 * **Validates: Requirements 6.3**
 */
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import type { BrandAvatar } from '@pmh/core';
import { uploadAvatarFile } from './browserSandbox.js';

const root = mkdtempSync(join(tmpdir(), 'pmh-upload-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const avatarArb: fc.Arbitrary<BrandAvatar> = fc.record({
  mime: fc.constantFrom('image/png' as const, 'image/jpeg' as const),
  dataBase64: fc
    .uint8Array({ minLength: 1, maxLength: 256 })
    .map((b) => Buffer.from(b).toString('base64')),
  source: fc.constantFrom('generated' as const, 'custom' as const),
});

function leftovers(): string[] {
  const tmp = join(root, 'tmp');
  return existsSync(tmp) ? readdirSync(tmp) : [];
}

describe('Property 15: avatar temp file cleanup', () => {
  it('removes the temp file whether setInputFiles succeeds or fails', async () => {
    await fc.assert(
      fc.asyncProperty(avatarArb, fc.boolean(), async (avatar, fail) => {
        let seen: string | null = null;
        let existedDuringCall = false;
        let content: Buffer | null = null;
        const res = await uploadAvatarFile(
          async (path) => {
            seen = path;
            existedDuringCall = existsSync(path);
            content = Buffer.from(await readFile(path));
            if (fail) throw new Error('setInputFiles failed');
          },
          avatar,
          root,
        );
        expect(res.ok).toBe(!fail);
        expect(seen).not.toBeNull();
        expect(existedDuringCall).toBe(true);
        expect(content!.toString('base64')).toBe(avatar.dataBase64);
        expect(existsSync(seen!)).toBe(false);
        expect(leftovers()).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });
});
