import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../../tools/sync/contractSync.mjs", import.meta.url));
const fixtures = fileURLToPath(new URL("fixtures", import.meta.url));
const workflow = readFileSync(new URL("../../../.github/workflows/contract-sync.yml", import.meta.url), "utf8");
const dir = mkdtempSync(join(tmpdir(), "contract-sync-"));
after(() => rmSync(dir, { recursive: true, force: true }));

writeFileSync(join(dir, "gitconfig"), "");
// No user or system git config, no prompt, and a fixed committer for the fixture commits.
const env = {
  PATH: process.env.PATH ?? "",
  HOME: dir,
  GIT_CONFIG_GLOBAL: join(dir, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

let count = 0;
const fresh = (name: string) => join(dir, `${name}-${++count}`);

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, env, encoding: "utf8" });
}

/** A bare origin, like GitHub's. */
function origin() {
  const path = fresh("origin");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", path], { env });
  return path;
}

/** Commits `files` (path -> content) as the only commit of a new history, and makes it origin's `branch`. */
function push(remote: string, branch: string, files: Record<string, string | Buffer>, mode: Record<string, number> = {}) {
  const work = fresh("work");
  execFileSync("git", ["init", "--quiet", "-b", branch, work], { env });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), text);
    if (mode[path]) chmodSync(join(work, path), mode[path]);
  }
  git(work, "add", "--all");
  git(work, "commit", "--quiet", "--no-gpg-sign", "-m", `${branch} ${count}`);
  git(work, "push", "--quiet", `file://${remote}`, `+HEAD:refs/heads/${branch}`);
  return git(work, "rev-parse", "HEAD").trim();
}

/** A fixture contract/ tree as files under contract/. */
function contract(name: string) {
  const root = join(fixtures, name);
  const files: Record<string, string> = {};
  for (const path of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (statSync(join(root, path)).isFile()) files[`contract/${path}`] = readFileSync(join(root, path), "utf8");
  }
  return files;
}

/** main's tree: the newer fixture, plus a CRLF file and an executable one that a copy through a checkout could change. */
const mainFiles = () => ({
  "README.md": "# main\n",
  ...contract("after"),
  "contract/vectors/crlf.txt": "one\r\ntwo\r\n",
  "contract/tool.sh": "#!/bin/sh\n",
});
const mainModes = { "contract/tool.sh": 0o755 };

/** kotlin's files around contract/, as the orphan branch has them before its first sync: no conformance/ yet. */
const kotlinFiles = {
  ".gitattributes": "* text=auto eol=lf\n",
  "README.md": "# kotlin\n",
};

/** A shallow clone of origin's main, as the workflows' checkout makes. */
function checkout(remote: string) {
  const path = fresh("clone");
  execFileSync("git", ["clone", "--quiet", "--depth=1", "--branch", "main", `file://${remote}`, path], { env });
  return path;
}

function run(cwd: string, ...args: string[]) {
  return runWith({}, cwd, ...args);
}

function runWith(extra: Record<string, string>, cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd, env: { ...env, ...extra }, encoding: "utf8" });
  return { status: result.status, out: result.stdout, err: result.stderr };
}

/** name=value lines, as GITHUB_OUTPUT takes them. */
function outputsOf(text: string): Record<string, string> {
  return Object.fromEntries(
    text
      .split("\n")
      .filter(Boolean)
      .map((entry) => [entry.slice(0, entry.indexOf("=")), entry.slice(entry.indexOf("=") + 1)]),
  );
}

