import assert from "node:assert/strict";
import { test } from "node:test";
import { readConfig } from "../../src/config/compose.js";
import { EnvPart, fromEnv } from "../../src/config/env.js";
import { LocksmithConfigError } from "../../src/config/errors.js";
import { parseSettingsFile } from "../../src/config/file.js";
import { smtpAdapterPresent } from "../../src/config/mail.js";
import type { CodeConfig } from "../../src/config/types.js";
import { totp } from "../../src/totp/module.js";
import { BASE_ENV, GOOGLE_ENV, mailer, OWNER_ENV, pool, read, readParts, rules, SMTP_ENV, started } from "../helpers/config.js";

const ACME = { siteName: "Acme" };
const CLIENT_SECRET = { google: { clientSecret: GOOGLE_ENV.LOCKSMITH_GOOGLE_CLIENT_SECRET } };
const GOOGLE_SITE = { siteName: "Acme", signIn: ["password", "google"], google: { link: true } };

test("a key in two parts: no conflict when each part's rules read the same value, V23 when they don't", () => {
  const google = GOOGLE_SITE;
  const pairs: [string, Record<string, unknown>, Record<string, string>, CodeConfig, Record<string, unknown>, Record<string, string>, CodeConfig][] = [
    ["google.clientId", { ...google, google: { link: true, clientId: "id-1" } }, { ...OWNER_ENV, ...GOOGLE_ENV, LOCKSMITH_GOOGLE_CLIENT_ID: "id-1" }, {}, { ...google, google: { link: true, clientId: "id-2" } }, { ...OWNER_ENV, ...GOOGLE_ENV, LOCKSMITH_GOOGLE_CLIENT_ID: "id-1" }, {}],
    ["alerts.to", { ...ACME, alerts: { to: "Alerts@Acme.example" } }, { ...OWNER_ENV, ...SMTP_ENV, LOCKSMITH_ALERT_TO: "alerts@acme.example" }, {}, { ...ACME, alerts: { to: "boss@acme.example" } }, { ...OWNER_ENV, ...SMTP_ENV, LOCKSMITH_ALERT_TO: "alerts@acme.example" }, {}],
    ["network.allowedHosts", { ...ACME, network: { allowedHosts: ["b.example", "acme.example"] } }, { ...OWNER_ENV, LOCKSMITH_ALLOWED_HOSTS: "acme.example,b.example" }, {}, { ...ACME, network: { allowedHosts: ["acme.example"] } }, { ...OWNER_ENV, LOCKSMITH_ALLOWED_HOSTS: "acme.example,b.example" }, {}],
    ["network.trustProxyHops", { ...ACME, network: { trustProxyHops: "auto" } }, { ...OWNER_ENV, LOCKSMITH_TRUST_PROXY_HOPS: "auto" }, {}, { ...ACME, network: { trustProxyHops: 0 } }, { ...OWNER_ENV, LOCKSMITH_TRUST_PROXY_HOPS: "auto" }, {}],
    ["baseURL", ACME, OWNER_ENV, { baseURL: "HTTPS://acme.example:443/" }, ACME, OWNER_ENV, { baseURL: "https://www.acme.example" }],
    ["secret", ACME, OWNER_ENV, { secret: BASE_ENV.LOCKSMITH_SECRET }, ACME, OWNER_ENV, { secret: "another-secret-0123456789-abcdefghij-xyz" }],
    ["database.url", ACME, OWNER_ENV, { database: { url: BASE_ENV.LOCKSMITH_DATABASE_URL } }, ACME, OWNER_ENV, { database: { url: "postgres://locksmith:other@127.0.0.1:5432/locksmith" } }],
    ["google.clientSecret", google, { ...OWNER_ENV, ...GOOGLE_ENV }, CLIENT_SECRET, google, { ...OWNER_ENV, ...GOOGLE_ENV }, { google: { clientSecret: "another-google-client-secret" } }],
    ["owner.email", { ...ACME, owner: { email: "Owner@Acme.example" } }, OWNER_ENV, {}, { ...ACME, owner: { email: "boss@acme.example" } }, OWNER_ENV, {}],
    [
      "database.migrationUrl",
      ACME,
      { ...OWNER_ENV, LOCKSMITH_DATABASE_URL_UNPOOLED: "postgres://u:p@db.acme.example/db?sslmode=require" },
      { database: { migrationUrl: "postgres://u:p@db.acme.example/db?sslmode=verify-full" } },
      ACME,
      { ...OWNER_ENV, LOCKSMITH_DATABASE_URL_UNPOOLED: "postgres://u:p@db.acme.example/db?sslmode=require" },
      { database: { migrationUrl: "postgres://u:p@db.acme.example/other?sslmode=require" } },
    ],
  ];
  for (const [key, sameFile, sameEnv, sameCode, otherFile, otherEnv, otherCode] of pairs) {
    assert.deepEqual(rules(read(sameFile, sameEnv, sameCode)), [], `${key}: same`);
    const conflict = read(otherFile, otherEnv, otherCode);
    assert.deepEqual(rules(conflict), ["V23"], `${key}: different`);
    assert.ok(!("thrown" in conflict) && !conflict.on && conflict.problems.some((problem) => problem.setting === key), key);
  }
});

