import { AVATAR_MAX_BYTES, AVATAR_MIME_TYPES, base64DecodedSize } from '@pmh/core';
import type { BrandAvatar } from '@pmh/core';

export interface AvatarSpec {
  /** 1..2 characters taken from the handle. */
  initials: string;
  /** Hue in [0, 360). */
  hue: number;
  shape: 'circle' | 'rounded' | 'square';
  pattern: 'sigil' | 'rings' | 'plain';
}

const SHAPES: AvatarSpec['shape'][] = ['circle', 'rounded', 'square'];
const PATTERNS: AvatarSpec['pattern'][] = ['sigil', 'rings', 'plain'];

/** FNV-1a 32-bit hash. */
function hash(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function initialsOf(handle: string): string {
  const chars = Array.from(handle.replace(/[^\p{L}\p{N}]/gu, ''));
  const out = chars.slice(0, 2).join('').toUpperCase();
  return out || '?';
}

/** Deterministic: same handle and variant always give the same spec. */
export function generateAvatarSpec(handle: string, variant: number): AvatarSpec {
  const v = Number.isFinite(variant) ? Math.trunc(variant) : 0;
  const h = hash(`${handle}#${v}`);
  return {
    initials: initialsOf(handle),
    hue: h % 360,
    shape: SHAPES[(h >>> 9) % SHAPES.length]!,
    pattern: PATTERNS[(h >>> 15) % PATTERNS.length]!,
  };
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** 512x512 SVG string. Contains no script and no external references. */
export function avatarSvg(spec: AvatarSpec): string {
  const hue = Number.isFinite(spec.hue) ? ((Math.round(spec.hue) % 360) + 360) % 360 : 0;
  const bg = `hsl(${hue}, 55%, 32%)`;
  const fg = `hsl(${hue}, 80%, 88%)`;
  const accent = `hsl(${(hue + 40) % 360}, 70%, 55%)`;
  let shape: string;
  if (spec.shape === 'circle') shape = `<circle cx="256" cy="256" r="256" fill="${bg}"/>`;
  else if (spec.shape === 'rounded')
    shape = `<rect width="512" height="512" rx="96" ry="96" fill="${bg}"/>`;
  else shape = `<rect width="512" height="512" fill="${bg}"/>`;

  let pattern = '';
  if (spec.pattern === 'rings') {
    pattern =
      `<circle cx="256" cy="256" r="200" fill="none" stroke="${accent}" stroke-width="6" opacity="0.6"/>` +
      `<circle cx="256" cy="256" r="150" fill="none" stroke="${accent}" stroke-width="4" opacity="0.4"/>`;
  } else if (spec.pattern === 'sigil') {
    pattern =
      `<path d="M256 56 L456 256 L256 456 L56 256 Z" fill="none" stroke="${accent}" stroke-width="6" opacity="0.6"/>` +
      `<path d="M256 116 L396 256 L256 396 L116 256 Z" fill="none" stroke="${accent}" stroke-width="4" opacity="0.4"/>`;
  }
  const text = escapeXml(spec.initials);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">` +
    shape +
    pattern +
    `<text x="256" y="256" text-anchor="middle" dominant-baseline="central" ` +
    `font-family="sans-serif" font-size="200" font-weight="700" fill="${fg}">${text}</text>` +
    `</svg>`
  );
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not render the avatar'));
    img.src = src;
  });
}

/** Renders the SVG on a canvas and returns a PNG within AVATAR_MAX_BYTES. */
export async function rasterizeAvatar(svg: string, size = 512): Promise<BrandAvatar> {
  const img = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  let px = Math.max(16, Math.floor(size));
  for (;;) {
    const canvas = document.createElement('canvas');
    canvas.width = px;
    canvas.height = px;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is unavailable');
    ctx.drawImage(img, 0, 0, px, px);
    const dataUrl = canvas.toDataURL('image/png');
    const dataBase64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    if (base64DecodedSize(dataBase64) <= AVATAR_MAX_BYTES) {
      return { mime: 'image/png', dataBase64, source: 'generated' };
    }
    if (px <= 16) throw new Error('Avatar is too large');
    px = Math.floor(px / 2);
  }
}

/** Returns an error message, or null when the file is acceptable. */
export function validateAvatarFile(file: { type: string; size: number }): string | null {
  if (!(AVATAR_MIME_TYPES as readonly string[]).includes(file.type)) {
    return 'Only PNG or JPEG images are allowed';
  }
  if (file.size > AVATAR_MAX_BYTES) {
    return `File is too large: maximum ${Math.round(AVATAR_MAX_BYTES / 1024)} KiB`;
  }
  return null;
}
