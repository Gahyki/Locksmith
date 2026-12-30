import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_JSON_DEPTH, strictJsonObject } from "../../src/http/json.js";

/** An object `levels` deep: objects only, or the top object holding arrays. */
const objects = (levels: number) => `${'{"a":'.repeat(levels - 1)}{}${"}".repeat(levels - 1)}`;
const arrays = (levels: number) => `{"a":${"[".repeat(levels - 1)}${"]".repeat(levels - 1)}}`;

test("strict JSON reads what JSON.parse reads for one object, with escapes, numbers, literals and nesting", () => {
  for (const text of [
    "{}",
    ' \t\r\n{ "a" : 1 , "b" : [ ] } \n',
    '{"email":"ana@acme.example","password":"p\\u00e4ss \\"w\\" \\\\ \\/ \\b\\f\\n\\r\\t"}',
    '{"n":[0,-0,1.5,-2e10,3E+2,4e-1,123456789012345678901234567890],"t":true,"f":false,"z":null}',
    '{"é":"✓ 🔑","":"empty key"}',
    '{"a":"\\ud800"}',
    objects(MAX_JSON_DEPTH),
  ]) {
    assert.deepEqual(strictJsonObject(text), JSON.parse(text), text);
  }
});

test("depth counts objects and arrays, the top object first: 8 levels pass and 9 don't", () => {
  assert.equal(MAX_JSON_DEPTH, 8);
  assert.deepEqual(strictJsonObject(objects(8)), JSON.parse(objects(8)));
  assert.equal(strictJsonObject(objects(9)), undefined);
  assert.deepEqual(strictJsonObject(arrays(8)), JSON.parse(arrays(8)));
  assert.equal(strictJsonObject(arrays(9)), undefined);
  assert.equal(strictJsonObject(`{"a":[{"b":[{"c":[{"d":[{}]}]}]}]}`), undefined);
  assert.ok(strictJsonObject(`{"a":[{"b":[{"c":[{"d":[]}]}]}]}`));
});

test("strict JSON refuses a duplicate key, trailing data, a top that isn't an object and what JSON.parse refuses", () => {
  for (const text of [
    "",
    "   ",
    "[]",
    '"a"',
    "1",
    "null",
    "\uFEFF{}",
    '{"a":1,"a":2}',
    '{"a":1,"\\u0061":2}',
    '{"a":{"b":1,"b":1}}',
    "{}{}",
    "{} x",
    "{},",
    '{"a":1,}',
    '{"a":[1,]}',
    "{a:1}",
    "{'a':1}",
    '{"a":01}',
    '{"a":-}',
    '{"a":+1}',
    '{"a":1.}',
    '{"a":.5}',
    '{"a":NaN}',
    '{"a":tru}',
    '{"a":nul}',
    '{"a":"\\x41"}',
    '{"a":"\\u12"}',
    '{"a":"line\nbreak"}',
    '{"a":"tab\there"}',
    '{"a":"open}',
    '{"a" 1}',
    '{"a":1 "b":2}',
    '{"a":1',
    "{\u00a0}",
  ]) {
    assert.equal(strictJsonObject(text), undefined, JSON.stringify(text));
  }
});

test("a __proto__ key stays a plain own key", () => {
  const body = strictJsonObject('{"__proto__":{"admin":true}}');
  assert.ok(body && Object.hasOwn(body, "__proto__"));
  assert.equal(Object.getPrototypeOf(body), Object.prototype);
  assert.equal((body as { admin?: unknown }).admin, undefined);
});
