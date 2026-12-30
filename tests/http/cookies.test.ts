import assert from "node:assert/strict";
import crypto, { createHmac } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { mock, test } from "node:test";
import { createAuthEndpoint } from "better-auth/api";
import { parseCookies, signedCookie, singleCookie, unsignCookie } from "../../src/http/cookies.js";

const SECRET = "cookie-test-secret-0123456789-abcdefgh";
const sign = (value: string, secret = SECRET) => encodeURIComponent(`${value}.${createHmac("sha256", secret).update(value).digest("base64")}`);

/** What a Better Auth endpoint's getCookie gives for name. */
async function betterAuthCookie(header: string, name: string) {
  const endpoint = createAuthEndpoint("/read", { method: "GET" }, async (ctx) => ({ value: ctx.getCookie(name) }));
  return (await endpoint({ headers: new Headers({ cookie: header }), context: {} })).value;
}

test("each name sent once reads as better-call reads it: trimmed, quotes dropped, decoded only with a %, kept when that fails", async () => {
  const headers = [
    "a=1; b=2",
    " a = 1 ;b=2;",
    'a="quoted"; b="',
    "a=%41%42; b=%E0%A4%A; c=50%",
    "a=x=y; b",
    "b; a=1",
    ";a=1;;b=2",
    "a=; b=\u00e9",
    "a=1;b=2;c=3=4",
  ];
  for (const header of headers) {
    const cookies = parseCookies(header);
    for (const name of cookies.keys()) {
      // getCookie answers null for an empty value too.
      assert.equal(singleCookie(cookies, name) || null, await betterAuthCookie(header, name), `${header} → ${name}`);
    }
  }
  assert.deepEqual([...parseCookies("a=%41%42; b=%E0%A4%A; c=50%")], [["a", ["AB"]], ["b", ["%E0%A4%A"]], ["c", ["50%"]]]);
  assert.equal(parseCookies(null).size, 0);
});

test("a name sent twice is no cookie, even when both copies are validly signed; better-call would take the first", async () => {
  const header = `pending=${sign("pending:Aa1Bb2Cc3Dd4Ee5Ff6Gg")}; other=1; pending=${sign("pending:Zz9Yy8Xx7Ww6Vv5Uu4Tt")}`;
  const cookies = parseCookies(header);
  assert.equal(cookies.get("pending")?.length, 2);
  assert.equal(singleCookie(cookies, "pending"), undefined);
  assert.equal(signedCookie(cookies, "pending", SECRET), undefined);
  assert.equal(singleCookie(cookies, "other"), "1");
  assert.ok((await betterAuthCookie(header, "pending"))?.startsWith("pending:Aa1Bb2"));
  const same = parseCookies(`pending=${sign("pending:Aa1Bb2Cc3Dd4Ee5Ff6Gg")}; pending=${sign("pending:Aa1Bb2Cc3Dd4Ee5Ff6Gg")}`);
  assert.equal(singleCookie(same, "pending"), undefined);
  assert.equal(signedCookie(same, "pending", SECRET), undefined);
});

test("a name sent many times parses in linear time", () => {
  const header = "a=;".repeat(21_845);
  const started = performance.now();
  assert.equal(parseCookies(header).get("a")?.length, 21_845);
  assert.ok(performance.now() - started < 250, "parseCookies copies the values on every repeat");
});

test("the signature covers the value only, with any secret but its own refused", () => {
  const cookies = parseCookies(`x=${sign("value.with.dots")}`);
  assert.equal(signedCookie(cookies, "x", SECRET), "value.with.dots");
  assert.equal(signedCookie(parseCookies(`y=${sign("value.with.dots")}`), "y", SECRET), "value.with.dots");
  assert.equal(signedCookie(cookies, "x", `${SECRET}!`), undefined);
  assert.equal(signedCookie(cookies, "missing", SECRET), undefined);
});

test("a signature that isn't 43 base64 characters and = is refused before any compare, url-safe and padded spellings included", () => {
  const signatureOf = (value: string) => createHmac("sha256", SECRET).update(value).digest("base64");
  const value = Array.from({ length: 100 }, (_, index) => `v${index}`).find((item) => /[+/]/.test(signatureOf(item))) ?? "";
  const signature = signatureOf(value);
  assert.equal(unsignCookie(`${value}.${signature}`, SECRET), value);
  for (const bad of [
    signature.replaceAll("+", "-").replaceAll("/", "_"),
    `${signature.slice(0, 42)}==`,
    ` ${signature.slice(1)}`,
    `${signature.slice(0, 43)}`,
    `${signature}=`,
    `${signature.slice(0, 20)}\n${signature.slice(21)}`,
  ]) {
    assert.equal(unsignCookie(`${value}.${bad}`, SECRET), undefined, bad);
  }
  assert.equal(unsignCookie(`.${signatureOf("")}`, SECRET), undefined);
  assert.equal(unsignCookie("", SECRET), undefined);
});

test("the signature is compared once, in constant time", () => {
  const value = "value.with.dots";
  const signature = createHmac("sha256", SECRET).update(value).digest("base64");
  const compare = mock.method(crypto, "timingSafeEqual");
  syncBuiltinESMExports();
  try {
    assert.equal(unsignCookie(`${value}.${signature}`, SECRET), value);
    assert.equal(unsignCookie(`${value}.${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`, SECRET), undefined);
    assert.equal(compare.mock.callCount(), 2);
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
});
