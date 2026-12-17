import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveConfig } from "vite";
import { APP_PAGES } from "../../server/appPages.js";
import { BUILD_DIRS, SITE_CSP } from "../../server/appGate.js";
import { SIGN_IN_PATH } from "../../server/registrationContract.js";
import { APP_HOST, SITE_HOST } from "../../server/site.js";
import { HOST_PAIRS, vercelDestination, vercelSource } from "../../src/hosts.js";
import { otherHostPage, ROUTE_PATHS } from "../../src/router.js";
import { cspDirectives } from "../helpers/csp.js";

type Condition = { type: string; value: { eq: string } };
type Conditional = { has?: Condition[]; missing?: Condition[] };
type VercelConfig = {
  buildCommand: string;
  outputDirectory: string;
  functions: Record<string, { includeFiles?: string }>;
  routes: (Conditional & { src: string; dest: string })[];
  redirects: (Conditional & { source: string; destination: string; permanent: boolean })[];
  rewrites: (Conditional & { source: string; destination: string })[];
  headers: (Conditional & { source: string; headers: { key: string; value: string }[] })[];
};

const vercel: VercelConfig = JSON.parse(await readFile(new URL("../../vercel.json", import.meta.url), "utf8"));
const { site: SITE, app: APP } = HOST_PAIRS[0];
const PREVIEW = "thetemplate-git-main-team.vercel.app";

