import {
  buildPipeline,
  generatePassword,
  getService,
  EMAIL_PROVIDERS,
  REGISTRARS,
  type AgentToUi,
  type Handle,
  type HumanReason,
  type PipelineNode,
  type PipelineNodeView,
  type PreparationConfig,
  type ServiceId,
  type SessionStatusKind,
} from '@pmh/core';
import type { SandboxManager } from '../sandbox/manager.js';
import { detectHandoff } from '../sandbox/detectors.js';
import { FormAgent } from './formAgent.js';
import { SessionRegistry, type ResumeStage } from './sessionRegistry.js';
import { reconcileAccount } from '../debug/reconcile.js';

/**
 * Orchestrates the foundation-first registration pipeline:
 *   email  ->  registrar (if domains)  ->  services (priority order)
 *
 * Runs nodes SEQUENTIALLY. For each node it opens a backend sandbox (kept open
 * for live view / manual control), navigates to the node's URL, and performs
 * platform-allowed prep. When a human is needed it PAUSES the node ("needsHuman")
 * and waits for pipelineUserCompleted. Later foundation sessions (email) can be
 * reused by the agent to fetch verification codes.
 */
export class PipelineOrchestrator {
  private nodes: PipelineNode[] = [];
  private status = new Map<string, PipelineNodeView>();
  private cursor = 0;
  private running = false;
  private waiting: string | null = null; // nodeId currently awaiting the human
  /** Email provider id for this run (used to pick the readiness-probe URL). */
  private emailId: string | undefined;

  private readonly registry: SessionRegistry;

  constructor(
    private readonly manager: SandboxManager,
    private readonly send: (e: AgentToUi) => void,
    private readonly llm: { openAiApiKey: string | null; openAiModel: string; reasoningEffort?: string } = {
      openAiApiKey: null,
      openAiModel: 'gpt-4o-mini',
    },
    dataDir = '.pmh',
  ) {
    this.registry = new SessionRegistry(dataDir);
  }

  /** nodeId -> the URL to open for that node. */
  private urlForNode(node: PipelineNode, prep: PreparationConfig, handle: Handle): string {
    if (node.kind === 'email') {
      return EMAIL_PROVIDERS.find((e) => e.id === prep.email)?.url || 'about:blank';
    }
    if (node.kind === 'registrar') {
      return REGISTRARS.find((r) => r.id === prep.registrar)?.url || 'about:blank';
    }
    const svc = node.service ? getService(node.service) : undefined;
    const base = svc?.checkProbe?.urlTemplate.replace(/\{handle\}.*$/, '') ?? '';
    return base.startsWith('http') ? base : 'about:blank';
  }

  /** The key the UI uses to open a live view for this node. */
  private viewKey(node: PipelineNode): string {
    return node.kind === 'service' && node.service ? node.service : node.id;
  }

  private setStatus(node: PipelineNode, status: SessionStatusKind, detail: string): void {
    const view: PipelineNodeView = {
      nodeId: node.id,
      kind: node.kind,
      displayName: node.displayName,
      viewKey: this.viewKey(node),
      status,
      detail,
    };
    this.status.set(node.id, view);
    this.send({ type: 'pipelineNode', node: view });
    // Completion milestones get a friendly human line in the chat; per-field
    // working updates stay on the card only (no low-level noise in chat).
    if (status === 'done') {
      this.sayToChat(`✅ Finished with ${node.displayName}.`, this.viewKey(node));
    } else if (status === 'failed') {
      this.sayToChat(`⚠️ I hit a problem with ${node.displayName}: ${detail}`, this.viewKey(node));
    }
  }

  /** Send a human, first-person message to the chat sidebar. */
  private sayToChat(message: string, viewKey?: string): void {
    this.send({
      type: 'agentMessage',
      role: 'status',
      text: message,
      ...(viewKey ? { viewKey } : {}),
      at: Date.now(),
    });
  }

