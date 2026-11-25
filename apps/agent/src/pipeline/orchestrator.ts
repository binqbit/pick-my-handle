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
    private readonly llm: { openAiApiKey: string | null; openAiModel: string } = {
      openAiApiKey: null,
      openAiModel: 'gpt-4o-mini',
    },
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
    // Mirror only MEANINGFUL transitions into the debug chat — not every
    // per-field working update (that would flood the chat with low-level noise;
    // the live per-action detail stays on the Register card). Pauses are mirrored
    // separately in pauseForHuman.
    if (status === 'done' || status === 'failed') {
      this.send({
        type: 'agentMessage',
        role: 'status',
        text: status === 'done' ? `✅ ${node.displayName}: ${detail}` : `💀 ${node.displayName}: ${detail}`,
        viewKey: this.viewKey(node),
        at: Date.now(),
      });
    }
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

  /** Agent-generated password per node (one strong password per account). */
  private nodePassword = new Map<string, string>();

  /** Get (or lazily generate) the strong password for this node's account. */
  private passwordFor(nodeId: string): string {
    let pw = this.nodePassword.get(nodeId);
    if (!pw) {
      pw = generatePassword(20);
      this.nodePassword.set(nodeId, pw);
    }
    return pw;
  }

  /** Surface the generated login + password to the UI for export (Registry). */
  private emitCredential(node: PipelineNode, login: Handle): void {
    this.send({
      type: 'pipelineCredential',
      nodeId: node.id,
      viewKey: this.viewKey(node),
      displayName: node.displayName,
      login,
      password: this.passwordFor(node.id),
    });
  }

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
        // Wait until the page is genuinely usable (reload once if blank) so we
        // don't hand off just because the page is still loading.
        await sandbox.waitReady();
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
    await sandbox.waitReady();

    // Fast safety check before invoking the brain — an obvious CAPTCHA/OTP.
    const pre = await detectHandoff(sandbox);
    if (pre) {
      this.pauseForHuman(node, viewKey, pre.reason);
      return true;
    }

    // The agent generates its own password for this account and surfaces it for
    // export; the FormAgent is allowed to type it.
    const password = this.passwordFor(node.id);
    this.emitCredential(node, handle);

    // Hand the page to the smart FormAgent: it reads the real interactable
    // elements, decides actions (fill/select/click/scroll), applies and verifies
    // them, and loops across steps until done or a genuine blocker.
    const agent = new FormAgent({
      openAiApiKey: this.llm.openAiApiKey,
      openAiModel: this.llm.openAiModel,
      onProgress: (line) => this.setStatus(node, 'working', line),
    });

    const outcome = await agent.drive(
      sandbox,
      prep.profile,
      {
        password,
        ...(node.kind === 'service' ? { username: handle } : {}),
        ...(prep.existingEmail ? { email: prep.existingEmail } : {}),
      },
    );

    if (outcome.status === 'needsHuman') {
      const reason = mapReason(outcome.reason, node.kind);
      this.pauseForHuman(node, viewKey, reason);
      return true;
    }

    this.setStatus(node, 'done', outcome.note ?? 'completed automatically');
    return false;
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
    this.send({
      type: 'agentMessage',
      role: 'status',
      text: `⏸ Paused on ${node.displayName}: ${view.detail}`,
      viewKey,
      at: Date.now(),
    });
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
