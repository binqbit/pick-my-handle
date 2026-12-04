import type { ServiceId } from '@pmh/core';

/**
 * Known profile-edit pages by service id. Only public profile settings
 * (name, bio, links, avatar); never security pages. A service missing here
 * falls back to the last URL the node's session had open.
 */
export const BRAND_SETTINGS_URLS: Readonly<Record<ServiceId, string>> = {
  github: 'https://github.com/settings/profile',
  gitlab: 'https://gitlab.com/-/user_settings/profile',
  npm: 'https://www.npmjs.com/settings/profile',
  dockerhub: 'https://app.docker.com/settings/general',
  x: 'https://x.com/settings/profile',
  instagram: 'https://www.instagram.com/accounts/edit/',
  reddit: 'https://www.reddit.com/settings/profile',
  bluesky: 'https://bsky.app/settings',
  mastodon: 'https://mastodon.social/settings/profile',
  threads: 'https://www.threads.net/',
  facebook: 'https://www.facebook.com/profile.php',
  pinterest: 'https://www.pinterest.com/settings/',
  youtube: 'https://studio.youtube.com/channel/editing/profile',
  twitch: 'https://www.twitch.tv/settings/profile',
  medium: 'https://medium.com/me/settings',
  devto: 'https://dev.to/settings',
  substack: 'https://substack.com/account/settings',
  soundcloud: 'https://soundcloud.com/you/profile',
  vimeo: 'https://vimeo.com/settings',
  spotify: 'https://www.spotify.com/account/profile/',
  aboutme: 'https://about.me/editor',
  linktree: 'https://linktr.ee/admin',
  gumroad: 'https://gumroad.com/settings/profile',
  patreon: 'https://www.patreon.com/settings/basics',
  kofi: 'https://ko-fi.com/manage/settings',
  producthunt: 'https://www.producthunt.com/my/settings/edit',
  linkedin: 'https://www.linkedin.com/in/me/',
  steam: 'https://steamcommunity.com/my/edit/info',
  itchio: 'https://itch.io/user/settings',
  discord: 'https://discord.com/channels/@me',
};

/** Prefix of every Brand-run `taskId` (`brand:<viewKey>`). */
export const BRAND_TASK_PREFIX = 'brand:';

/** `taskId` used for run-level Brand errors (not tied to one account). */
export const BRAND_RUN_TASK_ID = 'brand';

export function brandTaskId(viewKey: string): string {
  return `${BRAND_TASK_PREFIX}${viewKey}`;
}

export function isBrandTaskId(taskId: unknown): taskId is string {
  return typeof taskId === 'string' && taskId.startsWith(BRAND_TASK_PREFIX);
}

/** Which handler gets a `userCompleted` / `abort` message with this `taskId`. */
export function routeForTaskId(taskId: unknown): 'brand' | 'registration' {
  return isBrandTaskId(taskId) ? 'brand' : 'registration';
}

/** `service:github` / `github` -> `github`. */
function serviceOf(viewKeyOrService: string): string {
  return viewKeyOrService.startsWith('service:')
    ? viewKeyOrService.slice('service:'.length)
    : viewKeyOrService;
}

/**
 * Pick the page to open for a brand run: the known settings URL for the
 * service, otherwise the node's last known URL. Returns undefined when neither
 * is available.
 */
export function selectBrandSettingsUrl(
  viewKeyOrService: string,
  lastKnownUrl?: string | null,
  table: Readonly<Record<ServiceId, string>> = BRAND_SETTINGS_URLS,
): string | undefined {
  const known = Object.prototype.hasOwnProperty.call(table, serviceOf(viewKeyOrService))
    ? table[serviceOf(viewKeyOrService)]
    : undefined;
  if (known) return known;
  const last = (lastKnownUrl ?? '').trim();
  return last || undefined;
}
