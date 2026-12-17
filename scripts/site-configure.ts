// Sets the site's name and hosts: npm run site:configure -- --name "<Name>" --domain <apex>.
// Rewrites server/site.ts's constants, every host condition and destination in vercel.json, and the hosts named
// in TEXT_FILES; needs no settings.
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const SITE_USAGE = [
  "Usage:",
  '  npm run site:configure -- --name "<Name>" --domain <apex> [--site-host <host>] [--app-host <host>] [--dry-run]',
  "",
  "  --name       The site's name: page titles, the authenticator entry's issuer and alert emails.",
  "  --domain     Sets the public host to www.<apex> and the sign-in host to app.<apex>.",
  "  --site-host  The public host, in place of www.<apex>.",
  "  --app-host   The sign-in host, in place of app.<apex>.",
  "  --dry-run    Print what would change and write nothing.",
  "  --help       Print this and change nothing.",
  "Any option left out keeps its current value.",
].join("\n");

/** What server/site.ts holds. */
export type Site = { name: string; siteHost: string; appHost: string };

/** site:configure's arguments, checked: each value is lowercased (hosts) or trimmed (name). */
export type SiteRequest = { name?: string; domain?: string; siteHost?: string; appHost?: string; dryRun: boolean };

/** `--help`, which asks for SITE_USAGE alone. */
export const HELP = "help";

/** Bad arguments: the script prints the message and SITE_USAGE. */
export class SiteUsageError extends Error {}

const SITE_FILE = "server/site.ts";
const VERCEL_FILE = "vercel.json";
/** Docs and examples that name the hosts; each one that exists gets the new hosts too. */
export const TEXT_FILES = ["docs/sign-in.md", ".env.example", "README.md", "deploy/README.md", "AGENTS.md"];
const NAME_MAX_LENGTH = 64;
/** src/hosts.ts's local pair, site.localhost and app.localhost. */
const LOCAL_SUFFIX = ".localhost";

/** Why `name` can't be the site's name, or null. It lands in TypeScript string literals and the TOTP issuer. */
export function nameProblem(name: string): string | null {
  if (name.trim() === "") {
    return "The name is empty.";
  }
  if (name.length > NAME_MAX_LENGTH) {
    return `The name is longer than ${NAME_MAX_LENGTH} characters.`;
  }
  if (/[\p{C}\p{Zl}\p{Zp}"'`\\]/u.test(name)) {
    return "The name can't hold quotes, backslashes, newlines, or control or invisible formatting characters.";
  }
  // An authenticator entry's label is "<issuer>:<email>".
  if (name.includes(":")) {
    return "The name can't hold a colon: it is the authenticator entry's issuer.";
  }
  return null;
}

/** Why `host` can't be one of the site's hosts, or null. Wants a lowercase DNS name of two labels or more. */
export function hostProblem(host: string): string | null {
  const labels = host.split(".");
  if (host.length > 253 || labels.length < 2) {
    return `"${host}" is not a host name such as example.com.`;
  }
  if (!labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    return `"${host}" is not a host name: use letters, digits, hyphens and dots, with no scheme, port or path.`;
  }
  if (/^\d+$/.test(labels[labels.length - 1])) {
    return `"${host}" is an IP address; use a host name.`;
  }
  if (host === "localhost" || host.endsWith(LOCAL_SUFFIX)) {
    return `"${host}" is a *${LOCAL_SUFFIX} host, which src/hosts.ts keeps for the local pair.`;
  }
  return null;
}

function checked(value: string | undefined, problem: (value: string) => string | null) {
  const message = value === undefined ? null : problem(value);
  if (message) {
    throw new SiteUsageError(message);
  }
  return value;
}

/** site:configure's arguments, or HELP; throws SiteUsageError when they don't fit SITE_USAGE or a value is bad. */
export function parseSiteArgs(args: readonly string[]): SiteRequest | typeof HELP {
  let values: Record<string, string | boolean | undefined>;
  try {
    ({ values } = parseArgs({
      args: [...args],
      strict: true,
      allowPositionals: false,
      options: {
        name: { type: "string" },
        domain: { type: "string" },
        "site-host": { type: "string" },
        "app-host": { type: "string" },
        "dry-run": { type: "boolean" },
        help: { type: "boolean" },
      },
    }));
  } catch (error) {
    throw new SiteUsageError(error instanceof Error ? error.message : String(error));
  }
  if (values.help === true) {
    return HELP;
  }
  const text = (key: string) => {
    const value = values[key];
    return typeof value === "string" ? value : undefined;
  };
  const host = (key: string) => checked(text(key)?.trim().toLowerCase(), hostProblem);
  const given = {
    name: checked(text("name")?.trim(), nameProblem),
    domain: host("domain"),
    siteHost: host("site-host"),
    appHost: host("app-host"),
  };
  const fields = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined));
  if (Object.keys(fields).length === 0) {
    throw new SiteUsageError("Give --name, --domain, --site-host or --app-host.");
  }
  return { ...fields, dryRun: values["dry-run"] === true };
}

