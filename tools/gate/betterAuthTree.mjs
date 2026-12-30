// Lists every package reachable from better-auth in a package-lock.json, and the ones two lockfiles differ on.
// Plain Node with no dependencies: the auto-merge workflow runs main's copy without npm ci.
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

/**
 * @typedef {{
 *   version?: string,
 *   link?: boolean,
 *   dependencies?: Record<string, string>,
 *   optionalDependencies?: Record<string, string>,
 *   peerDependencies?: Record<string, string>,
 * }} Entry
 * @typedef {{ packages?: Record<string, Entry> }} Lockfile
 */

const ROOT = "node_modules/better-auth";

/**
 * The lockfile path Node loads `name` from for the package at `from`: the closest `node_modules/<name>`
 * on the way up to the root.
 * @param {Record<string, Entry>} packages
 * @param {string} from
 * @param {string} name
 */
function resolve(packages, from, name) {
  for (let dir = from; ; dir = dir.slice(0, Math.max(dir.lastIndexOf("/node_modules/"), 0))) {
    const path = dir === "" ? `node_modules/${name}` : `${dir}/node_modules/${name}`;
    if (Object.hasOwn(packages, path)) return path;
    if (dir === "") return undefined;
  }
}

/**
 * Sorted lockfile paths of better-auth and of every package its dependencies, optional dependencies
 * and installed peers reach.
 * @param {Lockfile} lock
 */
export function betterAuthTree(lock) {
  const packages = lock.packages;
  if (!packages || !Object.hasOwn(packages, ROOT)) throw new Error(`no ${ROOT} in the lockfile's packages`);
  const tree = new Set();
  const next = [ROOT];
  for (let path = next.pop(); path !== undefined; path = next.pop()) {
    if (tree.has(path)) continue;
    const entry = packages[path];
    if (entry.link) throw new Error(`${path} is a link, which this script doesn't follow`);
    tree.add(path);
    const names = Object.keys({ ...entry.dependencies, ...entry.optionalDependencies, ...entry.peerDependencies });
    for (const name of names) {
      const found = resolve(packages, path, name);
      if (found !== undefined) next.push(found);
    }
  }
  return [...tree].sort();
}

/**
 * Paths in either lockfile's tree whose entry differs between the two, or that only one of them has.
 * Empty means the change leaves Better Auth's tree as it is.
 * @param {Lockfile} base
 * @param {Lockfile} head
 */
export function treeChanges(base, head) {
  const paths = new Set([...betterAuthTree(base), ...betterAuthTree(head)]);
  return [...paths].filter((path) => !isDeepStrictEqual(base.packages?.[path], head.packages?.[path])).sort();
}

/** @param {string} file */
function read(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

if (import.meta.main) {
  const [command, ...files] = process.argv.slice(2);
  if (command === "list" && files.length === 1) {
    const lock = read(files[0]);
    for (const path of betterAuthTree(lock)) console.log(`${path} ${lock.packages[path].version}`);
  } else if (command === "changes" && files.length === 2) {
    const [base, head] = files.map(read);
    const changes = treeChanges(base, head);
    // The workflows take only this word as "no change", so a run that prints nothing holds the PR.
    if (changes.length === 0) console.log("unchanged");
    for (const path of changes) {
      console.log(`${path} ${base.packages[path]?.version ?? "none"} -> ${head.packages[path]?.version ?? "none"}`);
    }
  } else {
    console.error("Usage: node tools/gate/betterAuthTree.mjs list <package-lock.json>");
    console.error("       node tools/gate/betterAuthTree.mjs changes <base package-lock.json> <head package-lock.json>");
    process.exit(2);
  }
}
