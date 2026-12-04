import {
  classifyInput,
  generateCandidates,
  rankServicesDeterministic,
  type Handle,
  type InputKind,
} from '@pmh/core';

export interface SuggestResult {
  kind: InputKind;
  candidates: Handle[];
  /** True when the LLM classified the intent and proposed handles. */
  enriched: boolean;
}

export interface SuggesterOptions {
  openAiApiKey: string | null;
  openAiModel: string;
  /** Reasoning depth for reasoning models (low|medium|high). */
  reasoningEffort?: string;
}

/**
 * Suggests handle candidates from raw input.
 *
 * When an OpenAI key is present, the LLM is the AUTHORITATIVE classifier: it
 * decides the intent (username / brandName / description) from the query's
 * meaning — not word count — and proposes handles in the same call. The
 * deterministic core classifier/generator is only the OFFLINE fallback (and a
 * safety net if the LLM call fails), so suggestions always work.
 */
export class Suggester {
  constructor(private readonly opts: SuggesterOptions) {}

  /**
   * Pick brand-fit domain TLD extras (without the leading dot) from a provided
   * pool. LLM-driven when a key is present; otherwise returns a sensible
   * default slice. The caller merges these with the mandatory TLDs and caps.
   */
  async suggestTlds(input: string, pool: readonly string[], max: number): Promise<string[]> {
    if (!this.opts.openAiApiKey) {
      return pool.slice(0, max);
    }
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.opts.openAiApiKey}`,
        },
        body: JSON.stringify({
          model: this.opts.openAiModel,
          reasoning_effort: this.opts.reasoningEffort ?? 'high',
          messages: [
            {
              role: 'system',
              content:
                `Choose up to ${max} domain TLDs (no leading dot) that best fit this brand, ` +
                `ONLY from this allowed list: ${pool.join(', ')}. ` +
                "Prefer ones matching the brand's industry (e.g. .ai/.dev/.tech for tech, " +
                '.shop/.store for commerce). Reply ONLY with a JSON array of strings.',
            },
            { role: 'user', content: input },
          ],
        }),
      });
      if (!res.ok) throw new Error(`openai ${res.status}`);
      const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const content = data.choices?.[0]?.message?.content ?? '[]';
      const match = content.match(/\[[\s\S]*\]/);
      if (!match) return pool.slice(0, max);
      const arr = JSON.parse(match[0]) as unknown;
      if (!Array.isArray(arr)) return pool.slice(0, max);
      const allowed = new Set(pool.map((t) => t.toLowerCase()));
      const picked = arr
        .filter((x): x is string => typeof x === 'string')
        .map((t) => t.trim().toLowerCase().replace(/^\./, ''))
        .filter((t) => allowed.has(t));
      return picked.length > 0 ? picked.slice(0, max) : pool.slice(0, max);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn(
        '⚠️  LLM TLD pick failed, using default pool:',
        e instanceof Error ? e.message : e,
      );
      return pool.slice(0, max);
    }
  }

  /**
   * Rank services for a brand description. LLM-driven when a key is present
   * (returns best-fit-first order + mandatory/future counts); otherwise the
   * deterministic popularity ranking. Only ids present in `allowed` are kept,
   * and any missing catalog ids are appended so the order is always complete.
   */
  async rankServices(
    description: string,
    allowed: readonly string[],
  ): Promise<{ order: string[]; mandatoryCount: number; futureCount: number; enriched: boolean }> {
    const fallback = () => {
      const det = rankServicesDeterministic();
      return {
        order: det.order,
        mandatoryCount: det.mandatoryCount,
        futureCount: det.futureCount,
        enriched: false,
      };
    };

    if (!this.opts.openAiApiKey || !description.trim()) return fallback();

    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.opts.openAiApiKey}`,
        },
        body: JSON.stringify({
          model: this.opts.openAiModel,
          reasoning_effort: this.opts.reasoningEffort ?? 'high',
          messages: [
            {
              role: 'system',
              content:
                'You rank social/dev/content services by how well they fit a brand. ' +
                `Choose ONLY from these service ids: ${allowed.join(', ')}. ` +
                'Order them best-fit first. Also decide mandatoryCount (the top ~10 most ' +
                'essential for this brand) and futureCount (mandatory plus nice-to-have, ~15-25). ' +
                'Reply ONLY with JSON: {"order":["id1","id2",...],"mandatoryCount":N,"futureCount":M}.',
            },
            { role: 'user', content: description },
          ],
        }),
      });
      if (!res.ok) throw new Error(`openai ${res.status}`);
      const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const content = data.choices?.[0]?.message?.content ?? '{}';
      const match = content.match(/\{[\s\S]*\}/);
      if (!match) throw new Error('no JSON');
      const obj = JSON.parse(match[0]) as {
        order?: unknown;
        mandatoryCount?: unknown;
        futureCount?: unknown;
      };

      const allowedSet = new Set(allowed);
      const seen = new Set<string>();
      const order: string[] = [];
      if (Array.isArray(obj.order)) {
        for (const x of obj.order) {
          if (typeof x === 'string' && allowedSet.has(x) && !seen.has(x)) {
            seen.add(x);
            order.push(x);
          }
        }
      }
      // Append any catalog ids the LLM omitted (so the order is complete).
      for (const id of allowed) if (!seen.has(id)) order.push(id);

      const n = order.length;
      const mandatoryCount = clampInt(obj.mandatoryCount, 10, 1, n);
      const futureCount = clampInt(obj.futureCount, 20, mandatoryCount, n);
      return { order, mandatoryCount, futureCount, enriched: true };
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn(
        '⚠️  LLM ranking failed, using deterministic order:',
        e instanceof Error ? e.message : e,
      );
      return fallback();
    }
  }

  async suggest(input: string): Promise<SuggestResult> {
    // Deterministic baseline — offline fallback and safety net.
    const cls = classifyInput(input);
    const base = generateCandidates(cls, input);

    if (!this.opts.openAiApiKey) {
      return { kind: cls.kind, candidates: base, enriched: false };
    }

    try {
      const llm = await this.llmClassifyAndSuggest(input);
      // Use the LLM's intent; merge its handles over deterministic variants for
      // that intent so we always have a few options even if the LLM is terse.
      const forKind = generateCandidates({ ...cls, kind: llm.kind }, input);
      const merged = dedupeSanitize([...llm.candidates, ...forKind]);
      return {
        kind: llm.kind,
        candidates: merged.length > 0 ? merged : base,
        enriched: llm.candidates.length > 0,
      };
    } catch (e) {
      // LLM failure must never break suggestions — fall back to deterministic.
      // eslint-disable-next-line no-console
      console.warn(
        '⚠️  LLM classify/suggest failed, using deterministic fallback:',
        e instanceof Error ? e.message : e,
      );
      return { kind: cls.kind, candidates: base, enriched: false };
    }
  }

  /**
   * One LLM call that BOTH classifies the intent and proposes handles. This is
   * the authoritative classifier when a key is present.
   */
  private async llmClassifyAndSuggest(
    input: string,
  ): Promise<{ kind: InputKind; candidates: Handle[] }> {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.opts.openAiApiKey}`,
      },
      body: JSON.stringify({
        model: this.opts.openAiModel,
        reasoning_effort: this.opts.reasoningEffort ?? 'high',
        messages: [
          {
            role: 'system',
            content:
              'You classify a brand/handle search query and propose social & dev handles. ' +
              'Decide the intent:\n' +
              '- "username": a specific handle the user already wants to claim.\n' +
              '- "brandName": a ready brand name to turn into handle variants.\n' +
              '- "description": a description of a brand, or a request to invent brand names.\n' +
              'Then propose up to 8 short, brandable, ASCII handles (letters, digits, _ or -; ' +
              'no spaces; romanize non-Latin input). ' +
              'Reply ONLY with JSON: {"kind":"username|brandName|description","candidates":["h1","h2"]}.',
          },
          { role: 'user', content: input },
        ],
        // Note: some models only accept the default temperature, so we don't set it.
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`openai ${res.status}${body ? `: ${body.slice(0, 200)}` : ''}`);
    }
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const content = data.choices?.[0]?.message?.content ?? '{}';
    return parseClassifyResponse(content);
  }
}

const VALID_KINDS: InputKind[] = ['username', 'brandName', 'description'];

/** Parse the LLM's {kind, candidates} JSON, tolerating code fences / extra text. */
function parseClassifyResponse(content: string): { kind: InputKind; candidates: Handle[] } {
  const match = content.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('no JSON object in LLM response');
  const obj = JSON.parse(match[0]) as { kind?: unknown; candidates?: unknown };
  const kind = VALID_KINDS.includes(obj.kind as InputKind) ? (obj.kind as InputKind) : 'brandName';
  const candidates = Array.isArray(obj.candidates)
    ? dedupeSanitize(obj.candidates.filter((x): x is string => typeof x === 'string'))
    : [];
  return { kind, candidates };
}

/** Coerce an unknown to an int within [min, max], with a default. */
function clampInt(v: unknown, def: number, min: number, max: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : def;
  return Math.max(min, Math.min(max, n));
}

function dedupeSanitize(handles: string[]): Handle[] {
  const seen = new Set<string>();
  const out: Handle[] = [];
  for (const h of handles) {
    const clean = h
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out.slice(0, 12);
}
