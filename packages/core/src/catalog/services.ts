import type { ServiceDescriptor, ServiceId, Handle } from '../types.js';
import {
  nonEmpty,
  minLength,
  maxLength,
  alnum,
  alnumUnderscore,
  alnumDashUnderscore,
  alnumDotUnderscore,
  alnumDashDotUnderscore,
  noLeadingTrailingDot,
} from './rules.js';

/**
 * Comprehensive catalog of popular services and HOW each handle is checked.
 *
 * `checkMethod`:
 *   public-http   — fetch a unique profile URL; interpret status/body/redirect
 *   public-api    — hit a public JSON endpoint that answers existence
 *   auth-required — only checkable while authenticated (NEXT RELEASE)
 *   manual        — no reliable public signal; user confirms by hand
 *
 * Detection rules follow the well-known Sherlock/socialscan model (unique URL
 * per username; read status/body/redirect), hardened so blocked / rate-limited
 * / ambiguous responses resolve to `unverified` rather than a confident answer.
 *
 * Real sites change and deploy anti-bot defenses; probes are best effort. When
 * a probe cannot be interpreted confidently the result is `unverified`, never a
 * fabricated available/taken.
 */
export const SERVICE_CATALOG: ServiceDescriptor[] = [
  // ─── Developer / technical ────────────────────────────────────────────────
  {
    id: 'github',
    displayName: 'GitHub',
    category: 'developer',
    tier: 'mandatory',
    capability: 'api',
    mode: 'live',
    checkMethod: 'public-api',
    checkProbe: {
      urlTemplate: 'https://api.github.com/users/{handle}',
      httpMethod: 'GET',
      detect: 'status',
      headers: { Accept: 'application/vnd.github+json' },
    },
    namingRules: [nonEmpty, maxLength(39), alnumDashUnderscore],
  },
  {
    id: 'gitlab',
    displayName: 'GitLab',
    category: 'developer',
    tier: 'future',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-api',
    checkProbe: {
      urlTemplate: 'https://gitlab.com/api/v4/users?username={handle}',
      httpMethod: 'GET',
      detect: 'errorMessage',
      availableWhenBodyIncludes: '[]',
      takenWhenBodyIncludes: '"id"',
    },
    namingRules: [nonEmpty, minLength(2), maxLength(255), alnumDashDotUnderscore],
  },
  {
    id: 'npm',
    displayName: 'npm',
    category: 'developer',
    tier: 'future',
    capability: 'api',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://www.npmjs.com/~{handle}', detect: 'status' },
    namingRules: [nonEmpty, maxLength(214), alnumDashDotUnderscore],
  },
  {
    id: 'pypi',
    displayName: 'PyPI',
    category: 'developer',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://pypi.org/user/{handle}/', detect: 'status' },
    namingRules: [nonEmpty, alnumDashDotUnderscore],
  },
  {
    id: 'dockerhub',
    displayName: 'Docker Hub',
    category: 'developer',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-api',
    checkProbe: { urlTemplate: 'https://hub.docker.com/v2/users/{handle}/', detect: 'status' },
    namingRules: [nonEmpty, minLength(4), maxLength(30), alnum],
  },
  {
    id: 'crates',
    displayName: 'crates.io',
    category: 'developer',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://crates.io/users/{handle}', detect: 'status' },
    namingRules: [nonEmpty, alnumDashUnderscore],
  },
  {
    id: 'hackernews',
    displayName: 'Hacker News',
    category: 'developer',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-api',
    checkProbe: {
      urlTemplate: 'https://hacker-news.firebaseio.com/v0/user/{handle}.json',
      detect: 'errorMessage',
      availableWhenBodyIncludes: 'null',
      takenWhenBodyIncludes: '"created"',
    },
    namingRules: [nonEmpty, minLength(2), maxLength(15), alnumUnderscore],
  },
  {
    id: 'replit',
    displayName: 'Replit',
    category: 'developer',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://replit.com/@{handle}', detect: 'status' },
    namingRules: [nonEmpty, maxLength(30), alnumUnderscore],
  },

  // ─── Social ───────────────────────────────────────────────────────────────
  {
    id: 'x',
    displayName: 'X (Twitter)',
    category: 'social',
    tier: 'mandatory',
    capability: 'browser',
    mode: 'live',
    // Public profile route: taken handle => 200, free handle => 404. Verified live.
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://x.com/{handle}', detect: 'status' },
    namingRules: [nonEmpty, maxLength(15), alnumUnderscore],
  },
  {
    id: 'instagram',
    displayName: 'Instagram',
    category: 'social',
    tier: 'mandatory',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'auth-required',
    namingRules: [nonEmpty, maxLength(30), alnumDashDotUnderscore, noLeadingTrailingDot],
  },
  {
    id: 'tiktok',
    displayName: 'TikTok',
    category: 'social',
    tier: 'future',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://www.tiktok.com/@{handle}', detect: 'status' },
    namingRules: [nonEmpty, minLength(2), maxLength(24), alnumDashDotUnderscore],
  },
  {
    id: 'reddit',
    displayName: 'Reddit',
    category: 'social',
    tier: 'future',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-api',
    checkProbe: {
      urlTemplate: 'https://www.reddit.com/user/{handle}/about.json',
      detect: 'status',
    },
    namingRules: [nonEmpty, minLength(3), maxLength(20), alnumDashUnderscore],
  },
  {
    id: 'bluesky',
    displayName: 'Bluesky',
    category: 'social',
    tier: 'future',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-api',
    checkProbe: {
      urlTemplate:
        'https://bsky.social/xrpc/com.atproto.identity.resolveHandle?handle={handle}.bsky.social',
      detect: 'errorMessage',
      takenWhenBodyIncludes: '"did"',
      availableWhenBodyIncludes: 'Unable to resolve handle',
    },
    namingRules: [nonEmpty, minLength(3), maxLength(18), alnumDashUnderscore],
  },
  {
    id: 'mastodon',
    displayName: 'Mastodon (mastodon.social)',
    category: 'social',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://mastodon.social/@{handle}', detect: 'status' },
    namingRules: [nonEmpty, maxLength(30), alnumUnderscore],
  },
  {
    id: 'threads',
    displayName: 'Threads',
    category: 'social',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://www.threads.net/@{handle}', detect: 'status' },
    namingRules: [nonEmpty, maxLength(30), alnumDashDotUnderscore, noLeadingTrailingDot],
  },
  {
    id: 'facebook',
    displayName: 'Facebook',
    category: 'social',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'auth-required',
    namingRules: [nonEmpty, minLength(5), alnumDashDotUnderscore],
  },
  {
    id: 'pinterest',
    displayName: 'Pinterest',
    category: 'social',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://www.pinterest.com/{handle}/', detect: 'status' },
    namingRules: [nonEmpty, minLength(3), maxLength(30), alnumUnderscore],
  },

  // ─── Content / media ────────────────────────────────────────────────────────
  {
    id: 'youtube',
    displayName: 'YouTube',
    category: 'content',
    tier: 'future',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://www.youtube.com/@{handle}', detect: 'status' },
    namingRules: [nonEmpty, minLength(3), maxLength(30), alnumDashDotUnderscore],
  },
  {
    id: 'twitch',
    displayName: 'Twitch',
    category: 'content',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://www.twitch.tv/{handle}', detect: 'status' },
    namingRules: [nonEmpty, minLength(4), maxLength(25), alnumUnderscore],
  },
  {
    id: 'medium',
    displayName: 'Medium',
    category: 'content',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://medium.com/@{handle}', detect: 'status' },
    namingRules: [nonEmpty, maxLength(50), alnumDotUnderscore],
  },
  {
    id: 'devto',
    displayName: 'DEV Community',
    category: 'content',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-api',
    checkProbe: {
      urlTemplate: 'https://dev.to/api/users/by_username?url={handle}',
      detect: 'status',
    },
    namingRules: [nonEmpty, maxLength(30), alnumUnderscore],
  },
  {
    id: 'substack',
    displayName: 'Substack',
    category: 'content',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://{handle}.substack.com', detect: 'redirect' },
    namingRules: [nonEmpty, minLength(3), maxLength(30), alnumDashUnderscore],
  },
  {
    id: 'soundcloud',
    displayName: 'SoundCloud',
    category: 'content',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://soundcloud.com/{handle}', detect: 'status' },
    namingRules: [nonEmpty, minLength(3), maxLength(25), alnumDashUnderscore],
  },
  {
    id: 'vimeo',
    displayName: 'Vimeo',
    category: 'content',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://vimeo.com/{handle}', detect: 'status' },
    namingRules: [nonEmpty, minLength(3), maxLength(30), alnumUnderscore],
  },
  {
    id: 'spotify',
    displayName: 'Spotify',
    category: 'content',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    // Public user page: taken => 200, free => 404. Verified live.
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://open.spotify.com/user/{handle}', detect: 'status' },
    namingRules: [nonEmpty, alnum],
  },

  // ─── Professional / commerce ─────────────────────────────────────────────────
  {
    id: 'aboutme',
    displayName: 'About.me',
    category: 'professional',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://about.me/{handle}', detect: 'status' },
    namingRules: [nonEmpty, minLength(3), maxLength(32), alnumDashUnderscore],
  },
  {
    id: 'linktree',
    displayName: 'Linktree',
    category: 'professional',
    tier: 'future',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://linktr.ee/{handle}', detect: 'status' },
    namingRules: [nonEmpty, minLength(2), maxLength(30), alnumDotUnderscore],
  },
  {
    id: 'gumroad',
    displayName: 'Gumroad',
    category: 'commerce',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://{handle}.gumroad.com', detect: 'redirect' },
    namingRules: [nonEmpty, minLength(2), maxLength(30), alnumUnderscore],
  },
  {
    id: 'patreon',
    displayName: 'Patreon',
    category: 'commerce',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://www.patreon.com/{handle}', detect: 'status' },
    namingRules: [nonEmpty, maxLength(50), alnumUnderscore],
  },
  {
    id: 'kofi',
    displayName: 'Ko-fi',
    category: 'commerce',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://ko-fi.com/{handle}', detect: 'status' },
    namingRules: [nonEmpty, minLength(3), maxLength(30), alnum],
  },
  {
    id: 'producthunt',
    displayName: 'Product Hunt',
    category: 'professional',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://www.producthunt.com/@{handle}', detect: 'status' },
    namingRules: [nonEmpty, maxLength(30), alnumUnderscore],
  },
  {
    id: 'linkedin',
    displayName: 'LinkedIn',
    category: 'professional',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'auth-required',
    namingRules: [nonEmpty, minLength(3), maxLength(100), alnumDashUnderscore],
  },

  // ─── Gaming ───────────────────────────────────────────────────────────────────
  {
    id: 'steam',
    displayName: 'Steam',
    category: 'gaming',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: {
      urlTemplate: 'https://steamcommunity.com/id/{handle}',
      detect: 'errorMessage',
      availableWhenBodyIncludes: 'The specified profile could not be found',
      takenWhenBodyIncludes: 'g_rgProfileData',
    },
    namingRules: [nonEmpty, minLength(3), maxLength(32), alnumDashUnderscore],
  },
  {
    id: 'itchio',
    displayName: 'itch.io',
    category: 'gaming',
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    checkMethod: 'public-http',
    checkProbe: { urlTemplate: 'https://{handle}.itch.io', detect: 'redirect' },
    namingRules: [nonEmpty, minLength(3), maxLength(30), alnumDashUnderscore],
  },

  // ─── Messaging (app-required) ────────────────────────────────────────────────
  {
    id: 'telegram',
    displayName: 'Telegram',
    category: 'messaging',
    tier: 'future',
    capability: 'manual-app',
    mode: 'live',
    // Public t.me page: a real public handle renders a "tgme_page_extra" block;
    // a free handle only shows the generic Telegram logo page. Verified live.
    checkMethod: 'public-http',
    checkProbe: {
      urlTemplate: 'https://t.me/{handle}',
      detect: 'errorMessage',
      takenWhenBodyIncludes: 'tgme_page_extra',
      absenceMeans: 'available',
    },
    namingRules: [nonEmpty, minLength(5), maxLength(32), alnumUnderscore],
  },
  {
    id: 'discord',
    displayName: 'Discord',
    category: 'messaging',
    tier: 'optional',
    capability: 'manual-app',
    mode: 'live',
    checkMethod: 'manual',
    namingRules: [nonEmpty, minLength(2), maxLength(32)],
  },
];

