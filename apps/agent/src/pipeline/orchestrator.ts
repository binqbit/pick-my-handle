import {
  buildPipeline,
  getService,
  EMAIL_PROVIDERS,
  REGISTRARS,
  type AgentToUi,
  type Handle,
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

      // Does the page need a human right now (captcha/login/…)?
      const handoff = await detectHandoff(sandbox);
      if (handoff) {
        const view: PipelineNodeView = {
          nodeId: node.id,
          kind: node.kind,
          displayName: node.displayName,
          viewKey,
          status: 'needsHuman',
          detail: humanDetail(handoff.reason, node.kind),
          humanReason: handoff.reason,
        };
        this.status.set(node.id, view);
        this.send({ type: 'pipelineNode', node: view });
        this.waiting = node.id;
        return; // pause the pipeline until pipelineUserCompleted
      }

      // Foundations always need the human to finish signup/login; services pause
      // too in this orchestration-first build (real scripted steps come later).
      const reason = node.kind === 'email' ? 'login' : node.kind === 'registrar' ? 'login' : 'confirmAccount';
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
      return;
    }

    this.running = false;
  }

  /** The user finished the paused node — mark done and continue. */
  async userCompleted(nodeId: string, handle: Handle, prep: PreparationConfig): Promise<void> {
    if (this.waiting !== nodeId) return;
    const node = this.nodes.find((n) => n.id === nodeId);
    if (node) this.setStatus(node, 'done', 'completed by you');
    this.waiting = null;
    this.cursor += 1;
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
