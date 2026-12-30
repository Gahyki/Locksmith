// The Origin check on every POST (CONTRACT.md, Pre-filter step 5). Referer is never read.
import type { Refusal } from "./reply.js";

/**
 * Origin missing or "null" → MISSING_OR_NULL_ORIGIN; not baseURL's origin and not an extra trusted one → INVALID_ORIGIN;
 * baseURL's origin with Sec-Fetch-Site present and not same-origin → INVALID_ORIGIN.
 */
export function originRefusal(headers: Headers, trusted: { readonly baseURL: string; readonly extraTrustedOrigins?: readonly string[] }): Refusal | undefined {
  const origin = headers.get("origin");
  if (origin === null || origin === "null") return { code: "MISSING_OR_NULL_ORIGIN", message: "Missing or null Origin" };
  if (origin === trusted.baseURL) {
    const site = headers.get("sec-fetch-site");
    return site === null || site === "same-origin" ? undefined : { code: "INVALID_ORIGIN", message: "Invalid origin" };
  }
  return trusted.extraTrustedOrigins?.includes(origin) ? undefined : { code: "INVALID_ORIGIN", message: "Invalid origin" };
}
