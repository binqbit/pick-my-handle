import type {
  AllowedBlockerType,
  CredentialsRequestMessage,
  HandoffMessage,
  VerifierResult,
} from './types.js';

/** Reasons a node can wait on a human, as shown on the pipeline card. */
export type HumanReason =
  | 'captcha'
  | 'code'
  | 'deviceVerification'
  | 'payment'
  | 'credentials'
  | 'noKey';

/** Human-readable name per blocker type. */
export const BLOCKER_HUMAN_NAMES: Record<AllowedBlockerType, string> = {
  captcha: 'CAPTCHA',
  code: 'verification code',
  deviceVerification: 'device verification',
  payment: 'payment',
};

const CARD_TAIL = ' — then “✓ I did it”. Or “🤖 You decide” to let me choose.';

/** Short card text per HumanReason. */
export const HUMAN_CARD_TEXT: Record<HumanReason, string> = {
  captcha: `Solve the CAPTCHA${CARD_TAIL}`,
  code: `Enter the verification code sent to you${CARD_TAIL}`,
  deviceVerification: `Approve this on your phone (scan the QR or confirm the prompt)${CARD_TAIL}`,
  payment: `Complete payment${CARD_TAIL}`,
  credentials: `Sign in with your own credentials${CARD_TAIL}`,
  noKey: 'Planning needs an OpenAI API key. Set OPENAI_API_KEY and restart the agent.',
};

export function humanCardText(reason: HumanReason): string {
  return HUMAN_CARD_TEXT[reason];
}

const HANDOFF_ACTION: Record<AllowedBlockerType, string> = {
  captcha: 'Could you solve it in the live view, then confirm?',
  code: 'Could you enter the code you received in the live view, then confirm?',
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