/** Runs `sync` and returns its commit, with the push job's inputs it wrote, the PR text among them. */
function synced(cwd: string, extra: Record<string, string> = {}) {
  const file = join(fresh("outputs"), "sync-outputs");
  mkdirSync(dirname(file));
  const result = runWith(extra, cwd, "sync", file);
  assert.equal(result.status, 0, result.err);
  const [verdict, commit, ...rest] = result.out.trim().split(/\s+/);
  assert.equal(verdict, "sync", result.out);
  assert.match(commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(rest, []);
  const outputs = outputsOf(readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(outputs), ["commit", "main", "kotlin", "objects", "body"]);
  assert.equal(outputs.commit, commit);
  return { commit, outputs, body: Buffer.from(outputs.body, "base64").toString("utf8") };
}

/** `<mode> <type> <object>\t<path>` for every file under `spec`. */
const files = (cwd: string, spec: string) => git(cwd, "ls-tree", "-r", spec).trim().split("\n").sort();

test("without a kotlin branch on origin, sync and drift say no-kotlin and write nothing", () => {
  const remote = origin();
  push(remote, "main", mainFiles(), mainModes);
  const clone = checkout(remote);
  const outputs = join(clone, "..", "unused");
  assert.deepEqual(run(clone, "sync", outputs), { status: 0, out: "no-kotlin\n", err: "" });
  assert.deepEqual(run(clone, "drift"), { status: 0, out: "no-kotlin\n", err: "" });
  assert.equal(existsSync(outputs), false);
  assert.deepEqual(git(remote, "for-each-ref", "--format=%(refname)").trim().split("\n"), ["refs/heads/main"]);
});

test("an origin that can't be read is an error, never a skip", () => {
  const remote = origin();
  push(remote, "main", mainFiles(), mainModes);
  const clone = checkout(remote);
  git(clone, "remote", "set-url", "origin", `file://${join(dir, "nowhere")}`);
  for (const args of [["sync", join(clone, "..", "unused")], ["drift"]]) {
    const result = run(clone, ...args);
    assert.notEqual(result.status, 0, args[0]);
    assert.equal(result.out, "", args[0]);
  }
});

test("the first sync gives kotlin main's contract/, an UPSTREAM naming main's commit, and a new conformance/ with every case in pending.txt", () => {
  const remote = origin();
  const main = push(remote, "main", mainFiles(), mainModes);
  const kotlin = push(remote, "kotlin", kotlinFiles);
  const clone = checkout(remote);
  const { commit, outputs, body } = synced(clone);

  assert.equal(git(clone, "rev-parse", `${commit}^@`).trim(), kotlin, "one parent: kotlin's tip");
  assert.deepEqual([outputs.main, outputs.kotlin], [main, kotlin]);
  assert.deepEqual(
    files(clone, `${commit}:contract`).filter((entry) => !entry.endsWith("\tUPSTREAM")),
    files(clone, `${main}:contract`),
  );
  assert.equal(git(clone, "cat-file", "blob", `${commit}:contract/UPSTREAM`), `${main}\n`);
  const pending = "prefilter/unknown-route\nprefilter/wrong-type\nr1-methods\nr4-sign-in\nr5-code\n";
  assert.equal(git(clone, "cat-file", "blob", `${commit}:conformance/pending.txt`), pending);
  assert.match(git(clone, "ls-tree", `${commit}:conformance`), /^100644 blob [0-9a-f]{40}\tpending\.txt\n$/);
  assert.deepEqual(git(clone, "diff", "--no-renames", "--name-status", kotlin, commit).trim().split("\n").filter((entry) => !entry.includes("\tcontract/")), [
    "A\tconformance/pending.txt",
  ]);
  assert.match(git(clone, "log", "-1", "--format=%an <%ae>%n%s", commit), /^github-actions\[bot\] <41898282\+github-actions\[bot\]@users\.noreply\.github\.com>\nContract sync from main [0-9a-f]{7}: contract 0\.1\.1\n$/);
  assert.match(body, new RegExp(`main's \`contract/\` at ${main} \\(contract 0\\.1\\.1\\)`));
  assert.match(body, /`prefilter\/unknown-route`, `prefilter\/wrong-type`, `r1-methods`, `r4-sign-in`, `r5-code`\./);

  // The pack holds only what neither kotlin's tip nor main's tree has: the commit, its root, contract/ and conformance/ trees, UPSTREAM and pending.txt.
  const empty = fresh("empty");
  execFileSync("git", ["init", "--quiet", empty], { env });
  execFileSync("git", ["unpack-objects", "-q"], { cwd: empty, env, input: Buffer.from(outputs.objects, "base64") });
  const objects = git(empty, "cat-file", "--batch-all-objects", "--batch-check=%(objecttype)").trim().split("\n").sort();
  assert.deepEqual(objects, ["blob", "blob", "commit", "tree", "tree", "tree"]);
});

test("a later sync replaces contract/ byte for byte, appends only the ids pending.txt lacks, and keeps the rest of kotlin", () => {
  const remote = origin();
  const main = push(remote, "main", mainFiles(), mainModes);
  const kotlin = push(
    remote,
    "kotlin",
    {
      ...kotlinFiles,
      ...contract("before"),
      "contract/UPSTREAM": `${"0".repeat(40)}\n`,
      "conformance/start": "#!/bin/sh\n",
      // r1-methods and r4-sign-in pass on kotlin already, prefilter/unknown-route still fails there, and a Kotlin PR listed r5-code ahead of its sync.
      "conformance/pending.txt": "prefilter/unknown-route\nr5-code",
      "conformance/other.txt": "kept\n",
    },
    { "conformance/start": 0o755 },
  );
  const clone = checkout(remote);
  const { commit, body } = synced(clone);

  assert.deepEqual(
    files(clone, `${commit}:contract`).filter((entry) => !entry.endsWith("\tUPSTREAM")),
    files(clone, `${main}:contract`),
    "same modes and blobs, and errors.json gone",
  );
  assert.equal(git(clone, "cat-file", "blob", `${commit}:contract/vectors/crlf.txt`), "one\r\ntwo\r\n");
  assert.equal(git(clone, "cat-file", "blob", `${commit}:contract/UPSTREAM`), `${main}\n`);
  assert.equal(git(clone, "cat-file", "blob", `${commit}:conformance/pending.txt`), "prefilter/unknown-route\nr5-code\nprefilter/wrong-type\n");
  assert.deepEqual(
    git(clone, "diff", "--no-renames", "--name-status", kotlin, commit).trim().split("\n").sort(),
    [
      "A\tcontract/conformance/cases/prefilter/wrong-type.json",
      "A\tcontract/conformance/cases/r5-code.json",
      "A\tcontract/conformance/profiles/today.env",
      "A\tcontract/routes.json",
      "A\tcontract/tool.sh",
      "A\tcontract/vectors/crlf.txt",
      "D\tcontract/errors.json",
      "M\tcontract/CONTRACT.md",
      "M\tcontract/UPSTREAM",
      "M\tcontract/VERSION",
      "M\tcontract/conformance/cases/r1-methods.json",
      "M\tconformance/pending.txt",
    ].sort(),
  );
  assert.match(git(clone, "log", "-1", "--format=%B", commit), /\nNew cases added to conformance\/pending\.txt: prefilter\/wrong-type\.\n/);
  assert.match(body, /added to `conformance\/pending\.txt`: `prefilter\/wrong-type`\.\n/);
});

test("a sync that brings no new case says so, names main's VERSION, and leaves pending.txt as it is", () => {
  const remote = origin();
  const main = push(remote, "main", { ...mainFiles(), "contract/VERSION": "0.1.2\n" }, mainModes);
  const kotlin = push(remote, "kotlin", { ...mainFiles(), "README.md": "# kotlin\n", "contract/UPSTREAM": "x\n", "conformance/pending.txt": "r5-code\n" }, mainModes);
  const clone = checkout(remote);
  const { commit, body } = synced(clone);

  assert.deepEqual(git(clone, "diff", "--no-renames", "--name-status", kotlin, commit).trim().split("\n"), ["M\tcontract/UPSTREAM", "M\tcontract/VERSION"]);
  assert.equal(
    git(clone, "log", "-1", "--format=%B", commit),
    `Contract sync from main ${main.slice(0, 7)}: contract 0.1.2\n\ncontract/ is main's at ${main}, byte for byte, and contract/UPSTREAM names that commit.\nNew cases added to conformance/pending.txt: none.\n\n`,
  );
  assert.equal(
    body,
    [
      `Brings main's \`contract/\` at ${main} (contract 0.1.2) to \`kotlin\`.`,
      "",
      "- `contract/` is replaced by main's copy, byte for byte, and `contract/UPSTREAM` names that commit.",
      "- No case is new in this sync.",
      "",
      "The Contract sync workflow on main opened this PR. Each sync replaces this branch, so push nothing to it. Nothing merges it automatically.",
      "If `kotlin` has moved since and this PR conflicts, run that workflow again: it rebuilds the branch on kotlin's tip, or closes this PR if kotlin's `contract/` already matches main's.",
      "",
      "GitHub holds this PR's `CI (kotlin)` runs, since the workflow's own token opened or updated it. Read the diff, then select **Approve workflows to run** on this page, so its required checks report.",
      "",
    ].join("\n"),
  );
});

test("pending.txt keeps bytes that aren't UTF-8", () => {
  const remote = origin();
  push(remote, "main", mainFiles(), mainModes);
  const list = Buffer.from([0xff, 0x0a, 0x72, 0x31]);
  push(remote, "kotlin", { ...kotlinFiles, "conformance/pending.txt": list });
  const clone = checkout(remote);
  const { commit } = synced(clone);
  const kept = execFileSync("git", ["cat-file", "blob", `${commit}:conformance/pending.txt`], { cwd: clone, env });
  assert.deepEqual(kept.subarray(0, list.length), list);
  assert.equal(kept.subarray(list.length).toString("latin1"), "\nprefilter/unknown-route\nprefilter/wrong-type\nr1-methods\nr4-sign-in\nr5-code\n");
});

test("a sync run again on the same two commits makes the same commit, so a push changes nothing", () => {
  const remote = origin();
  const main = push(remote, "main", mainFiles(), mainModes);
  push(remote, "kotlin", { ...kotlinFiles, "conformance/start": "#!/bin/sh\n" });
  // Another day and another committer in the caller's env change nothing: the commit takes main's commit time and the bot's name.
  const at = (date: string) => ({ GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, GIT_COMMITTER_NAME: "Someone", GIT_AUTHOR_NAME: "Someone" });
  const first = synced(checkout(remote), at("2001-01-01T00:00:00Z")).commit;
  const clone = checkout(remote);
  assert.equal(synced(clone, at("2002-02-02T00:00:00Z")).commit, first);
  assert.equal(git(clone, "show", "-s", "--format=%cI %aI %cn", first), `${git(clone, "show", "-s", "--format=%cI %cI", main).trim()} github-actions[bot]\n`);
});

test("drift lists the contract/ paths that differ, UPSTREAM aside", () => {
  const remote = origin();
  push(remote, "main", mainFiles(), mainModes);
  push(remote, "kotlin", { ...kotlinFiles, ...contract("before"), "contract/UPSTREAM": "x\n" });
  assert.deepEqual(run(checkout(remote), "drift"), {
    status: 0,
    out: [
      "drift",
      "contract/CONTRACT.md",
      "contract/VERSION",
      "contract/conformance/cases/prefilter/wrong-type.json",
      "contract/conformance/cases/r1-methods.json",
      "contract/conformance/cases/r5-code.json",
      "contract/conformance/profiles/today.env",
      "contract/errors.json",
      "contract/routes.json",
      "contract/tool.sh",
      "contract/vectors/crlf.txt",
      "",
    ].join("\n"),
    err: "",
  });
});

test("a mode change alone is drift, so is a CRLF file that kotlin's line-end rule rewrote, and a kotlin without contract/ drifts on every file", () => {
  const remote = origin();
  const files = mainFiles();
  push(remote, "main", files, mainModes);
  push(remote, "kotlin", files, { ...mainModes, "contract/VERSION": 0o755 });
  assert.equal(run(checkout(remote), "drift").out, "drift\ncontract/VERSION\n");
  push(remote, "kotlin", { ...kotlinFiles, ...files }, mainModes);
  assert.equal(run(checkout(remote), "drift").out, "drift\ncontract/vectors/crlf.txt\n");
  push(remote, "kotlin", kotlinFiles);
  const [verdict, ...paths] = run(checkout(remote), "drift").out.trim().split("\n");
  assert.equal(verdict, "drift");
  assert.deepEqual(paths, Object.keys(files).filter((path) => path.startsWith("contract/")).sort());
});

test("in a full clone, sync and drift fetch kotlin's whole history, so the clone stays full", () => {
  const remote = origin();
  push(remote, "main", mainFiles(), mainModes);
  push(remote, "kotlin", kotlinFiles);
  const work = fresh("work");
  execFileSync("git", ["clone", "--quiet", "--branch", "kotlin", `file://${remote}`, work], { env });
  writeFileSync(join(work, "README.md"), "# kotlin, later\n");
  git(work, "commit", "--quiet", "--no-gpg-sign", "-am", "later");
  git(work, "push", "--quiet", "origin", "HEAD:refs/heads/kotlin");

  const clone = fresh("full");
  execFileSync("git", ["clone", "--quiet", "--branch", "main", `file://${remote}`, clone], { env });
  synced(clone);
  assert.equal(run(clone, "drift").out.split("\n")[0], "drift");
  assert.equal(git(clone, "rev-parse", "--is-shallow-repository").trim(), "false");
  assert.equal(git(clone, "rev-list", "--count", "FETCH_HEAD").trim(), "2");
});

test("once the sync PR merges, drift and sync are in step, also when main has moved on outside contract/", () => {
  const remote = origin();
  const files = mainFiles();
  push(remote, "main", files, mainModes);
  push(remote, "kotlin", kotlinFiles);
  const clone = checkout(remote);
  const { commit } = synced(clone);
  // The merge, as a fast-forward of kotlin to the sync commit, pushed from the shallow clone.
  git(clone, "push", "--quiet", "origin", `${commit}:refs/heads/kotlin`);
  push(remote, "main", { ...files, "README.md": "# main, later\n" }, mainModes);
  const later = checkout(remote);
  assert.deepEqual(run(later, "drift"), { status: 0, out: "in-step\n", err: "" });
  assert.deepEqual(run(later, "sync", join(later, "..", "unused")), { status: 0, out: "in-step\n", err: "" });
});

test("main's contract/ with an UPSTREAM file, a case id pending.txt can't hold, or no contract/ at all is an error", () => {
  const extras: Record<string, string>[] = [{ "contract/UPSTREAM": "x\n" }, { "contract/conformance/cases/bad name.json": "{}\n" }];
  for (const extra of extras) {
    const remote = origin();
    push(remote, "main", { ...mainFiles(), ...extra }, mainModes);
    push(remote, "kotlin", kotlinFiles);
    const result = run(checkout(remote), "sync", join(dir, "unused"));
    assert.notEqual(result.status, 0, Object.keys(extra)[0]);
    assert.equal(result.out, "");
    assert.match(result.err, /UPSTREAM is only kotlin's|a case id is/);
  }
  const remote = origin();
  push(remote, "main", { "README.md": "# main\n" });
  push(remote, "kotlin", kotlinFiles);
  assert.match(run(checkout(remote), "sync", join(dir, "unused")).err, /no contract\/ folder/);
});

test("the script refuses a command it doesn't know", () => {
  for (const args of [[], ["sync"], ["drift", "x"], ["push"]]) assert.equal(run(dir, ...args).status, 2, args.join(" "));
});

/** The `run: |` script of the contract sync step named `name`, as bash gets it. The step must say `shell: bash`. */
function runBlock(name: string) {
  const found = workflow.match(new RegExp(`^ {6}- name: ${name}\\n(?: {8}.*\\n)*? {8}run: \\|\\n((?: {10}.*\\n)+)`, "m"));
  assert.ok(found, name);
  assert.match(found[0], /^ {8}shell: bash$/m, name);
  return found[1].replace(/^ {10}/gm, "");
}

/** The push job's env, from the workflow, with stand-ins for the token and the repo. */
const pushEnv = {
  GH_TOKEN: "stand-in",
  REPO: "owner/repo",
  OWNER: "owner",
  OPEN: workflow.match(/^ {6}OPEN: '(.*)'$/m)?.[1] ?? "",
};

/** Runs a step's script as GitHub runs `shell: bash`, git sent to `remote` for github.com, and `gh` a stand-in that logs its calls. */
function bash(stepName: string, cwd: string, remote: string, extra: Record<string, string>, status = 0) {
  mkdirSync(cwd, { recursive: true });
  const temp = fresh("runner-temp");
  const bin = fresh("bin");
  mkdirSync(temp);
  mkdirSync(bin);
  // For the list call it prints the open PR's number, as the --jq filter would; for the rest, a URL.
  writeFileSync(
    join(bin, "gh"),
    [
      "#!/usr/bin/env node",
      'const fs = require("node:fs");',
      "const args = process.argv.slice(2);",
      'const body = args.find((arg) => arg.startsWith("body=@"));',
      'fs.appendFileSync(process.env.GH_LOG, JSON.stringify({ args, body: body && fs.readFileSync(body.slice(6), "utf8") }) + "\\n");',
      'process.stdout.write(args[1].includes("/pulls?") ? (process.env.GH_OPEN ?? "") : "https://github.com/owner/repo/pull/7\\n");',
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "gh"), 0o755);
  const config = join(temp, "gitconfig");
  writeFileSync(config, `[url "file://${remote}"]\n\tinsteadOf = https://github.com/owner/repo.git\n`);
  const log = join(temp, "gh.log");
  const outputs = join(temp, "github-output");
  const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", runBlock(stepName)], {
    cwd,
    encoding: "utf8",
    env: {
      ...env,
      ...pushEnv,
      ...extra,
      PATH: [bin, dirname(process.execPath), env.PATH].join(":"),
      GIT_CONFIG_GLOBAL: config,
      // file:// only, so a URL the rewrite missed can't reach github.com.
      GIT_ALLOW_PROTOCOL: "file",
      RUNNER_TEMP: temp,
      GITHUB_OUTPUT: outputs,
      GH_LOG: log,
    },
  });
  assert.equal(result.status, status, `${result.stdout}\n${result.stderr}`);
  const calls = existsSync(log)
    ? readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((entry) => JSON.parse(entry))
    : [];
  return { outputs: existsSync(outputs) ? outputsOf(readFileSync(outputs, "utf8")) : {}, calls, temp, out: result.stdout };
}