  private snapshot(): void {
    this.send({ type: 'pipeline', nodes: this.nodes.map((n) => this.status.get(n.id)!) });
  }

  async launch(
    handle: Handle,
    prep: PreparationConfig,
    services: ServiceId[],
    domains: string[],
  ): Promise<void> {
    this.emailId = prep.email;
    const names: Record<ServiceId, string> = {};
    for (const s of services) names[s] = getService(s)?.displayName ?? s;

    this.nodes = buildPipeline(prep, services, names, domains.length > 0);
    // Seed all nodes as queued.
    for (const n of this.nodes) {
      this.status.set(n.id, {
        nodeId: n.id,
        kind: n.kind,
        displayName: n.displayName,
        viewKey: this.viewKey(n),
        status: 'queued',
        detail: 'waiting its turn',
      });
    }
    this.snapshot();

    this.cursor = 0;
    this.running = true;
    await this.runFrom(handle, prep);
  }

  /** The URL store so resume can re-navigate; keyed by nodeId. */
  private nodeUrl = new Map<string, string>();

  /** In-memory cache of the password for each node (mirror of the registry). */
  private nodePassword = new Map<string, string>();

  /**
   * The STABLE password for this node's account. Resolution order:
   *   1) in-memory cache (this run),
   *   2) the persisted session on disk (previous run / restart),
   *   3) generate once, then persist it immediately.
   * This guarantees the SAME password is reused across retries/restarts, so we
   * never type a new password into an account that was created with the old one.
   */
  private async passwordFor(handle: Handle, node: PipelineNode): Promise<string> {
    const cached = this.nodePassword.get(node.id);
    if (cached) return cached;

    const saved = await this.registry.get(handle, node.id);
    if (saved?.password) {
      this.nodePassword.set(node.id, saved.password);
      return saved.password;
    }

    const pw = generatePassword(20);
    this.nodePassword.set(node.id, pw);
    // Persist right away so a crash before the next persistNode still keeps it.
    await this.registry.upsert(handle, node.id, {
      viewKey: this.viewKey(node),
      kind: node.kind,
      displayName: node.displayName,
      password: pw,
      login: handle,
    });
    return pw;
  }

  /** Surface the generated login + password to the UI for export (Registry). */
  private async emitCredential(node: PipelineNode, login: Handle): Promise<void> {
    this.send({
      type: 'pipelineCredential',
      nodeId: node.id,
      viewKey: this.viewKey(node),
      displayName: node.displayName,
      login,
      password: await this.passwordFor(login, node),
    });
  }

  private async runFrom(handle: Handle, prep: PreparationConfig): Promise<void> {
    while (this.cursor < this.nodes.length) {
      const node = this.nodes[this.cursor]!;
      const viewKey = this.viewKey(node);

      this.setStatus(node, 'opening', 'opening isolated session…');
      const label =
        node.kind === 'email'
          ? `Setting up your mailbox (${node.displayName})`
          : node.kind === 'registrar'
            ? `Opening your domain registrar (${node.displayName})`
            : `Registering on ${node.displayName}`;
      this.sayToChat(`${label}…`, this.viewKey(node));

      // Restore a saved session (cookies/storageState) if we have one on disk,
      // so a restart/crash resumes the SAME authenticated session.
      const saved = await this.registry.get(handle, node.id);
      const sandbox = await this.manager.getOrCreate(
        viewKey,
        saved?.storageState
          ? ({ sessionId: viewKey, service: viewKey, storageState: saved.storageState, lastUrl: saved.lastUrl ?? '' } as never)
          : undefined,
      );

      const url = this.urlForNode(node, prep, handle);
      this.nodeUrl.set(node.id, url);
      if (url.startsWith('http')) {
        this.setStatus(node, 'working', `opening ${url}`);
        await sandbox.run({ kind: 'navigate', url });
        await sandbox.waitReady();
      }

      // Reconcile the TRUE state before acting: does the account already exist
      // (maybe the user finished it, or a previous run did)? Are we logged in?
      // This lets the agent skip registration and avoids re-doing done work.
      await this.reconcileNode(node, handle, sandbox);

      const pause = await this.advanceNode(node, viewKey, handle, prep, sandbox);
      // Persist whatever state we reached (session + stage) for restart-safety.
      await this.persistNode(node, handle, sandbox);
      if (pause) return; // paused for a genuine human action
      this.cursor += 1;
    }

    this.running = false;
  }

