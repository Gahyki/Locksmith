import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BETTER_AUTH } from "../../../tools/vectors/versions.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const script = join(root, "tools", "vectors", "generate.mjs");
const contract = join(root, "contract");
const out = mkdtempSync(join(tmpdir(), "vectors-"));
after(() => rmSync(out, { recursive: true, force: true }));

/** The generator as a fresh process, with only the env it is given. */
const generate = (env: Record<string, string>, dir: string, nodeArgs: string[] = []) =>
  spawnSync(process.execPath, [...nodeArgs, script, dir], { cwd: root, env: { PATH: process.env.PATH ?? "", ...env }, encoding: "utf8" });

const files = (dir: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((file) => /\.(json|txt)$|SHA256SUMS$/.test(file));

test("a fresh run writes every generated file byte for byte as committed", () => {
  const run = generate({ NODE_ENV: "production" }, out);
  assert.equal(run.status, 0, run.stderr);
  const made = files(out).sort();
  assert.deepEqual(made, [
    "config/cases.json",
    "migrations/SHA256SUMS",
    `schema/better-auth-${BETTER_AUTH}.json`,
    "vectors/callback-query.json",
    "vectors/cookie-signature.json",
    "vectors/email.json",
    "vectors/encryption.json",
    "vectors/google-claims.json",
    "vectors/invite-rows.json",
    "vectors/ip-normalize.json",
    "vectors/known-browser.json",
    "vectors/nfkc-node.txt",
    "vectors/otpauth.json",
    "vectors/password.json",
    "vectors/pending-rows.json",
    "vectors/surrogate-refusal.json",
  ]);
  for (const file of made) {
    const fresh = readFileSync(join(out, file), "utf8");
    const committed = readFileSync(join(contract, file), "utf8");
    if (file === "vectors/nfkc-node.txt") {
      // The first three lines name the runtime that made the file; the digest is what must hold on this one.
      assert.match(committed, /^node 26\.[0-9]+\.[0-9]+\nicu [0-9.]+\nunicode 17\.[0-9]+\nsha256 [0-9a-f]{64}\n$/);
      assert.equal(fresh.split("\n")[3], committed.split("\n")[3], "NFKC on this Node gives the committed digest");
    } else if (fresh !== committed) {
      const at = fresh.split("\n").findIndex((line, index) => line !== committed.split("\n")[index]);
      assert.fail(`${file} differs from a fresh run at line ${at + 1}: ${fresh.split("\n")[at]?.slice(0, 200)}`);
    }
  }
});

test("contract/vectors holds only generated files", () => {
  assert.deepEqual(
    readdirSync(join(contract, "vectors")).sort(),
    files(out)
      .filter((file) => file.startsWith("vectors/"))
      .map((file) => file.slice("vectors/".length))
      .sort(),
  );
});

test("the generator refuses to run without NODE_ENV=production, or on a Node other than 26", () => {
  const scratch = mkdtempSync(join(tmpdir(), "vectors-dev-"));
  try {
    const envs: Record<string, string>[] = [{}, { NODE_ENV: "development" }, { NODE_ENV: "test" }];
    for (const env of envs) {
      const run = generate(env, scratch);
      assert.equal(run.status, 2, JSON.stringify(env));
      assert.match(run.stderr, /NODE_ENV=production/);
    }
    const otherNode = generate({ NODE_ENV: "production" }, scratch, ["--import", 'data:text/javascript,Object.defineProperty(process.versions,"node",{value:"24.15.0"})']);
    assert.equal(otherNode.status, 2, otherNode.stderr);
    assert.match(otherNode.stderr, /Run with Node 26, not 24\.15\.0\./);
    assert.deepEqual(readdirSync(scratch), []);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
