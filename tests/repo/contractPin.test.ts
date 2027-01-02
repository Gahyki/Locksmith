import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as z from "zod";

const root = fileURLToPath(new URL("../..", import.meta.url));
const contract = join(root, "contract");
const read = (path: string) => readFileSync(join(contract, path), "utf8");
const json = (path: string) => JSON.parse(read(path));
const vector = (name: string) => json(join("vectors", name));
const text = read("CONTRACT.md");
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));

type Field = { type: string; optional?: boolean; pattern?: string; keys?: Record<string, Field> };
type Route = {
  id: string;
  method: string;
  path: string;
  on: string;
  body?: Record<string, Field>;
  perIp: { max: number; window: number } | null;
  budget: string | null;
  query?: string | Record<string, never>;
  class: string | null;
  answers: Record<string, string>;
  cookies?: Record<string, string | string[]>;
  reads: string[];
  pendingKind?: string;
};
type Option = { key: string; homes: string[]; env?: string | string[]; secret?: boolean | string[] };
type Expect = { problems: string[]; settings?: string[]; oidcOff?: string[]; warnings?: string[]; routes?: string[]; throws?: boolean } | null;
type Totp = { requiredFor?: string[]; setup?: string; issuer?: string };
type Input = { file: Record<string, unknown>; fileText?: string; env: Record<string, string>; code: { oidc: boolean; twoFactor: { totp: Totp } | null } };
type ConfigCase = { id: string; input: Input; effective?: Record<string, unknown>; fingerprint?: string; ts: Expect; kotlin: Expect };
type Budget = {
  key: string;
  perMinute: number;
  perHour: number;
  perClientPerHour: number;
  knownBrowserPerHour?: number;
  knownBrowserPerAccountPerHour?: number;
  covers: string[];
};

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

test("outside its migrations, the contract names the Better Auth, better-call and zod versions the lockfile installs", () => {
  const betterAuth: string = lock.packages["node_modules/better-auth"].version;
  const installed: Record<string, string> = {
    "Better Auth ": betterAuth,
    "better-auth-": betterAuth,
    "better-call ": lock.packages["node_modules/better-call"].version,
    "zod ": lock.packages["node_modules/zod"].version,
  };
  assert.deepEqual(readdirSync(join(contract, "schema")).sort(), [`better-auth-${betterAuth}.json`, "migrated.json"]);
  assert.equal(json(`schema/better-auth-${betterAuth}.json`).betterAuth, betterAuth);
  const mentions = readdirSync(contract, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(md|json)$/.test(file) && !file.startsWith("migrations"))
    .flatMap((file) => [...read(file).matchAll(/(Better Auth |better-auth-|better-call |zod )v?([0-9]+\.[0-9]+\.[0-9]+)/g)].map((match) => ({ file, match })));
  assert.deepEqual(new Set(mentions.map(({ match }) => match[1])), new Set(Object.keys(installed)));
  for (const { file, match: [mention, name, version] } of mentions) {
    assert.equal(version, installed[name], `${file}: ${mention}`);
  }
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

/** Whether SQL opens, ends or saves a transaction, or sets its own lock timeout: a statement that starts so, outside comments and quoted text. */
function ownsTransaction(sql: string) {
  const bare = sql.replace(/--.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const statements = bare
    .replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, "''")
    .replace(/'(?:[^']|'')*'/g, "''")
    .split(";")
    .map((statement) => statement.trim());
  return /\block_timeout\b/i.test(bare) || statements.some((statement) => /^(begin|start\s+transaction|commit|end|abort|rollback|savepoint|release)\b/i.test(statement));
}

test("migrations 0001 and 0002 are byte for byte today's, and no file runs its own transaction", () => {
  for (const name of ["0001_better_auth.sql", "0002_auth_events.sql"]) {
    assert.deepEqual(readFileSync(join(contract, "migrations", name)), readFileSync(join(root, "db", "migrations", name)), name);
  }
  for (const name of readdirSync(join(contract, "migrations")).filter((file) => file.endsWith(".sql"))) {
    assert.ok(!ownsTransaction(read(join("migrations", name))), name);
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

type ErrorCase = { code: string; status: number; message: string; field?: string; next?: string };
type FragmentCase = { error: string; message: string; fragment: string };
const errorCases: Record<string, ErrorCase> = errors.cases;
const fragmentCases: Record<string, FragmentCase> = errors.fragments.cases;
const upperSnake = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;
const lowerSnake = /^[a-z]+(_[a-z]+)*$/;

test("errors.json: generic codes with their statuses, each case under one, fragment cases under the fragment codes, Better Auth's map onto those cases", () => {
  const codes = Object.entries(errors.codes) as [string, { status: number; otherStatuses?: number[] }][];
  for (const [code, { status, otherStatuses = [] }] of codes) {
    assert.match(code, upperSnake);
    for (const each of [status, ...otherStatuses]) assert.ok([400, 401, 403, 404, 409, 413, 415, 429, 500, 503].includes(each), code);
    const own = Object.values(errorCases).filter((item) => item.code === code);
    assert.ok(own.length > 0, `${code} has a case`);
    for (const other of otherStatuses) assert.ok(own.some((item) => item.status === other), `${code} ${other}`);
  }
  for (const [name, item] of Object.entries(errorCases)) {
    assert.match(name, upperSnake);
    const code = errors.codes[item.code];
    assert.ok(code, `${name}: ${item.code}`);
    assert.ok([code.status, ...(code.otherStatuses ?? [])].includes(item.status), `${name}: ${item.status}`);
    // A case named like a code is that code's.
    if (name in errors.codes) assert.equal(item.code, name, name);
  }
  const fragments: string[] = errors.fragments.errors;
  assert.equal(new Set(fragments).size, fragments.length);
  for (const code of fragments) {
    assert.match(code, lowerSnake);
    assert.ok(Object.values(fragmentCases).some((item) => item.error === code), `${code} has a case`);
  }
  for (const [name, item] of Object.entries(fragmentCases)) {
    assert.match(name, lowerSnake);
    assert.ok(fragments.includes(item.error), `${name}: ${item.error}`);
    if (fragments.includes(name)) assert.equal(item.error, name, name);
  }
  const mapped = Object.values(errors.betterAuthErrors.map).flatMap((value) => (typeof value === "string" ? [value] : Object.values(value as object)));
  for (const name of [...mapped, errors.betterAuthErrors.otherwise]) assert.ok(name in fragmentCases, name);
  // A code that is a fragment case is that case, so the map holds only codes that change.
  for (const code of Object.keys(errors.betterAuthErrors.map)) assert.ok(!(code in fragmentCases), code);
  for (const code of errors.logCodes.list) {
    assert.match(code, /^[A-Z]+(_[A-Z]+)*$/);
    assert.ok(!(code in errors.codes) && !(code in errorCases), code);
  }
  const callback = Object.keys(routeList.find((route) => route.id === "R13")?.cookies ?? {});
  for (const outcome of callback) for (const [word] of outcome.matchAll(/\b[a-z]+(?:_[a-z]+)+\b/g)) assert.ok(word in fragmentCases, `R13's cookies: ${word}`);
});

test("an error body is {code, message, field?, next?}: field only where a case names an input, next exactly with SIGN_IN_INCOMPLETE", () => {
  const body = text.match(/^A JSON error body is `(\{[^`]+\})`: `code` and `message` always, `field` and `next` only where the answer's case has them, and no other key\.$/m)?.[1];
  assert.ok(body, "the body sentence");
  const keys = body.slice(1, -1).split(", ");
  assert.deepEqual(keys.map((key) => key.replace(/\?$/, "")), errors.body.keys);
  assert.deepEqual(keys.filter((key) => key.endsWith("?")).map((key) => key.slice(0, -1)), errors.body.optional);
  const required: string[] = errors.body.keys.filter((key: string) => !errors.body.optional.includes(key));
  for (const [name, item] of Object.entries(errorCases)) {
    // The body is the case without its status.
    const sent = Object.keys(item).filter((key) => key !== "status");
    for (const key of required) assert.ok(sent.includes(key), `${name}: ${key}`);
    for (const key of sent) assert.ok(errors.body.keys.includes(key), `${name}: ${key}`);
    if (item.field !== undefined) assert.ok(errors.fields.list.includes(item.field), `${name}: ${item.field}`);
    assert.equal(item.next !== undefined, item.code === "SIGN_IN_INCOMPLETE", `${name}: next exactly with SIGN_IN_INCOMPLETE`);
    if (item.next !== undefined) assert.ok(errors.next.list.includes(item.next), `${name}: ${item.next}`);
  }
  const bodyKeys = new Set(routeList.flatMap((route) => Object.keys(route.body ?? {})));
  for (const field of errors.fields.list) {
    assert.ok(bodyKeys.has(field), `${field} is a body key`);
    assert.ok(Object.values(errorCases).some((item) => item.field === field), `a case names ${field}`);
  }
  const rules = section("### Errors");
  const fields = rules.match(/^- \*\*`field`\*\* names .+?: (.+?), body keys of `routes\.json`\./m)?.[1];
  assert.ok(fields, "the field list");
  assert.deepEqual(ticks(fields), errors.fields.list);
  const next = rules.match(/^- \*\*`next`\*\* comes only with `SIGN_IN_INCOMPLETE` and says what the sign-in still owes: (.+?)\. /m)?.[1];
  assert.ok(next, "the next list");
  assert.deepEqual(
    Object.fromEntries([...next.matchAll(/`([a-z-]+)` \(([^)]+)\)/g)].map(([, value, names]) => [value, ticks(names)])),
    Object.fromEntries(errors.next.list.map((value: string) => [value, Object.keys(errorCases).filter((name) => errorCases[name].next === value)])),
  );
});

/** The value at a dotted path of an object. */
const at = (value: unknown, path: string) => path.split(".").reduce<unknown>((inner, key) => (inner as Record<string, unknown> | undefined)?.[key], value);

test("messages are short plain sentences, filled only from integer settings", () => {
  const placeholders = new Set<string>();
  for (const [name, { message }] of [...Object.entries(errorCases), ...Object.entries(fragmentCases)]) {
    assert.match(message, /^[A-Z][\x20-\x7e]{0,78}\.$/, name);
    assert.doesNotMatch(message, / {2}|[@`_<>]/, name);
    // A { opens a placeholder and nothing else does.
    assert.equal(message.replace(/\{[a-zA-Z]+(\.[a-zA-Z]+)*\}/g, "").search(/[{}]/), -1, name);
    for (const [, key] of message.matchAll(/\{([^}]+)\}/g)) placeholders.add(key);
  }
  for (const item of Object.values(fragmentCases)) assert.doesNotMatch(item.message, /[{}]/, item.message);
  const named = section("### Errors").match(/whose value is an integer, written in decimal: (.+?)\. A `\{` opens a placeholder and nothing else does\./)?.[1];
  assert.ok(named, "the placeholders CONTRACT.md names");
  assert.deepEqual(ticks(named).map((key) => key.slice(1, -1)), [...placeholders]);
  let filled = 0;
  for (const item of cases) {
    if (!item.effective) continue;
    for (const key of placeholders) assert.ok(Number.isInteger(at(item.effective, key)), `${item.id}: ${key}`);
    filled += 1;
  }
  assert.ok(filled >= 25, String(filled));
});

