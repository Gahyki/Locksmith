// JSON Canonicalization Scheme (RFC 8785) for the values config fingerprints hold, and the fingerprint itself.
import { createHash } from "node:crypto";

/**
 * RFC 8785 text of `value`. Only null, booleans, safe integers, strings, arrays and plain objects occur
 * in effective settings, so any other number is refused rather than formatted.
 * @param {unknown} value
 * @returns {string}
 */
export function canonical(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error(`not a safe integer: ${value}`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    // Default sort order is by UTF-16 code units, which is what RFC 8785 asks for.
    const keys = Object.keys(value).sort();
    const record = /** @type {Record<string, unknown>} */ (value);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
  }
  throw new Error(`not a JSON value: ${String(value)}`);
}

/** @param {string | Uint8Array} data */
export const sha256 = (data) => createHash("sha256").update(data).digest();

/** @param {Uint8Array} bytes */
export const base64url = (bytes) => Buffer.from(bytes).toString("base64url");

/**
 * base64url(SHA-256(JCS(settings))), without padding.
 * @param {unknown} settings
 */
export const fingerprint = (settings) => base64url(sha256(canonical(settings)));
