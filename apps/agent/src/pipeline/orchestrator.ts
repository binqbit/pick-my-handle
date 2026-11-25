import {
  buildPipeline,
  getService,
  resolveNameForForm,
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

  constructor(
    private readonly manager: SandboxManager,
    private readonly send: (e: AgentToUi) => void,
  ) {}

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

  /**
   * Non-secret values the agent can auto-fill, with generic selectors per field.
   * Order widest-first; the sandbox picks the first matching empty visible input.
   */
  private nonSecretFields(
    node: PipelineNode,
    prep: PreparationConfig,
    handle: Handle,
  ): Array<{ selectors: string[]; value: string; label: string }> {
    const p = prep.profile;
    const names = resolveNameForForm(p);
    const fields: Array<{ selectors: string[]; value: string; label: string }> = [];

    // Desired handle/username (service nodes).
    if (node.kind === 'service') {
      fields.push({
        label: 'username',
        value: handle,
        selectors: [
          "input[name*='username' i]",
          "input[id*='username' i]",
          "input[autocomplete='username']",
          "input[name*='handle' i]",
          "input[name='login']",
        ],
      });
    }

    fields.push(
      {
        label: 'display name',
        value: names.displayName,
        selectors: [
          "input[name*='displayname' i]",
          "input[name*='display_name' i]",
          "input[name='name']",
          "input[id*='displayname' i]",
          "input[placeholder*='name' i]:not([name*='user' i])",
        ],
      },
      {
        label: 'first name',
        value: names.firstName,
        selectors: ["input[name*='first' i]", "input[autocomplete='given-name']", "input[id*='first' i]"],
      },
      {
        label: 'last name',
        value: names.lastName,
        selectors: ["input[name*='last' i]", "input[autocomplete='family-name']", "input[id*='last' i]"],
      },
      {
        label: 'email',
        value: prep.existingEmail ?? '',
        selectors: ["input[type='email']", "input[name*='email' i]", "input[autocomplete='email']"],
      },
      {
        label: 'phone',
        value: p.phone ?? '',
        selectors: [
          "input[type='tel']",
          "input[autocomplete='tel']",
          "input[autocomplete='tel-national']",
          "input[inputmode='tel']",
          "input[name*='phone' i]",
          "input[id*='phone' i]",
          "input[name*='mobile' i]",
          "input[id*='mobile' i]",
          "input[aria-label*='phone' i]",
          "input[placeholder*='phone' i]",
        ],
      },
      {
        label: 'bio',
        value: p.shortDescription ?? '',
        selectors: ["textarea[name*='bio' i]", "textarea[name*='description' i]", "textarea[id*='bio' i]"],
      },
    );

    return fields.filter((f) => f.value);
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

  private async runFrom(handle: Handle, prep: PreparationConfig): Promise<void> {
    while (this.cursor < this.nodes.length) {
      const node = this.nodes[this.cursor]!;
      const viewKey = this.viewKey(node);

      this.setStatus(node, 'opening', 'opening isolated session…');
      const sandbox = await this.manager.getOrCreate(viewKey);

      const url = this.urlForNode(node, prep, handle);
      this.nodeUrl.set(node.id, url);
      if (url.startsWith('http')) {
        this.setStatus(node, 'working', `opening ${url}`);
        await sandbox.run({ kind: 'navigate', url });
      }

      const pause = await this.advanceNode(node, viewKey, handle, prep, sandbox);
      if (pause) return; // paused for a genuine human action
      // Node done (or nothing more the agent can do automatically); go next.
      this.cursor += 1;
    }

    this.running = false;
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
  ): Promise<boolean> {
    const MAX_STEPS = 8;
    for (let step = 0; step < MAX_STEPS; step++) {
      // 1) A genuine human blocker on the current page? (captcha/otp/password)
      const handoff = await detectHandoff(sandbox);
      if (handoff) {
        this.pauseForHuman(node, viewKey, handoff.reason);
        return true;
      }

      // 2) Fill everything non-secret we know.
      this.setStatus(node, 'working', step === 0 ? 'filling the details I have…' : 'filling the next step…');
      const filled = await sandbox.autofillNonSecret(this.nonSecretFields(node, prep, handle));
      if (filled.length > 0) this.setStatus(node, 'working', `filled: ${filled.join(', ')}`);

      // 3) Re-check for a blocker that appeared after filling.
      const handoff2 = await detectHandoff(sandbox);
      if (handoff2) {
        this.pauseForHuman(node, viewKey, handoff2.reason);
        return true;
      }

      // 4) Try to advance to the next step.
      const remaining = await sandbox.pendingNonSecretInputs();
      const advanced = await sandbox.clickNext();

      if (!advanced) {
        // No Next button. If there are still empty required fields we can't fill,
        // the user must take over; otherwise treat the node as done.
        if (remaining > 0) {
          this.pauseForHuman(node, viewKey, node.kind === 'service' ? 'confirmAccount' : 'login');
          return true;
        }
        this.setStatus(node, 'done', 'completed automatically');
        return false;
      }
      // Advanced — loop to handle the next page.
    }

    // Hit the step cap: hand off so the user can finish.
    this.pauseForHuman(node, viewKey, 'confirmAccount');
    return true;
  }

  private pauseForHuman(node: PipelineNode, viewKey: string, reason: HumanReason): void {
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
    this.waiting = node.id;
  }

  /**
   * The user finished the step that was blocking the paused node. Resume the
   * agent on the SAME node — it keeps auto-advancing (fill → Next) and only
   * pauses again if it hits another genuine blocker. When the node completes,
   * move on to the next one.
   */
  async userCompleted(nodeId: string, handle: Handle, prep: PreparationConfig): Promise<void> {
    if (this.waiting !== nodeId) return;
    const node = this.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    this.waiting = null;
    this.setStatus(node, 'working', 'continuing after your action…');
    const sandbox = this.manager.get(this.viewKey(node)) ?? (await this.manager.getOrCreate(this.viewKey(node)));

    const paused = await this.advanceNode(node, this.viewKey(node), handle, prep, sandbox);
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

function humanDetail(reason: string, kind: string): string {
  if (kind === 'email') return 'Create / sign in to your mailbox, then click "I\'m done".';
  if (kind === 'registrar') return 'Log in to your registrar, then click "I\'m done".';
  switch (reason) {
    case 'captcha':
      return 'Solve the CAPTCHA, then click "I\'m done".';
    case 'login':
      return 'Log in, then click "I\'m done".';
    case 'code':
      return 'Enter the verification code, then click "I\'m done".';
    default:
      return 'Complete this step, then click "I\'m done".';
  }
}
