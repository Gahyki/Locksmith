import assert from "node:assert/strict";
import { type ConfigResult, type ReadOptions, readConfig } from "../../src/config/compose.js";
import { fromEnv } from "../../src/config/env.js";
import { LocksmithConfigError } from "../../src/config/errors.js";
import { type SettingsFile, parseSettingsFile } from "../../src/config/file.js";
import type { CodeConfig, Mailer, PoolLike } from "../../src/config/types.js";
import { type TotpOptions, totp } from "../../src/totp/module.js";

/** The env every config case starts from, as cases.json writes it. */
export const BASE_ENV = {
  LOCKSMITH_BASE_URL: "https://acme.example",
  LOCKSMITH_SECRET: "contract-case-secret-0123456789-abcdefghij",
  LOCKSMITH_DATABASE_URL: "postgres://locksmith:contract-case@127.0.0.1:5432/locksmith",
};
export const OWNER_ENV = { LOCKSMITH_OWNER_EMAIL: "owner@acme.example" };
export const SMTP_ENV = {
  LOCKSMITH_SMTP_HOST: "127.0.0.1",
  LOCKSMITH_SMTP_PORT: "2525",
  LOCKSMITH_SMTP_USER: "locksmith",
  LOCKSMITH_SMTP_PASSWORD: "contract-case-smtp-password",
  LOCKSMITH_SMTP_SECURE: "false",
  LOCKSMITH_MAIL_FROM: "sign-in@acme.example",
};
export const GOOGLE_ENV = {
  LOCKSMITH_GOOGLE_CLIENT_ID: "contract-case-client-id",
  LOCKSMITH_GOOGLE_CLIENT_SECRET: "contract-case-google-client-secret",
};

export const mailer: Mailer = { send: async () => {} };
export const pool = { connect: async () => ({}), query: async () => ({}) } as unknown as PoolLike;

/** A cases.json case's code part on TypeScript. Kotlin's Oidc() option has no TypeScript form, so code.oidc is left out. */
export function codeOf(code: { twoFactor: { totp: TotpOptions } | null; mailer: boolean; consumerDatabase: boolean }): CodeConfig {
  return {
    ...(code.twoFactor === null ? {} : { twoFactor: totp(code.twoFactor.totp) }),
    ...(code.mailer ? { mail: { transport: mailer } } : {}),
    ...(code.consumerDatabase ? { relax: { consumerDatabase: pool } } : {}),
  };
}

export type Read = ConfigResult | { thrown: LocksmithConfigError };

/** readConfig over a file (an object, or text read as readSettingsFile reads it), env names and a code part. */
export function read(file: Record<string, unknown> | string | SettingsFile, env: Record<string, string> = {}, code: CodeConfig = {}, options: ReadOptions = {}): Read {
  try {
    return readConfig({ file: typeof file === "string" ? parseSettingsFile(file) : file, env: fromEnv({ ...BASE_ENV, ...env }), code }, options);
  } catch (error) {
    assert.ok(error instanceof LocksmithConfigError, String(error));
    return { thrown: error };
  }
}

/** The sorted V-ids a read reports as problems (thrown or off), [] when it starts. */
export function rules(result: Read): string[] {
  const problems = "thrown" in result ? result.thrown.problems : result.on ? [] : result.problems;
  return [...new Set(problems.map((problem) => problem.rule))].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}

/** The started config, failing the test when it is off or throws. */
export function started(result: Read) {
  assert.ok(!("thrown" in result) && result.on, JSON.stringify(result));
  return result;
}
