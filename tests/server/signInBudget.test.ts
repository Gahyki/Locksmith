import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { Auth } from "../../server/betterAuth.js";
import { type Budget, REGISTER_BUDGET, SIGN_IN_BUDGET, takeBudget, takeReserve } from "../../server/signInBudget.js";

type Row = { key: string; count: number; lastRequest: number };
type Where = { field: string; value: unknown; operator?: "lt" | "gt" }[];
const NOW = Date.UTC(2026, 11, 13) + 30_700;
const MINUTE_END = Date.UTC(2026, 11, 13, 0, 1);
const HOUR_END = Date.UTC(2026, 11, 13, 1);
const ROOMY: Budget = { perMinute: 20, perHour: 40, perClientPerHour: 10 };
const CLIENT = "198.51.100.1";
const authWith = (adapter: object) => ({ $context: Promise.resolve({ adapter }) }) as unknown as Auth;

/** A rateLimit table where, once per key, another instance creates the row between this request's reads. */
function racingAuth(race?: "after-update" | "before-create") {
  const rows: Row[] = [];
  const raced = new Set<string>();
  const otherInstance = (key: string) => {
    if (raced.has(key)) {
      return false;
    }
    raced.add(key);
    rows.push({ key, count: 1, lastRequest: 0 });
    return true;
  };
  const adapter = {
    incrementOne: async ({ where, increment }: { where: Where; increment: { count: number } }) => {
      const [key, guard] = where;
      const row = rows.find(
        (candidate) => candidate.key === key.value && (guard.operator === "gt" ? candidate.count > (guard.value as number) : candidate.count < (guard.value as number)),
      );
      if (row) {
        row.count += increment.count;
        return row;
      }
      if (race === "after-update") {
        otherInstance(key.value as string);
      }
      return null;
    },
    findMany: async ({ where }: { where: Where }) => rows.filter((row) => row.key === where[0].value),
    create: async ({ data }: { data: Row }) => {
      if (race === "before-create" && otherInstance(data.key)) {
        throw new Error("duplicate key value violates unique constraint");
      }
      rows.push({ ...data });
      return data;
    },
  };
  return { rows, auth: authWith(adapter) };
}

for (const race of ["after-update", "before-create"] as const) {
  test(`counts against a row another instance created ${race === "after-update" ? "after the update" : "first"}`, async () => {
    const { rows, auth } = racingAuth(race);
    assert.equal(await takeBudget(auth, "/sign-in/email", ROOMY, CLIENT, NOW), undefined);
    assert.deepEqual(
      rows.map((row) => row.count),
      [2, 2, 2],
    );
  });
}

test("a budget or share of 0 refuses every request", async () => {
  const share = racingAuth();
  assert.equal(await takeBudget(share.auth, "/sign-in/email", { perMinute: 5, perHour: 5, perClientPerHour: 0 }, CLIENT, NOW), 60 * 60 - 30);
  assert.deepEqual(share.rows, []);
  const minute = racingAuth();
  assert.equal(await takeBudget(minute.auth, "/sign-in/email", { perMinute: 0, perHour: 5, perClientPerHour: 5 }, CLIENT, NOW), 30);
  assert.deepEqual(
    minute.rows.map((row) => row.key.split("|")[0]),
    ["client"],
  );
  const hour = racingAuth();
  assert.equal(await takeBudget(hour.auth, "/sign-in/email", { perMinute: 5, perHour: 0, perClientPerHour: 5 }, CLIENT, NOW), 60 * 60 - 30);
  assert.deepEqual(
    hour.rows.map((row) => row.count),
    [1, 1],
  );
});

/** A rateLimit table whose update always misses and whose read shows `count`; it throws rather than retry forever. */
function missedUpdateAuth(count: number) {
  const calls: string[] = [];
  const adapter = {
    incrementOne: async () => {
      calls.push("incrementOne");
      if (calls.length > 4) {
        throw new Error("retried again");
      }
      return null;
    },
    findMany: async () => {
      calls.push("findMany");
      return [{ count }];
    },
  };
  return { calls, auth: authWith(adapter) };
}

test("a refused request in a full window makes one update and one read", async () => {
  const { calls, auth } = missedUpdateAuth(10);
  assert.equal(await takeBudget(auth, "/sign-in/email", ROOMY, CLIENT, NOW), 60 * 60 - 30);
  assert.deepEqual(calls, ["incrementOne", "findMany"]);
});

test("a row that shows room after a missed update is tried once more, then refused", async () => {
  const { calls, auth } = missedUpdateAuth(0);
  assert.equal(await takeBudget(auth, "/sign-in/email", ROOMY, CLIENT, NOW), 60 * 60 - 30);
  assert.deepEqual(calls, ["incrementOne", "findMany", "incrementOne", "findMany"]);
});