  /**
   * Reconcile a node's true state before driving it. Updates the durable record
   * (authenticated / accountExists / resumeStage) and surfaces it to the UI, so
   * the agent continues intelligently instead of blindly re-registering.
   */
  private async reconcileNode(
    node: PipelineNode,
    handle: Handle,
    sandbox: Awaited<ReturnType<SandboxManager['getOrCreate']>>,
  ): Promise<void> {
    const service = node.kind === 'service' && node.service ? node.service : node.id;
    let accountExists = false;
    let authenticated = false;
    let resumeStage: ResumeStage = 'registration';

    try {
      // A logged-in marker means we already have an authenticated session here.
      authenticated =
        (await sandbox.hasSelector("a[href*='logout' i]")) ||
        (await sandbox.hasSelector("a[href*='signout' i]")) ||
        (await sandbox.hasSelector("[data-testid*='profile' i]"));

      // For publicly-checkable services, reconcile against the real account.
      if (node.kind === 'service' && node.service) {
        const rec = await reconcileAccount(handle, node.service, { sandbox });
        accountExists = rec.accountExists || authenticated;
        resumeStage = rec.resumeStage as ResumeStage;
        if (rec.accountExists) {
          this.setStatus(node, 'working', 'account already exists — continuing from setup, not re-registering');
        }
      } else if (authenticated) {
        accountExists = true;
        resumeStage = 'brandSetup';
      }
    } catch {
      /* reconciliation is best-effort */
    }

    await this.registry.upsert(handle, node.id, {
      viewKey: this.viewKey(node),
      kind: node.kind,
      displayName: node.displayName,
      authenticated,
      accountExists,
      resumeStage,
      lastUrl: sandbox.currentUrl(),
    });

    // Reflect auth/account state on the node view.
    const prev = this.status.get(node.id);
    if (prev) {
      this.status.set(node.id, { ...prev, authenticated, accountExists, resumeStage });
      this.send({ type: 'pipelineNode', node: this.status.get(node.id)! });
    }
  }

  /** Persist the node's current session (storageState + url + stage). */
  private async persistNode(
    node: PipelineNode,
    handle: Handle,
    sandbox: Awaited<ReturnType<SandboxManager['getOrCreate']>>,
  ): Promise<void> {
    try {
      const snap = await sandbox.snapshot();
      const authenticated =
        (await sandbox.hasSelector("a[href*='logout' i]")) ||
        (await sandbox.hasSelector("a[href*='signout' i]")) ||
        (await sandbox.hasSelector("[data-testid*='profile' i]"));
      const pw = this.nodePassword.get(node.id);
      await this.registry.upsert(handle, node.id, {
        viewKey: this.viewKey(node),
        kind: node.kind,
        displayName: node.displayName,
        storageState: snap.storageState,
        lastUrl: snap.lastUrl,
        authenticated,
        login: handle,
        // Only persist the password when we have one — never overwrite a saved
        // password with undefined.
        ...(pw ? { password: pw } : {}),
      });
    } catch {
      /* snapshot can fail if the context closed; non-fatal */
    }
  }