test("a fragment is error=<code>&message=<message> as encodeURIComponent writes it, which keeps exactly the characters CONTRACT.md names", () => {
  const redirects = section("### R13's redirects and fragment codes");
  const kept = redirects.match(/except `A`-`Z`, `a`-`z`, `0`-`9` and `([^`]+)`\./)?.[1];
  assert.ok(kept, "the characters enc keeps");
  for (let code = 0x20; code < 0x7f; code += 1) {
    const char = String.fromCharCode(code);
    assert.equal(encodeURIComponent(char) === char, /[A-Za-z0-9]/.test(char) || kept.includes(char), JSON.stringify(char));
  }
  assert.match(redirects, /^An error fragment is `error=<code>&message=<enc\(message\)>`, in that order,/m);
  assert.match(redirects, /^Anyone can write a link with any fragment\. So a page shows a fragment's message only when it is one `errors\.json` pins for that code, and only as text; otherwise it ignores the message\.$/m);
  for (const [name, item] of Object.entries(fragmentCases)) {
    assert.deepEqual(Object.keys(item), ["error", "message", "fragment"], name);
    assert.equal(item.fragment, `error=${item.error}&message=${encodeURIComponent(item.message)}`, name);
  }
});

test("CONTRACT.md's code table and fragment table are errors.json's codes, statuses and cases", () => {
  const under = (code: string) => Object.keys(errorCases).filter((name) => errorCases[name].code === code);
  const rows = tableRows("| Code | Status | Cases |");
  assert.deepEqual(
    rows.map(([code, statuses, names]) => [ticks(code), statuses, ticks(names)]),
    Object.keys(errors.codes).map((code) => [[code], [...new Set(under(code).map((name) => errorCases[name].status))].sort((a, b) => a - b).join(", "), under(code)]),
  );
  // A case whose status isn't its code's own says so in the table.
  const marked = Object.fromEntries(rows.flatMap(([, , names]) => [...names.matchAll(/`([A-Z_]+)` \(([0-9]{3})\)/g)].map(([, name, status]) => [name, Number(status)])));
  assert.deepEqual(
    marked,
    Object.fromEntries(Object.entries(errorCases).filter(([, item]) => item.status !== errors.codes[item.code].status).map(([name, item]) => [name, item.status])),
  );
  assert.deepEqual(
    tableRows("| Code | Cases |").map(([code, names]) => [ticks(code), ticks(names)]),
    errors.fragments.errors.map((code: string) => [[code], Object.keys(fragmentCases).filter((name) => fragmentCases[name].error === code)]),
  );
});

test("same answer: each group of conditions a caller mustn't tell apart is one case, the same in CONTRACT.md", () => {
  const groups: { case: string; where: string; conditions: string[] }[] = errors.sameAnswer.groups;
  const listed = section("### Errors").match(/^- \*\*Same answer\.\*\* .+\n((?: {2}- .+\n)+)/m)?.[1];
  assert.ok(listed, "the same-answer list");
  const said = listed
    .trimEnd()
    .split("\n")
    .map((line) => {
      const [, name, where, conditions] = line.match(/^ {2}- `([A-Za-z_]+)` \(([^)]+)\): (.+)\.$/) ?? assert.fail(line);
      return { case: name, where, conditions: conditions.replaceAll("`", "").split("; ") };
    });
  assert.deepEqual(said, groups);
  assert.equal(new Set(groups.map((group) => group.case)).size, groups.length);
  const ids = new Set(routeList.map((route) => route.id));
  for (const group of groups) {
    const item = errorCases[group.case] ?? fragmentCases[group.case];
    assert.ok(item, group.case);
    assert.ok(group.conditions.length >= 2, group.case);
    for (const [id] of group.where.matchAll(/R[0-9]+/g)) assert.ok(ids.has(id), `${group.case}: ${id}`);
    // A placeholder is a setting, the same for every condition, but a group's message needs none.
    assert.doesNotMatch(item.message, /\{/, group.case);
  }
  // An unknown email and a wrong password: one answer, and it doesn't point at either input.
  assert.equal(errorCases.INVALID_EMAIL_OR_PASSWORD.field, undefined);
  assert.match(errorCases.INVALID_EMAIL_OR_PASSWORD.message, /email/i);
  assert.match(errorCases.INVALID_EMAIL_OR_PASSWORD.message, /password/i);
  assert.equal(errorCases.INVALID_INVITE.field, undefined);
  // The route text puts those conditions under the group's case.
  for (const sentence of [
    "A miss (no user, a Google-only user, a credential row with no password) is 401 `INVALID_CREDENTIALS` (`INVALID_EMAIL_OR_PASSWORD`) after a dummy hash.",
    "- 401 `INVALID_CREDENTIALS` (`INVALID_INVITE`) covers every failure of the invite itself: unknown, expired, used or cancelled; an account already exists for its email; its role is no longer listed; its kind fails `kindAllowed`.",
    "A unique-email race is 401 `INVALID_CREDENTIALS` (`INVALID_INVITE`).",
    "(else 401 `INVALID_CREDENTIALS` (`INVALID_INVITE`))",
    "A wrong or replayed code is 401 `INVALID_CREDENTIALS` (`INVALID_CODE`)",
    "A cookie whose row is missing, expired, of the wrong kind, unreadable, or for a removed user: 401 `SIGNED_OUT` (`NO_PENDING_STEP`).",
    "or, in an invite race only, `not_allowed` (`invite_invalid`).",
    "is older than 600 s at the callback → `link_failed` (`link_session_ended`)",
  ]) {
    assert.ok(text.includes(sentence), sentence);
  }
});

test("same answer holds until a proof: the answers past one that show whether an account exists are listed, and none is a group's case", () => {
  const rules = section("### Errors");
  assert.match(
    rules,
    /^- \*\*Same answer\.\*\* Until a caller proves it, .+ A caller proves an account with a right password \(R4\) or a Google email that passes the claim checks \(R13\), and an open invite with its token, which R7 answers with the invite's email\. /m,
  );
  const listed = rules.match(/^- \*\*Past a proof\*\* an answer may show what the caller proved\. These show whether an account exists \(`errors\.json`, `sameAnswer\.afterProof`\):\n((?: {2}- .+\n)+)/m)?.[1];
  assert.ok(listed, "the after-proof list");
  const said = listed
    .trimEnd()
    .split("\n")
    .map((line) => {
      const [, where, after, rest] = line.match(/^ {2}- (.+?), after (.+?): (.+)\.$/) ?? assert.fail(line);
      return { where, after, cases: ticks(rest) };
    });
  const afterProof: { where: string; after: string; cases: string[] }[] = errors.sameAnswer.afterProof;
  assert.deepEqual(said, afterProof);
  const grouped = new Set(errors.sameAnswer.groups.map((group: { case: string }) => group.case));
  for (const { where, cases: names } of afterProof) {
    for (const name of names) {
      assert.ok(where.startsWith("R13") ? name in fragmentCases : name in errorCases, `${where}: ${name}`);
      assert.ok(!grouped.has(name), `${name} is a same-answer group's case`);
    }
  }
  // R13's sign-in and sign-up decisions are the ones that can show an account, and each is in the list.
  const decisions = tableRows("| Branch | Rule | Outcome |").filter(([branch]) => branch === "Sign-in" || branch === "Sign-up");
  for (const name of decisions.flatMap(([, rule]) => ticks(rule)).filter((tick) => tick in fragmentCases)) {
    assert.ok(afterProof[1].cases.includes(name), name);
  }
});