test("each part may hold only the keys whose homes include it", () => {
  // The settings file: a secret-class key is V22, another key without the file home V19, and under relax V18.
  for (const [file, rule] of [
    [{ ...ACME, database: { url: BASE_ENV.LOCKSMITH_DATABASE_URL } }, "V22"],
    [{ ...GOOGLE_SITE, google: { link: true, clientSecret: "x" } }, "V22"],
    [{ ...ACME, baseURL: "https://acme.example" }, "V19"],
    [{ ...ACME, twoFactor: { totp: {} } }, "V19"],
    [{ ...ACME, onInvalid: "throw" }, "V19"],
    [{ ...GOOGLE_SITE, google: { link: true, name: "x" } }, "V19"],
    [{ ...ACME, limits: { signIn: { perDay: 5 } } }, "V19"],
    [{ ...ACME, limits: { login: { perHour: 5 } } }, "V19"],
    [{ ...ACME, pages: "/sign-in" }, "V19"],
    [{ ...ACME, copy: { invite: "Hello" } }, "V19"],
    [{ ...ACME, relax: true }, "V18"],
  ] as const) {
    assert.deepEqual(rules(read(file, { ...OWNER_ENV, ...("google" in file ? GOOGLE_ENV : {}) })), [rule], JSON.stringify(file));
  }
  // Code: a key without the code home is V19, and V18 under relax.
  const codes: [Record<string, unknown>, string][] = [
    [{ siteName: "Acme" }, "V19"],
    [{ roles: ["member"] }, "V19"],
    [{ relax: { passwordMinLength: 8 } }, "V18"],
    [{ copy: {} }, "V19"],
    [{ unknown: true }, "V19"],
  ];
  for (const [code, rule] of codes) {
    assert.deepEqual(rules(read(ACME, OWNER_ENV, code as CodeConfig)), [rule], JSON.stringify(code));
  }
  assert.deepEqual(rules(read(ACME, OWNER_ENV, { twoFactor: null, onEvent: undefined })), []);
  assert.deepEqual(rules(read({ ...ACME, owner: null }, OWNER_ENV)), ["V19"]);
  assert.deepEqual(rules(read(ACME, OWNER_ENV, "code" as never)), ["V19"]);
  // A Mailer passed as mail itself is told where it goes.
  const misplaced = read(ACME, OWNER_ENV, { mail: mailer } as never);
  assert.ok(!("thrown" in misplaced) && !misplaced.on);
  assert.deepEqual(misplaced.problems, [{ rule: "V19", setting: "mail.send", reason: "isn't a config key: a Mailer goes in mail.transport" }]);
});