/** The site `request` asks for, from the `current` one; throws SiteUsageError when the two hosts would be one. */
export function targetSite(current: Site, request: SiteRequest): Site {
  const next: Site = {
    name: request.name ?? current.name,
    siteHost: request.siteHost ?? (request.domain ? `www.${request.domain}` : current.siteHost),
    appHost: request.appHost ?? (request.domain ? `app.${request.domain}` : current.appHost),
  };
  for (const host of [next.siteHost, next.appHost]) {
    checked(host, hostProblem);
  }
  if (next.siteHost === next.appHost) {
    throw new SiteUsageError(`The public host and the sign-in host are both ${next.siteHost}; they must differ.`);
  }
  return next;
}

const SITE_CONSTANTS = { name: "SITE_NAME", siteHost: "SITE_HOST", appHost: "APP_HOST" } as const;

/** The line `export const <constant> = "<value>";`, which server/site.ts must hold exactly once. */
function constantLine(source: string, constant: string) {
  const pattern = new RegExp(`^export const ${constant} = ("(?:[^"\\\\\\n]|\\\\.)*");$`, "gm");
  const matches = [...source.matchAll(pattern)];
  if (matches.length !== 1) {
    throw new Error(`${SITE_FILE} must hold one line \`export const ${constant} = "...";\`; found ${matches.length}.`);
  }
  return { pattern, value: JSON.parse(matches[0][1]) as string };
}

/** server/site.ts's name and hosts. */
export function readSiteFile(source: string): Site {
  const site: Site = {
    name: constantLine(source, SITE_CONSTANTS.name).value,
    siteHost: constantLine(source, SITE_CONSTANTS.siteHost).value,
    appHost: constantLine(source, SITE_CONSTANTS.appHost).value,
  };
  if (site.siteHost === site.appHost) {
    throw new Error(`${SITE_FILE} gives both hosts as ${site.siteHost}.`);
  }
  return site;
}

/** server/site.ts with `next`'s values in its three constants; everything else as it was. */
export function rewriteSiteFile(source: string, next: Site): string {
  let text = source;
  for (const [key, constant] of Object.entries(SITE_CONSTANTS) as [keyof Site, string][]) {
    const { pattern } = constantLine(text, constant);
    text = text.replace(pattern, () => `export const ${constant} = ${JSON.stringify(next[key])};`);
  }
  return text;
}

type Rule = Record<string, unknown>;
const RULE_LISTS = ["routes", "redirects", "rewrites", "headers"] as const;
const DESTINATION_KEYS = ["destination", "dest"] as const;

/**
 * vercel.json with every host condition and every destination on `from`'s hosts moved to `to`'s, written as
 * JSON with a 2-space indent and a trailing newline, keys in their order. `changes` says what moved. Throws on
 * a host condition that isn't an exact `{ eq }` match of one of `from`'s hosts.
 */
