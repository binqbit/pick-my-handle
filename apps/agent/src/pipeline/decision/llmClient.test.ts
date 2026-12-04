import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOpenAiLlmClient } from './llmClient.js';
import { buildUserMessage } from '../visionRequest.js';

afterEach(() => vi.unstubAllGlobals());

describe('createOpenAiLlmClient', () => {
  it('sends reasoning_effort and no temperature', async () => {
    const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const client = createOpenAiLlmClient('sk-test', 'gpt-x');
    const res = await client.send('sys', buildUserMessage('hi', 'AAAA'), {
      reasoningEffort: 'high',
    });

    expect(res).toEqual({ status: 200, body: '{"ok":true}' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe('gpt-x');
    expect(body.reasoning_effort).toBe('high');
    expect('temperature' in body).toBe(false);
    expect(body.messages[0]).toEqual({ role: 'system', content: 'sys' });
    expect(JSON.stringify(body.messages[1])).toContain('image_url');
  });

  it('retries text-only when the image is rejected', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('invalid image', { status: 400 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const client = createOpenAiLlmClient('sk-test', 'gpt-x');
    const res = await client.send('sys', buildUserMessage('hi', 'AAAA'), {
      reasoningEffort: 'high',
    });

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const second = JSON.parse(
      (fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(second.messages[1].content).toBe('hi');
    expect('temperature' in second).toBe(false);
  });
});
