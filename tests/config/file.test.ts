import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseSettingsFile, readSettingsFile } from "../../src/config/file.js";
import { NumberText } from "../../src/config/parse.js";
import { OWNER_ENV, read, rules, started } from "../helpers/config.js";

test("the settings file is strict JSON: CONTRACT.md's refusals are V28 and the rest parses", () => {
  for (const good of ['{"a":1}', ' {"a":[1,{"b":"x"}],"c":60.0} \n', '{"a":{"a":1}}', "{}", '{"a":"\\u00e9\\n","b":[true,false,null]}', '{"a\\"":"\\"\\\\"}']) {
    assert.notEqual(parseSettingsFile(good).value, undefined, good);
  }
  for (const bad of [
    '\uFEFF{"a":1}',
    '{"a":1,"a":2}',
    '{"a":{"b":1,"b":1}}',
    '{"a":1} x',
    '{"a":1} {}',
    "[]",
    '"a"',
    '{"a":1,}',
    "{a:1}",
    '{a"":1}',
    '{"a":"x',
    '{"a":"x\\',
    '{"a":1]',
    '{"a":"\u0001"}',
    '{"a":"\\x"}',
    '{"a":01}',
    '{"a":.5}',
    '{"a":tru}',
    '{"a":1}\u00a0',
    "",
  ]) {
    assert.equal(parseSettingsFile(bad).value, undefined, JSON.stringify(bad));
  }
  // Objects and arrays nest at most 64 deep, the top object included, so the stack never decides between V28 and another rule.
  const nested = (depth: number) => `{"siteName":"Acme","x":${"[".repeat(depth - 1)}${"]".repeat(depth - 1)}}`;
  assert.notEqual(parseSettingsFile(nested(64)).value, undefined);
  assert.notEqual(parseSettingsFile(`{"a":${'{"a":'.repeat(63)}1${"}".repeat(63)}}`).value, undefined);
  assert.deepEqual(rules(read(nested(64), OWNER_ENV)), ["V19"]);
  for (const text of [nested(65), `{"a":${'{"a":'.repeat(64)}1${"}".repeat(64)}}`, nested(1_000_000)]) assert.equal(parseSettingsFile(text).value, undefined);
  assert.deepEqual(rules(read(nested(65), OWNER_ENV)), ["V28"]);
});

test("a string of ten million characters is strict JSON, so its own rule judges it", () => {
  const long = "a".repeat(10_000_000);
  assert.equal(parseSettingsFile(`{"siteName":"${long}"}`).value?.siteName, long);
  assert.deepEqual(rules(read(`{"siteName":"${long}"}`, OWNER_ENV)), ["V12"]);
  assert.deepEqual(rules(read(`{"siteName":"Acme","${long}":1}`, OWNER_ENV)), ["V19"]);
});

test("a number whose text fails the integer rule is kept as its text, and a key named __proto__ stays a key", () => {
  const value = parseSettingsFile('{"a":60,"b":60.0,"c":1e1,"d":-1,"e":1000000000,"__proto__":{"x":1}}').value as Record<string, unknown>;
  assert.equal(value.a, 60);
  for (const [key, text] of [["b", "60.0"], ["c", "1e1"], ["d", "-1"], ["e", "1000000000"]]) assert.deepEqual(value[key], new NumberText(text), key);
  assert.equal(Object.getPrototypeOf(value), Object.prototype);
  assert.deepEqual(Object.keys(value), ["a", "b", "c", "d", "e", "__proto__"]);
  assert.deepEqual(rules(read('{"siteName":"Acme","__proto__":{}}', OWNER_ENV)), ["V19"]);
});

test("readSettingsFile reads the bytes: a BOM or bad UTF-8 is V28, and V28 stands alone", () => {
  const folder = mkdtempSync(join(tmpdir(), "locksmith-settings-"));
  try {
    const file = (name: string, bytes: Uint8Array | string) => {
      writeFileSync(join(folder, name), bytes);
      return readSettingsFile(join(folder, name));
    };
    assert.deepEqual(file("ok.json", '{"siteName":"Acmé"}').value, { siteName: "Acmé" });
    assert.equal(started(read(file("good.json", '{"siteName":"Acme"}\n'), OWNER_ENV)).settings.siteName, "Acme");
    const bom = file("bom.json", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"siteName":"Acme"}')]));
    const latin1 = file("latin1.json", Buffer.from('{"siteName":"Acm\xe9"}', "latin1"));
    const surrogate = file("surrogate.json", Buffer.from([...Buffer.from('{"siteName":"'), 0xed, 0xa0, 0x80, ...Buffer.from('"}')]));
    for (const settings of [bom, latin1, surrogate]) {
      assert.equal(settings.value, undefined);
      // Even BETTER_AUTH_SECRETS, a problem of its own, isn't reported next to V28.
      assert.deepEqual(rules(read(settings, { ...OWNER_ENV, BETTER_AUTH_SECRETS: "1:contract-case-better-auth-secret-0123456789" })), ["V28"]);
    }
    assert.throws(() => readSettingsFile(join(folder, "missing.json")), { code: "ENOENT" });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
