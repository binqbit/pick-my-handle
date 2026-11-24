import {
  buildProbeUrl,
  interpretProbe,
  type CheckProbe,
  type Handle,
  type ProbeResponse,
  type ServiceProvider,
} from '@pmh/core';

export interface HttpCheckOptions {
  timeoutMs: number;
  userAgent: string;
}

const DEFAULT_OPTS: HttpCheckOptions = {
  timeoutMs: 8000,
  userAgent:
    'PickMyHandle/0.1 (+https://github.com/; brand handle availability checker)',
};

/**
 * A ServiceProvider backed by a real HTTP probe. It maps the probe verdict into
 * the core RawCheck contract. Network errors / timeouts bubble up as thrown
 * errors so `resolveAvailability` records them as `unverified` (never available).
 */
export class HttpCheckProvider implements ServiceProvider {
  private readonly opts: HttpCheckOptions;

  constructor(
    private readonly probe: CheckProbe,
    opts: Partial<HttpCheckOptions> = {},
  ) {
    this.opts = { ...DEFAULT_OPTS, ...opts };
  }

  async checkAvailability(
    name: Handle,
  ): Promise<{ kind: 'available' | 'taken' | 'invalid' | 'unverified'; reason?: string }> {
    const url = buildProbeUrl(this.probe.urlTemplate, name);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.opts.timeoutMs);

    try {
      const response = await fetch(url, {
        method: this.probe.httpMethod ?? 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': this.opts.userAgent,
          Accept: '*/*',
          ...(this.probe.headers ?? {}),
        },
      });

      // Only read the body when the detector needs it (errorMessage mode).
      const needsBody = (this.probe.detect ?? 'status') === 'errorMessage';
      const body = needsBody ? await safeText(response) : '';

      const probeRes: ProbeResponse = {
        status: response.status,
        finalUrl: response.url,
        redirected: response.redirected,
        body,
      };

      const verdict = interpretProbe(this.probe, probeRes);
      switch (verdict.kind) {
        case 'available':
          return { kind: 'available' };
        case 'taken':
          return { kind: 'taken' };
        case 'unverified':
          return { kind: 'unverified', reason: verdict.reason };
      }
    } catch (e) {
      // Abort (timeout) or network failure -> unverified via thrown error.
      if (e instanceof Error && e.name === 'AbortError') {
        throw new Error(`timed out after ${this.opts.timeoutMs}ms`);
      }
      throw e instanceof Error ? e : new Error(String(e));
    } finally {
      clearTimeout(timer);
    }
  }
}

async function safeText(res: Response): Promise<string> {
  try {
    // Cap body size so a huge page can't blow up memory; markers appear early.
    const text = await res.text();
    return text.length > 200_000 ? text.slice(0, 200_000) : text;
  } catch {
    return '';
  }
}
