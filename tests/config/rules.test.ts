import assert from "node:assert/strict";
import { test } from "node:test";
import { readConfig } from "../../src/config/compose.js";
import { fromEnv } from "../../src/config/env.js";
import { LocksmithConfigError } from "../../src/config/errors.js";
import { KEYS } from "../../src/config/schema.js";
import type { CodeConfig } from "../../src/config/types.js";
import { totp } from "../../src/totp/module.js";
import { ADAPTER_PRESENT, BASE_ENV, GOOGLE_ENV, OWNER_ENV, read, rules, SMTP_ENV } from "../helpers/config.js";

const ACME = { siteName: "Acme" };
const GOOGLE = { ...ACME, signIn: ["password", "google"] };
const OWNER_GOOGLE = { ...OWNER_ENV, ...GOOGLE_ENV };
const text = (length: number) => "a".repeat(length);

type Row = [what: string, file: Record<string, unknown>, env: Record<string, string>, code: CodeConfig, want: string[]];

/** Each check inside each rule: an input just past it, refused, and where it has a bound, the bound itself, accepted. */
const ROWS: Row[] = [
  ["V1 an unknown sign-in method", { ...ACME, signIn: ["magic"] }, OWNER_ENV, {}, ["V1"]],
  ["V1 no sign-in method", { ...ACME, signIn: [] }, OWNER_ENV, {}, ["V1"]],
  ["V1 an unknown sign-up method", { ...ACME, signUp: ["magic"] }, OWNER_ENV, {}, ["V1"]],

  ["V2 password sign-up without password sign-in", { ...ACME, signIn: ["google"], signUp: ["password"] }, { ...OWNER_GOOGLE, ...SMTP_ENV }, {}, ["V2"]],

  ["V4 Google sign-in with no client", { ...ACME, signIn: ["google"], signUp: ["google"] }, {}, {}, ["V4"]],
  ["V4 Google sign-in with only a client id", { ...ACME, signIn: ["google"], signUp: ["google"] }, { LOCKSMITH_GOOGLE_CLIENT_ID: "id" }, {}, ["V4"]],
  ["V4 Google sign-in with only a client secret", { ...ACME, signIn: ["google"], signUp: ["google"] }, { LOCKSMITH_GOOGLE_CLIENT_SECRET: "client-secret" }, {}, ["V4"]],
  ["V4 a client id of 257 characters", GOOGLE, { ...OWNER_GOOGLE, LOCKSMITH_GOOGLE_CLIENT_ID: text(257) }, {}, ["V4"]],
  ["V4 a client id of 256 characters", GOOGLE, { ...OWNER_GOOGLE, LOCKSMITH_GOOGLE_CLIENT_ID: text(256) }, {}, []],
  ["V4 a client secret equal to secret", GOOGLE, { ...OWNER_GOOGLE, LOCKSMITH_GOOGLE_CLIENT_SECRET: BASE_ENV.LOCKSMITH_SECRET }, {}, ["V4"]],
  ["V4 a file google block with no Google sign-in", { ...ACME, google: { hostedDomain: "acme.example" } }, OWNER_ENV, {}, ["V4"]],
  ["V4 a file google block that only says link false", { ...ACME, google: { link: false } }, OWNER_ENV, {}, ["V4"]],
  ["V4 a client id alone with no Google sign-in", ACME, { ...OWNER_ENV, LOCKSMITH_GOOGLE_CLIENT_ID: "id" }, {}, ["V4"]],
  ["V4 a client secret alone with no Google sign-in", ACME, { ...OWNER_ENV, LOCKSMITH_GOOGLE_CLIENT_SECRET: "client-secret" }, {}, ["V4"]],

  ["V5 a link that isn't a boolean", { ...GOOGLE, google: { link: "true" } }, OWNER_GOOGLE, {}, ["V5"]],

  ["V8 no role", { ...ACME, roles: [] }, OWNER_ENV, {}, ["V8"]],
  ["V8 a role twice", { ...ACME, roles: ["member", "member", "owner"] }, OWNER_ENV, {}, ["V8"]],
  ["V8 a name off the pattern", { ...ACME, roles: ["Member", "owner"] }, OWNER_ENV, {}, ["V8"]],
  ["V8 a name of 33 characters", { ...ACME, roles: [text(33), "owner"] }, OWNER_ENV, {}, ["V8"]],
  ["V8 a name of 32 characters", { ...ACME, roles: [text(32), "owner"] }, OWNER_ENV, {}, []],
  ["V8 a role that is neither a name nor an object", { ...ACME, roles: [1, "owner"] }, OWNER_ENV, {}, ["V8"]],
  ["V8 a role whose name isn't text", { ...ACME, roles: [{ name: 1 }, "owner"] }, OWNER_ENV, {}, ["V8"]],
  ["V8 a role with no name", { ...ACME, roles: [{ label: "Member" }, "owner"] }, OWNER_ENV, {}, ["V8"]],
  ["V8 alerts that isn't a boolean", { ...ACME, roles: [{ name: "member", alerts: "yes" }, "owner"] }, OWNER_ENV, {}, ["V8"]],
  ["V8 signUpRole the owner role", { ...ACME, signUpRole: "owner" }, OWNER_ENV, {}, ["V8"]],
  ["V8 signUpRole not listed", { ...ACME, signUpRole: "admin" }, OWNER_ENV, {}, ["V8"]],
  ["V8 invites with only the owner role", { ...ACME, roles: ["owner"] }, OWNER_ENV, {}, ["V8"]],
  ["V8 open Google sign-up with no role to take it", { ...ACME, roles: ["owner"], signIn: ["google"], signUp: ["google"] }, OWNER_GOOGLE, {}, ["V8"]],
  ["V8 an empty owner.role", { ...ACME, owner: { role: "" } }, OWNER_ENV, {}, ["V8"]],

  ["V10 a secret of 31 characters", ACME, { ...OWNER_ENV, LOCKSMITH_SECRET: text(31) }, {}, ["V10"]],
  ["V10 a secret of 32 characters", ACME, { ...OWNER_ENV, LOCKSMITH_SECRET: text(32) }, {}, []],
  ["V10 Better Auth's example secret", ACME, { ...OWNER_ENV, LOCKSMITH_SECRET: "better-auth-secret-12345678901234567890" }, {}, ["V10"]],
  ["V10 a secret that isn't ASCII", ACME, { ...OWNER_ENV, LOCKSMITH_SECRET: "é".repeat(40) }, {}, ["V10"]],
  ["V10 a remote migration URL without TLS", ACME, { ...OWNER_ENV, LOCKSMITH_DATABASE_URL_UNPOOLED: "postgres://u:p@db.acme.example/db" }, {}, ["V10"]],
  ["V10 a remote migration URL with TLS", ACME, { ...OWNER_ENV, LOCKSMITH_DATABASE_URL_UNPOOLED: "postgres://u:p@db.acme.example/db?sslmode=require" }, {}, []],
  ["V10 a baseURL whose IPv4 host isn't written out", ACME, { ...OWNER_ENV, LOCKSMITH_BASE_URL: "https://127.1" }, {}, ["V10"]],
  ["V10 a baseURL whose IPv4 host is written out", ACME, { ...OWNER_ENV, LOCKSMITH_BASE_URL: "https://10.0.0.1" }, {}, []],
  ["V10 no allowed host", { ...ACME, network: { allowedHosts: [] } }, OWNER_ENV, {}, ["V10"]],

  ["V12 a siteName of 65 characters", { siteName: text(65) }, OWNER_ENV, {}, ["V12"]],
  ["V12 a siteName of 64 characters", { siteName: text(64) }, OWNER_ENV, {}, []],
  ["V12 an empty siteName", { siteName: "", cookiePrefix: "acme" }, OWNER_ENV, {}, ["V12"]],
  ["V12 a siteName of 1 character", { siteName: "a" }, OWNER_ENV, {}, []],
  ["V12 an empty TOTP issuer", ACME, OWNER_ENV, { twoFactor: totp({ issuer: "" }) }, ["V12"]],
  ["V12 a siteName that isn't ASCII", { siteName: "Acmé" }, OWNER_ENV, {}, ["V12"]],
  ["V12 a cookiePrefix with an upper-case letter first", { ...ACME, cookiePrefix: "Acme" }, OWNER_ENV, {}, ["V12"]],
  ["V12 a cookiePrefix starting with -", { ...ACME, cookiePrefix: "-acme" }, OWNER_ENV, {}, ["V12"]],
  ["V12 a cookiePrefix of 33 characters", { ...ACME, cookiePrefix: text(33) }, OWNER_ENV, {}, ["V12"]],
  ["V12 a cookiePrefix of 32 characters", { ...ACME, cookiePrefix: text(32) }, OWNER_ENV, {}, []],
  ["V12 a role label of 65 characters", { ...ACME, roles: [{ name: "member", label: text(65) }, "owner"] }, OWNER_ENV, {}, ["V12"]],
  ["V12 a role label of 64 characters", { ...ACME, roles: [{ name: "member", label: text(64) }, "owner"] }, OWNER_ENV, {}, []],
  ["V12 a role label of 1 character", { ...ACME, roles: [{ name: "member", label: "M" }, "owner"] }, OWNER_ENV, {}, []],
  ["V12 an empty role label", { ...ACME, roles: [{ name: "member", label: "" }, "owner"] }, OWNER_ENV, {}, ["V12"]],
  ["V12 a role label that isn't ASCII", { ...ACME, roles: [{ name: "member", label: "Mémber" }, "owner"] }, OWNER_ENV, {}, ["V12"]],

  ["V13 a basePath of 65 characters", { ...ACME, basePath: `/${text(64)}` }, OWNER_ENV, {}, ["V13"]],
  ["V13 a basePath of 64 characters", { ...ACME, basePath: `/${text(63)}` }, OWNER_ENV, {}, []],
  ["V13 a basePath with an upper-case letter", { ...ACME, basePath: "/API" }, OWNER_ENV, {}, ["V13"]],
  ["V13 a basePath ending in /", { ...ACME, basePath: "/api/" }, OWNER_ENV, {}, ["V13"]],
  ["V13 a page with //", { ...ACME, pages: { signIn: "/a//b" } }, OWNER_ENV, {}, ["V13"]],
  ["V13 a page that leaves the site", { ...ACME, pages: { afterSignIn: "//evil.example" } }, OWNER_ENV, {}, ["V13"]],
  ["V13 a page with a backslash", { ...ACME, pages: { afterSignIn: "/\\evil.example" } }, OWNER_ENV, {}, ["V13"]],
  ["V13 pages.signIn within basePath", { ...ACME, pages: { signIn: "/api/auth" } }, OWNER_ENV, {}, ["V13"]],
  ["V13 pages.afterSignIn within basePath", { ...ACME, pages: { afterSignIn: "/api/auth/done" } }, OWNER_ENV, {}, ["V13"]],

  ["V14 poolMax 0", { ...ACME, database: { poolMax: 0 } }, OWNER_ENV, {}, ["V14"]],
  ["V14 poolMax 1", { ...ACME, database: { poolMax: 1 } }, OWNER_ENV, {}, []],
  ["V14 poolMax 20", { ...ACME, database: { poolMax: 20 } }, OWNER_ENV, {}, []],
  ["V14 poolMax 21", { ...ACME, database: { poolMax: 21 } }, OWNER_ENV, {}, ["V14"]],
  ["V14 selfInviteMinutes 4", { ...ACME, selfInviteMinutes: 4 }, OWNER_ENV, {}, ["V14"]],
  ["V14 selfInviteMinutes 5", { ...ACME, selfInviteMinutes: 5 }, OWNER_ENV, {}, []],
  ["V14 selfInviteMinutes 1440", { ...ACME, selfInviteMinutes: 1440 }, OWNER_ENV, {}, []],
  ["V14 selfInviteMinutes 1441", { ...ACME, selfInviteMinutes: 1441 }, OWNER_ENV, {}, ["V14"]],
  ["V14 invites.days 1", { ...ACME, invites: { days: 1 } }, OWNER_ENV, {}, []],
  ["V14 invites.days 8", { ...ACME, invites: { days: 8 } }, OWNER_ENV, {}, ["V14"]],
  ["V14 invites.wrongCodes 0", { ...ACME, invites: { wrongCodes: 0 } }, OWNER_ENV, {}, ["V14"]],
  ["V14 invites.wrongCodes 1", { ...ACME, invites: { wrongCodes: 1 } }, OWNER_ENV, {}, []],
  ["V14 invites.wrongCodes 5", { ...ACME, invites: { wrongCodes: 5 } }, OWNER_ENV, {}, []],
  ["V14 invites.wrongCodes 6", { ...ACME, invites: { wrongCodes: 6 } }, OWNER_ENV, {}, ["V14"]],
  ["V14 hops 10", { ...ACME, network: { trustProxyHops: 10 } }, OWNER_ENV, {}, []],
  ["V14 hops 11", { ...ACME, network: { trustProxyHops: 11 } }, OWNER_ENV, {}, ["V14"]],
  ["V14 a limit of 0", { ...ACME, limits: { signIn: { perMinute: 0 } } }, OWNER_ENV, {}, ["V14"]],
  ["V14 a limit of 1", { ...ACME, limits: { signIn: { perMinute: 1, perHour: 1, perClientPerHour: 1 } } }, OWNER_ENV, {}, []],
  ["V14 a limit of 999999999", { ...ACME, limits: { signIn: { perMinute: 999_999_999 } } }, OWNER_ENV, {}, []],
  ["V14 a limit of 1000000000", { ...ACME, limits: { signIn: { perMinute: 1_000_000_000 } } }, OWNER_ENV, {}, ["V14"]],
  ["V14 knownBrowser.maxAgeDays 0", { ...ACME, knownBrowser: { maxAgeDays: 0 } }, OWNER_ENV, {}, ["V14"]],
  ["V14 knownBrowser.maxAgeDays 1", { ...ACME, knownBrowser: { maxAgeDays: 1 } }, OWNER_ENV, {}, []],
  ["V14 knownBrowser.maxAgeDays 400", { ...ACME, knownBrowser: { maxAgeDays: 400 } }, OWNER_ENV, {}, []],
  ["V14 knownBrowser.maxAgeDays 401", { ...ACME, knownBrowser: { maxAgeDays: 401 } }, OWNER_ENV, {}, ["V14"]],
  ["V14 knownBrowser.epoch 0", { ...ACME, knownBrowser: { epoch: 0 } }, OWNER_ENV, {}, ["V14"]],
  ["V14 knownBrowser.epoch 1", { ...ACME, knownBrowser: { epoch: 1 } }, OWNER_ENV, {}, []],
  ["V14 knownBrowser.epoch 999999999", { ...ACME, knownBrowser: { epoch: 999_999_999 } }, OWNER_ENV, {}, []],
  ["V14 knownBrowser.epoch 1000000000", { ...ACME, knownBrowser: { epoch: 1_000_000_000 } }, OWNER_ENV, {}, ["V14"]],
  ["V14 a signIn reserve of 0", { ...ACME, limits: { signIn: { knownBrowserPerHour: 0 } } }, OWNER_ENV, {}, ["V14"]],
  ["V14 a social reserve of 0", { ...ACME, limits: { social: { knownBrowserPerHour: 0 } } }, OWNER_ENV, {}, ["V14"]],
  ["V14 a signIn cap of 0", { ...ACME, limits: { signIn: { knownBrowserTotalPerHour: 0 } } }, OWNER_ENV, {}, ["V14"]],
  ["V14 a social cap of 0", { ...ACME, limits: { social: { knownBrowserTotalPerHour: 0 } } }, OWNER_ENV, {}, ["V14"]],
  ["V14 reserves and caps of 1", { ...ACME, limits: { signIn: { knownBrowserPerHour: 1, knownBrowserTotalPerHour: 1 }, social: { knownBrowserPerHour: 1, knownBrowserTotalPerHour: 1 } } }, OWNER_ENV, {}, []],
  ["V14 reserves and caps of 999999999", { ...ACME, limits: { signIn: { knownBrowserPerHour: 999_999_999, knownBrowserTotalPerHour: 999_999_999 }, social: { knownBrowserPerHour: 999_999_999, knownBrowserTotalPerHour: 999_999_999 } } }, OWNER_ENV, {}, []],
  ["V14 a signIn reserve of 1000000000", { ...ACME, limits: { signIn: { knownBrowserPerHour: 1_000_000_000 } } }, OWNER_ENV, {}, ["V14"]],
  ["V14 a signIn cap of 1000000000", { ...ACME, limits: { signIn: { knownBrowserTotalPerHour: 1_000_000_000 } } }, OWNER_ENV, {}, ["V14"]],
  ["V14 a social reserve of 1000000000", { ...ACME, limits: { social: { knownBrowserPerHour: 1_000_000_000 } } }, OWNER_ENV, {}, ["V14"]],
  ["V14 a social cap of 1000000000", { ...ACME, limits: { social: { knownBrowserTotalPerHour: 1_000_000_000 } } }, OWNER_ENV, {}, ["V14"]],
  ["V14 a signIn account's share of 0", { ...ACME, limits: { signIn: { knownBrowserPerAccountPerHour: 0 } } }, OWNER_ENV, {}, ["V14"]],
  ["V14 a social account's share of 0", { ...ACME, limits: { social: { knownBrowserPerAccountPerHour: 0 } } }, OWNER_ENV, {}, ["V14"]],
  ["V14 accounts' shares of 1", { ...ACME, limits: { signIn: { knownBrowserPerAccountPerHour: 1 }, social: { knownBrowserPerAccountPerHour: 1 } } }, OWNER_ENV, {}, []],
  ["V14 accounts' shares of 999999999", { ...ACME, limits: { signIn: { knownBrowserPerAccountPerHour: 999_999_999 }, social: { knownBrowserPerAccountPerHour: 999_999_999 } } }, OWNER_ENV, {}, []],
  ["V14 a signIn account's share of 1000000000", { ...ACME, limits: { signIn: { knownBrowserPerAccountPerHour: 1_000_000_000 } } }, OWNER_ENV, {}, ["V14"]],
  ["V14 a social account's share of 1000000000", { ...ACME, limits: { social: { knownBrowserPerAccountPerHour: 1_000_000_000 } } }, OWNER_ENV, {}, ["V14"]],
  ["V14 password.minLength 11", { ...ACME, password: { minLength: 11 } }, OWNER_ENV, {}, ["V14"]],
  ["V14 password.minLength 12", { ...ACME, password: { minLength: 12 } }, OWNER_ENV, {}, []],
  ["V14 password.minLength 128", { ...ACME, password: { minLength: 128 } }, OWNER_ENV, {}, []],
  ["V14 password.minLength 129", { ...ACME, password: { minLength: 129 } }, OWNER_ENV, {}, ["V14"]],
  ["V14 password.maxLength 11, though the minimum is 8", { ...ACME, password: { maxLength: 11 }, relax: { passwordMinLength: 8 } }, OWNER_ENV, {}, ["V14"]],
  ["V14 password.maxLength 12", { ...ACME, password: { maxLength: 12 } }, OWNER_ENV, {}, []],
  ["V14 password.maxLength 128", { ...ACME, password: { maxLength: 128 } }, OWNER_ENV, {}, []],
  ["V14 password.maxLength 129", { ...ACME, password: { maxLength: 129 } }, OWNER_ENV, {}, ["V14"]],
  ["V14 an SMTP port of 0", ACME, { ...OWNER_ENV, ...SMTP_ENV, LOCKSMITH_SMTP_PORT: "0" }, {}, ["V14"]],
  ["V14 an SMTP port of 1", ACME, { ...OWNER_ENV, ...SMTP_ENV, LOCKSMITH_SMTP_PORT: "1" }, {}, []],
  ["V14 an SMTP port of 65535", ACME, { ...OWNER_ENV, ...SMTP_ENV, LOCKSMITH_SMTP_PORT: "65535" }, {}, []],
  ["V14 an SMTP port of 65536", ACME, { ...OWNER_ENV, ...SMTP_ENV, LOCKSMITH_SMTP_PORT: "65536" }, {}, ["V14"]],

  ["V15 an empty hostedDomain", { ...GOOGLE, google: { hostedDomain: "" } }, OWNER_GOOGLE, {}, ["V15"]],
  ["V15 a hostedDomain with an upper-case letter", { ...GOOGLE, google: { hostedDomain: "Acme.example" } }, OWNER_GOOGLE, {}, ["V15"]],
  ["V15 a lowercase hostedDomain", { ...GOOGLE, google: { hostedDomain: "acme.example" } }, OWNER_GOOGLE, {}, []],

  ["V18 relax.passwordMinLength 7", { ...ACME, relax: { passwordMinLength: 7 } }, OWNER_ENV, {}, ["V18"]],
  ["V18 relax.passwordMinLength 8", { ...ACME, relax: { passwordMinLength: 8 } }, OWNER_ENV, {}, []],
  ["V18 relax.passwordMinLength 128", { ...ACME, relax: { passwordMinLength: 128 } }, OWNER_ENV, {}, []],
  ["V18 relax.passwordMinLength 129", { ...ACME, relax: { passwordMinLength: 129 } }, OWNER_ENV, {}, ["V18"]],
  ["V18 a session of 299 s", { ...ACME, relax: { sessionMaxAgeSeconds: 299 } }, OWNER_ENV, {}, ["V18"]],
  ["V18 a session of 300 s", { ...ACME, relax: { sessionMaxAgeSeconds: 300 } }, OWNER_ENV, {}, []],
  ["V18 a session of 2592000 s", { ...ACME, relax: { sessionMaxAgeSeconds: 2_592_000 } }, OWNER_ENV, {}, []],
  ["V18 a session of 2592001 s", { ...ACME, relax: { sessionMaxAgeSeconds: 2_592_001 } }, OWNER_ENV, {}, ["V18"]],
  ["V18 a budget that doesn't exist", { ...ACME, relax: { disableBudgets: ["login"] } }, OWNER_ENV, {}, ["V18"]],
  ["V18 a budget that exists", { ...ACME, relax: { disableBudgets: ["signIn"] } }, OWNER_ENV, {}, []],
  ["V18 an http origin", { ...ACME, relax: { extraTrustedOrigins: ["http://localhost:3000"] } }, OWNER_ENV, {}, ["V18"]],
  ["V18 one origin written twice", { ...ACME, relax: { extraTrustedOrigins: ["https://b.example", "HTTPS://b.example:443/"] } }, OWNER_ENV, {}, ["V18"]],
  ["V18 an https origin whose IPv4 host isn't written out", { ...ACME, relax: { extraTrustedOrigins: ["https://10.0x1"] } }, OWNER_ENV, {}, ["V18"]],
  ["V18 an https origin", { ...ACME, relax: { extraTrustedOrigins: ["https://b.example"] } }, OWNER_ENV, {}, []],
  ["V18 a cookieDomain that isn't baseURL's", { ...ACME, relax: { cookieDomain: "evil.example" } }, OWNER_ENV, {}, ["V18"]],
  ["V18 a cookieDomain that only ends like baseURL's", { ...ACME, relax: { cookieDomain: "cme.example" } }, OWNER_ENV, {}, ["V18"]],
  ["V18 a cookieDomain with a colon, though it is baseURL's host", { ...ACME, relax: { cookieDomain: "[::1]" } }, { ...OWNER_ENV, LOCKSMITH_BASE_URL: "http://[::1]:3000" }, {}, ["V18"]],
  ["V18 a cookieDomain that ends an IPv4 host", { ...ACME, relax: { cookieDomain: "0.0.1" } }, { ...OWNER_ENV, LOCKSMITH_BASE_URL: "http://127.0.0.1:3000" }, {}, ["V18"]],
  ["V18 a cookieDomain that is an IPv4 host's last label", { ...ACME, relax: { cookieDomain: "1" } }, { ...OWNER_ENV, LOCKSMITH_BASE_URL: "http://127.0.0.1:3000" }, {}, ["V18"]],
  ["V18 a cookieDomain that is an IPv4 host", { ...ACME, relax: { cookieDomain: "127.0.0.1" } }, { ...OWNER_ENV, LOCKSMITH_BASE_URL: "http://127.0.0.1:3000" }, {}, []],
  ["V18 a cookieDomain that is baseURL's host", { ...ACME, relax: { cookieDomain: "acme.example" } }, OWNER_ENV, {}, []],
  ["V18 a cookieDomain parent of a host whose last label ends in a digit", { ...ACME, relax: { cookieDomain: "acme.web3" } }, { ...OWNER_ENV, LOCKSMITH_BASE_URL: "https://app.acme.web3" }, {}, []],
  ["V18 a cookieDomain that is a parent of it", { ...ACME, relax: { cookieDomain: "acme.example" } }, { ...OWNER_ENV, LOCKSMITH_BASE_URL: "https://app.acme.example" }, {}, []],
  ["V18 googleSignUpAnyVerifiedEmail that isn't a boolean", { ...ACME, relax: { googleSignUpAnyVerifiedEmail: "true" } }, OWNER_ENV, {}, ["V18"]],

  ["V19 knownBrowser.enabled that isn't a boolean", { ...ACME, knownBrowser: { enabled: "false" } }, OWNER_ENV, {}, ["V19"]],
  ["V19 knownBrowser that isn't an object", { ...ACME, knownBrowser: true }, OWNER_ENV, {}, ["V19"]],
  ["V19 an unknown key in a role", { ...ACME, roles: [{ name: "member", color: "red" }, "owner"] }, OWNER_ENV, {}, ["V19"]],
  ["V19 onEvent that isn't a function", ACME, OWNER_ENV, { onEvent: "log" as never }, ["V19"]],
  ["V19 a second module next to totp", ACME, OWNER_ENV, { twoFactor: { ...totp(), webauthn: {} } as never }, ["V19"]],

  ["V20 Google sign-in with no role to admit", { ...GOOGLE, signUp: ["password"] }, { ...GOOGLE_ENV, ...SMTP_ENV }, {}, ["V20"]],
  ["V20 Google sign-in with no role to admit, but linking on", { ...GOOGLE, signUp: ["password"], google: { link: true } }, { ...GOOGLE_ENV, ...SMTP_ENV }, {}, []],

  ["V26 an oidc.basePath off the pattern", { ...ACME, oidc: { basePath: "/OIDC" } }, OWNER_ENV, {}, ["V24", "V26"]],
  ["V26 an oidc.basePath around basePath", { ...ACME, oidc: { basePath: "/api" } }, OWNER_ENV, {}, ["V24", "V26"]],
  ["V26 an oidc.basePath around pages.afterSignIn", { ...ACME, oidc: { basePath: "/account" }, pages: { afterSignIn: "/account/done" } }, OWNER_ENV, {}, ["V24", "V26"]],
  ["V26 an oidc.basePath that overlaps nothing", { ...ACME, oidc: { basePath: "/oauth" } }, OWNER_ENV, {}, ["V24"]],
];

