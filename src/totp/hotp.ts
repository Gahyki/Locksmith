// Locksmith's own TOTP (CONTRACT.md, Database: Stored formats; vectors/otpauth.json): HMAC-SHA1, 6 digits, 30 s steps.
import { createHmac, timingSafeEqual } from "node:crypto";
import { base32Decode } from "./base32.js";

export const STEP_MS = 30_000;

/**
 * The HMAC key of a stored secret: its UTF-8, or after base32: the bytes the rest decodes to. Undefined when that fails
 * or the key is empty, since anyone can work out an empty key's codes.
 */
export function totpKey(stored: string): Buffer | undefined {
  const key = stored.startsWith("base32:") ? base32Decode(stored.slice("base32:".length)) : Buffer.from(stored, "utf8");
  return key?.length ? key : undefined;
}

/** RFC 4226's HOTP, cut to 6 digits. */
export function hotp(key: Uint8Array, step: number) {
  if (!Number.isSafeInteger(step) || step < 0) throw new RangeError("a step is a whole number");
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", key).update(counter).digest();
  const offset = mac[mac.length - 1] & 0xf;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

export const stepAt = (ms: number) => Math.floor(ms / STEP_MS);

/**
 * The latest of the steps T−1, T and T+1 (T = stepAt(now)) whose code is `code`, or undefined. All three are compared
 * in constant time, so the answer takes as long whichever step matches.
 */
export function matchingStep(key: Uint8Array, code: string, now: number): number | undefined {
  if (!/^[0-9]{6}$/.test(code)) return undefined;
  const given = Buffer.from(code);
  const current = stepAt(now);
  let matched: number | undefined;
  for (const step of [current - 1, current, current + 1]) {
    if (step < 0) continue;
    if (timingSafeEqual(Buffer.from(hotp(key, step)), given)) matched = step;
  }
  return matched;
}
