import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { ConfigParts } from "../../src/config/compose.js";
import { fromEnv } from "../../src/config/env.js";
import { parseSettingsFile } from "../../src/config/file.js";
import { effectiveOf } from "../../src/config/fingerprint.js";
import { type ConfigCase, codeOf, contractCases, OWNER_ENV, read, readParts, rulesOf, started } from "../helpers/config.js";

const cases = contractCases();
const options: { readers: { ts: string[] } } = JSON.parse(readFileSync(new URL("../../contract/config/options.json", import.meta.url), "utf8"));

/** The verdict fields these tests read. A field added to cases.json fails the first test until it is read here. */
const READ_FIELDS = ["problems", "settings", "warnings", "routes", "throws"];

/** The distinct settings of a list of problems, sorted, as cases.json's settings gives them. */
const settingsOf = (problems: readonly { setting: string }[]) => [...new Set(problems.map((problem) => problem.setting))].sort();

/** Each way a case's file reaches the TypeScript reader: its text, as readSettingsFile reads it, and, without fileText, the parsed object. */
function partsOf({ input }: ConfigCase): [string, ConfigParts][] {
  const shared = { env: fromEnv(input.env), code: codeOf(input.code) };
  const text: [string, ConfigParts] = ["text", { ...shared, file: parseSettingsFile(input.fileText ?? JSON.stringify(input.file)) }];
  return input.fileText === undefined ? [text, ["object", { ...shared, file: input.file }]] : [text];
}

test("every case in cases.json: TypeScript's problems and their settings as shown, warnings, routes, effective settings and fingerprint", () => {
  let started = 0;
  let refused = 0;
  const reported = new Set<string>();
  for (const item of cases) {
    const expect = item.ts;
    if (expect === null) continue;
    assert.deepEqual(
      Object.keys(expect).filter((field) => !READ_FIELDS.includes(field)),
      [],
      `${item.id}: verdict fields this test doesn't read`,
    );
    for (const [form, parts] of partsOf(item)) {
      const at = `${item.id} (${form})`;
      const result = readParts(parts);
      for (const rule of "thrown" in result ? rulesOf(result.thrown.problems) : rulesOf(result.warnings)) reported.add(rule);
      if (!("thrown" in result) && !result.on) for (const rule of rulesOf(result.problems)) reported.add(rule);
      if (expect.throws) {
        assert.ok("thrown" in result, `${at}: throws`);
        assert.deepEqual(rulesOf(result.thrown.problems), expect.problems, at);
        if (expect.settings !== undefined) assert.deepEqual(settingsOf(result.thrown.problems), expect.settings, at);
        continue;
      }
      assert.ok(!("thrown" in result), `${at}: no throw under onInvalid off`);
      if (expect.problems.length > 0) {
        assert.equal(result.on, false, at);
        if (!result.on) assert.deepEqual(rulesOf(result.problems), expect.problems, at);
        if (!result.on && expect.settings !== undefined) assert.deepEqual(settingsOf(result.problems), expect.settings, at);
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

test("under onInvalid throw every refused case throws, with the same problems and settings", () => {
  for (const item of cases) {
    if (item.ts === null || item.ts.problems.length === 0) continue;
    for (const [form, parts] of partsOf(item)) {
      const result = readParts({ ...parts, code: { ...parts.code, onInvalid: "throw" } });
      assert.ok("thrown" in result, `${item.id} (${form})`);
      assert.deepEqual(rulesOf(result.thrown.problems), item.ts.problems, `${item.id} (${form})`);
      if (item.ts.settings !== undefined) assert.deepEqual(settingsOf(result.thrown.problems), item.ts.settings, `${item.id} (${form})`);
    }
  }
});

test("the only case TypeScript skips is Kotlin's Oidc() option without the block", () => {
  assert.deepEqual(
    cases.filter((item) => item.ts === null).map((item) => item.id),
    ["oidc-option-without-block"],
  );
});

test("the fingerprint records each copy text as its hash, which no case can give until the copy keys arrive", () => {
  const { settings } = started(read({ siteName: "Acme" }, OWNER_ENV));
  const text = "Your link: {link}";
  assert.deepEqual(effectiveOf({ ...settings, copy: { invite: text } }).copy, { invite: createHash("sha256").update(text, "utf8").digest("base64url") });
  assert.deepEqual(effectiveOf(settings).copy, {});
});