test("a dotted name is one key, so it is unknown at any level, and V18 only inside relax", () => {
  const unknown = "isn't a config key";
  const rows: [Record<string, unknown>, CodeConfig, string, string][] = [
    [{ ...ACME, "knownBrowser.epoch": 2 }, {}, "V19", "knownBrowser.epoch"],
    [{ ...ACME, "limits.signIn": { perHour: 5 } }, {}, "V19", "limits.signIn"],
    [{ ...ACME, limits: { "signIn.perHour": 5 } }, {}, "V19", "limits.signIn.perHour"],
    [{ ...ACME, "limits.signIn.knownBrowserTotalPerHour": 7 }, {}, "V19", "limits.signIn.knownBrowserTotalPerHour"],
    [{ ...ACME, "relax.cookieDomain": "acme.example" }, {}, "V19", "relax.cookieDomain"],
    [{ ...ACME, relax: { "cookieDomain.x": "acme.example" } }, {}, "V18", "relax.cookieDomain.x"],
    [{ ...ACME, "oidc.basePath": "/oidc" }, {}, "V19", "oidc.basePath"],
    // Given nested as well, the dotted name is still its own key, not a second part.
    [{ ...ACME, knownBrowser: { epoch: 2 }, "knownBrowser.epoch": 3 }, {}, "V19", "knownBrowser.epoch"],
    [ACME, { "database.url": BASE_ENV.LOCKSMITH_DATABASE_URL } as never, "V19", "database.url"],
  ];
  for (const [file, code, rule, setting] of rows) {
    const result = read(file, OWNER_ENV, code);
    assert.ok(!("thrown" in result) && !result.on, setting);
    assert.deepEqual(result.problems, [{ rule, setting, reason: unknown }], JSON.stringify(file));
  }
});

test("a problem shows its setting with \\ and every character outside printable ASCII escaped, so it stays one line, off or thrown", () => {
  const forged = "x\nLocksmith config is invalid:\nsecret: forged";
  const file = { ...ACME, [forged]: 1, "e\u007f": 1, roles: [{ name: "member", "a\u2028b": 1 }, "owner"], copy: { "c\\d\u0000": "x" } };
  const escaped = [
    ["V19", "x\\u000aLocksmith config is invalid:\\u000asecret: forged"],
    ["V19", "e\\u007f"],
    ["V19", "roles[0].a\\u2028b"],
    ["V19", "copy.c\\\\d\\u0000"],
    ["V19", "twoFactor.totp.t\\u000du"],
  ];
  const twoFactor = { totp: { "t\ru": 1 } } as never;
  const off = read(file, OWNER_ENV, { twoFactor });
  assert.ok(!("thrown" in off) && !off.on);
  assert.deepEqual(
    off.problems.map(({ rule, setting }) => [rule, setting]),
    escaped,
  );
  const thrown = read(file, OWNER_ENV, { onInvalid: "throw", twoFactor });
  assert.ok("thrown" in thrown);
  assert.deepEqual(
    thrown.thrown.problems.map(({ rule, setting }) => [rule, setting]),
    escaped,
  );
  assert.match(thrown.thrown.message, /^[ -~]+(\n[ -~]+){5}$/);
});

test("the required keys, and database.url not required next to a consumer pool", () => {
  const without = (name: keyof typeof BASE_ENV) => readConfig({ file: ACME, env: fromEnv({ ...BASE_ENV, ...OWNER_ENV, [name]: "" }) });
  for (const name of ["LOCKSMITH_BASE_URL", "LOCKSMITH_SECRET", "LOCKSMITH_DATABASE_URL"] as const) assert.deepEqual(rules(without(name)), ["V10"], name);
  assert.deepEqual(rules(read({}, OWNER_ENV)), ["V12"]);
  const consumer = readConfig({ file: ACME, env: fromEnv({ ...BASE_ENV, ...OWNER_ENV, LOCKSMITH_DATABASE_URL: "" }), code: { relax: { consumerDatabase: pool } } });
  const { settings, relaxations } = started(consumer);
  assert.equal(settings.database.url, null);
  assert.equal(settings.database.consumer?.reveal(), pool);
  assert.deepEqual(relaxations, ["consumerDatabase"]);
  assert.deepEqual(rules(read(ACME, OWNER_ENV, { relax: { consumerDatabase: {} as never } })), ["V18"]);
});

