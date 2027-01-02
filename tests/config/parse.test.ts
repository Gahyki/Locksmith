import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as z from "zod";
import { databaseUrlOf, isAccountEmail, isHost, isNewEmail, originOf, slug, wellFormed } from "../../src/config/parse.js";
import { GOOGLE_ENV, OWNER_ENV, read, rules, started } from "../helpers/config.js";

const vector = (name: string) => JSON.parse(readFileSync(new URL(`../../contract/vectors/${name}`, import.meta.url), "utf8"));

test("surrogate refusal: every vector, by the string rule and through a key that takes any text, from the file object, its text and the env", () => {
  const { cases } = vector("surrogate-refusal.json") as { cases: { name: string; utf16: number[]; refused: boolean }[] };
  assert.ok(cases.some((item) => item.refused) && cases.some((item) => !item.refused));
  const file = { siteName: "Acme", signIn: ["password", "google"], google: { link: true } };
  for (const { name, utf16, refused } of cases) {
    const value = String.fromCharCode(...utf16);
    assert.equal(wellFormed(value), !refused, name);
    // google.clientId's only rule is a length, and an ASCII letter in front can't pair with a surrogate.
    const clientId = `id-${value}`;
    const { LOCKSMITH_GOOGLE_CLIENT_SECRET } = GOOGLE_ENV;
    const object = { ...file, google: { ...file.google, clientId } };
    for (const result of [
      read(object, { ...OWNER_ENV, LOCKSMITH_GOOGLE_CLIENT_SECRET }),
      read(JSON.stringify(object), { ...OWNER_ENV, LOCKSMITH_GOOGLE_CLIENT_SECRET }),
      read(file, { ...OWNER_ENV, ...GOOGLE_ENV, LOCKSMITH_GOOGLE_CLIENT_ID: clientId }),
    ]) {
      assert.deepEqual(rules(result), refused ? ["V4"] : [], name);
    }
  }
});

test("email: both rules give every vector, the account rule is zod's z.email(), and only plain ASCII passes", () => {
  const { cases } = vector("email.json") as { cases: { email: string; account: boolean; newEmail: boolean; why: string }[] };
  for (const { email, account, newEmail, why } of cases) {
    assert.equal(isAccountEmail(email), account, why);
    assert.equal(z.email().safeParse(email).success, account, why);
    assert.equal(isNewEmail(email), newEmail, why);
  }
  assert.ok(isAccountEmail("ana@acme.co") && isNewEmail("ana@acme.co"));
  for (const email of ["ana@acme.example\n", " ana@acme.example", "ana@acme.exampl\u212A", "\u00e1na@acme.example"]) {
    assert.ok(!isAccountEmail(email) && !isNewEmail(email), JSON.stringify(email));
  }
});

