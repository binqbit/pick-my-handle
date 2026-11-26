import { sendWithImageFallback, type RawResponse, type UserMessage } from '../visionRequest.js';
import type { LlmClient } from './types.js';

const ENDPOINT = 'https://api.openai.com/v1/chat/completions';

/** Split a user message into its text and (optional) base64 screenshot. */
function splitMessage(msg: UserMessage): { text: string; image: string | null } {
  if (typeof msg.content === 'string') return { text: msg.content, image: null };
  let text = '';
  let image: string | null = null;
  for (const part of msg.content) {
    if (part.type === 'text') text += part.text;
    else image = part.image_url.url.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
  }
  return { text, image };
}

/**
 * OpenAI chat-completions client. Sets `reasoning_effort` and deliberately
 * omits `temperature` (reasoning models reject non-default values). If the API
 * rejects the screenshot, the request is retried once text-only.
 */
export function createOpenAiLlmClient(apiKey: string, model: string): LlmClient {
  return {
    async send(systemPrompt, userMessage, opts): Promise<RawResponse> {
      const { text, image } = splitMessage(userMessage);
      const post = async (msg: UserMessage): Promise<RawResponse> => {
        const res = await fetch(ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model,
            reasoning_effort: opts.reasoningEffort || 'high',
            messages: [{ role: 'system', content: systemPrompt }, msg],
          }),
        });
        return { status: res.status, body: await res.text() };
      };
      const out = await sendWithImageFallback(text, image, post);
      return { status: out.status, body: out.body };
    },
  };
}
