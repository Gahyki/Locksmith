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

/** The job's steps, in order. */
function steps(body: string) {
  return body.split(/^ {6}- /m).slice(1);
}

/** The job's step that contains `text`. */
function step(body: string, text: string) {
  const found = steps(body).filter((item) => item.includes(text));
  assert.equal(found.length, 1, `one step has ${text}`);
  return found[0];
}

/** A step's lines without comments, indent kept relative to the step. */
function lines(stepText: string) {
  const [first, ...rest] = stepText
    .trimEnd()
    .split("\n")
    .filter((line) => !/^\s*#/.test(line));
  for (const line of rest) assert.match(line, /^( {8}|$)/, line);
  return [first, ...rest.map((line) => line.slice(8))];
}

/** The step uses `action` at any version, since Dependabot moves it, and has exactly `rest` after that. */
function assertUses(stepText: string, action: string, ...rest: string[]) {
  const [uses, ...have] = lines(stepText);
  assert.match(uses, new RegExp(`^uses: ${action}@\\S+$`));
  assert.deepEqual(have, rest, action);
}

/** `text` has these lines one after another, indent aside. */
function assertLines(text: string, ...want: string[]) {
  const have = text.split("\n").map((line) => line.trim());
  const at = have.indexOf(want[0]);
  assert.ok(at >= 0, want[0]);
  assert.deepEqual(have.slice(at, at + want.length), want);
}

/** The tree script's verdict: only its own word "unchanged" is no change, and nothing else is written. */
const verdict = [
  "  printf '%s\\n' \"$changes\"",
  '  if [ "$changes" = unchanged ]; then changed=false; else changed=true; fi',
  '  echo "changed=$changed" >> "$GITHUB_OUTPUT"',
];

test("auto-merge starts only after a green CI run of a same-repo PR into main from a low-risk group", () => {
  const filter = job(automerge, "tree").match(/^ {4}if: >\n((?: {6}.*\n)+)/m)?.[1];
  assert.deepEqual(
    filter
      ?.trimEnd()
      .split("\n")
      .map((line) => line.trim()),
    [
      "github.event.workflow_run.conclusion == 'success' &&",
      "github.event.workflow_run.event == 'pull_request' &&",
      "github.event.workflow_run.head_repository.full_name == github.repository &&",
      "github.event.workflow_run.pull_requests[0].base.ref == 'main' &&",
      "(contains(github.event.workflow_run.head_branch, 'minor-and-patch') ||",
      "startsWith(github.event.workflow_run.head_branch, 'dependabot/github_actions/'))",
    ],
  );
});

test("the merge step merges only a Dependabot PR into main, by number, at the commit CI tested", () => {
  const merge = step(job(automerge, "merge"), "gh pr merge");
  assert.match(merge, /--json number,author,baseRefName/);
  assertLines(
    merge,
    'if [ "$author" != "app/dependabot" ] && [ "$author" != "dependabot[bot]" ]; then',
    "echo \"PR author is '$author', not dependabot — skipping.\"",
    "exit 0",
  );
  assertLines(merge, 'if [ "$base" != main ]; then', "echo \"PR #$number is into '$base', not main — skipping.\"", "exit 0");
  assertLines(merge, 'gh pr merge --squash --match-head-commit "$HEAD_SHA" --repo "$REPO" "$number"');
});

test("auto-merge merges only when main's copy of the tree script finds the PR's lockfile leaves Better Auth's tree unchanged", () => {
  const tree = job(automerge, "tree");
  const [checkout, setupNode, find, ...more] = steps(tree);
  assert.deepEqual(more, [], "no step after the tree step");
  assertUses(checkout, "actions/checkout");
  assertUses(setupNode, "actions/setup-node", "with:", "  node-version: 26");
  assert.deepEqual(lines(find), [
    "name: Find changes to Better Auth's dependency tree",
    "id: tree",
    "run: |",
    '  git fetch --no-tags --depth=1 origin "$HEAD_SHA"',
    '  git show "$HEAD_SHA:package-lock.json" > "$RUNNER_TEMP/head-lock.json"',
    '  changes=$(node tools/gate/betterAuthTree.mjs changes package-lock.json "$RUNNER_TEMP/head-lock.json")',
    ...verdict,
    '  if [ "$changed" = true ]; then',
    "    echo \"::notice::Better Auth's dependency tree differs between main and this PR (main's version -> the PR's), so the PR waits for review. If only main moved, rebase the PR.\"",
    "  fi",
    "env:",
    `  HEAD_SHA: \${{ github.event.workflow_run.head_sha }}`,
  ]);
  assert.match(tree, /^ {6}changed: \$\{\{ steps\.tree\.outputs\.changed \}\}$/m);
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
  const [checkout, setupNode, find] = steps(gate);
  assertUses(checkout, "actions/checkout", "with:", "  fetch-depth: 2");
  assertUses(setupNode, "actions/setup-node", "with:", "  node-version: 26");
  assert.deepEqual(lines(find), [
    "name: Find changes to Better Auth's dependency tree",
    "id: tree",
    "run: |",
    '  git show HEAD^1:package-lock.json > "$RUNNER_TEMP/base-lock.json"',
    '  changes=$(node tools/gate/betterAuthTree.mjs changes "$RUNNER_TEMP/base-lock.json" package-lock.json)',
    ...verdict,
  ]);
  for (const run of ["run: npm ci", "name: Start Postgres", "run: npm test"]) {
    assert.match(step(gate, run), /^(?: {8})?if: steps\.tree\.outputs\.changed != 'false'$/m, run);
  }
});

test("better-auth-gate starts Postgres the same way backend-tests does", () => {
  const gate = step(job(ci, "better-auth-gate"), "name: Start Postgres").replace(/^ {8}if: .*\n/m, "");
  assert.equal(gate, step(job(ci, "backend-tests"), "name: Start Postgres"));
});