test("an empty env value counts as unset, and the env part keeps only the names Locksmith reads, however it is built", () => {
  assert.deepEqual(rules(read(ACME, { LOCKSMITH_OWNER_EMAIL: "", BETTER_AUTH_SECRETS: "" })), []);
  assert.deepEqual(rules(read(ACME, { BETTER_AUTH_TRUSTED_ORIGINS: "https://x.example" })), ["V11"]);
  const empty = ["LOCKSMITH_OIDC_CLIENTS", "LOCKSMITH_ALERT_TO", "LOCKSMITH_SMTP_HOST", "BETTER_AUTH_SECRETS"].map((name): [string, string] => [name, ""]);
  const built = new EnvPart(new Map([...Object.entries({ ...BASE_ENV, ...OWNER_ENV }), ...empty, ["PATH", "/usr/bin"]]));
  assert.deepEqual(built.names(), ["LOCKSMITH_BASE_URL", "LOCKSMITH_DATABASE_URL", "LOCKSMITH_OWNER_EMAIL", "LOCKSMITH_SECRET"]);
  started(readParts({ file: ACME, env: built }));
});

test("a started config carries the values the fingerprint leaves out: both database URLs, poolMax, onEvent and SMTP secure", () => {
  const onEvent = () => {};
  const pooled = "postgres://u:p@db.acme.example/app?sslmode=require";
  const unpooled = "postgres://u:p@direct.acme.example/app?sslmode=verify-full";
  const given = started(read({ ...ACME, database: { poolMax: 7 } }, { ...OWNER_ENV, LOCKSMITH_DATABASE_URL: pooled, LOCKSMITH_DATABASE_URL_UNPOOLED: unpooled }, { onEvent })).settings;
  assert.equal(given.database.url?.reveal(), "postgres://u:p@db.acme.example/app?sslmode=verify-full");
  assert.equal(given.database.migrationUrl?.reveal(), unpooled);
  assert.equal(given.database.poolMax, 7);
  assert.equal(given.onEvent, onEvent);
  const defaults = started(read(ACME, OWNER_ENV)).settings;
  assert.equal(defaults.database.url?.reveal(), BASE_ENV.LOCKSMITH_DATABASE_URL);
  assert.deepEqual([defaults.database.migrationUrl, defaults.database.poolMax, defaults.onEvent], [null, 5, null]);
  const { LOCKSMITH_SMTP_SECURE: _, ...unsecured } = SMTP_ENV;
  // SECURE=false is pinned with the whole transport below.
  for (const [env, secure] of [[{ ...SMTP_ENV, LOCKSMITH_SMTP_SECURE: "true" }, true], [unsecured, null]] as const) {
    const { transport } = started(read(ACME, { ...OWNER_ENV, ...env })).settings.mail;
    assert.equal(transport?.kind === "smtp" && transport.secure, secure, String(secure));
  }
});

test("V11 also reads the process env Better Auth reads, whatever the parts hold", () => {
  const code = { baseURL: BASE_ENV.LOCKSMITH_BASE_URL, secret: BASE_ENV.LOCKSMITH_SECRET, database: { url: BASE_ENV.LOCKSMITH_DATABASE_URL } };
  for (const name of ["BETTER_AUTH_SECRETS", "BETTER_AUTH_TRUSTED_ORIGINS"]) {
    assert.equal(process.env[name], undefined, name);
    try {
      process.env[name] = name === "BETTER_AUTH_SECRETS" ? "1:another-better-auth-secret-0123456789" : "https://x.example";
      // Code only, and an env part built from another object.
      for (const result of [readParts({ file: { ...ACME, owner: { email: "owner@acme.example" } }, code }), read(ACME, OWNER_ENV)]) {
        assert.ok(!("thrown" in result) && !result.on, name);
        assert.deepEqual(result.problems, [{ rule: "V11", setting: name, reason: "must not be set: Better Auth would read it" }]);
      }
      process.env[name] = "";
      started(readParts({ file: { ...ACME, owner: { email: "owner@acme.example" } }, code }));
    } finally {
      delete process.env[name];
    }
  }
});

