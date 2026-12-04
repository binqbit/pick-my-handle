import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { AvailabilityReport } from './aggregator.js';

/**
 * Persists availability reports under <dataDir>/reports/ as JSON, so a search
 * result survives reloads and can be revisited. One file per (name, timestamp).
 */
export class ReportStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = resolve(dataDir, 'reports');
  }

  private fileFor(name: Handle, at: number): string {
    const safe = name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '_');
    return join(this.dir, `${safe}.${at}.json`);
  }

  async save(report: AvailabilityReport): Promise<string> {
    await mkdir(this.dir, { recursive: true });
    const path = this.fileFor(report.name, report.finishedAt);
    await writeFile(path, JSON.stringify(report, null, 2), 'utf8');
    return path;
  }

  async load(path: string): Promise<AvailabilityReport> {
    const raw = await readFile(path, 'utf8');
    return JSON.parse(raw) as AvailabilityReport;
  }

  async list(): Promise<string[]> {
    try {
      const entries = await readdir(this.dir);
      return entries.filter((e) => e.endsWith('.json')).map((e) => join(this.dir, e));
    } catch {
      return [];
    }
  }
}

type Handle = string;
