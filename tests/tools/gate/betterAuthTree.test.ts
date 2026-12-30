import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { betterAuthTree, treeChanges } from "../../../tools/gate/betterAuthTree.mjs";

const script = fileURLToPath(new URL("../../../tools/gate/betterAuthTree.mjs", import.meta.url));
const lockfile = fileURLToPath(new URL("../../../package-lock.json", import.meta.url));
const lock = JSON.parse(readFileSync(lockfile, "utf8"));

type Entry = {
  version: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

/** Today's lockfile with one package moved to version 99.0.0, as a Dependabot bump would leave it. */
function bumped(name: string) {
  const version = "99.0.0";
  const copy = structuredClone(lock);
  const path = `node_modules/${name}`;
  assert.ok(copy.packages[path], `${name} is in the lockfile`);
  copy.packages[path] = {
    ...copy.packages[path],
    version,
    resolved: `https://registry.npmjs.org/${name}/-/${name.split("/").at(-1)}-${version}.tgz`,
    integrity: "sha512-AAAA",
  };
  for (const dependencies of [copy.packages[""].dependencies, copy.packages[""].devDependencies]) {
    if (dependencies[name]) dependencies[name] = version;
  }
  return copy;
}

function lockOf(packages: Record<string, Entry>) {
  return { lockfileVersion: 3, packages };
}

const dir = mkdtempSync(join(tmpdir(), "gate-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function cli(...args: string[]) {
  return execFileSync(process.execPath, [script, ...args], { encoding: "utf8" });
}

function saved(name: string, content: unknown) {
  const file = join(dir, name);
  writeFileSync(file, JSON.stringify(content));
  return file;
}

test("today's lockfile: the tree holds Better Auth's own dependencies and its installed peers, and no unrelated package", () => {
  const tree = betterAuthTree(lock);
  for (const name of ["better-auth", "@better-auth/core", "@better-auth/utils", "better-call", "zod", "defu", "jose", "kysely", "pg"]) {
    assert.ok(tree.includes(`node_modules/${name}`), `${name} is in the tree`);
  }
  for (const name of ["express", "emailjs", "lean-qr", "typescript", "tsx"]) {
    assert.ok(!tree.includes(`node_modules/${name}`), `${name} is not in the tree`);
  }
});

test("the skip rule refuses a lockfile change that bumps zod", () => {
  assert.deepEqual(treeChanges(lock, bumped("zod")), ["node_modules/zod"]);
});

test("the skip rule passes a bump outside the tree and an unchanged lockfile", () => {
  assert.deepEqual(treeChanges(lock, bumped("typescript")), []);
  assert.deepEqual(treeChanges(lock, bumped("express")), []);
  assert.deepEqual(treeChanges(lock, structuredClone(lock)), []);
});

test("a dependency's own dependency is in the tree, and a change to it counts", () => {
  assert.ok(betterAuthTree(lock).includes("node_modules/pg-protocol"));
  assert.deepEqual(treeChanges(lock, bumped("pg-protocol")), ["node_modules/pg-protocol"]);
});

test("a nested copy is the one that loads, and adding or removing it counts", () => {
  const base = lockOf({
    "node_modules/better-auth": { version: "1.0.0", dependencies: { defu: "^6.0.0" } },
    "node_modules/defu": { version: "6.0.0" },
  });
  const head = lockOf({
    "node_modules/better-auth": { version: "1.0.0", dependencies: { defu: "^6.0.0" } },
    "node_modules/better-auth/node_modules/defu": { version: "6.1.0" },
    "node_modules/defu": { version: "6.0.0" },
  });
  assert.deepEqual(betterAuthTree(head), ["node_modules/better-auth", "node_modules/better-auth/node_modules/defu"]);
  assert.deepEqual(treeChanges(base, head), ["node_modules/better-auth/node_modules/defu"]);
  assert.deepEqual(treeChanges(head, base), ["node_modules/better-auth/node_modules/defu"]);
});

test("a package that better-auth starts to depend on counts, even when its entry is unchanged", () => {
  const base = lockOf({
    "node_modules/better-auth": { version: "1.0.0" },
    "node_modules/jose": { version: "6.0.0" },
  });
  const head = lockOf({
    "node_modules/better-auth": { version: "1.0.0", dependencies: { jose: "^6.0.0" } },
    "node_modules/jose": { version: "6.0.0" },
  });
  assert.deepEqual(treeChanges(base, head), ["node_modules/better-auth"]);
});

test("an optional dependency is in the tree", () => {
  const tree = betterAuthTree(
    lockOf({
      "node_modules/better-auth": { version: "1.0.0", optionalDependencies: { a: "1" } },
      "node_modules/a": { version: "1.0.0" },
    }),
  );
  assert.deepEqual(tree, ["node_modules/a", "node_modules/better-auth"]);
});

test("each dependency resolves to the closest copy on the way up, at every level", () => {
  const tree = betterAuthTree(
    lockOf({
      "node_modules/better-auth": { version: "1.0.0", dependencies: { a: "1" } },
      "node_modules/a": { version: "1.0.0", dependencies: { b: "1" } },
      "node_modules/a/node_modules/b": { version: "1.0.0", dependencies: { c: "1", d: "1" } },
      "node_modules/a/node_modules/c": { version: "1.0.0" },
      "node_modules/a/node_modules/b/node_modules/d": { version: "1.0.0", dependencies: { e: "1" } },
      "node_modules/a/node_modules/b/node_modules/e": { version: "1.0.0" },
      "node_modules/a/node_modules/e": { version: "2.0.0" },
      "node_modules/c": { version: "2.0.0" },
      "node_modules/e": { version: "2.0.0" },
    }),
  );
  assert.deepEqual(tree, [
    "node_modules/a",
    "node_modules/a/node_modules/b",
    "node_modules/a/node_modules/b/node_modules/d",
    "node_modules/a/node_modules/b/node_modules/e",
    "node_modules/a/node_modules/c",
    "node_modules/better-auth",
  ]);
});

test("a change to resolved or integrity alone counts", () => {
  for (const field of ["resolved", "integrity"]) {
    const head = structuredClone(lock);
    head.packages["node_modules/zod"][field] += "0";
    assert.deepEqual(treeChanges(lock, head), ["node_modules/zod"], field);
  }
});

test("a peer that isn't installed is left out, and a dependency loop ends", () => {
  const tree = betterAuthTree(
    lockOf({
      "node_modules/better-auth": { version: "1.0.0", dependencies: { a: "1" }, peerDependencies: { react: "^19" } },
      "node_modules/a": { version: "1.0.0", dependencies: { "better-auth": "1" } },
    }),
  );
  assert.deepEqual(tree, ["node_modules/a", "node_modules/better-auth"]);
});

test("a lockfile without better-auth, or with a link in the tree, is an error", () => {
  assert.throws(() => betterAuthTree(lockOf({ "node_modules/zod": { version: "4.0.0" } })), /no node_modules\/better-auth/);
  assert.throws(() => betterAuthTree({}), /no node_modules\/better-auth/);
  const linked = lockOf({ "node_modules/better-auth": { version: "1.0.0", dependencies: { a: "1" } } });
  Object.assign(linked.packages, { "node_modules/a": { link: true, resolved: "packages/a" } });
  assert.throws(() => betterAuthTree(linked), /node_modules\/a is a link/);
});

test("the command line lists the tree, prints unchanged for no change and one line per changed package", () => {
  const listed = cli("list", lockfile).trim().split("\n");
  assert.ok(listed.includes(`node_modules/zod ${lock.packages["node_modules/zod"].version}`));
  assert.equal(listed.length, betterAuthTree(lock).length);

  assert.equal(cli("changes", lockfile, lockfile), "unchanged\n");
  const zod = lock.packages["node_modules/zod"].version;
  assert.equal(cli("changes", lockfile, saved("zod.json", bumped("zod"))), `node_modules/zod ${zod} -> 99.0.0\n`);
  assert.equal(cli("changes", lockfile, saved("typescript.json", bumped("typescript"))), "unchanged\n");
});

test("the command line fails on bad usage or an unreadable lockfile", () => {
  assert.equal(spawnSync(process.execPath, [script, "changes", lockfile]).status, 2);
  assert.notEqual(spawnSync(process.execPath, [script, "changes", lockfile, join(dir, "missing.json")]).status, 0);
  assert.notEqual(spawnSync(process.execPath, [script, "changes", lockfile, saved("empty.json", {})]).status, 0);
});
