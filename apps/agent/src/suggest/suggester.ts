import { classifyInput, generateCandidates, type Handle, type InputKind } from '@pmh/core';

export interface SuggestResult {
  kind: InputKind;
  candidates: Handle[];
  enriched: boolean;
}

export interface SuggesterOptions {
  openAiApiKey: string | null;
  openAiModel: string;
}

/**
 * Suggests handle candidates from raw input.
 *
 * Always starts from the deterministic core classifier + generator (works with
 * no network/key). When an OpenAI key is present, it asks the model for extra
 * brand-y, available-sounding handles and merges them in — never replacing the
 * deterministic base, so suggestions are reliable even if the LLM fails.
 */
export class Suggester {
  constructor(private readonly opts: SuggesterOptions) {}

  async suggest(input: string): Promise<SuggestResult> {
    const cls = classifyInput(input);
    const base = generateCandidates(cls, input);

    if (!this.opts.openAiApiKey) {
      return { kind: cls.kind, candidates: base, enriched: false };
    }

    try {
      const extra = await this.llmSuggest(input, cls.kind);
      const merged = dedupeSanitize([...base, ...extra]);
      return { kind: cls.kind, candidates: merged, enriched: extra.length > 0 };
    } catch (e) {
      // LLM failure must never break suggestions — fall back to deterministic.
      // eslint-disable-next-line no-console
      console.warn('⚠️  LLM suggestion failed, using deterministic candidates:', e instanceof Error ? e.message : e);
      return { kind: cls.kind, candidates: base, enriched: false };
    }
  }

  private async llmSuggest(input: string, kind: InputKind): Promise<Handle[]> {
    const prompt = buildPrompt(input, kind);
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.opts.openAiApiKey}`,
      },
      body: JSON.stringify({
        model: this.opts.openAiModel,
        messages: [
          {
            role: 'system',
            content:
              'You suggest short, brandable social/dev handles. Reply ONLY with a JSON array of lowercase handle strings (letters, digits, underscore or dash; no spaces). 6 items max.',
          },
          { role: 'user', content: prompt },
        ],
        temperature: 0.7,
      }),
    });
    if (!res.ok) throw new Error(`openai ${res.status}`);
    const data = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const content = data.choices?.[0]?.message?.content ?? '[]';
    return parseHandleArray(content);
  }
}

function buildPrompt(input: string, kind: InputKind): string {
  switch (kind) {
    case 'username':
      return `The user wants the handle "${input}". Suggest a few close alternatives in case it's taken.`;
    case 'brandName':
      return `Brand name: "${input}". Suggest handles (concatenated, underscore, dash, or short variants).`;
    case 'description':
      return `Brand description: "${input}". Suggest short, catchy handles that capture it.`;
  }
}

/** Extract a JSON array of handles from an LLM response, tolerating code fences. */
function parseHandleArray(content: string): Handle[] {
  const match = content.match(/\[[\s\S]*\]/);
  if (!match) return [];
  try {
    const arr = JSON.parse(match[0]) as unknown;
    if (!Array.isArray(arr)) return [];
    return dedupeSanitize(arr.filter((x): x is string => typeof x === 'string'));
  } catch {
    return [];
  }
}

function dedupeSanitize(handles: string[]): Handle[] {
  const seen = new Set<string>();
  const out: Handle[] = [];
  for (const h of handles) {
    const clean = h.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out.slice(0, 12);
}
