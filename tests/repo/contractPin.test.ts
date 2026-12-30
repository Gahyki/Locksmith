import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as z from "zod";

const root = fileURLToPath(new URL("../..", import.meta.url));
const contract = join(root, "contract");
const read = (path: string) => readFileSync(join(contract, path), "utf8");
const json = (path: string) => JSON.parse(read(path));
const text = read("CONTRACT.md");

type Field = { type: string; optional?: boolean };
type Route = {
  id: string;
  method: string;
  path: string;
  on: string;
  body?: Record<string, Field>;
  perIp: { max: number; window: number } | null;
  budget: string | null;
  cookies?: Record<string, string | string[]>;
  pendingKind?: string;
};
type Option = { key: string; homes: string[]; env?: string | string[]; secret?: boolean | string[] };
type Expect = { problems: string[]; oidcOff?: string[]; warnings?: string[]; routes?: string[]; throws?: boolean } | null;
type Input = { file: Record<string, unknown>; fileText?: string; env: Record<string, string>; code: { oidc: boolean } };
type ConfigCase = { id: string; input: Input; effective?: Record<string, unknown>; fingerprint?: string; ts: Expect; kotlin: Expect };
type Budget = { key: string; perMinute: number; perHour: number; perClientPerHour: number; covers: string[] };

const errors = json("errors.json");
const routes = json("routes.json");
const options = json("config/options.json");
const cases: ConfigCase[] = json("config/cases.json").cases;
const routeList: Route[] = routes.routes;

/** Every backticked token of CONTRACT.md. */
const quoted = new Set([...text.matchAll(/`([^`\n]+)`/g)].map(([, token]) => token));
/** The text from a heading to the next heading of its level or above. */
function section(heading: string) {
  const start = text.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, heading);
  const level = heading.match(/^#+/)?.[0].length ?? 0;
  const rest = text.slice(start + heading.length + 2);
  const end = rest.search(new RegExp(`^#{1,${level}} `, "m"));
  return end < 0 ? rest : rest.slice(0, end);
}
/** The rows of the first markdown table whose header row starts with `header`. */
function tableRows(header: string) {
  const at = text.indexOf(`\n${header}`);
  assert.ok(at >= 0, header);
  const lines = text.slice(at + 1).split("\n");
  const rows: string[][] = [];
  for (const line of lines.slice(2)) {
    if (!line.startsWith("|")) break;
    rows.push(line.slice(1, -1).split(/(?<!\\)\|/).map((cell) => cell.trim()));
  }
  return rows;
}
const ticks = (cell: string) => [...cell.matchAll(/`([^`]+)`/g)].map(([, token]) => token);
const budgets: Record<string, Budget> = routes.budgets;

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
    assert.doesNotMatch(sql, /\b(begin|start\s+transaction|commit|end|abort|rollback|savepoint|release|lock_timeout)\b/i, name);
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
  // A fragment code keeps its name, so the map holds only codes that change.
  for (const code of Object.keys(errors.betterAuthErrors.map)) assert.ok(!fragments.includes(code), code);
  for (const code of errors.logCodes.list) {
    assert.match(code, /^[A-Z]+(_[A-Z]+)*$/);
    assert.ok(!(code in errors.codes), code);
  }
});

test("CONTRACT.md's mapping of Better Auth's codes lists exactly errors.json's map", () => {
  const paragraph = text.match(/^On TypeScript the layer turns the `\?error=` code .*$/m)?.[0];
  assert.ok(paragraph, "the mapping paragraph");
  const pairs = Object.fromEntries([...paragraph.matchAll(/`([a-z_]+)` → `([a-z_]+)`(?: on a link and `([a-z_]+)` on a sign-in)?/g)].map(([, from, to, signIn]) => [from, signIn ? { link: to, "sign-in": signIn } : to]));
  assert.deepEqual(pairs, errors.betterAuthErrors.map);
  assert.match(paragraph, new RegExp(`anything else → \`${errors.betterAuthErrors.otherwise}\`\\.$`));
});