/**
 * General popularity/importance (1–100) used to order services deterministically
 * when no brand-specific ranking applies. Applied to the catalog on load.
 */
export const POPULARITY: Record<ServiceId, number> = {
  // social
  x: 96,
  instagram: 98,
  tiktok: 94,
  youtube: 97,
  facebook: 95,
  reddit: 88,
  threads: 72,
  pinterest: 74,
  bluesky: 60,
  mastodon: 45,
  // developer
  github: 92,
  gitlab: 70,
  npm: 68,
  dockerhub: 66,
  pypi: 60,
  hackernews: 58,
  crates: 40,
  replit: 52,
  // content
  twitch: 82,
  medium: 70,
  substack: 72,
  soundcloud: 64,
  vimeo: 56,
  devto: 54,
  spotify: 90,
  // professional / commerce
  linkedin: 93,
  linktree: 76,
  producthunt: 62,
  patreon: 68,
  gumroad: 55,
  kofi: 50,
  aboutme: 44,
  // gaming
  steam: 80,
  itchio: 48,
  // messaging
  telegram: 86,
  discord: 84,
};
for (const s of SERVICE_CATALOG) {
  s.popularity = POPULARITY[s.id] ?? 30;
}

export function getService(id: ServiceId): ServiceDescriptor | undefined {
  return SERVICE_CATALOG.find((s) => s.id === id);
}

/** Services checkable WITHOUT auth in this release (public-http / public-api). */
export function publiclyCheckableServices(): ServiceDescriptor[] {
  return SERVICE_CATALOG.filter(
    (s) => s.checkMethod === 'public-http' || s.checkMethod === 'public-api',
  );
}

/** Default mandatory/future selection derived from the catalog tiers. */
export const DEFAULT_SELECTION: { mandatory: ServiceId[]; future: ServiceId[] } = {
  mandatory: SERVICE_CATALOG.filter((s) => s.tier === 'mandatory').map((s) => s.id),
  future: SERVICE_CATALOG.filter((s) => s.tier === 'future').map((s) => s.id),
};

/** Convenience: build the canonical profile URL for a handle, if the probe has one. */
export function profileUrl(service: ServiceDescriptor, handle: Handle): string | undefined {
  if (!service.checkProbe) return undefined;
  return service.checkProbe.urlTemplate.replace(/\{handle\}/g, encodeURIComponent(handle));
}