test("onInvalid: off leaves the config off, throw throws every problem, any other value is V19 and throws", () => {
  const off = read(ACME, { LOCKSMITH_BASE_URL: "http://acme.example" });
  assert.ok(!("thrown" in off) && !off.on);
  assert.deepEqual(rules(off), ["V10"]);
  const thrown = read(ACME, { LOCKSMITH_BASE_URL: "http://acme.example" }, { onInvalid: "throw" });
  assert.ok("thrown" in thrown);
  assert.deepEqual(rules(thrown), ["V10"]);
  const bad = read(ACME, OWNER_ENV, { onInvalid: "loud" as never });
  assert.ok("thrown" in bad);
  assert.deepEqual(rules(bad), ["V19"]);
  // V28 alone, under either, and with no code part at all. An onInvalid that fails its rule throws there too.
  assert.ok(!("thrown" in read("{", OWNER_ENV)));
  assert.ok("thrown" in read("{", OWNER_ENV, { onInvalid: "throw" }));
  assert.deepEqual(rules(read("{", OWNER_ENV, { onInvalid: "loud" as never })), ["V28"]);
  assert.ok("thrown" in read("{", OWNER_ENV, { onInvalid: "loud" as never }));
  assert.equal(readConfig({ file: parseSettingsFile("{"), env: fromEnv(BASE_ENV) }).on, false);
  assert.equal(readConfig({ file: { siteName: "Acme", invites: { days: 8 } }, env: fromEnv({ ...BASE_ENV, ...OWNER_ENV }) }).on, false);
});

test("V24: any oidc part makes the config reader throw a LocksmithConfigError, also under onInvalid off", () => {
  const parts: [string, Record<string, unknown>, Record<string, string>, Record<string, unknown>][] = [
    ["the file block", { ...ACME, oidc: {} }, {}, {}],
    ["a file block that isn't an object", { ...ACME, oidc: true }, {}, {}],
    ["an env name", ACME, { LOCKSMITH_OIDC_SIGNING_KEY: "x" }, {}],
    ["any LOCKSMITH_OIDC_ name", ACME, { LOCKSMITH_OIDC_ISSUER: "x" }, {}],
    ["code", ACME, {}, { oidc: { clients: "[]" } }],
  ];
  for (const [what, file, env, code] of parts) {
    for (const onInvalid of [undefined, "off", "throw"] as const) {
      assert.throws(
        () => readConfig({ file, env: fromEnv({ ...BASE_ENV, ...OWNER_ENV, ...env }), code: { ...code, ...(onInvalid === undefined ? {} : { onInvalid }) } as CodeConfig }),
        (error) => error instanceof LocksmithConfigError && error.problems.some((problem) => problem.rule === "V24") && /the OIDC provider is Kotlin-only in this version/.test(error.message),
        `${what}, onInvalid ${onInvalid}`,
      );
    }
  }
  // It lists the other problems with it, V26 included.
  const thrown = read({ ...ACME, oidc: { basePath: "/sign-in" } }, OWNER_ENV);
  assert.deepEqual(rules(thrown), ["V24", "V26"]);
});

test("V28 is the only rule that runs on a file that isn't strict JSON, so an oidc part in the env or code doesn't throw there", () => {
  for (const [env, code] of [
    [{ LOCKSMITH_OIDC_SIGNING_KEY: "x" }, {}],
    [{}, { oidc: {} }],
  ] as const) {
    const off = read('{"siteName":"Acme","oidc":{}', { ...OWNER_ENV, ...env }, code as CodeConfig);
    assert.ok(!("thrown" in off) && !off.on);
    assert.deepEqual(off.problems, [{ rule: "V28", setting: "settings file", reason: "isn't strict JSON: UTF-8 without a BOM, one object, no key twice, nothing after it, at most 64 levels deep" }]);
    const thrown = read("{", { ...OWNER_ENV, ...env }, { ...code, onInvalid: "throw" } as CodeConfig);
    assert.ok("thrown" in thrown);
    assert.deepEqual(rules(thrown), ["V28"]);
  }
});

