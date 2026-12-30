import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../../tools/sync/contractSync.mjs", import.meta.url));
const fixtures = fileURLToPath(new URL("fixtures", import.meta.url));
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

/** kotlin's files around contract/, as an orphan branch has them. */
const kotlinFiles = {
  ".gitattributes": "* text=auto eol=lf\n",
  "README.md": "# kotlin\n",
  "conformance/start": "#!/bin/sh\n",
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

/** Runs `sync` and returns its commit, with the PR description it wrote. */
function synced(cwd: string, extra: Record<string, string> = {}) {
  const body = join(fresh("body"), "pr.md");
  mkdirSync(dirname(body));
  const result = runWith(extra, cwd, "sync", body);
  assert.equal(result.status, 0, result.err);
  const [verdict, commit, ...rest] = result.out.trim().split(/\s+/);
  assert.equal(verdict, "sync", result.out);
  assert.match(commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(rest, []);
  return { commit, body: readFileSync(body, "utf8") };
}

/** `<mode> <type> <object>\t<path>` for every file under `spec`. */
const files = (cwd: string, spec: string) => git(cwd, "ls-tree", "-r", spec).trim().split("\n").sort();

test("without a kotlin branch on origin, sync and drift say no-kotlin and write nothing", () => {
  const remote = origin();
  push(remote, "main", mainFiles(), mainModes);
  const clone = checkout(remote);
  const body = join(clone, "..", "unused.md");
  assert.deepEqual(run(clone, "sync", body), { status: 0, out: "no-kotlin\n", err: "" });
  assert.deepEqual(run(clone, "drift"), { status: 0, out: "no-kotlin\n", err: "" });
  assert.equal(existsSync(body), false);
  assert.deepEqual(git(remote, "for-each-ref", "--format=%(refname)").trim().split("\n"), ["refs/heads/main"]);
});

test("an origin that can't be read is an error, never a skip", () => {
  const remote = origin();
  push(remote, "main", mainFiles(), mainModes);
  const clone = checkout(remote);
  git(clone, "remote", "set-url", "origin", `file://${join(dir, "nowhere")}`);
  for (const args of [["sync", join(clone, "..", "unused.md")], ["drift"]]) {
    const result = run(clone, ...args);
    assert.notEqual(result.status, 0, args[0]);
    assert.equal(result.out, "", args[0]);
  }
});

test("the first sync gives kotlin main's contract/, an UPSTREAM naming main's commit, and every case in a new pending.txt", () => {
  const remote = origin();
  const main = push(remote, "main", mainFiles(), mainModes);
  const kotlin = push(remote, "kotlin", kotlinFiles, { "conformance/start": 0o755 });
  const clone = checkout(remote);
  const { commit, body } = synced(clone);

  assert.equal(git(clone, "rev-parse", `${commit}^@`).trim(), kotlin, "one parent: kotlin's tip");
  assert.deepEqual(
    files(clone, `${commit}:contract`).filter((entry) => !entry.endsWith("\tUPSTREAM")),
    files(clone, `${main}:contract`),
  );
  assert.equal(git(clone, "cat-file", "blob", `${commit}:contract/UPSTREAM`), `${main}\n`);
  const pending = "prefilter/unknown-route\nprefilter/wrong-type\nr1-methods\nr4-sign-in\nr5-code\n";
  assert.equal(git(clone, "cat-file", "blob", `${commit}:conformance/pending.txt`), pending);
  assert.deepEqual(git(clone, "diff", "--no-renames", "--name-status", kotlin, commit).trim().split("\n").filter((entry) => !entry.includes("\tcontract/")), [
    "A\tconformance/pending.txt",
  ]);
  assert.match(git(clone, "log", "-1", "--format=%an <%ae>%n%s", commit), /^github-actions\[bot\] <41898282\+github-actions\[bot\]@users\.noreply\.github\.com>\nContract sync from main [0-9a-f]{7}: contract 0\.1\.1\n$/);
  assert.match(body, new RegExp(`main's \`contract/\` at ${main} \\(contract 0\\.1\\.1\\)`));
  assert.match(body, /`prefilter\/unknown-route`, `prefilter\/wrong-type`, `r1-methods`, `r4-sign-in`, `r5-code`\./);
  assert.match(body, /\*\*Approve workflows to run\*\*/);
});

test("a later sync replaces contract/ byte for byte, appends only the new case ids, and keeps the rest of kotlin", () => {
  const remote = origin();
  const main = push(remote, "main", mainFiles(), mainModes);
  const before = contract("before");
  const kotlin = push(remote, "kotlin", {
    ...kotlinFiles,
    ...before,
    "contract/UPSTREAM": `${"0".repeat(40)}\n`,
    // r1-methods and r4-sign-in pass on kotlin already; this one still fails.
    "conformance/pending.txt": "prefilter/unknown-route",
    "conformance/other.txt": "kept\n",
  });
  const clone = checkout(remote);
  const { commit, body } = synced(clone);

  assert.deepEqual(
    files(clone, `${commit}:contract`).filter((entry) => !entry.endsWith("\tUPSTREAM")),
    files(clone, `${main}:contract`),
    "same modes and blobs, and errors.json gone",
  );
  assert.equal(git(clone, "cat-file", "blob", `${commit}:contract/vectors/crlf.txt`), "one\r\ntwo\r\n");
  assert.equal(git(clone, "cat-file", "blob", `${commit}:contract/UPSTREAM`), `${main}\n`);
  assert.equal(git(clone, "cat-file", "blob", `${commit}:conformance/pending.txt`), "prefilter/unknown-route\nprefilter/wrong-type\nr5-code\n");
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
  assert.match(git(clone, "log", "-1", "--format=%B", commit), /\nNew cases added to conformance\/pending\.txt: prefilter\/wrong-type, r5-code\.\n/);
  assert.match(body, /`prefilter\/wrong-type`, `r5-code`\./);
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
  push(remote, "kotlin", kotlinFiles);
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
  assert.deepEqual(run(later, "sync", join(later, "..", "unused.md")), { status: 0, out: "in-step\n", err: "" });
});

test("main's contract/ with an UPSTREAM file, a case id pending.txt can't hold, or no contract/ at all is an error", () => {
  const extras: Record<string, string>[] = [{ "contract/UPSTREAM": "x\n" }, { "contract/conformance/cases/bad name.json": "{}\n" }];
  for (const extra of extras) {
    const remote = origin();
    push(remote, "main", { ...mainFiles(), ...extra }, mainModes);
    push(remote, "kotlin", kotlinFiles);
    const result = run(checkout(remote), "sync", join(dir, "unused.md"));
    assert.notEqual(result.status, 0, Object.keys(extra)[0]);
    assert.equal(result.out, "");
    assert.match(result.err, /UPSTREAM is only kotlin's|a case id is/);
  }
  const remote = origin();
  push(remote, "main", { "README.md": "# main\n" });
  push(remote, "kotlin", kotlinFiles);
  assert.match(run(checkout(remote), "sync", join(dir, "unused.md")).err, /no contract\/ folder/);
});

test("the script refuses a command it doesn't know", () => {
  for (const args of [[], ["sync"], ["drift", "x"], ["push"]]) assert.equal(run(dir, ...args).status, 2, args.join(" "));
});
