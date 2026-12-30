import assert from "node:assert/strict";
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { mock, test } from "node:test";
import { hotp, matchingStep, STEP_MS, stepAt, totpKey } from "../../src/totp/hotp.js";
import { base32Key } from "../../src/totp/otpauth.js";
import { totpCode } from "../helpers/totp.js";

const RFC = Buffer.from("12345678901234567890");

test("HOTP is RFC 4226's, cut to 6 digits", () => {
  const appendixD = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
  assert.deepEqual(
    appendixD.map((_, step) => hotp(RFC, step)),
    appendixD,
  );
  assert.equal(hotp(RFC, 2 ** 36), totpCode(base32Key("12345678901234567890"), 2 ** 36 * STEP_MS));
  assert.throws(() => hotp(RFC, -1), RangeError);
  assert.throws(() => hotp(RFC, 0.5), RangeError);
});

test("a code matches at T−1, T and T+1 and gives its step; T±2, another code or one that isn't 6 digits gives nothing", () => {
  const now = Date.UTC(2026, 0, 1, 12, 0, 15);
  const t = stepAt(now);
  assert.equal(STEP_MS, 30_000);
  for (const step of [t - 1, t, t + 1]) assert.equal(matchingStep(RFC, hotp(RFC, step), now), step);
  for (const step of [t - 2, t + 2]) assert.equal(matchingStep(RFC, hotp(RFC, step), now), undefined);
  assert.equal(matchingStep(RFC, String((Number(hotp(RFC, t)) + 1) % 1_000_000).padStart(6, "0"), now), undefined);
  for (const code of ["", "12345", "1234567", "12345a", " 123456", "１２３４５６"]) assert.equal(matchingStep(RFC, code, now), undefined, code);
  assert.equal(matchingStep(RFC, hotp(RFC, 0), 10_000), 0);
});

test("every check works out and compares all three codes in constant time, whichever step matches", () => {
  const now = Date.UTC(2026, 0, 1, 12, 0, 15);
  const t = stepAt(now);
  const codes = [t - 1, t, t + 1].map((step) => hotp(RFC, step));
  const hmac = mock.method(crypto, "createHmac");
  const compare = mock.method(crypto, "timingSafeEqual");
  syncBuiltinESMExports();
  try {
    for (const code of [...codes, "000000"]) {
      matchingStep(RFC, code, now);
      assert.deepEqual([hmac.mock.callCount(), compare.mock.callCount()], [3, 3], code);
      hmac.mock.resetCalls();
      compare.mock.resetCalls();
    }
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test("a code two steps share gives the later step, so it can't be accepted again at that step", () => {
  const [first, second] = [59_061_240, 59_061_241];
  assert.equal(hotp(RFC, first), hotp(RFC, second));
  assert.equal(matchingStep(RFC, hotp(RFC, first), first * STEP_MS), second);
  assert.equal(matchingStep(RFC, hotp(RFC, first), second * STEP_MS + 29_999), second);
});

test("a stored secret keys as its UTF-8, or after base32: as RFC 4648 base32 without padding in either case; an empty key is unreadable", () => {
  assert.deepEqual(totpKey("Tq7mR2xV9pLk4sWz8nB1cY6dF3gH5jK0"), Buffer.from("Tq7mR2xV9pLk4sWz8nB1cY6dF3gH5jK0"));
  assert.deepEqual(totpKey("pässwörd"), Buffer.from("pässwörd", "utf8"));
  assert.deepEqual(totpKey("BASE32:MZXW6"), Buffer.from("BASE32:MZXW6"));
  for (const [text, plain] of [["MY", "f"], ["MZXQ", "fo"], ["MZXW6", "foo"], ["MZXW6YQ", "foob"], ["MZXW6YTB", "fooba"], ["mzxw6ytboi", "foobar"], ["MzXw6YtBoI", "foobar"]]) {
    assert.deepEqual(totpKey(`base32:${text}`), Buffer.from(plain), text);
  }
  for (const text of ["", "MZXW6===", "MZXW6YTBOI======", "M", "MZX", "MZXW6Y", "MZXW1", "MZXW8", "MZ XW", "MZXW\u0131", "MZXW\u017F", "MZXW-"]) {
    assert.equal(totpKey(`base32:${text}`), undefined, text);
  }
  assert.equal(totpKey(""), undefined);
});
