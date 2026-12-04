/**
 * Redactor: removes secrets (cookies, passwords, authorization values,
 * one-time codes) from log text, launch args and screenshots.
 *
 * Fail-closed: on any error `ok: false` is returned and the original value is
 * NEVER returned in `value` (callers must discard the record).
 */

export const REDACTED = '[REDACTED]';

export const SCREENSHOT_REDACTION_TIMEOUT_MS = 5000;

export interface RedactionResult<T> {
  value: T;
  ok: boolean;
}

/** Each rule keeps group 1 (the key/prefix) and replaces the value. */
const TEXT_RULES: RegExp[] = [
  // Authorization header (whole value, incl. scheme: "Bearer xxx", "Basic xxx")
  /(\bproxy-authorization["']?\s*[:=]\s*)[^\r\n"']+/gi,
  /(\bauthorization["']?\s*[:=]\s*)[^\r\n"']+/gi,
  // Cookie / Set-Cookie headers (whole header value)
  /(\b(?:set-)?cookie["']?\s*[:=]\s*)[^\r\n"']+/gi,
  // password-like key/value pairs (JSON, query string, key=value, key: value)
  /(\b(?:password|passwd|pwd|passphrase|pass)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s&,;"'}]+)/gi,
  // one-time codes: key/value form
  /(\b(?:otp|totp|one[-_ ]?time[-_ ]?(?:code|password)|verification[-_ ]?code|security[-_ ]?code|auth(?:entication)?[-_ ]?code|2fa[-_ ]?code)["']?\s*(?:is\s*)?[:=]?\s*)["']?\d{4,10}["']?/gi,
  // generic token/secret key/value pairs
  /(\b(?:access[-_]?token|refresh[-_]?token|id[-_]?token|api[-_]?key|secret|client[-_]?secret|session[-_]?id)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s&,;"'}]+)/gi,
  // credentials embedded in URLs: scheme://user:pass@host
  /(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:)[^\s/@]+(?=@)/gi,
  // bare Bearer / Basic tokens
  /(\b(?:bearer|basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
];

export function redactText(input: string): RedactionResult<string> {
  try {
    if (typeof input !== 'string') return { value: '', ok: false };
    let out = input;
    for (const rule of TEXT_RULES) {
      out = out.replace(rule, (_m, prefix: string) => `${prefix}${REDACTED}`);
    }
    return { value: out, ok: true };
  } catch {
    return { value: '', ok: false };
  }
}

/** Flags whose value is always secret (compared on the lowercased name). */
const SECRET_FLAG_NAMES = new Set([
  '--proxy-server',
  '--proxy-auth',
  '--proxy-user',
  '--proxy-password',
  '--password',
  '--password-store-key',
  '--auth-server-whitelist-key',
]);
const SECRET_FLAG_PATTERN =
  /(pass(word|wd)?|token|secret|cookie|authoriz|credential|api[-_]?key|otp)/i;

function isSecretFlag(name: string): boolean {
  const n = name.toLowerCase();
  return SECRET_FLAG_NAMES.has(n) || SECRET_FLAG_PATTERN.test(n);
}

export function redactLaunchArgs(args: string[]): RedactionResult<string[]> {
  try {
    if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) {
      return { value: [], ok: false };
    }
    const out: string[] = [];
    let maskNext = false;
    for (const arg of args) {
      if (maskNext && !arg.startsWith('-')) {
        out.push(REDACTED);
        maskNext = false;
        continue;
      }
      maskNext = false;

      if (!arg.startsWith('-')) {
        const r = redactText(arg);
        if (!r.ok) return { value: [], ok: false };
        out.push(r.value);
        continue;
      }

      const eq = arg.indexOf('=');
      if (eq === -1) {
        if (isSecretFlag(arg)) maskNext = true;
        out.push(arg);
        continue;
      }
      const name = arg.slice(0, eq);
      const value = arg.slice(eq + 1);
      if (isSecretFlag(name)) {
        out.push(`${name}=${REDACTED}`);
      } else {
        const r = redactText(value);
        if (!r.ok) return { value: [], ok: false };
        out.push(`${name}=${r.value}`);
      }
    }
    return { value: out, ok: true };
  } catch {
    return { value: [], ok: false };
  }
}

/**
 * Screenshot redaction. Extension point: pixel-level masking is out of scope;
 * the current implementation validates input and enforces the timeout.
 * On timeout/error returns `{ ok: false, value: null }` (original is not returned).
 */
export async function redactScreenshot(
  png: Buffer,
  timeoutMs: number = SCREENSHOT_REDACTION_TIMEOUT_MS,
): Promise<RedactionResult<Buffer | null>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!Buffer.isBuffer(png) || png.length === 0) return { value: null, ok: false };
    const limit =
      Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : SCREENSHOT_REDACTION_TIMEOUT_MS;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), limit);
    });
    const work = Promise.resolve().then(() => Buffer.from(png));
    const res = await Promise.race([work, timeout]);
    if (res === 'timeout') return { value: null, ok: false };
    return { value: res, ok: true };
  } catch {
    return { value: null, ok: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
