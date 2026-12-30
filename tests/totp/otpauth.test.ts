import assert from "node:assert/strict";
import { test } from "node:test";
import { hotp, stepAt, totpKey } from "../../src/totp/hotp.js";
import { base32Key, otpauthUri } from "../../src/totp/otpauth.js";
import { totpCode } from "../helpers/totp.js";

test("the key is the secret's UTF-8 in RFC 4648 base32 without padding", () => {
  for (const [plain, encoded] of [["", ""], ["f", "MY"], ["fo", "MZXQ"], ["foo", "MZXW6"], ["foob", "MZXW6YQ"], ["fooba", "MZXW6YTB"], ["foobar", "MZXW6YTBOI"]]) {
    assert.equal(base32Key(plain), encoded, plain);
  }
  assert.equal(base32Key("é"), "YOUQ");
  for (const secret of ["Tq7mR2xV9pLk4sWz8nB1cY6dF3gH5jK0", "a-z0-9A-Z-_alphabet_secret-01234"]) {
    assert.deepEqual(totpKey(`base32:${base32Key(secret)}`), Buffer.from(secret));
  }
});

test("an authenticator that reads the URI gets the codes the check accepts, and each issuer part is encoded", () => {
  const secret = "0123456789abcdefghijABCDEFGHIJ-_";
  const uri = otpauthUri({ issuer: "R&D Lab: Acme", email: "bo+tests@acme.example", secret });
  assert.ok(uri.startsWith("otpauth://totp/R%26D%20Lab%3A%20Acme:bo%2Btests%40acme.example?secret="), uri);
  assert.ok(uri.endsWith("&issuer=R%26D%20Lab%3A%20Acme&digits=6&period=30"), uri);
  assert.equal(new URL(uri).searchParams.get("issuer"), "R&D Lab: Acme");
  const now = Date.UTC(2026, 5, 1);
  assert.equal(totpCode(uri, now), hotp(Buffer.from(secret), stepAt(now)));
});
