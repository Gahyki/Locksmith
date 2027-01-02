// The otpauth URI an authenticator scans (CONTRACT.md, Database: Stored formats; vectors/otpauth.json).
import { base32Encode } from "./base32.js";
import { totpKey } from "./hotp.js";

/**
 * The HMAC key a stored secret gives (totpKey) in RFC 4648 base32 without padding: the URI's secret, and the key a
 * person types. Throws when the stored secret gives no key, since no code would ever match.
 */
export function base32Key(stored: string) {
  const key = totpKey(stored);
  if (key === undefined) throw new TypeError("the stored TOTP secret gives no key");
  return base32Encode(key);
}

/** otpauth://totp/<issuer>:<email>?secret=…&issuer=<issuer>&digits=6&period=30, both issuer parts encodeURIComponent'd. */
export function otpauthUri({ issuer, email, secret }: { readonly issuer: string; readonly email: string; readonly secret: string }) {
  const enc = encodeURIComponent;
  return `otpauth://totp/${enc(issuer)}:${enc(email)}?secret=${base32Key(secret)}&issuer=${enc(issuer)}&digits=6&period=30`;
}