test("the integer rule on the file's number text and on env text, and nothing is trimmed", () => {
  // [text, its verdict as invites.days (1-7) in the file's text, as LOCKSMITH_TRUST_PROXY_HOPS (0-10)]
  for (const [text, file, env] of [
    ["7", [], []],
    ["0", ["V14"], []],
    ["07", ["V28"], ["V14"]],
    ["7.0", ["V14"], ["V14"]],
    ["7e0", ["V14"], ["V14"]],
    ["-7", ["V14"], ["V14"]],
    [" 7", [], ["V14"]],
    ["1000000000", ["V14"], ["V14"]],
  ] as const) {
    assert.deepEqual(rules(read(`{"siteName":"Acme","invites":{"days":${text}}}`, OWNER_ENV)), file, `file ${text}`);
    assert.deepEqual(rules(read({ siteName: "Acme" }, { ...OWNER_ENV, LOCKSMITH_TRUST_PROXY_HOPS: text })), env, `env ${text}`);
  }
  assert.deepEqual(rules(read('{"siteName":"Acme","limits":{"signIn":{"perMinute":999999999}}}', OWNER_ENV)), []);
  // -1 and ten digits in the object fail the integer rule, as their text does, not only the range.
  for (const file of [
    '{"siteName":"Acme","invites":{"days":-1}}',
    { siteName: "Acme", invites: { days: -1 } },
    '{"siteName":"Acme","knownBrowser":{"epoch":1000000000}}',
    { siteName: "Acme", knownBrowser: { epoch: 1_000_000_000 } },
  ]) {
    const result = read(file, OWNER_ENV);
    assert.ok("on" in result && !result.on);
    assert.deepEqual(result.problems.map(({ reason }) => reason), ["must be a whole number written in at most nine digits, with no leading zero"], JSON.stringify(file));
  }
  assert.deepEqual(rules(read({ siteName: "Acme", invites: { days: 7.5 } }, OWNER_ENV)), ["V14"]);
  assert.deepEqual(rules(read({ siteName: "Acme", invites: { days: "7" } }, OWNER_ENV)), ["V14"]);
  assert.deepEqual(rules(read({ siteName: "Acme" }, { ...OWNER_ENV, LOCKSMITH_TRUST_PROXY_HOPS: "auto" })), []);
  // trustProxyHops takes auto as well, and its reason says so.
  for (const [file, env] of [
    [{}, { LOCKSMITH_TRUST_PROXY_HOPS: "AUTO" }],
    [{}, { LOCKSMITH_TRUST_PROXY_HOPS: "auto " }],
    [{}, { LOCKSMITH_TRUST_PROXY_HOPS: "01" }],
    [{}, { LOCKSMITH_TRUST_PROXY_HOPS: "11" }],
    [{ network: { trustProxyHops: "Auto" } }, {}],
    [{ network: { trustProxyHops: 11 } }, {}],
  ] as const) {
    const result = read({ siteName: "Acme", ...file }, { ...OWNER_ENV, ...env });
    assert.ok("on" in result && !result.on);
    const setting = "LOCKSMITH_TRUST_PROXY_HOPS" in env ? "LOCKSMITH_TRUST_PROXY_HOPS" : "network.trustProxyHops";
    assert.deepEqual(result.problems, [{ rule: "V14", setting, reason: "must be auto or a whole number from 0 to 10, with no leading zero" }], JSON.stringify([file, env]));
  }
  assert.deepEqual(rules(read({ siteName: "Acme" }, { LOCKSMITH_OWNER_EMAIL: " owner@acme.example" })), ["V9"]);
  assert.equal(started(read({ siteName: " Acme " }, OWNER_ENV)).settings.siteName, " Acme ");
});

test("booleans are exactly true or false, and lists hold no value twice", () => {
  const smtp = (secure: string) => ({ ...OWNER_ENV, LOCKSMITH_SMTP_HOST: "127.0.0.1", LOCKSMITH_SMTP_PORT: "2525", LOCKSMITH_SMTP_USER: "u", LOCKSMITH_SMTP_PASSWORD: "p", LOCKSMITH_MAIL_FROM: "a@acme.example", LOCKSMITH_SMTP_SECURE: secure });
  assert.deepEqual(rules(read({ siteName: "Acme" }, smtp("true"))), []);
  for (const secure of ["TRUE", "1", "yes"]) assert.deepEqual(rules(read({ siteName: "Acme" }, smtp(secure))), ["V10"], secure);
  assert.deepEqual(rules(read({ siteName: "Acme", mail: { notifyAccount: "false" } }, OWNER_ENV)), ["V19"]);
  assert.deepEqual(rules(read({ siteName: "Acme", signUp: ["invite", "invite"] }, OWNER_ENV)), ["V1"]);
  assert.deepEqual(rules(read({ siteName: "Acme" }, { ...OWNER_ENV, LOCKSMITH_ALLOWED_HOSTS: "acme.example,acme.example" })), ["V10"]);
  assert.deepEqual(rules(read({ siteName: "Acme" }, { ...OWNER_ENV, LOCKSMITH_ALLOWED_HOSTS: "acme.example, www.acme.example" })), ["V10"]);
});

