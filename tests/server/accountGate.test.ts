import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createApp } from "../../server/app.js";
import { startApiServer } from "../helpers/apiServer.js";
import { authEnv, emptyMemoryDb, OWNER_EMAIL } from "../helpers/authHarness.js";
import { interceptedMemory, MEMBER_EMAIL } from "./registrationHarness.js";

const env = authEnv();
const DAY = 24 * 60 * 60_000;

/** The session cookie Better Auth would set for `token`, signed with `secret`. */
const sessionCookie = (token: string, name = "better-auth.session_token", secret = env.BETTER_AUTH_SECRET ?? "") =>
  `${name}=${encodeURIComponent(`${token}.${createHmac("sha256", secret).update(token).digest("base64")}`)}`;

type Case = { role?: unknown; email: string; twoFactorEnabled?: boolean | null; twoFactorVerified?: boolean; expired?: boolean };

let id = 0;
/** A user and a live session for them in `db`, written the way Better Auth stores them. */
function signedIn(db: ReturnType<typeof emptyMemoryDb>, { role, email, twoFactorEnabled = true, twoFactorVerified = true, expired = false }: Case) {
  id += 1;
  const now = Date.now();
  (db.user as unknown[]).push({
    id: `user-${id}`,
    email,
    name: "Someone",
    emailVerified: false,
    twoFactorEnabled,
    createdAt: new Date(now),
    updatedAt: new Date(now),
    ...(role === undefined ? {} : { role }),
  });
  (db.session as unknown[]).push({
    id: `session-${id}`,
    token: `token-${id}`,
    userId: `user-${id}`,
    expiresAt: new Date(expired ? now - 1 : now + DAY),
    createdAt: new Date(now),
    updatedAt: new Date(now),
    twoFactorVerified,
  });
  return sessionCookie(`token-${id}`);
}

describe("/api/me", () => {
  const db = emptyMemoryDb();
  let api: Awaited<ReturnType<typeof startApiServer>>;
  const me = (cookie?: string) => fetch(`${api.baseUrl}/api/me`, { headers: cookie ? { cookie } : {} });

  before(async () => {
    api = await startApiServer(createApp({ env, authDatabase: memoryAdapter(db) }));
  });
  after(() => api.close());

  test("refuses unless the role fits the email, then unless the sign-in passed a code", async (t) => {
    t.mock.method(console, "warn", () => {});
    const other = "someone@example.com";
    for (const [account, expected] of [
      [{ role: "owner", email: OWNER_EMAIL }, { email: OWNER_EMAIL, role: "owner" }],
      [{ role: "member", email: MEMBER_EMAIL }, { email: MEMBER_EMAIL, role: "member" }],
      [{ role: "owner", email: other }, "not_allowed"],
      [{ role: "member", email: OWNER_EMAIL }, "not_allowed"],
      [{ role: "admin", email: other }, "not_allowed"],
      [{ role: "Owner", email: OWNER_EMAIL }, "not_allowed"],
      [{ role: ["owner"], email: OWNER_EMAIL }, "not_allowed"],
      [{ role: null, email: OWNER_EMAIL }, "not_allowed"],
      [{ email: OWNER_EMAIL }, "not_allowed"],
      [{ email: other }, "not_allowed"],
      // The role is checked first, so an account that is never allowed hears so.
      [{ role: "admin", email: other, twoFactorEnabled: false, twoFactorVerified: false }, "not_allowed"],
      [{ role: "member", email: OWNER_EMAIL, twoFactorVerified: false }, "not_allowed"],
      [{ role: "owner", email: OWNER_EMAIL, twoFactorVerified: false }, "two_factor_required"],
      [{ role: "owner", email: OWNER_EMAIL, twoFactorEnabled: false }, "two_factor_required"],
      [{ role: "owner", email: OWNER_EMAIL, twoFactorEnabled: null }, "two_factor_required"],
      [{ role: "member", email: MEMBER_EMAIL, twoFactorVerified: false }, "two_factor_required"],
      [{ role: "member", email: MEMBER_EMAIL, twoFactorEnabled: false }, "two_factor_required"],
      [{ role: "member", email: MEMBER_EMAIL, expired: true }, "signed_out"],
    ] as [Case, string | object][]) {
      const response = await me(signedIn(db, account));
      const body = await response.json();
      const label = JSON.stringify(account);
      if (typeof expected === "object") {
        assert.equal(response.status, 200, label);
        assert.deepEqual(body, expected, label);
        continue;
      }
      assert.equal(response.status, expected === "signed_out" ? 401 : 403, label);
      assert.equal(body.code, expected, label);
    }
  });

  test("no session, a made-up one or one signed with another secret is 401", async () => {
    // A live session, so only the signature can refuse the copies made from its token.
    assert.equal((await me(signedIn(db, { role: "owner", email: OWNER_EMAIL }))).status, 200);
    const token = `token-${id}`;
    const forged = sessionCookie(token, undefined, "another secret of the same kind!");
    for (const cookie of [undefined, "theme=dark", `better-auth.session_token=${token}`, sessionCookie("no-such-token"), forged]) {
      const response = await me(cookie);
      assert.equal(response.status, 401, cookie);
      assert.equal((await response.json()).code, "signed_out");
    }
  });

  test("a session cookie with a bad or missing signature makes no database read", async () => {
    let reads = 0;
    const counted = interceptedMemory(emptyMemoryDb(), (_method, _input, call) => {
      reads += 1;
      return call();
    });
    // On https the cookies carry the __Secure- prefix.
    const secure = await startApiServer(createApp({ env: { ...env, BETTER_AUTH_URL: "https://app.example" }, authDatabase: counted }));
    const name = "__Secure-better-auth.session_token";
    const meAt = (cookie: string) => fetch(`${secure.baseUrl}/api/me`, { headers: { cookie } });
    try {
      for (const cookie of [
        "better-auth.session_token=x",
        `${name}=x`,
        `${name}=x.forged`,
        sessionCookie("x", name, "another secret of the same kind!"),
        "__Secure-better-auth.two_factor=x",
        "__Secure-better-auth.session_data=x",
      ]) {
        const response = await meAt(cookie);
        assert.equal(response.status, 401, cookie);
        assert.equal((await response.json()).code, "signed_out", cookie);
        assert.equal(reads, 0, cookie);
      }
      // Validly signed, so the session lookup runs, and finds no such session.
      const response = await meAt(sessionCookie("x", name));
      assert.equal(response.status, 401);
      assert.ok(reads > 0);
    } finally {
      await secure.close();
    }
  });
});