test("a create that fails twice in a row is an error", async () => {
  let creates = 0;
  const adapter = {
    incrementOne: async () => null,
    findMany: async () => [],
    create: async ({ data }: { data: unknown }) => {
      creates += 1;
      if (creates <= 2) {
        throw new Error("permission denied");
      }
      return data;
    },
  };
  await assert.rejects(takeBudget(authWith(adapter), "/sign-in/email", ROOMY, CLIENT, NOW), /permission denied/);
  assert.equal(creates, 2);
});

test("each budget counts in its own rows, so registration and sign-in never spend each other", async () => {
  const { rows, auth } = racingAuth();
  const budget = { perMinute: 1, perHour: 5, perClientPerHour: 5 };
  assert.equal(await takeBudget(auth, "/register", budget, CLIENT, NOW), undefined);
  assert.equal(await takeBudget(auth, "/register", budget, CLIENT, NOW), 30);
  assert.equal(await takeBudget(auth, "/sign-in/email", budget, CLIENT, NOW), undefined);
  assert.equal(await takeBudget(auth, "/sign-in/email", budget, CLIENT, NOW), 30);
  assert.deepEqual(
    rows.map((row) => [row.key, row.count, row.lastRequest]),
    [
      [`client|/register|${CLIENT}|${HOUR_END}`, 2, HOUR_END],
      [`global|/register|minute|${MINUTE_END}`, 1, MINUTE_END],
      [`global|/register|hour|${HOUR_END}`, 1, HOUR_END],
      [`client|/sign-in/email|${CLIENT}|${HOUR_END}`, 2, HOUR_END],
      [`global|/sign-in/email|minute|${MINUTE_END}`, 1, MINUTE_END],
      [`global|/sign-in/email|hour|${HOUR_END}`, 1, HOUR_END],
    ],
  );
});

test("a client past its share is refused until the clock hour ends, spending none of the global budget, while others go on", async () => {
  const { rows, auth } = racingAuth();
  const budget = { perMinute: 100, perHour: 100, perClientPerHour: 2 };
  const counts = () => Object.fromEntries(rows.map((row) => [row.key.split("|").slice(0, 3).join(" "), row.count]));
  assert.equal(await takeBudget(auth, "/sign-in/email", budget, CLIENT, NOW), undefined);
  assert.equal(await takeBudget(auth, "/sign-in/email", budget, CLIENT, NOW), undefined);
  assert.equal(await takeBudget(auth, "/sign-in/email", budget, CLIENT, NOW), 60 * 60 - 30);
  assert.equal(await takeBudget(auth, "/sign-in/email", budget, "198.51.100.2", NOW), undefined);
  assert.deepEqual(counts(), {
    "client /sign-in/email 198.51.100.1": 2,
    "client /sign-in/email 198.51.100.2": 1,
    "global /sign-in/email minute": 3,
    "global /sign-in/email hour": 3,
  });
  // A new minute doesn't give the share back; the next hour does.
  assert.equal(await takeBudget(auth, "/sign-in/email", budget, CLIENT, MINUTE_END), 60 * 60 - 60);
  assert.equal(await takeBudget(auth, "/sign-in/email", budget, CLIENT, HOUR_END - 1), 1);
  assert.equal(await takeBudget(auth, "/sign-in/email", budget, CLIENT, HOUR_END), undefined);
  assert.ok(rows.some((row) => row.key === `client|/sign-in/email|${CLIENT}|${HOUR_END + 60 * 60_000}` && row.count === 1));
});

test("the share comes before the global budget: a global refusal has spent the client's share, and nothing after it", async () => {
  const { rows, auth } = racingAuth();
  const budget = { perMinute: 1, perHour: 100, perClientPerHour: 5 };
  const count = (prefix: string) => rows.find((row) => row.key.startsWith(prefix))?.count;
  assert.equal(await takeBudget(auth, "/sign-in/email", budget, CLIENT, NOW), undefined);
  assert.equal(await takeBudget(auth, "/sign-in/email", budget, "198.51.100.2", NOW), 30);
  assert.equal(count("client|/sign-in/email|198.51.100.2|"), 1);
  assert.equal(count("global|/sign-in/email|hour|"), 1);
});

test("the app's budgets are the contract's numbers, the sign-in reserve, its account's share and its cap included", async () => {
  const { budgets } = JSON.parse(await readFile(new URL("../../contract/routes.json", import.meta.url), "utf8"));
  const { options } = JSON.parse(await readFile(new URL("../../contract/config/options.json", import.meta.url), "utf8"));
  const defaultOf = (key: string) => options.find((option: { key: string }) => option.key === key).default;
  const numbers = ({ perMinute, perHour, perClientPerHour, knownBrowserPerHour, knownBrowserPerAccountPerHour }: Budget) => ({
    perMinute,
    perHour,
    perClientPerHour,
    ...(knownBrowserPerHour === undefined ? {} : { knownBrowserPerHour, knownBrowserPerAccountPerHour, knownBrowserTotalPerHour: perHour }),
  });
  assert.equal(defaultOf("limits.signIn.knownBrowserPerAccountPerHour"), "routes.json budgets");
  assert.equal(defaultOf("limits.signIn.knownBrowserTotalPerHour"), "limits.signIn.perHour");
  assert.deepEqual(SIGN_IN_BUDGET, numbers(budgets.signIn));
  assert.deepEqual(REGISTER_BUDGET, numbers(budgets.register));
  assert.deepEqual(SIGN_IN_BUDGET, { perMinute: 20, perHour: 40, perClientPerHour: 10, knownBrowserPerHour: 10, knownBrowserPerAccountPerHour: 20, knownBrowserTotalPerHour: 40 });
  assert.deepEqual(REGISTER_BUDGET, { perMinute: 10, perHour: 30, perClientPerHour: 8 });
});

