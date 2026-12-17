import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  configureSite,
  HELP,
  hostProblem,
  nameProblem,
  parseSiteArgs,
  readSiteFile,
  rewriteHosts,
  rewriteSiteFile,
  rewriteVercel,
  type Site,
  SiteUsageError,
  type SiteRequest,
  TEXT_FILES,
  targetSite,
} from "../../scripts/site-configure.js";
import { APP_HOST, SITE_HOST, SITE_NAME } from "../../server/site.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
const REAL_SITE = join(root, "server/site.ts");
const REAL_VERCEL = join(root, "vercel.json");
const CURRENT: Site = { name: SITE_NAME, siteHost: SITE_HOST, appHost: APP_HOST };
const ACME: Site = { name: "Acme Co", siteHost: "www.acme.dev", appHost: "app.acme.dev" };

type HostCondition = { type: string; value: { eq: string } };
type VercelRules = Record<string, ({ has?: HostCondition[]; missing?: HostCondition[] } & Record<string, unknown>)[]>;

/** Every host a rule's has/missing names, and every destination, in file order. */
function hostsOf(text: string) {
  const config: VercelRules = JSON.parse(text);
  const rules = ["routes", "redirects", "rewrites", "headers"].flatMap((list) => config[list] ?? []);
  return {
    conditions: rules.flatMap((rule) => [...(rule.has ?? []), ...(rule.missing ?? [])].map((condition) => condition.value.eq)),
    destinations: rules.map((rule) => rule.destination ?? rule.dest),
  };
}

/** A temp folder holding copies of server/site.ts and vercel.json, as the script finds them under the repo. */
async function tempRoot() {
  const folder = await mkdtemp(join(tmpdir(), "site-configure-"));
  await mkdir(join(folder, "server"));
  await mkdir(join(folder, "scripts"));
  await copyFile(REAL_SITE, join(folder, "server/site.ts"));
  await copyFile(REAL_VERCEL, join(folder, "vercel.json"));
  return folder;
}

const request = (fields: Partial<SiteRequest>): SiteRequest => ({ dryRun: false, ...fields });

let realSite = "";
let realVercel = "";
const readTexts = () => Promise.all(TEXT_FILES.map((file) => readFile(join(root, file), "utf8")));
let realTexts: string[] = [];
before(async () => {
  [realSite, realVercel, realTexts] = await Promise.all([readFile(REAL_SITE, "utf8"), readFile(REAL_VERCEL, "utf8"), readTexts()]);
});
after(async () => {
  // No test may write the real files.
  assert.equal(await readFile(REAL_SITE, "utf8"), realSite);
  assert.equal(await readFile(REAL_VERCEL, "utf8"), realVercel);
  assert.deepEqual(await readTexts(), realTexts);
});

describe("the repo's own files", () => {
  test("server/site.ts reads back as the constants it exports", () => {
    assert.deepEqual(readSiteFile(realSite), CURRENT);
  });

  test("vercel.json is already in the form the script writes, so a rewrite changes only hosts", () => {
    assert.equal(rewriteVercel(realVercel, CURRENT, CURRENT).text, realVercel);
    assert.deepEqual(rewriteVercel(realVercel, CURRENT, CURRENT).changes, []);
  });
});

