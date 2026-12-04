/**
 * Pure helpers for building multimodal (text + screenshot) chat-completions
 * requests and for keeping image bytes out of logs.
 */

export type ImageDetail = 'low' | 'high' | 'auto';

export type UserContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail: ImageDetail } };

export interface UserMessage {
  role: 'user';
  content: string | UserContentPart[];
}

/**
 * Build the planner's user message. With a screenshot (base64 JPEG) the content
 * is a [text, image_url] array (OpenAI chat-completions multimodal format);
 * without one it is the plain text string, exactly as before.
 */
export function buildUserMessage(
  text: string,
  screenshotBase64: string | null | undefined,
  detail: ImageDetail = 'high',
): UserMessage {
  if (!screenshotBase64) return { role: 'user', content: text };
  return {
    role: 'user',
    content: [
      { type: 'text', text },
      {
        type: 'image_url',
        image_url: { url: `data:image/jpeg;base64,${screenshotBase64}`, detail },
      },
    ],
  };
}

/** True when the message carries an image part. */
export function hasImage(msg: UserMessage): boolean {
  return Array.isArray(msg.content) && msg.content.some((p) => p.type === 'image_url');
}

/** Did the API reject the request because of the image input? (HTTP 400 + image/vision wording) */
export function isImageRejection(status: number, body: string): boolean {
  return status === 400 && /image|vision/i.test(body);
}

const DATA_IMAGE = /^data:image\/[a-z0-9.+-]+;base64,/i;

/**
 * Deep-copy `value`, replacing any data-URL image (or raw base64 under an
 * `image_url.url`) with a "[image N bytes]" placeholder. Safe for logging.
 */
export function redactImages<T>(value: T): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      if (DATA_IMAGE.test(v)) {
        const b64 = v.slice(v.indexOf(',') + 1);
        return `[image ${Math.floor((b64.length * 3) / 4)} bytes]`;
      }
      return v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = walk(val);
      return out;
    }
    return v;
  };
  return walk(value) as T;
}

export interface RawResponse {
  status: number;
  body: string;
}

export interface VisionSendResult extends RawResponse {
  /** The final response came from a request that carried the image. */
  usedImage: boolean;
  /** The image attempt was rejected and we retried text-only. */
  imageRejected: boolean;
}

/**
 * Send the user message with the screenshot; if the API rejects the image
 * (HTTP 400 mentioning image/vision), retry once text-only. `send` performs one
 * HTTP request for a given user message.
 */
export async function sendWithImageFallback(
  text: string,
  screenshotBase64: string | null | undefined,
  send: (msg: UserMessage) => Promise<RawResponse>,
  detail: ImageDetail = 'high',
): Promise<VisionSendResult> {
  const withImage = buildUserMessage(text, screenshotBase64, detail);
  if (!hasImage(withImage)) {
    return { ...(await send(withImage)), usedImage: false, imageRejected: false };
  }
  const first = await send(withImage);
  if (isImageRejection(first.status, first.body)) {
    const second = await send(buildUserMessage(text, null));
    return { ...second, usedImage: false, imageRejected: true };
  }
  return { ...first, usedImage: true, imageRejected: false };
}
