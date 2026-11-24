import type { Handle, ServiceId } from "./types.js";

/**
 * Derive a deterministic, stable idempotency key for a (name, service) pair.
 *
 * The same inputs always produce the same key, which is what prevents duplicate
 * registrations across reloads (Property 3). The key is a content hash, so it is
 * stable regardless of process, time, or ordering. Case/whitespace in the name
 * are normalized so "NightJar " and "nightjar" map to the same task.
 *
 * @precondition `name` and `service` are non-empty.
 * @postcondition pure & deterministic: f(name, service) is constant for equal inputs.
 */
export function deriveIdempotencyKey(name: Handle, service: ServiceId): string {
  const normalized = `${name.trim().toLowerCase()}::${service.trim().toLowerCase()}`;
  return `pmh_${fnv1a32(normalized)}`;
}

/** 32-bit FNV-1a hash rendered as fixed-width hex. Deterministic and dependency-free. */
function fnv1a32(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    // 32-bit FNV prime multiply via shifts to stay in integer range.
    hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}
