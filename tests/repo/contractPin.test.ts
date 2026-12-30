import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const contract = join(root, "contract");
const read = (path: string) => readFileSync(join(contract, path), "utf8");
const json = (path: string) => JSON.parse(read(path));
const text = read("CONTRACT.md");

type Route = { id: string; method: string; path: string; on: string; perIp: { max: number; window: number } | null; budget: string | null; cookies?: Record<string, string | string[]>; pendingKind?: string };
type Option = { key: string; homes: string[]; env?: string | string[]; secret?: boolean | string[] };
type Expect = { problems: string[]; warnings?: string[]; routes?: string[]; throws?: boolean } | null;
type ConfigCase = { id: string; input: { file: Record<string, unknown>; env: Record<string, string> }; effective?: Record<string, unknown>; fingerprint?: string; ts: Expect; kotlin: Expect };

const errors = json("errors.json");
const routes = json("routes.json");
const options = json("config/options.json");
const cases: ConfigCase[] = json("config/cases.json").cases;
const routeList: Route[] = routes.routes;

/** Every backticked token of CONTRACT.md. */
const quoted = new Set([...text.matchAll(/`([^`\n]+)`/g)].map(([, token]) => token));

test("VERSION stays 0.1.x until the first release", () => {
  assert.match(read("VERSION"), /^0\.1\.(0|[1-9][0-9]*)\n$/);
});

test("SHA256SUMS lists every migration with its digest, in name order, and nothing else", () => {
  const names = readdirSync(join(contract, "migrations")).filter((name) => name.endsWith(".sql")).sort();
  assert.deepEqual(
    names,
    ["0001_better_auth.sql", "0002_auth_events.sql", "0003_user_role.sql", "0004_totp_last_step.sql", "0005_unique_keys.sql", "0006_site.sql", "0007_oidc.sql"],
  );
  const sums = names.map((name) => `${createHash("sha256").update(readFileSync(join(contract, "migrations", name))).digest("hex")}  ${name}\n`).join("");
  assert.equal(read("migrations/SHA256SUMS"), sums);
});

test("migrations 0001 and 0002 are byte for byte today's, and no file runs its own transaction", () => {
  for (const name of ["0001_better_auth.sql", "0002_auth_events.sql"]) {
    assert.deepEqual(readFileSync(join(contract, "migrations", name)), readFileSync(join(root, "db", "migrations", name)), name);
  }
  for (const name of readdirSync(join(contract, "migrations")).filter((file) => file.endsWith(".sql"))) {
    const sql = read(join("migrations", name)).replace(/^--.*$/gm, "");
    assert.doesNotMatch(sql, /\b(begin|commit|rollback|lock_timeout)\b/i, name);
  }
});

test("every contract JSON file is written in one form, which also rules out duplicate keys", () => {
  const files = readdirSync(contract, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".json"));
  assert.ok(files.length >= 16, files.join(" "));
  for (const file of files) {
    const body = read(file);
    assert.equal(body, `${JSON.stringify(JSON.parse(body), null, 2)}\n`, relative(contract, join(contract, file)));
  }
});

test("errors.json: UPPER_SNAKE codes with HTTP statuses, lowercase fragment codes, and a map onto them", () => {
  const codes = Object.entries(errors.codes) as [string, { status: number }][];
  for (const [code, { status }] of codes) {
    assert.match(code, /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/);
    assert.ok([400, 401, 403, 404, 409, 413, 415, 429, 500, 503].includes(status), code);
  }
  const fragments: string[] = errors.fragments.errors;
  assert.equal(new Set(fragments).size, fragments.length);
  for (const code of fragments) assert.match(code, /^[a-z]+(_[a-z]+)*$/);
  const mapped = Object.values(errors.betterAuthErrors.map).flatMap((value) => (typeof value === "string" ? [value] : Object.values(value as object)));
  for (const code of [...mapped, errors.betterAuthErrors.otherwise]) assert.ok(fragments.includes(code), code);
});

test("CONTRACT.md names every code and fragment code, and no code errors.json lacks", () => {
  const codes = Object.keys(errors.codes);
  for (const code of codes) assert.ok(quoted.has(code), `CONTRACT.md names ${code}`);
  // Env names and Spring's forwarded-header strategy are the other UPPER_SNAKE words it quotes.
  const notCodes = /^(LOCKSMITH_|BETTER_AUTH_|NODE_|DATABASE_URL$|WEB_SERVER$)/;
  const unknown = [...quoted].filter((token) => /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(token) && !notCodes.test(token) && !codes.includes(token));
  assert.deepEqual(unknown, []);
  const list = text.match(/\*\*Fragment codes\*\* are lowercase, from one list \(`errors.json`, `fragments`\): (.+)\.\n/);
  assert.ok(list, "the fragment list");
  assert.deepEqual([...list[1].matchAll(/`([a-z_]+)`/g)].map(([, code]) => code), errors.fragments.errors);
});

test("routes.json: R1-R16 without R10, one row per method and path, every reference defined", () => {
  assert.deepEqual(
    routeList.map((route) => route.id),
    ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "R9", "R11", "R12", "R13", "R14", "R15", "R16"],
  );
  assert.equal(new Set(routeList.map((route) => `${route.method} ${route.path}`)).size, routeList.length);
  const derived = new Set(["always", "totpOn", "passwordRedemption", "googleInvites", "inviteTotp", "linkOn", "setupOn"]);
  for (const route of routeList) {
    assert.match(route.path, /^(\/[a-z0-9-]+)+$/, route.id);
    for (const name of route.on.split(/ \|\| | && /)) assert.ok(derived.has(name) || /^sign(In|Up) ∋ (password|google|invite)$/.test(name), `${route.id}: ${name}`);
    if (route.budget !== null) assert.ok(routes.budgets[route.budget], `${route.id} budget`);
    for (const set of Object.values(route.cookies ?? {}).flat()) assert.ok(set === "none" || routes.cookieSets[set], `${route.id}: ${set}`);
    assert.equal(route.pendingKind !== undefined, ["R5", "R6", "R15", "R16"].includes(route.id), route.id);
  }
  const names = Object.keys(routes.cookies.list);
  for (const [name, set] of Object.entries(routes.cookieSets) as [string, { sets?: string[]; expires?: string[] }][]) {
    if (name === "description") continue;
    for (const cookie of [...(set.sets ?? []), ...(set.expires ?? [])]) assert.ok(names.includes(cookie), `${name}: ${cookie}`);
  }
});

test("CONTRACT.md's route table gives each route the method, path, per-IP limit and budget routes.json does", () => {
  const rows = new Map(
    [...text.matchAll(/^\| (R[0-9]+) \| `(GET|POST) (\S+)` \|.* \| (none|[0-9]+ \/ [0-9]+ s) \| (\w+) \|$/gm)].map(([, id, method, path, perIp, budget]) => [
      id,
      { method, path, perIp, budget },
    ]),
  );
  for (const route of routeList) {
    const row = rows.get(route.id);
    assert.ok(row, `CONTRACT.md has a row for ${route.id}`);
    assert.deepEqual(row, {
      method: route.method,
      path: route.path,
      perIp: route.perIp ? `${route.perIp.max} / ${route.perIp.window} s` : "none",
      budget: route.budget ?? "none",
    });
  }
  assert.equal(rows.size, routeList.length);
});

test("options.json: unique keys and env names, secrets never in the file, every env name and V-rule in CONTRACT.md", () => {
  const list: Option[] = options.options;
  assert.equal(new Set(list.map((option) => option.key)).size, list.length);
  const envs = list.flatMap((option) => (option.env === undefined ? [] : [option.env].flat()));
  assert.equal(new Set(envs).size, envs.length);
  for (const env of envs) {
    assert.match(env, /^LOCKSMITH_[A-Z0-9_]+$/);
    assert.ok(quoted.has(env), `CONTRACT.md names ${env}`);
  }
  for (const option of list) if (option.secret === true) assert.ok(!option.homes.includes("file"), option.key);
  for (const id of Object.keys(options.verdicts)) assert.match(text, new RegExp(`^- \\*\\*${id}\\b`, "m"));
  for (const reader of ["ts", "kotlin"]) for (const id of options.readers[reader]) assert.ok(options.verdicts[id], `${reader}: ${id}`);
});

test("cases.json: known verdicts, routes and env names; a fingerprint exactly when a case starts", () => {
  assert.equal(new Set(cases.map((item) => item.id)).size, cases.length);
  const envs = new Set((options.options as Option[]).flatMap((option) => (option.env === undefined ? [] : [option.env].flat())));
  const routeIds = new Set(routeList.map((route) => route.id));
  const roots = new Set((options.options as Option[]).map((option) => option.key.split(/[.[]/)[0]));
  for (const item of cases) {
    for (const name of Object.keys(item.input.env)) assert.ok(envs.has(name), `${item.id}: ${name}`);
    const unknownKeys = Object.keys(item.input.file).filter((key) => !roots.has(key));
    if (!item.ts?.problems.includes("V19") && !item.kotlin?.problems.includes("V19")) assert.deepEqual(unknownKeys, [], item.id);
    const starts = [item.ts, item.kotlin].some((expect) => expect !== null && expect.problems.length === 0);
    assert.equal(item.effective !== undefined, starts, `${item.id}: effective settings exactly when a reader starts`);
    assert.equal(item.fingerprint !== undefined, starts, `${item.id}: fingerprint`);
    for (const [reader, expect] of [["ts", item.ts], ["kotlin", item.kotlin]] as const) {
      if (expect === null) continue;
      assert.deepEqual(expect.problems, [...expect.problems].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))), `${item.id} ${reader}: sorted`);
      for (const id of [...expect.problems, ...(expect.warnings ?? [])]) assert.ok(options.readers[reader].includes(id), `${item.id} ${reader}: ${id}`);
      for (const id of expect.routes ?? []) assert.ok(routeIds.has(id), `${item.id}: ${id}`);
      assert.equal(expect.throws === true, reader === "ts" && expect.problems.includes("V24"), `${item.id}: only TypeScript's V24 throws`);
    }
  }
});

test("every case's effective settings have exactly the keys of CONTRACT.md's fingerprint table, and the defaults of routes.json", () => {
  const table = text.slice(text.indexOf("### Fingerprint"), text.indexOf("**OIDC is recorded"));
  const keys = [...table.matchAll(/^\| ([^|]+) \|/gm)].flatMap(([, cell]) => [...cell.matchAll(/`(\w+)`/g)].map(([, key]) => key)).sort();
  assert.ok(keys.length > 20, keys.join(" "));
  const budgets = Object.fromEntries(
    Object.entries(routes.budgets as Record<string, { perMinute: number; perHour: number; perClientPerHour: number }>).map(([name, { perMinute, perHour, perClientPerHour }]) => [
      name,
      { perClientPerHour, perHour, perMinute },
    ]),
  );
  for (const item of cases) {
    if (!item.effective) continue;
    assert.deepEqual(Object.keys(item.effective).sort(), keys, item.id);
    assert.deepEqual(item.effective.limits, budgets, item.id);
  }
});