test("X-Retry-After: on every 429 but the ones errors.json lists, which tells R9's two RATE_LIMITED cases apart", () => {
  const limited = errors.codes.RATE_LIMITED;
  const without: string[] = limited.withoutRetryAfter;
  for (const name of without) assert.equal(errorCases[name]?.code, "RATE_LIMITED", name);
  assert.match(limited.retryAfter, /^X-Retry-After: the whole seconds, rounded up, until the limit that refused lets a request through again, so at least 1: /);
  const bullet = section("### Headers").match(/^- A 429 adds `X-Retry-After`: the whole seconds, rounded up, until the limit that refused lets a request through again, so at least 1\. .+$/m)?.[0];
  assert.ok(bullet, "the X-Retry-After rule");
  assert.deepEqual(ticks(bullet.match(/\. (`[A-Z_]+`(?:, `[A-Z_]+`)*) is the one 429 without it: /)?.[1] ?? ""), without);
  assert.ok(bullet.includes("the end of the account's lock for `ACCOUNT_TEMPORARILY_LOCKED`"), "the lock's wait");
  const apart = section("### Errors").match(/^- \*\*Telling refusals apart\.\*\* .+$/m)?.[0];
  assert.ok(apart, "the telling-apart rule");
  assert.ok(apart.includes("`RATE_LIMITED` without `X-Retry-After` is `TOO_MANY_SETUP_CODES`"), "R9's 429s");
  assert.ok(!without.includes("TOO_MANY_REQUESTS"));
  // The pairs it calls message-only share code, status, field and next.
  const same = (a: string, b: string) => {
    for (const key of ["code", "status", "field", "next"] as const) assert.equal(errorCases[a][key], errorCases[b][key], `${a} ${b}: ${key}`);
    assert.notEqual(errorCases[a].message, errorCases[b].message, `${a} ${b}`);
  };
  assert.ok(apart.includes("On R5 and R6, `RATE_LIMITED` (`ACCOUNT_TEMPORARILY_LOCKED`) and `TOO_MANY_REQUESTS` differ only in their message"));
  same("ACCOUNT_TEMPORARILY_LOCKED", "TOO_MANY_REQUESTS");
  assert.ok(apart.includes("on R5 and R6, 400 `BAD_REQUEST` (`TOTP_NOT_ENABLED` / `BACKUP_CODES_NOT_ENABLED`), an account whose factor `check` lists under I4, against `VALIDATION_ERROR` and `INVALID_JSON`"));
  for (const name of ["TOTP_NOT_ENABLED", "BACKUP_CODES_NOT_ENABLED"]) for (const other of ["VALIDATION_ERROR", "INVALID_JSON"]) same(name, other);
  assert.ok(apart.includes("on R9, `SETUP_NOT_STARTED`, `CODE_REQUIRED` and `CODE_NOT_ALLOWED`, which a page that follows R7's `totp` never gets"));
  same("CODE_REQUIRED", "CODE_NOT_ALLOWED");
  same("SETUP_NOT_STARTED", "VALIDATION_ERROR");
});

test("the consumer API's refusal carries the status, the case and the error body the guards send", () => {
  const [, ts, kotlin] = tableRows("| | TypeScript | Kotlin |").find(([name]) => name === "Check") ?? assert.fail("the check row");
  assert.ok(ts.endsWith("→ `{account} \\| {refused: {status, case, body}}`"), ts);
  assert.ok(kotlin.endsWith("→ `Allowed(account) \\| Refused(status, case, body)`"), kotlin);
  const body = section("## Consumer API").match(/^- \*\*A refusal\*\* from `check` or `checkSession` carries its status, its case and its error body `(\{[^`]+\})` \(Errors\), the body the guards send\./m)?.[1];
  assert.ok(body, "the refusal sentence");
  // The account check's cases, and the body keys any of them has.
  const check = section("## Session and 2FA").match(/```\n([\s\S]*?)```/)?.[1] ?? "";
  const names = [...check.matchAll(/\b[0-9]{3} ([A-Z][A-Z_]+)(?: \(([A-Z_]+)\))?/g)].map(([, code, name]) => name ?? code);
  assert.ok(names.length >= 7, names.join(" "));
  const keys: string[] = errors.body.keys.filter((key: string) => names.some((name) => key in errorCases[name]));
  assert.equal(body, `{${keys.map((key) => (errors.body.optional.includes(key) ? `${key}?` : key)).join(", ")}}`);
});

test("CONTRACT.md's mapping of Better Auth's codes lists exactly errors.json's map", () => {
  const paragraph = text.match(/^On TypeScript the layer turns the `\?error=` code .*$/m)?.[0];
  assert.ok(paragraph, "the mapping paragraph");
  const pairs = Object.fromEntries([...paragraph.matchAll(/`([a-z_]+)` → `([a-z_]+)`(?: on a link and `([a-z_]+)` on a sign-in)?/g)].map(([, from, to, signIn]) => [from, signIn ? { link: to, "sign-in": signIn } : to]));
  assert.deepEqual(pairs, errors.betterAuthErrors.map);
  assert.match(paragraph, new RegExp(`anything else → \`${errors.betterAuthErrors.otherwise}\`\\.$`));
});

test("CONTRACT.md names every code, case, fragment code, fragment case and log code, and no upper-case code errors.json lacks", () => {
  const names = [...Object.keys(errors.codes), ...Object.keys(errorCases), ...errors.logCodes.list];
  for (const name of [...names, ...errors.fragments.errors, ...Object.keys(fragmentCases)]) assert.ok(quoted.has(name), `CONTRACT.md names ${name}`);
  // Env names, Spring's forwarded-header strategies, file names, an HTTP method and the letters of A-Z are the other upper-case words it quotes.
  const notCodes = /^(LOCKSMITH_|BETTER_AUTH_|NODE_|(DATABASE_URL|WEB_SERVER|FRAMEWORK|VERCEL|SHA256SUMS|VERSION|TRACE|[A-Z])$)/;
  const unknown = [...quoted].filter((token) => upperSnake.test(token) && !notCodes.test(token) && !names.includes(token));
  assert.deepEqual(unknown, []);
  const logList = text.match(/`code` is the answer's case, or null on a 200, so the log keeps the reason the generic code leaves to the message\. For R13 it is the fragment's case, or (.+) \(`errors\.json`, `logCodes`\)\./);
  assert.ok(logList, "the log code list");
  assert.deepEqual(ticks(logList[1]), errors.logCodes.list);
  const list = text.match(/\*\*Fragment codes\*\* are lowercase, from one list \(`errors\.json`, `fragments`\): (.+?)\. Each error outcome is a case/);
  assert.ok(list, "the fragment list");
  assert.deepEqual(ticks(list[1]), errors.fragments.errors);
});

