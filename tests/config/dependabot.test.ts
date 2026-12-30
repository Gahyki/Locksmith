import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { betterAuthTree } from "../../tools/gate/betterAuthTree.mjs";

const config = await readFile(new URL("../../.github/dependabot.yml", import.meta.url), "utf8");
const manifest = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));
const lock = JSON.parse(await readFile(new URL("../../package-lock.json", import.meta.url), "utf8"));
const versions: Record<string, string> = { ...manifest.dependencies, ...manifest.devDependencies };

/** The npm entry of dependabot.yml, up to the next entry. */
function npmEntry() {
  const entry = config.match(/^ {2}- package-ecosystem: npm\n((?:(?: {4}.*)?\n)+)/m);
  assert.ok(entry, "dependabot.yml has an npm entry");
  return entry[1];
}

/** The one-line `key: [...]` list of an npm group. */
function groupList(group: string, key: string) {
  const body = npmEntry().match(new RegExp(`^ {6}${group}:\\n((?: {8}.*\\n)+)`, "m"));
  const list = body?.[1].match(new RegExp(`^ {8}${key}: \\[(.*)\\]$`, "m"));
  assert.ok(list, `${group} has a one-line ${key}`);
  return list[1]
    .split(",")
    .map((item) => item.trim().replace(/^"|"$/g, ""))
    .sort();
}

/** Whether a name matches the auth group. Package names use only letters, digits, "@", "/", ".", "-" and "_". */
function inAuthGroup(name: string) {
  return groupList("auth", "patterns").some((pattern) =>
    new RegExp(`^${pattern.replaceAll(".", "\\.").replaceAll("*", ".*")}$`).test(name),
  );
}

test("every auth package is kept out of the auto-merged group", () => {
  assert.deepEqual(groupList("minor-and-patch", "exclude-patterns"), groupList("auth", "patterns"));
});

test("the auth group holds every package.json dependency in Better Auth's tree (zod included), every Better Auth package, pg and lean-qr", () => {
  const tree = betterAuthTree(lock);
  const auth = Object.keys(versions).filter(
    (name) =>
      tree.includes(`node_modules/${name}`) || /better-auth/.test(name) || name === "pg" || name === "lean-qr",
  );
  assert.ok(auth.includes("zod"), "zod is in Better Auth's tree");
  for (const name of auth) {
    assert.ok(inAuthGroup(name), `${name} belongs in the auth group`);
  }
});

test("every version in package.json is exact, and Dependabot raises it rather than widening it", () => {
  for (const [name, version] of Object.entries(versions)) {
    assert.match(version, /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/, `${name} is "${version}": pin it to an exact version`);
  }
  assert.match(npmEntry(), /^ {4}versioning-strategy: increase$/m);
});

test("@better-auth/core and @better-auth/utils are the versions better-auth pins, so one copy of each is installed", () => {
  for (const name of ["@better-auth/core", "@better-auth/utils"]) {
    const pinned = lock.packages["node_modules/better-auth"].dependencies[name];
    assert.equal(manifest.dependencies[name], pinned, `set ${name} in package.json to ${pinned}, better-auth's version`);
    assert.deepEqual(
      Object.keys(lock.packages).filter((path) => path.endsWith(`node_modules/${name}`)),
      [`node_modules/${name}`],
    );
  }
});
