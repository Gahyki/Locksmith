import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { effectiveOf } from "../../src/config/fingerprint.js";
import { GOOGLE_ENV, OWNER_ENV, read, started } from "../helpers/config.js";

// Password and Google with linking, so both budgets with a reserve are in use.
const SITE = { siteName: "Acme", signIn: ["password", "google"], google: { link: true } };
const ENV = { ...OWNER_ENV, ...GOOGLE_ENV };
const RESERVE_KEYS = ["knownBrowserPerHour", "knownBrowserPerAccountPerHour", "knownBrowserTotalPerHour"];
type Plain = Record<string, unknown>;
const budgets: Record<string, { perHour: number; knownBrowserPerHour?: number; knownBrowserPerAccountPerHour?: number }> = JSON.parse(
  readFileSync(new URL("../../contract/routes.json", import.meta.url), "utf8"),
).budgets;
const withReserve = Object.keys(budgets).filter((budget) => budgets[budget].knownBrowserPerHour !== undefined);
const reserve = (budget: string) => budgets[budget].knownBrowserPerHour;
const byDefault = (budget: string) => [budgets[budget].perHour, reserve(budget), budgets[budget].perHour];

const limitsOf = (limits: Record<string, unknown>) => started(read({ ...SITE, limits }, ENV)).settings.limits;
const reserveOf = (limit: { perHour: number; knownBrowserPerHour: number; knownBrowserTotalPerHour: number }) => [limit.perHour, limit.knownBrowserPerHour, limit.knownBrowserTotalPerHour];

test("each budget's reserve cap defaults to that budget's perHour as the site sets it, not to a fixed number or a multiple of the reserve", () => {
  let limits = limitsOf({});
  assert.deepEqual([reserveOf(limits.signIn), reserveOf(limits.social)], [byDefault("signIn"), byDefault("social")]);
  limits = limitsOf({ signIn: { perHour: 77, knownBrowserPerHour: 7 }, social: { perHour: 333, knownBrowserPerHour: 9 } });
  assert.deepEqual([reserveOf(limits.signIn), reserveOf(limits.social)], [[77, 7, 77], [333, 9, 333]]);
  limits = limitsOf({ signIn: { perHour: 1 }, social: { perHour: 999_999_999 } });
  assert.deepEqual([reserveOf(limits.signIn), reserveOf(limits.social)], [[1, reserve("signIn"), 1], [999_999_999, reserve("social"), 999_999_999]]);
  // One budget's perHour leaves the other's cap alone, and a given cap wins over its perHour.
  limits = limitsOf({ signIn: { perHour: 77, knownBrowserTotalPerHour: 5 } });
  assert.deepEqual([reserveOf(limits.signIn), reserveOf(limits.social)], [[77, reserve("signIn"), 5], byDefault("social")]);
});

test("each account's share defaults to routes.json's number for its budget, whatever perHour, the reserve or the cap the site sets, and a given share wins", () => {
  const share = (budget: string) => budgets[budget].knownBrowserPerAccountPerHour;
  const sharesOf = (limits: ReturnType<typeof limitsOf>) => [limits.signIn.knownBrowserPerAccountPerHour, limits.social.knownBrowserPerAccountPerHour];
  assert.deepEqual([share("signIn"), share("social")], [20, 50]);
  assert.deepEqual(sharesOf(limitsOf({})), [20, 50]);
  const others = { perHour: 77, knownBrowserPerHour: 7, knownBrowserTotalPerHour: 5 };
  assert.deepEqual(sharesOf(limitsOf({ signIn: others, social: others })), [20, 50]);
  assert.deepEqual(sharesOf(limitsOf({ signIn: { knownBrowserPerAccountPerHour: 3 } })), [3, 50]);
  assert.deepEqual(sharesOf(limitsOf({ social: { knownBrowserPerAccountPerHour: 1_000 } })), [20, 1_000]);
});