test("a budget sets the reserve, the account's share and the cap all together or none of them", () => {
  const budgets: Budget[] = [ROOMY, SIGN_IN_BUDGET];
  // @ts-expect-error a reserve and a cap with no account's share
  budgets.push({ perMinute: 20, perHour: 40, perClientPerHour: 10, knownBrowserPerHour: 10, knownBrowserTotalPerHour: 40 });
});

const T = "T".repeat(43);
const U = "U".repeat(43);
const D = "D".repeat(22);
const E = "E".repeat(22);
const F = "F".repeat(22);

test("a reserve counts in the row of its account and device, then in its account's share, then in the cap on every reserve of the budget, for the clock hour", async () => {
  const { rows, auth } = racingAuth();
  const take = (tag: string, deviceId: string, at = NOW) => takeReserve(auth, "/sign-in/email", { perHour: 2, perAccountPerHour: 3, totalPerHour: 4, tag, deviceId }, at);
  assert.equal(await take(T, D), true);
  assert.equal(await take(T, D), true);
  // Past its own reserve, a device spends none of the account's share or the cap.
  assert.equal(await take(T, D), false);
  // The same account's other device has its own, inside the account's share.
  assert.equal(await take(T, E), true);
  // Past the account's share, the device's slot is given back.
  assert.equal(await take(T, F), false);
  assert.equal(await take(U, D), true);
  // Past the cap, the account's and the device's slots are given back.
  assert.equal(await take(U, D), false);
  assert.deepEqual(
    rows.map((row) => [row.key, row.count, row.lastRequest]),
    [
      [`known|/sign-in/email|${T}:${D}|${HOUR_END}`, 2, HOUR_END],
      [`known|/sign-in/email|${T}|${HOUR_END}`, 3, HOUR_END],
      [`known|/sign-in/email|all|${HOUR_END}`, 4, HOUR_END],
      [`known|/sign-in/email|${T}:${E}|${HOUR_END}`, 1, HOUR_END],
      [`known|/sign-in/email|${T}:${F}|${HOUR_END}`, 0, HOUR_END],
      [`known|/sign-in/email|${U}:${D}|${HOUR_END}`, 1, HOUR_END],
      [`known|/sign-in/email|${U}|${HOUR_END}`, 1, HOUR_END],
    ],
  );
  assert.equal(await take(U, D, HOUR_END), true);
  assert.deepEqual(
    rows.slice(7).map((row) => [row.key, row.count]),
    [
      [`known|/sign-in/email|${U}:${D}|${HOUR_END + 60 * 60_000}`, 1],
      [`known|/sign-in/email|${U}|${HOUR_END + 60 * 60_000}`, 1],
      [`known|/sign-in/email|all|${HOUR_END + 60 * 60_000}`, 1],
    ],
  );
});

test("a cap or an account's share of 0 takes no try: each gives back what it took, and a reserve of 0 reaches neither", async () => {
  const { rows, auth } = racingAuth();
  for (let request = 0; request < 3; request += 1) assert.equal(await takeReserve(auth, "/social", { perHour: 2, perAccountPerHour: 5, totalPerHour: 0, tag: T, deviceId: D }, NOW), false);
  assert.deepEqual(
    rows.map((row) => [row.key, row.count]),
    [
      [`known|/social|${T}:${D}|${HOUR_END}`, 0],
      [`known|/social|${T}|${HOUR_END}`, 0],
    ],
  );
  const noShare = racingAuth();
  for (let request = 0; request < 3; request += 1) assert.equal(await takeReserve(noShare.auth, "/social", { perHour: 2, perAccountPerHour: 0, totalPerHour: 5, tag: T, deviceId: D }, NOW), false);
  assert.deepEqual(
    noShare.rows.map((row) => [row.key, row.count]),
    [[`known|/social|${T}:${D}|${HOUR_END}`, 0]],
  );
  const none = racingAuth();
  assert.equal(await takeReserve(none.auth, "/social", { perHour: 0, perAccountPerHour: 5, totalPerHour: 5, tag: T, deviceId: D }, NOW), false);
  assert.deepEqual(none.rows, []);
});