test("each check inside each V-rule refuses the input just past it and accepts its bound", () => {
  for (const [what, file, env, code, want] of ROWS) assert.deepEqual(rules(read(file, env, code)), want, what);
});

const reasons = (file: Record<string, unknown>, env: Record<string, string>) => {
  const result = read(file, env);
  return "thrown" in result || result.on ? undefined : result.problems.map((problem) => problem.reason);
};

test("baseURL's and extraTrustedOrigins' reasons name the IPv4 form", () => {
  const form = "a host ending in a number must be four numbers 0-255 with no leading zero";
  assert.deepEqual(reasons(ACME, { ...OWNER_ENV, LOCKSMITH_BASE_URL: "https://127.1" }), [`must be an https origin, or http on loopback, and ${form}`]);
  assert.deepEqual(reasons({ ...ACME, relax: { extraTrustedOrigins: ["https://127.1"] } }, OWNER_ENV), [`must be https origins, and ${form}`]);
});

test("relax.cookieDomain's reasons: a host name, the host itself on an IPv4 address, none on an IPv6 one, else the host or a parent", () => {
  const reason = (cookieDomain: string, base: string) => reasons({ ...ACME, relax: { cookieDomain } }, { ...OWNER_ENV, LOCKSMITH_BASE_URL: base });
  assert.deepEqual(reason("[::1]", "http://[::1]:3000"), ["must be a lowercase host name: no port, no IPv6 address"]);
  assert.deepEqual(reason("localhost", "http://[::1]:3000"), ["baseURL's host is an IPv6 address, which a cookie Domain can't name: leave cookieDomain out"]);
  assert.deepEqual(reason("0.0.1", "http://127.0.0.1:3000"), ["must be baseURL's host itself: an IP address has no parent"]);
  assert.deepEqual(reason("evil.example", "https://acme.example"), ["must be baseURL's host or a parent of it"]);
});

