import type { BrowserContext } from 'playwright';
import { mkdirSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { BrandAvatar, NavigationState, ServiceId, SessionId } from '@pmh/core';
import { errorMessage } from '../shared/errors.js';

export type StorageStateLike = {
  cookies?: Parameters<BrowserContext['addCookies']>[0];
  origins?: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>;
};

/** Validate a saved storageState (object or JSON string). Never throws; keeps cookies + localStorage only. */
export function parseStorageState(
  raw: unknown,
): { ok: true; state: StorageStateLike } | { ok: false; error: string } {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!v || typeof v !== 'object' || Array.isArray(v))
      return { ok: false, error: 'storageState is not an object' };
    const o = v as { cookies?: unknown; origins?: unknown };
    if (o.cookies !== undefined && !Array.isArray(o.cookies))
      return { ok: false, error: 'storageState.cookies is not an array' };
    if (o.origins !== undefined && !Array.isArray(o.origins))
      return { ok: false, error: 'storageState.origins is not an array' };
    const origins = ((o.origins ?? []) as Array<{ origin?: unknown; localStorage?: unknown }>).map(
      (x) => {
        if (!x || typeof x.origin !== 'string')
          throw new Error('storageState origin entry is malformed');
        return {
          origin: x.origin,
          localStorage: Array.isArray(x.localStorage) ? x.localStorage : [],
        };
      },
    );
    return {
      ok: true,
      state: { cookies: (o.cookies ?? []) as StorageStateLike['cookies'], origins },
    };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/**
 * Write the avatar to a temp file under `dir`, hand its path to `setFiles`,
 * and always delete the file afterwards (success or failure).
 */
export async function uploadAvatarFile(
  setFiles: (path: string) => Promise<unknown>,
  avatar: BrandAvatar,
  dir: string,
): Promise<{ ok: boolean; message?: string }> {
  const ext = avatar.mime === 'image/png' ? 'png' : 'jpg';
  const tmpDir = join(dir, 'tmp');
  const file = join(tmpDir, `avatar-${randomUUID()}.${ext}`);
  try {
    mkdirSync(tmpDir, { recursive: true });
    await writeFile(file, Buffer.from(avatar.dataBase64, 'base64'));
    await setFiles(file);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: errorMessage(e) };
  } finally {
    await rm(file, { force: true }).catch(() => undefined);
  }
}

let sessionCounter = 0;
export function newSessionId(service: ServiceId): SessionId {
  sessionCounter += 1;
  return `sess_${service}_${Date.now()}_${sessionCounter}`;
}

/** Result of a user navigation command. */
export interface NavResult {
  ok: boolean;
  error?: string;
  state: NavigationState;
}

export const NAVIGATE_TIMEOUT_MS = 30_000;

/** http/https (case-insensitive), 1 to 2048 chars, parseable by `URL`. */
export function isValidGotoUrl(url: string): boolean {
  if (url.length < 1 || url.length > 2048) return false;
  if (!/^https?:\/\//i.test(url)) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** One interactable element the LLM planner can reason about and target. */
export interface Interactable {
  /** Stable handle (data-pmh-ref) used to target the element in an action. */
  ref: string;
  kind: 'input' | 'textarea' | 'select' | 'button';
  /** Best human-readable label (aria-label / placeholder / name / text). */
  label: string;
  inputType?: string;
  value?: string;
  /** For <select>: the visible option texts. */
  options?: string[];
  isPassword?: boolean;
  isOtp?: boolean;
  disabled?: boolean;
}

export interface InteractableSnapshot {
  url: string;
  title: string;
  items: Interactable[];
}

/** A single action the planner wants to perform on the page. */
export interface FormActionCmd {
  kind: 'fill' | 'select' | 'click' | 'scroll' | 'upload';
  /** Target element ref (required for fill/select/click/upload). */
  ref?: string;
  /** Which attached file to upload (upload only). */
  file?: 'avatar';
  /** Value for fill/select. */
  value?: string;
  /** Scroll delta in px (scroll only; default 600). */
  dy?: number;
}
