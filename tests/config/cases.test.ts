import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type ConfigParts, type ConfigResult, readConfig } from "../../src/config/compose.js";
import { fromEnv } from "../../src/config/env.js";
import { LocksmithConfigError } from "../../src/config/errors.js";
import { parseSettingsFile } from "../../src/config/file.js";
import { effectiveOf } from "../../src/config/fingerprint.js";
import type { TotpOptions } from "../../src/totp/module.js";
import { codeOf } from "../helpers/config.js";

type Expect = { problems: string[]; warnings?: string[]; routes?: string[]; throws?: boolean; oidcOff?: string[] } | null;
type ConfigCase = {
  id: string;
  input: {
    file: Record<string, unknown>;
    fileText?: string;
    env: Record<string, string>;
    code: { twoFactor: { totp: TotpOptions } | null; mailer: boolean; oidc: boolean; consumerDatabase: boolean };
  };
  effective?: Record<string, unknown>;
  fingerprint?: string;
  ts: Expect;
};

const contract = (path: string) => JSON.parse(readFileSync(new URL(`../../contract/config/${path}`, import.meta.url), "utf8"));
const cases: ConfigCase[] = contract("cases.json").cases;
const options: { readers: { ts: string[] } } = contract("options.json");

/** Each way a case's file reaches the TypeScript reader: its text, as readSettingsFile reads it, and, without fileText, the parsed object. */
function partsOf({ input }: ConfigCase): [string, ConfigParts][] {
  const shared = { env: fromEnv(input.env), code: codeOf(input.code) };
  const text: [string, ConfigParts] = ["text", { ...shared, file: parseSettingsFile(input.fileText ?? JSON.stringify(input.file)) }];
  return input.fileText === undefined ? [text, ["object", { ...shared, file: input.file }]] : [text];
}

const rulesOf = (problems: readonly { rule: string }[]) => [...new Set(problems.map((problem) => problem.rule))].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));

/** The reader's answer, or the problems it threw with. */
function outcome(parts: ConfigParts): { result: ConfigResult } | { thrown: LocksmithConfigError } {
  try {
    return { result: readConfig(parts) };
  } catch (error) {
    assert.ok(error instanceof LocksmithConfigError, String(error));
    return { thrown: error };
  }
}

test("every case in cases.json: TypeScript's problems, warnings, routes, effective settings and fingerprint", () => {
  let started = 0;
  let refused = 0;
  const reported = new Set<string>();
  for (const item of cases) {
    const expect = item.ts;
    if (expect === null) continue;
    for (const [form, parts] of partsOf(item)) {
      const at = `${item.id} (${form})`;
      const got = outcome(parts);
      for (const rule of "thrown" in got ? rulesOf(got.thrown.problems) : rulesOf(got.result.warnings)) reported.add(rule);
      if ("result" in got && !got.result.on) for (const rule of rulesOf(got.result.problems)) reported.add(rule);
      if (expect.throws) {
        assert.ok("thrown" in got, `${at}: throws`);
        assert.deepEqual(rulesOf(got.thrown.problems), expect.problems, at);
        continue;
      }
      assert.ok("result" in got, `${at}: no throw under onInvalid off`);
      const { result } = got;
      if (expect.problems.length > 0) {
        assert.equal(result.on, false, at);
        if (!result.on) assert.deepEqual(rulesOf(result.problems), expect.problems, at);
        refused += 1;
        continue;
      }
      assert.ok(result.on, `${at}: ${result.on ? "" : JSON.stringify(result.problems)}`);
      assert.deepEqual(rulesOf(result.warnings), expect.warnings, at);
      assert.deepEqual(result.derived.routes, expect.routes, at);
      assert.deepEqual(effectiveOf(result.settings), item.effective, at);
      assert.equal(result.fingerprint, item.fingerprint, at);
      started += 1;
    }
  }
  assert.ok(started >= 40 && refused >= 60, `${started} started, ${refused} refused`);
  // So the reader reports every rule options.json gives TypeScript's reader, and no other.
  assert.deepEqual([...reported].sort(), [...options.readers.ts].sort());
});

test("under onInvalid throw every refused case throws, with the same problems", () => {
  for (const item of cases) {
    if (item.ts === null || item.ts.problems.length === 0) continue;
    for (const [form, parts] of partsOf(item)) {
      const got = outcome({ ...parts, code: { ...parts.code, onInvalid: "throw" } });
      assert.ok("thrown" in got, `${item.id} (${form})`);
      assert.deepEqual(rulesOf(got.thrown.problems), item.ts.problems, `${item.id} (${form})`);
    }
  }
});

test("the only case TypeScript skips is Kotlin's Oidc() option without the block", () => {
  assert.deepEqual(
    cases.filter((item) => item.ts === null).map((item) => item.id),
    ["oidc-option-without-block"],
  );
});
