// Keeps the kotlin branch's contract/ in step with main's, for the contract sync and drift workflows.
// Plain Node and git, no dependencies and no token: run it in a checkout of main whose origin may have a kotlin branch.
// It prints its verdict, and writes nothing to origin: the contract sync's push job does that.
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { caseIds, newCaseIds, withPending } from "./cases.mjs";

const PENDING = "conformance/pending.txt";
const BOT = { name: "github-actions[bot]", email: "41898282+github-actions[bot]@users.noreply.github.com" };
const quiet = { ...process.env, GIT_TERMINAL_PROMPT: "0" };

/**
 * @param {string[]} args
 * @param {{ input?: string | Buffer, env?: Record<string, string>, encoding?: BufferEncoding }} [options]
 */
function git(args, options = {}) {
  return execFileSync("git", args, {
    encoding: options.encoding ?? "utf8",
    env: { ...quiet, ...options.env },
    input: options.input,
    stdio: ["pipe", "pipe", "inherit"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** @param {string[]} args @param {{ input?: string | Buffer, env?: Record<string, string> }} [options] */
const line = (args, options) => git(args, options).trim();

/** The type of the object `spec` names, or undefined when there is none. @param {string} spec */
function typeOf(spec) {
  const found = spawnSync("git", ["cat-file", "-t", spec], { encoding: "utf8", env: quiet, stdio: ["ignore", "pipe", "ignore"] });
  return found.status === 0 ? found.stdout.trim() : undefined;
}

/** kotlin's tip, fetched from origin, or undefined when origin has no kotlin branch. Any other failure throws. */
function fetchKotlin() {
  const listed = spawnSync("git", ["ls-remote", "--exit-code", "--heads", "origin", "refs/heads/kotlin"], {
    encoding: "utf8",
    env: quiet,
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (listed.status === 2) return undefined;
  if (listed.status !== 0) throw new Error(`git ls-remote origin failed (${listed.error?.message ?? `exit ${listed.status}`})`);
  // A shallow clone, like CI's, takes kotlin's tip alone; a full clone stays full.
  const depth = line(["rev-parse", "--is-shallow-repository"]) === "true" ? ["--depth=1"] : [];
  git(["fetch", "--quiet", "--no-tags", ...depth, "origin", "refs/heads/kotlin"]);
  return line(["rev-parse", "--verify", "FETCH_HEAD^{commit}"]);
}

/**
 * The `ls-tree -z` entries of a tree, by name: `<mode> <type> <object>`.
 * @param {string} spec
 * @param {boolean} [recursive]
 */
function entries(spec, recursive = false) {
  const out = git(["ls-tree", "-z", ...(recursive ? ["-r"] : []), spec]);
  const found = new Map();
  for (const entry of out.split("\0").filter(Boolean)) {
    const tab = entry.indexOf("\t");
    found.set(entry.slice(tab + 1), entry.slice(0, tab));
  }
  return found;
}

/** Every file under contract/ at `rev`, by its path in contract/, except UPSTREAM. @param {string} rev */
function contractFiles(rev) {
  const files = typeOf(`${rev}:contract`) === "tree" ? entries(`${rev}:contract`, true) : new Map();
  files.delete("UPSTREAM");
  return files;
}

/** Paths under contract/ whose mode or bytes differ between two commits, or that only one has, UPSTREAM aside. @param {string} a @param {string} b */
function differences(a, b) {
  const [left, right] = [contractFiles(a), contractFiles(b)];
  return [...new Set([...left.keys(), ...right.keys()])]
    .filter((path) => left.get(path) !== right.get(path))
    .map((path) => `contract/${path}`)
    .sort();
}

/** @param {string | Buffer} content */
const blob = (content) => line(["hash-object", "-w", "--stdin"], { input: content });

/**
 * A tree made of `base`'s entries with the named ones replaced.
 * @param {Map<string, string>} base
 * @param {Record<string, string>} replace name -> `<mode> <type> <object>`
 */
function tree(base, replace) {
  const all = new Map([...base, ...Object.entries(replace)]);
  return line(["mktree", "-z"], { input: [...all].map(([name, entry]) => `${entry}\t${name}\0`).join("") });
}

/**
 * A commit on kotlin's tip whose contract/ is main's, byte for byte, plus contract/UPSTREAM naming main's commit,
 * and whose pending.txt lists the cases new to kotlin. Nothing else changes. The same two commits give the same one.
 * @param {string} main
 * @param {string} kotlin
 */
function syncCommit(main, kotlin) {
  const fresh = newCaseIds(caseIds(contractFiles(kotlin).keys()), caseIds(contractFiles(main).keys()));
  // latin1 keeps every byte of the old list as one character, so it is written back as it was.
  const old = typeOf(`${kotlin}:${PENDING}`) === undefined ? undefined : git(["cat-file", "blob", `${kotlin}:${PENDING}`], { encoding: "latin1" });
  const pending = withPending(old, fresh);

  const contract = tree(entries(`${main}:contract`), { UPSTREAM: `100644 blob ${blob(`${main}\n`)}` });
  const conformance = typeOf(`${kotlin}:conformance`) === "tree" ? entries(`${kotlin}:conformance`) : new Map();
  const folder = tree(conformance, { "pending.txt": `100644 blob ${blob(Buffer.from(pending.text, "latin1"))}` });
  const root = tree(entries(kotlin), { contract: `040000 tree ${contract}`, conformance: `040000 tree ${folder}` });

  const version = typeOf(`${main}:contract/VERSION`) === "blob" ? git(["cat-file", "blob", `${main}:contract/VERSION`]).trim() : "?";
  const subject = `Contract sync from main ${main.slice(0, 7)}: contract ${version}`;
  const listed = pending.added.length === 0 ? "none" : pending.added.join(", ");
  const message = `${subject}\n\ncontract/ is main's at ${main}, byte for byte, and contract/UPSTREAM names that commit.\nNew cases added to ${PENDING}: ${listed}.\n`;
  const date = line(["show", "-s", "--format=%cI", main]);
  const env = {
    GIT_AUTHOR_NAME: BOT.name,
    GIT_AUTHOR_EMAIL: BOT.email,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_NAME: BOT.name,
    GIT_COMMITTER_EMAIL: BOT.email,
    GIT_COMMITTER_DATE: date,
  };
  const commit = line(["commit-tree", "--no-gpg-sign", "-p", kotlin, "-F", "-", root], { input: message, env });
  return { commit, version, added: pending.added };
}

/**
 * The sync PR's description.
 * @param {string} main
 * @param {{ version: string, added: string[] }} sync
 */
function description(main, { version, added }) {
  const cases = added.length === 0 ? "No case is new in this sync." : `Cases new in this sync, added to \`${PENDING}\`: ${added.map((id) => `\`${id}\``).join(", ")}.`;
  return [
    `Brings main's \`contract/\` at ${main} (contract ${version}) to \`kotlin\`.`,
    "",
    "- `contract/` is replaced by main's copy, byte for byte, and `contract/UPSTREAM` names that commit.",
    `- ${cases}`,
    "",
    "The Contract sync workflow on main opened this PR. Each sync replaces this branch, so push nothing to it. Nothing merges it automatically.",
    "If `kotlin` has moved since and this PR conflicts, run that workflow again: it rebuilds the branch on kotlin's tip, or closes this PR if kotlin's `contract/` already matches main's.",
    "",
    "GitHub holds this PR's `CI (kotlin)` runs, since the workflow's own token opened or updated it. Read the diff, then select **Approve workflows to run** on this page, so its required checks report.",
    "",
  ].join("\n");
}

/**
 * The sync commit's objects that neither kotlin's tip nor main's tree holds, as a pack. The push job has those two.
 * @param {string} commit
 * @param {string} kotlin
 * @param {string} main
 */
function newObjects(commit, kotlin, main) {
  return execFileSync("git", ["pack-objects", "--revs", "--stdout", "-q"], {
    input: `${commit}\n^${kotlin}\n^${main}^{tree}\n`,
    env: quiet,
    stdio: ["pipe", "pipe", "inherit"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

/**
 * On a sync, writes the push job's inputs to `outputs` as name=value lines: the commit, the main and kotlin
 * commits it was built from, its new objects and the PR text, both in base64.
 * @param {string} outputs
 */
function sync(outputs) {
  const main = line(["rev-parse", "--verify", "HEAD^{commit}"]);
  if (typeOf(`${main}:contract`) !== "tree") throw new Error("this commit has no contract/ folder");
  if (typeOf(`${main}:contract/UPSTREAM`) !== undefined) throw new Error("contract/UPSTREAM is only kotlin's: main's contract/ must not have it");
  const kotlin = fetchKotlin();
  if (kotlin === undefined) return "no-kotlin";
  if (differences(main, kotlin).length === 0) return "in-step";
  const made = syncCommit(main, kotlin);
  const fields = {
    commit: made.commit,
    main,
    kotlin,
    objects: newObjects(made.commit, kotlin, main).toString("base64"),
    body: Buffer.from(description(main, made)).toString("base64"),
  };
  writeFileSync(outputs, Object.entries(fields).map(([name, value]) => `${name}=${value}\n`).join(""));
  return `sync ${made.commit}`;
}

function drift() {
  const kotlin = fetchKotlin();
  if (kotlin === undefined) return "no-kotlin";
  const paths = differences(line(["rev-parse", "--verify", "HEAD^{commit}"]), kotlin);
  return paths.length === 0 ? "in-step" : ["drift", ...paths].join("\n");
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  if (command === "sync" && args.length === 1) {
    console.log(sync(args[0]));
  } else if (command === "drift" && args.length === 0) {
    console.log(drift());
  } else {
    console.error("Usage: node tools/sync/contractSync.mjs sync <outputs file>");
    console.error("       node tools/sync/contractSync.mjs drift");
    process.exit(2);
  }
}