/** The push step's env, from the build job's outputs. */
const fromBuild = (outputs: Record<string, string>) => ({
  COMMIT: outputs.commit,
  MAIN: outputs.main,
  KOTLIN: outputs.kotlin,
  OBJECTS: outputs.objects,
  BODY: outputs.body,
});

/** tools/sync/ as files, for a main the build step runs on. */
const tools = Object.fromEntries(["contractSync.mjs", "cases.mjs"].map((name) => [`tools/sync/${name}`, readFileSync(join(dirname(script), name), "utf8")]));

const listCall = { args: ["api", "repos/owner/repo/pulls?state=open&base=kotlin&head=owner:contract-sync", "--jq", pushEnv.OPEN] };

test("the workflow's steps, run with bash: the push job pushes only contract-sync, opens the PR, updates it next time, and closes it and deletes its branch once kotlin is in step", () => {
  const remote = origin();
  const main = push(remote, "main", { ...mainFiles(), ...tools }, mainModes);
  const kotlin = push(remote, "kotlin", kotlinFiles);

  const { verdict, ...handOff } = bash("Build the sync commit", checkout(remote), remote, {}).outputs;
  assert.equal(verdict, "sync");
  assert.deepEqual([handOff.main, handOff.kotlin], [main, kotlin]);

  const pushStep = "Push the sync branch and open or update its PR";
  const first = bash(pushStep, fresh("workspace"), remote, fromBuild(handOff));
  assert.deepEqual(git(remote, "for-each-ref", "--format=%(refname) %(objectname)").trim().split("\n"), [
    `refs/heads/contract-sync ${handOff.commit}`,
    `refs/heads/kotlin ${kotlin}`,
    `refs/heads/main ${main}`,
  ]);
  const title = `title=${git(remote, "log", "-1", "--format=%s", handOff.commit).trim()}`;
  const body = Buffer.from(handOff.body, "base64").toString("utf8");
  assert.deepEqual(first.calls, [
    listCall,
    { args: ["api", "repos/owner/repo/pulls", "-f", "base=kotlin", "-f", "head=contract-sync", "-f", title, "-F", `body=@${first.temp}/sync-pr.md`, "--jq", ".html_url"], body },
  ]);

  const again = bash(pushStep, fresh("workspace"), remote, { ...fromBuild(handOff), GH_OPEN: "7\n" });
  assert.equal(git(remote, "rev-parse", "refs/heads/contract-sync").trim(), handOff.commit);
  assert.deepEqual(again.calls, [
    listCall,
    { args: ["api", "-X", "PATCH", "repos/owner/repo/pulls/7", "-f", title, "-F", `body=@${again.temp}/sync-pr.md`, "--jq", ".html_url"], body },
  ]);

  // A build job that says in-step while kotlin still lags closes nothing.
  const close = "Close a sync PR that kotlin no longer needs";
  const lagging = bash(close, fresh("workspace"), remote, { GH_OPEN: "7\n" }, 1);
  assert.equal(lagging.out, "::error::Not closed: kotlin's contract/ differs from main's.\n");
  assert.deepEqual(lagging.calls, []);

  // kotlin reaches main's contract/ while the PR is still open.
  git(remote, "update-ref", "refs/heads/kotlin", handOff.commit);
  assert.deepEqual(bash("Build the sync commit", checkout(remote), remote, {}).outputs, { verdict: "in-step" });
  assert.deepEqual(bash(close, fresh("workspace"), remote, {}).calls, [listCall]);
  assert.deepEqual(bash(close, fresh("workspace"), remote, { GH_OPEN: "7\n" }).calls, [
    listCall,
    { args: ["api", "repos/owner/repo/issues/7/comments", "-f", "body=kotlin's contract/ already matches main's, so this PR is no longer needed.", "--jq", ".html_url"] },
    { args: ["api", "-X", "PATCH", "repos/owner/repo/pulls/7", "-f", "state=closed", "--jq", ".html_url"] },
    { args: ["api", "-X", "DELETE", "repos/owner/repo/git/refs/heads/contract-sync"] },
  ]);
});