/** What dist/ holds after a build: index.html, every file under public/ (as vite.config.ts lists them), and hashed files under assets/. */
const PUBLIC_DIR = fileURLToPath(new URL("../../public/", import.meta.url));
const PUBLIC_FILES = (await readdir(PUBLIC_DIR, { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile())
  .map((entry) => `/${relative(PUBLIC_DIR, join(entry.parentPath, entry.name)).split(sep).join("/")}`);
const isStatic = (path: string) => path === "/index.html" || PUBLIC_FILES.includes(path) || /^\/assets\/[^/]+$/.test(path);
/** One function per api/*.ts file, answering on every host. */
const API_FILES = await readdir(new URL("../../api/", import.meta.url));
const FUNCTIONS = API_FILES.map((name) => (name === "index.ts" ? "/api" : `/api/${name.replace(/\.ts$/, "")}`));

const hostIs = (condition: Condition, host: string) => {
  assert.equal(condition.type, "host", "the model reads only host conditions");
  return condition.value.eq === host;
};
const appliesTo = (rule: Conditional, host: string) =>
  (rule.has ?? []).every((condition) => hostIs(condition, host)) &&
  (rule.missing ?? []).every((condition) => !hostIs(condition, host));

type Outcome = { file: string } | { fn: string } | { redirect: number; location: string } | { status: 404 };
const fileOrFunction = (path: string): Outcome | undefined =>
  FUNCTIONS.includes(path) ? { fn: path } : isStatic(path) ? { file: path } : undefined;

/**
 * vercel.json in Vercel's order (@vercel/routing-utils' getTransformedRoutes): routes, redirects,
 * headers, then the filesystem (dist/ and api/*.ts, with index.html for "/"), then the first
 * matching rewrite. A function sees the request's own path. `headers` are vercel.json's keys only.
 */
function serve(host: string, path: string): { outcome: Outcome; headers: string[] } {
  for (const route of vercel.routes) {
    if (new RegExp(route.src).test(path) && appliesTo(route, host)) {
      return { outcome: fileOrFunction(route.dest) ?? { status: 404 }, headers: [] };
    }
  }
  for (const redirect of vercel.redirects) {
    const location = vercelDestination(redirect, path);
    if (location !== null && appliesTo(redirect, host)) {
      return { outcome: { redirect: redirect.permanent ? 308 : 307, location }, headers: [] };
    }
  }
  const headers = vercel.headers
    .filter((rule) => vercelSource(rule.source).test(path) && appliesTo(rule, host))
    .flatMap((rule) => rule.headers.map((header) => header.key));
  const found = fileOrFunction(path === "/" ? "/index.html" : path);
  if (found) {
    return { outcome: found, headers };
  }
  const rewrite = vercel.rewrites.find((candidate) => vercelSource(candidate.source).test(path) && appliesTo(candidate, host));
  return { outcome: (rewrite && fileOrFunction(rewrite.destination)) ?? { status: 404 }, headers };
}

const SPA = { file: "/index.html" };
const GATE = { fn: "/api" };
const NOT_FOUND = { status: 404 };
const ANY_OTHER = ["/nope", "/home", "/sign-in/", "/SIGN-IN", "/sign-in/x", "/private/", "/apiary", "/private-assets/index-a1.js", "/assets/", "/index"];
const API_FUNCTIONS = ["/api", "/api/health"];
const SIGN_IN_API = ["/api/auth/sign-in/email", "/api/auth/get-session", "/api/auth/register/check", "/api/me"];
const STATIC_FILES = ["/assets/index-a1.js", "/favicon.svg", "/robots.txt"];
const APP_PAGE_PATHS = APP_PAGES.map((page) => page.path);

/** The keys serve() reads. Vercel acts on others it would skip (trailingSlash, statusCode, methods), so those fail here. */
const MODELED: Record<"routes" | "redirects" | "rewrites" | "headers", string[]> = {
  routes: ["src", "has", "missing", "dest"],
  redirects: ["source", "has", "missing", "destination", "permanent"],
  rewrites: ["source", "has", "missing", "destination"],
  headers: ["source", "has", "missing", "headers"],
};
const BUILD_KEYS = ["installCommand", "buildCommand", "outputDirectory", "framework", "functions"];

test("vercel.json has only the fields the model reads", () => {
  const keysOutside = (value: object, known: string[]) => Object.keys(value).filter((key) => !known.includes(key));
  assert.deepEqual(keysOutside(vercel, [...BUILD_KEYS, ...Object.keys(MODELED)]), []);
  for (const [list, known] of Object.entries(MODELED)) {
    for (const rule of vercel[list as keyof typeof MODELED]) {
      assert.deepEqual(keysOutside(rule, known), [], `${list} ${JSON.stringify(rule)}`);
    }
  }
});

test("the model's filesystem is the build's: public/'s files, api/ the app and its health check", () => {
  assert.ok(PUBLIC_FILES.includes("/favicon.svg"), "index.html's icon");
  assert.deepEqual([...API_FILES].sort(), ["health.ts", "index.ts"]);
  assert.deepEqual([...FUNCTIONS].sort(), [...API_FUNCTIONS].sort());
});

for (const host of [SITE, PREVIEW]) {
  test(`${host} serves the page for every path outside /api, and has no sign-in API`, () => {
    for (const path of ["/", "/index.html", ...STATIC_FILES]) {
      assert.deepEqual(serve(host, path).outcome, { file: path === "/" ? "/index.html" : path }, path);
    }
    for (const path of [...APP_PAGE_PATHS, ...ANY_OTHER]) {
      assert.deepEqual(serve(host, path).outcome, SPA, path);
    }
    for (const path of API_FUNCTIONS) {
      assert.deepEqual(serve(host, path).outcome, { fn: path }, path);
    }
    for (const path of [...SIGN_IN_API, "/api/x", "/api/private-assets/x.js"]) {
      assert.deepEqual(serve(host, path).outcome, NOT_FOUND, path);
    }
    for (const path of ["/", SIGN_IN_PATH, "/assets/index-a1.js", "/nope"]) {
      assert.ok(!serve(host, path).headers.includes("X-Robots-Tag"), path);
    }
  });
}

test(`${SITE} sends ${SIGN_IN_PATH} to the app host; a preview keeps it, as the page does`, () => {
  // 307, not 308: a browser may keep a 308.
  assert.deepEqual(serve(SITE, SIGN_IN_PATH).outcome, { redirect: 307, location: `https://${APP}${SIGN_IN_PATH}` });
  assert.deepEqual(serve(PREVIEW, SIGN_IN_PATH).outcome, SPA);
});

test(`${APP} sends every path but ${SIGN_IN_PATH}, the files it needs and the API to the app host's gate`, () => {
  for (const path of ["/", "/index.html", ...APP_PAGE_PATHS, ...ANY_OTHER]) {
    assert.deepEqual(serve(APP, path).outcome, GATE, path);
  }
  assert.deepEqual(serve(APP, SIGN_IN_PATH).outcome, SPA);
  for (const path of STATIC_FILES) {
    assert.deepEqual(serve(APP, path).outcome, { file: path }, path);
  }
  for (const path of [...SIGN_IN_API, "/api/auth/anything"]) {
    assert.deepEqual(serve(APP, path).outcome, GATE, path);
  }
  for (const path of API_FUNCTIONS) {
    assert.deepEqual(serve(APP, path).outcome, { fn: path }, path);
  }
  for (const path of ["/api/x", "/api/private-assets/x.js"]) {
    assert.deepEqual(serve(APP, path).outcome, NOT_FOUND, path);
  }
  for (const path of [SIGN_IN_PATH, "/assets/index-a1.js", "/nope", "/private-assets/index-a1.js"]) {
    assert.ok(serve(APP, path).headers.includes("X-Robots-Tag"), path);
  }
  // Answered before vercel.json's headers, so the gate sets its own.
  assert.deepEqual(serve(APP, "/").headers, []);
});

test(`the only page rules outside the catch-alls are ${SIGN_IN_PATH}'s`, () => {
  const catchAll = "/((?!api(?:/|$)).*)";
  const pageSources = [...vercel.redirects, ...vercel.rewrites]
    .map((rule) => rule.source)
    .filter((source) => source !== catchAll && !source.startsWith("/api/"));
  assert.deepEqual(pageSources, [SIGN_IN_PATH, SIGN_IN_PATH]);
  assert.deepEqual(
    vercel.routes.map((route) => route.src),
    ["^/(?:index\\.html)?$"],
  );
});

test("vercel.json serves the page's routes on every host, and redirects them where the page itself sends them", () => {
  const paths = Object.values(ROUTE_PATHS);
  assert.ok(paths.includes("/") && paths.includes(SIGN_IN_PATH), JSON.stringify(paths));
  for (const host of [SITE, APP, PREVIEW]) {
    for (const path of paths) {
      const { outcome } = serve(host, path);
      const page = otherHostPage({ protocol: "https:", hostname: host, port: "", pathname: path, hash: "" });
      if ("redirect" in outcome) {
        assert.equal(outcome.location, page, `${host}${path}`);
      } else if (host === APP && path !== ROUTE_PATHS.home && path !== SIGN_IN_PATH) {
        // A public page's path on the app host is the gate's, which serves no such page; only the dev server boots the page there.
        assert.deepEqual(outcome, GATE, `${host}${path}`);
      } else {
        assert.equal(page, null, `${host}${path}`);
        assert.ok("file" in outcome || "fn" in outcome, `${host}${path}`);
      }
    }
  }
});

test("every host rule names server/site.ts's hosts, by exact match, as src/hosts.ts's production pair", () => {
  assert.deepEqual(HOST_PAIRS[0], { site: SITE_HOST, app: APP_HOST });
  const conditions = [...vercel.routes, ...vercel.redirects, ...vercel.rewrites, ...vercel.headers].flatMap((rule) => [
    ...(rule.has ?? []),
    ...(rule.missing ?? []),
  ]);
  assert.deepEqual([...new Set(conditions.map((condition) => condition.value.eq))].sort(), [APP_HOST, SITE_HOST].sort());
  for (const condition of conditions) {
    // A string value would be a regex (and adds ?host= to a rewrite); eq is an exact match.
    const { eq } = condition.value;
    assert.deepEqual(condition, { type: "host", value: { eq } });
  }
  // Every destination off this deployment is one of the two hosts, over https.
  for (const { destination } of [...vercel.redirects, ...vercel.rewrites]) {
    if (!destination.startsWith("/")) {
      const url = new URL(destination);
      assert.equal(url.protocol, "https:", destination);
      assert.ok(url.host === APP_HOST || url.host === SITE_HOST, destination);
    }
  }
});

test("the private build and the site's page, the landing, ship inside the function that answers the gate", () => {
  assert.deepEqual(vercel.functions, {
    "api/index.ts": { includeFiles: `{${BUILD_DIRS.privateDir}/**,${BUILD_DIRS.appDir}/index.html}` },
  });
});

test("vercel.json's build command writes the files the function bundles", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const { scripts } = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));
  assert.equal(vercel.buildCommand, "npm run build");
  const steps: string[] = scripts.build.split(" && ");
  assert.ok(steps.includes("npm run build:private"), scripts.build);
  assert.equal(scripts["build:private"], "vite build --config vite.private.config.ts");
  assert.equal(steps.at(-1), "vite build");
  const outDir = async (configFile?: string) =>
    resolve(root, (await resolveConfig({ root, configFile, logLevel: "silent" }, "build")).build.outDir);
  assert.equal(await outDir("vite.private.config.ts"), resolve(root, BUILD_DIRS.privateDir));
  assert.equal(await outDir(), resolve(root, BUILD_DIRS.appDir));
  assert.equal(vercel.outputDirectory, BUILD_DIRS.appDir);
});

