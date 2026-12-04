import { describe, expect, it } from 'vitest';
import {
  buildUserMessage,
  hasImage,
  isImageRejection,
  redactImages,
  sendWithImageFallback,
  type UserMessage,
} from './visionRequest.js';

describe('buildUserMessage', () => {
  it('adds a jpeg image_url part next to the text when a screenshot exists', () => {
    const msg = buildUserMessage('{"a":1}', 'QUJD');
    expect(hasImage(msg)).toBe(true);
    expect(msg.content).toEqual([
      { type: 'text', text: '{"a":1}' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD', detail: 'high' } },
    ]);
  });

  it('is a plain string without a screenshot', () => {
    expect(buildUserMessage('hi', null)).toEqual({ role: 'user', content: 'hi' });
    expect(hasImage(buildUserMessage('hi', undefined))).toBe(false);
  });
});

describe('isImageRejection', () => {
  it('matches only HTTP 400 mentioning image or vision', () => {
    expect(isImageRejection(400, '{"error":{"message":"Invalid image_url"}}')).toBe(true);
    expect(isImageRejection(400, 'model does not support vision')).toBe(true);
    expect(isImageRejection(400, 'bad reasoning_effort')).toBe(false);
    expect(isImageRejection(500, 'image')).toBe(false);
  });
});

describe('sendWithImageFallback', () => {
  it('sends the image and keeps it when accepted', async () => {
    const seen: UserMessage[] = [];
    const out = await sendWithImageFallback('t', 'QUJD', async (m) => {
      seen.push(m);
      return { status: 200, body: '{}' };
    });
    expect(seen).toHaveLength(1);
    expect(out).toMatchObject({ usedImage: true, imageRejected: false });
  });

  it('retries text-only when the image is rejected', async () => {
    const seen: UserMessage[] = [];
    const out = await sendWithImageFallback('t', 'QUJD', async (m) => {
      seen.push(m);
      return hasImage(m)
        ? { status: 400, body: 'image input not supported' }
        : { status: 200, body: 'ok' };
    });
    expect(seen.map(hasImage)).toEqual([true, false]);
    expect(out).toMatchObject({ status: 200, body: 'ok', usedImage: false, imageRejected: true });
  });

  it('does not retry on unrelated errors, and sends text-only without a screenshot', async () => {
    let calls = 0;
    const out = await sendWithImageFallback('t', 'QUJD', async () => {
      calls++;
      return { status: 429, body: 'rate limit' };
    });
    expect(calls).toBe(1);
    expect(out.status).toBe(429);
    const noShot = await sendWithImageFallback('t', null, async (m) => {
      expect(hasImage(m)).toBe(false);
      return { status: 200, body: '' };
    });
    expect(noShot.usedImage).toBe(false);
  });
});

describe('redactImages', () => {
  it('replaces data-URL images with a size placeholder and leaves the rest', () => {
    const b64 = 'A'.repeat(400);
    const input = {
      n: 1,
      parts: [{ type: 'text', text: 'x' }, { image_url: { url: `data:image/jpeg;base64,${b64}` } }],
    };
    const out = redactImages(input);
    expect(JSON.stringify(out)).not.toContain(b64);
    expect(out.parts[1]).toEqual({ image_url: { url: '[image 300 bytes]' } });
    expect(out.parts[0]).toEqual({ type: 'text', text: 'x' });
    expect(input.parts[1]!.image_url!.url).toContain(b64); // original untouched
  });
});