test("CONTRACT.md names every code and fragment code, no code errors.json lacks, and exactly its log codes", () => {
  const codes = [...Object.keys(errors.codes), ...errors.logCodes.list];
  for (const code of codes) assert.ok(quoted.has(code), `CONTRACT.md names ${code}`);
  // Env names, Spring's forwarded-header strategies, file names, an HTTP method and the letters of A-Z are the other upper-case words it quotes.
  const notCodes = /^(LOCKSMITH_|BETTER_AUTH_|NODE_|(DATABASE_URL|WEB_SERVER|FRAMEWORK|VERCEL|SHA256SUMS|VERSION|TRACE|[A-Z])$)/;
  const unknown = [...quoted].filter((token) => /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(token) && !notCodes.test(token) && !codes.includes(token));
  assert.deepEqual(unknown, []);
  const logList = text.match(/For R13 it is the fragment's error code, or (.+) \(`errors\.json`, `logCodes`\)\./);
  assert.ok(logList, "the log code list");
  assert.deepEqual(ticks(logList[1]), errors.logCodes.list);
  const list = text.match(/\*\*Fragment codes\*\* are lowercase, from one list \(`errors.json`, `fragments`\): (.+)\.\n/);
  assert.ok(list, "the fragment list");
  assert.deepEqual([...list[1].matchAll(/`([a-z_]+)`/g)].map(([, code]) => code), errors.fragments.errors);
});

test("every status CONTRACT.md gives a code is errors.json's", () => {
  const said: [string, number][] = [];
  for (const [, status, first, more] of text.matchAll(/\b([1-5][0-9]{2}) `([A-Z][A-Z0-9_]*)`((?:(?: \/ |, )`[A-Z][A-Z0-9_]*`)*)/g)) {
    for (const code of [first, ...ticks(more)]) said.push([code, Number(status)]);
  }
  const check = section("## Session and 2FA").match(/```\n([\s\S]*?)```/)?.[1] ?? "";
  for (const [, code, status] of check.matchAll(/\b([A-Z][A-Z_]+) ([0-9]{3})\b/g)) said.push([code, Number(status)]);
  assert.ok(said.length > 50, String(said.length));
  for (const [code, status] of said) assert.equal(errors.codes[code]?.status, status, `${status} ${code}`);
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

test("CONTRACT.md's route table gives each route the method, path, predicate, per-IP limit and budget routes.json does", () => {
  const rows = new Map(
    tableRows("| Id | Method + path | On when |")
      .filter(([id, , on]) => on !== "—" && id !== "R10")
      .map(([id, methodPath, on, , perIp, budget]) => [id, { methodPath, on: on.replace(/^`|`$/g, "").replaceAll("\\|", "|"), perIp, budget }]),
  );
  for (const route of routeList) {
    const row = rows.get(route.id);
    assert.ok(row, `CONTRACT.md has a row for ${route.id}`);
    assert.deepEqual(row, {
      methodPath: `\`${route.method} ${route.path}\``,
      on: route.on,
      perIp: route.perIp ? `${route.perIp.max} / ${route.perIp.window} s` : "none",
      budget: route.budget ?? "none",
    });
  }
  assert.equal(rows.size, routeList.length);
});

test("CONTRACT.md's budget table, cookie table and Set-Cookie sets are routes.json's", () => {
  const ids = routeList.map((route) => route.id);
  const span = (cell: string) =>
    [...cell.replace(/\(.*\)/, "").matchAll(/R([0-9]+)(?:-R([0-9]+))?/g)].flatMap(([, from, to]) =>
      to ? ids.slice(ids.indexOf(`R${from}`), ids.indexOf(`R${to}`) + 1) : [`R${from}`],
    );
  const budgetRows = tableRows("| Budget | Default per minute / per hour |");
  assert.deepEqual(
    Object.fromEntries(budgetRows.map(([name, limits, share, covers]) => [name, { limits, share: Number(share), covers: span(covers) }])),
    Object.fromEntries(Object.entries(budgets).map(([name, budget]) => [name, { limits: `${budget.perMinute} / ${budget.perHour}`, share: budget.perClientPerHour, covers: budget.covers }])),
  );
  const cookieRows = tableRows("| Cookie | Value | Max-Age |");
  const maxAges = Object.fromEntries(cookieRows.flatMap(([names, , maxAge]) => ticks(names).map((name) => [name, maxAge === "—" ? null : Number(maxAge.split(" ")[0])])));
  assert.deepEqual(maxAges, Object.fromEntries(Object.entries(routes.cookies.list as Record<string, { maxAge?: number }>).map(([name, cookie]) => [name, cookie.maxAge ?? null])));
  const outcomes: Record<string, string> = {
    "Session minted": "sessionMinted",
    "Pending step made": "pendingMade",
    "First factor refused after it passed": "firstFactorEnded",
    "Pending step ended": "pendingEnded",
    "R3 with a cookie": "signedOut",
    "R12, R14 success": "googleStarted",
    "R13 once Better Auth's state check has passed": "stateEnded",
  };
  const sets: Record<string, { sets: string[]; expires: string[] }> = {};
  for (const [outcome, made, expired] of tableRows("| Outcome | Sets | Expires |")) {
    const name = Object.entries(outcomes).find(([start]) => outcome.startsWith(start))?.[1];
    if (name) sets[name] = { sets: ticks(made), expires: ticks(expired) };
  }
  const json = Object.fromEntries(
    Object.entries(routes.cookieSets as Record<string, { sets: string[]; expires: string[]; alsoExpires?: object }>)
      .filter(([name]) => name !== "description")
      .map(([name, set]) => [name, { sets: set.sets, expires: [...set.expires, ...Object.keys(set.alsoExpires ?? {})] }]),
  );
  assert.deepEqual(sets, json);
});

test("routes.json sets a session cookie only with done or backup-codes, and a pending one with code or setup", () => {
  for (const route of routeList) {
    for (const [outcome, value] of Object.entries(route.cookies ?? {})) {
      const named = [value].flat();
      if (named.includes("sessionMinted")) assert.ok(["done", "backup-codes"].includes(outcome), `${route.id} ${outcome}`);
      if (outcome === "code" || outcome === "setup") assert.ok(named.includes("pendingMade") && !named.includes("sessionMinted"), `${route.id} ${outcome}`);
    }
  }
});

test("the bodies CONTRACT.md spells out are routes.json's", () => {
  const bodyOf = (id: string) =>
    Object.entries(routeList.find((route) => route.id === id)?.body ?? {})
      .map(([key, field]) => (field.optional ? `${key}?` : key))
      .join(", ");
  assert.match(text, new RegExp(`\\*\\*R9\\*\\* \`\\{${bodyOf("R9").replace("?", "\\?")}\\}\``));
  assert.match(text, new RegExp(`Body: exactly \`\\{${bodyOf("R4")}\\}\``));
  assert.equal(bodyOf("R9"), "token, password, code?");
});

test("CONTRACT.md writes out zod 4.6.7's email pattern as the account email rule", () => {
  assert.ok(text.includes(`**The account email rule** is zod 4.6.7's \`z.email()\` pattern, \`${z.regexes.email.source}\`.`));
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
  const secretClass = section("### Sources and value rules").match(/never holds a secret-class key \(V22\): (.+?), the keys `config\/options\.json` marks `secret: true`\./)?.[1];
  assert.ok(secretClass, "V22's list");
  assert.deepEqual(ticks(secretClass), list.filter((option) => option.secret === true).map((option) => option.key));
  for (const id of Object.keys(options.verdicts)) assert.match(text, new RegExp(`^- \\*\\*${id}\\b`, "m"));
  for (const reader of ["ts", "kotlin"]) for (const id of options.readers[reader]) assert.ok(options.verdicts[id], `${reader}: ${id}`);
});

test("CONTRACT.md and options.json give the SMTP env the same TLS rule: STARTTLS off implicit TLS", () => {
  const rule = (options.options as (Option & { rule?: string })[]).find((option) => option.key === "mail.transport")?.rule ?? "";
  const tls = rule.match(/Implicit TLS [^.]*\./)?.[0];
  assert.ok(tls, "the TLS rule");
  assert.match(tls, /port 465; otherwise STARTTLS is required, and a server that doesn't offer it fails the send\.$/);
  assert.ok(section("### Startup validation").replaceAll("`", "").includes(tls), "CONTRACT.md has the same words");
});

test("cases.json: known verdicts, routes and env names; a fingerprint exactly when a case starts", () => {
  assert.equal(new Set(cases.map((item) => item.id)).size, cases.length);
  // V11's names are Better Auth's own, which a case must be able to set.
  const envs = new Set([...(options.options as Option[]).flatMap((option) => (option.env === undefined ? [] : [option.env].flat())), "BETTER_AUTH_SECRETS", "BETTER_AUTH_TRUSTED_ORIGINS"]);
  const routeIds = new Set(routeList.map((route) => route.id));
  const roots = new Set((options.options as Option[]).map((option) => option.key.split(/[.[]/)[0]));
  for (const item of cases) {
    for (const name of Object.keys(item.input.env)) assert.ok(envs.has(name), `${item.id}: ${name}`);
    if (item.input.fileText !== undefined) assert.deepEqual(JSON.parse(item.input.fileText), item.input.file, `${item.id}: fileText is the file`);
    const unknownKeys = Object.keys(item.input.file).filter((key) => !roots.has(key));
    if (!item.ts?.problems.includes("V19") && !item.kotlin?.problems.includes("V19")) assert.deepEqual(unknownKeys, [], item.id);
    const starts = [item.ts, item.kotlin].some((expect) => expect !== null && expect.problems.length === 0);
    assert.equal(item.effective !== undefined, starts, `${item.id}: effective settings exactly when a reader starts`);
    assert.equal(item.fingerprint !== undefined, starts, `${item.id}: fingerprint`);
    const oidcBoth = "oidc" in item.input.file && item.input.code.oidc;
    for (const [reader, expect] of [["ts", item.ts], ["kotlin", item.kotlin]] as const) {
      if (expect === null) continue;
      assert.deepEqual(expect.problems, [...expect.problems].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))), `${item.id} ${reader}: sorted`);
      for (const id of [...expect.problems, ...(expect.warnings ?? []), ...(expect.oidcOff ?? [])]) assert.ok(options.readers[reader].includes(id), `${item.id} ${reader}: ${id}`);
      for (const id of expect.routes ?? []) assert.ok(routeIds.has(id), `${item.id}: ${id}`);
      assert.equal(expect.throws === true, reader === "ts" && expect.problems.includes("V24"), `${item.id}: only TypeScript's V24 throws`);
      // An oidc part is the file block, a non-empty LOCKSMITH_OIDC_* env name, or on Kotlin the Oidc() option.
      const oidcEnv = Object.entries(item.input.env).some(([name, value]) => name.startsWith("LOCKSMITH_OIDC_") && value !== "");
      const v24 = reader === "ts" ? "oidc" in item.input.file || oidcEnv : ("oidc" in item.input.file) !== item.input.code.oidc || (oidcEnv && !oidcBoth);
      assert.equal(expect.problems.includes("V24"), v24, `${item.id} ${reader}: V24`);
      // The cases' OIDC secrets are placeholders, so Kotlin reports V27 exactly where the block and the option are both given.
      assert.deepEqual(expect.oidcOff, reader === "kotlin" && oidcBoth ? ["V27"] : undefined, `${item.id} ${reader}: oidcOff`);
    }
  }
});

type Effective = {
  signIn: string[];
  signUp: string[];
  signUpRole: string;
  roles: { name: string }[];
  owner: { role: string } | null;
  google: { link: boolean } | null;
  twoFactor: { totp: { requiredFor: string[] | null; setup: string } } | null;
};

/** CONTRACT.md's derived values that routes.json's predicates use, written again. */
function derived(settings: Effective): Record<string, boolean> {
  const signIn = (method: string) => settings.signIn.includes(method);
  const signUp = (method: string) => settings.signUp.includes(method);
  const totp = settings.twoFactor?.totp ?? null;
  const roles = settings.roles.map((role) => role.name);
  const ownerRole = settings.owner?.role ?? null;
  const required = (role: string) => totp !== null && (totp.requiredFor === null || totp.requiredFor.includes(role));
  const invitable = roles.filter((role) => role !== ownerRole);
  const googleInvites = signIn("google") && (signUp("invite") || (settings.owner !== null && !signIn("password")));
  const redeemRoles = [...(signUp("invite") ? invitable : []), ...(signUp("password") ? [settings.signUpRole] : [])];
  const googleRoles = [
    ...(signUp("google") ? [settings.signUpRole] : []),
    ...(googleInvites && signUp("invite") ? invitable : []),
    ...(googleInvites && ownerRole !== null && !signIn("password") ? [ownerRole] : []),
  ];
  const values: Record<string, boolean> = {
    always: true,
    totpOn: totp !== null,
    passwordRedemption: signIn("password") && (signUp("invite") || signUp("password")),
    googleInvites,
    inviteTotp: redeemRoles.some(required),
    linkOn: settings.google?.link === true,
    setupOn: totp !== null && ((totp.setup === "at-sign-in" && roles.some(required)) || (signIn("google") && googleRoles.some(required))),
  };
  for (const method of ["password", "google"]) values[`signIn ∋ ${method}`] = signIn(method);
  for (const method of ["invite", "password", "google"]) values[`signUp ∋ ${method}`] = signUp(method);
  return values;
}

/** The home verdicts {V18, V19, V22} a case's settings file earns by options.json alone: unknown keys and keys outside their homes. */
function homeVerdicts(file: Record<string, unknown>) {
  const byKey = new Map((options.options as Option[]).map((option) => [option.key, option]));
  const verdicts = new Set<string>();
  const outOfHome = (option: Option | undefined, relax: boolean) => {
    if (option?.homes.includes("file")) return;
    verdicts.add(relax ? "V18" : option?.secret === true ? "V22" : "V19");
  };
  for (const [key, value] of Object.entries(file)) {
    const nested = [...byKey.keys()].some((name) => name.startsWith(`${key}.`));
    if (byKey.has(key) || !nested) outOfHome(byKey.get(key), false);
    // Budget keys are written as limits.<budget>, so they aren't looked up by name.
    if (!nested || key === "limits" || typeof value !== "object" || value === null || Array.isArray(value)) continue;
    for (const sub of Object.keys(value)) outOfHome(byKey.get(`${key}.${sub}`), key === "relax");
  }
  return verdicts;
}

test("each case's settings file earns exactly the home verdicts options.json gives it: V22 only for secret: true, V18 and never V19 under relax", () => {
  let checked = 0;
  for (const item of cases) {
    const earned = homeVerdicts(item.input.file);
    for (const [reader, expect] of [["ts", item.ts], ["kotlin", item.kotlin]] as const) {
      if (expect === null) continue;
      for (const id of earned) assert.ok(expect.problems.includes(id), `${item.id} ${reader}: ${id}`);
      for (const id of ["V19", "V22"]) assert.equal(expect.problems.includes(id), earned.has(id), `${item.id} ${reader}: ${id}`);
      if (earned.size > 0) checked += 1;
    }
  }
  assert.ok(checked >= 10, String(checked));
});

test("each starting case's routes are the routes whose routes.json predicate holds for its effective settings", () => {
  let checked = 0;
  for (const item of cases) {
    if (!item.effective) continue;
    const values = derived(item.effective as unknown as Effective);
    const holds = (on: string) => on.split(" || ").some((all) => all.split(" && ").every((term) => values[term]));
    const expected = routeList.filter((route) => holds(route.on)).map((route) => route.id);
    for (const expect of [item.ts, item.kotlin]) {
      if (expect === null || expect.problems.length > 0) continue;
      assert.deepEqual(expect.routes, expected, item.id);
      checked += 1;
    }
  }
  assert.ok(checked >= 20, String(checked));
});

test("every case's effective settings have exactly the keys of CONTRACT.md's fingerprint table, and the limits of routes.json where the file sets none", () => {
  const table = text.slice(text.indexOf("### Fingerprint"), text.indexOf("**OIDC is recorded"));
  const keys = [...table.matchAll(/^\| ([^|]+) \|/gm)].flatMap(([, cell]) => [...cell.matchAll(/`(\w+)`/g)].map(([, key]) => key)).sort();
  assert.ok(keys.length > 20, keys.join(" "));
  for (const item of cases) {
    if (!item.effective) continue;
    assert.deepEqual(Object.keys(item.effective).sort(), keys, item.id);
    const given = (item.input.file.limits ?? {}) as Record<string, Record<string, number>>;
    const limits = Object.fromEntries(
      Object.entries(budgets).map(([name, { perMinute, perHour, perClientPerHour }]) => [name, { perClientPerHour, perHour, perMinute, ...given[name] }]),
    );
    assert.deepEqual(item.effective.limits, limits, item.id);
    const emails = [(item.effective.owner as { email?: string } | null)?.email, (item.effective.alerts as { to: string | null }).to];
    for (const email of emails) if (typeof email === "string") assert.equal(email, email.toLowerCase(), `${item.id}: emails are recorded lowercased`);
  }
});
