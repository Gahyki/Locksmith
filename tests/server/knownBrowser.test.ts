import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, describe, test } from "node:test";
import { memoryAdapter } from "better-auth/adapters/memory";
import { parseAuthConfig } from "../../server/authConfig.js";
import { createApp } from "../../server/app.js";
import { type Auth, createAuth } from "../../server/betterAuth.js";
import {
  accountTag,
  type KnownBrowser,
  KNOWN_BROWSER_MAX_AGE_DAYS,
  knownBrowserFor,
  knownBrowserOf,
  knownBrowserValue,
  newDeviceId,
} from "../../server/knownBrowser.js";
import { type Budget, HOUR, SIGN_IN_BUDGET, takeRequest, takeReserve } from "../../server/signInBudget.js";
import { createOwner } from "../../scripts/ownerSetup.js";
import { startApiServer } from "../helpers/apiServer.js";
import { authEnv, cookieHeader, cookiesOf, emptyMemoryDb, ORIGIN, OWNER_EMAIL, OWNER_PASSWORD, totpCode } from "../helpers/authHarness.js";
import { type RegistrationApi, startRegistrationApi, wrongCode } from "./registrationHarness.js";

type Row = Record<string, unknown>;
type Db = ReturnType<typeof emptyMemoryDb>;
const NAME = "better-auth.known_browser";
const SECURE_NAME = `__Secure-${NAME}`;
const TOTP = "/two-factor/verify-totp";
const BACKUP = "/two-factor/verify-backup-code";
const WRONG = "not the password at all";
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 30, 14) + 30_700;
const HOUR_END = Date.UTC(2026, 11, 30, 15);

const vectors = JSON.parse(await readFile(new URL("../../contract/vectors/known-browser.json", import.meta.url), "utf8"));
const limits = (db: Db) => db.rateLimit as unknown as { key: string; count: number; lastRequest: number }[];
const count = (db: Db, key: string) => limits(db).find((row) => row.key === key)?.count;
const keysLike = (db: Db, prefix: string) => limits(db).filter((row) => row.key.startsWith(prefix)).map((row) => [row.key, row.count]);

/** The Set-Cookie line of the known-browser cookie, or undefined. */
const knownLine = (response: Response, name = NAME) => response.headers.getSetCookie().find((line) => line.startsWith(`${name}=`));
/** `name=value` of the known-browser cookie an answer set, as the browser sends it back. */
const knownCookie = (response: Response, name = NAME) => {
  const line = knownLine(response, name);
  assert.ok(line, "known_browser was set");
  return line.split(";")[0];
};
type Account = { email: string; password: string; totpURI: string };
/** Password and TOTP on `api` from a browser that sends `known`: the code step's answer. */
async function fullSignIn(api: RegistrationApi, account: Account, known?: string, init: { ip?: string; origin?: string } = {}) {
  const first = await api.post("/sign-in/email", { email: account.email, password: account.password }, { ...init, cookie: known });
  assert.equal(first.status, 200);
  const second = await api.post(TOTP, { code: totpCode(account.totpURI) }, { ...init, cookie: [cookieHeader(cookiesOf(first)), known].filter(Boolean).join("; ") });
  assert.equal(second.status, 200);
  return second;
}
/** The parts of a known-browser cookie or Set-Cookie line: tag, device, expiry, epoch, signature. */
const partsOf = (cookie: string) => decodeURIComponent(cookie.split(";")[0].slice(cookie.indexOf("=") + 1)).split(".");
const deviceOf = (cookie: string) => partsOf(cookie)[1];
/** The account and device a cookie's reserve is keyed on. */
const pairOf = (cookie: string) => `${partsOf(cookie)[0]}:${deviceOf(cookie)}`;

/** An answer as the client sees it, but its Date. */
async function seen(response: Response) {
  const headers = [...response.headers].filter(([name]) => name !== "date");
  return { status: response.status, headers, setCookies: response.headers.getSetCookie(), body: await response.text() };
}

/** The same, with each Set-Cookie's value left out: a pending step's cookie is new every time. */
const withoutCookieValues = ({ status, headers, setCookies, body }: Awaited<ReturnType<typeof seen>>) => ({
  status,
  headers: headers.filter(([name]) => name !== "set-cookie" && name !== "content-length"),
  setCookies: setCookies.map((line) => line.replace(/=[^;]*/, "=")),
  body,
});

/** The rateLimit keys this server counts a known browser's try against, in the order it takes them. */
async function reserveKeys(name: string, browser: KnownBrowser, now: number) {
  const keys: string[] = [];
  const adapter = {
    incrementOne: async () => null,
    findMany: async () => [],
    create: async ({ data }: { data: { key: string } }) => {
      keys.push(data.key);
      return data;
    },
  };
  assert.equal(await takeReserve({ $context: Promise.resolve({ adapter }) } as unknown as Auth, name, { ...browser, perHour: 1, perAccountPerHour: 1, totalPerHour: 1 }, now), true);
  return keys;
}

test("this server writes, reads and mints again the contract's known-browser vectors, with the contract's defaults", async () => {
  const { secret, name, minted, cases, remint } = vectors;
  for (const item of minted) {
    const keys = { secret, epoch: item.epoch };
    assert.equal(item.maxAgeDays, KNOWN_BROWSER_MAX_AGE_DAYS);
    assert.equal(accountTag(keys, item.email), item.tag);
    assert.equal(knownBrowserValue(keys, item.email, item.deviceId, item.mintedAt), item.value);
    assert.deepEqual(knownBrowserOf(`${name}=${item.cookie}`, name, keys, item.mintedAt), { tag: item.tag, deviceId: item.deviceId });
  }
  for (const item of cases) {
    const keys = { secret, epoch: item.epoch };
    const browser = knownBrowserOf(item.cookieHeader, name, keys, item.now);
    assert.deepEqual(browser === undefined ? null : await reserveKeys("/social", browser, item.now), item.social, item.name);
    const browserForEmail = knownBrowserFor(item.cookieHeader, name, keys, item.now, item.email);
    assert.deepEqual(browserForEmail === undefined ? null : await reserveKeys("/sign-in/email", browserForEmail, item.now), item.signIn, item.name);
  }
  for (const item of remint) {
    const keys = { secret, epoch: item.epoch };
    assert.equal(item.maxAgeDays, KNOWN_BROWSER_MAX_AGE_DAYS, item.name);
    const deviceId = knownBrowserFor(item.cookieHeader, name, keys, item.now, item.email)?.deviceId ?? item.drawn;
    assert.equal(deviceId, item.deviceId, item.name);
    assert.equal(knownBrowserValue(keys, item.email, deviceId, item.now), item.value, item.name);
  }
  assert.equal(knownBrowserFor(`${name}=${minted[0].cookie}`, name, { secret, epoch: minted[0].epoch }, minted[0].mintedAt, undefined), undefined);
  const { options } = JSON.parse(await readFile(new URL("../../contract/config/options.json", import.meta.url), "utf8"));
  assert.equal(options.find((option: { key: string }) => option.key === "knownBrowser.maxAgeDays").default, KNOWN_BROWSER_MAX_AGE_DAYS);
});

