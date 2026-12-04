export interface ChatResponderOptions {
  openAiApiKey: string | null;
  openAiModel: string;
  /** Reasoning depth for reasoning models (low|medium|high). */
  reasoningEffort?: string;
}

/**
 * The debug-chat brain. Answers the user's free-text questions about what the
 * agent is doing, using the live pipeline activity summary as context. When
 * there's no OpenAI key it falls back to returning the raw activity summary so
 * the chat still gives useful information offline.
 */
export class ChatResponder {
  constructor(private readonly opts: ChatResponderOptions) {}

  async reply(userText: string, activity: string | undefined): Promise<string> {
    const context = activity ?? 'No registration pipeline is running yet.';

    if (!this.opts.openAiApiKey) {
      // Offline: echo the current activity so the user still learns the state.
      return `${context}\n\n(Offline — start the agent with an OpenAI key for conversational answers.)`;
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
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: `Current activity:\n${context}\n\nUser asks: ${userText}` },
          ],
        }),
      });
      if (!res.ok) throw new Error(`openai ${res.status}`);
      const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const content = data.choices?.[0]?.message?.content?.trim();
      return content && content.length > 0 ? content : context;
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn(
        '⚠️  chat reply failed, returning activity summary:',
        e instanceof Error ? e.message : e,
      );
      return context;
    }
  }
}

const SYSTEM_PROMPT =
  'You are the PickMyHandle registration agent, talking to the user in a debug ' +
  'chat sidebar. You help them launch a brand by registering handles/accounts across ' +
  'services. You run isolated browser sessions on the backend and auto-fill non-secret ' +
  'signup fields (name, date of birth, gender, phone, bio, username) and type your own ' +
  'generated passwords. You pause ONLY for genuine blockers: CAPTCHA, SMS/OTP codes, ' +
  'payment, or a login you have no credentials for.\n\n' +
  'Answer the user concisely and concretely about what you are doing, why a step is ' +
  'paused, or how they can help (e.g. "solve the CAPTCHA in the live view, then click ' +
  'I\'m done"). Use the provided current-activity context. If they give a hint, acknowledge ' +
  'it. Keep replies short (1-4 sentences). Do not invent progress you have not made.';
