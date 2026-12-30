import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, describe, test } from "node:test";
import { memoryAdapter } from "better-auth/adapters/memory";
import { HTTP_AUTH_ROUTES } from "../../server/betterAuth.js";
import { REGISTER_CHECK_PATH, REGISTER_FINISH_PATH, REGISTER_START_PATH, SIGN_IN_REFUSALS } from "../../server/registrationContract.js";
import { createOwner } from "../../scripts/ownerSetup.js";
import { cookieHeader, cookiesOf, emptyMemoryDb, OWNER_EMAIL, OWNER_PASSWORD, startAuthApi, totpCode } from "../helpers/authHarness.js";
import { freshDatabase, skipPostgres } from "../helpers/postgresHarness.js";
import { interceptedMemory, MEMBER_EMAIL, MEMBER_PASSWORD, type RegistrationApi, startRegistrationApi, wrongCode } from "./registrationHarness.js";

type Row = Record<string, unknown>;
const TOTP = "/two-factor/verify-totp";
const BACKUP = "/two-factor/verify-backup-code";
/** The contract's first-factor-refused set, by Better Auth's names on http. */
const ENDED = ["better-auth.dont_remember", "better-auth.session_data", "better-auth.session_token"];

/** The cookies an answer expires, in name order; null if it sets any cookie to a value. */
function expiredOnly(response: Response) {
  const lines = response.headers.getSetCookie();
  if (lines.some((line) => !/^[^=;]+=;/.test(line) || !/; Max-Age=0(;|$)/.test(line))) {
    return null;
  }
  return lines.map((line) => line.split("=")[0]).sort();
}

const refusal = (message: string) => ({ code: "FORBIDDEN", message });

/** A user with a password and no TOTP, written as Better Auth writes one; `role` undefined leaves it out. */
async function passwordOnlyUser(api: RegistrationApi, email: string, role: unknown) {
  const { internalAdapter, password } = api.context;
  const user = await internalAdapter.createUser(
    { email, name: "Someone", emailVerified: false, ...(role === undefined ? {} : { role }) },
    { method: "email-password" },
  );
  await internalAdapter.linkAccount({ userId: user.id, providerId: "credential", accountId: user.id, password: await password.hash(MEMBER_PASSWORD) });
}

