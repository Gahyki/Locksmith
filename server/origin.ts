// src/http/origin.ts's check (CONTRACT.md, Pre-filter step 5), which tsconfig.server.json's rootDir keeps out of server/.

/**
 * Origin missing or "null" → MISSING_OR_NULL_ORIGIN; not baseURL's origin and not an extra trusted one → INVALID_ORIGIN;
 * baseURL's origin with Sec-Fetch-Site present and not same-origin → INVALID_ORIGIN.
 */
export function originRefusal(headers: Headers, trusted: { readonly baseURL: string; readonly extraTrustedOrigins?: readonly string[] }): "MISSING_OR_NULL_ORIGIN" | "INVALID_ORIGIN" | undefined {
  const origin = headers.get("origin");
  if (origin === null || origin === "null") return "MISSING_OR_NULL_ORIGIN";
  if (origin === trusted.baseURL) {
    const site = headers.get("sec-fetch-site");
    return site === null || site === "same-origin" ? undefined : "INVALID_ORIGIN";
  }
  return trusted.extraTrustedOrigins?.includes(origin) ? undefined : "INVALID_ORIGIN";
}

/** Better Auth's runtime line for an Origin it doesn't trust, which docs/sign-in.md quotes. */
export const INVALID_ORIGIN_LINE = "Invalid origin:";
