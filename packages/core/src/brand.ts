/**
 * Brand setup: pure input validation and result verification.
 * Framework-agnostic (no React, no Playwright).
 */

export const BRAND_DESCRIPTION_MAX = 500;
export const BRAND_LINKS_MAX = 5;
export const BRAND_LINK_MAX_LENGTH = 2048;
export const AVATAR_MAX_BYTES = 512 * 1024;
export const AVATAR_MIME_TYPES = ['image/png', 'image/jpeg'] as const;

/** How many leading characters of the description must be visible after saving. */
const BRAND_VERIFY_PREFIX = 40;

export type AvatarMime = (typeof AVATAR_MIME_TYPES)[number];

/** Avatar approved by the user (UserDecision acceptAvatar = true). */
export interface BrandAvatar {
  mime: AvatarMime;
  /** base64 without the data: prefix. Decoded size is at most AVATAR_MAX_BYTES. */
  dataBase64: string;
  source: 'generated' | 'custom';
}

export interface BrandSetupInput {
  /** Display name. Empty means "leave unchanged". */
  displayName?: string;
  /** 1..BRAND_DESCRIPTION_MAX characters after trim. */
  description: string;
  /** http(s) links only, no duplicates, at most BRAND_LINKS_MAX. */
  links: string[];
  /** Present only if the user approved the avatar. */
  avatar?: BrandAvatar;
}

/** Decoded byte size of a base64 string without decoding it. */
export function base64DecodedSize(b64: string): number {
  const clean = b64.replace(/\s/g, '');
  if (clean.length === 0) return 0;
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.floor(((clean.length - pad) * 3) / 4);
}

/** Accepts only http(s) URLs with a host and without credentials (user:pass@). */
export function isAllowedLink(url: string): boolean {
  if (typeof url !== 'string') return false;
  if (url.length === 0 || url.length > BRAND_LINK_MAX_LENGTH) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (!parsed.hostname) return false;
  if (parsed.username !== '' || parsed.password !== '') return false;
  return true;
}

function linkKey(link: string): string {
  try {
    return new URL(link).href;
  } catch {
    return link;
  }
}

/**
 * Trim, drop empties and duplicates (host compared case-insensitively),
 * keep first-occurrence order.
 */
export function normalizeLinks(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const link = String(item).trim();
    if (link === '') continue;
    const key = linkKey(link);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(link);
  }
  return out;
}

/** Returns a list of problems (empty = ok). */
export function validateBrandInput(input: Partial<BrandSetupInput> | undefined): string[] {
  const problems: string[] = [];
  if (!input) return ['brand: input is required'];

  const description = typeof input.description === 'string' ? input.description.trim() : '';
  if (description.length === 0) {
    problems.push('description: must not be empty');
  } else if (description.length > BRAND_DESCRIPTION_MAX) {
    problems.push(`description: must be at most ${BRAND_DESCRIPTION_MAX} characters`);
  }

  const links = Array.isArray(input.links) ? input.links : [];
  if (links.length > BRAND_LINKS_MAX) {
    problems.push(`links: at most ${BRAND_LINKS_MAX} links allowed`);
  }
  for (const link of normalizeLinks(links)) {
    if (!isAllowedLink(link)) problems.push(`links: not an allowed link: ${link.slice(0, 80)}`);
  }

  const avatar = input.avatar;
  if (avatar) {
    if (!(AVATAR_MIME_TYPES as readonly string[]).includes(avatar.mime)) {
      problems.push('avatar: unsupported image type');
    }
    if (base64DecodedSize(avatar.dataBase64) > AVATAR_MAX_BYTES) {
      problems.push('avatar: image is too large');
    }
  }

  return problems;
}

function squash(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * True when the visible page text contains the first 40 characters of the
 * description (whitespace-normalized, case-insensitive) and every link host.
 */
export function brandApplied(visibleText: string, input: BrandSetupInput): boolean {
  const text = squash(visibleText);
  const needle = squash(input.description).slice(0, BRAND_VERIFY_PREFIX).trim();
  if (needle !== '' && !text.includes(needle)) return false;
  for (const link of normalizeLinks(input.links)) {
    let host: string;
    try {
      host = new URL(link).hostname.toLowerCase();
    } catch {
      continue;
    }
    if (host && !text.includes(host)) return false;
  }
  return true;
}