test("an odd value in any key of the settings file only ever gives problems: no other throw, and none at all under onInvalid off", () => {
  const values: unknown[] = ["", " ", "x", "\uFFFD", 0, -1, 1.5, 1_000_000_000, true, false, null, [], [""], [1], {}, { name: "x" }];
  const at = (path: string, value: unknown): Record<string, unknown> => {
    const [head, ...rest] = path.replace("<budget>", "signIn").split(".");
    if (head === "roles[]") return { roles: [{ name: "member", [rest[0]]: value }, "owner"] };
    return { [head]: rest.length === 0 ? value : at(rest.join("."), value) };
  };
  // Two sites that start as they are, so the odd value is the only problem.
  const sites: [Record<string, unknown>, Record<string, string>][] = [
    [ACME, OWNER_ENV],
    [GOOGLE, OWNER_GOOGLE],
  ];
  let checked = 0;
  for (const [site, env] of sites) {
    assert.ok(readConfig({ file: site, env: fromEnv({ ...BASE_ENV, ...env }) }, ADAPTER_PRESENT).on);
    for (const { key, homes } of KEYS) {
      if (!homes.includes("file")) continue;
      for (const value of values) {
        let thrown: unknown;
        try {
          readConfig({ file: { ...site, ...at(key, value) }, env: fromEnv({ ...BASE_ENV, ...env }) }, ADAPTER_PRESENT);
        } catch (error) {
          thrown = error;
        }
        const where = `${JSON.stringify(site)} ${key} = ${JSON.stringify(value)}`;
        if (key.startsWith("oidc")) assert.ok(thrown instanceof LocksmithConfigError, where);
        else assert.equal(thrown, undefined, where);
        checked += 1;
      }
    }
  }
  assert.ok(checked > 1000, String(checked));
});
