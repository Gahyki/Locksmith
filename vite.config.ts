import { readdirSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { SIGN_IN_PATH } from "./server/registrationContract.ts";
import { SITE_NAME } from "./server/site.ts";
import { HOST_PAIRS, type HostRole, hostRole, vercelDestination, vercelSource } from "./src/hosts.ts";
import vercel from "./vercel.json" with { type: "json" };

const apiTarget = process.env.API_PROXY_TARGET ?? "http://127.0.0.1:3001";

type Condition = { type: string; value: { eq: string } };
type Rule = { source: string; has?: Condition[]; missing?: Condition[] };
type Redirect = Rule & { destination: string; permanent: boolean };
type Rewrite = Rule & { destination: string };
type HeaderRule = Rule & { headers: { key: string; value: string }[] };
const { redirects, rewrites, headers } = vercel as { redirects: Redirect[]; rewrites: Rewrite[]; headers: HeaderRule[] };

/** vercel.json's site-wide response headers (not its per-host ones), so `vite preview` serves the deployed CSP. */
const deployedHeaders = Object.fromEntries(
  headers
    .filter((rule) => rule.source === "/(.*)" && !rule.has && !rule.missing)
    .flatMap((rule) => rule.headers)
    .map(({ key, value }) => [key, value]),
);

/** The address the request was sent to, or null when its Host can't be read. */
function addressOf(request: IncomingMessage) {
  try {
    return new URL(request.url ?? "/", `http://${request.headers.host ?? ""}`);
  } catch {
    return null;
  }
}

const PUBLIC_DIR = fileURLToPath(new URL("./public", import.meta.url));

/** Every file under public/, at the path the build serves it: Vercel's filesystem step serves them on every host. */
const PUBLIC_FILES = readdirSync(PUBLIC_DIR, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => `/${relative(PUBLIC_DIR, join(entry.parentPath, entry.name)).split(sep).join("/")}`);

/** On an app host, the paths Vite serves: the sign-in's page and public/'s files. */
const APP_HOST_FILES: ReadonlySet<string> = new Set([SIGN_IN_PATH, ...PUBLIC_FILES]);

/**
 * vercel.json's host split, for `vite preview` on the local pair in src/hosts.ts: on an app host,
 * only the sign-in's page and its files are Vite's; every other path goes to the API's gate, which
 * serves the landing at "/" (this build's index.html, read from the API's appDir) and the private pages.
 */
function servedByVite(request: IncomingMessage) {
  const url = addressOf(request);
  if (!url) {
    return true;
  }
  const appHost = HOST_PAIRS.some((pair) => pair.app === url.hostname);
  return !appHost || APP_HOST_FILES.has(url.pathname) || /^\/assets\/.+$/.test(url.pathname);
}

const PRODUCTION = HOST_PAIRS[0];

/** Whether vercel.json's `rule` applies on production's `host`. */
const appliesTo = (rule: Rule, host: string) =>
  (rule.has ?? []).every((condition) => condition.value.eq === host) &&
  (rule.missing ?? []).every((condition) => condition.value.eq !== host);

/** vercel.json's redirect for `url`, on a local `host`, with production's origins swapped for the local pair's; or undefined. */
function localRedirect(url: URL, host: HostRole) {
  if (host.role === "single") {
    return undefined;
  }
  const local =
    host.role === "site" ? { site: url.origin, app: host.app, here: PRODUCTION.site } : { site: host.site, app: url.origin, here: PRODUCTION.app };
  for (const rule of redirects) {
    const location = appliesTo(rule, local.here) ? vercelDestination(rule, url.pathname) : null;
    if (location !== null) {
      const target = URL.parse(location);
      const origin =
        target?.origin === `https://${PRODUCTION.site}` ? local.site : target?.origin === `https://${PRODUCTION.app}` ? local.app : null;
      return {
        status: rule.permanent ? 308 : 307,
        location: target && origin ? `${origin}${target.pathname}${target.search}${target.hash}` : location,
      };
    }
  }
}

/** The sign-in API's paths, which vercel.json routes on the app host alone. */
const signInApi = rewrites
  .filter((rule) => rule.source.startsWith("/api/") && rule.has?.some((condition) => condition.value.eq === PRODUCTION.app))
  .map((rule) => vercelSource(rule.source));

/**
 * The rest of the split, ahead of the proxy: vercel.json's redirects (a site host sends its sign-in
 * to the app host), and a site host has no sign-in API, as vercel.json's app-host-only rewrites have it.
 */
const hostRules: Plugin = {
  name: "host-rules",
  configurePreviewServer(server) {
    server.middlewares.use((request, response, next) => {
      const url = addressOf(request);
      const host = url ? hostRole(url) : undefined;
      const redirect = url && host ? localRedirect(url, host) : undefined;
      if (redirect) {
        response.writeHead(redirect.status, { Location: redirect.location }).end();
      } else if (host?.role === "site" && signInApi.some((pattern) => pattern.test(url?.pathname ?? ""))) {
        response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found.");
      } else {
        next();
      }
    });
  },
};

/** index.html's title is SITE_NAME, the public home's, for whatever reads the page before its script runs. */
const siteTitle: Plugin = {
  name: "site-title",
  transformIndexHtml: (html) =>
    html.replace(/<title>[^<]*<\/title>/, () => `<title>${SITE_NAME.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</title>`),
};

export default defineConfig({
  plugins: [react(), tailwindcss(), hostRules, siteTitle],
  build: {
    // Library code ships in its own chunks, so a deploy that only changes
    // app code keeps their file names and browsers reuse them.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "react-vendor", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 20 },
            { name: "vendor", test: /node_modules[\\/]/, priority: 10 },
          ],
        },
      },
    },
  },
  server: {
    strictPort: true,
    // Optional dev preview through an HTTPS tunnel: set TUNNEL_HOST to the
    // tunnel's host suffix (e.g. ".example.dev"). Bind stays loopback; HMR
    // websockets ride the tunnel's HTTPS edge.
    ...(process.env.TUNNEL_HOST
      ? {
          allowedHosts: [process.env.TUNNEL_HOST],
          hmr: { protocol: "wss", clientPort: 443 },
        }
      : {}),
    proxy: {
      "/api": apiTarget,
    },
  },
  preview: {
    // Vercel sends no CORS headers; these add Vary: Origin, which changes what the browser reuses from its cache.
    cors: false,
    headers: deployedHeaders,
    // In order: the first key that matches wins.
    proxy: {
      "/api": apiTarget,
      "^/": {
        target: apiTarget,
        changeOrigin: true,
        bypass: (request) => (servedByVite(request) ? request.url : undefined),
      },
    },
  },
});
