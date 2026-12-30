import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readJsonBody } from "../../src/http/body.js";
import { originRefusal } from "../../src/http/origin.js";
import { errorReply, jsonReply, redirectReply, setFixedHeaders, STATUS } from "../../src/http/reply.js";

const errors = JSON.parse(readFileSync(new URL("../../contract/errors.json", import.meta.url), "utf8"));
const FIXED = { "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };

const fixedOf = (response: Response) => Object.fromEntries(Object.keys(FIXED).map((name) => [name, response.headers.get(name)]));
const noCors = (response: Response) => [...response.headers.keys()].every((name) => !name.startsWith("access-control-"));

test("STATUS holds exactly errors.json's codes, in its order, with their statuses", () => {
  assert.deepEqual(
    Object.entries(STATUS),
    Object.entries(errors.codes as Record<string, { status: number }>).map(([code, { status }]) => [code, status]),
  );
});

test("an error is exactly {code, message} with the code's status, the fixed headers and no CORS header", async () => {
  const response = errorReply("BODY_TOO_LARGE", "Request body is too large.", { headers: { "set-cookie": "a=; Max-Age=0" } });
  assert.equal(response.status, 413);
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.deepEqual(fixedOf(response), FIXED);
  assert.deepEqual(response.headers.getSetCookie(), ["a=; Max-Age=0"]);
  assert.ok(noCors(response));
  assert.equal(await response.text(), '{"code":"BODY_TOO_LARGE","message":"Request body is too large."}');
});

test("a refusal is answered as it is, with no retry time", async () => {
  const origin = originRefusal(new Headers(), { baseURL: "https://acme.example" });
  assert.ok(origin);
  assert.deepEqual(await errorReply(origin.code, origin.message).json(), origin);
  const read = await readJsonBody(new Request("https://acme.example/x", { method: "POST", headers: { "content-type": "text/plain", "content-length": "2" }, body: "{}" }));
  assert.ok("refused" in read);
  assert.equal(errorReply(read.refused.code, read.refused.message).status, 415);
});

test("a 429 carries X-Retry-After in seconds, and can't be made without it", () => {
  const response = errorReply("TOO_MANY_REQUESTS", "Too many requests.", { retryAfter: 7 });
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("x-retry-after"), "7");
  assert.equal(errorReply("ACCOUNT_TEMPORARILY_LOCKED", "Locked.", { retryAfter: 900 }).headers.get("x-retry-after"), "900");
  assert.equal(errorReply("NOT_FOUND", "Not found.").headers.get("x-retry-after"), null);
  for (const retryAfter of [undefined, -1, 1.5]) {
    // @ts-expect-error a 429 code needs a whole number of seconds
    assert.throws(() => errorReply("TOO_MANY_REQUESTS", "Too many requests.", { retryAfter }), TypeError);
  }
});

test("a JSON answer carries the fixed headers over any given ones", async () => {
  const response = jsonReply(200, null, { "cache-control": "max-age=60" });
  assert.deepEqual(fixedOf(response), FIXED);
  assert.equal(await response.text(), "null");
  const headers = new Headers({ "Cache-Control": "public", "Referrer-Policy": "unsafe-url" });
  setFixedHeaders(headers);
  assert.deepEqual(Object.fromEntries(headers), FIXED);
});

test("a redirect is a bodiless 302 to a path on baseURL's origin, with the fixed headers", async () => {
  const response = redirectReply("https://acme.example", "/sign-in#error=state_mismatch", { "set-cookie": "s=; Max-Age=0" });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "https://acme.example/sign-in#error=state_mismatch");
  assert.deepEqual(fixedOf(response), FIXED);
  assert.deepEqual(response.headers.getSetCookie(), ["s=; Max-Age=0"]);
  assert.equal(response.body, null);
  assert.equal(await response.text(), "");
  assert.equal(redirectReply("https://acme.example", "/").headers.get("location"), "https://acme.example/");
  for (const target of ["", "sign-in", "//evil.example", "/\\evil.example", "https://evil.example"]) {
    assert.throws(() => redirectReply("https://acme.example", target), TypeError, target);
  }
});
