import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { effectiveOf } from "../../src/config/fingerprint.js";
import { GOOGLE_ENV, OWNER_ENV, read, started } from "../helpers/config.js";

// Password and Google with linking, so both budgets with a reserve are in use.
const SITE = { siteName: "Acme", signIn: ["password", "google"], google: { link: true } };
const ENV = { ...OWNER_ENV, ...GOOGLE_ENV };
const WITH_RESERVE = ["signIn", "social"];
const RESERVE_KEYS = ["knownBrowserPerHour", "knownBrowserTotalPerHour"];
type Plain = Record<string, unknown>;
const budgets = Object.keys(JSON.parse(readFileSync(new URL("../../contract/routes.json", import.meta.url), "utf8")).budgets);

const limitsOf = (limits: Record<string, unknown>) => started(read({ ...SITE, limits }, ENV)).settings.limits;
const reserveOf = (limit: { perHour: number; knownBrowserPerHour: number; knownBrowserTotalPerHour: number }) => [limit.perHour, limit.knownBrowserPerHour, limit.knownBrowserTotalPerHour];

test("each reserves' cap defaults to its own budget's perHour as the site sets it, not to a fixed number or a multiple of the reserve", () => {
  let limits = limitsOf({});
  assert.deepEqual([reserveOf(limits.signIn), reserveOf(limits.social)], [[40, 10, 40], [100, 25, 100]]);
  limits = limitsOf({ signIn: { perHour: 77, knownBrowserPerHour: 7 }, social: { perHour: 333, knownBrowserPerHour: 9 } });
  assert.deepEqual([reserveOf(limits.signIn), reserveOf(limits.social)], [[77, 7, 77], [333, 9, 333]]);
  limits = limitsOf({ signIn: { perHour: 1 }, social: { perHour: 999_999_999 } });
  assert.deepEqual([reserveOf(limits.signIn), reserveOf(limits.social)], [[1, 10, 1], [999_999_999, 25, 999_999_999]]);
  // One budget's perHour leaves the other's cap alone, and a given cap wins over its perHour.
  limits = limitsOf({ signIn: { perHour: 77, knownBrowserTotalPerHour: 5 } });
  assert.deepEqual([reserveOf(limits.signIn), reserveOf(limits.social)], [[77, 10, 5], [100, 25, 100]]);
});

test("a perHour that fails its rule is the only problem: the cap that would follow it adds none", () => {
  const result = read({ ...SITE, limits: { signIn: { perHour: 0 } } }, ENV);
  assert.ok(!("thrown" in result) && !result.on);
  assert.deepEqual(
    result.problems.map(({ rule, setting }) => [rule, setting]),
    [["V14", "limits.signIn.perHour"]],
  );
});

test("V19: knownBrowserPerHour and knownBrowserTotalPerHour are config keys only under signIn and social", () => {
  assert.deepEqual(budgets, ["signIn", "register", "code", "setup", "signUp", "social"]);
  for (const budget of budgets) {
    for (const key of RESERVE_KEYS) {
      const setting = `limits.${budget}.${key}`;
      const result = read({ ...SITE, limits: { [budget]: { [key]: 5 } } }, ENV);
      if (WITH_RESERVE.includes(budget)) {
        const { settings } = started(result);
        assert.equal((effectiveOf(settings).limits as Record<string, Plain>)[budget][key], 5, setting);
      } else {
        assert.ok(!("thrown" in result) && !result.on, setting);
        assert.deepEqual(result.problems, [{ rule: "V19", setting, reason: "isn't a config key" }], setting);
      }
    }
  }
});

const merge = (base: Plain, change: Plain): Plain =>
  Object.fromEntries(
    Object.entries({ ...base, ...change }).map(([key, value]) => [
      key,
      key in base && key in change && typeof value === "object" && value !== null ? merge(base[key] as Plain, change[key] as Plain) : value,
    ]),
  );

test("the fingerprint records knownBrowser's three settings and each budget's reserve and cap, each apart", () => {
  const base = started(read(SITE, ENV));
  const effective = effectiveOf(base.settings);
  assert.deepEqual(effective.knownBrowser, { enabled: true, epoch: 1, maxAgeDays: 30 });
  const changes: Plain[] = [
    { knownBrowser: { enabled: false } },
    { knownBrowser: { epoch: 2 } },
    { knownBrowser: { maxAgeDays: 31 } },
    { limits: { signIn: { knownBrowserPerHour: 11 } } },
    { limits: { signIn: { knownBrowserTotalPerHour: 41 } } },
    { limits: { social: { knownBrowserPerHour: 26 } } },
    { limits: { social: { knownBrowserTotalPerHour: 101 } } },
  ];
  const fingerprints = new Set([base.fingerprint]);
  for (const change of changes) {
    const changed = started(read({ ...SITE, ...change }, ENV));
    assert.deepEqual(effectiveOf(changed.settings), merge(effective, change), JSON.stringify(change));
    fingerprints.add(changed.fingerprint);
  }
  assert.equal(fingerprints.size, changes.length + 1);
});

test("relax.disableBudgets and knownBrowser.enabled false next to the reserves: no problem, no warning, every value recorded as given", () => {
  const reserves = { signIn: { knownBrowserPerHour: 5, knownBrowserTotalPerHour: 6 }, social: { knownBrowserPerHour: 7, knownBrowserTotalPerHour: 8 } };
  const result = started(read({ ...SITE, knownBrowser: { enabled: false }, limits: reserves, relax: { disableBudgets: ["social", "signIn"] } }, ENV));
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.relaxations, ["disableBudgets"]);
  const effective = effectiveOf(result.settings) as { knownBrowser: unknown; limits: Record<string, Plain>; relax: unknown };
  assert.deepEqual(effective.knownBrowser, { enabled: false, epoch: 1, maxAgeDays: 30 });
  assert.deepEqual([effective.limits.signIn.knownBrowserPerHour, effective.limits.signIn.knownBrowserTotalPerHour], [5, 6]);
  assert.deepEqual([effective.limits.social.knownBrowserPerHour, effective.limits.social.knownBrowserTotalPerHour], [7, 8]);
  assert.deepEqual(effective.relax, { disableBudgets: ["signIn", "social"] });
});