test("a new device id is 16 random bytes in base64url, another each time", () => {
  const ids = Array.from({ length: 64 }, () => newDeviceId());
  for (const id of ids) {
    assert.match(id, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(Buffer.from(id, "base64url").toString("base64url"), id);
    assert.equal(Buffer.from(id, "base64url").length, 16);
  }
  assert.equal(new Set(ids).size, ids.length);
});

test("this server counts a try on a reserve as the contract's vectors do: on the reserve, the account's share and the cap, or past any of them as a try without the cookie", async () => {
  assert.deepEqual(SIGN_IN_BUDGET, vectors.limits["/sign-in/email"]);
  const db = emptyMemoryDb();
  const settings = parseAuthConfig(authEnv());
  assert.ok("config" in settings);
  const auth = createAuth(settings.config, memoryAdapter(db), "script");
  const rows = limits(db);
  for (const item of vectors.counting) {
    const before = Object.entries(item.before as Record<string, number>);
    rows.splice(0, rows.length, ...before.map(([key, n], at) => ({ id: String(at), key, count: n, lastRequest: Number(key.split("|").at(-1)) })));
    const budget = vectors.limits[item.budget];
    const reserve = {
      tag: item.tag,
      deviceId: item.deviceId,
      perHour: budget.knownBrowserPerHour,
      perAccountPerHour: budget.knownBrowserPerAccountPerHour,
      totalPerHour: budget.knownBrowserTotalPerHour,
    };
    assert.equal((await takeRequest(auth, item.budget, budget, item.client, reserve, item.now)) ?? null, item.retryAfter, item.name);
    assert.deepEqual(Object.fromEntries(rows.filter((row) => row.count > 0).map((row) => [row.key, row.count])), item.after, item.name);
  }
});

describe("a known browser", () => {
  const db = emptyMemoryDb();
  // Four clients use up the hour, and two accounts' reserves the cap: the contract's shape, in small numbers.
  // Each account's share is the cap, so it binds nowhere here ("one account's known browsers" below).
  const budget: Budget = { perMinute: 1_000, perHour: 8, perClientPerHour: 2, knownBrowserPerHour: 5, knownBrowserPerAccountPerHour: 6, knownBrowserTotalPerHour: 6 };
  let harness: RegistrationApi;
  let ownerURI: string;
  let member: Awaited<ReturnType<RegistrationApi["register"]>>;
  let ip = 0;
  /** A client of its own, so no per-IP limit or share is shared by accident. */
  const freshIp = () => {
    ip += 1;
    return `203.0.113.${ip}`;
  };
  const attempt = (email: string, password = WRONG, cookie?: string, address = freshIp()) =>
    harness.post("/sign-in/email", { email, password }, { cookie, ip: address });
  /** Password and TOTP from one browser: the code step's answer. */
  const signInFully = (cookie?: string, address = freshIp(), account: Account = { email: OWNER_EMAIL, password: OWNER_PASSWORD, totpURI: ownerURI }) =>
    fullSignIn(harness, account, cookie, { ip: address });
  /** Strangers, each within its share and its per-IP limit, until the hour is used up. */
  const flood = async () => {
    for (let client = 0; client < 5; client += 1) {
      const address = freshIp();
      for (let request = 0; request < 2; request += 1) await attempt(OWNER_EMAIL, WRONG, undefined, address);
    }
    assert.equal((await attempt(OWNER_EMAIL)).status, 429);
  };
  const hourEndAt = (at: number) => (Math.floor(at / HOUR) + 1) * HOUR;
  const shareOf = (address: string) => count(db, `client|/sign-in/email|${address}|${hourEndAt(Date.now())}`);
  const globalHour = () => count(db, `global|/sign-in/email|hour|${hourEndAt(Date.now())}`);
  /** The reserve of a cookie's account and device. */
  const reserveOf = (cookie: string) => count(db, `known|/sign-in/email|${pairOf(cookie)}|${hourEndAt(Date.now())}`);
  const accountOf = (cookie: string) => count(db, `known|/sign-in/email|${partsOf(cookie)[0]}|${hourEndAt(Date.now())}`);
  const cap = () => count(db, `known|/sign-in/email|all|${hourEndAt(Date.now())}`);

  before(async () => {
    harness = await startRegistrationApi(memoryAdapter(db), { signInBudget: budget });
    ({ totpURI: ownerURI } = await harness.setUpOwner());
    member = await harness.register("member@example.com");
  });
  after(() => harness.api.close());

  test("signs its owner in after strangers use up the hour, from its own reserve, while a new browser gets the 429", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW });
    const known = knownCookie(await signInFully());
    await flood();
    const global = `global|/sign-in/email|hour|${HOUR_END}`;
    assert.equal(count(db, global), 8);
    const address = freshIp();
    const stranger = await attempt(OWNER_EMAIL, OWNER_PASSWORD, undefined, address);
    assert.equal(stranger.status, 429);
    assert.equal(stranger.headers.get("x-retry-after"), String(Math.ceil((HOUR_END - NOW) / 1000)));
    const signedIn = await signInFully(known, address);
    assert.equal((await harness.me(cookieHeader(cookiesOf(signedIn)))).status, 200);
    // The try came from the browser's reserve, its account's share and the cap: the global hour and the client's share didn't move.
    assert.equal(count(db, global), 8);
    assert.equal(count(db, `client|/sign-in/email|${address}|${HOUR_END}`), 1);
    assert.deepEqual(keysLike(db, "known|"), [
      [`known|/sign-in/email|${pairOf(known)}|${HOUR_END}`, 1],
      [`known|/sign-in/email|${partsOf(known)[0]}|${HOUR_END}`, 1],
      [`known|/sign-in/email|all|${HOUR_END}`, 1],
    ]);
  });

  test("doesn't help a try for another account: that one takes the shared budget, as with no cookie", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW + HOUR });
    const known = knownCookie(await signInFully());
    await flood();
    const before = keysLike(db, "known|");
    const address = freshIp();
    const other = await seen(await attempt(member.email, member.password, known, address));
    const plain = await seen(await attempt(member.email, member.password));
    assert.equal(other.status, 429);
    assert.deepEqual(other, plain);
    assert.equal(count(db, `client|/sign-in/email|${address}|${HOUR_END + HOUR}`), 1);
    assert.deepEqual(keysLike(db, "known|"), before);
    // The cookie's own account still gets through.
    assert.equal((await attempt(OWNER_EMAIL, OWNER_PASSWORD, known)).status, 200);
  });

  test("past its reserve, takes the shared path as a browser without the cookie: it signs in while that has room, then gets its 429", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW + 2 * HOUR });
    const known = knownCookie(await signInFully());
    assert.equal(reserveOf(known), undefined);
    const spentGlobal = globalHour();
    for (let request = 0; request < 5; request += 1) {
      const address = freshIp();
      assert.equal((await attempt(OWNER_EMAIL, WRONG, known, address)).status, 401);
      // A try on the reserve spends no share and no global budget.
      assert.equal(shareOf(address), undefined);
    }
    assert.equal(globalHour(), spentGlobal);
    assert.deepEqual([reserveOf(known), cap()], [5, 5]);
    // Past Better Auth's longest window, so its clean-up runs; the reserve's count must survive it.
    t.mock.timers.tick(2 * 60_000);
    const address = freshIp();
    assert.equal((await attempt(OWNER_EMAIL, OWNER_PASSWORD, known, address)).status, 200);
    assert.equal((await attempt(OWNER_EMAIL, WRONG, known, address)).status, 401);
    // Its client's share refuses its third try as it refuses a stranger's, while the hour has room.
    const shareRefused = await seen(await attempt(OWNER_EMAIL, OWNER_PASSWORD, known, address));
    assert.equal(shareRefused.status, 429);
    assert.deepEqual(shareRefused, await seen(await attempt(OWNER_EMAIL, OWNER_PASSWORD, undefined, address)));
    assert.deepEqual([shareOf(address), globalHour()], [2, (spentGlobal ?? 0) + 2]);
    // An account past its own reserve spends none of the cap.
    assert.deepEqual([reserveOf(known), cap()], [5, 5]);
    await flood();
    const refused = await seen(await attempt(OWNER_EMAIL, OWNER_PASSWORD, known));
    const stranger = await seen(await attempt(OWNER_EMAIL, OWNER_PASSWORD));
    assert.equal(refused.status, 429);
    assert.deepEqual(refused, stranger);
    assert.equal(refused.headers.find(([name]) => name === "x-retry-after")?.[1], String(Math.ceil((HOUR_END + 2 * HOUR - Date.now()) / 1000)));
    const logged = (db.authEvent as unknown as Row[]).filter((row) => row.status === 429).map((row) => row.code);
    assert.deepEqual([...new Set(logged)], ["SIGN_IN_BUDGET"]);
    t.mock.timers.setTime(HOUR_END + 2 * HOUR);
    assert.equal((await attempt(OWNER_EMAIL, WRONG, known)).status, 401);
    assert.deepEqual([reserveOf(known), cap()], [1, 1]);
  });

  test("past the cap on every reserve, takes the shared path, and gives its own reserve's slot back", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW + 4 * HOUR });
    const owner = knownCookie(await signInFully());
    const memberKnown = knownCookie(await signInFully(undefined, freshIp(), member));
    for (let request = 0; request < 5; request += 1) assert.equal((await attempt(OWNER_EMAIL, WRONG, owner)).status, 401);
    assert.equal((await attempt(member.email, WRONG, memberKnown)).status, 401);
    assert.deepEqual([reserveOf(owner), reserveOf(memberKnown), cap()], [5, 1, 6]);
    const spentGlobal = globalHour() ?? 0;
    const address = freshIp();
    for (const password of [WRONG, member.password]) {
      assert.equal((await attempt(member.email, password, memberKnown, address)).status, password === WRONG ? 401 : 200);
    }
    const shareRefused = await seen(await attempt(member.email, member.password, memberKnown, address));
    assert.equal(shareRefused.status, 429);
    assert.deepEqual(shareRefused, await seen(await attempt(member.email, member.password, undefined, address)));
    assert.deepEqual([shareOf(address), globalHour()], [2, spentGlobal + 2]);
    // The member's reserve has room, but the cap has none: each try gave its slot back.
    assert.deepEqual([reserveOf(owner), reserveOf(memberKnown), cap()], [5, 1, 6]);
    await flood();
    const refused = await seen(await attempt(member.email, member.password, memberKnown));
    assert.equal(refused.status, 429);
    assert.deepEqual(refused, await seen(await attempt(member.email, member.password)));
    assert.deepEqual([reserveOf(owner), reserveOf(memberKnown), cap()], [5, 1, 6]);
  });

  test("still meets the per-IP limit after its reserve, and the reserve, its account's share and the cap count the try the limit refuses", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW + 5 * HOUR });
    const known = knownCookie(await signInFully());
    const address = freshIp();
    for (let request = 0; request < 3; request += 1) assert.equal((await attempt(OWNER_EMAIL, WRONG, known, address)).status, 401);
    const limited = await attempt(OWNER_EMAIL, WRONG, known, address);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("x-retry-after"), "10");
    assert.equal(count(db, `${address}|/sign-in/email`), 3);
    assert.deepEqual([reserveOf(known), accountOf(known), cap()], [4, 4, 4]);
    assert.equal(shareOf(address), undefined);
  });

  test("has a reserve of its own: another browser of the account still spends its own after this one's is used up, and a copy of this one's cookie spends only this one's", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW + 6 * HOUR });
    const laptop = knownCookie(await signInFully());
    const phone = knownCookie(await signInFully());
    assert.equal(partsOf(phone)[0], partsOf(laptop)[0]);
    assert.notEqual(deviceOf(phone), deviceOf(laptop));
    // Copies of the laptop's cookie, each sent from a client of its own, use up the laptop's 5.
    for (let request = 0; request < 5; request += 1) assert.equal((await attempt(OWNER_EMAIL, WRONG, laptop)).status, 401);
    assert.deepEqual([reserveOf(laptop), reserveOf(phone), cap()], [5, undefined, 5]);
    const past = freshIp();
    assert.equal((await attempt(OWNER_EMAIL, WRONG, laptop, past)).status, 401);
    assert.equal(shareOf(past), 1);
    // The phone still signs in on its own reserve: no share spent.
    const address = freshIp();
    assert.equal((await attempt(OWNER_EMAIL, OWNER_PASSWORD, phone, address)).status, 200);
    assert.equal(shareOf(address), undefined);
    assert.deepEqual([reserveOf(laptop), reserveOf(phone), cap()], [5, 1, 6]);
  });

  test("with another browser's device id put in its value, its cookie is no cookie: it spends neither browser's reserve", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW + 7 * HOUR });
    const laptop = knownCookie(await signInFully());
    const phone = knownCookie(await signInFully());
    const swapped = laptop.replace(`.${deviceOf(laptop)}.`, `.${deviceOf(phone)}.`);
    assert.equal(pairOf(swapped), pairOf(phone));
    const address = freshIp();
    const sent = await seen(await attempt(OWNER_EMAIL, WRONG, swapped, address));
    assert.deepEqual(sent, await seen(await attempt(OWNER_EMAIL, WRONG)));
    assert.equal(shareOf(address), 1);
    assert.deepEqual([reserveOf(laptop), reserveOf(phone), cap()], [undefined, undefined, undefined]);
  });
});

