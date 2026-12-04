import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { BrandAvatar, BrandSetupInput, ServiceId, UiToAgent } from '@pmh/core';
import type { AvatarSpec } from '../stages/brand/avatar.js';
import { BRAND_STORAGE_KEY, onStateReset } from './resetBus.js';

/**
 * Brand form draft, persisted to localStorage (`pmh.brand.v1`) so a reload does
 * not lose it. Holds no secrets. A generated avatar is stored as its
 * `AvatarSpec` only; a custom image lives in memory (see `avatarImage`).
 */
export interface BrandDraft {
  displayName: string;
  description: string;
  links: string[];
  avatar: { mode: 'generated'; spec: AvatarSpec } | { mode: 'custom' } | { mode: 'none' };
  /** True after the user explicitly approved the current avatar. Reset on any avatar change. */
  avatarAccepted: boolean;
}

export const EMPTY_BRAND_DRAFT: BrandDraft = {
  displayName: '',
  description: '',
  links: [],
  avatar: { mode: 'none' },
  avatarAccepted: false,
};

const SHAPES = ['circle', 'rounded', 'square'];
const PATTERNS = ['sigil', 'rings', 'plain'];

function isSpec(v: unknown): v is AvatarSpec {
  if (!v || typeof v !== 'object') return false;
  const s = v as Record<string, unknown>;
  return (
    typeof s.initials === 'string' &&
    typeof s.hue === 'number' &&
    typeof s.shape === 'string' &&
    SHAPES.includes(s.shape) &&
    typeof s.pattern === 'string' &&
    PATTERNS.includes(s.pattern)
  );
}

/** Serialize a draft. Only plain fields (and the AvatarSpec params) are written. */
export function serializeBrandDraft(draft: BrandDraft): string {
  return JSON.stringify(draft);
}

/** Parse a stored draft, falling back to defaults for anything malformed. */
export function deserializeBrandDraft(raw: string | null): BrandDraft {
  if (!raw) return EMPTY_BRAND_DRAFT;
  try {
    const p = JSON.parse(raw) as Partial<BrandDraft> | null;
    if (!p || typeof p !== 'object') return EMPTY_BRAND_DRAFT;
    const a = p.avatar as { mode?: unknown; spec?: unknown } | undefined;
    let avatar: BrandDraft['avatar'] = { mode: 'none' };
    if (a?.mode === 'generated' && isSpec(a.spec)) avatar = { mode: 'generated', spec: a.spec };
    else if (a?.mode === 'custom') avatar = { mode: 'custom' };
    return {
      displayName: typeof p.displayName === 'string' ? p.displayName : '',
      description: typeof p.description === 'string' ? p.description : '',
      links: Array.isArray(p.links)
        ? p.links.filter((l): l is string => typeof l === 'string')
        : [],
      avatar,
      avatarAccepted: p.avatarAccepted === true,
    };
  } catch {
    return EMPTY_BRAND_DRAFT;
  }
}

/** Change the avatar. Always clears the approval. */
export function changeDraftAvatar(draft: BrandDraft, avatar: BrandDraft['avatar']): BrandDraft {
  return { ...draft, avatar, avatarAccepted: false };
}

/**
 * Build the `startBrandSetup` message from the draft. `avatar` is included only
 * when the user approved it and an image is available.
 */
export function buildStartBrandSetup(
  handle: string,
  draft: BrandDraft,
  viewKeys: ServiceId[],
  avatarImage: BrandAvatar | null,
): Extract<UiToAgent, { type: 'startBrandSetup' }> {
  const brand: BrandSetupInput = {
    description: draft.description.trim(),
    links: [...draft.links],
  };
  const displayName = draft.displayName.trim();
  if (displayName) brand.displayName = displayName;
  if (draft.avatarAccepted && draft.avatar.mode !== 'none' && avatarImage) {
    brand.avatar = avatarImage;
  }
  return { type: 'startBrandSetup', handle, brand, viewKeys };
}

function load(): BrandDraft {
  try {
    const draft = deserializeBrandDraft(localStorage.getItem(BRAND_STORAGE_KEY));
    // A custom image is memory-only, so its approval cannot survive a reload.
    return draft.avatar.mode === 'custom' ? { ...draft, avatarAccepted: false } : draft;
  } catch {
    return EMPTY_BRAND_DRAFT;
  }
}

interface BrandDraftContextValue {
  draft: BrandDraft;
  /** In-memory only: the rasterized or uploaded avatar image. Never persisted. */
  avatarImage: BrandAvatar | null;
  setDisplayName: (v: string) => void;
  setDescription: (v: string) => void;
  setLinks: (v: string[]) => void;
  /** Replace the avatar (and its image). Resets the approval. */
  setAvatar: (avatar: BrandDraft['avatar'], image: BrandAvatar | null) => void;
  setAvatarAccepted: (accepted: boolean) => void;
  reset: () => void;
}

const noop = () => {};
const DEFAULT_VALUE: BrandDraftContextValue = {
  draft: EMPTY_BRAND_DRAFT,
  avatarImage: null,
  setDisplayName: noop,
  setDescription: noop,
  setLinks: noop,
  setAvatar: noop,
  setAvatarAccepted: noop,
  reset: noop,
};

const BrandDraftContext = createContext<BrandDraftContextValue>(DEFAULT_VALUE);

export function BrandDraftProvider({ children }: { children: ReactNode }) {
  const [draft, setDraft] = useState<BrandDraft>(load);
  const [avatarImage, setAvatarImage] = useState<BrandAvatar | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(BRAND_STORAGE_KEY, serializeBrandDraft(draft));
    } catch {
      /* storage may be unavailable; non-fatal */
    }
  }, [draft]);

  const reset = useCallback(() => {
    setDraft(EMPTY_BRAND_DRAFT);
    setAvatarImage(null);
  }, []);

  // LaunchContext.reset() clears this store too.
  useEffect(() => onStateReset(reset), [reset]);

  const value = useMemo<BrandDraftContextValue>(
    () => ({
      draft,
      avatarImage,
      setDisplayName: (displayName) => setDraft((d) => ({ ...d, displayName })),
      setDescription: (description) => setDraft((d) => ({ ...d, description })),
      setLinks: (links) => setDraft((d) => ({ ...d, links })),
      setAvatar: (avatar, image) => {
        setDraft((d) => changeDraftAvatar(d, avatar));
        setAvatarImage(image);
      },
      setAvatarAccepted: (avatarAccepted) => setDraft((d) => ({ ...d, avatarAccepted })),
      reset,
    }),
    [draft, avatarImage, reset],
  );

  return <BrandDraftContext.Provider value={value}>{children}</BrandDraftContext.Provider>;
}

/** The brand draft. Outside a provider this returns an inert empty draft. */
export function useBrandDraft(): BrandDraftContextValue {
  return useContext(BrandDraftContext);
}