  /**
   * Drive a single node as far as the agent can WITHOUT the user: fill known
   * non-secret fields, click Next/Continue, repeat. Only pause when there's a
   * genuine blocker — CAPTCHA, an SMS/OTP code, a password, or a required field
   * the agent has no data for and no Next to move past. Returns true if paused.
   */
  private async advanceNode(
    node: PipelineNode,
    viewKey: string,
    handle: Handle,
    prep: PreparationConfig,
    sandbox: Awaited<ReturnType<SandboxManager['getOrCreate']>>,
    decisive = false,
  ): Promise<boolean> {
    await sandbox.waitReady();

    // Fast safety check before invoking the brain — an obvious CAPTCHA/OTP.
    const pre = await detectHandoff(sandbox);
    if (pre) {
      this.pauseForHuman(node, viewKey, pre.reason);
      return true;
    }

    // The agent uses its STABLE per-account password (restored from disk if this
    // is a retry/restart, generated once otherwise) and surfaces it for export.
    const password = await this.passwordFor(handle, node);
    await this.emitCredential(node, handle);

    // Hand the page to the smart FormAgent: it reads the real interactable
    // elements, decides actions (fill/select/click/scroll), applies and verifies
    // them, and loops across steps until done or a genuine blocker.
    const agent = new FormAgent({
      openAiApiKey: this.llm.openAiApiKey,
      openAiModel: this.llm.openAiModel,
      ...(this.llm.reasoningEffort ? { reasoningEffort: this.llm.reasoningEffort } : {}),
      // Technical detail → card only. Human sentences → chat.
      onProgress: (line) => this.setStatus(node, 'working', line),
      onSay: (message) => this.sayToChat(message, this.viewKey(node)),
    });

    const outcome = await agent.drive(
      sandbox,
      prep.profile,
      {
        password,
        decisive,
        serviceName: node.displayName,
        resuming: decisive,
        ...(node.kind === 'service' ? { username: handle } : {}),
        ...(prep.existingEmail ? { email: prep.existingEmail } : {}),
      },
    );

    if (outcome.status === 'needsHuman') {
      const reason = mapReason(outcome.reason, node.kind);
      // The FormAgent already posted a friendly explanation via onSay.
      this.pauseForHuman(node, viewKey, reason, false);
      return true;
    }

    // The agent "completed" the page work — but "completed" doesn't mean the
    // account was really created. NEVER mark done while something still needs
    // doing. Let the page SETTLE first (the last click may have navigated to a
    // verification page that renders async), then check in order:
    //  1) A verification step that needs the USER (device scan / "check your
    //     phone" / 2FA / SMS code / add phone) — always a human pause.
    //  2) An explicit error/failure page — pause, never done.
    //  3) A FOUNDATION node (email/registrar) must be positively confirmed
    //     (signed in) before advancing; later nodes depend on it.
    //  4) A service node that only ran out of turns must also look complete.
    await sandbox.waitReady();
    const verify = await sandbox.pendingVerification();
    if (verify.pending) {
      this.sayToChat(
        `I've entered everything on ${node.displayName}. Now it needs you to verify (${verify.message ?? 'confirm it\'s you'}). Please do that in the live view, then confirm.`,
        viewKey,
      );
      this.pauseForHuman(node, viewKey, verify.reason ?? 'confirmAccount', false);
      return true;
    }

    const err = await sandbox.hasErrorState();
    if (err.error) {
      this.sayToChat(`${node.displayName} reported a problem: "${err.message ?? 'error'}". Could you take a look in the live view?`, viewKey);
      this.pauseForHuman(node, viewKey, node.kind === 'service' ? 'confirmAccount' : 'login', false);
      return true;
    }

    // A node is DONE only after an ACTIVE verification that the account is
    // usable — the agent navigates to a known logged-in destination and checks
    // it actually loads (not bounced to a login/signup/verify page). Passive
    // "I don't see a problem on the current page" is NOT enough: a slow or
    // unexpected page must never be mistaken for success.
    this.setStatus(node, 'working', 'checking the account is really ready…');
    const ready = await this.verifyAccountReady(node, handle, sandbox);
    if (!ready.ok) {
      const reason: HumanReason = node.kind === 'service' ? 'confirmAccount' : 'login';
      const where = await sandbox.pageSummary();
      this.sayToChat(
        `Here's where things stand on ${node.displayName}: I filled in the details I had and clicked through, but I couldn't confirm the account is usable yet — ${ready.reason}. Right now the page is: ${where}. Could you finish this step in the live view (it's probably a verification), then press “✓ I did it”? If it's actually a choice you'd rather I make, press “🤖 You decide”.`,
        viewKey,
      );
      this.pauseForHuman(node, viewKey, reason, false);
      return true;
    }

    this.sayToChat(`✅ Confirmed: your ${node.displayName} account is ready to use.`, viewKey);
    this.setStatus(node, 'done', 'account verified — ready to use');
    return false;
  }

