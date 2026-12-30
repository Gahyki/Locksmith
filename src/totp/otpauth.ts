// The otpauth URI an authenticator scans (CONTRACT.md, Database: Stored formats; vectors/otpauth.json).

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** A secret's UTF-8 in RFC 4648 base32 without padding: the URI's secret, and the key a person types. */
export function base32Key(secret: string) {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of Buffer.from(secret, "utf8")) {
    buffer = ((buffer << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(buffer >> bits) & 31];
    }
  }
  if (bits > 0) out += BASE32[(buffer << (5 - bits)) & 31];
  return out;
}

/** otpauth://totp/<issuer>:<email>?secret=…&issuer=<issuer>&digits=6&period=30, both issuer parts encodeURIComponent'd. */
export function otpauthUri({ issuer, email, secret }: { readonly issuer: string; readonly email: string; readonly secret: string }) {
  const enc = encodeURIComponent;
  return `otpauth://totp/${enc(issuer)}:${enc(email)}?secret=${base32Key(secret)}&issuer=${enc(issuer)}&digits=6&period=30`;
}
