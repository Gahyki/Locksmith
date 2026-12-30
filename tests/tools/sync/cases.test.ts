import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { caseIds, newCaseIds, withPending } from "../../../tools/sync/cases.mjs";

const fixtures = fileURLToPath(new URL("fixtures", import.meta.url));

/** A fixture contract/ tree's files, as paths relative to it. */
const files = (name: string) =>
  readdirSync(join(fixtures, name), { recursive: true, encoding: "utf8" }).filter((path) => statSync(join(fixtures, name, path)).isFile());

test("case ids are the files in conformance/cases/ without .json, sorted, and nothing else in the tree", () => {
  assert.deepEqual(caseIds(files("before")), ["prefilter/unknown-route", "r1-methods", "r4-sign-in"]);
  assert.deepEqual(caseIds(files("after")), ["prefilter/unknown-route", "prefilter/wrong-type", "r1-methods", "r4-sign-in", "r5-code"]);
  assert.deepEqual(caseIds(["conformance/cases/notes.md", "conformance/profiles/a.json", "cases/r1.json", "VERSION"]), []);
});

test("the cases new in a sync are the ids the newer tree has and the older lacks; a changed case isn't new", () => {
  assert.deepEqual(newCaseIds(caseIds(files("before")), caseIds(files("after"))), ["prefilter/wrong-type", "r5-code"]);
  assert.deepEqual(newCaseIds([], caseIds(files("before"))), ["prefilter/unknown-route", "r1-methods", "r4-sign-in"]);
  assert.deepEqual(newCaseIds(caseIds(files("after")), caseIds(files("before"))), []);
});

test("a case file whose id can't be one line of pending.txt is an error", () => {
  for (const name of ["bad name", "line\nbreak", ".hidden", "a//b", "../up", "a/", "tab\there", ""]) {
    assert.throws(() => caseIds([`conformance/cases/${name}.json`]), /a case id is/, JSON.stringify(name));
  }
  assert.deepEqual(caseIds(["conformance/cases/r4.sign-in_2.json", "conformance/cases/A/b-c.json"]), ["A/b-c", "r4.sign-in_2"]);
});

test("pending.txt: a missing file starts empty, and the ids go one per line", () => {
  assert.deepEqual(withPending(undefined, ["a", "b/c"]), { text: "a\nb/c\n", added: ["a", "b/c"] });
  assert.deepEqual(withPending(undefined, []), { text: "", added: [] });
});

test("pending.txt keeps its text byte for byte, and gains only the ids it doesn't list", () => {
  assert.deepEqual(withPending("a\nb\n", ["b", "c"]), { text: "a\nb\nc\n", added: ["c"] });
  assert.deepEqual(withPending("a", ["c"]), { text: "a\nc\n", added: ["c"] });
  assert.deepEqual(withPending("a\r\n  b  \n\n", ["a", "b", "d"]), { text: "a\r\n  b  \n\nd\n", added: ["d"] });
  assert.deepEqual(withPending("a", ["a"]), { text: "a", added: [] });
});