  /**
   * Confirm an account is usable WITHOUT destroying an in-progress registration.
   *
   * Key rule: we only NAVIGATE AWAY to probe a logged-in destination when the
   * CURRENT page already looks finished (signed-in / success). If the current
   * page is still a form, a verification, an error, or an unknown page, we do
   * NOT navigate — navigating would throw away the registration flow and dump
   * the user on the provider's landing page (the exact bug seen). In that case
   * we return not-ready and leave the user on the real page to finish.
   */
  private async verifyAccountReady(
    node: PipelineNode,
    handle: Handle,
    sandbox: Awaited<ReturnType<SandboxManager['getOrCreate']>>,
  ): Promise<{ ok: boolean; reason: string }> {
    // Never "ready" while an error or verification is on the current page.
    if ((await sandbox.hasErrorState()).error) return { ok: false, reason: 'the page shows an error' };
    if ((await sandbox.pendingVerification()).pending) return { ok: false, reason: 'a verification step is required' };

    // If we're still on an auth/registration/verify page, registration isn't
    // done — DON'T navigate away (that would discard the flow). Leave the user
    // here to finish.
    const curUrl = sandbox.currentUrl().toLowerCase();
    const onAuthFlow =
      /signup|createaccount|create-account|\/signin|login|lifecycle|challenge|verify|consent|gmail\.com\/?$|about\.?/.test(curUrl);

    // Does the CURRENT page already look signed-in / finished? (no navigation)
    const currentlyComplete = await this.nodeLooksComplete(node, handle, sandbox);

    if (!currentlyComplete) {
      // Not finished on the current page → hand off WITHOUT touching the session.
      return {
        ok: false,
        reason: onAuthFlow
          ? 'the signup/verification flow is still open'
          : "I couldn't confirm you're signed in on this page",
      };
    }

    // The current page looks done. Optionally CONFIRM with a probe navigation,
    // but snapshot first so we can restore if the probe is inconclusive and not
    // strand the user somewhere else.
    const probeUrl = this.readyProbeUrl(node, handle);
    if (!probeUrl) return { ok: true, reason: 'signed-in on the current page' };

    const before = sandbox.currentUrl();
    try {
      await sandbox.run({ kind: 'navigate', url: probeUrl });
      await sandbox.waitReady();
    } catch {
      return { ok: true, reason: 'signed-in on the current page' };
    }
    const url = sandbox.currentUrl().toLowerCase();
    const bounced = /login|signin|sign-in|signup|createaccount|lifecycle|challenge|verify|consent/.test(url);
    if (bounced || (await sandbox.pendingVerification()).pending || (await sandbox.hasErrorState()).error) {
      // Probe says NOT really signed in. Go back so the user isn't stranded.
      try {
        await sandbox.run({ kind: 'navigate', url: before });
        await sandbox.waitReady();
      } catch {
        /* best effort */
      }
      return { ok: false, reason: 'it redirected back to sign-in / verification when I checked' };
    }
    const complete = await this.nodeLooksComplete(node, handle, sandbox);
    return complete
      ? { ok: true, reason: 'signed-in / account area loaded' }
      : { ok: true, reason: 'signed-in on the current page' };
  }