describe("arguments", () => {
  test("--domain, --name and the host overrides, checked and lowercased", () => {
    assert.deepEqual(parseSiteArgs(["--name", " Acme Co ", "--domain", "Acme.DEV"]), request({ name: "Acme Co", domain: "acme.dev" }));
    assert.deepEqual(
      parseSiteArgs(["--domain", "acme.dev", "--app-host", "login.acme.dev", "--site-host=acme.dev", "--dry-run"]),
      request({ domain: "acme.dev", siteHost: "acme.dev", appHost: "login.acme.dev", dryRun: true }),
    );
    assert.equal(parseSiteArgs(["--help"]), HELP);
  });

  test("no option, an unknown option, a positional or a missing value is a usage error", () => {
    for (const args of [[], ["--dry-run"], ["--nme", "x"], ["acme.dev"], ["--domain"], ["--name", "A", "extra"]]) {
      assert.throws(() => parseSiteArgs(args), SiteUsageError, JSON.stringify(args));
    }
  });

  test("a name that can't sit in a string literal or an authenticator issuer is refused", () => {
    for (const name of ['Acme "Co"', "Acme's", "Ac`me", "Ac\\me", "Acme\nCo", "Acme\rCo", "Acme\tCo", "Acme: Co", "", "   ", "x".repeat(65), "A\u202eB", "A\u200bB", "A\u2028B", "A\u2029B", "A\u00adB"]) {
      assert.ok(nameProblem(name.trim()), JSON.stringify(name));
      assert.throws(() => parseSiteArgs(["--name", name]), SiteUsageError, JSON.stringify(name));
    }
    for (const name of ["Acme", "Acme Co.", "Café Ünïcode", "Acme — Portal", "日本", "A-1 (beta)", "x".repeat(64)]) {
      assert.equal(nameProblem(name), null, name);
    }
  });

  test("a host must be a DNS name of two labels or more, not an address, a URL or a *.localhost name", () => {
    const bad = [
      "com",
      "acme",
      "acme.dev.",
      ".acme.dev",
      "acme..dev",
      "-acme.dev",
      "acme-.dev",
      "ac_me.dev",
      "ac me.dev",
      "https://acme.dev",
      "acme.dev/x",
      "acme.dev:443",
      "1.2.3.4",
      "[::1]",
      "localhost",
      "app.localhost",
      `${"a".repeat(64)}.dev`,
      `${"a.".repeat(127)}dev`,
    ];
    for (const host of bad) {
      assert.ok(hostProblem(host), host);
      assert.throws(() => parseSiteArgs(["--site-host", host]), SiteUsageError, host);
    }
    for (const host of ["acme.dev", "www.acme.dev", "a-b.c-d.co.uk", "xn--caf-dma.dev", `${"a".repeat(63)}.dev`, "1a.dev"]) {
      assert.equal(hostProblem(host), null, host);
    }
  });

  test("--domain gives www.<apex> and app.<apex>; an override wins; what's left out is kept", () => {
    assert.deepEqual(targetSite(CURRENT, request({ name: "Acme Co", domain: "acme.dev" })), ACME);
    assert.deepEqual(targetSite(CURRENT, request({ domain: "acme.dev", siteHost: "acme.dev" })), {
      ...CURRENT,
      siteHost: "acme.dev",
      appHost: "app.acme.dev",
    });
    assert.deepEqual(targetSite(CURRENT, request({ appHost: "login.example.com" })), { ...CURRENT, appHost: "login.example.com" });
    assert.deepEqual(targetSite(CURRENT, request({ name: "Acme" })), { ...CURRENT, name: "Acme" });
  });

  test("the two hosts must differ, and the derived hosts are checked too", () => {
    assert.throws(() => targetSite(CURRENT, request({ siteHost: APP_HOST })), SiteUsageError);
    assert.throws(() => targetSite(CURRENT, request({ domain: "acme.dev", siteHost: "app.acme.dev" })), SiteUsageError);
    // 251 characters: a host name, but www.<apex> and app.<apex> are longer than 253.
    const longApex = Array(4).fill("a".repeat(62)).join(".");
    assert.equal(hostProblem(longApex), null);
    assert.throws(() => targetSite(CURRENT, request({ domain: longApex })), SiteUsageError);
  });
});

