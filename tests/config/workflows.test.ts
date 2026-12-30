import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const ci = await readFile(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
const automerge = await readFile(new URL("../../.github/workflows/dependabot-automerge.yml", import.meta.url), "utf8");
const sync = await readFile(new URL("../../.github/workflows/contract-sync.yml", import.meta.url), "utf8");
const drift = await readFile(new URL("../../.github/workflows/contract-drift.yml", import.meta.url), "utf8");

/** A job's lines, up to the next job. */
function job(workflow: string, name: string) {
  const body = workflow.slice(workflow.indexOf("\njobs:\n")).match(new RegExp(`^ {2}${name}:\\n((?:(?: {4}.*)?\\n)+)`, "m"));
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

/** A top-level block's lines, without comments. */
function top(workflow: string, key: string) {
  const block = workflow.match(new RegExp(`^${key}:\\n((?:(?: .*)?\\n)+)`, "m"))?.[1] ?? "";
  return block
    .trimEnd()
    .split("\n")
    .filter((line) => line !== "" && !/^\s*#/.test(line));
}

/** A job's lines before its steps, without comments, indent kept relative to the job. */
function head(body: string) {
  return body
    .slice(0, body.search(/^ {6}- /m))
    .trimEnd()
    .split("\n")
    .filter((line) => line !== "" && !/^\s*#/.test(line))
    .map((line) => line.slice(4));
}

test("the contract sync and drift workflows start only from main's own events, never from a pull request", () => {
  assert.deepEqual(top(sync, "on"), [
    "  push:",
    "    branches: [main]",
    "    paths:",
    '      - "contract/**"',
    '      - "tools/sync/**"',
    '      - ".github/workflows/contract-sync.yml"',
    "  workflow_dispatch:",
  ]);
  assert.deepEqual(top(drift, "on"), ["  schedule:", '    - cron: "23 5 * * *"', "  workflow_dispatch:"]);
  assert.deepEqual(top(sync, "concurrency"), ["  group: contract-sync", "  cancel-in-progress: false"]);
});

test("the contract sync builds its commit in a read-only job, for main only, with no token where the script runs", () => {
  assert.deepEqual([...sync.matchAll(/^([\w-]+):/gm)].map((found) => found[1]), ["name", "on", "permissions", "concurrency", "jobs"], "no workflow-wide env or defaults");
  assert.match(sync, /^permissions: \{\}$/m);
  assert.deepEqual(
    [...sync.slice(sync.indexOf("\njobs:\n")).matchAll(/^ {2}([\w-]+):$/gm)].map((found) => found[1]),
    ["build", "push"],
  );
  const body = job(sync, "build");
  assert.deepEqual(head(body), [
    "if: github.ref == 'refs/heads/main'",
    "runs-on: ubuntu-latest",
    "timeout-minutes: 5",
    "permissions:",
    "  contents: read",
    "outputs:",
    `  verdict: \${{ steps.sync.outputs.verdict }}`,
    `  commit: \${{ steps.sync.outputs.commit }}`,
    `  main: \${{ steps.sync.outputs.main }}`,
    `  kotlin: \${{ steps.sync.outputs.kotlin }}`,
    `  objects: \${{ steps.sync.outputs.objects }}`,
    `  body: \${{ steps.sync.outputs.body }}`,
    "steps:",
  ]);
  const [checkout, setupNode, build, ...more] = steps(body);
  assert.deepEqual(more, [], "no step after the build step");
  assertUses(checkout, "actions/checkout", "with:", "  ref: main", "  persist-credentials: false");
  assertUses(setupNode, "actions/setup-node", "with:", "  node-version: 26");
  assert.deepEqual(lines(build), [
    "name: Build the sync commit",
    "id: sync",
    "shell: bash",
    "run: |",
    '  result=$(node tools/sync/contractSync.mjs sync "$RUNNER_TEMP/sync-outputs")',
    "  printf '%s\\n' \"$result\"",
    '  read -r verdict _ <<< "$result"',
    '  case "$verdict" in',
    '    sync) cat "$RUNNER_TEMP/sync-outputs" >> "$GITHUB_OUTPUT" ;;',
    "    in-step) echo \"kotlin's contract/ already matches main's.\" ;;",
    '    no-kotlin) echo "::notice::origin has no kotlin branch, so there is nothing to sync." ;;',
    "    *) exit 1 ;;",
    "  esac",
    '  echo "verdict=$verdict" >> "$GITHUB_OUTPUT"',
  ]);
});

test("only the contract sync's push job holds a write token: it runs no action, pushes only contract-sync, and never merges", () => {
  const body = job(sync, "push");
  assert.deepEqual(head(body), [
    "needs: build",
    "if: needs.build.outputs.verdict == 'sync' || needs.build.outputs.verdict == 'in-step'",
    "runs-on: ubuntu-latest",
    "timeout-minutes: 5",
    "permissions:",
    "  contents: write",
    "  pull-requests: write",
    "env:",
    `  GH_TOKEN: \${{ github.token }}`,
    `  REPO: \${{ github.repository }}`,
    `  OWNER: \${{ github.repository_owner }}`,
    `  OPEN: '.[] | select(.head.ref == "contract-sync" and .head.repo.full_name == .base.repo.full_name) | .number'`,
    "steps:",
  ]);
  const list = '  number=$(gh api "repos/$REPO/pulls?state=open&base=kotlin&head=$OWNER:contract-sync" --jq "$OPEN")';
  const [pushStep, closeStep, ...more] = steps(body);
  assert.deepEqual(more, [], "no step after the close step");
  assert.deepEqual(lines(pushStep), [
    "name: Push the sync branch and open or update its PR",
    "if: needs.build.outputs.verdict == 'sync'",
    "shell: bash",
    "run: |",
    "  git init --quiet sync",
    "  cd sync",
    '  git fetch --quiet --no-tags "https://github.com/$REPO.git" refs/heads/main:refs/remotes/origin/main refs/heads/kotlin:refs/remotes/origin/kotlin',
    '  base64 -d <<< "$OBJECTS" | git unpack-objects -q',
    `  refuse() { echo "::error::Not pushed: the build job's commit $COMMIT $1."; exit 1; }`,
    `  [[ $MAIN =~ ^[0-9a-f]{40}$ ]] || refuse "names a main commit that isn't a full commit id"`,
    `  git merge-base --is-ancestor "$MAIN" origin/main || refuse "names a main commit that main doesn't have"`,
    `  git diff --quiet "$MAIN" origin/main -- contract || refuse "names a main commit whose contract/ isn't main's now"`,
    `  git merge-base --is-ancestor "$KOTLIN" origin/kotlin || refuse "names a kotlin commit that kotlin doesn't have"`,
    `  [ "$(git rev-parse "$COMMIT^@")" = "$KOTLIN" ] || refuse "doesn't have that kotlin commit as its only parent"`,
    "  for file in contract/UPSTREAM conformance/pending.txt; do",
    `    [ "$(git ls-tree "$COMMIT" -- "$file" | cut -d' ' -f1,2)" = "100644 blob" ] || refuse "has a $file that isn't a plain file"`,
    "  done",
    `  [ "$(git rev-parse "$COMMIT:contract/UPSTREAM")" = "$(printf '%s\\n' "$MAIN" | git hash-object --stdin)" ] || refuse "has a contract/UPSTREAM that doesn't name that main commit"`,
    `  git diff --quiet "$MAIN" "$COMMIT" -- contract ':!contract/UPSTREAM' || refuse "has a contract/ that differs from that main commit's"`,
    `  git diff --quiet "$KOTLIN" "$COMMIT" -- . ':!contract' ':!conformance/pending.txt' || refuse "changes kotlin outside contract/ and conformance/pending.txt"`,
    '  base64 -d <<< "$BODY" > "$RUNNER_TEMP/sync-pr.md"',
    "  basic=$(printf 'x-access-token:%s' \"$GH_TOKEN\" | base64 -w0)",
    '  echo "::add-mask::$basic"',
    '  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.https://github.com/.extraheader GIT_CONFIG_VALUE_0="AUTHORIZATION: basic $basic" \\',
    '    git push --force "https://github.com/$REPO.git" "$COMMIT:refs/heads/contract-sync"',
    '  title=$(git log -1 --format=%s "$COMMIT")',
    list,
    '  if [ -z "$number" ]; then',
    '    gh api "repos/$REPO/pulls" -f base=kotlin -f head=contract-sync -f title="$title" -F body=@"$RUNNER_TEMP/sync-pr.md" --jq .html_url',
    "  else",
    '    gh api -X PATCH "repos/$REPO/pulls/$number" -f title="$title" -F body=@"$RUNNER_TEMP/sync-pr.md" --jq .html_url',
    "  fi",
    "env:",
    `  COMMIT: \${{ needs.build.outputs.commit }}`,
    `  MAIN: \${{ needs.build.outputs.main }}`,
    `  KOTLIN: \${{ needs.build.outputs.kotlin }}`,
    `  OBJECTS: \${{ needs.build.outputs.objects }}`,
    `  BODY: \${{ needs.build.outputs.body }}`,
  ]);
  assert.deepEqual(lines(closeStep), [
    "name: Close a sync PR that kotlin no longer needs",
    "if: needs.build.outputs.verdict == 'in-step'",
    "shell: bash",
    "run: |",
    "  git init --quiet sync",
    "  cd sync",
    '  git fetch --quiet --no-tags --depth=1 "https://github.com/$REPO.git" refs/heads/main:refs/remotes/origin/main refs/heads/kotlin:refs/remotes/origin/kotlin',
    `  git diff --quiet origin/main origin/kotlin -- contract ':!contract/UPSTREAM' || { echo "::error::Not closed: kotlin's contract/ differs from main's."; exit 1; }`,
    list,
    '  if [ -n "$number" ]; then',
    "    gh api \"repos/$REPO/issues/$number/comments\" -f body=\"kotlin's contract/ already matches main's, so this PR is no longer needed.\" --jq .html_url",
    '    gh api -X PATCH "repos/$REPO/pulls/$number" -f state=closed --jq .html_url',
    '    gh api -X DELETE "repos/$REPO/git/refs/heads/contract-sync"',
    "  fi",
  ]);
});

test("the drift job is read-only and passes only on the script's own words", () => {
  assert.deepEqual([...drift.matchAll(/^([\w-]+):/gm)].map((found) => found[1]), ["name", "on", "permissions", "jobs"], "no workflow-wide env or defaults");
  assert.deepEqual(top(drift, "permissions"), ["  contents: read"]);
  assert.deepEqual(
    [...drift.slice(drift.indexOf("\njobs:\n")).matchAll(/^ {2}([\w-]+):$/gm)].map((found) => found[1]),
    ["drift"],
  );
  const body = job(drift, "drift");
  assert.deepEqual(head(body), ["runs-on: ubuntu-latest", "timeout-minutes: 5", "steps:"]);
  const [checkout, setupNode, compare, ...more] = steps(body);
  assert.deepEqual(more, []);
  assertUses(checkout, "actions/checkout", "with:", "  ref: main", "  persist-credentials: false");
  assertUses(setupNode, "actions/setup-node", "with:", "  node-version: 26");
  assert.deepEqual(lines(compare), [
    "name: Compare kotlin's contract/ with main's",
    "run: |",
    "  result=$(node tools/sync/contractSync.mjs drift)",
    "  printf '%s\\n' \"$result\"",
    '  case "$result" in',
    "    in-step) ;;",
    '    no-kotlin) echo "::notice::origin has no kotlin branch, so there is nothing to compare." ;;',
    "    *)",
    "      echo \"::error::kotlin's contract/ differs from main's. Merge the open contract sync PR into kotlin, or run the Contract sync workflow if none is open.\"",
    "      exit 1",
    "      ;;",
    "  esac",
  ]);
});