describe("one account's known browsers", () => {
  const db = emptyMemoryDb();
  // Each browser 2, each account 3, the cap 4, and the hour 8 with 2 per client.
  const budget: Budget = { perMinute: 1_000, perHour: 8, perClientPerHour: 2, knownBrowserPerHour: 2, knownBrowserPerAccountPerHour: 3, knownBrowserTotalPerHour: 4 };
  let harness: RegistrationApi;
  let owner: Account;
  let member: Account;
  let ip = 0;
  const freshIp = () => {
    ip += 1;
    return `192.0.2.${ip}`;
  };
  const attempt = (account: Account, password: string, cookie?: string) =>
    harness.post("/sign-in/email", { email: account.email, password }, { cookie, ip: freshIp() });
  const mint = async (account: Account) => knownCookie(await fullSignIn(harness, account, undefined, { ip: freshIp() }));
  const counted = (part: string) => count(db, `known|/sign-in/email|${part}|${(Math.floor(Date.now() / HOUR) + 1) * HOUR}`);
  const reserveOf = (cookie: string) => counted(pairOf(cookie));
  const accountOf = (cookie: string) => counted(partsOf(cookie)[0]);
  const cap = () => counted("all");

  before(async () => {
    harness = await startRegistrationApi(memoryAdapter(db), { signInBudget: budget });
    owner = { email: OWNER_EMAIL, password: OWNER_PASSWORD, totpURI: (await harness.setUpOwner()).totpURI };
    member = await harness.register("member@example.com");
  });
  after(() => harness.api.close());

  test("take at most the account's share of the cap, so another account's known browser keeps its reserve once they are used up", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW });
    const [first, second, third] = [await mint(member), await mint(member), await mint(member)];
    const [laptop, phone] = [await mint(owner), await mint(owner)];
    for (const cookie of [first, first, second]) assert.equal((await attempt(member, WRONG, cookie)).status, 401);
    assert.deepEqual([reserveOf(first), reserveOf(second), accountOf(first), cap()], [2, 1, 3, 3]);
    // The account's share is used up: each takes the shared path and gives its own reserve's slot back.
    for (const cookie of [second, third]) assert.equal((await attempt(member, WRONG, cookie)).status, 401);
    assert.deepEqual([reserveOf(second), reserveOf(third), accountOf(first), cap()], [1, 0, 3, 3]);
    // Strangers use up the hour.
    for (let client = 0; client < 3; client += 1) await attempt(owner, WRONG);
    assert.equal((await attempt(owner, OWNER_PASSWORD)).status, 429);
    assert.equal((await attempt(owner, OWNER_PASSWORD, laptop)).status, 200);
    assert.deepEqual([reserveOf(laptop), accountOf(laptop), cap()], [1, 1, 4]);
    // The cap is full: the phone gives back its reserve's and its account's slots, and takes the shared path.
    assert.equal((await attempt(owner, OWNER_PASSWORD, phone)).status, 429);
    assert.deepEqual([reserveOf(phone), accountOf(phone), cap()], [0, 1, 4]);
    assert.equal((await attempt(member, member.password, third)).status, 429);
    assert.deepEqual([reserveOf(third), accountOf(third), cap()], [0, 3, 4]);
  });
});