test("the push step refuses a hand-off that isn't one commit on kotlin bringing main's contract/, and pushes one whose main and kotlin moved on outside contract/", () => {
  const remote = origin();
  const main = push(remote, "main", { ...mainFiles(), ...tools }, mainModes);
  const kotlin = push(remote, "kotlin", kotlinFiles);
  const { verdict, ...handOff } = bash("Build the sync commit", checkout(remote), remote, {}).outputs;
  assert.equal(verdict, "sync");

  // A repo with both branches and the hand-off's objects, to make other hand-offs in.
  const scratch = fresh("scratch");
  execFileSync("git", ["init", "--quiet", scratch], { env });
  git(scratch, "fetch", "--quiet", `file://${remote}`, "refs/heads/main:refs/remotes/origin/main", "refs/heads/kotlin:refs/remotes/origin/kotlin");
  execFileSync("git", ["unpack-objects", "-q"], { cwd: scratch, env, input: Buffer.from(handOff.objects, "base64") });
  /** A commit on `parents` whose tree is `base`'s with `changes` (path -> content, or [mode, content]). */
  const commit = (base: string, parents: string[], changes: Record<string, string | [string, string]> = {}) => {
    const index = { ...env, GIT_INDEX_FILE: join(scratch, ".git", `index-${++count}`) };
    execFileSync("git", ["read-tree", base], { cwd: scratch, env: index });
    for (const [path, change] of Object.entries(changes)) {
      const [mode, text] = typeof change === "string" ? ["100644", change] : change;
      const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: scratch, env, input: text, encoding: "utf8" }).trim();
      execFileSync("git", ["update-index", "--add", "--replace", "--cacheinfo", `${mode},${blob},${path}`], { cwd: scratch, env: index });
    }
    const tree = execFileSync("git", ["write-tree"], { cwd: scratch, env: index, encoding: "utf8" }).trim();
    return git(scratch, "commit-tree", ...parents.flatMap((parent) => ["-p", parent]), "-m", `made ${count}`, tree).trim();
  };
  const pack = (...commits: string[]) =>
    execFileSync("git", ["pack-objects", "--revs", "--stdout", "-q"], { cwd: scratch, env, input: [...commits, `^${main}`, `^${kotlin}`, ""].join("\n") }).toString("base64");

  const elsewhere = commit(main, []);
  const otherKotlin = commit(kotlin, [], { "build.gradle.kts": "other\n" });
  const handOffs: [string, Record<string, string>][] = [
    ["names a main commit that isn't a full commit id", { COMMIT: commit(handOff.commit, [kotlin], { "contract/UPSTREAM": "origin/main\n" }), MAIN: "origin/main", KOTLIN: kotlin }],
    ["names a main commit that isn't a full commit id", { COMMIT: commit(handOff.commit, [kotlin], { "contract/UPSTREAM": `${main.slice(0, 7)}\n` }), MAIN: main.slice(0, 7), KOTLIN: kotlin }],
    ["names a main commit that isn't a full commit id", { COMMIT: commit(handOff.commit, [kotlin], { "contract/UPSTREAM": `${main}~0\n` }), MAIN: `${main}~0`, KOTLIN: kotlin }],
    ["names a main commit that main doesn't have", { COMMIT: commit(handOff.commit, [kotlin], { "contract/UPSTREAM": `${elsewhere}\n` }), MAIN: elsewhere, KOTLIN: kotlin }],
    ["names a kotlin commit that kotlin doesn't have", { COMMIT: commit(handOff.commit, [otherKotlin], { "build.gradle.kts": "other\n" }), MAIN: main, KOTLIN: otherKotlin }],
    ["doesn't have that kotlin commit as its only parent", { COMMIT: commit(handOff.commit, [kotlin, main]), MAIN: main, KOTLIN: kotlin }],
    ["has a contract/UPSTREAM that isn't a plain file", { COMMIT: commit(handOff.commit, [kotlin], { "contract/UPSTREAM": ["120000", main] }), MAIN: main, KOTLIN: kotlin }],
    [
      "has a conformance/pending.txt that isn't a plain file",
      { COMMIT: commit(handOff.commit, [kotlin], { "conformance/pending.txt/run.sh": ["100755", "#!/bin/sh\n"] }), MAIN: main, KOTLIN: kotlin },
    ],
    ["has a contract/UPSTREAM that doesn't name that main commit", { COMMIT: commit(handOff.commit, [kotlin], { "contract/UPSTREAM": `${kotlin}\n` }), MAIN: main, KOTLIN: kotlin }],
    ["has a contract/UPSTREAM that doesn't name that main commit", { COMMIT: commit(handOff.commit, [kotlin], { "contract/UPSTREAM": `${main}\n\n\n` }), MAIN: main, KOTLIN: kotlin }],
    ["has a contract/ that differs from that main commit's", { COMMIT: commit(handOff.commit, [kotlin], { "contract/VERSION": "9.9.9\n" }), MAIN: main, KOTLIN: kotlin }],
    ["changes kotlin outside contract/ and conformance/pending.txt", { COMMIT: commit(handOff.commit, [kotlin], { "build.gradle.kts": "other\n" }), MAIN: main, KOTLIN: kotlin }],
  ];
  const pushStep = "Push the sync branch and open or update its PR";
  for (const [reason, sent] of handOffs) {
    const objects = pack(sent.COMMIT, sent.MAIN, sent.KOTLIN);
    const refused = bash(pushStep, fresh("workspace"), remote, { ...sent, OBJECTS: objects, BODY: handOff.body }, 1);
    assert.equal(refused.out, `::error::Not pushed: the build job's commit ${sent.COMMIT} ${reason}.\n`);
    assert.deepEqual(refused.calls, [], reason);
  }
  assert.deepEqual(git(remote, "for-each-ref", "--format=%(refname)").trim().split("\n"), ["refs/heads/kotlin", "refs/heads/main"]);

  // Both branches move on while the run waits: the build job's commits are still on them, so its commit is pushed.
  const later = [commit(main, [main], { "README.md": "# main, later\n" }), commit(kotlin, [kotlin], { "README.md": "# kotlin, later\n" })];
  git(scratch, "push", "--quiet", `file://${remote}`, `${later[0]}:refs/heads/main`, `${later[1]}:refs/heads/kotlin`);
  assert.equal(bash(pushStep, fresh("workspace"), remote, fromBuild(handOff)).calls.length, 2);
  assert.equal(git(remote, "rev-parse", "refs/heads/contract-sync").trim(), handOff.commit);

  // main's contract/ moves on too: the build job's main commit is still on main, but its contract/ is no longer main's.
  const moved = commit(later[0], [later[0]], { "contract/VERSION": "9.9.9\n" });
  git(scratch, "push", "--quiet", `file://${remote}`, `${moved}:refs/heads/main`);
  const stale = bash(pushStep, fresh("workspace"), remote, fromBuild(handOff), 1);
  assert.equal(stale.out, `::error::Not pushed: the build job's commit ${handOff.commit} names a main commit whose contract/ isn't main's now.\n`);
  assert.deepEqual(stale.calls, []);
});