test("a perHour that fails its rule is the only problem: the cap that would follow it adds none", () => {
  for (const budget of withReserve) {
    const result = read({ ...SITE, limits: { [budget]: { perHour: 0 } } }, ENV);
    assert.ok(!("thrown" in result) && !result.on, budget);
    assert.deepEqual(
      result.problems.map(({ rule, setting }) => [rule, setting]),
      [["V14", `limits.${budget}.perHour`]],
    );
  }
});

test("V19: knownBrowserPerHour, knownBrowserPerAccountPerHour and knownBrowserTotalPerHour are config keys only under the budgets routes.json gives a reserve", () => {
  assert.ok(withReserve.length > 0 && withReserve.length < Object.keys(budgets).length);
  for (const budget of Object.keys(budgets)) {
    for (const key of RESERVE_KEYS) {
      const setting = `limits.${budget}.${key}`;
      const result = read({ ...SITE, limits: { [budget]: { [key]: 5 } } }, ENV);
      if (withReserve.includes(budget)) {
        const { settings } = started(result);
        assert.equal((effectiveOf(settings).limits as Record<string, Plain>)[budget][key], 5, setting);
      } else {
        assert.ok(!("thrown" in result) && !result.on, setting);
        assert.deepEqual(result.problems, [{ rule: "V19", setting, reason: `isn't a config key: only the ${withReserve.join(" and ")} budgets take it` }], setting);
      }
    }
  }
  const typo = read({ ...SITE, limits: { signIn: { knownBrowserPerHours: 5 } } }, ENV);
  assert.ok(!("thrown" in typo) && !typo.on);
  assert.deepEqual(typo.problems, [{ rule: "V19", setting: "limits.signIn.knownBrowserPerHours", reason: "isn't a config key" }]);
});

const merge = (base: Plain, change: Plain): Plain =>
  Object.fromEntries(
    Object.entries({ ...base, ...change }).map(([key, value]) => [
      key,
      key in base && key in change && typeof value === "object" && value !== null ? merge(base[key] as Plain, change[key] as Plain) : value,
    ]),
  );

test("the fingerprint records knownBrowser's three settings and each budget's reserve, account's share and cap, each apart", () => {
  const base = started(read(SITE, ENV));
  const effective = effectiveOf(base.settings);
  const known = effective.knownBrowser as { enabled: boolean; epoch: number; maxAgeDays: number };
  const limits = effective.limits as Record<string, Record<string, number>>;
  // One below each value, or 2 at 1: every one of these ranges starts at 1.
  const other = (value: number) => (value > 1 ? value - 1 : value + 1);
  const changes: Plain[] = [
    { knownBrowser: { enabled: !known.enabled } },
    { knownBrowser: { epoch: other(known.epoch) } },
    { knownBrowser: { maxAgeDays: other(known.maxAgeDays) } },
    ...withReserve.flatMap((budget) => RESERVE_KEYS.map((key) => ({ limits: { [budget]: { [key]: other(limits[budget][key]) } } }))),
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
  const reserves = {
    signIn: { knownBrowserPerHour: 5, knownBrowserPerAccountPerHour: 9, knownBrowserTotalPerHour: 6 },
    social: { knownBrowserPerHour: 7, knownBrowserPerAccountPerHour: 10, knownBrowserTotalPerHour: 8 },
  };
  const result = started(read({ ...SITE, knownBrowser: { enabled: false }, limits: reserves, relax: { disableBudgets: ["social", "signIn"] } }, ENV));
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.relaxations, ["disableBudgets"]);
  const effective = effectiveOf(result.settings) as { knownBrowser: unknown; limits: Record<string, Plain>; relax: unknown };
  assert.deepEqual(effective.knownBrowser, { ...(effectiveOf(started(read(SITE, ENV)).settings).knownBrowser as Plain), enabled: false });
  assert.deepEqual(RESERVE_KEYS.map((key) => effective.limits.signIn[key]), [5, 9, 6]);
  assert.deepEqual(RESERVE_KEYS.map((key) => effective.limits.social[key]), [7, 10, 8]);
  assert.deepEqual(effective.relax, { disableBudgets: ["signIn", "social"] });
});
