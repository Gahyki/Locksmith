import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { inspect } from "node:util";
import { readConfig } from "../../src/config/compose.js";
import { fromEnv } from "../../src/config/env.js";
import { type ConfigProblem, LocksmithConfigError, problemText } from "../../src/config/errors.js";
import { parseSettingsFile } from "../../src/config/file.js";
import { Redacted } from "../../src/config/redact.js";
import type { Mailer } from "../../src/config/types.js";
import { totp } from "../../src/totp/module.js";
import { codeOf, GOOGLE_ENV, OWNER_ENV, read, SMTP_ENV, started } from "../helpers/config.js";

const SECRETS = {
  LOCKSMITH_SECRET: "redact-test-secret-0123456789-abcdefghijkl",
  LOCKSMITH_DATABASE_URL: "postgres://locksmith:redact-db-password@db.acme.example/locksmith?sslmode=verify-full",
  LOCKSMITH_DATABASE_URL_UNPOOLED: "postgres://locksmith:redact-unpooled-password@db.acme.example/locksmith?sslmode=verify-full",
  LOCKSMITH_GOOGLE_CLIENT_SECRET: "redact-google-client-secret",
};
const SMTP_PASSWORD = "redact-smtp-password";
const secretTexts = ["redact-test-secret", "redact-db-password", "redact-unpooled-password", "redact-google-client-secret", "redact-smtp-password", "redact-mailer-key", "redact-pool-password"];

/** Every way a settings object or one of its parts might be printed. */
function printed(value: unknown) {
  return [inspect(value, { depth: null, showHidden: true }), JSON.stringify(value), String(value), `${value}`].join("\n");
}

test("settings print no secret: the secret, both database URLs, the Google client secret, the SMTP password, the Mailer and the pool", () => {
  const file = { siteName: "Acme", signIn: ["password", "google"], google: { link: true } };
  const env = { ...OWNER_ENV, ...GOOGLE_ENV, ...SECRETS };
  const smtp = started(read(file, { ...env, ...SMTP_ENV, LOCKSMITH_SMTP_PASSWORD: SMTP_PASSWORD }, { twoFactor: totp() }));
  const mailer: Mailer & { key: string } = { key: "redact-mailer-key", send: async () => {} };
  const pool = { password: "redact-pool-password", connect: async () => ({}), query: async () => ({}) };
  const coded = started(read(file, env, { mail: { transport: mailer }, relax: { consumerDatabase: pool as never } }));
  for (const result of [smtp, coded]) {
    const text = [printed(result), printed(result.settings), ...Object.values(result.settings).map(printed), printed(result.settings.database), printed(result.settings.mail)].join("\n");
    for (const secret of secretTexts) assert.ok(!text.includes(secret), secret);
  }
  assert.equal(smtp.settings.secret.reveal(), SECRETS.LOCKSMITH_SECRET);
  assert.equal(smtp.settings.google?.clientSecret.reveal(), SECRETS.LOCKSMITH_GOOGLE_CLIENT_SECRET);
  assert.equal(smtp.settings.mail.transport?.kind === "smtp" && smtp.settings.mail.transport.password.reveal(), SMTP_PASSWORD);
  assert.equal(coded.settings.mail.transport?.kind === "mailer" && coded.settings.mail.transport.mailer.reveal(), mailer);
  assert.equal(coded.settings.database.consumer?.reveal(), pool);
});

test("Redacted and the env part print as [redacted] and env names only", () => {
  const secret = new Redacted("redact-test-secret");
  assert.equal(printed(secret), ['[redacted]', '"[redacted]"', "[redacted]", "[redacted]"].join("\n"));
  const env = fromEnv({ ...SECRETS, LOCKSMITH_SMTP_PASSWORD: SMTP_PASSWORD, PATH: "/usr/bin", LOCKSMITH_OWNER_EMAIL: "owner@acme.example" });
  const text = printed(env);
  for (const secretText of [...secretTexts, "owner@acme.example", "/usr/bin"]) assert.ok(!text.includes(secretText), secretText);
  assert.ok(text.includes("LOCKSMITH_SECRET") && !text.includes("PATH"));
});

test("no problem and no LocksmithConfigError holds a config value", () => {
  type Case = { id: string; input: { file: Record<string, unknown>; fileText?: string; env: Record<string, string>; code: Parameters<typeof codeOf>[0] }; ts: { problems: string[] } | null };
  const { cases } = JSON.parse(readFileSync(new URL("../../contract/config/cases.json", import.meta.url), "utf8")) as { cases: Case[] };
  const strings = (value: unknown): string[] =>
    typeof value === "string" ? [value] : value !== null && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
  let checked = 0;
  for (const { id, input, ts } of cases) {
    if (ts === null || ts.problems.length === 0) continue;
    // Values long enough not to be a word of a reason: secrets, emails, URLs, paths.
    const values = [...Object.values(input.env), ...strings(input.file)].filter((value) => value.length >= 12);
    let problems: readonly ConfigProblem[] = [];
    let message = "";
    try {
      const result = readConfig({ file: parseSettingsFile(input.fileText ?? JSON.stringify(input.file)), env: fromEnv(input.env), code: { ...codeOf(input.code), onInvalid: "throw" } });
      assert.fail(`${id}: ${JSON.stringify(result)}`);
    } catch (error) {
      assert.ok(error instanceof LocksmithConfigError, id);
      problems = error.problems;
      message = error.message;
    }
    const text = [message, ...problems.map(problemText), JSON.stringify(problems)].join("\n");
    for (const value of values) assert.ok(!text.includes(value), `${id}: ${value}`);
    checked += 1;
  }
  assert.ok(checked >= 40, String(checked));
});
