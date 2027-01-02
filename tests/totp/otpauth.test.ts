import assert from "node:assert/strict";
import { test } from "node:test";
import { base32Encode } from "../../src/totp/base32.js";
import { hotp, stepAt, totpKey } from "../../src/totp/hotp.js";
import { base32Key, otpauthUri } from "../../src/totp/otpauth.js";
import { totpCode } from "../helpers/totp.js";

test("the key is a plain secret's UTF-8 in RFC 4648 base32 without padding", () => {
  assert.equal(base32Encode(new Uint8Array(0)), "");
  for (const [plain, encoded] of [["f", "MY"], ["fo", "MZXQ"], ["foo", "MZXW6"], ["foob", "MZXW6YQ"], ["fooba", "MZXW6YTB"], ["foobar", "MZXW6YTBOI"]]) {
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

test("a base32: stored secret shows the key the check uses, in the URI and the typed key; one that gives no key throws", () => {
  const stored = "base32:gezdgnbvgy3tqojqgezdgnbvgy3tqojq";
  const uri = otpauthUri({ issuer: "Acme", email: "owner@acme.example", secret: stored });
  assert.equal(new URL(uri).searchParams.get("secret"), "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.equal(base32Key(stored), "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  const key = totpKey(stored);
  assert.ok(key);
  const now = Date.UTC(2026, 5, 1);
  assert.equal(totpCode(uri, now), hotp(key, stepAt(now)));
  // mz ends in spare bits the reader drops: the key is the one byte f, written again as MY.
  assert.equal(base32Key("base32:mz"), "MY");
  for (const unreadable of ["base32:AB1C", "base32:", "base32:A", ""]) {
    assert.equal(totpKey(unreadable), undefined, unreadable);
    assert.throws(() => base32Key(unreadable), TypeError, unreadable);
    assert.throws(() => otpauthUri({ issuer: "Acme", email: "owner@acme.example", secret: unreadable }), TypeError, unreadable);
  }
});