test("the refusals are the contract's cases: 403 FORBIDDEN with errors.json's message", async () => {
  const errors = JSON.parse(await readFile(new URL("../../contract/errors.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(SIGN_IN_REFUSALS).sort(), ["NOT_ALLOWED", "TOTP_SETUP_UNAVAILABLE"]);
  for (const [name, message] of Object.entries(SIGN_IN_REFUSALS)) {
    assert.deepEqual(errors.cases[name], { code: "FORBIDDEN", status: 403, message }, name);
  }
});

test("docs/sign-in.md quotes each refusal's message, names its log code, and gives owner:create as the fix for no TOTP", async () => {
  const docs = await readFile(new URL("../../docs/sign-in.md", import.meta.url), "utf8");
  for (const [name, message] of Object.entries(SIGN_IN_REFUSALS)) {
    assert.ok(docs.includes(`"${message}"`), message);
    assert.ok(docs.includes(`\`${name}\``), name);
  }
  assert.match(docs, /\n- "This account needs an authenticator app\. Ask the site owner to set one up\." [^\n]*Run `npm run owner:create`\./);
});

describe("a right password or code for an account that can't use it", () => {
  const db = emptyMemoryDb();
  const sent: string[] = [];
  let harness: RegistrationApi;
  let ownerURI: string;
  const lastRow = () => {
    const row = (db.authEvent as unknown as Row[]).at(-1) ?? {};
    return [row.path, row.status, row.code ?? null, row.account ?? null, row.bucket ? "counted" : "own"];
  };
  const userOf = (email: string) => {
    const row = (db.user as unknown as Row[]).find((user) => user.email === email);
    assert.ok(row, email);
    return row;
  };

  before(async () => {
    harness = await startRegistrationApi(memoryAdapter(db), { sendAlert: async (subject) => void sent.push(subject) });
    ({ totpURI: ownerURI } = await harness.setUpOwner());
  });
  after(() => harness.api.close());

  for (const [rememberMe, twoFactorEnabled] of [
    [undefined, false],
    [false, false],
    [undefined, null],
  ] as const) {
    test(`no TOTP: 403 TOTP_SETUP_UNAVAILABLE, the new session's row deleted and its cookies expired (rememberMe: ${rememberMe ?? "unset"}, twoFactorEnabled: ${twoFactorEnabled})`, async () => {
      const email = `no-totp-${rememberMe ?? "unset"}-${twoFactorEnabled}@example.com`;
      await passwordOnlyUser(harness, email, "member");
      userOf(email).twoFactorEnabled = twoFactorEnabled;
      const sessions = db.session.length;
      sent.length = 0;
      const answer = await harness.post("/sign-in/email", { email, password: MEMBER_PASSWORD, rememberMe });
      assert.equal(answer.status, 403);
      assert.deepEqual(await answer.json(), refusal(SIGN_IN_REFUSALS.TOTP_SETUP_UNAVAILABLE));
      assert.deepEqual(expiredOnly(answer), ENDED);
      assert.equal(db.session.length, sessions);
      assert.deepEqual(lastRow(), ["/sign-in/email", 403, "TOTP_SETUP_UNAVAILABLE", null, "own"]);
      assert.deepEqual(sent, []);
    });
  }

  test("the owner without TOTP: the same answer, and the log row says owner", async () => {
    const owner = userOf(OWNER_EMAIL);
    owner.twoFactorEnabled = false;
    try {
      const answer = await harness.post("/sign-in/email", { email: OWNER_EMAIL, password: OWNER_PASSWORD });
      assert.deepEqual([answer.status, await answer.json()], [403, refusal(SIGN_IN_REFUSALS.TOTP_SETUP_UNAVAILABLE)]);
      assert.deepEqual(expiredOnly(answer), ENDED);
      assert.deepEqual(lastRow(), ["/sign-in/email", 403, "TOTP_SETUP_UNAVAILABLE", "owner", "own"]);
    } finally {
      owner.twoFactorEnabled = true;
    }
  });

  test("an account the account check calls not allowed: 403 NOT_ALLOWED after its password, with TOTP or without, and no code step", async () => {
    const member = await harness.register("not-allowed@example.com");
    const row = userOf(member.email);
    row.role = "admin";
    await passwordOnlyUser(harness, "no-role@example.com", undefined);
    const [sessions, steps] = [db.session.length, db.verification.length];
    for (const [email, password] of [
      [member.email, member.password],
      ["no-role@example.com", MEMBER_PASSWORD],
    ]) {
      const answer = await harness.post("/sign-in/email", { email, password });
      assert.equal(answer.status, 403, email);
      assert.deepEqual(await answer.json(), refusal(SIGN_IN_REFUSALS.NOT_ALLOWED), email);
      assert.deepEqual(expiredOnly(answer), ENDED, email);
      assert.deepEqual(lastRow(), ["/sign-in/email", 403, "NOT_ALLOWED", null, "own"], email);
    }
    assert.deepEqual([db.session.length, db.verification.length], [sessions, steps]);
  });

  for (const path of [TOTP, BACKUP]) {
    test(`a right code for an account no longer allowed (${path}): 400 with disableSession, then 403 NOT_ALLOWED, its new session deleted, its own log row`, async () => {
      const member = await harness.register(`changed${path.replaceAll("/", "-")}@example.com`);
      const pending = cookieHeader(cookiesOf(await harness.post("/sign-in/email", { email: member.email, password: member.password })));
      userOf(member.email).role = "admin";
      const sessions = db.session.length;
      sent.length = 0;
      const code = path === TOTP ? totpCode(member.totpURI) : (member.backupCodes[0] ?? "");
      const unsessioned = await harness.post(path, { code, disableSession: true }, { cookie: pending });
      assert.deepEqual([unsessioned.status, unsessioned.headers.getSetCookie()], [400, []]);
      const answer = await harness.post(path, { code }, { cookie: pending });
      assert.equal(answer.status, 403);
      assert.deepEqual(await answer.json(), refusal(SIGN_IN_REFUSALS.NOT_ALLOWED));
      assert.deepEqual(expiredOnly(answer), [...ENDED, "better-auth.two_factor"].sort());
      assert.equal(db.session.length, sessions);
      assert.deepEqual(lastRow(), [path, 403, "NOT_ALLOWED", null, "own"]);
      assert.deepEqual(sent, []);
    });
  }

  test("a fully verified sign-in is otherwise unchanged: 200, a session cookie for a live row, and Better Auth's body less its token", async () => {
    const member = await harness.register("verified@example.com");
    for (const [email, password, path, code] of [
      [OWNER_EMAIL, OWNER_PASSWORD, TOTP, totpCode(ownerURI)],
      [member.email, member.password, BACKUP, member.backupCodes[0] ?? ""],
    ]) {
      const { first, second, cookies } = await harness.signIn(email, password, { path, code });
      assert.deepEqual([first.status, await first.json()], [200, { twoFactorRedirect: true, twoFactorMethods: ["totp"] }], path);
      assert.equal(second.status, 200, path);
      const body = await second.json();
      assert.deepEqual([Object.keys(body), body.user.email], [["user"], email], path);
      const value = cookies.get("better-auth.session_token") ?? "";
      assert.match(second.headers.getSetCookie().find((line) => line.startsWith("better-auth.session_token=")) ?? "", /; Max-Age=86400;/, path);
      const token = decodeURIComponent(value).split(".")[0];
      assert.ok((db.session as unknown as Row[]).some((row) => row.token === token), path);
      assert.equal((await harness.me(cookieHeader(cookies))).status, 200, path);
    }
  });
});

test("a refusal whose session delete fails answers 500, still with no token and no session cookie", async (t) => {
  t.mock.method(console, "error", () => {});
  const db = emptyMemoryDb();
  let failing = false;
  const database = interceptedMemory(db, (method, input, call) =>
    failing && method === "delete" && input.model === "session" ? Promise.reject(new Error("Connection lost.")) : call(),
  );
  const harness = await startAuthApi(database);
  try {
    await createOwner(harness.scriptAuth, OWNER_EMAIL, OWNER_PASSWORD);
    failing = true;
    const answer = await harness.post("/sign-in/email", { email: OWNER_EMAIL, password: OWNER_PASSWORD });
    assert.equal(answer.status, 500);
    const [row] = db.session as unknown as Row[];
    assert.ok(row);
    assert.ok(!(await answer.text()).includes(String(row.token)));
    assert.ok(!answer.headers.getSetCookie().some((line) => line.startsWith("better-auth.session_token=") && !/^[^=]+=;/.test(line)));
  } finally {
    await harness.api.close();
  }
});

test("the owner scripts still sign in with the password alone to set TOTP up, on the database the API refuses it on", async () => {
  const db = emptyMemoryDb();
  const harness = await startAuthApi(memoryAdapter(db));
  try {
    await createOwner(harness.scriptAuth, OWNER_EMAIL, OWNER_PASSWORD);
    const made = await harness.scriptAuth.api.signInEmail({ body: { email: OWNER_EMAIL, password: OWNER_PASSWORD }, returnHeaders: true });
    assert.equal(typeof made.response.token, "string");
    assert.ok(cookiesOf(made.headers).has("better-auth.session_token"));
    assert.equal(db.session.length, 1);
    assert.equal((await harness.post("/sign-in/email", { email: OWNER_EMAIL, password: OWNER_PASSWORD })).status, 403);
    assert.equal(db.session.length, 1);
    const { totpURI } = await harness.enrollOwner();
    assert.equal((await harness.signIn({ path: TOTP, code: totpCode(totpURI) })).second.status, 200);
  } finally {
    await harness.api.close();
  }
});

describe("no answer of a routed path carries a token", () => {
  const db = emptyMemoryDb();
  /** Every session token the database was given. */
  const tokens = new Set<string>();
  type Kept = { path: string; method: string; note: string; status: number; body: string; setCookies: string[] };
  const answers: Kept[] = [];
  let harness: RegistrationApi;

  const send = async (method: string, path: string, note: string, { cookie = "", body, origin }: { cookie?: string; body?: unknown; origin?: string } = {}) => {
    const response = await fetch(`${harness.api.baseUrl}/api/auth${path}`, {
      method,
      headers: {
        "x-forwarded-for": `198.51.100.${answers.length % 250}`,
        origin: origin ?? harness.config.baseURL,
        ...(cookie ? { cookie } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const kept = { path, method, note, status: response.status, body: await response.text(), setCookies: response.headers.getSetCookie() };
    answers.push(kept);
    return { ...kept, cookie: cookieHeader(cookiesOf(response.headers)) };
  };
  const post = (path: string, note: string, body: unknown, cookie?: string) => send("POST", path, note, { body, cookie });

  before(async () => {
    const database = interceptedMemory(db, async (method, input, call) => {
      const made = (await call()) as Row | null;
      if (method === "create" && input.model === "session" && typeof made?.token === "string") {
        tokens.add(made.token);
      }
      return made;
    });
    harness = await startRegistrationApi(database);
  });
  after(() => harness.api.close());

  test("on every route, for its successes and refusals, with and without a live session, and on every other method", async () => {
    const { totpURI, backupCodes } = await harness.setUpOwner();
    const signIn = (note: string, email: string, password: string) => post("/sign-in/email", note, { email, password });
    const codeStep = async (path: string, note: string, code: string) =>
      post(path, note, { code }, (await signIn("for a code step", OWNER_EMAIL, OWNER_PASSWORD)).cookie);

    // Registration, with its refusals.
    const { token } = await harness.invite(MEMBER_EMAIL);
    await post(REGISTER_CHECK_PATH, "unknown invite", { token: "A".repeat(32) });
    await post(REGISTER_CHECK_PATH, "malformed", { token: "short" });
    await post(REGISTER_CHECK_PATH, "open invite", { token });
    await post(REGISTER_START_PATH, "unknown invite", { token: "A".repeat(32) });
    await post(REGISTER_FINISH_PATH, "before the start", { token, password: MEMBER_PASSWORD, code: "123456" });
    const memberURI = JSON.parse((await post(REGISTER_START_PATH, "open invite", { token })).body).totpURI;
    await post(REGISTER_FINISH_PATH, "wrong code", { token, password: MEMBER_PASSWORD, code: wrongCode(memberURI) });
    await post(REGISTER_FINISH_PATH, "short password", { token, password: "short", code: totpCode(memberURI) });
    await post(REGISTER_FINISH_PATH, "right code", { token, password: MEMBER_PASSWORD, code: totpCode(memberURI) });
    await post(REGISTER_FINISH_PATH, "used invite", { token, password: MEMBER_PASSWORD, code: totpCode(memberURI) });

    // The password step and both code checks.
    await signIn("wrong password", OWNER_EMAIL, "not the password");
    await signIn("malformed", "not an email", OWNER_PASSWORD);
    await codeStep(TOTP, "wrong code", wrongCode(totpURI));
    await codeStep(BACKUP, "wrong code", "wrong-codes");
    await post(TOTP, "no cookie", { code: totpCode(totpURI) });
    await codeStep(BACKUP, "right code", backupCodes[0] ?? "");
    const live = await codeStep(TOTP, "right code", totpCode(totpURI));
    assert.equal(live.status, 200);

    // A live session: Better Auth's code checks answer its token, and get-session holds it.
    await send("GET", "/get-session", "live session", { cookie: live.cookie });
    await post(TOTP, "live session", { code: totpCode(totpURI) }, live.cookie);
    await post(BACKUP, "live session", { code: backupCodes[1] ?? "" }, live.cookie);
    await post(BACKUP, "live session, disableSession", { code: backupCodes[2] ?? "", disableSession: true }, live.cookie);
    await post("/sign-in/email", "live session", { email: OWNER_EMAIL, password: OWNER_PASSWORD }, live.cookie);
    await post(REGISTER_CHECK_PATH, "live session", { token }, live.cookie);
    await send("POST", "/sign-out", "another site", { cookie: live.cookie, body: {}, origin: "https://www.example.com" });
    for (const [path, method] of HTTP_AUTH_ROUTES) {
      for (const other of ["GET", "POST", "PUT", "PATCH", "DELETE"].filter((name) => name !== method)) {
        await send(other, path, "another method", { cookie: live.cookie, body: other === "GET" ? undefined : {} });
      }
    }

    // A right password or code, refused.
    const member = (db.user as unknown as Row[]).find((row) => row.email === MEMBER_EMAIL);
    assert.ok(member);
    const pending = await signIn("for a code step", MEMBER_EMAIL, MEMBER_PASSWORD);
    member.role = "admin";
    await post(TOTP, "not allowed", { code: totpCode(memberURI) }, pending.cookie);
    await signIn("not allowed", MEMBER_EMAIL, MEMBER_PASSWORD);
    Object.assign(member, { role: "member", twoFactorEnabled: false });
    await signIn("no TOTP", MEMBER_EMAIL, MEMBER_PASSWORD);

    await post("/sign-out", "live session", {}, live.cookie);
    await send("GET", "/get-session", "signed out", { cookie: live.cookie });

    // Each route answered both ways: a success, and a refusal (get-session's is its signed-out null).
    for (const [path, method] of HTTP_AUTH_ROUTES) {
      const own = answers.filter((answer) => answer.path === path && answer.method === method);
      assert.ok(own.some((answer) => answer.status === 200 && answer.body !== "null"), `${path}: no success`);
      assert.ok(own.some((answer) => answer.status >= 400 || answer.body === "null"), `${path}: no refusal`);
    }

    // Every token the database got, the invite's, and every cookie value an answer set, as sent and as read.
    const secrets = new Set([...tokens, ...(db.session as unknown as Row[]).map((row) => String(row.token)), token]);
    for (const line of answers.flatMap((answer) => answer.setCookies)) {
      const value = line.split(";")[0].split("=").slice(1).join("=");
      if (value) {
        secrets.add(value);
        secrets.add(decodeURIComponent(value));
        secrets.add(decodeURIComponent(value).split(".")[0]);
      }
    }
    assert.ok(tokens.size >= 4);
    const hasTokenKey = (value: unknown): boolean =>
      typeof value === "object" && value !== null && Object.entries(value).some(([key, item]) => key === "token" || hasTokenKey(item));
    for (const answer of answers) {
      const label = `${answer.method} ${answer.path} (${answer.note}): ${answer.status}`;
      for (const secret of secrets) {
        assert.ok(!answer.body.includes(secret), `${label} carries ${secret}`);
      }
      assert.ok(!hasTokenKey(JSON.parse(answer.body)), `${label} has a token key`);
    }
  });
});

describe("a right password without TOTP on Postgres", { skip: skipPostgres }, () => {
  let database: Awaited<ReturnType<typeof freshDatabase>> | undefined;
  let harness: Awaited<ReturnType<typeof startAuthApi>> | undefined;
  before(async () => {
    database = await freshDatabase();
    harness = await startAuthApi(database.pool);
  });
  after(async () => {
    await harness?.api.close();
    await database?.drop();
  });

  test("leaves no session row, expires the cookies, and logs its own row", async () => {
    assert.ok(harness && database);
    await createOwner(harness.scriptAuth, OWNER_EMAIL, OWNER_PASSWORD);
    const answer = await harness.post("/sign-in/email", { email: OWNER_EMAIL, password: OWNER_PASSWORD });
    assert.equal(answer.status, 403);
    assert.deepEqual(await answer.json(), refusal(SIGN_IN_REFUSALS.TOTP_SETUP_UNAVAILABLE));
    assert.deepEqual(expiredOnly(answer), ENDED);
    assert.equal((await database.pool.query('select count(*)::int as n from "session"')).rows[0].n, 0);
    const rows = await database.pool.query('select path, status, code, account, bucket from "authEvent"');
    assert.deepEqual(rows.rows, [{ path: "/sign-in/email", status: 403, code: "TOTP_SETUP_UNAVAILABLE", account: "owner", bucket: null }]);
  });
});
