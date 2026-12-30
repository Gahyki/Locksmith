import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readJsonBody } from "../../src/http/body.js";
import { originRefusal } from "../../src/http/origin.js";
import { CASES, type Case, errorReply, jsonReply, redirectReply, setFixedHeaders, WITHOUT_RETRY_AFTER } from "../../src/http/reply.js";
import { OWNER_ENV, read, started } from "../helpers/config.js";

type ErrorCase = { code: string; status: number; message: string; field?: string; next?: string };
const errors = JSON.parse(readFileSync(new URL("../../contract/errors.json", import.meta.url), "utf8"));
const cases = errors.cases as Record<string, ErrorCase>;
const FIXED = { "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };

const fixedOf = (response: Response) => Object.fromEntries(Object.keys(FIXED).map((name) => [name, response.headers.get(name)]));
const noCors = (response: Response) => [...response.headers.keys()].every((name) => !name.startsWith("access-control-"));
/** errorReply with every option, for a loop over all cases. */
const anyReply = errorReply as (name: Case, options: { retryAfter?: number; settings?: object }) => Response;

test("CASES holds exactly errors.json's cases, in its order, and TOO_MANY_SETUP_CODES is its one 429 without a wait", () => {
  assert.deepEqual(Object.entries(CASES), Object.entries(cases));
  assert.deepEqual(WITHOUT_RETRY_AFTER, errors.codes.RATE_LIMITED.withoutRetryAfter);
});

test("each case answers its status and errors.json's body byte for byte, placeholders filled; X-Retry-After only where a wait helps", async () => {
  const settings = { password: { minLength: 14, maxLength: 100 } };
  for (const [name, { code, status, message, field, next }] of Object.entries(cases)) {
    const response = anyReply(name as Case, { retryAfter: 5, settings });
    const filled = message.replace("{password.minLength}", "14").replace("{password.maxLength}", "100");
    assert.equal(response.status, status, name);
    assert.equal(await response.text(), JSON.stringify({ code, message: filled, field, next }), name);
    const waits = status === 429 && name !== "TOO_MANY_SETUP_CODES";
    assert.equal(response.headers.get("x-retry-after"), waits ? "5" : null, name);
  }
  assert.equal(await errorReply("INVALID_CODE").text(), '{"code":"INVALID_CREDENTIALS","message":"That code didn\'t work. Try again.","field":"code"}');
  assert.equal(await errorReply("TWO_FACTOR_REQUIRED").text(), '{"code":"SIGN_IN_INCOMPLETE","message":"Sign in again and enter your authenticator code.","next":"code"}');
});

test("an error carries the fixed headers, the given ones and no CORS header", () => {
  const response = errorReply("BODY_TOO_LARGE", { headers: { "set-cookie": "a=; Max-Age=0" } });
  assert.equal(response.status, 413);
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.deepEqual(fixedOf(response), FIXED);
  assert.deepEqual(response.headers.getSetCookie(), ["a=; Max-Age=0"]);
  assert.ok(noCors(response));
});

test("a pre-filter refusal is answered as it is", async () => {
  const origin = originRefusal(new Headers(), { baseURL: "https://acme.example" });
  assert.ok(origin);
  assert.deepEqual(await errorReply(origin).json(), { code: "FORBIDDEN", message: "This request has no origin." });
  const body = await readJsonBody(new Request("https://acme.example/x", { method: "POST", headers: { "content-type": "text/plain", "content-length": "2" }, body: "{}" }));
  assert.ok("refused" in body);
  const response = errorReply(body.refused);
  assert.equal(response.status, 415);
  assert.deepEqual(await response.json(), { code: "BAD_REQUEST", message: "Send the request body as JSON." });
});

test("a placeholder is the integer at its path in the effective settings, which the case can't be made without", async () => {
  const { settings } = started(read({ siteName: "Acme", password: { minLength: 16, maxLength: 64 } }, OWNER_ENV));
  assert.equal((await errorReply("PASSWORD_TOO_SHORT", { settings }).json()).message, "Choose a password of at least 16 characters.");
  assert.equal((await errorReply("PASSWORD_TOO_LONG", { settings }).json()).message, "Passwords can have at most 64 characters.");
  for (const given of [{}, { password: {} }, { password: { minLength: "16" } }, { password: { minLength: 1.5 } }]) {
    assert.throws(() => errorReply("PASSWORD_TOO_SHORT", { settings: given }), TypeError, JSON.stringify(given));
  }
  // @ts-expect-error a placeholder case needs the settings
  assert.throws(() => errorReply("PASSWORD_TOO_SHORT"), TypeError);
});

test("a 429 that waits carries X-Retry-After, at least 1 whole second, and can't be made without it; TOO_MANY_SETUP_CODES has none", () => {
  const response = errorReply("TOO_MANY_REQUESTS", { retryAfter: 7 });
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("x-retry-after"), "7");
  assert.equal(errorReply("ACCOUNT_TEMPORARILY_LOCKED", { retryAfter: 1 }).headers.get("x-retry-after"), "1");
  for (const retryAfter of [undefined, 0, -1, 1.5]) {
    // @ts-expect-error a 429 that waits needs a whole number of seconds
    assert.throws(() => errorReply("TOO_MANY_REQUESTS", { retryAfter }), TypeError, String(retryAfter));
  }
  // @ts-expect-error a 429 that waits needs retryAfter
  assert.throws(() => errorReply("TOO_MANY_REQUESTS"), TypeError);
  const setupCodes = errorReply("TOO_MANY_SETUP_CODES");
  assert.equal(setupCodes.status, 429);
  assert.equal(setupCodes.headers.get("x-retry-after"), null);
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