describe("rewrites", () => {
  test("server/site.ts gets the three new values and keeps every other byte", () => {
    const text = rewriteSiteFile(realSite, ACME);
    assert.deepEqual(readSiteFile(text), ACME);
    const unchanged = (source: string) => source.replace(/^export const (SITE_NAME|SITE_HOST|APP_HOST) = .*$/gm, "$1");
    assert.equal(unchanged(text), unchanged(realSite));
    // A $ in the name is text, not a replacement pattern.
    assert.equal(readSiteFile(rewriteSiteFile(realSite, { ...ACME, name: "$& $1 $$" })).name, "$& $1 $$");
  });

  test("server/site.ts must hold each constant once, as a plain string", () => {
    assert.throws(() => readSiteFile(realSite.replace(/^export const APP_HOST = .*$/m, "")), /APP_HOST/);
    assert.throws(() => readSiteFile(`${realSite}\nexport const SITE_NAME = "Again";\n`), /SITE_NAME/);
    assert.throws(() => readSiteFile(realSite.replace(/^export const SITE_HOST = .*$/m, `export const SITE_HOST = "${APP_HOST}";`)), /both hosts/);
  });

  test("vercel.json moves every host condition and destination, and keeps everything else in its order", () => {
    const { text, changes } = rewriteVercel(realVercel, CURRENT, ACME);
    const before = hostsOf(realVercel);
    const moved = (host: string) => (host === SITE_HOST ? ACME.siteHost : host === APP_HOST ? ACME.appHost : host);
    const now = hostsOf(text);
    assert.deepEqual(now.conditions, before.conditions.map(moved));
    assert.deepEqual(
      now.destinations,
      before.destinations.map((destination) =>
        typeof destination === "string" ? destination.replace(/^https:\/\/([^/]+)/, (_, host: string) => `https://${moved(host)}`) : destination,
      ),
    );
    assert.ok(now.destinations.includes(`https://${ACME.appHost}/sign-in`));
    assert.ok(!text.includes(SITE_HOST) && !text.includes(APP_HOST));
    assert.ok(text.endsWith("}\n") && text.includes('\n  "routes": [\n'));
    // Keys keep their order, and nothing but the hosts changes.
    const swapBack = text.replaceAll(ACME.siteHost, SITE_HOST).replaceAll(ACME.appHost, APP_HOST);
    assert.equal(swapBack, realVercel);
    assert.equal(changes.length, 2);
    assert.ok(
      changes.some((change) => change.startsWith(`vercel.json: ${APP_HOST} -> ${ACME.appHost} in `) && change.endsWith(" and 1 destination")),
      changes.join("\n"),
    );
  });

  test("swapping the two hosts moves each rule to the other host", () => {
    const swapped = { ...CURRENT, siteHost: APP_HOST, appHost: SITE_HOST };
    const { text } = rewriteVercel(realVercel, CURRENT, swapped);
    const swap = (host: string) => (host === SITE_HOST ? APP_HOST : SITE_HOST);
    assert.deepEqual(hostsOf(text).conditions, hostsOf(realVercel).conditions.map(swap));
  });

  test("vercel.json naming a host server/site.ts doesn't, or a host pattern, is refused", () => {
    const config = JSON.parse(realVercel);
    config.rewrites[0].has[0].value.eq = "other.example.org";
    assert.throws(() => rewriteVercel(JSON.stringify(config), CURRENT, ACME), /names host other\.example\.org/);
    config.rewrites[0].has[0].value = "app\\.example\\.com";
    assert.throws(() => rewriteVercel(JSON.stringify(config), CURRENT, ACME), /exactly \{ "eq"/);
  });

  test("docs and examples get each whole host name moved, and nothing that only contains one", () => {
    const text = [
      `https://${APP_HOST}/sign-in and ${SITE_HOST}.`,
      `you@example.com, sub.${APP_HOST}, ${APP_HOST}.org, ${APP_HOST}-x, x-${SITE_HOST}`,
    ].join("\n");
    const { text: moved, count } = rewriteHosts(text, CURRENT, ACME);
    assert.equal(count, 2);
    assert.equal(
      moved,
      [
        `https://${ACME.appHost}/sign-in and ${ACME.siteHost}.`,
        `you@example.com, sub.${APP_HOST}, ${APP_HOST}.org, ${APP_HOST}-x, x-${SITE_HOST}`,
      ].join("\n"),
    );
    const swapped = { ...CURRENT, siteHost: APP_HOST, appHost: SITE_HOST };
    assert.equal(rewriteHosts(`${SITE_HOST} ${APP_HOST}`, CURRENT, swapped).text, `${APP_HOST} ${SITE_HOST}`);
  });

  test("a destination off both hosts is left as it is", () => {
    const config = JSON.parse(realVercel);
    config.redirects.push({ source: "/docs", destination: "https://docs.example.org/x", permanent: false });
    const { text } = rewriteVercel(JSON.stringify(config), CURRENT, ACME);
    assert.ok(JSON.parse(text).redirects.some((rule: { destination: string }) => rule.destination === "https://docs.example.org/x"));
  });
});

describe("configureSite on a copy of the files", () => {
  test("writes both files, says what changed, and is a no-op when run again", async () => {
    const folder = await tempRoot();
    try {
      const said: string[] = [];
      const changes = await configureSite(folder, request({ name: ACME.name, domain: "acme.dev" }), (line) => said.push(line));
      assert.equal(changes.length, 5);
      assert.deepEqual(said.slice(0, 5), changes);
      assert.ok(said.includes(`server/site.ts: SITE_NAME ${JSON.stringify(CURRENT.name)} -> "Acme Co"`), said.join("\n"));
      assert.match(said.at(-1) ?? "", /BETTER_AUTH_URL to https:\/\/app\.acme\.dev/);
      assert.deepEqual(readSiteFile(await readFile(join(folder, "server/site.ts"), "utf8")), ACME);
      assert.deepEqual(new Set(hostsOf(await readFile(join(folder, "vercel.json"), "utf8")).conditions), new Set([ACME.siteHost, ACME.appHost]));

      const again: string[] = [];
      assert.deepEqual(await configureSite(folder, request({ name: ACME.name, domain: "acme.dev" }), (line) => again.push(line)), []);
      assert.match(again.join("\n"), /Nothing to change/);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  test("moves the hosts the docs and examples name, so the docs' sign-in default follows APP_HOST", async () => {
    const folder = await tempRoot();
    try {
      for (const file of TEXT_FILES) {
        await mkdir(dirname(join(folder, file)), { recursive: true });
        await copyFile(join(root, file), join(folder, file));
      }
      const said: string[] = [];
      await configureSite(folder, request({ domain: "acme.dev" }), (line) => said.push(line));
      assert.ok(said.some((line) => line.startsWith("docs/sign-in.md: ")), said.join("\n"));
      for (const file of TEXT_FILES) {
        assert.equal(rewriteHosts(await readFile(join(folder, file), "utf8"), CURRENT, ACME).count, 0, file);
      }
      const docs = await readFile(join(folder, "docs/sign-in.md"), "utf8");
      assert.ok(docs.includes(`- \`BETTER_AUTH_URL\`: press Enter for \`https://${ACME.appHost}\`.`));
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  test("--dry-run writes nothing", async () => {
    const folder = await tempRoot();
    try {
      const said: string[] = [];
      const changes = await configureSite(folder, request({ domain: "acme.dev", dryRun: true }), (line) => said.push(line));
      assert.equal(changes.length, 4);
      assert.equal(said.at(-1), "Dry run: nothing written.");
      assert.equal(await readFile(join(folder, "server/site.ts"), "utf8"), realSite);
      assert.equal(await readFile(join(folder, "vercel.json"), "utf8"), realVercel);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  test("writes neither file when vercel.json can't be rewritten", async () => {
    const folder = await tempRoot();
    try {
      const config = JSON.parse(realVercel);
      config.rewrites[0].has[0].value.eq = "other.example.org";
      const broken = `${JSON.stringify(config, null, 2)}\n`;
      await writeFile(join(folder, "vercel.json"), broken);
      await assert.rejects(configureSite(folder, request({ domain: "acme.dev" }), () => {}), /names host other\.example\.org/);
      assert.equal(await readFile(join(folder, "server/site.ts"), "utf8"), realSite);
      assert.equal(await readFile(join(folder, "vercel.json"), "utf8"), broken);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  test("the command line, run from a copy of the script, rewrites the files beside it", async () => {
    const folder = await tempRoot();
    try {
      // The copy's ../ is the temp folder, never this repo; its package.json makes tsx load it as a module.
      await copyFile(join(root, "scripts/site-configure.ts"), join(folder, "scripts/site-configure.ts"));
      await writeFile(join(folder, "package.json"), '{ "type": "module" }\n');
      const run = (args: string[]) =>
        promisify(execFile)(process.execPath, ["--import", "tsx", join(folder, "scripts/site-configure.ts"), ...args], {
          cwd: root,
          env: { PATH: process.env.PATH },
        });

      await assert.rejects(run(["--name", 'Bad "name"']), (error) => {
        const { code, stderr } = error as { code: number; stderr: string };
        assert.equal(code, 1);
        assert.match(stderr, /can't hold quotes/);
        assert.match(stderr, /Usage:/);
        return true;
      });
      assert.match((await run(["--help"])).stdout, /^Usage:/);

      const { stdout } = await run(["--name", "Acme Co", "--domain", "acme.dev"]);
      assert.ok(stdout.includes(`server/site.ts: APP_HOST ${JSON.stringify(APP_HOST)} -> "app.acme.dev"`), stdout);
      assert.deepEqual(readSiteFile(await readFile(join(folder, "server/site.ts"), "utf8")), ACME);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