test("mail is a Mailer in code, or the SMTP env with its adapter resolving; the adapter is only resolved, and only with the SMTP env", () => {
  const openPassword = { ...ACME, signUp: ["password"] };
  // The one read that resolves emailjs for real.
  assert.equal(smtpAdapterPresent(), true);
  const smtp = started(readConfig({ file: openPassword, env: fromEnv({ ...BASE_ENV, ...SMTP_ENV }) }));
  assert.deepEqual({ ...smtp.settings.mail.transport, password: undefined }, { kind: "smtp", host: "127.0.0.1", port: 2525, user: "locksmith", password: undefined, from: "sign-in@acme.example", secure: false });
  // Only a missing package counts as absent; a resolver that can't run throws.
  const throwing = (error: Error) => () => {
    throw error;
  };
  assert.equal(smtpAdapterPresent(throwing(Object.assign(new Error("Cannot find package 'emailjs'"), { code: "ERR_MODULE_NOT_FOUND" }))), false);
  const broken = new TypeError("import.meta.resolve is not a function");
  assert.throws(() => smtpAdapterPresent(throwing(broken)), broken);
  // SMTP env set, adapter missing: no mail. V2 and V6 name the adapter, and a site that needs no mail starts with no transport.
  const missing = { smtpAdapterPresent: () => false };
  const reason = "needs mail: the SMTP env is set, but the SMTP adapter, emailjs, isn't installed";
  const v2 = readConfig({ file: openPassword, env: fromEnv({ ...BASE_ENV, ...SMTP_ENV }) }, missing);
  assert.deepEqual(!v2.on && v2.problems, [{ rule: "V2", setting: "signUp", reason: `password sign-up ${reason}` }]);
  const v6 = readConfig({ file: ACME, env: fromEnv({ ...BASE_ENV, ...OWNER_ENV, ...SMTP_ENV, LOCKSMITH_ALERT_TO: "a@acme.example" }) }, missing);
  assert.deepEqual(!v6.on && v6.problems, [{ rule: "V6", setting: "alerts.to", reason }]);
  assert.equal(started(readConfig({ file: ACME, env: fromEnv({ ...BASE_ENV, ...OWNER_ENV, ...SMTP_ENV }) }, missing)).settings.mail.transport, null);
  const noSmtp = readConfig({ file: ACME, env: fromEnv({ ...BASE_ENV, ...OWNER_ENV, LOCKSMITH_ALERT_TO: "a@acme.example" }) }, missing);
  assert.deepEqual(!noSmtp.on && noSmtp.problems, [{ rule: "V6", setting: "alerts.to", reason: "needs mail" }]);
  let asked = 0;
  const counting = { smtpAdapterPresent: () => ++asked > 0 };
  const withMailer = started(readConfig({ file: openPassword, env: fromEnv(BASE_ENV), code: { mail: { transport: mailer } } }, counting));
  assert.equal(asked, 0);
  assert.equal(withMailer.settings.mail.transport?.kind, "mailer");
  assert.deepEqual(rules(read(openPassword, {}, { mail: { transport: {} as never } })), ["V10"]);
  // Half an SMTP env never starts; each name keeps its own rule.
  assert.deepEqual(rules(read(ACME, { ...OWNER_ENV, LOCKSMITH_SMTP_USER: "locksmith" })), ["V10"]);
  const { LOCKSMITH_SMTP_PASSWORD: _, ...withoutPassword } = SMTP_ENV;
  assert.deepEqual(rules(read(ACME, { ...OWNER_ENV, ...withoutPassword })), ["V10"]);
  for (const user of ["locksmith\uFFFD", "locksmith\uD800"]) assert.deepEqual(rules(read(ACME, { ...OWNER_ENV, ...SMTP_ENV, LOCKSMITH_SMTP_USER: user })), ["V10"], user);
  assert.deepEqual(rules(read(ACME, { ...OWNER_ENV, ...SMTP_ENV, LOCKSMITH_MAIL_FROM: "sign-in@acme-.example" })), ["V10"]);
  assert.deepEqual(rules(read(ACME, { ...OWNER_ENV, ...SMTP_ENV, LOCKSMITH_SMTP_PORT: "0" })), ["V14"]);
});