test("every app path gets a CSP that keeps code same-origin and pins fetch origins", () => {
  const isCsp = (header: { key: string }) => header.key.toLowerCase() === "content-security-policy";
  const cspHeaders = vercel.headers.flatMap((candidate) => candidate.headers).filter(isCsp);
  // The checks below read one CSP, so no rule may add another.
  assert.equal(cspHeaders.length, 1, "want exactly one CSP header");
  for (const host of [SITE, APP, PREVIEW]) {
    for (const path of ["/", SIGN_IN_PATH, "/nope", "/private/", "/assets/index-a1.js"]) {
      const { outcome, headers } = serve(host, path);
      if ("file" in outcome) {
        assert.ok(headers.includes("Content-Security-Policy"), `${host}${path}`);
      }
    }
  }

  // The gate sends the same CSP with the landing, which vercel.json's headers don't reach.
  assert.equal(SITE_CSP, cspHeaders[0].value);

  const directives = cspDirectives(cspHeaders[0].value);
  assert.deepEqual(
    Object.fromEntries(
      ["script-src", "style-src", "connect-src", "object-src"].map((name) => [
        name,
        directives.get(name),
      ]),
    ),
    {
      "script-src": "'self'",
      "style-src": "'self'",
      "connect-src": "'self'",
      "object-src": "'none'",
    },
  );
});
