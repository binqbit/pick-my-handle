import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Handle, PreparationConfig, ServiceId } from '@pmh/core';

export type ResumeStage = 'registration' | 'brandSetup' | 'securitySetup';

/**
 * The parameters of the active pipeline run, persisted so the agent can rebuild
 * and RESUME the whole pipeline after a restart (its in-memory state is lost,
 * but this + the per-node sessions on disk are enough to reconstruct it).
 */
export interface RunState {
  handle: Handle;
  preparation: PreparationConfig;
  services: ServiceId[];
  domains: string[];
  updatedAt: number;
}

/** One recorded action the USER performed during a hand-off. */
export interface UserActionRecord {
  at: number;
  /** What the user was asked to do (the pause reason). */
  askedFor: string;
  /** Human note of what changed, derived by the agent on resume. */
  observed: string;
}

/**
 * Durable record of one registration node (service/email/registrar) for a given
 * brand handle. Persisted to <dataDir>/pipeline/ so the agent survives a restart
 * or crash: it knows which sessions are authenticated, which accounts already
 * exist, the stage each node stopped at, and what the user did during hand-offs.
 */
export interface NodeSession {
  /** handle the pipeline is registering (brand name). */
  handle: Handle;
  /** stable node id (e.g. "foundation:email", "service:github"). */
  nodeId: string;
  /** view key used to open a live session (service id or node id). */
  viewKey: string;
  kind: 'email' | 'registrar' | 'service';
  displayName: string;

  /** Playwright storageState (cookies + localStorage) for session reuse. */
  storageState?: unknown;
  /** Last URL open in the session (for resume navigation). */
  lastUrl?: string;

  /** The agent has a signed-in session here (reusable for codes / SSO). */
  authenticated: boolean;
  /** A real account already exists for this handle+service. */
  accountExists: boolean;
  /** Where to resume. */
  resumeStage: ResumeStage;

  /** Agent-generated credentials (login + password) for export. */
  login?: string;
  password?: string;
  /**
   * Email node only: the mailbox login the node actually signed in with
   * (Preparation or chat credentials). Unlike `login` (which defaults to the
   * brand handle), this is never guessed.
   */
  mailboxLogin?: string;

  /** Chronological log of what the USER did during hand-offs. */
  userActions: UserActionRecord[];

  /**
   * Epoch ms before which the node must not be opened, navigated or driven
   * (Backoff_Window after a Rate_Limit_Signal). Absent or null when not limited.
   */
  rateLimitedUntil?: number | null;
  /** The rate-limit reason shown with the node while the backoff lasts. */
  rateLimitReason?: string | null;

  updatedAt: number;
}

/**
 * Loads/saves NodeSessions on disk and keeps an in-memory cache. One file per
 * (handle, nodeId). Secrets: storageState + password ARE persisted here because
 * this is the agent's private working store on the user's own machine (never
 * exported); the secret-free export is produced separately by the Registry.
 */
export class SessionRegistry {
  private readonly dir: string;
  private readonly cache = new Map<string, NodeSession>();

  constructor(dataDir: string) {
    this.dir = resolve(dataDir, 'pipeline');
  }

  private key(handle: Handle, nodeId: string): string {
    return `${handle}::${nodeId}`;
  }

  private fileFor(handle: Handle, nodeId: string): string {
    const safe = `${handle}__${nodeId}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
    return join(this.dir, `${safe}.json`);
  }

  private get runFile(): string {
    return join(this.dir, '_run.json');
  }

  /** Persist the active run's parameters (for rebuild-after-restart). */
  async saveRun(run: Omit<RunState, 'updatedAt'>): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(
      this.runFile,
      JSON.stringify({ ...run, updatedAt: Date.now() }, null, 2),
      'utf8',
    );
  }

  /**
   * Merge a patch into the saved run's `preparation`, keeping every other field.
   * No-op (returns false) when there is no saved run.
   */
  async updateRunPreparation(patch: Partial<PreparationConfig>): Promise<boolean> {
    const run = await this.loadRun();
    if (!run) return false;
    const { updatedAt: _ignored, ...rest } = run;
    await this.saveRun({ ...rest, preparation: { ...run.preparation, ...patch } });
    return true;
  }

  /** Load the last active run, if any. */
  async loadRun(): Promise<RunState | null> {
    try {
      return JSON.parse(await readFile(this.runFile, 'utf8')) as RunState;
    } catch {
      return null;
    }
  }

  /** Get the in-memory session, loading from disk on first access. */
  async get(handle: Handle, nodeId: string): Promise<NodeSession | undefined> {
    const k = this.key(handle, nodeId);
    const cached = this.cache.get(k);
    if (cached) return cached;
    try {
      const raw = await readFile(this.fileFor(handle, nodeId), 'utf8');
      const parsed = JSON.parse(raw) as NodeSession;
      this.cache.set(k, parsed);
      return parsed;
    } catch {
      return undefined;
    }
  }

  /** Create-or-update a node session, merging a partial patch, then persist. */
  async upsert(
    handle: Handle,
    nodeId: string,
    patch: Partial<NodeSession> & Pick<NodeSession, 'viewKey' | 'kind' | 'displayName'>,
  ): Promise<NodeSession> {
    const existing = await this.get(handle, nodeId);
    // Drop undefined values from the patch so they can't clobber saved fields
    // (e.g. a later save with no password must not erase a stored password).
    const cleanPatch = Object.fromEntries(
      Object.entries(patch).filter(([, v]) => v !== undefined),
    ) as Partial<NodeSession>;
    const merged: NodeSession = {
      handle,
      nodeId,
      // Identity fields always come from the (required) patch.
      viewKey: patch.viewKey,
      kind: patch.kind,
      displayName: patch.displayName,
      authenticated: false,
      accountExists: false,
      resumeStage: 'registration',
      ...existing,
      ...cleanPatch,
      // userActions is appended (via recordUserAction), never replaced by patch.
      userActions: existing?.userActions ?? [],
      updatedAt: Date.now(),
    };
    this.cache.set(this.key(handle, nodeId), merged);
    await this.persist(merged);
    return merged;
  }

  /** Append a user-action record (what the human did during a hand-off). */
  async recordUserAction(handle: Handle, nodeId: string, rec: UserActionRecord): Promise<void> {
    const s = await this.get(handle, nodeId);
    if (!s) return;
    s.userActions.push(rec);
    s.updatedAt = Date.now();
    this.cache.set(this.key(handle, nodeId), s);
    await this.persist(s);
  }

  /** All sessions for a handle that currently hold an authenticated login. */
  async authenticatedSessions(handle: Handle): Promise<NodeSession[]> {
    const all = await this.listForHandle(handle);
    return all.filter((s) => s.authenticated);
  }

  /** All persisted sessions for a handle (cache + disk). */
  async listForHandle(handle: Handle): Promise<NodeSession[]> {
    const out = new Map<string, NodeSession>();
    try {
      const entries = await readdir(this.dir);
      for (const e of entries) {
        if (!e.endsWith('.json')) continue;
        try {
          const s = JSON.parse(await readFile(join(this.dir, e), 'utf8')) as NodeSession;
          if (s.handle === handle) out.set(s.nodeId, s);
        } catch {
          /* skip corrupt */
        }
      }
    } catch {
      /* no dir yet */
    }
    // Overlay in-memory (fresher) copies.
    for (const s of this.cache.values()) if (s.handle === handle) out.set(s.nodeId, s);
    return [...out.values()];
  }

  private async persist(s: NodeSession): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(this.fileFor(s.handle, s.nodeId), JSON.stringify(s, null, 2), 'utf8');
  }
}
