// Request cookies and better-call's signature (CONTRACT.md, Wire conventions: Cookies; vectors/cookie-signature.json).
import { createHmac, timingSafeEqual } from "node:crypto";

/** better-call's tryDecode: percent-decoded only when the value holds "%", and kept as sent when that fails. */
function tryDecode(value: string) {
  if (!value.includes("%")) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * A Cookie header read with better-call's parseCookies rules, except that every copy of a name is kept, so a name
 * sent twice can count as no cookie.
 */
export function parseCookies(header: string | null): ReadonlyMap<string, readonly string[]> {
  const cookies = new Map<string, string[]>();
  if (header === null) return cookies;
  let index = 0;
  while (index < header.length) {
    const eq = header.indexOf("=", index);
    if (eq === -1) break;
    let end = header.indexOf(";", index);
    if (end === -1) end = header.length;
    else if (end < eq) {
      index = header.lastIndexOf(";", eq - 1) + 1;
      continue;
    }
    const name = header.slice(index, eq).trim();
    let value = header.slice(eq + 1, end).trim();
    if (value.codePointAt(0) === 34) value = value.slice(1, -1);
    const values = cookies.get(name);
    if (values === undefined) cookies.set(name, [tryDecode(value)]);
    else values.push(tryDecode(value));
    index = end + 1;
  }
  return cookies;
}

/** The value of a cookie sent exactly once, else undefined. */
export function singleCookie(cookies: ReadonlyMap<string, readonly string[]>, name: string) {
  const values = cookies.get(name);
  return values?.length === 1 ? values[0] : undefined;
}

const SIGNATURE = /^[A-Za-z0-9+/]{43}=$/;

/**
 * The value a signed cookie carries, or undefined: value + "." + base64(HMAC-SHA256(secret, value)), split at the last
 * dot, a value of at least one character, a 44-character signature ending in "=", compared as bytes in constant time.
 */
export function unsignCookie(cookie: string, secret: string): string | undefined {
  const dot = cookie.lastIndexOf(".");
  if (dot < 1) return undefined;
  const value = cookie.slice(0, dot);
  const signature = cookie.slice(dot + 1);
  if (!SIGNATURE.test(signature)) return undefined;
  const expected = createHmac("sha256", secret).update(value).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "base64")) ? value : undefined;
}

/** The signed value of a cookie sent exactly once, or undefined when it is missing, doubled or badly signed. */
export function signedCookie(cookies: ReadonlyMap<string, readonly string[]>, name: string, secret: string) {
  const cookie = singleCookie(cookies, name);
  return cookie === undefined ? undefined : unsignCookie(cookie, secret);
}