describe("a cookie that isn't a valid known browser of the body's account", () => {
  const db = emptyMemoryDb();
  const budget: Budget = {
    perMinute: 1_000,
    perHour: 1_000,
    perClientPerHour: 1_000,
    knownBrowserPerHour: 1_000,
    knownBrowserPerAccountPerHour: 1_000,
    knownBrowserTotalPerHour: 1_000,
  };
  let harness: RegistrationApi;
  let ownerURI: string;
  let ip = 0;
  const freshIp = () => {
    ip += 1;
    return `198.51.100.${ip}`;
  };

  before(async () => {
    harness = await startRegistrationApi(memoryAdapter(db), { signInBudget: budget });
    ({ totpURI: ownerURI } = await harness.setUpOwner());
  });
  after(() => harness.api.close());

  /** A browser's known-browser cookie, minted now by a full sign-in. */
  const mint = async () => {
    const { second } = await harness.signIn(OWNER_EMAIL, OWNER_PASSWORD, { path: TOTP, code: totpCode(ownerURI) }, { ip: freshIp() });
    return knownCookie(second);
  };

  for (const [label, shape] of [
    ["forged: a made-up signature", (good: string) => `${good.slice(0, good.lastIndexOf(".") + 1)}${encodeURIComponent(Buffer.alloc(32, 7).toString("base64"))}`],
    ["forged: the value changed after signing", (good: string) => good.replace(/\.([0-9]{13})\./, (_, digits) => `.${Number(digits) + 1}.`)],
    ["malformed: no signature", (good: string) => good.slice(0, good.lastIndexOf("."))],
    ["malformed: not a known-browser value", () => `${NAME}=x.${encodeURIComponent(Buffer.alloc(32).toString("base64"))}`],
    ["malformed: not percent-encoding", () => `${NAME}=%E0%A4%A`],
    ["sent twice", (good: string) => `${good}; ${good}`],
    ["under another name", (good: string) => good.replace(NAME, "better-auth.known-browser")],
  ] as const) {
    test(`${label}: no error and the same answer as no cookie, from the client's share and the shared budget`, async (t) => {
      t.mock.timers.enable({ apis: ["Date"], now: NOW });
      const cookie = shape(await mint());
      for (const password of [WRONG, OWNER_PASSWORD]) {
        const address = freshIp();
        const sent = await seen(await harness.post("/sign-in/email", { email: OWNER_EMAIL, password }, { cookie, ip: address }));
        const without = await seen(await harness.post("/sign-in/email", { email: OWNER_EMAIL, password }, { ip: freshIp() }));
        assert.deepEqual(password === WRONG ? sent : withoutCookieValues(sent), password === WRONG ? without : withoutCookieValues(without), label);
        assert.equal(count(db, `client|/sign-in/email|${address}|${HOUR_END}`), 1, label);
      }
      assert.deepEqual(keysLike(db, "known|"), [], label);
    });
  }

  test("expired: from its expiry on it is no cookie, a millisecond before it still is", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW });
    const cookie = await mint();
    const expiresAt = NOW + KNOWN_BROWSER_MAX_AGE_DAYS * DAY;
    assert.equal(partsOf(cookie)[2], String(expiresAt));
    t.mock.timers.setTime(expiresAt - 1);
    assert.equal((await harness.post("/sign-in/email", { email: OWNER_EMAIL, password: WRONG }, { cookie, ip: freshIp() })).status, 401);
    const reserveKeys = keysLike(db, "known|");
    assert.deepEqual(reserveKeys.map(([, n]) => n), [1, 1, 1]);
    t.mock.timers.setTime(expiresAt);
    const address = freshIp();
    const sent = await seen(await harness.post("/sign-in/email", { email: OWNER_EMAIL, password: WRONG }, { cookie, ip: address }));
    const without = await seen(await harness.post("/sign-in/email", { email: OWNER_EMAIL, password: WRONG }, { ip: freshIp() }));
    assert.deepEqual(sent, without);
    assert.equal(count(db, `client|/sign-in/email|${address}|${(Math.floor(expiresAt / HOUR) + 1) * HOUR}`), 1);
    assert.deepEqual(keysLike(db, "known|"), reserveKeys);
  });

  test("minted at epoch 1, it is no cookie once KNOWN_BROWSER_EPOCH is 2; a code check there mints one of epoch 2, on a new device, which epoch 1 doesn't take and a sign-in at epoch 2 keeps", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW + HOUR });
    const cookie = await mint();
    assert.equal(partsOf(cookie)[3], "1");
    const env = { ...authEnv(), BETTER_AUTH_SECRET: harness.config.secret, KNOWN_BROWSER_EPOCH: "2" };
    const later = await startRegistrationApi(memoryAdapter(db), { env, signInBudget: budget });
    const hourEnd = HOUR_END + HOUR;
    try {
      const known = keysLike(db, "known|");
      const address = freshIp();
      const sent = await seen(await later.post("/sign-in/email", { email: OWNER_EMAIL, password: WRONG }, { cookie, ip: address }));
      const without = await seen(await later.post("/sign-in/email", { email: OWNER_EMAIL, password: WRONG }, { ip: freshIp() }));
      assert.deepEqual(sent, without);
      assert.equal(count(db, `client|/sign-in/email|${address}|${hourEnd}`), 1);
      assert.deepEqual(keysLike(db, "known|"), known);
      const first = await later.post("/sign-in/email", { email: OWNER_EMAIL, password: OWNER_PASSWORD }, { cookie, ip: freshIp() });
      const second = await later.post(TOTP, { code: totpCode(ownerURI) }, { cookie: [cookieHeader(cookiesOf(first)), cookie].join("; "), ip: freshIp() });
      assert.equal(second.status, 200);
      const renewed = knownCookie(second);
      assert.equal(partsOf(renewed)[3], "2");
      assert.equal(partsOf(renewed)[0], accountTag({ secret: harness.config.secret, epoch: 2 }, OWNER_EMAIL));
      assert.notEqual(partsOf(renewed)[0], partsOf(cookie)[0]);
      assert.notEqual(deviceOf(renewed), deviceOf(cookie));
      assert.equal((await later.post("/sign-in/email", { email: OWNER_EMAIL, password: WRONG }, { cookie: renewed, ip: freshIp() })).status, 401);
      assert.equal(count(db, `known|/sign-in/email|${pairOf(renewed)}|${hourEnd}`), 1);
      // Back at epoch 1, the cookie of epoch 2 is no cookie either.
      const back = freshIp();
      assert.equal((await harness.post("/sign-in/email", { email: OWNER_EMAIL, password: WRONG }, { cookie: renewed, ip: back })).status, 401);
      assert.equal(count(db, `client|/sign-in/email|${back}|${hourEnd}`), 1);
      assert.equal(count(db, `known|/sign-in/email|${pairOf(renewed)}|${hourEnd}`), 1);
      // At epoch 2, a sign-in that sends it keeps its device.
      const kept = knownCookie(await fullSignIn(later, { email: OWNER_EMAIL, password: OWNER_PASSWORD, totpURI: ownerURI }, renewed, { ip: freshIp() }));
      assert.deepEqual([deviceOf(kept), partsOf(kept)[3]], [deviceOf(renewed), "2"]);
    } finally {
      await later.api.close();
    }
  });

  test("signed with another secret, as after the secret changed, is no cookie", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW });
    const cookie = await mint();
    const other = await startRegistrationApi(memoryAdapter(db), { signInBudget: budget });
    try {
      const address = freshIp();
      const sent = await seen(await other.post("/sign-in/email", { email: OWNER_EMAIL, password: WRONG }, { cookie, ip: address }));
      const without = await seen(await other.post("/sign-in/email", { email: OWNER_EMAIL, password: WRONG }, { ip: freshIp() }));
      assert.deepEqual(sent, without);
      assert.equal(count(db, `client|/sign-in/email|${address}|${HOUR_END}`), 1);
    } finally {
      await other.api.close();
    }
  });
});