test("baseURL's rule and the origin it is read as", () => {
  for (const [text, origin] of [
    ["https://acme.example", "https://acme.example"],
    ["HTTPS://ACME.example/", "https://acme.example"],
    ["https://acme.example:443", "https://acme.example"],
    ["https://acme.example:8443/", "https://acme.example:8443"],
    ["https://acme.example:65535", "https://acme.example:65535"],
    ["http://localhost:3001", "http://localhost:3001"],
    ["http://127.0.0.1:80", "http://127.0.0.1"],
    ["http://[::1]:3001", "http://[::1]:3001"],
    ["http://app.localhost", "http://app.localhost"],
  ] as const) {
    assert.equal(originOf(text), origin, text);
  }
  for (const text of [
    "http://acme.example",
    "http://localhost.example",
    "https://acme.example//",
    "https://acme.example/app",
    "https://acme.example?x=1",
    "https://acme.example#x",
    "https://user@acme.example",
    "https://acme.example:0",
    "https://acme.example:0443",
    "https://acme.example:65536",
    "https://acme..example",
    "https://acme.example.",
    "https://ac\u212Ame.example",
    "http://xlocalhost",
    "ftp://acme.example",
    "acme.example",
  ]) {
    assert.equal(originOf(text), undefined, text);
  }
  for (const [host, ok] of [
    ["acme.example", true],
    ["acme.example:8443", true],
    ["acme.example:65535", true],
    ["[::1]:3001", true],
    ["Acme.example", false],
    ["acme.example:65536", false],
    ["acme.example:", false],
    ["", false],
  ] as const) {
    assert.equal(isHost(host), ok, host);
  }
});

test("baseURL's host, when it ends in a number, only as the URL standard writes it out: the host a browser sends", () => {
  for (const [host, sent] of [
    ["10.0.0.1", true],
    ["0.0.0.0", true],
    ["192.168.100.250", true],
    ["255.255.255.255", true],
    ["1.a", true],
    ["a.0xg", true],
    ["app.acme.web3", true],
    ["127.1", false],
    ["2130706433", false],
    ["0177.0.0.1", false],
    ["10.0x1", false],
    ["10.0.0.01", false],
    ["256.0.0.1", false],
    ["a.1", false],
    ["a.0x", false],
    ["a.1.2.3.4", false],
    ["1.2.3.4.5", false],
  ] as const) {
    const text = `https://${host}`;
    assert.equal(URL.canParse(text) && new URL(text).hostname === host, sent, `the URL standard on ${host}`);
    assert.equal(originOf(text), sent ? text : undefined, host);
  }
});

test("database.url's rule: loopback as given, a remote host only with verified TLS, require read as verify-full, two parameters", () => {
  assert.deepEqual(databaseUrlOf("postgres://u:p@127.0.0.1:5432/db"), { url: "postgres://u:p@127.0.0.1:5432/db" });
  assert.deepEqual(databaseUrlOf("postgresql://u:p@localhost/db?sslmode=disable"), { url: "postgresql://u:p@localhost/db?sslmode=disable" });
  assert.deepEqual(databaseUrlOf("postgres://u:p@db.example/db?sslmode=require&channel_binding=require"), {
    url: "postgres://u:p@db.example/db?sslmode=verify-full&channel_binding=require",
  });
  assert.deepEqual(databaseUrlOf("postgres://u:p@db.example/db?sslmode=verify-full"), { url: "postgres://u:p@db.example/db?sslmode=verify-full" });
  for (const text of [
    "postgres://u:p@db.example/db",
    "postgres://u:p@db.example/db?sslmode=prefer",
    "postgres://u:p@db.example/db?sslmode=require&host=127.0.0.1",
    "postgres://u:p@127.0.0.1/db?host=db.example",
    "postgres://u:p@db.example/db?sslmode=require&sslmode=disable",
    "postgres:///db",
    "postgres:///db?sslmode=require",
    "mysql://u:p@127.0.0.1/db",
    "not a url",
  ]) {
    assert.ok("reason" in databaseUrlOf(text), text);
  }
});

test("slug(siteName) as CONTRACT.md defines it", () => {
  assert.equal(slug("Acme: Sign-in"), "acme-sign-in");
  assert.equal(slug("  Acme  "), "acme");
  assert.equal(slug(`${"A".repeat(31)}-B`), "a".repeat(31));
  assert.equal(slug("::"), "");
  assert.deepEqual(rules(read({ siteName: "::" }, OWNER_ENV)), ["V12"]);
  assert.deepEqual(rules(read({ siteName: "!!" }, OWNER_ENV)), ["V12"]);
  assert.equal(started(read({ siteName: "!!", cookiePrefix: "site" }, OWNER_ENV)).settings.cookiePrefix, "site");
});
