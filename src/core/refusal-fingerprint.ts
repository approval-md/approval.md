/**
 * The keyed fingerprint a refusal record names its call by (SPEC.md §8,
 * amended APRV-545). Keyed, with no unkeyed fallback: an unkeyed hash of a
 * short command can be guessed back. No key, no fingerprint; the rest of the
 * record is still written.
 */

import { createHash, createHmac } from "node:crypto";

import { canonicalize } from "./jcs.js";
import type { CallKind } from "./refusal-record.js";

/** The variable holding the fingerprint key: 32 random bytes as 64 hex. */
export const REFUSAL_HASH_KEY_ENV = "APPROVAL_REFUSAL_HASH_KEY";

/** The fingerprint's domain label. */
export const REFUSAL_FINGERPRINT_LABEL = "approval.md/refusal-fingerprint/v1";

/** The key id's domain label. */
export const REFUSAL_KEY_ID_LABEL = "approval.md/refusal-hash-key/v1";


/** The key as the environment gives it. */
export type RefusalKey =
  | { kind: "absent" }
  /** Present and not 64 hex: treated as absent, and said once on stderr. */
  | { kind: "invalid" }
  | { kind: "key"; bytes: Buffer; id: string };

/** `hmac_key_id`: the first 16 hex of SHA-256 over the label, a zero byte, the key bytes. */
export function refusalKeyId(key: Buffer): string {
  return createHash("sha256")
    .update(REFUSAL_KEY_ID_LABEL, "utf8")
    .update(Buffer.from([0]))
    .update(key)
    .digest("hex")
    .slice(0, 16);
}

/**
 * The fingerprint key, read from the LAUNCH ENVIRONMENT only (SPEC.md §11.1
 * invariant 7: `<home>/env` is inert, and `approval env` is how a human puts
 * the key into the environment a hook is launched with). The hook never
 * creates a key; an installer does, once.
 */
export function refusalKeyFrom(env: NodeJS.ProcessEnv = process.env): RefusalKey {
  const raw = env[REFUSAL_HASH_KEY_ENV];
  if (raw === undefined || raw.length === 0) return { kind: "absent" };
  if (!/^[0-9a-fA-F]{64}$/u.test(raw)) return { kind: "invalid" };
  const bytes = Buffer.from(raw, "hex");
  return { kind: "key", bytes, id: refusalKeyId(bytes) };
}

/** The one stderr line an invalid key earns. It names the variable, never its value. */
export const REFUSAL_KEY_INVALID_LINE = `approval: ${REFUSAL_HASH_KEY_ENV} is set but is not 64 hex characters (32 bytes); it is ignored, and a refusal record carries no fingerprint\n`;

/**
 * The keyed fingerprint of one call: HMAC-SHA-256 over the label, a zero byte,
 * the call kind, a zero byte, then the JCS bytes of the value the hook binds
 * for that call (the value it passes to `payloadHash`). `null` with no usable
 * key, and `null` where the hook holds no such value (`undefined`), never a
 * fingerprint of an empty object. A value JCS cannot serialize is `null` too.
 */
export function refusalFingerprint(
  key: RefusalKey,
  callKind: CallKind,
  value: unknown,
): { command_hmac: string; hmac_key_id: string } | null {
  if (key.kind !== "key" || value === undefined) return null;
  let canonical: string;
  try {
    canonical = canonicalize(value);
  } catch {
    return null;
  }
  const mac = createHmac("sha256", key.bytes)
    .update(REFUSAL_FINGERPRINT_LABEL, "utf8")
    .update(Buffer.from([0]))
    .update(callKind, "utf8")
    .update(Buffer.from([0]))
    .update(canonical, "utf8")
    .digest("hex");
  return { command_hmac: `hmac-sha256:${mac}`, hmac_key_id: key.id };
}
