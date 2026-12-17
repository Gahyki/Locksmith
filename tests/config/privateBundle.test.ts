import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build, type Rolldown, resolveConfig } from "vite";

const root = fileURLToPath(new URL("../..", import.meta.url));
const PRIVATE_CONFIG = fileURLToPath(new URL("../../vite.private.config.ts", import.meta.url));
/** The only libraries the private page may ship: React, and the scheduler react-dom brings. */
const PRIVATE_LIBRARIES = ["react", "react-dom", "scheduler"];

/** Every file a build writes, built in memory. */
async function outputOf(configFile?: string): Promise<(Rolldown.OutputChunk | Rolldown.OutputAsset)[]> {
  const result = await build({
    root: configFile ? undefined : root,
    configFile,
    logLevel: "silent",
    build: { write: false },
  });
  if (!Array.isArray(result) && !("output" in result)) {
    throw new Error("expected a one-off build, not a watcher");
  }
  return (Array.isArray(result) ? result : [result]).flatMap((output) => output.output);
}

const modulesOf = (files: (Rolldown.OutputChunk | Rolldown.OutputAsset)[]) =>
  files.flatMap((file) => (file.type === "chunk" ? file.moduleIds : []));

test("the private page builds to its own index.html and private-assets/, with React alone and nothing from src/", async () => {
  const files = await outputOf(PRIVATE_CONFIG);
  const names = files.map((file) => file.fileName);
  assert.ok(names.includes("index.html"));
  assert.ok(names.some((name) => /^private-assets\/index-[\w-]+\.js$/.test(name)));
  assert.deepEqual(
    names.filter((name) => name !== "index.html" && !name.startsWith("private-assets/")),
    [],
  );
  const modules = modulesOf(files);
  assert.ok(modules.some((id) => id.startsWith(`${root}private/`)));
  assert.deepEqual(
    modules.filter((id) => id.startsWith(`${root}src/`)),
    [],
  );
  // The package a module is in: the last node_modules/ in its path.
  const library = (id: string) => id.match(/.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1];
  assert.deepEqual(
    modules.filter((id) => {
      const name = library(id);
      return name !== undefined && !PRIVATE_LIBRARIES.includes(name);
    }),
    [],
  );
});

test("the private build runs no Tailwind", async () => {
  const { plugins } = await resolveConfig({ configFile: PRIVATE_CONFIG, logLevel: "silent" }, "build");
  assert.deepEqual(
    plugins.map((plugin) => plugin.name).filter((name) => /tailwind/i.test(name)),
    [],
  );
  const files = await outputOf(PRIVATE_CONFIG);
  const css = files.filter((file) => file.type === "asset" && file.fileName.endsWith(".css"));
  assert.deepEqual(
    css.filter((file) => file.type === "asset" && String(file.source).includes("tailwindcss")).map((file) => file.fileName),
    [],
  );
});

/**
 * The site's build, which every host serves, holds nothing of the private page: no module from private/,
 * no file whose name says "private" (in any case), and no link to private-assets/.
 */
test("the site's build has no private file, module or link", async () => {
  const files = await outputOf();
  const page = files.find((file) => file.fileName === "index.html");
  assert.ok(page && page.type === "asset");
  assert.ok(!String(page.source).includes("private-assets"));
  assert.deepEqual(
    files.map((file) => file.fileName).filter((name) => /private/i.test(name)),
    [],
  );
  assert.deepEqual(
    modulesOf(files).filter((id) => id.startsWith(`${root}private/`)),
    [],
  );
});