describe("the known-browser cookie", () => {
  const db = emptyMemoryDb();
  // The app's own reserve, and room enough in the rest.
  const roomy: Budget = { ...SIGN_IN_BUDGET, perMinute: 1_000, perHour: 1_000, perClientPerHour: 1_000 };
  let harness: RegistrationApi;
  let owner: Awaited<ReturnType<RegistrationApi["setUpOwner"]>>;

  before(async () => {
    harness = await startRegistrationApi(memoryAdapter(db), { signInBudget: roomy });
    owner = await harness.setUpOwner();
  });
  after(() => harness.api.close());

  test("is set on every code check that makes a session, again each time with a later expiry, and carries no token", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW });
    const totp = await harness.signIn(OWNER_EMAIL, OWNER_PASSWORD, { path: TOTP, code: totpCode(owner.totpURI) });
    const line = knownLine(totp.second) ?? "";
    // The tag, the device, the expiry, the epoch, then the signature.
    assert.match(line, new RegExp(`^${NAME}=[A-Za-z0-9_-]{43}\\.[A-Za-z0-9_-]{22}\\.${NOW + 30 * DAY}\\.1\\.[A-Za-z0-9%]{44,}; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax$`));
    const value = decodeURIComponent(line.split(";")[0].slice(NAME.length + 1));
    assert.equal(value.split(".")[0], accountTag({ secret: harness.config.secret, epoch: 1 }, OWNER_EMAIL));
    assert.equal(Buffer.from(deviceOf(line), "base64url").length, 16);
    const token = decodeURIComponent(totp.cookies.get("better-auth.session_token") ?? "").split(".")[0];
    assert.ok(token.length > 0 && !value.includes(token));
    for (const row of db.session as unknown as Row[]) assert.ok(!value.includes(String(row.token)));
    t.mock.timers.tick(HOUR);
    const backup = await harness.signIn(OWNER_EMAIL, OWNER_PASSWORD, { path: BACKUP, code: owner.backupCodes[0] ?? "" });
    assert.equal(backup.second.status, 200);
    assert.match(knownLine(backup.second) ?? "", new RegExp(`^${NAME}=[A-Za-z0-9_-]{43}\\.[A-Za-z0-9_-]{22}\\.${NOW + HOUR + 30 * DAY}\\.1\\.`));
  });

  test("is never set on a pending, refused or signed-out answer, and neither sign-out nor a refusal expires it", async () => {
    const { second, cookie } = await harness.signIn(OWNER_EMAIL, OWNER_PASSWORD, { path: TOTP, code: totpCode(owner.totpURI) });
    const known = knownCookie(second);
    const mentions = (response: Response) => response.headers.getSetCookie().filter((line) => line.includes("known_browser"));
    const answers: [string, Response][] = [];
    const pending = await harness.post("/sign-in/email", { email: OWNER_EMAIL, password: OWNER_PASSWORD }, { cookie: known });
    answers.push(["the password step", pending]);
    const pendingCookie = [cookieHeader(cookiesOf(pending)), known].join("; ");
    answers.push(["a wrong code", await harness.post(TOTP, { code: wrongCode(owner.totpURI) }, { cookie: pendingCookie })]);
    answers.push(["a wrong password", await harness.post("/sign-in/email", { email: OWNER_EMAIL, password: WRONG }, { cookie: known })]);
    answers.push(["a right code with a live session", await harness.post(TOTP, { code: totpCode(owner.totpURI) }, { cookie })]);
    answers.push(["get-session", await fetch(`${harness.api.baseUrl}/api/auth/get-session`, { headers: { cookie, "x-forwarded-for": "198.51.100.200" } })]);
    // A right code for an account no longer allowed.
    const member = await harness.register("changed@example.com");
    const memberPending = cookieHeader(cookiesOf(await harness.post("/sign-in/email", { email: member.email, password: member.password })));
    const row = (db.user as unknown as Row[]).find((user) => user.email === member.email);
    assert.ok(row);
    row.role = "admin";
    const refused = await harness.post(TOTP, { code: totpCode(member.totpURI) }, { cookie: [memberPending, known].join("; ") });
    assert.equal(refused.status, 403);
    answers.push(["a right code refused", refused]);
    answers.push(["a refused registration step", await harness.post("/register/check", { token: "A".repeat(32) }, { cookie: known })]);
    // Registration makes no session here, so its finish sets no known browser either.
    const { token } = await harness.invite("new-member@example.com");
    const setupURI = await harness.startSetup(token);
    const registered = await harness.finish(token, "a new member's long passphrase", totpCode(setupURI), { cookie: known });
    assert.equal(registered.status, 200);
    answers.push(["a registration's finish", registered]);
    const signOut = await harness.post("/sign-out", {}, { cookie });
    assert.equal(signOut.status, 200);
    answers.push(["sign-out", signOut]);
    for (const [label, response] of answers) assert.deepEqual(mentions(response), [], label);
    // With no session cookie, as once the session's 24 hours are over, sign-out writes no Set-Cookie at all.
    const knownOnly = await harness.post("/sign-out", {}, { cookie: known });
    assert.equal(knownOnly.status, 200);
    assert.deepEqual(knownOnly.headers.getSetCookie(), []);
    assert.equal((await harness.me(cookie)).status, 401);
    // Signed out, the browser is still known: its next try is from the reserve.
    const reserve = () => limits(db).find((item) => item.key.startsWith(`known|/sign-in/email|${pairOf(known)}|`))?.count ?? 0;
    const before = reserve();
    assert.equal((await harness.post("/sign-in/email", { email: OWNER_EMAIL, password: OWNER_PASSWORD }, { cookie: known })).status, 200);
    assert.equal(reserve(), before + 1);
  });

  /** A full sign-in from a browser that sends `known`: the known-browser cookie its code check sets. */
  const signInSending = async (known: string | undefined, account: Account = { email: OWNER_EMAIL, password: OWNER_PASSWORD, totpURI: owner.totpURI }) =>
    knownCookie(await fullSignIn(harness, account, known));

  test("a sign-in that sends a valid cookie of its own account keeps that cookie's device, with a later expiry, and so its reserve", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW + 3 * HOUR });
    const known = await signInSending(undefined);
    t.mock.timers.tick(HOUR);
    const again = await signInSending(known);
    assert.equal(deviceOf(again), deviceOf(known));
    assert.equal(partsOf(again)[2], String(Date.now() + 30 * DAY));
    assert.notEqual(again, known);
    // A second browser's sign-in keeps its own device too.
    const phone = await signInSending(undefined);
    assert.notEqual(deviceOf(phone), deviceOf(known));
    assert.equal(deviceOf(await signInSending(phone)), deviceOf(phone));
    // The second sign-in's password step and a try with each cookie: one reserve.
    const hourEnd = (Math.floor(Date.now() / HOUR) + 1) * HOUR;
    for (const cookie of [known, again]) {
      assert.equal((await harness.post("/sign-in/email", { email: OWNER_EMAIL, password: WRONG }, { cookie })).status, 401);
    }
    assert.equal(count(db, `known|/sign-in/email|${pairOf(known)}|${hourEnd}`), 3);
  });

  test("a sign-in gets a new device with no cookie, another account's, an expired one, a forged one, or one sent twice", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW + 5 * HOUR });
    const known = await signInSending(undefined);
    assert.notEqual(deviceOf(await signInSending(undefined)), deviceOf(known));
    const member = await harness.register("new-device@example.com");
    const memberKnown = await signInSending(known, member);
    assert.equal(partsOf(memberKnown)[0], accountTag({ secret: harness.config.secret, epoch: 1 }, member.email));
    assert.notEqual(deviceOf(memberKnown), deviceOf(known));
    // The member's cookie doesn't keep its device for the owner either.
    assert.notEqual(deviceOf(await signInSending(memberKnown)), deviceOf(memberKnown));
    const forged = known.replace(/\.([0-9]{13})\./, (_, digits) => `.${Number(digits) + 1}.`);
    assert.notEqual(deviceOf(await signInSending(forged)), deviceOf(known));
    assert.notEqual(deviceOf(await signInSending(`${known}; ${known}`)), deviceOf(known));
    t.mock.timers.setTime(Number(partsOf(known)[2]));
    assert.notEqual(deviceOf(await signInSending(known)), deviceOf(known));
  });

  test("is Secure under the __Secure- name on https, with no Domain, and read back under that name, by a try and by a sign-in that keeps its device", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW });
    const site = "https://owner.example";
    const env = { ...authEnv(), BETTER_AUTH_URL: site };
    const httpsDb = emptyMemoryDb();
    const https = await startRegistrationApi(memoryAdapter(httpsDb), { env, signInBudget: roomy });
    try {
      const { totpURI } = await https.setUpOwner();
      const { second } = await https.signIn(OWNER_EMAIL, OWNER_PASSWORD, { path: TOTP, code: totpCode(totpURI) }, { origin: site });
      assert.equal(second.status, 200);
      const line = knownLine(second, SECURE_NAME) ?? "";
      assert.match(line, /; Max-Age=2592000; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
      assert.equal((await https.post("/sign-in/email", { email: OWNER_EMAIL, password: WRONG }, { origin: site, cookie: line.split(";")[0] })).status, 401);
      // The browser's reserve, its account's share and the cap, one try each.
      assert.deepEqual(keysLike(httpsDb, "known|").map(([, n]) => n), [1, 1, 1]);
      t.mock.timers.tick(HOUR);
      const again = knownCookie(await fullSignIn(https, { email: OWNER_EMAIL, password: OWNER_PASSWORD, totpURI }, line.split(";")[0], { origin: site }), SECURE_NAME);
      assert.deepEqual([deviceOf(again), partsOf(again)[2]], [deviceOf(line), String(NOW + HOUR + 30 * DAY)]);
    } finally {
      await https.api.close();
    }
  });

  test("is read with the secret it is signed with, which is BETTER_AUTH_SECRETS' first when that is set, by a try and by a sign-in that keeps its device", async (t) => {
    const before = process.env.BETTER_AUTH_SECRETS;
    process.env.BETTER_AUTH_SECRETS = "2:a listed secret that is not BETTER_AUTH_SECRET at all";
    t.after(() => {
      if (before === undefined) delete process.env.BETTER_AUTH_SECRETS;
      else process.env.BETTER_AUTH_SECRETS = before;
    });
    const listedDb = emptyMemoryDb();
    const listed = await startRegistrationApi(memoryAdapter(listedDb), { signInBudget: roomy });
    try {
      const { totpURI } = await listed.setUpOwner();
      const { second } = await listed.signIn(OWNER_EMAIL, OWNER_PASSWORD, { path: TOTP, code: totpCode(totpURI) });
      assert.equal((await listed.post("/sign-in/email", { email: OWNER_EMAIL, password: WRONG }, { cookie: knownCookie(second) })).status, 401);
      // The browser's reserve, its account's share and the cap, one try each.
      assert.deepEqual(keysLike(listedDb, "known|").map(([, n]) => n), [1, 1, 1]);
      // A sign-in that sends it keeps its device: the after hook reads it with that secret too.
      const again = knownCookie(await fullSignIn(listed, { email: OWNER_EMAIL, password: OWNER_PASSWORD, totpURI }, knownCookie(second)));
      assert.equal(deviceOf(again), deviceOf(knownCookie(second)));
    } finally {
      await listed.api.close();
    }
  });
});

