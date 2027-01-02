import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { canonical, fingerprint } from "../../../tools/vectors/canonical.mjs";

const cases = JSON.parse(readFileSync(new URL("../../../contract/config/cases.json", import.meta.url), "utf8")).cases as {
  id: string;
  effective?: Record<string, unknown>;
  fingerprint?: string;
}[];

/** Sorted keys and no whitespace: what JCS is for the integers and ASCII strings effective settings hold. */
function sortedJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${sortedJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

test("JCS sorts keys by UTF-16 code units at every level and writes no whitespace", () => {
  assert.equal(canonical({ b: [3, { z: null, a: true }], a: "x", "€": 1, "\u{1F600}": 2, "\uFF61": 3 }), '{"a":"x","b":[3,{"a":true,"z":null}],"€":1,"😀":2,"｡":3}');
  assert.equal(canonical({}), "{}");
  assert.equal(canonical([]), "[]");
  assert.equal(canonical('quote " and \\ and \u0001'), '"quote \\" and \\\\ and \\u0001"');
  for (const bad of [1.5, Number.NaN, 2 ** 53, undefined, () => 0, new Date(0)]) assert.throws(() => canonical(bad), String(bad));
});

test("each case's fingerprint is base64url SHA-256 of its effective settings in sorted-key JSON", () => {
  let checked = 0;
  for (const item of cases) {
    if (!item.effective) continue;
    const expected = createHash("sha256").update(sortedJson(item.effective)).digest("base64url");
    assert.equal(item.fingerprint, expected, item.id);
    assert.equal(fingerprint(item.effective), expected, item.id);
    checked += 1;
  }
  assert.ok(checked >= 15, `${checked} cases with a fingerprint`);
});

test("equal effective settings give equal fingerprints, and the cases that say so agree", () => {
  const by = Object.fromEntries(cases.map((item) => [item.id, item.fingerprint]));
  assert.equal(by["today-explicit-defaults"], by.today);
  assert.equal(by["same-value-in-two-parts"], by.today);
  assert.equal(by["a-open-password-mailer"], by["a-open-password"]);
  assert.equal(by["owner-email-mixed-case"], by.today);
  assert.equal(by["owner-email-case-in-two-parts"], by.today);
  assert.equal(by["oidc-env-empty"], by.today);
  assert.equal(by["oidc-other-clients"], by["oidc-on"]);
  assert.equal(by["base-url-normalized"], by["today-without-totp"]);
  for (const [a, b] of [
    ["today", "today-without-totp"],
    ["today", "a-prime-owner-totp"],
    ["today", "oidc-on"],
    ["oidc-on", "oidc-base-path"],
    ["today-without-totp", "hops-and-hosts"],
    ["today", "non-defaults"],
    ["today-without-totp", "alerts-to-mixed-case"],
    ["today-without-totp", "relax-session-86400"],
    ["today", "known-browser-off"],
    ["known-browser-max-age-1", "known-browser-max-age-400"],
    ["password-google-link", "known-browser-reserves"],
    ["known-browser-reserves", "known-browser-caps"],
    ["password-google-link", "known-browser-account-shares"],
    ["known-browser-caps", "known-browser-account-shares"],
    ["today", "known-browser-cap-below-reserve"],
    ["password-google-link", "known-browser-cap-default-follows-per-hour"],
    ["today", "known-browser-epoch-2"],
  ]) {
    assert.notEqual(by[a], by[b], `${a} and ${b}`);
  }
});
