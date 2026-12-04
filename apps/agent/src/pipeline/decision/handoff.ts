import type {
  AllowedBlockerType,
  ConsentRequestMessage,
  ConsentStep,
  CredentialsRequestMessage,
  HandoffMessage,
  VerifierResult,
} from './types.js';

/** Reasons a node can wait on a human, as shown on the pipeline card. */
export type HumanReason =
  | 'captcha'
  | 'challenge'
  | 'code'
  | 'phone'
  | 'deviceVerification'
  | 'payment'
  | 'consent'
  | 'credentials'
  | 'noKey';

/** Human-readable name per blocker type. */
export const BLOCKER_HUMAN_NAMES: Record<AllowedBlockerType, string> = {
  captcha: 'CAPTCHA',
  challenge: 'security check',
  code: 'verification code',
  phone: 'phone number',
  deviceVerification: 'device verification',
  payment: 'payment',
};

const CARD_TAIL = ' — then “✓ I did it”. Or “🤖 You decide” to let me choose.';

/** Short card text per HumanReason. */
export const HUMAN_CARD_TEXT: Record<HumanReason, string> = {
  captcha: `Solve the CAPTCHA${CARD_TAIL}`,
  challenge: `The site is showing a security check — please handle it in the live view${CARD_TAIL}`,
  code: `Enter the verification code sent to you${CARD_TAIL}`,
  phone: `Enter your phone number and any SMS code${CARD_TAIL}`,
  deviceVerification: `Approve this on your phone (scan the QR or confirm the prompt)${CARD_TAIL}`,
  payment: `Complete payment${CARD_TAIL}`,
  consent:
    'Review what will be confirmed — press “✓ I did it” to confirm (I’ll click exactly these), or confirm it yourself. “🤖 You decide” doesn’t count as consent.',
  credentials: `Sign in with your own credentials${CARD_TAIL}`,
  noKey: 'Planning needs an OpenAI API key. Set OPENAI_API_KEY and restart the agent.',
};

export function humanCardText(reason: HumanReason): string {
  return HUMAN_CARD_TEXT[reason];
}

const HANDOFF_ACTION: Record<AllowedBlockerType, string> = {
  captcha: 'Could you solve it in the live view, then confirm?',
  challenge:
    "I won't try to get past it myself. Could you handle it in the live view, then confirm?",
  code: 'Could you enter the code you received in the live view, then confirm?',
  phone: 'Could you enter your phone number (and any SMS code) in the live view, then confirm?',
  deviceVerification:
    'Could you approve it on your phone (scan the QR or confirm the prompt), then confirm?',
  payment: 'Could you complete the payment in the live view, then confirm?',
};

/** Builds the hand-off message. Only valid for a confirmed verification result. */
export function buildHandoff(
  verified: VerifierResult,
  screenshotBase64: string | null,
): HandoffMessage {
  if (verified.verdict !== 'confirmed') {
    throw new Error(
      `buildHandoff requires a confirmed VerifierResult, got verdict "${verified.verdict}"`,
    );
  }
  const type = verified.type;
  const name = BLOCKER_HUMAN_NAMES[type];
  const chatText =
    `I've filled in what I can. I can see a ${name} step now (${verified.whatIsVisible}) ` +
    `and I can't continue on my own: ${verified.reason}. ${HANDOFF_ACTION[type]}`;
  return {
    kind: 'handoff',
    blockerType: type,
    whatIsVisible: verified.whatIsVisible,
    reason: verified.reason,
    screenshotBase64,
    chatText,
  };
}

/** Plain-language request to confirm a consent step; lists every item. */
export function buildConsentRequest(consent: ConsentStep): ConsentRequestMessage {
  const parts = consent.items.map((it) =>
    it.kind === 'checkbox' ? `tick “${it.label.trim()}”` : `press “${it.label.trim()}”`,
  );
  const notice = consent.notice?.trim() ? ` The page says: “${consent.notice.trim()}”.` : '';
  const chatText =
    `This step means agreeing to the site's terms or creating the account, and that's your decision.${notice} ` +
    `If you confirm, I'll ${parts.join(', then ')}. Press “✓ I did it” to confirm, or do it yourself in the live view. ` +
    `“🤖 You decide” doesn't count as consent.`;
  return { kind: 'consentRequest', items: consent.items.map((it) => ({ ...it })), chatText };
}

export function buildCredentialsRequest(req: {
  service: string;
  note?: string;
}): CredentialsRequestMessage {
  const note = req.note?.trim() ? ` ${req.note.trim()}` : '';
  return {
    kind: 'credentialsRequest',
    service: req.service,
    chatText:
      `I need to get into ${req.service} and I can't create an account there on my own.${note} ` +
      `Could you sign in with your own credentials in the live view, or give them to me, then confirm?`,
  };
}