test("the app's own reserve is 10 tries an hour per account and device, its account's share 20 across the account's devices and its cap 40 across them all, the hour's perHour, in the contract's keys; past any, the shared budget, then the per-IP limit", async (t) => {
  const db = emptyMemoryDb();
  const env = authEnv();
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const secret = env.BETTER_AUTH_SECRET ?? "";
  const keys = { secret, epoch: 1 };
  const deviceId = "uaPtIYIJneaEOqTZFKMA8A";
  const reserve = `known|/sign-in/email|${accountTag(keys, OWNER_EMAIL)}:${deviceId}|${HOUR_END}`;
  const account = `known|/sign-in/email|${accountTag(keys, OWNER_EMAIL)}|${HOUR_END}`;
  const cap = `known|/sign-in/email|all|${HOUR_END}`;
  const global = `global|/sign-in/email|hour|${HOUR_END}`;
  const rows = db.rateLimit as unknown as { id: string; key: string; count: number; lastRequest: number }[];
  rows.push(
    { id: "hour", key: global, count: 40, lastRequest: HOUR_END },
    { id: "reserve", key: reserve, count: 9, lastRequest: HOUR_END },
    { id: "account", key: account, count: 18, lastRequest: HOUR_END },
    { id: "cap", key: cap, count: 37, lastRequest: HOUR_END },
  );
  const settings = parseAuthConfig(env);
  assert.ok("config" in settings);
  await createOwner(createAuth(settings.config, memoryAdapter(db), "script"), OWNER_EMAIL, OWNER_PASSWORD);
  const api = await startApiServer(createApp({ env, authDatabase: memoryAdapter(db) }));
  try {
    // A cookie as a code check would set it: the value signed the way better-call signs cookies.
    const value = knownBrowserValue(keys, OWNER_EMAIL, deviceId, NOW);
    const cookie = `${NAME}=${encodeURIComponent(`${value}.${createHmac("sha256", secret).update(value).digest("base64")}`)}`;
    const send = (ip: string, withCookie: boolean) =>
      fetch(`${api.baseUrl}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": ip, ...(withCookie ? { cookie } : {}) },
        body: JSON.stringify({ email: OWNER_EMAIL, password: WRONG }),
      });
    const counts = () => [count(db, reserve), count(db, account), count(db, cap)];
    const retryAfter = String(Math.ceil((HOUR_END - NOW) / 1000));
    assert.equal((await send("198.51.100.20", false)).status, 429);
    assert.equal((await send("198.51.100.21", true)).status, 401);
    assert.deepEqual(counts(), [10, 19, 38]);
    // The reserve is used up: the try is one without the cookie, and the global hour is full.
    const pastReserve = await send("198.51.100.22", true);
    assert.deepEqual([pastReserve.status, pastReserve.headers.get("x-retry-after")], [429, retryAfter]);
    assert.deepEqual([...counts(), count(db, `client|/sign-in/email|198.51.100.22|${HOUR_END}`)], [10, 19, 38, 1]);
    const own = rows.find((row) => row.key === reserve);
    const share = rows.find((row) => row.key === account);
    assert.ok(own && share);
    own.count = 0;
    assert.equal((await send("198.51.100.23", true)).status, 401);
    assert.deepEqual(counts(), [1, 20, 39]);
    // The account's share is used up: the reserve's slot goes back, and the try takes the shared budget.
    const pastShare = await send("198.51.100.24", true);
    assert.deepEqual([pastShare.status, pastShare.headers.get("x-retry-after")], [429, retryAfter]);
    assert.deepEqual([...counts(), count(db, `client|/sign-in/email|198.51.100.24|${HOUR_END}`)], [1, 20, 39, 1]);
    share.count = 0;
    assert.equal((await send("198.51.100.25", true)).status, 401);
    assert.deepEqual(counts(), [2, 1, 40]);
    // The cap is used up: the account's and the reserve's slots go back, and the try takes the shared budget.
    const pastCap = await send("198.51.100.26", true);
    assert.deepEqual([pastCap.status, pastCap.headers.get("x-retry-after")], [429, retryAfter]);
    assert.deepEqual([...counts(), count(db, global)], [2, 1, 40, 40]);
    rows.splice(rows.findIndex((row) => row.key === global), 1);
    // With room in the hour, from one address, past the cap, the account's share and the reserve: the shared path, then the per-IP limit.
    for (const [address, reserveCount, shareCount] of [
      ["198.51.100.27", 2, 1],
      ["198.51.100.28", 2, 20],
      ["198.51.100.29", 10, 1],
    ] as const) {
      own.count = reserveCount;
      share.count = shareCount;
      const answers: Response[] = [];
      for (let request = 0; request < 4; request += 1) answers.push(await send(address, true));
      assert.deepEqual(answers.map((answer) => answer.status), [401, 401, 401, 429], address);
      assert.equal(answers[3].headers.get("x-retry-after"), "10", address);
      assert.deepEqual(
        [...counts(), count(db, `client|/sign-in/email|${address}|${HOUR_END}`), count(db, `${address}|/sign-in/email`)],
        [reserveCount, shareCount, 40, 4, 3],
        address,
      );
    }
  } finally {
    await api.close();
  }
});

test("KNOWN_BROWSER_EPOCH: unset or empty is 1, a whole number from 1 to 999999999 is the epoch, and any other value keeps sign-in off", async (t) => {
  const epochOf = (value?: string) => {
    const env = authEnv();
    if (value !== undefined) env.KNOWN_BROWSER_EPOCH = value;
    const parsed = parseAuthConfig(env);
    return "config" in parsed ? parsed.config.knownBrowserEpoch : parsed;
  };
  assert.equal(epochOf(), 1);
  assert.equal(epochOf(""), 1);
  for (const [text, epoch] of [
    ["1", 1],
    ["2", 2],
    ["999999999", 999_999_999],
  ] as const) {
    assert.equal(epochOf(text), epoch, text);
  }
  for (const text of ["0", "01", "1000000000", "2.0", "1e1", "-1", "+1", " 2", "2 ", "0x2", "two"]) {
    assert.deepEqual(epochOf(text), { error: "KNOWN_BROWSER_EPOCH must be a whole number from 1 to 999999999, in digits only, with no leading zero or spaces." }, text);
  }
  const errors = t.mock.method(console, "error", () => {});
  const api = await startApiServer(createApp({ env: { ...authEnv(), KNOWN_BROWSER_EPOCH: "2.0" }, authDatabase: memoryAdapter(emptyMemoryDb()) }));
  try {
    assert.equal((await fetch(`${api.baseUrl}/api/auth/get-session`)).status, 503);
    assert.deepEqual(errors.mock.calls.map((call) => call.arguments), [["Sign-in is not configured.", "KNOWN_BROWSER_EPOCH must be a whole number from 1 to 999999999, in digits only, with no leading zero or spaces."]]);
  } finally {
    await api.close();
  }
});
