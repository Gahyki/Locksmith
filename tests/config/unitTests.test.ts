import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { globSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const testFiles = readdirSync(join(root, "tests"), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".test.ts"));

test("npm test runs every test file in tests/", () => {
  const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  // npm runs the script with sh, and Node expands each pattern sh leaves as it is. Join a flag's value with = so it matches no file.
  const [command, ...words] = execFileSync("sh", ["-c", `printf '%s\\n' ${scripts.test}`], { cwd: root, encoding: "utf8" }).trim().split("\n");
  assert.ok(command === "tsx" && words.includes("--test"), "npm test is `tsx --test <files>`");
  assert.deepEqual(globSync(words, { cwd: root }).sort(), testFiles.map((file) => join("tests", file)).sort());
});

const isFolder = (path: string) => statSync(join(root, path), { throwIfNoEntry: false })?.isDirectory() === true;
const OWN_FOLDERS = new Set(["config", "repo", "helpers", "conformance"]);

/** Where a test folder (its path under tests/) may point. The repo-root option goes when server/, scripts/ and db/ do. */
const LAYOUT: Record<string, (folder: string) => boolean> = {
  "a folder of its own": (folder) => OWN_FOLDERS.has(folder),
  "a src/ folder": (folder) => isFolder(join("src", folder)),
  "a tools/ folder": (folder) => folder.startsWith("tools/") && isFolder(folder),
  "a repo-root folder": (folder) => isFolder(folder),
};

test("every test file sits in a folder named like its source folder, or in one of tests' own, none at the root", () => {
  const stray = testFiles.filter((file) => {
    const folder = dirname(file);
    return folder === "." || !Object.values(LAYOUT).some((allows) => allows(folder));
  });
  assert.deepEqual(stray, []);
});

test("the layout rule takes tests/repo and tests/tools/<tool>, and still refuses a folder that matches nothing", () => {
  const allowed = (folder: string) => Object.values(LAYOUT).some((allows) => allows(folder));
  assert.ok(allowed("repo") && allowed("config") && allowed("tools/gate") && allowed("tools/vectors"));
  assert.ok(LAYOUT["a tools/ folder"]("tools/vectors") && !LAYOUT["a tools/ folder"]("tools/missing"));
  assert.ok(allowed("server") && allowed("scripts") && allowed("db"));
  assert.ok(!allowed("nowhere") && !allowed("repo/nested"));
});