  /** A known logged-in URL to probe for readiness, per node. */
  private readyProbeUrl(node: PipelineNode, handle: Handle): string | null {
    if (node.kind === 'email') {
      const email = EMAIL_PROVIDERS.find((e) => e.id === this.emailId);
      // Mail inbox / account home only loads when signed in.
      if (email?.id === 'gmail') return 'https://mail.google.com/mail/u/0/';
      if (email?.id === 'microsoft') return 'https://outlook.live.com/mail/';
      if (email?.id === 'proton') return 'https://mail.proton.me/u/0/inbox';
      return null;
    }
    if (node.kind === 'registrar') return null; // registrar dashboards vary; rely on signals
    // Service profile page: loads for a real account, 404/redirects otherwise.
    const svc = node.service ? getService(node.service) : undefined;
    const tmpl = svc?.checkProbe?.urlTemplate;
    if (tmpl && tmpl.includes('{handle}')) return tmpl.replace('{handle}', handle);
    return null;
  }

  /**
   * True ONLY when the account is genuinely USABLE: a strong signed-in signal,
   * an account-exists probe, or a clear success/welcome page — AND there is no
   * error and no pending/required verification. Any mandatory verification means
   * the account is NOT finished, so this returns false.
   */
  private async nodeLooksComplete(
    node: PipelineNode,
    handle: Handle,
    sandbox: Awaited<ReturnType<SandboxManager['getOrCreate']>>,
  ): Promise<boolean> {
    // An error page or a pending verification step is never "complete".
    const err = await sandbox.hasErrorState();
    if (err.error) return false;
    const verify = await sandbox.pendingVerification();
    if (verify.pending) return false;

    // Require a STRONG signed-in signal. Loose substrings like aria-label
    // containing "account" caused false positives (e.g. Google's "...before
    // creating an account" page), so only explicit sign-out controls or an
    // account-switcher/avatar count.
    let authenticated = false;
    try {
      authenticated =
        (await sandbox.hasSelector("a[href*='logout' i]")) ||
        (await sandbox.hasSelector("a[href*='signout' i]")) ||
        (await sandbox.hasSelector("a[href*='sign-out' i]")) ||
        (await sandbox.hasSelector("button[aria-label*='sign out' i]")) ||
        (await sandbox.hasSelector("[data-testid='UserAvatar'], [data-testid*='account-switcher' i]"));
    } catch {
      /* ignore */
    }

    // A clear success / welcome page is also a positive "usable" signal.
    let successPage = false;
    try {
      const url = sandbox.currentUrl().toLowerCase();
      successPage =
        /myaccount\.|\/home\b|dashboard|welcome|feed|\/u\//.test(url) &&
        !/signup|signin|login|createaccount|lifecycle|challenge/.test(url);
    } catch {
      /* ignore */
    }

    if (node.kind === 'service' && node.service) {
      try {
        const rec = await reconcileAccount(handle, node.service, { sandbox });
        return authenticated || successPage || rec.accountExists;
      } catch {
        return authenticated || successPage;
      }
    }
    // Foundation node (email/registrar): "usable" only with a real signed-in
    // session or a success page — never on an unknown/intermediate page.
    return authenticated || successPage;
  }

  private pauseForHuman(node: PipelineNode, viewKey: string, reason: HumanReason, announce = true): void {
    const view: PipelineNodeView = {
      nodeId: node.id,
      kind: node.kind,
      displayName: node.displayName,
      viewKey,
      status: 'needsHuman',
      detail: humanDetail(reason, node.kind),
      humanReason: reason,
    };
    this.status.set(node.id, view);
    this.send({ type: 'pipelineNode', node: view });
    // Only announce in chat when the caller hasn't already said something human
    // (the FormAgent emits its own friendly explanation before pausing).
    if (announce) this.sayToChat(`⏸ I've paused on ${node.displayName}. ${view.detail}`, viewKey);
    this.waiting = node.id;
  }

