import { mkdir, writeFile, readFile, readdir, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { AutomationCheckpoint, ServiceId } from '@pmh/core';

/**
 * Persists automation checkpoints (step cursor + storageState snapshot +
 * idempotency marker + pending-human state) under <dataDir>/sessions/.
 *
 * Keyed by idempotencyKey so a reload resumes the SAME task rather than
 * starting a new registration (design Property 3). Non-secret captured values
 * may be stored; secrets never are (enforced by the caller).
 */
export class CheckpointStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = resolve(dataDir, 'sessions');
  }

  private fileFor(service: ServiceId, idempotencyKey: string): string {
    const safe = `${service}__${idempotencyKey}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
    return join(this.dir, `${safe}.json`);
  }

  async save(cp: AutomationCheckpoint): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(
      this.fileFor(cp.service, cp.idempotencyKey),
      JSON.stringify(cp, null, 2),
      'utf8',
    );
  }

  async load(service: ServiceId, idempotencyKey: string): Promise<AutomationCheckpoint | null> {
    try {
      const raw = await readFile(this.fileFor(service, idempotencyKey), 'utf8');
      return JSON.parse(raw) as AutomationCheckpoint;
    } catch {
      return null;
    }
  }

  async remove(service: ServiceId, idempotencyKey: string): Promise<void> {
    try {
      await unlink(this.fileFor(service, idempotencyKey));
    } catch {
      // already gone
    }
  }

  async list(): Promise<AutomationCheckpoint[]> {
    try {
      const entries = await readdir(this.dir);
      const out: AutomationCheckpoint[] = [];
      for (const e of entries) {
        if (!e.endsWith('.json')) continue;
        try {
          out.push(JSON.parse(await readFile(join(this.dir, e), 'utf8')) as AutomationCheckpoint);
        } catch {
          // skip corrupt file
        }
      }
      return out;
    } catch {
      return [];
    }
  }
}