test("every status, code and case CONTRACT.md writes together is errors.json's, and every #error= is a fragment code", () => {
  const said: { status: number; code: string; names: string[] }[] = [];
  for (const [, status, code, inner] of text.matchAll(/\b([1-5][0-9]{2}) `([A-Z][A-Z0-9_]*)`(?: \(([^)]*)\))?/g)) {
    said.push({ status: Number(status), code, names: ticks(inner ?? "").filter((name) => upperSnake.test(name)) });
  }
  const check = section("## Session and 2FA").match(/```\n([\s\S]*?)```/)?.[1] ?? "";
  for (const [, status, code, name] of check.matchAll(/\b([0-9]{3}) ([A-Z][A-Z_]+)(?: \(([A-Z_]+)\))?/g)) said.push({ status: Number(status), code, names: name ? [name] : [] });
  assert.ok(said.length > 50, String(said.length));
  for (const { status, code, names } of said) {
    assert.ok(errors.codes[code], `${status} ${code} is a code`);
    // The code alone stands for the case of its name.
    for (const name of names.length > 0 ? names : [code]) {
      assert.equal(errorCases[name]?.code, code, `${status} ${code} (${name})`);
      assert.equal(errorCases[name]?.status, status, `${status} ${code} (${name})`);
    }
  }
  const fragments: string[] = errors.fragments.errors;
  for (const [, code] of text.matchAll(/#error=([a-z_]+)/g)) assert.ok(fragments.includes(code), `#error=${code}`);
  let named = 0;
  for (const [, code, inner] of text.matchAll(/`(?:[^`\n]*#error=)?([a-z_]+)` \(([^)]*)\)/g)) {
    if (!fragments.includes(code)) continue;
    for (const name of ticks(inner).filter((tick) => lowerSnake.test(tick))) {
      assert.equal(fragmentCases[name]?.error, code, `${code} (${name})`);
      named += 1;
    }
  }
  assert.ok(named > 15, String(named));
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
    for (const answer of Object.values(route.answers)) for (const shape of answer.split(/, | or /)) assert.ok(shape === "null" || routes.shapes[shape], `${route.id}: ${shape}`);
    if (typeof route.query === "string") assert.ok(existsSync(join(contract, route.query)), `${route.id}: ${route.query}`);
  }
  assert.ok(existsSync(join(contract, routes.cookies.signing)), routes.cookies.signing);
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
  const budgetRows = tableRows(
    "| Budget | Default per minute / per hour | Per-client share per hour (per /64) | Known-browser reserve per hour (per account and device) | Known-browser share per hour (per account) |",
  );
  const numberOrNone = (cell: string) => (cell === "none" ? null : Number(cell));
  assert.deepEqual(
    Object.fromEntries(
      budgetRows.map(([name, limits, share, reserve, accountShare, covers]) => [
        name,
        { limits, share: Number(share), reserve: numberOrNone(reserve), accountShare: numberOrNone(accountShare), covers: span(covers) },
      ]),
    ),
    Object.fromEntries(
      Object.entries(budgets).map(([name, budget]) => [
        name,
        {
          limits: `${budget.perMinute} / ${budget.perHour}`,
          share: budget.perClientPerHour,
          reserve: budget.knownBrowserPerHour ?? null,
          accountShare: budget.knownBrowserPerAccountPerHour ?? null,
          covers: budget.covers,
        },
      ]),
    ),
  );
  const cookieRows = tableRows("| Cookie | Value | Max-Age |");
  // A Max-Age is a number of seconds, maybe with a relaxation, or a setting in days.
  const maxAgeOf = (cell: string) => {
    const days = cell.match(/^`([a-zA-Z.]+)` × 86400$/)?.[1];
    return days ? { days } : { maxAge: Number(cell.match(/^[0-9]+/)?.[0]), relax: ticks(cell) };
  };
  const maxAges = Object.fromEntries(cookieRows.flatMap(([names, , maxAge]) => ticks(names).map((name) => [name, maxAge === "—" ? null : maxAgeOf(maxAge)])));
  assert.deepEqual(
    maxAges,
    Object.fromEntries(
      Object.entries(routes.cookies.list as Record<string, { maxAge?: number; maxAgeRelax?: string; maxAgeDays?: string }>).map(([name, cookie]) => [
        name,
        cookie.maxAgeDays !== undefined
          ? { days: cookie.maxAgeDays }
          : cookie.maxAge === undefined
            ? null
            : { maxAge: cookie.maxAge, relax: cookie.maxAgeRelax ? [cookie.maxAgeRelax] : [] },
      ]),
    ),
  );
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

test("each route's cookie outcomes are the ones CONTRACT.md's Set-Cookie table names for it", () => {
  const byId = new Map(routeList.map((route) => [route.id, route]));
  const routesWith = (set: string) =>
    routeList
      .filter((route) => Object.values(route.cookies ?? {}).flat().includes(set))
      .map((route) => route.id)
      .sort();
  const ids = (cell: string) => [...new Set(cell.match(/R[0-9]+/g) ?? [])].sort();
  const rows = tableRows("| Outcome | Sets | Expires |").map(([outcome]) => outcome);
  const row = (start: string) => rows.find((outcome) => outcome.startsWith(start)) ?? assert.fail(start);
  assert.deepEqual(routesWith("sessionMinted"), ids(row("Session minted")));
  assert.deepEqual(routesWith("pendingMade"), ids(row("Pending step made")));
  assert.deepEqual(routesWith("googleStarted"), ids(row("R12, R14 success")));
  assert.deepEqual(routesWith("signedOut"), ["R3"]);
  assert.deepEqual(routesWith("firstFactorEnded"), ids(text.match(/`finishFirstFactor\(firstFactor\)` runs after [^:]+: (.+)\./)?.[1] ?? ""));
  // The tries a request takes belong to classes B and C, and each of those routes ends the pending step the same ways.
  const ended = row("Pending step ended").match(/\((.+)\)/)?.[1].split(", ").join(" or ");
  const tryRoutes = routeList.filter((route) => route.class === "B" || route.class === "C").map((route) => route.id);
  assert.deepEqual(routesWith("pendingEnded"), tryRoutes.sort());
  for (const id of tryRoutes) assert.equal(byId.get(id)?.cookies?.[ended ?? ""], "pendingEnded", id);
  const callback = Object.entries(byId.get("R13")?.cookies ?? {});
  const quiet = callback.filter(([, value]) => value === "none");
  assert.equal(quiet.length, 1);
  assert.equal(`R13 ${quiet[0][0]}`, row("R13 before").replaceAll("`", ""));
  for (const [outcome, value] of callback) if (value !== "none") assert.ok([value].flat().includes("stateEnded"), `R13 ${outcome}`);
  assert.deepEqual(routesWith("stateEnded"), ["R13"]);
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

test("known_browser is set with every session mint, only with knownBrowser.enabled, expired by no outcome, and read by every mint and the routes of the budgets with a reserve", () => {
  const sets = Object.entries(routes.cookieSets as Record<string, { sets?: string[]; expires?: string[]; alsoExpires?: object }>).filter(([name]) => name !== "description");
  assert.deepEqual(sets.filter(([, set]) => set.sets?.includes("known_browser")).map(([name]) => name), ["sessionMinted"]);
  for (const [name, set] of sets) assert.ok(![...(set.expires ?? []), ...Object.keys(set.alsoExpires ?? {})].includes("known_browser"), name);
  assert.ok(text.includes("`known_browser` is in the session-minted set only with `knownBrowser.enabled`, and in no set that expires a cookie: sign-out and refusals leave it."));
  const cookie = routes.cookies.list.known_browser;
  const option = (key: string) =>
    (options.options as (Option & { type?: string; default?: unknown; range?: number[]; fingerprint?: unknown })[]).find((item) => item.key === key);
  assert.equal(cookie.signed, true);
  assert.deepEqual([option(cookie.setWhen)?.type, option(cookie.setWhen)?.default, option(cookie.setWhen)?.fingerprint], ["boolean", true, true]);
  // Browsers, and better-call, keep a cookie 400 days at most.
  assert.deepEqual(
    [option(cookie.maxAgeDays)?.type, option(cookie.maxAgeDays)?.range, option(cookie.maxAgeDays)?.default, option(cookie.maxAgeDays)?.fingerprint],
    ["integer", [1, 400], 30, true],
  );
  // The epoch is in every value and in the tag's key, so raising it revokes every cookie (Known browsers, The secret).
  const epoch = option("knownBrowser.epoch");
  assert.deepEqual([epoch?.homes, epoch?.type, epoch?.range, epoch?.default, epoch?.fingerprint], [["file"], "integer", [1, 999_999_999], 1, true]);
  assert.match(text, /^- \*\*V14\*\* Ranges: .*`knownBrowser\.epoch` \(1-999999999\)/m);
  // A reserve's routes read it, and so does every mint, to keep the device of a valid cookie of the account (Re-mint).
  const reserved = Object.values(budgets).filter((budget) => budget.knownBrowserPerHour !== undefined);
  const mints = (route: Route) => Object.values(route.cookies ?? {}).some((value) => [value].flat().includes("sessionMinted"));
  for (const route of routeList) {
    assert.equal(route.reads.includes("known_browser"), (route.class === "A" && reserved.some((budget) => budget.covers.includes(route.id))) || mints(route), route.id);
  }
  assert.deepEqual(
    routeList.filter((route) => route.reads.includes("known_browser")).map((route) => route.id),
    ["R4", "R5", "R6", "R9", "R12", "R13", "R14", "R16"],
  );
});

test("signIn and social have a known-browser reserve, an account's share and a cap on their reserves, each with its option; the keys table and Known browsers name their keys and the budgets without one", () => {
  const withReserve = Object.entries(budgets).filter(([, budget]) => budget.knownBrowserPerHour !== undefined);
  assert.deepEqual(
    withReserve.map(([name, budget]) => [name, budget.knownBrowserPerHour, budget.knownBrowserPerAccountPerHour]),
    [
      ["signIn", 10, 20],
      ["social", 25, 50],
    ],
  );
  // An account's share is a budget's only where it has a reserve.
  assert.deepEqual(
    Object.entries(budgets).filter(([, budget]) => budget.knownBrowserPerAccountPerHour !== undefined),
    withReserve,
  );
  const optionsOf = (field: string) =>
    (options.options as (Option & { type?: string; default?: unknown; fingerprint?: unknown })[])
      .filter((item) => item.key.endsWith(`.${field}`))
      .map((item) => [item.key, item.homes, item.type, item.default, item.fingerprint]);
  for (const field of ["knownBrowserPerHour", "knownBrowserPerAccountPerHour"]) {
    assert.deepEqual(
      optionsOf(field),
      withReserve.map(([name]) => [`limits.${name}.${field}`, ["file"], "integer", "routes.json budgets", true]),
      field,
    );
  }
  // The cap defaults to its budget's perHour.
  const capOptions = (options.options as (Option & { type?: string; default?: unknown; fingerprint?: unknown })[]).filter((item) => item.key.endsWith(".knownBrowserTotalPerHour"));
  assert.deepEqual(
    capOptions.map((item) => [item.key, item.homes, item.type, item.default, item.fingerprint]),
    withReserve.map(([name]) => [`limits.${name}.knownBrowserTotalPerHour`, ["file"], "integer", `limits.${name}.perHour`, true]),
  );
  const keyRow = (kind: string) => {
    const [, key, lastRequest] = tableRows("| Kind | Key | `lastRequest` |").find(([row]) => row === kind) ?? assert.fail(kind);
    const [format, ...names] = ticks(key).map((tick) => tick.replaceAll("\\|", "|"));
    assert.deepEqual(names, withReserve.map(([, budget]) => budget.key), kind);
    assert.equal(lastRequest, "window end", kind);
    return format;
  };
  assert.equal(keyRow("Known-browser reserves"), "known|<name>|<tag>:<deviceId>|<hourEndMs>");
  assert.equal(keyRow("Known-browser accounts' shares"), "known|<name>|<tag>|<hourEndMs>");
  assert.equal(keyRow("Known-browser reserves' cap"), "known|<name>|all|<hourEndMs>");
  const known = section("### Known browsers");
  for (const [name, budget] of withReserve) {
    assert.ok(
      known.includes(`the key \`known|${budget.key}|<tag>:<deviceId>|<hourEndMs>\`, at most \`limits.${name}.knownBrowserPerHour\` per clock hour, then the account's share, then the cap, then the per-IP limit`),
      name,
    );
  }
  assert.ok(
    known.includes(
      "All of one account's reserves of a budget together take at most `limits.<budget>.knownBrowserPerAccountPerHour` per clock hour, in the key `known|<name>|<tag>|<hourEndMs>`: 20 for signIn and 50 for social by default.",
    ),
    "the account's share's key and default",
  );
  assert.ok(known.includes("All of a budget's reserves together take at most `limits.<budget>.knownBrowserTotalPerHour` per clock hour, in the key `known|<name>|all|<hourEndMs>`"), "the cap's key");
  assert.ok(known.includes("The cap defaults to the budget's `perHour`: 40 for signIn and 100 for social."), "the cap's default");
  assert.ok(known.includes("By default the cap follows `perHour` and the account's share doesn't, so a site that lowers `perHour` or the cap should lower the account's share with it"), "a lower perHour");
  assert.deepEqual(
    withReserve.map(([, budget]) => budget.perHour),
    [40, 100],
  );
  // What that bounds: R4's password checks an hour, and in a minute, since a reserve takes no slot of the minute's.
  assert.ok(
    known.includes(
      "So, while the signIn budget is on, R4 runs at most `limits.signIn.perHour` + `limits.signIn.knownBrowserTotalPerHour` password checks per clock hour, 80 at the defaults: class A's and the reserves'.",
    ),
    "the hashing bound",
  );
  assert.ok(known.includes("so one minute can hold `limits.signIn.perMinute` + `limits.signIn.knownBrowserTotalPerHour` of them, 60 at the defaults."), "the minute's bound");
  assert.deepEqual([budgets.signIn.perHour * 2, budgets.signIn.perMinute + budgets.signIn.perHour], [80, 60]);
  // Whose tag counts: on R4 only the body email's, on the social routes any account's.
  assert.match(known, /^- \*\*R4:\*\* a valid cookie whose tag is the tag of the body's email, .+ puts the try on the reserve of that account and the cookie's device: /m);
  assert.match(known, /^- \*\*R12, R14, and R13 after its signature-only state check:\*\* a valid cookie, whichever account its tag is, puts the request on the social reserve of that account and the cookie's device/m);
  // Each route a reserve covers says which reserve it takes where its own limits are written.
  const takes: Record<string, string> = {
    signIn:
      "with a valid `known_browser` cookie of the body email's account, the signIn reserve of that account and the cookie's device, then that account's signIn share, then the signIn reserves' cap, then the per-IP limit, and as without the cookie when the reserve, the account's share or the cap can't take",
    social:
      "with a valid `known_browser` cookie the social reserve of its account and device, its account's social share and the social reserves' cap, then the per-IP limit, and as without the cookie when the reserve, the account's share or the cap can't take",
  };
  assert.deepEqual(Object.keys(takes), withReserve.map(([name]) => name));
  for (const [name, budget] of withReserve) {
    for (const id of budget.covers) {
      const heading = text.match(new RegExp(`^### (?:R[0-9]+ and )?${id}[ :].*$`, "m"))?.[0] ?? assert.fail(`${id}'s section`);
      assert.ok(section(heading).includes(takes[name]), `${id}: ${heading}`);
    }
  }
  const without = known.match(/^- \*\*Only (.+?) have a reserve\.\*\* (.+?) don't: /m);
  assert.ok(without, "the budgets without a reserve");
  assert.deepEqual(without[1].split(" and "), withReserve.map(([name]) => name));
  assert.deepEqual(without[2].split(/, | and /), Object.keys(budgets).filter((name) => budgets[name].knownBrowserPerHour === undefined));
  assert.match(text, /^- `disableBudgets`: budgets switched off by name, each with its known-browser reserves, their accounts' shares and their cap \(Known browsers\); per-IP limits stay;$/m);
  assert.ok(known.includes("- `relax.disableBudgets` naming signIn or social turns that budget's reserves, their accounts' shares and their cap off too"), "disableBudgets in Known browsers");
  assert.match(
    (options.options as (Option & { rule?: string })[]).find((option) => option.key === "relax.disableBudgets")?.rule ?? "",
    /, each with its known-browser reserves, their accounts' shares and their cap; per-IP limits stay$/,
  );
  const vectors = vector("known-browser.json");
  assert.ok(known.includes(`a value that matches \`${vectors.valuePattern}\`, now < \`<expiresAt>\`, and \`<epoch>\` equal to \`knownBrowser.epoch\``), "the value pattern and the epoch");
  assert.ok(known.includes("- **Value:** `<tag>.<deviceId>.<expiresAt>.<epoch>`."), "the value");
  assert.ok(known.includes('`<tag>` = `base64url-nopad(HMAC-SHA256(K, email))`'), "the tag");
  assert.ok(known.includes('own key `K` = `HMAC-SHA256(secret, "known-browser:" + epoch)`'), "the tag's key");
  assert.ok(known.includes("`<deviceId>` is `base64url-nopad` of 16 bytes from a CSPRNG"), "the device id");
  // The re-mint rule: only a valid cookie of the new session's account keeps its device.
  assert.ok(
    known.includes(
      "- **Re-mint.** A mint keeps the `<deviceId>` of the `known_browser` cookie the request sends when that cookie is valid (below) and its tag is the tag of the new session's account. Every other mint draws a new `<deviceId>`",
    ),
    "the re-mint rule",
  );
  // Raising the epoch revokes, and says why the epoch is in the value too.
  assert.ok(known.includes("To revoke every `known_browser` cookie, raise `knownBrowser.epoch`: every cookie of an older epoch is then invalid on every route"), "the epoch revokes");
  // The reserve of the account and device, then the account's share, then the cap, under the budget's key.
  const reserveShareCap = (keys: string[], budget: string) => {
    const parts = keys.map((key) => key.split("|"));
    const [device, account, cap] = parts.map((part) => part[2]);
    return (
      parts.length === 3 &&
      parts.every((part) => part.length === 4 && part[0] === "known" && part[1] === budget && part[3] === parts[0][3]) &&
      /^[A-Za-z0-9_-]{43}$/.test(account) &&
      device.startsWith(`${account}:`) &&
      cap === "all"
    );
  };
  for (const item of vectors.cases as { name: string; signIn: string[] | null; social: string[] | null }[]) {
    if (item.signIn !== null) assert.ok(reserveShareCap(item.signIn, budgets.signIn.key), item.name);
    if (item.social !== null) assert.ok(reserveShareCap(item.social, budgets.social.key), item.name);
  }
  // The counting vectors' limits are the contract's defaults.
  assert.deepEqual(
    vectors.limits,
    Object.fromEntries(
      withReserve.map(([, { key, perMinute, perHour, perClientPerHour, knownBrowserPerHour, knownBrowserPerAccountPerHour }]) => [
        key,
        { perMinute, perHour, perClientPerHour, knownBrowserPerHour, knownBrowserPerAccountPerHour, knownBrowserTotalPerHour: perHour },
      ]),
    ),
  );
});

test("routes.json's class orders are CONTRACT.md's, and each class names exactly its routes", () => {
  const ids = routeList.map((route) => route.id);
  const orders = section("## Budgets and keys");
  const classes = Object.entries(routes.classes as Record<string, string>).filter(([name]) => name !== "description");
  assert.deepEqual(
    classes.map(([name]) => name),
    ["A", "B", "C"],
  );
  for (const [name, order] of classes) {
    const line = orders.match(new RegExp(`^- \\*\\*Class ${name}\\*\\* \\(([^)]+)\\): (.+)$`, "m")) ?? assert.fail(`class ${name}`);
    assert.equal(line[2], order, name);
    const named = [...line[1].matchAll(/R([0-9]+)(?:-R([0-9]+))?/g)].flatMap(([, from, to]) => (to ? ids.slice(ids.indexOf(`R${from}`), ids.indexOf(`R${to}`) + 1) : [`R${from}`]));
    assert.deepEqual(named.sort(), routeList.filter((route) => route.class === name).map((route) => route.id).sort(), name);
  }
});

test("a known browser past its reserve, its account's share or the cap is a request without the cookie: no case, wait or log code of its own", () => {
  assert.deepEqual(
    Object.keys(errorCases).filter((name) => /KNOWN|RESERVE/.test(name)),
    [],
  );
  assert.match(errors.codes.RATE_LIMITED.retryAfter, /the refusing window's end for a budget or a client share,/);
  assert.ok(section("### Headers").includes("That is the end of the refusing window for a budget or a client share, `lastRequest`"));
  const apart = section("### Errors").match(/^- \*\*Telling refusals apart\.\*\* .+$/m)?.[0] ?? "";
  assert.ok(apart.length > 0 && !/known|reserve/i.test(apart));
  const known = section("### Known browsers");
  assert.ok(known.includes("The cookie only ever adds: a request that sends one is never refused where it would pass without it."));
  assert.ok(
    known.includes(
      "- **Past a reserve.** A request that its reserve, its account's share or the cap can't take takes class A as a request without the cookie does: the client share, then the global budget, then the per-IP limit. None of the three refusals is an answer of its own",
    ),
  );
  assert.ok(known.includes("When the account's share refuses, the request gives the reserve's slot back, `UPDATE … count − 1 WHERE key = ? AND count > 0` on the key it took, before it goes on."));
  assert.ok(known.includes("When the cap refuses, the request gives back the slot it took of the account's share, then the reserve's, the same way, before it goes on."));
  // The class A order: only a request a reserve covers (on R4 the body email's account) takes the reserve, then the account's
  // share, then the cap, and the shared path after any refuses, with the slots it took given back.
  assert.equal(
    routes.classes.A,
    "client share → global budget → per-IP limit. A request that a valid known_browser cookie puts on a reserve (Known browsers: on R4 a cookie of the body email's account, on R12-R14 any account's) takes the reserve of its account and device → its account's share → the reserves' cap → per-IP limit instead, and spends no client share and no global budget. When the reserve, the account's share or the cap refuses, it takes client share → global budget → per-IP limit, as without the cookie, and spends nothing of the reserve or the account's share: a refusal of the account's share gives the reserve's slot back, and a cap refusal gives both slots back.",
  );
});

/** The keys of a shape as CONTRACT.md writes it, `{next:"done", account}` or `{"next":"setup","qr":…}`, nested keys as session.createdAt, sorted. */
function shapeKeys(shape: string, prefix = ""): string[] {
  const inner = shape.trim().slice(1, -1);
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let at = 0; at < inner.length; at += 1) {
    if ("{[".includes(inner[at])) depth += 1;
    else if ("}]".includes(inner[at])) depth -= 1;
    else if (inner[at] === "," && depth === 0) {
      parts.push(inner.slice(start, at));
      start = at + 1;
    }
  }
  parts.push(inner.slice(start));
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .flatMap((part) => {
      const colon = part.indexOf(":");
      const key = prefix + (colon < 0 ? part : part.slice(0, colon)).trim().replace(/^"|"$/g, "");
      const value = colon < 0 ? "" : part.slice(colon + 1).trim();
      return value.startsWith("{") ? shapeKeys(value, `${key}.`) : [key];
    })
    .sort();
}
/** The keys of a routes.json shape, written as shapeKeys writes them. */
function jsonKeys(shape: Record<string, unknown>, prefix = ""): string[] {
  return Object.entries(shape)
    .flatMap(([key, value]) =>
      value !== null && typeof value === "object" && !Array.isArray(value) ? jsonKeys(value as Record<string, unknown>, `${prefix}${key}.`) : [prefix + key],
    )
    .sort();
}

test("CONTRACT.md's answer shapes are routes.json's: the next-step shapes, Account, the start answers and R1's lists", () => {
  const shapes = routes.shapes as Record<string, Record<string, unknown>>;
  const nextRows = tableRows("| Shape | When | Cookies |");
  assert.equal(nextRows.length, 4);
  for (const [cell, , cookies] of nextRows) {
    const shape = ticks(cell)[0];
    const next = shape.match(/"next":"([a-z-]+)"/)?.[1];
    assert.ok(next && shapes[`next.${next}`], shape);
    assert.equal(shapes[`next.${next}`].next, next);
    assert.deepEqual(shapeKeys(shape), jsonKeys(shapes[`next.${next}`]), shape);
    // A pending step's cookie, or a minted session's.
    const set = next === "code" || next === "setup" ? routes.cookieSets.pendingMade : routes.cookieSets.sessionMinted;
    assert.deepEqual(ticks(cookies.split(/[(;]/)[0]).sort(), [...set.sets].sort(), shape);
  }
  const account = text.match(/`Account` is the public part of the account check: exactly `(\{.+?\})`\./)?.[1];
  assert.ok(account, "Account's key set");
  assert.deepEqual(shapeKeys(account), jsonKeys(shapes.account));
  const checked = section("## Session and 2FA").match(/^→ (\{.+\})$/m)?.[1];
  assert.ok(checked, "the account check's answer");
  const checkKeys = shapeKeys(checked);
  for (const key of shapeKeys(account)) assert.ok(checkKeys.includes(key), `the account check gives ${key}`);
  const starts = text.match(/^- Start answers are not screens: (.+)\.$/m)?.[1];
  assert.ok(starts, "the start answers");
  let named = 0;
  for (const [, who, shape] of starts.matchAll(/(R[0-9]+(?: and R[0-9]+)?)(?: answer)? `(\{[^`]*\})`/g)) {
    for (const id of who.split(" and ")) {
      const route = routeList.find((item) => item.id === id);
      assert.ok(route, id);
      assert.deepEqual(shapeKeys(shape), jsonKeys(shapes[route.answers["200"]]), `${id} ${shape}`);
      named += 1;
    }
  }
  assert.equal(named, 5);
  const methods = text.match(/^- \*\*R1\*\* answers `(\{[^`]+\})`, each list in a fixed order: (.+?)\. /m);
  assert.ok(methods, "R1's lists");
  assert.deepEqual(shapeKeys(methods[1]), jsonKeys(shapes.methods));
  const lists = Object.fromEntries([...methods[2].matchAll(/`(\w+)` (?:⊆|is) `(\[[^\]]*\])`/g)].map(([, key, list]) => [key, JSON.parse(list)]));
  assert.deepEqual(lists, shapes.methods);
  const answers = text.match(/^In answers \((.+?)\), a list of sign-in methods is in the order (.+?), as R7 writes `methods\(k\)`\. The fingerprint sorts its lists instead \(Fingerprint\)\.$/m);
  assert.ok(answers, "the order of sign-in methods in answers, and only there");
  assert.equal(answers[1], "R1, R7 and `Account`");
  const order = ticks(answers[2]);
  for (const list of [shapes.methods.signIn, shapes.inviteCheck.methods, shapes.account.methods]) assert.deepEqual(list, order);
});

test("the fingerprint sorts signIn and signUp by code unit, not in the answers' order", () => {
  const sorted = section("### Fingerprint").match(/A list the table calls sorted is in UTF-16 code unit order, as JCS orders keys, so `signIn` with both methods is `(\[[^\]]+\])`:/)?.[1];
  assert.ok(sorted, "the sort order");
  assert.deepEqual(JSON.parse(sorted), ["google", "password"]);
  assert.ok(tableRows("| Key | Value |").some(([key, value]) => key === "`signIn`, `signUp`" && value === "sorted lists"));
  let both = 0;
  for (const item of cases) {
    if (!item.effective) continue;
    for (const key of ["signIn", "signUp"]) {
      const list = item.effective[key] as string[];
      assert.deepEqual(list, [...list].sort(), `${item.id}: ${key}`);
    }
    if ((item.effective.signIn as string[]).length === 2) both += 1;
  }
  assert.ok(both >= 2, String(both));
});

test("CONTRACT.md says baseURL's origin everywhere but baseURL's own rule and the fingerprint row", () => {
  assert.match(section("## Wire conventions"), /^`baseURL` stands for its origin everywhere but its own rule \(V10\): scheme and host lowercased, no default port, no trailing `\/`/m);
  const raw = text.split("\n").filter((line) => line.replaceAll("`baseURL`'s origin", "").includes("baseURL"));
  const allowed = ["- **V10** The `baseURL`", "| `baseURL` | its origin:", "`baseURL` stands for its origin"];
  assert.equal(raw.length, allowed.length, raw.join("\n"));
  for (const [at, line] of raw.entries()) assert.ok(line.startsWith(allowed[at]), line);
  assert.match(routes.shapes.redirect, /baseURL's origin/);
  assert.match(routes.cookies.name, /^\(baseURL's origin is https \?/);
  const rule = (options.options as (Option & { rule?: string })[]).find((option) => option.key === "baseURL")?.rule ?? "";
  assert.match(rule, /Recorded, and used everywhere else, as its origin:/);
});

test("routes.json's code and token patterns are the vectors' formats", () => {
  const field = (id: string, key: string) => routeList.find((route) => route.id === id)?.body?.[key]?.pattern;
  const otpauth = vector("otpauth.json");
  const digits = new Set(otpauth.uris.map(({ uri }: { uri: string }) => uri.match(/&digits=([0-9]+)&/)?.[1]));
  assert.deepEqual([...digits], ["6"]);
  for (const id of ["R5", "R9", "R16"]) {
    assert.equal(field(id, "code"), "^[0-9]{6}$", id);
    for (const { code } of otpauth.codes) assert.match(code, new RegExp(field(id, "code") ?? ""), id);
  }
  const backup = new RegExp(field("R6", "code") ?? "");
  const backupCodes = [...vector("pending-rows.json").plain.backupCodes, ...vector("invite-rows.json").plain.backupCodes];
  assert.equal(backupCodes.length, 20);
  for (const code of backupCodes) assert.match(code, backup);
  const tokenPattern = vector("invite-rows.json").tokenPattern;
  for (const id of ["R7", "R8", "R9"]) assert.equal(field(id, "token"), tokenPattern, id);
  assert.equal(routeList.find((route) => route.id === "R12")?.body?.additionalData?.keys?.invite?.pattern, tokenPattern);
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

test("CONTRACT.md and vectors/email.json write out the installed zod's email pattern as the account email rule", () => {
  const zod: string = lock.packages["node_modules/zod"].version;
  assert.ok(text.includes(`**The account email rule** is zod ${zod}'s \`z.email()\` pattern, \`${z.regexes.email.source}\`.`));
  assert.ok(vector("email.json").description.startsWith(`The account email rule is zod ${zod}'s z.email() pattern, ${z.regexes.email.source}.`));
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

/** What JSON.parse makes of text when that is an object, else {}. */
function parsedObject(text: string) {
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/** Whether text is strict JSON as CONTRACT.md defines the settings file: no BOM, one object, no key twice in any object, nothing after it. */
function strictJson(text: string) {
  let at = 0;
  const space = () => {
    while (/[ \t\n\r]/.test(text[at] ?? "")) at += 1;
  };
  const take = (pattern: RegExp) => {
    const match = pattern.exec(text.slice(at));
    if (!match) throw new Error(`at ${at}`);
    at += match[0].length;
    return match[0];
  };
  // JSON.parse refuses a control character or a bad escape inside the quotes.
  const string = (): string => JSON.parse(take(/^"(?:[^"\\]|\\.)*"/));
  const value = (): void => {
    space();
    const open = text[at];
    if (open === "{" || open === "[") {
      at += 1;
      const close = open === "{" ? "}" : "]";
      const keys = new Set<string>();
      space();
      if (text[at] === close) {
        at += 1;
        return;
      }
      for (;;) {
        if (open === "{") {
          space();
          const key = string();
          if (keys.has(key)) throw new Error(`${key} twice`);
          keys.add(key);
          space();
          take(/^:/);
        }
        value();
        space();
        const next = take(/^[,}\]]/);
        if (next === close) return;
        if (next !== ",") throw new Error(`${next} closes ${open}`);
      }
    }
    if (open === '"') string();
    else take(/^(-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?|true|false|null)/);
  };
  try {
    space();
    if (text[at] !== "{") return false;
    value();
    space();
    return at === text.length;
  } catch {
    return false;
  }
}

test("cases.json: known verdicts, routes and env names; a fingerprint exactly when a case starts", () => {
  assert.equal(new Set(cases.map((item) => item.id)).size, cases.length);
  assert.match(text, /^- \*\*V28\*\* .+ V28 is then the only problem reported: no other rule runs, not even one that reads only env or code\.$/m);
  // An env value that alone is refused, next to a V28 file, is still V28 alone.
  assert.ok(cases.some((item) => item.input.fileText !== undefined && !strictJson(item.input.fileText) && "BETTER_AUTH_SECRETS" in item.input.env), "V28 next to V11's env");
  // V11's names are Better Auth's own, which a case must be able to set.
  const envs = new Set([...(options.options as Option[]).flatMap((option) => (option.env === undefined ? [] : [option.env].flat())), "BETTER_AUTH_SECRETS", "BETTER_AUTH_TRUSTED_ORIGINS"]);
  const routeIds = new Set(routeList.map((route) => route.id));
  const roots = new Set((options.options as Option[]).map((option) => option.key.split(/[.[]/)[0]));
  for (const item of cases) {
    for (const name of Object.keys(item.input.env)) assert.ok(envs.has(name), `${item.id}: ${name}`);
    if (item.input.fileText !== undefined) assert.deepEqual(item.input.file, parsedObject(item.input.fileText), `${item.id}: file is what JSON.parse makes of fileText`);
    const strict = strictJson(item.input.fileText ?? JSON.stringify(item.input.file));
    for (const expect of [item.ts, item.kotlin]) if (expect !== null) assert.deepEqual(expect.problems.includes("V28"), !strict, `${item.id}: V28`);
    if (!strict) for (const expect of [item.ts, item.kotlin]) assert.deepEqual(expect?.problems, ["V28"], `${item.id}: V28 is then the only problem`);
    const unknownKeys = Object.keys(item.input.file).filter((key) => !roots.has(key));
    if (!item.ts?.problems.includes("V19") && !item.kotlin?.problems.includes("V19")) assert.deepEqual(unknownKeys, [], item.id);
    const starts = [item.ts, item.kotlin].some((expect) => expect !== null && expect.problems.length === 0);
    assert.equal(item.effective !== undefined, starts, `${item.id}: effective settings exactly when a reader starts`);
    assert.equal(item.fingerprint !== undefined, starts, `${item.id}: fingerprint`);
    const oidcBoth = "oidc" in item.input.file && item.input.code.oidc;
    for (const [reader, expect] of [["ts", item.ts], ["kotlin", item.kotlin]] as const) {
      if (expect === null) continue;
      assert.deepEqual(expect.problems, [...expect.problems].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))), `${item.id} ${reader}: sorted`);
      // A problem's setting is shown escaped (Startup validation): printable ASCII other than `\` as is, `\` as `\\`, and any other code unit as `\u` and four lowercase hex digits.
      if (expect.settings !== undefined) {
        assert.ok(expect.problems.length > 0, `${item.id} ${reader}: settings only with problems`);
        assert.deepEqual(expect.settings, [...new Set(expect.settings)].sort(), `${item.id} ${reader}: settings distinct and sorted`);
        for (const setting of expect.settings) assert.match(setting, /^(?:[ -[\]-~]|\\\\|\\u(?!00[2-6]|007[0-9a-e])[0-9a-f]{4})+$/, `${item.id} ${reader}: ${setting}`);
      }
      for (const id of [...expect.problems, ...(expect.warnings ?? []), ...(expect.oidcOff ?? [])]) assert.ok(options.readers[reader].includes(id), `${item.id} ${reader}: ${id}`);
      for (const id of expect.routes ?? []) assert.ok(routeIds.has(id), `${item.id}: ${id}`);
      assert.equal(expect.throws === true, reader === "ts" && expect.problems.includes("V24"), `${item.id}: only TypeScript's V24 throws`);
      // An oidc part is the file block, a non-empty LOCKSMITH_OIDC_* env name, or on Kotlin the Oidc() option.
      const oidcEnv = Object.entries(item.input.env).some(([name, value]) => name.startsWith("LOCKSMITH_OIDC_") && value !== "");
      const v24 = strict && (reader === "ts" ? "oidc" in item.input.file || oidcEnv : ("oidc" in item.input.file) !== item.input.code.oidc || (oidcEnv && !oidcBoth));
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

/**
 * The home verdicts {V18, V19, V22} a case's settings file earns by options.json alone: unknown keys and keys outside
 * their homes. A name holding a `.` is one key, never a path, so it names no option.
 */
function homeVerdicts(file: Record<string, unknown>) {
  const byKey = new Map((options.options as Option[]).map((option) => [option.key, option]));
  const verdicts = new Set<string>();
  const outOfHome = (option: Option | undefined, relax: boolean) => {
    if (option?.homes.includes("file")) return;
    verdicts.add(relax ? "V18" : option?.secret === true ? "V22" : "V19");
  };
  const dotted = (name: string) => name.includes(".");
  for (const [key, value] of Object.entries(file)) {
    if (dotted(key)) {
      outOfHome(undefined, false);
      continue;
    }
    const nested = [...byKey.keys()].some((name) => name.startsWith(`${key}.`));
    if (byKey.has(key) || !nested) outOfHome(byKey.get(key), false);
    if (!nested || typeof value !== "object" || value === null || Array.isArray(value)) continue;
    if (key === "limits") {
      // A budget's own key, such as limits.signIn.knownBrowserPerHour, or one every budget of routes.json has. A name
      // that isn't a budget of routes.json, a dotted one included, is unknown whatever it holds.
      for (const [budget, fields] of Object.entries(value)) {
        if (!Object.hasOwn(budgets, budget)) {
          outOfHome(undefined, false);
          continue;
        }
        for (const field of Object.keys(fields ?? {})) outOfHome(dotted(field) ? undefined : (byKey.get(`limits.${budget}.${field}`) ?? byKey.get(`limits.<budget>.${field}`)), false);
      }
      continue;
    }
    for (const sub of Object.keys(value)) outOfHome(dotted(sub) ? undefined : byKey.get(`${key}.${sub}`), key === "relax");
  }
  return verdicts;
}

test("each case's settings file earns exactly the home verdicts options.json gives it: V22 only for secret: true, V18 and never V19 under relax, a dotted name unknown", () => {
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

test("password.maxLength below the password minimum is V14, relax.passwordMinLength's included, and not V18", () => {
  assert.match(text, /^- \*\*V14\*\* .+`password\.maxLength` below the password minimum, `relax\.passwordMinLength` included;/m);
  assert.match(text, /^- \*\*V18\*\* .+ except that `password\.maxLength` below `relax\.passwordMinLength` is V14\.$/m);
  const defaults = Object.fromEntries((options.options as (Option & { default?: unknown })[]).map((option) => [option.key, option.default]));
  let checked = 0;
  let relaxed = 0;
  for (const item of cases) {
    if (item.input.fileText !== undefined) continue;
    const file = item.input.file as FileInput;
    const relaxMin = file.relax?.passwordMinLength as number | undefined;
    const min = relaxMin ?? file.password?.minLength ?? (defaults["password.minLength"] as number);
    const max = file.password?.maxLength ?? (defaults["password.maxLength"] as number);
    if (max >= min) continue;
    // relax.passwordMinLength alone and in its range has no problem of its own.
    const relaxClean = relaxMin !== undefined && relaxMin >= 8 && relaxMin <= 128 && file.password?.minLength === undefined && Object.keys(file.relax ?? {}).length === 1;
    for (const [reader, expect] of [["ts", item.ts], ["kotlin", item.kotlin]] as const) {
      if (expect === null) continue;
      assert.ok(expect.problems.includes("V14"), `${item.id} ${reader}: V14`);
      if (relaxClean) assert.ok(!expect.problems.includes("V18"), `${item.id} ${reader}: no V18`);
    }
    checked += 1;
    if (relaxClean) relaxed += 1;
  }
  assert.ok(checked >= 2 && relaxed >= 1, `${checked} ${relaxed}`);
});

test("V13 and V26 hold the cases' paths apart by CONTRACT.md's within: X itself or under X + /", () => {
  const within = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);
  const overlap = (a: string, b: string) => within(a, b) || within(b, a);
  const defaults = Object.fromEntries((options.options as (Option & { default?: string })[]).map((option) => [option.key, option.default]));
  let checked = 0;
  for (const item of cases) {
    const file = item.input.file as FileInput;
    const basePath = file.basePath ?? defaults.basePath ?? "";
    const pages = [file.pages?.signIn ?? defaults["pages.signIn"] ?? "", file.pages?.afterSignIn ?? defaults["pages.afterSignIn"] ?? ""];
    const oidcPath = file.oidc ? (file.oidc.basePath ?? defaults["oidc.basePath"] ?? "") : null;
    const v26 = oidcPath !== null && (!/^(\/[a-z0-9-]+)+$/.test(oidcPath) || oidcPath.length > 64 || [basePath, ...pages].some((path) => overlap(oidcPath, path)));
    for (const expect of [item.ts, item.kotlin]) {
      if (expect === null || expect.problems.includes("V28")) continue;
      assert.equal(expect.problems.includes("V26"), v26, `${item.id}: V26`);
      if (pages.some((page) => within(page, basePath))) assert.ok(expect.problems.includes("V13"), `${item.id}: V13`);
      if (oidcPath !== null) checked += 1;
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

test("every case's effective settings have exactly the keys of CONTRACT.md's fingerprint table", () => {
  const table = text.slice(text.indexOf("### Fingerprint"), text.indexOf("**OIDC is recorded"));
  const keys = [...table.matchAll(/^\| ([^|]+) \|/gm)].flatMap(([, cell]) => [...cell.matchAll(/`(\w+)`/g)].map(([, key]) => key)).sort();
  assert.ok(keys.length > 20, keys.join(" "));
  for (const item of cases) if (item.effective) assert.deepEqual(Object.keys(item.effective).sort(), keys, item.id);
});

/** CONTRACT.md's slug(siteName). */
const slug = (name: string) =>
  name
    .replace(/[A-Z]/g, (letter) => letter.toLowerCase())
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/^-+|-+$/g, "");
const asciiLower = (email: string) => email.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

type RoleInput = string | { name: string; label?: string; alerts?: boolean };
type FileInput = {
  siteName: string;
  signIn?: string[];
  signUp?: string[];
  signUpRole?: string;
  selfInviteMinutes?: number;
  roles?: RoleInput[];
  owner?: { email?: string; role?: string };
  google?: { clientId?: string; hostedDomain?: string; link?: boolean };
  mail?: { notifyAccount?: boolean };
  alerts?: { to?: string };
  copy?: Record<string, string>;
  network?: { trustProxyHops?: number | "auto"; allowedHosts?: string[] };
  basePath?: string;
  pages?: { signIn?: string; afterSignIn?: string };
  cookiePrefix?: string;
  password?: { minLength?: number; maxLength?: number };
  invites?: { days?: number; wrongCodes?: number };
  knownBrowser?: { enabled?: boolean; epoch?: number; maxAgeDays?: number };
  limits?: Record<string, Record<string, number>>;
  oidc?: { basePath?: string };
  relax?: Record<string, unknown>;
};

/** A case's effective settings worked out again from its input, options.json's defaults and routes.json's budgets. */
function effectiveOf({ file, env, code }: Input) {
  const f = file as FileInput;
  const byKey = new Map((options.options as (Option & { default?: unknown })[]).map((option) => [option.key, option.default]));
  const fallback = <T>(key: string) => byKey.get(key) as T;
  const fromEnv = (name: string) => (env[name] ? env[name] : undefined);
  const origin = new URL(env.LOCKSMITH_BASE_URL).origin;
  const ownerEmail = f.owner?.email ?? fromEnv("LOCKSMITH_OWNER_EMAIL");
  const roleList = (f.roles ?? (ownerEmail ? ["member", "owner"] : ["member"])).map((role) => (typeof role === "string" ? { name: role } : role));
  const ownerRole = ownerEmail ? (f.owner?.role ?? roleList[roleList.length - 1].name) : null;
  const signIn = [...(f.signIn ?? fallback<string[]>("signIn"))].sort();
  const envHops = fromEnv("LOCKSMITH_TRUST_PROXY_HOPS");
  const totp = code.twoFactor?.totp;
  const relax = Object.fromEntries(
    Object.entries(f.relax ?? {}).map(([key, value]) => [
      key,
      key === "extraTrustedOrigins" ? (value as string[]).map((item) => new URL(item).origin).sort() : Array.isArray(value) ? [...value].sort() : value,
    ]),
  );
  return {
    alerts: { to: f.alerts?.to ?? fromEnv("LOCKSMITH_ALERT_TO") ?? null },
    basePath: f.basePath ?? fallback("basePath"),
    baseURL: origin,
    cookiePrefix: f.cookiePrefix ?? slug(f.siteName),
    copy: Object.fromEntries(Object.entries(f.copy ?? {}).map(([key, copy]) => [key, createHash("sha256").update(copy).digest("base64url")])),
    google: signIn.includes("google")
      ? {
          clientId: f.google?.clientId ?? fromEnv("LOCKSMITH_GOOGLE_CLIENT_ID"),
          hostedDomain: f.google?.hostedDomain ?? fallback("google.hostedDomain"),
          link: f.google?.link ?? fallback("google.link"),
        }
      : null,
    invites: { days: f.invites?.days ?? fallback("invites.days"), wrongCodes: f.invites?.wrongCodes ?? fallback("invites.wrongCodes") },
    knownBrowser: {
      enabled: f.knownBrowser?.enabled ?? fallback("knownBrowser.enabled"),
      epoch: f.knownBrowser?.epoch ?? fallback("knownBrowser.epoch"),
      maxAgeDays: f.knownBrowser?.maxAgeDays ?? fallback("knownBrowser.maxAgeDays"),
    },
    limits: Object.fromEntries(
      Object.entries(budgets).map(([name, { perMinute, perHour, perClientPerHour, knownBrowserPerHour, knownBrowserPerAccountPerHour }]) => {
        const limits = { perClientPerHour, perHour, perMinute, ...f.limits?.[name] };
        // A budget with a reserve caps its reserves at its perHour unless given.
        const reserve = knownBrowserPerHour === undefined ? {} : { knownBrowserPerHour, knownBrowserPerAccountPerHour, knownBrowserTotalPerHour: limits.perHour };
        return [name, { ...reserve, ...limits }];
      }),
    ),
    mail: { notifyAccount: f.mail?.notifyAccount ?? fallback("mail.notifyAccount") },
    network: {
      allowedHosts: [...(f.network?.allowedHosts ?? fromEnv("LOCKSMITH_ALLOWED_HOSTS")?.split(",") ?? [new URL(origin).host])].sort(),
      trustProxyHops: f.network?.trustProxyHops ?? (envHops === undefined ? fallback("network.trustProxyHops") : envHops === "auto" ? "auto" : Number(envHops)),
    },
    oidc: "oidc" in f || code.oidc ? { basePath: f.oidc ? (f.oidc.basePath ?? fallback("oidc.basePath")) : null, option: code.oidc } : null,
    owner: ownerEmail ? { email: ownerEmail, role: ownerRole } : null,
    pages: { afterSignIn: f.pages?.afterSignIn ?? fallback("pages.afterSignIn"), signIn: f.pages?.signIn ?? fallback("pages.signIn") },
    password: {
      maxLength: f.password?.maxLength ?? fallback("password.maxLength"),
      minLength: (f.relax?.passwordMinLength as number | undefined) ?? f.password?.minLength ?? fallback("password.minLength"),
    },
    relax,
    roles: roleList.map((role) => ({ alerts: role.alerts ?? role.name === ownerRole, label: role.label ?? role.name[0].toUpperCase() + role.name.slice(1), name: role.name })),
    selfInviteMinutes: f.selfInviteMinutes ?? fallback("selfInviteMinutes"),
    signIn,
    signUp: [...(f.signUp ?? fallback<string[]>("signUp"))].sort(),
    signUpRole: f.signUpRole ?? roleList.map((role) => role.name).find((name) => name !== ownerRole) ?? null,
    siteName: f.siteName,
    twoFactor: totp
      ? { totp: { issuer: totp.issuer ?? f.siteName, requiredFor: totp.requiredFor ? [...totp.requiredFor].sort() : null, setup: totp.setup ?? fallback("twoFactor.totp.setup") } }
      : null,
  };
}

test("each starting case's effective settings are its input over options.json's defaults, worked out again", () => {
  assert.equal(slug(text.match(/`([^`]+)` gives `acme-sign-in`/)?.[1] ?? ""), "acme-sign-in");
  // The defaults options.json writes in words, which effectiveOf works out.
  const defaults = Object.fromEntries((options.options as (Option & { default?: unknown })[]).map((option) => [option.key, option.default]));
  assert.equal(defaults.cookiePrefix, "slug(siteName)");
  assert.equal(defaults.signUpRole, "the lowest role that isn't the owner role, else null");
  assert.equal(defaults["owner.role"], "the highest role");
  assert.equal(defaults.roles, '["member"], plus "owner" last when owner.email is set');
  assert.equal(defaults["roles[].label"], "the name with its first letter in upper case");
  assert.equal(defaults["roles[].alerts"], "true for the owner role, else false");
  assert.equal(defaults["network.allowedHosts"], "[the host of baseURL's origin, with its port when the origin has one]");
  assert.equal(defaults["twoFactor.totp.issuer"], "siteName");
  assert.equal(defaults["limits.signIn.knownBrowserTotalPerHour"], "limits.signIn.perHour");
  assert.equal(defaults["limits.social.knownBrowserTotalPerHour"], "limits.social.perHour");
  let checked = 0;
  for (const item of cases) {
    if (!item.effective) continue;
    const effective = effectiveOf(item.input);
    // Emails are recorded ASCII-lowercased.
    if (effective.owner) effective.owner.email = asciiLower(effective.owner.email);
    if (effective.alerts.to) effective.alerts.to = asciiLower(effective.alerts.to);
    assert.deepEqual(item.effective, effective, item.id);
    checked += 1;
  }
  assert.ok(checked >= 25, String(checked));
});