test("trustProxyHops auto resolves once: 1 when VERCEL is set, else 0, and the fingerprint keeps auto", () => {
  const vercel = started(read(ACME, { ...OWNER_ENV, VERCEL: "1" }));
  const plain = started(read(ACME, OWNER_ENV));
  assert.equal(vercel.settings.network.hops, 1);
  assert.equal(plain.settings.network.hops, 0);
  assert.equal(vercel.settings.network.trustProxyHops, "auto");
  assert.equal(vercel.fingerprint, plain.fingerprint);
  assert.equal(started(read({ ...ACME, network: { trustProxyHops: 2 } }, { ...OWNER_ENV, VERCEL: "1" })).settings.network.hops, 2);
});

test("allowedHosts defaults to baseURL's host with its port, and the relaxations come sorted", () => {
  assert.deepEqual(started(read(ACME, { ...OWNER_ENV, LOCKSMITH_BASE_URL: "https://Acme.example:8443/" })).settings.network.allowedHosts, ["acme.example:8443"]);
  assert.deepEqual(started(read(ACME, OWNER_ENV)).settings.network.allowedHosts, ["acme.example"]);
  const relaxed = started(
    read({ ...ACME, relax: { sessionMaxAgeSeconds: 86400, extraTrustedOrigins: ["https://b.example"], cookieDomain: "acme.example" } }, { ...OWNER_ENV, LOCKSMITH_DATABASE_URL: "" }, { relax: { consumerDatabase: pool } }),
  );
  assert.deepEqual(relaxed.relaxations, ["consumerDatabase", "cookieDomain", "extraTrustedOrigins", "sessionMaxAgeSeconds"]);
});

test("a settings object passed in code meets every rule but V28 and the integer rule's text part", () => {
  assert.deepEqual(rules(readConfig({ file: { ...ACME, selfInviteMinutes: 60.0 }, env: fromEnv({ ...BASE_ENV, ...OWNER_ENV }) })), []);
  assert.deepEqual(rules(readConfig({ file: parseSettingsFile('{"siteName":"Acme","selfInviteMinutes":60.0}'), env: fromEnv({ ...BASE_ENV, ...OWNER_ENV }) })), ["V14"]);
  assert.deepEqual(rules(readConfig({ file: { ...ACME, secret: BASE_ENV.LOCKSMITH_SECRET }, env: fromEnv({ ...BASE_ENV, ...OWNER_ENV }) })), ["V22"]);
  assert.deepEqual(rules(readConfig({ file: [] as never, env: fromEnv({ ...BASE_ENV, ...OWNER_ENV }) })), ["V12", "V19"]);
});

test("the TOTP module's options: requiredFor (V25), setup (V16), issuer (V12), and no other key", () => {
  assert.deepEqual(rules(read(ACME, OWNER_ENV, { twoFactor: totp({ requiredFor: ["owner", "owner"] }) })), ["V25"]);
  assert.deepEqual(rules(read(ACME, OWNER_ENV, { twoFactor: totp({ setup: "always" as never }) })), ["V16"]);
  assert.deepEqual(rules(read(ACME, OWNER_ENV, { twoFactor: totp({ issuer: "Acme: TOTP" }) })), ["V12"]);
  assert.deepEqual(rules(read(ACME, OWNER_ENV, { twoFactor: { totp: { requiredFor: ["owner"], period: 30 } } as never })), ["V19"]);
  assert.deepEqual(rules(read(ACME, OWNER_ENV, { twoFactor: { webauthn: {} } as never })), ["V19"]);
  const { settings } = started(read(ACME, OWNER_ENV, { twoFactor: totp({ requiredFor: ["owner", "member"], setup: "at-sign-in", issuer: "Acme Sign-in" }) }));
  assert.deepEqual(settings.twoFactor, { totp: { requiredFor: ["owner", "member"], setup: "at-sign-in", issuer: "Acme Sign-in" } });
});
