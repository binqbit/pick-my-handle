/**
 * Chat commands that switch `PreparationConfig.autoConsent` for the running
 * pipeline. "on": the agent may accept terms on the user's behalf; "off": it
 * asks before every consent step again.
 */

const OFF =
  /\b(ask me (first )?before (accepting|agreeing to) (the )?terms|don'?t accept (the )?terms|do not accept (the )?terms|stop accepting (the )?terms|auto[- ]?consent (off|disable)|disable auto[- ]?consent)\b|(питай|спитай) мене перед|не погоджуйся з умовами|не приймай умови|спрашивай меня перед|не соглашайся с условиями|не принимай условия/i;

const ON =
  /\b((you (may|can) )?(accept|agree to) (the )?terms (for me|on my behalf)|you (may|can) accept (the )?terms|auto[- ]?consent( on| enable)?|enable auto[- ]?consent)\b|погоджуйся з умовами|приймай умови|соглашайся с условиями|принимай условия/i;

/** 'on' | 'off' for an autoConsent command, null for any other text. */
export function parseAutoConsentCommand(text: string): 'on' | 'off' | null {
  const t = text.trim();
  if (!t) return null;
  if (OFF.test(t)) return 'off';
  if (ON.test(t)) return 'on';
  return null;
}
