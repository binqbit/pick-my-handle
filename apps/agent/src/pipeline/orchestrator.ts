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
import { EmailCodeReader } from './emailCode.js';

/** Sign-in (NOT signup) URLs per email provider, used when goal=login. */
const EMAIL_SIGNIN_URL: Record<string, string> = {
  gmail: 'https://accounts.google.com/signin/v2/identifier?service=mail',
  microsoft: 'https://login.live.com/',
  proton: 'https://account.proton.me/login',
  custom: 'https://accounts.google.com/signin',
};

/**
 * The real human SIGN-UP / SIGN-IN pages per service. The service catalog's
 * checkProbe.urlTemplate is an API/profile URL (e.g. api.github.com/users/…),
 * which is NOT a page to register on — using it gave "Not Found". These are the
 * correct pages for the agent to open per goal.
 */
const SERVICE_URLS: Record<string, { signup: string; signin: string }> = {
  github: { signup: 'https://github.com/signup', signin: 'https://github.com/login' },
  gitlab: { signup: 'https://gitlab.com/users/sign_up', signin: 'https://gitlab.com/users/sign_in' },
  x: { signup: 'https://x.com/i/flow/signup', signin: 'https://x.com/i/flow/login' },
  telegram: { signup: 'https://my.telegram.org/auth', signin: 'https://my.telegram.org/auth' },
  reddit: { signup: 'https://www.reddit.com/register/', signin: 'https://www.reddit.com/login/' },
  instagram: { signup: 'https://www.instagram.com/accounts/emailsignup/', signin: 'https://www.instagram.com/accounts/login/' },
  facebook: { signup: 'https://www.facebook.com/r.php', signin: 'https://www.facebook.com/login/' },
  linkedin: { signup: 'https://www.linkedin.com/signup', signin: 'https://www.linkedin.com/login' },
  tiktok: { signup: 'https://www.tiktok.com/signup', signin: 'https://www.tiktok.com/login' },
  youtube: { signup: 'https://accounts.google.com/signup', signin: 'https://accounts.google.com/signin' },
  spotify: { signup: 'https://www.spotify.com/signup', signin: 'https://accounts.spotify.com/en/login' },
  twitch: { signup: 'https://www.twitch.tv/signup', signin: 'https://www.twitch.tv/login' },
  discord: { signup: 'https://discord.com/register', signin: 'https://discord.com/login' },
  pinterest: { signup: 'https://www.pinterest.com/', signin: 'https://www.pinterest.com/login/' },
  npm: { signup: 'https://www.npmjs.com/signup', signin: 'https://www.npmjs.com/login' },
  dockerhub: { signup: 'https://hub.docker.com/signup', signin: 'https://hub.docker.com/login' },
  pypi: { signup: 'https://pypi.org/account/register/', signin: 'https://pypi.org/account/login/' },
  medium: { signup: 'https://medium.com/m/signin', signin: 'https://medium.com/m/signin' },
  devto: { signup: 'https://dev.to/enter', signin: 'https://dev.to/enter' },
  producthunt: { signup: 'https://www.producthunt.com/', signin: 'https://www.producthunt.com/' },
};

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

  /** True while the user has paused the agent from the chat ("stop"). */
  private paused = false;
  /** nodeId currently being driven (for chat commands targeting it). */
  private activeNodeId: string | null = null;
  /**
   * Per-node override set from the chat, e.g. switch the goal to "login" with
   * provided credentials instead of registering. The FormAgent reads this.
   */
  private override = new Map<string, { goal: 'login'; login?: string; password?: string; note?: string }>();
  /** A free-text hint from the chat to inject into the next FormAgent turn. */
  private hint = new Map<string, string>();

  private readonly registry: SessionRegistry;

  /** Where events go. Mutable so a RECONNECTED UI starts receiving them. */
  private send: (e: AgentToUi) => void;

  constructor(
    private readonly manager: SandboxManager,
    send: (e: AgentToUi) => void,
    private readonly llm: { openAiApiKey: string | null; openAiModel: string; reasoningEffort?: string; vision?: boolean } = {
      openAiApiKey: null,
      openAiModel: 'gpt-4o-mini',
    },
    dataDir = '.pmh',
  ) {
    this.send = send;
    this.registry = new SessionRegistry(dataDir);
  }

  /** nodeId -> the URL to open for that node. */
  private urlForNode(node: PipelineNode, prep: PreparationConfig, handle: Handle): string {
    // When the node's goal is LOGIN (user gave existing creds / asked to sign
    // in), open the provider's SIGN-IN page — not the signup page. Otherwise the
    // agent lands on the registration form and tries to create a new account.
    const loggingIn = this.override.get(node.id)?.goal === 'login';

    if (node.kind === 'email') {
      if (loggingIn) {
        const signIn = EMAIL_SIGNIN_URL[prep.email];
        if (signIn) return signIn;
      }
      return EMAIL_PROVIDERS.find((e) => e.id === prep.email)?.url || 'about:blank';
    }
    if (node.kind === 'registrar') {
      return REGISTRARS.find((r) => r.id === prep.registrar)?.url || 'about:blank';
    }
    // Service node: open the real signup/signin PAGE (not the API/profile URL
    // from the check probe, which is "Not Found" as a page).
    if (node.service && SERVICE_URLS[node.service]) {
      const urls = SERVICE_URLS[node.service]!;
      return loggingIn ? urls.signin : urls.signup;
    }
    // Fallback: derive the site origin from the probe URL (never the API host).
    const svc = node.service ? getService(node.service) : undefined;
    const tmpl = svc?.checkProbe?.urlTemplate ?? '';
    const base = tmpl.replace(/\{handle\}.*$/, '').replace('api.', 'www.');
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
    // Persist the run params so the pipeline can be rebuilt after a restart.
    await this.registry.saveRun({ handle, preparation: prep, services, domains });
    const names: Record<ServiceId, string> = {};
    for (const s of services) names[s] = getService(s)?.displayName ?? s;

    this.nodes = buildPipeline(prep, services, names, domains.length > 0);

    // If the user provided existing mailbox credentials, set the email node's
    // goal to LOGIN UP FRONT — before any navigation — so urlForNode opens the
    // sign-in page instead of the signup page.
    if (prep.emailLogin) {
      const emailNode = this.nodes.find((n) => n.kind === 'email');
      if (emailNode) {
        this.override.set(emailNode.id, {
          goal: 'login',
          login: prep.emailLogin,
          ...(prep.emailPassword ? { password: prep.emailPassword } : {}),
          note: 'existing mailbox credentials from Preparation',
        });
      }
    }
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
    this.activeNodeId = node.id;

    // The user paused me from the chat — don't act until they say continue.
    if (this.paused) {
      this.setStatus(node, 'needsHuman', 'paused by you — say "continue" in chat to resume');
      this.waiting = node.id;
      return true;
    }

    await sandbox.waitReady();

    // Fast safety check before invoking the brain — an obvious CAPTCHA/OTP.
    const pre = await detectHandoff(sandbox);
    if (pre) {
      this.pauseForHuman(node, viewKey, pre.reason);
      return true;
    }

    // If the user provided EXISTING mailbox credentials in Preparation, the
    // email node's goal is to SIGN IN (not create). Seed the override once.
    if (node.kind === 'email' && prep.emailLogin && !this.override.has(node.id)) {
      this.override.set(node.id, {
        goal: 'login',
        login: prep.emailLogin,
        ...(prep.emailPassword ? { password: prep.emailPassword } : {}),
        note: 'user provided existing mailbox credentials in Preparation',
      });
      await this.registry.upsert(handle, node.id, {
        viewKey,
        kind: node.kind,
        displayName: node.displayName,
        login: prep.emailLogin,
        ...(prep.emailPassword ? { password: prep.emailPassword } : {}),
      });
    }

    // A chat override: the user asked to SIGN IN with given credentials instead
    // of registering. Fill the login form with their creds and let the agent
    // drive it; this takes priority over the default "create account" goal.
    const ov = this.override.get(node.id);

    // The agent uses its STABLE per-account password (restored from disk if this
    // is a retry/restart, generated once otherwise) and surfaces it for export.
    // A chat override can replace the password with a user-provided one (login).
    const password = ov?.password ?? (await this.passwordFor(handle, node));
    if (!ov) await this.emitCredential(node, handle);

    // Pull any one-shot hint the user gave in chat for this node.
    const hint = this.hint.get(node.id);
    this.hint.delete(node.id);

    // Hand the page to the smart FormAgent: it reads the real interactable
    // elements, decides actions (fill/select/click/scroll), applies and verifies
    // them, and loops across steps until done or a genuine blocker.
    const agent = new FormAgent({
      openAiApiKey: this.llm.openAiApiKey,
      openAiModel: this.llm.openAiModel,
      ...(this.llm.reasoningEffort ? { reasoningEffort: this.llm.reasoningEffort } : {}),
      ...(this.llm.vision !== undefined ? { vision: this.llm.vision } : {}),
      // Technical detail → card only. Human sentences → chat.
      onProgress: (line) => this.setStatus(node, 'working', line),
      onSay: (message) => this.sayToChat(message, this.viewKey(node)),
      shouldStop: () => this.paused,
    });

    const outcome = await agent.drive(
      sandbox,
      prep.profile,
      {
        password,
        decisive,
        serviceName: node.displayName,
        resuming: decisive,
        ...(ov ? { goal: ov.goal, ...(ov.login ? { username: ov.login } : {}) } : {}),
        ...(hint ? { hint } : {}),
        ...(node.kind === 'service' && !ov?.login ? { username: handle } : {}),
        ...(prep.existingEmail ? { email: prep.existingEmail } : {}),
      },
    );

    if (outcome.status === 'stopped') {
      this.setStatus(node, 'needsHuman', 'stopped — press Continue to resume');
      this.waiting = node.id;
      return true;
    }

    if (outcome.status === 'needsHuman') {
      const reason = mapReason(outcome.reason, node.kind);
      // If a verification CODE is needed, first try to read it automatically
      // from the saved, authenticated mailbox (reuse the Gmail session). Only
      // pause for the human if that fails.
      if (outcome.reason === 'code') {
        const typed = await this.tryAutoCode(node, handle, sandbox);
        if (typed) {
          this.sayToChat(`I found the verification code in your ${this.emailDisplayName()} inbox and entered it — continuing${node.kind === 'service' ? ` on ${node.displayName}` : ''}.`, viewKey);
          // Re-drive the same node now that the code is in.
          return await this.advanceNode(node, viewKey, handle, prep, sandbox, decisive);
        }
      }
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

  /** Human name of the email provider for this run (for chat messages). */
  private emailDisplayName(): string {
    return EMAIL_PROVIDERS.find((e) => e.id === this.emailId)?.displayName ?? 'email';
  }

  /**
   * Inter-agent email-code request. The requesting node (e.g. Instagram) does
   * NOT read the mailbox itself — it ASKS the agent that owns the authenticated
   * mailbox session. Flow:
   *   1) look up the mailbox account in the session registry (who has it),
   *   2) this node enters "waitingForAgent" (not needsHuman) and asks,
   *   3) the mailbox agent opens ITS OWN isolated session, reads the code, and
   *      "replies" with it,
   *   4) the requesting node types the code and continues.
   * Isolated throughout (separate sessions); SMS/phone codes stay with the user.
   * Returns true if a code was obtained AND entered.
   */
  private async tryAutoCode(
    node: PipelineNode,
    handle: Handle,
    sandbox: Awaited<ReturnType<SandboxManager['getOrCreate']>>,
  ): Promise<boolean> {
    if (node.id === 'foundation:email') return false; // the mailbox doesn't ask itself

    // Who owns an authenticated mailbox we can ask? (registry of sessions)
    const mailboxes = await this.registry.authenticatedSessions(handle);
    const mailbox = mailboxes.find((s) => s.kind === 'email' && s.storageState);
    if (!mailbox || !this.emailId) return false;

    // This node now WAITS ON ANOTHER AGENT, not the user.
    const viewKey = this.viewKey(node);
    this.setStatus(node, 'waitingForAgent', `asked the ${mailbox.displayName} agent for the code…`);
    this.sayToChat(
      `${node.displayName} needs an email code — I've asked the ${mailbox.displayName} agent (which holds that mailbox session) to fetch it. Waiting for its reply…`,
      viewKey,
    );

    try {
      // The mailbox agent runs in ITS OWN isolated session (restored from the
      // mailbox's saved cookies) and reads the code.
      const browser = await this.manager.browserInstance();
      const reader = new EmailCodeReader(browser);
      const code = await reader.fetchCode(mailbox, { providerId: this.emailId });
      if (!code) {
        this.sayToChat(`The ${mailbox.displayName} agent couldn't find a code yet.`, viewKey);
        return false;
      }
      this.sayToChat(`The ${mailbox.displayName} agent replied with the code — entering it on ${node.displayName}.`, viewKey);
      this.setStatus(node, 'working', 'got the code from the mailbox agent — entering it…');

      // Back on THIS node's own session: type the code and submit.
      const snap = await sandbox.describeInteractables();
      const field = snap.items.find(
        (it) => it.kind === 'input' && (it.isOtp || /code|otp|verif/i.test(it.label)),
      );
      if (!field) return false;
      const res = await sandbox.applyFormAction({ kind: 'fill', ref: field.ref, value: code });
      if (!res.ok) return false;
      const submit = snap.items.find(
        (it) => it.kind === 'button' && /verify|next|continue|submit|confirm|done/i.test(it.label),
      );
      if (submit) await sandbox.applyFormAction({ kind: 'click', ref: submit.ref });
      await sandbox.waitReady();
      return true;
    } catch {
      return false;
    }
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
      // The user EXPLICITLY confirmed they finished this step. TRUST them: mark
      // the node done and move on — do NOT re-run the form and re-gate on a
      // perfect signed-in signal (that caused an endless re-pause loop). We only
      // refuse if the page STILL clearly shows the same hard blocker (e.g. the
      // CAPTCHA/verification is visibly still there), meaning it wasn't actually
      // done.
      this.setStatus(node, 'working', 'thanks — recording that you finished this…');
      await sandbox.waitReady();
      await this.reconcileNode(node, handle, sandbox);
      const stillBlocked =
        (await sandbox.pendingVerification()).pending || (await detectHandoff(sandbox)) !== null;

      if (stillBlocked) {
        await this.registry.recordUserAction(handle, node.id, {
          at: Date.now(),
          askedFor,
          observed: 'user pressed "I did it" but the blocker is still on screen',
        });
        this.sayToChat(
          `I still see the same step on screen, so it doesn't look finished yet. Please complete it in the live view, then press “✓ I did it” again. (If you want me to just move on, use “🤖 You decide”.)`,
          viewKey,
        );
        this.pauseForHuman(node, viewKey, pausedView?.humanReason ?? 'confirmAccount', false);
        return;
      }

      // Trusted done: persist, mark done, continue to the next node.
      await this.registry.recordUserAction(handle, node.id, {
        at: Date.now(),
        askedFor,
        observed: 'user confirmed they completed this step',
      });
      await this.registry.upsert(handle, node.id, {
        viewKey,
        kind: node.kind,
        displayName: node.displayName,
        accountExists: true,
        authenticated: true,
        resumeStage: 'brandSetup',
      });
      await this.persistNode(node, handle, sandbox);
      this.sayToChat(`✅ Great — marking ${node.displayName} as done and moving on.`, viewKey);
      this.setStatus(node, 'done', 'completed by you');
      this.cursor += 1;
      await this.runFrom(handle, prep);
      return;
    }

    // letAgentDecide: the user handed the choice back — the agent proceeds.
    this.setStatus(node, 'working', "you handed this to me — I'll choose and continue…");
    await this.registry.recordUserAction(handle, node.id, {
      at: Date.now(),
      askedFor,
      observed: 'user deferred the decision to the agent',
    });

    const paused = await this.advanceNode(node, viewKey, handle, prep, sandbox, true);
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

  /**
   * Reorder the PENDING nodes (those at/after the cursor that aren't done).
   * `order` is the desired nodeId sequence for the remaining queue. Nodes before
   * the cursor (already handled) and any currently-waiting node stay put.
   */
  async reorderPending(order: string[], handle?: Handle, prep?: PreparationConfig): Promise<void> {
    // "done" nodes are fixed at the front; everything else is movable — INCLUDING
    // the node currently at the cursor (the active/awaiting one). Moving it down
    // pauses it (its session is kept) and lets the new top run next.
    const doneCount = this.nodes.filter((n) => this.status.get(n.id)?.status === 'done').length;
    const fixed = this.nodes.slice(0, doneCount);
    const movable = this.nodes.slice(doneCount);
    const byId = new Map(movable.map((n) => [n.id, n]));

    const prevTopId = movable[0]?.id;
    const reordered: PipelineNode[] = [];
    for (const id of order) {
      const n = byId.get(id);
      if (n) {
        reordered.push(n);
        byId.delete(id);
      }
    }
    for (const n of movable) if (byId.has(n.id)) reordered.push(n); // safety append

    this.nodes = [...fixed, ...reordered];
    this.cursor = fixed.length;
    this.snapshot();
    this.sayToChat('↕ Reordered the queue as you arranged it.');

    // If the node that WAS active got moved out of the top slot, requeue it and
    // start the new top node (when idle). The moved node keeps its saved session.
    const newTopId = reordered[0]?.id;
    if (prevTopId && newTopId && prevTopId !== newTopId && (this.waiting || !this.running) && handle && prep) {
      const movedAway = this.nodes.find((n) => n.id === prevTopId);
      if (movedAway) this.setStatus(movedAway, 'queued', 'moved down — will resume later from where it stopped');
      this.waiting = null;
      this.paused = false;
      await this.runFrom(handle, prep);
    }
  }

  /**
   * Move a pending node to the FRONT of the queue so it runs next. If nothing is
   * currently running, start it immediately.
   */
  async startNodeNext(nodeId: string, handle: Handle, prep: PreparationConfig): Promise<void> {
    const targetIdx = this.nodes.findIndex((n) => n.id === nodeId);
    if (targetIdx === -1) return;
    const target = this.nodes[targetIdx]!;
    const targetStatus = this.status.get(nodeId)?.status;
    if (targetStatus === 'done') return; // nothing to start

    // If a DIFFERENT node is currently active (running or awaiting a human),
    // preempt it: pause the agent, requeue that node (its session is kept), and
    // make the target run next. The running FormAgent loop stops at its next
    // checkpoint because it polls shouldStop() === this.paused.
    const activeId = this.activeNodeId ?? this.waiting;
    if (activeId && activeId !== nodeId) {
      this.paused = true;
      const active = this.nodes.find((n) => n.id === activeId);
      if (active) this.setStatus(active, 'queued', 'paused — a node was promoted ahead; will resume later');
      // Give a running loop a moment to notice the stop flag.
      if (this.running) await new Promise((r) => setTimeout(r, 400));
    }

    // Move the target to the front of the pending region and run it.
    const [node] = this.nodes.splice(this.nodes.findIndex((n) => n.id === nodeId), 1);
    const doneCount = this.nodes.filter((n) => this.status.get(n.id)?.status === 'done').length;
    this.nodes.splice(doneCount, 0, node!);
    this.cursor = doneCount;
    this.snapshot();
    this.sayToChat(`▶ Starting ${node!.displayName} now.`, this.viewKey(node!));

    this.paused = false;
    this.waiting = null;
    this.running = false;
    await this.runFrom(handle, prep);
  }

  /** Explicit Stop button: halt the agent ASAP and wait. */
  stop(): void {
    this.paused = true;
    const node = this.nodes.find((n) => n.id === (this.activeNodeId ?? this.waiting));
    if (node) {
      this.setStatus(node, 'needsHuman', 'stopped — press Continue to resume');
      this.waiting = node.id;
    }
    this.sayToChat('⏸ Stopped. I won\'t do anything until you press Continue.');
  }

  /** Explicit Continue button: resume from where we stopped. */
  async resumeRun(handle: Handle, prep: PreparationConfig): Promise<void> {
    if (!this.paused) return;
    this.paused = false;
    const node = this.nodes.find((n) => n.id === (this.waiting ?? this.activeNodeId ?? this.nodes[this.cursor]?.id));
    this.sayToChat('▶ Continuing…');
    if (node) await this.resumeNode(node, handle, prep);
  }

  /**
   * Re-emit the full pipeline + every known credential, so a reconnected UI
   * (e.g. after a page reload) rebuilds its view and resumes watching the SAME
   * backend sessions instead of losing them.
   */
  /**
   * Rebuild the pipeline nodes + statuses from a saved run and the persisted
   * per-node sessions, WITHOUT re-running anything. Used to restore the view (and
   * the ability to resume) after the agent process itself restarted and lost its
   * in-memory state. Returns the run params so the caller can resume.
   */
  async rebuildFromDisk(): Promise<{ handle: Handle; prep: PreparationConfig } | null> {
    if (this.nodes.length > 0) return this.pipelineCtxFromState();
    const run = await this.registry.loadRun();
    if (!run) return null;

    this.emailId = run.preparation.email;
    const names: Record<ServiceId, string> = {};
    for (const s of run.services) names[s] = getService(s)?.displayName ?? s;
    this.nodes = buildPipeline(run.preparation, run.services, names, run.domains.length > 0);

    let firstUnfinished = -1;
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i]!;
      const saved = await this.registry.get(run.handle, n.id);
      const done = saved?.accountExists === true;
      const status: SessionStatusKind = done ? 'done' : 'queued';
      this.status.set(n.id, {
        nodeId: n.id,
        kind: n.kind,
        displayName: n.displayName,
        viewKey: this.viewKey(n),
        status,
        detail: done ? 'completed earlier' : 'waiting its turn',
        ...(saved?.authenticated ? { authenticated: true } : {}),
        ...(saved?.accountExists ? { accountExists: true } : {}),
      });
      if (!done && firstUnfinished === -1) firstUnfinished = i;
    }
    this.cursor = firstUnfinished === -1 ? this.nodes.length : firstUnfinished;
    this.running = false;
    this.waiting = null;
    this.rebuiltCtx = { handle: run.handle, prep: run.preparation };
    return this.rebuiltCtx;
  }

  private pipelineCtxFromState(): { handle: Handle; prep: PreparationConfig } | null {
    return this.rebuiltCtx;
  }
  private rebuiltCtx: { handle: Handle; prep: PreparationConfig } | null = null;

  /** Point future events at a (new) connection — call on reconnect. */
  setSend(send: (e: AgentToUi) => void): void {
    this.send = send;
  }

  async syncSnapshot(handle: Handle): Promise<void> {
    if (this.nodes.length === 0) return;
    this.snapshot();
    for (const n of this.nodes) {
      const rec = await this.registry.get(handle, n.id);
      if (rec?.password) {
        this.send({
          type: 'pipelineCredential',
          nodeId: n.id,
          viewKey: this.viewKey(n),
          displayName: n.displayName,
          login: rec.login ?? handle,
          password: rec.password,
        });
      }
    }
  }

  /**
   * Apply a chat command to the current (or paused) node. Returns a short human
   * reply for the chat. Recognizes: stop/pause, resume/continue, and an override
   * to log in with given credentials instead of registering; anything else is
   * treated as a hint to the agent for the next turn.
   */
  async applyChatCommand(
    text: string,
    handle: Handle,
    prep: PreparationConfig,
  ): Promise<{ reply: string; handled: boolean }> {
    const t = text.trim();
    const lower = t.toLowerCase();
    const nodeId = this.waiting ?? this.activeNodeId ?? this.nodes[this.cursor]?.id;
    const node = nodeId ? this.nodes.find((n) => n.id === nodeId) : undefined;
    const where = node ? ` on ${node.displayName}` : '';

    // STOP / PAUSE
    if (/^(stop|pause|wait|hold on|зупин|стоп|пауза|почекай)/.test(lower)) {
      this.paused = true;
      return { reply: `Okay, I'll stop acting${where} and wait. Tell me "continue" when you want me to resume.`, handled: true };
    }

    // RESUME / CONTINUE
    if (/^(resume|continue|go on|carry on|продовж|далі|продолжа|го)/.test(lower)) {
      this.paused = false;
      if (node) {
        this.sayToChat(`Resuming${where}…`, this.viewKey(node));
        void this.resumeNode(node, handle, prep);
      }
      return { reply: `Resuming${where}.`, handled: true };
    }

    // OVERRIDE: log in with credentials instead of registering.
    const creds = parseLoginCreds(t);
    if (creds && (/log ?in|sign ?in|авториз|увійди|залог/.test(lower) || creds.login)) {
      if (node) {
        this.override.set(node.id, { goal: 'login', ...creds, note: 'user asked to sign in with provided credentials' });
        // Persist the user-provided login so it flows to export/reuse.
        await this.registry.upsert(handle, node.id, {
          viewKey: this.viewKey(node),
          kind: node.kind,
          displayName: node.displayName,
          ...(creds.login ? { login: creds.login } : {}),
          ...(creds.password ? { password: creds.password } : {}),
        });
        this.paused = false;
        this.sayToChat(`Got it — I'll SIGN IN${where} with the login you gave me instead of creating a new account.`, this.viewKey(node));
        void this.resumeNode(node, handle, prep);
        return { reply: `Switching to sign-in${where} with your credentials.`, handled: true };
      }
      return { reply: "I don't have an active step to apply that to yet.", handled: true };
    }

    // Otherwise: treat as a HINT for the agent's next turn on this node.
    if (node) {
      this.hint.set(node.id, t);
      if (!this.paused && this.waiting === node.id) {
        // If paused awaiting the human, a hint also nudges a resume attempt.
        void this.resumeNode(node, handle, prep);
      }
      return { reply: `Noted — I'll use that${where}: “${t}”.`, handled: true };
    }

    return { reply: '', handled: false };
  }

  /** Resume driving a specific node after a chat command (pause/override/hint). */
  private async resumeNode(node: PipelineNode, handle: Handle, prep: PreparationConfig): Promise<void> {
    if (this.waiting === node.id) this.waiting = null;
    const viewKey = this.viewKey(node);
    const sandbox = this.manager.get(viewKey) ?? (await this.manager.getOrCreate(viewKey));
    const paused = await this.advanceNode(node, viewKey, handle, prep, sandbox);
    await this.persistNode(node, handle, sandbox);
    if (paused) return;
    this.cursor = Math.max(this.cursor, this.nodes.indexOf(node) + 1);
    await this.runFrom(handle, prep);
  }
}

/** Extract a login + password pair from a free-text chat message. */
function parseLoginCreds(text: string): { login?: string; password?: string } | null {
  // Patterns like: "login: x pass: y", "email x password y", "x / y".
  const login =
    text.match(/(?:login|email|user(?:name)?)\s*[:=]?\s*([^\s,;]+)/i)?.[1] ??
    text.match(/\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/)?.[1];
  const password = text.match(/(?:pass(?:word)?|pwd)\s*[:=]?\s*([^\s,;]+)/i)?.[1];
  if (!login && !password) return null;
  return { ...(login ? { login } : {}), ...(password ? { password } : {}) };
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
