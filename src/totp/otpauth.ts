// The otpauth URI an authenticator scans (CONTRACT.md, Database: Stored formats; vectors/otpauth.json).
import { base32Encode } from "./base32.js";

/** A secret's UTF-8 in RFC 4648 base32 without padding: the URI's secret, and the key a person types. */
export const base32Key = (secret: string) => base32Encode(Buffer.from(secret, "utf8"));

/** otpauth://totp/<issuer>:<email>?secret=…&issuer=<issuer>&digits=6&period=30, both issuer parts encodeURIComponent'd. */
export function otpauthUri({ issuer, email, secret }: { readonly issuer: string; readonly email: string; readonly secret: string }) {
  const enc = encodeURIComponent;
  return `otpauth://totp/${enc(issuer)}:${enc(email)}?secret=${base32Key(secret)}&issuer=${enc(issuer)}&digits=6&period=30`;
}