describe("paths the API doesn't serve", () => {
  const db = emptyMemoryDb();
  let api: Awaited<ReturnType<typeof startApiServer>>;
  before(async () => {
    api = await startApiServer(createApp({ env, authDatabase: memoryAdapter(db) }));
  });
  after(() => api.close());

  test("are a JSON 404, signed in or not, and no file is served", async () => {
    const cookie = signedIn(db, { role: "owner", email: OWNER_EMAIL });
    assert.equal((await fetch(`${api.baseUrl}/api/me`, { headers: { cookie } })).status, 200);
    // package.json and server/app.ts exist on disk, so a file server would find them.
    for (const path of ["/", "/index.html", "/sign-in", "/private", "/private-assets/main.js", "/package.json", "/server/app.ts", "/api", "/api/", "/api/x", "/API/x"]) {
      for (const headers of [{}, { cookie }] as Record<string, string>[]) {
        const response = await fetch(`${api.baseUrl}${path}`, { headers });
        assert.equal(response.status, 404, path);
        assert.deepEqual(await response.json(), { error: "Not found." }, path);
      }
    }
  });
});

describe("/api/me when sign-in is down", () => {
  test("is 503 without configuration, and 503 when the session can't be read", async (t) => {
    t.mock.method(console, "error", () => {});
    const off = await startApiServer(createApp({ env: {} }));
    const db = emptyMemoryDb();
    const down = await startApiServer(
      createApp({
        env,
        authDatabase: interceptedMemory(db, (_method, input, call) =>
          input.model === "session" ? Promise.reject(new Error("Connection terminated unexpectedly")) : call(),
        ),
      }),
    );
    try {
      const unconfigured = await fetch(`${off.baseUrl}/api/me`, { headers: { cookie: sessionCookie("token-1") } });
      assert.equal(unconfigured.status, 503);
      assert.equal((await unconfigured.json()).code, "not_configured");
      const unavailable = await fetch(`${down.baseUrl}/api/me`, { headers: { cookie: sessionCookie("token-1") } });
      assert.equal(unavailable.status, 503);
      assert.equal((await unavailable.json()).code, "unavailable");
    } finally {
      await off.close();
      await down.close();
    }
  });
});