export function rewriteVercel(source: string, from: Site, to: Site): { text: string; changes: string[] } {
  const config: Record<string, unknown> = JSON.parse(source);
  const moves = new Map([
    [from.siteHost, to.siteHost],
    [from.appHost, to.appHost],
  ]);
  const counts = new Map([...moves.keys()].map((host) => [host, { conditions: 0, destinations: 0 }]));
  const moved = (host: string) => moves.get(host);
  const tally = (host: string, field: "conditions" | "destinations") => {
    const count = counts.get(host);
    if (count) {
      count[field] += 1;
    }
  };

  for (const list of RULE_LISTS) {
    const rules = config[list];
    if (rules === undefined) {
      continue;
    }
    if (!Array.isArray(rules)) {
      throw new Error(`${VERCEL_FILE}: "${list}" is not a list.`);
    }
    for (const rule of rules as Rule[]) {
      for (const key of ["has", "missing"]) {
        for (const condition of (rule[key] ?? []) as Rule[]) {
          if (condition.type !== "host") {
            continue;
          }
          const value = condition.value as Rule | undefined;
          const eq = value?.eq;
          if (typeof eq !== "string" || Object.keys(value ?? {}).length !== 1) {
            throw new Error(`${VERCEL_FILE}: a host condition must be exactly { "eq": "<host>" }: ${JSON.stringify(condition)}`);
          }
          const host = moved(eq);
          if (host === undefined) {
            throw new Error(`${VERCEL_FILE} names host ${eq}, which ${SITE_FILE} doesn't; fix one of them by hand first.`);
          }
          condition.value = { eq: host };
          tally(eq, "conditions");
        }
      }
      for (const key of DESTINATION_KEYS) {
        const destination = rule[key];
        const parts = typeof destination === "string" ? destination.match(/^(https?:\/\/)([^/?#]+)(.*)$/s) : null;
        const host = parts ? moved(parts[2]) : undefined;
        if (parts && host !== undefined) {
          rule[key] = `${parts[1]}${host}${parts[3]}`;
          tally(parts[2], "destinations");
        }
      }
    }
  }

  const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
  const changes = [...counts]
    .filter(([host, count]) => moved(host) !== host && count.conditions + count.destinations > 0)
    .map(
      ([host, count]) =>
        `${VERCEL_FILE}: ${host} -> ${moved(host)} in ${plural(count.conditions, "host condition")} and ${plural(count.destinations, "destination")}`,
    );
  return { text: `${JSON.stringify(config, null, 2)}\n`, changes };
}

/**
 * `text` with each whole host name of `from` moved to `to`'s: not part of a longer name, so `you@example.com`
 * stays. `count` is how many moved.
 */
export function rewriteHosts(text: string, from: Site, to: Site): { text: string; count: number } {
  const moves = new Map([
    [from.siteHost, to.siteHost],
    [from.appHost, to.appHost],
  ]);
  const hosts = [...moves.keys()].sort((a, b) => b.length - a.length).map((host) => host.replaceAll(".", "\\."));
  let count = 0;
  const rewritten = text.replace(new RegExp(`(?<![\\w.-])(?:${hosts.join("|")})(?![\\w-]|\\.[\\w-])`, "g"), (host) => {
    const moved = moves.get(host) ?? host;
    count += moved === host ? 0 : 1;
    return moved;
  });
  return { text: rewritten, count };
}

/** The file at `path`, or null when there is none. */
async function readIfThere(path: string) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

/**
 * Applies `request` to server/site.ts, vercel.json and TEXT_FILES under `root`, writing none until every
 * rewrite succeeds, or none with `dryRun`. Says each change; returns them, empty when the site already matches.
 */
export async function configureSite(root: string, request: SiteRequest, say: (line: string) => void): Promise<string[]> {
  const sitePath = join(root, SITE_FILE);
  const vercelPath = join(root, VERCEL_FILE);
  const [siteSource, vercelSource, ...textSources] = await Promise.all([
    readFile(sitePath, "utf8"),
    readFile(vercelPath, "utf8"),
    ...TEXT_FILES.map((file) => readIfThere(join(root, file))),
  ]);
  const current = readSiteFile(siteSource);
  const next = targetSite(current, request);
  const siteText = rewriteSiteFile(siteSource, next);
  const vercel = rewriteVercel(vercelSource, current, next);
  const texts = TEXT_FILES.flatMap((file, index) => {
    const source = textSources[index];
    return source === null ? [] : [{ file, source, ...rewriteHosts(source, current, next) }];
  }).filter(({ count }) => count > 0);

  const changes = [
    ...(Object.entries(SITE_CONSTANTS) as [keyof Site, string][])
      .filter(([key]) => current[key] !== next[key])
      .map(([key, constant]) => `${SITE_FILE}: ${constant} ${JSON.stringify(current[key])} -> ${JSON.stringify(next[key])}`),
    ...vercel.changes,
    ...texts.map(({ file, count }) => `${file}: ${count} host name${count === 1 ? "" : "s"} moved`),
  ];
  if (vercel.text !== vercelSource && vercel.changes.length === 0) {
    changes.push(`${VERCEL_FILE}: rewritten with a 2-space indent`);
  }
  if (changes.length === 0) {
    say("Nothing to change: the site already has this name and these hosts.");
    return changes;
  }
  for (const change of changes) {
    say(change);
  }
  if (request.dryRun) {
    say("Dry run: nothing written.");
    return changes;
  }
  if (siteText !== siteSource) {
    await writeFile(sitePath, siteText);
  }
  if (vercel.text !== vercelSource) {
    await writeFile(vercelPath, vercel.text);
  }
  for (const { file, text } of texts) {
    await writeFile(join(root, file), text);
  }
  if (next.appHost !== current.appHost) {
    say(`Set BETTER_AUTH_URL to https://${next.appHost} wherever the server runs.`);
  }
  return changes;
}

const isEntry = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  const say = (line: string) => console.log(line);
  try {
    const request = parseSiteArgs(process.argv.slice(2));
    if (request === HELP) {
      say(SITE_USAGE);
    } else {
      await configureSite(fileURLToPath(new URL("..", import.meta.url)), request, say);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    if (error instanceof SiteUsageError) {
      console.error(SITE_USAGE);
    }
    process.exitCode = 1;
  }
}
