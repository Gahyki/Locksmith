import assert from "node:assert/strict";
import { test } from "node:test";
import { originRefusal } from "../../src/http/origin.js";

const trusted = { baseURL: "https://acme.example", extraTrustedOrigins: ["https://app.acme.example"] };
const codeOf = (headers: Record<string, string>, settings: Parameters<typeof originRefusal>[1] = trusted) => originRefusal(new Headers(headers), settings)?.code;

test("baseURL's origin passes, with Sec-Fetch-Site absent or same-origin", () => {
  assert.equal(codeOf({ origin: "https://acme.example" }), undefined);
  assert.equal(codeOf({ origin: "https://acme.example", "sec-fetch-site": "same-origin" }), undefined);
});

test("Origin missing or null is MISSING_OR_NULL_ORIGIN, and Referer never stands in for it", () => {
  assert.equal(codeOf({}), "MISSING_OR_NULL_ORIGIN");
  assert.equal(codeOf({ origin: "null" }), "MISSING_OR_NULL_ORIGIN");
  assert.equal(codeOf({ referer: "https://acme.example/sign-in" }), "MISSING_OR_NULL_ORIGIN");
});

test("any other origin is INVALID_ORIGIN, compared as sent to baseURL's and each extra one: case, port, path and a second value included", () => {
  for (const origin of ["", "NULL", "https://evil.example", "https://ACME.example", "http://acme.example", "https://acme.example:443", "https://acme.example/", "https://acme.example.evil.example", "https://acme.example, https://acme.example"]) {
    assert.equal(codeOf({ origin }), "INVALID_ORIGIN", origin);
  }
  for (const origin of ["https://APP.acme.example", "http://app.acme.example", "https://app.acme.example:443", "https://app.acme.example/", "https://app.acme.example.evil.example"]) {
    assert.equal(codeOf({ origin }), "INVALID_ORIGIN", origin);
  }
  assert.equal(codeOf({ origin: "https://app.acme.example" }, { baseURL: "https://acme.example" }), "INVALID_ORIGIN");
});

test("baseURL's origin with Sec-Fetch-Site other than same-origin is INVALID_ORIGIN; an extra trusted origin skips that check", () => {
  for (const site of ["cross-site", "same-site", "none", "", "Same-Origin"]) {
    assert.equal(codeOf({ origin: "https://acme.example", "sec-fetch-site": site }), "INVALID_ORIGIN", site);
  }
  assert.equal(codeOf({ origin: "https://app.acme.example", "sec-fetch-site": "cross-site" }), undefined);
});
