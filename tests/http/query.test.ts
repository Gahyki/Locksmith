import assert from "node:assert/strict";
import { test } from "node:test";
import { CALLBACK_KEYS, MAX_QUERY_LENGTH, readCallbackQuery } from "../../src/http/query.js";

test("the reader lists exactly R13's keys and caps the raw query at 4096 characters", () => {
  assert.deepEqual(CALLBACK_KEYS, ["code", "state", "error", "error_description", "scope", "authuser", "prompt", "hd", "iss"]);
  assert.equal(MAX_QUERY_LENGTH, 4096);
});

test("a listed value is form-encoded visible ASCII, its %XX in either case: a raw space, a control character or a raw non-ASCII one is invalid_request", () => {
  for (const raw of ["code=a b&state=s", "code=a\tb", "code=a\u007f&state=s", "code=\u00e9", "code=c&state=\u0000", "code=c&hd=acme.example\u212A"]) {
    assert.equal(readCallbackQuery(raw), undefined, JSON.stringify(raw));
  }
  assert.deepEqual(readCallbackQuery("code=c&utm=\u00e9 x&state=s"), { params: { code: "c", state: "s" }, use: "code" });
  assert.deepEqual(readCallbackQuery("code=%7E!*'()&state=s"), { params: { code: "~!*'()", state: "s" }, use: "code" });
  assert.deepEqual(readCallbackQuery("code=4%2f0A%2F&state=s"), { params: { code: "4/0A/", state: "s" }, use: "code" });
});

test("an encoded BOM or line break is kept as sent, and error alone is enough", () => {
  assert.deepEqual(readCallbackQuery("code=%EF%BB%BFc%0A&state=s"), { params: { code: "\uFEFFc\n", state: "s" }, use: "code" });
  assert.deepEqual(readCallbackQuery("error=access_denied"), { params: { error: "access_denied" }, use: "error" });
  assert.deepEqual(readCallbackQuery("error=&code=c"), { params: { code: "c", error: "" }, use: "error" });
});