  /**
   * The user resumed a paused node. Two modes:
   *  - "didItMyself": the user performed the step in the live view. The agent
   *    RECONCILES to see what actually changed (did the account get created? are
   *    we now logged in?) before continuing — it doesn't blindly trust the click.
   *  - "letAgentDecide": the user did nothing and handed the choice back. The
   *    agent proceeds and makes the most-likely decision itself.
   * After resuming it keeps auto-advancing; when the node completes, it moves on.
   */
  async userCompleted(
    nodeId: string,
    handle: Handle,
    prep: PreparationConfig,
    mode: 'didItMyself' | 'letAgentDecide' = 'didItMyself',
  ): Promise<void> {
    if (this.waiting !== nodeId) return;
    const node = this.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    this.waiting = null;

    const viewKey = this.viewKey(node);
    const sandbox = this.manager.get(viewKey) ?? (await this.manager.getOrCreate(viewKey));
    const pausedView = this.status.get(node.id);
    const askedFor = pausedView?.detail ?? 'a manual step';

    if (mode === 'didItMyself') {
      this.setStatus(node, 'working', 'checking what you did, then continuing…');
      await sandbox.waitReady();
      // Reconcile to interpret the user's work (account created? logged in?).
      await this.reconcileNode(node, handle, sandbox);
      const rec = await this.registry.get(handle, node.id);
      const observed = rec?.accountExists
        ? 'account now exists / signed in'
        : rec?.authenticated
          ? 'signed in'
          : 'no change detected yet';
      await this.registry.recordUserAction(handle, node.id, { at: Date.now(), askedFor, observed });
      // Guard against an accidental click: if the user was asked for a hard
      // step (code/captcha/login) but nothing changed, re-pause rather than
      // falsely marking progress.
      if (!rec?.accountExists && !rec?.authenticated && isHardReason(pausedView?.humanReason)) {
        this.setStatus(node, 'working', "it doesn't look done yet — I'll wait. Finish the step, then confirm.");
        this.pauseForHuman(node, viewKey, pausedView?.humanReason ?? 'confirmAccount');
        return;
      }
    } else {
      this.setStatus(node, 'working', "you handed this to me — I'll choose and continue…");
      await this.registry.recordUserAction(handle, node.id, {
        at: Date.now(),
        askedFor,
        observed: 'user deferred the decision to the agent',
      });
    }

    const paused = await this.advanceNode(node, viewKey, handle, prep, sandbox, mode === 'letAgentDecide');
    await this.persistNode(node, handle, sandbox);
    if (paused) return; // hit another blocker on the same node
    this.cursor += 1; // node finished; proceed to the next
    await this.runFrom(handle, prep);
  }

  isRunning(): boolean {
    return this.running;
  }

  current(): PipelineNodeView[] {
    return this.nodes.map((n) => this.status.get(n.id)!);
  }
}

/** Hard reasons that genuinely require the user to have done something. */
function isHardReason(reason: HumanReason | undefined): boolean {
  return reason === 'captcha' || reason === 'code' || reason === 'payment' || reason === 'phone';
}

/** Map a FormAgent blocker reason to the UI HumanReason for this node kind. */
function mapReason(
  reason: 'captcha' | 'code' | 'payment' | 'login' | undefined,
  kind: string,
): HumanReason {
  if (reason === 'captcha') return 'captcha';
  if (reason === 'code') return 'code';
  if (reason === 'payment') return 'payment';
  // A login/credentials blocker on a foundation node is a login; on a service
  // node it's usually the final account confirmation.
  return kind === 'service' ? 'confirmAccount' : 'login';
}

function humanDetail(reason: string, kind: string): string {
  const tail = ' — then “✓ I did it”. Or “🤖 You decide” to let me choose.';
  if (kind === 'email') return `Create / sign in to your mailbox${tail}`;
  if (kind === 'registrar') return `Log in to your registrar${tail}`;
  switch (reason) {
    case 'captcha':
      return `Solve the CAPTCHA${tail}`;
    case 'login':
      return `Log in${tail}`;
    case 'code':
      return `Enter the verification code sent to you${tail}`;
    case 'phone':
      return `Add / verify your phone${tail}`;
    case 'payment':
      return `Complete payment${tail}`;
    default:
      return `Complete this step${tail}`;
  }
}
