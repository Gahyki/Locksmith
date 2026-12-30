import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const ci = await readFile(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
const automerge = await readFile(new URL("../../.github/workflows/dependabot-automerge.yml", import.meta.url), "utf8");

/** A job's lines, up to the next job. */
function job(workflow: string, name: string) {
  const body = workflow.match(new RegExp(`^ {2}${name}:\\n((?:(?: {4}.*)?\\n)+)`, "m"));
  assert.ok(body, `${name} is a job`);
  return body[1];
}

/** The job's step that contains `text`. */
function step(body: string, text: string) {
  const found = body.split(/^ {6}- /m).filter((item) => item.includes(text));
  assert.equal(found.length, 1, `one step has ${text}`);
  return found[0];
}

/** The step that runs the tree script decides "unchanged" only on the script's own word, and writes nothing else. */
function assertVerdict(treeStep: string) {
  assert.match(treeStep, /^ {10}if \[ "\$changes" = unchanged \]; then changed=false; else changed=true; fi$/m);
  assert.deepEqual(
    treeStep.match(/^.*GITHUB_OUTPUT.*$/gm)?.map((line) => line.trim()),
    ['echo "changed=$changed" >> "$GITHUB_OUTPUT"'],
  );
}

test("auto-merge acts only on a PR into main", () => {
  const filter = job(automerge, "tree").match(/^ {4}if: >\n((?: {6}.*\n)+)/m)?.[1];
  assert.ok(filter?.includes("github.event.workflow_run.pull_requests[0].base.ref == 'main' &&"));
  const merge = step(job(automerge, "merge"), "gh pr merge");
  assert.match(merge, /--json number,author,baseRefName/);
  assert.match(merge, /^ {10}if \[ "\$base" != main \]; then$/m);
  assert.match(merge, /^ {10}gh pr merge --squash --match-head-commit "\$HEAD_SHA" --repo "\$REPO" "\$number"$/m);
});

test("auto-merge merges only when main's copy of the tree script finds Better Auth's tree unchanged", () => {
  const tree = job(automerge, "tree");
  assert.match(tree, /^ {6}changed: \$\{\{ steps\.tree\.outputs\.changed \}\}$/m);
  assertVerdict(step(tree, 'node tools/gate/betterAuthTree.mjs changes package-lock.json "$RUNNER_TEMP/head-lock.json"'));
  const merge = job(automerge, "merge");
  assert.match(merge, /^ {4}needs: tree$/m);
  assert.match(merge, /^ {4}if: needs\.tree\.outputs\.changed == 'false'$/m);
});

test("only the auto-merge job that runs no action holds a write token", () => {
  assert.match(automerge, /^permissions: \{\}$/m);
  assert.deepEqual(job(automerge, "tree").match(/^ {4}permissions:.*\n(?: {6}.*\n)*/gm), [
    "    permissions:\n      contents: read\n",
  ]);
  const merge = job(automerge, "merge");
  assert.match(merge, /^ {6}contents: write$/m);
  assert.doesNotMatch(merge, /uses:/);
});

test("better-auth-gate always runs, and runs npm test unless the tree step found Better Auth's tree unchanged", () => {
  const gate = job(ci, "better-auth-gate");
  assert.doesNotMatch(gate, /^ {4}if:/m, "a skipped job counts as passed");
  assertVerdict(step(gate, 'node tools/gate/betterAuthTree.mjs changes "$RUNNER_TEMP/base-lock.json" package-lock.json'));
  for (const run of ["run: npm ci", "name: Start Postgres", "run: npm test"]) {
    assert.match(step(gate, run), /^(?: {8})?if: steps\.tree\.outputs\.changed != 'false'$/m, run);
  }
});

test("better-auth-gate starts Postgres the same way backend-tests does", () => {
  const gate = step(job(ci, "better-auth-gate"), "name: Start Postgres").replace(/^ {8}if: .*\n/m, "");
  assert.equal(gate, step(job(ci, "backend-tests"), "name: Start Postgres"));
});
