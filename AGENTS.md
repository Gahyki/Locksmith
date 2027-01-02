# AGENTS.md

This repo is the server side of an invite-only sign-in with required TOTP: an Express API over Better Auth and Postgres, the owner's terminal scripts, and their tests. It has no frontend. A site brings its own pages and calls this API. Keep every security behavior exactly as it is: section 3 lists them.

The operator guide (settings, setup, invites, recovery, limits, the sign-in log) is [docs/sign-in.md](docs/sign-in.md). Read it before you change a setting, a script or anything in `server/`.

Words used below:

- **Sign-in host**: `APP_HOST` in `server/site.ts`, now `app.example.com`. Its https origin is `BETTER_AUTH_URL`.
- **Guard**: a behavior a test checks on purpose. Change the design to fit it, never the test.
- **Pin**: a test that holds two files to each other. Edit both together.

## 1. What it gives you

- The API: Better Auth under `/api/auth/*` behind a strict pre-filter, `/api/me` for the signed-in account and its role, and `/api/health`.
- Invite-only accounts: one owner (made by a terminal script) and members (registered with an invite link from the owner). No public sign-up.
- Every account signs in with a password (12 to 128 characters), then a TOTP code or one of 10 backup codes. 2FA is always on.
- Roles: `owner` and `member`.
- A sign-in log in Postgres (`authEvent`, 90 days), and alert emails to the owner (sign-ins, wrong codes, new members).
- Terminal scripts: make, reset, check and sign out the owner; make, list and cancel invites; a live check of production.
- CI: lint, typecheck, build, unit and Postgres tests, and the Better Auth gate. Two more workflows keep the `kotlin` branch's `contract/` in step with `main`'s.

## 2. Run it locally

1. Use Node 26 (`engines` asks for it). Run `npm ci`.
2. Start a local Postgres: `docker run --rm -d --name site-db -e POSTGRES_PASSWORD=localdev -p 127.0.0.1:5432:5432 postgres:17-alpine`.
3. `cp .env.example .env`. In `.env` set `BETTER_AUTH_URL=http://localhost:3001`, `BETTER_AUTH_SECRET=` the output of `openssl rand -hex 32`, `DATABASE_URL=postgres://postgres:localdev@127.0.0.1:5432/postgres`, and `AUTH_OWNER_EMAIL=` your email.
4. `npm run db:migrate`, and paste that `DATABASE_URL` when it asks. The scripts don't read `.env`.
5. Terminal 1: `npm run dev:api` (it reads `.env`). Done when `curl http://127.0.0.1:3001/api/auth/get-session` answers `null`.
6. Terminal 2: `npm run owner:create`. Type `http://localhost:3001` at the `BETTER_AUTH_URL` prompt, then paste the database URL, your email and the `.env` secret. Use another email than production's owner, so the two authenticator entries get different names.
7. Invite: `npm run owner:invite friend@example.com`. Type `http://localhost:3001` at its `BETTER_AUTH_URL` prompt too (Enter would give production's). It prints a `http://localhost:3001/sign-in#invite=…` link. A site's own `/sign-in` page runs the registration through the three `register/*` routes; this repo has no page.
8. **Check.** `npm run lint`, `npm run typecheck`, `npm test` (section 6). Done when all three pass.

## 3. Security rules

Rules 1 to 10 live in `server/`, rule 11 in `scripts/`, rule 12 in `.gitignore` and rule 13 in `package.json`, `.npmrc`, `tools/gate/` and `.github/`. Keep each one as it is.

1. **The browser's auth routes are a fixed list** (`HTTP_AUTH_ROUTES` in `server/betterAuth.ts`): sign-in, sign-out, get-session, the two code checks, the three registration steps. Sign-up, 2FA setup and removal, and account changes stay script-only.
2. **The API filters first** (`server/app.ts`): 503 when sign-in isn't configured, 404 for any route or method off the list, 415 for a body whose Content-Type isn't JSON, 400 for malformed JSON, 413 for a JSON body over 10 kB; then, for a POST, 403 for an `Origin` that isn't `BETTER_AUTH_URL`'s or comes with a `Sec-Fetch-Site` other than `same-origin` (`server/origin.ts`), and 400 for a body Better Auth's own schema for the path refuses, each with Better Auth's code and message. All of these come before the budgets and the sign-in log, so what they refuse writes no row. Better Auth's limiter stores a row for every path it sees but get-session, and a cross-site HTML form can't send a JSON body.
3. **2FA is required for everything.** `checkAccount` (`server/accountGate.ts`) needs `twoFactorEnabled` and the session's `twoFactorVerified`, which is set only when a TOTP or backup-code check makes the session. Over HTTP, a right password for an account without TOTP, and a right password or code for one `checkAccount` calls not allowed, end the session they made: 403 `FORBIDDEN` with the contract's message, the row deleted, the cookies only expired (the `after` hook in `server/betterAuth.ts`; the owner scripts' own sign-in keeps its session, to set TOTP up). A password-only session opens nothing: `get-session` answers `null` for any session `checkAccount` refuses (`allowGetSession`). A private API goes behind `createRequireAccount` inside `createApp`.
4. **`roleOf` binds roles to the owner's email.** The owner role counts only for `AUTH_OWNER_EMAIL`, and the member role never for it. Any other value is refused. There is one owner (a unique index in `0003`).
5. **Origin and CSRF checks stay on.** `trustedOrigins` is only `BETTER_AUTH_URL`'s origin; `disableOriginCheck` and `disableCSRFCheck` are false; the registration steps use `formCsrfMiddleware`. `server/app.ts` checks each POST's `Origin` before Better Auth does (rule 2).
6. **Settings fail closed** (`server/authConfig.ts`): https origin (http only for loopback and `*.localhost`), a secret of 32+ characters that isn't the library's default, a remote database only with verified TLS and the host in the URL, and `KNOWN_BROWSER_EPOCH`, unless unset or empty, 1 to 999999999 in digits, with no leading zero or spaces. One bad setting keeps sign-in off.
7. **Floods are capped.** Global budgets (`server/signInBudget.ts`): sign-in 20 a minute and 40 an hour; registration 10 and 30. Each client's share of the hour comes first: 10 sign-ins and 8 registration requests, so one address can't use up a budget alone (four can). A known browser (`server/knownBrowser.ts`) signs in past that: a code check that signs in sets a signed `known_browser` cookie with the account's tag, a device id and the epoch (`KNOWN_BROWSER_EPOCH`), keeping the device id of a valid cookie of the same account and drawing a new one otherwise. A sign-in for that account's email from that browser spends the reserve of that account and device, 10 an hour, within 40 an hour for every known browser together, instead of the share and the global budget. Past either it takes the share and the global budget as any browser does, so a known browser is never worse off than a stranger. Any other cookie, for another email or of another epoch included, is no cookie and changes no answer. Per IP: Better Auth's defaults, none on get-session (the contract's R2), and 5 a minute per registration step. Sign-in runs at most 80 password checks an hour (the 40 shared and the 40 known); what one costs in CPU isn't measured.
8. **The invite link is the credential.** A 32-character token stored as its SHA-256, only in the link's `#` fragment (never sent to a server, a log or a Referer), 7 days, one use, 5 wrong codes end it, the last step in one transaction. Registration never makes a session and always makes a member.
9. **Sessions** last 24 hours with no refresh; "trust this device" and `disableSession` are refused; cookies are Secure on https. No answer body carries the session token: `tokenFree` in `server/app.ts` takes every `token` key out of each answer Better Auth gives a routed path. The `known_browser` cookie holds a keyed hash of the email, a random device id, an expiry and the epoch, never a token, and neither sign-out nor a refusal expires it. TOTP secrets and backup codes are encrypted with `BETTER_AUTH_SECRET`.
10. **The log keeps no secrets.** `server/authLog.ts` never stores a body: no password, code, invite, setup key or backup code.
11. **The scripts protect what they handle.** Hidden prompts; the live check refuses `NODE_TLS_REJECT_UNAUTHORIZED=0` and http to any host but loopback, and sends nothing until you type the host.
12. **Secrets stay server-side.** `.env` is ignored by git.
13. **Better Auth updates wait for the gate and a review.** Every version in `package.json` is exact (`.npmrc` sets `save-exact`). `tools/gate/betterAuthTree.mjs` decides what is in Better Auth's dependency tree. Better Auth and the packages of its tree that `package.json` names are in Dependabot's `auth` group, which nothing merges on its own. A PR that changes any package in the tree runs `better-auth-gate`, and auto-merge leaves it for review (`docs/sign-in.md`, Library updates). `tests/config/dependabot.test.ts`, `tests/config/workflows.test.ts` and `tests/tools/gate/betterAuthTree.test.ts` hold this.

## 4. Add a role

This is security work, and TypeScript flags none of it. Find every place by hand:

1. `server/registrationContract.ts`: `AccountRole`.
2. `server/betterAuth.ts`: the `role` field's type list, and `roleOf`, which refuses any role it doesn't name (so a new role is locked out until you add it there).
3. A new migration in `db/migrations/` that drops and re-adds `user_role_check` with the new role (section 7 on migrations).
4. How an account gets it: registration always writes `member` (`server/registration.ts`). Either extend the invite (`server/inviteStore.ts`, `scripts/inviteCommand.ts`, `server/registration.ts`) or promote a member with SQL.
5. `server/authLog.ts`: alerts go out for every account that isn't `member` (`event.account !== "member"`, twice), and `accountOf` logs a non-owner's accepted password as `member`. Decide what the new role should do.
6. `scripts/ownerSetup.ts`: `newSecretWarning` counts only members as locked out by a new secret.
7. Tests: the role checks in `tests/server/accountGate.test.ts` and `tests/scripts/ownerScriptsPostgres.test.ts`.

## 5. Map of the code

| Path | What it is |
|---|---|
| `server/site.ts` | `SITE_NAME` and `APP_HOST`: the one place for the name and the sign-in host. No imports. |
| `server/app.ts` | `createApp()`: headers, the auth pre-filter, Better Auth and its token-free answers, `/api/me`, `/api/health`, errors. |
| `server/accountGate.ts` | `checkAccount`, `createRequireAccount` and `allowGetSession`; the refusals of `/api/me` and `get-session`. |
| `server/origin.ts` | The pre-filter's Origin check (`src/http/origin.ts`'s, copied because the server build can't import `src/`) and its `Invalid origin:` line. |
| `server/betterAuth.ts` | Better Auth options, the route list, `roleOf`, the `twoFactorVerified` marker, the refusal of a right password or code an account can't use, the log table's schema. |
| `server/authConfig.ts` | Reads and checks the four sign-in settings and `KNOWN_BROWSER_EPOCH`. |
| `server/registration.ts` | The three invite registration endpoints (a Better Auth plugin). |
| `server/registrationContract.ts` | What the server and scripts share: `SIGN_IN_PATH`, roles, the sign-in refusals, password and invite rules, error codes, `inviteLink`, `TOTP_ISSUER`. Imports only `site.ts`. |
| `server/inviteStore.ts` | Invites in Better Auth's `verification` table: make, read, list, cancel. |
| `server/signInBudget.ts` | The global per-minute and per-hour budgets, each client's hourly share of them, and the known-browser reserve of each account and device with its cap. |
| `server/knownBrowser.ts` | The `known_browser` cookie: the account's tag, the device id a mint keeps or draws, its value, and reading it with no database. |
| `server/cookieHeader.ts` | `cookieValues`: the values a Cookie header sends under a name, read as better-call reads them. No imports. |
| `server/clientIp.ts` | The client's address: which one `TRUST_PROXY_HOPS` picks, its canonical form and its /64. |
| `server/authLog.ts` | The sign-in log and the owner's alerts. |
| `server/mailer.ts` | SMTP settings and `sendOwnerAlert`. |
| `server/totpSecret.ts` | Decrypts a stored TOTP secret, to tell a wrong `BETTER_AUTH_SECRET`. |
| `server/index.ts` | The long-running API (`dev:api`, `start:api`). Loads `.env`. Binds `127.0.0.1` unless `HOST` names another address. |
| `src/config/` | The library's config reader, not wired into `server/` yet: the settings file as strict JSON, `fromEnv`, the code part, every V-rule `contract/config/options.json` gives the TypeScript reader, the derived values and routes, the fingerprint, and settings that print no secret. |
| `src/totp/module.ts` | `totp()`, the TOTP module's options. No behaviour yet. |
| `src/totp/hotp.ts`, `otpauth.ts`, `base32.ts` | Locksmith's own TOTP check, not wired in yet: HMAC-SHA1 over the stored secret's UTF-8 (or a `base32:` secret's bytes), 6 digits, steps T−1 to T+1 compared in constant time, the latest matching step returned; the otpauth URI with the issuer encoded in the label and the query; and base32 without padding. |
| `src/http/` | The HTTP building blocks, not wired in yet: strict JSON (the settings file's too) and the body rule, R13's raw query reader, request cookies and better-call's signature check, the client IP (`trustProxyHops`, IPv6 /64), the Origin check, and each error case's answer from `contract/errors.json` with the fixed headers. |
| `db/migrations/` | The schema, applied in name order by `npm run db:migrate`. |
| `scripts/create-owner.ts`, `reset-owner.ts`, `check-owner.ts`, `sign-out-owner.ts`, `invite.ts` | The `owner:*` entry points. |
| `scripts/ownerSetup.ts`, `ownerScript.ts`, `inviteCommand.ts`, `liveCheck.ts`, `terminalQr.ts` | What the owner scripts do: setup, prompts, invites, the live check, the terminal QR code. |
| `scripts/db-migrate.ts`, `db-generate-migration.ts` | `npm run db:migrate` and `npm run db:generate`. |
| `tests/` | Unit and Postgres tests, one folder per source folder, plus the pins in `tests/repo/` and `tests/config/` (which also holds `src/config/`'s tests). |
| `contract/` | The contract both branches build to: `CONTRACT.md`, the routes, codes and config data, the shared migrations, schema snapshots and vectors. The owner signs off its text. |
| `tools/vectors/` | Writes `contract/`'s generated files: `NODE_ENV=production node tools/vectors/generate.mjs` on Node 26, and `node tools/vectors/schema.mjs <loopback Postgres URL>` for `schema/migrated.json`. |
| `tools/gate/betterAuthTree.mjs` | Lists the packages in Better Auth's dependency tree from `package-lock.json`, and the ones two lockfiles differ on. Plain Node, no dependencies. Security rule 13. |
| `tools/sync/` | The contract sync and drift check: `contractSync.mjs sync <file>` builds the commit that brings `contract/` to `kotlin` and writes what the push job needs to `<file>` (the commit, its new objects, the PR text), `contractSync.mjs drift` lists the `contract/` files that differ. `cases.mjs` reads case ids and `conformance/pending.txt`. Plain Node and git, no token; they never push, and a full clone stays full. |
| `.github/` | CI, Dependabot, auto-merge for low-risk Dependabot groups into `main`, and the contract sync and drift workflows. |

## 6. Tests

**Unit and Postgres tests:** `npm test` runs every `tests/**/*.test.ts`. One file: `npx tsx --test tests/server/accountGate.test.ts`.

The Postgres suites skip without `TEST_DATABASE_URL` (CI requires it). Point it at an empty local database whose user may create databases:

```sh
docker run --rm -d --name test-db -e POSTGRES_PASSWORD=localtest -p 127.0.0.1:5433:5432 postgres:17-alpine
TEST_DATABASE_URL=postgres://postgres:localtest@127.0.0.1:5433/postgres npm test
```

`tests/server/authPostgres.test.ts` migrates that database and leaves its tables, so empty it before each run: `docker exec test-db psql -U postgres -c 'drop schema public cascade; create schema public;'`. The other suites make and drop their own databases.

**CI** (`.github/workflows/ci.yml`): `lint-typecheck-build`, `backend-tests` (with a Postgres container), and `better-auth-gate`, a required check that runs `npm test` when a change touches a package in Better Auth's dependency tree (section 3, rule 13).

**Contract sync** (`.github/workflows/contract-sync.yml`): on a push to `main` that touches `contract/`, `tools/sync/` or the workflow, or when run by hand on `main`, it opens or updates the PR from branch `contract-sync` into `kotlin`. That PR replaces `kotlin`'s `contract/` with `main`'s, byte for byte, writes `contract/UPSTREAM` (the `main` commit), and adds the id of every case new to `kotlin` to `kotlin`'s `conformance/pending.txt`. A case is one file in `contract/conformance/cases/`, and its id is its path there without `.json`. Nothing merges the PR, and a run that finds `kotlin` already in step closes it and deletes the `contract-sync` branch. It is opened with the workflow's own token, so GitHub holds its `CI (kotlin)` runs until the owner selects **Approve workflows to run** on it; the repo setting "Allow GitHub Actions to create and approve pull requests" must be on. The `build` job (`contents: read`) runs the actions and the script; only the `push` job holds the write token, and it runs no action, only git and gh. Before it pushes, git checks that the `build` job's commit has one parent, a `kotlin` commit, holds `main`'s current `contract/`, with an `UPSTREAM` of the full id of a `main` commit that has it and a newline, and changes nothing else but `conformance/pending.txt`. `UPSTREAM` and `pending.txt` must be plain files. It takes the PR text as sent. Before it closes a sync PR, git checks that `kotlin`'s `contract/` matches `main`'s. If its push is ever refused for lacking the `workflows` permission, delete the `contract-sync` branch, which closes the open sync PR, and run the workflow again. **Contract drift** (`.github/workflows/contract-drift.yml`) runs daily and fails while `kotlin`'s `contract/` differs from `main`'s, `UPSTREAM` aside. Both skip while `origin` has no `kotlin` branch.

**Pins (edit both sides together):**

| Test | Holds together |
|---|---|
| `tests/config/unitTests.test.ts` | Test file layout and the `npm test` glob. |
| `tests/config/dependabot.test.ts` | `.github/dependabot.yml`'s `auth` group, `package.json`'s exact versions (`.npmrc` sets `save-exact`), Better Auth's tree in `package-lock.json`, and the versions of `@better-auth/core` and `@better-auth/utils`. |
| `tests/config/workflows.test.ts` | The guards in `.github/workflows/`: each tree step and the steps before it, word for word apart from comments and action versions; `better-auth-gate` (no job-level `if`, the same Postgres step as `backend-tests`); auto-merge's start condition, author and base checks, and write token; the contract sync's and drift's triggers (paths included), concurrency, top-level keys, job heads (permissions, outputs, env) and every step, word for word. |
| `tests/db/authSchema.test.ts`, `migrationsPostgres.test.ts` | `db/migrations/` and the auth options. |
| `tests/repo/contractPin.test.ts` | `contract/CONTRACT.md` and the contract's JSON files (routes, statuses, budgets and their known-browser reserves and caps, the class orders, cookies and each route's cookie outcomes, answer shapes, error codes, cases, messages, the error body, the same-answer groups and R13's fragments, code and token patterns, Better Auth's codes, zod's email pattern), each config case's routes and `routes.json`'s predicates, its effective settings, home verdicts, V13, V24, V26 and V28 against `options.json`, the migrations and `SHA256SUMS`, and `contract/migrations/0001`-`0002` with `db/migrations/`. |
| `tests/server/origin.test.ts` | `server/origin.ts` and `src/http/origin.ts`, case by case. |
| `tests/server/noTokenBodies.test.ts` | `SIGN_IN_REFUSALS` in `server/registrationContract.ts` and those cases in `contract/errors.json`. |
| `tests/server/auth.test.ts` | `rateLimit.customRules` in `server/betterAuth.ts` against `contract/routes.json`'s per-IP limits for get-session (R2) and sign-out (R3); the pre-filter's cases against every POST in `HTTP_AUTH_ROUTES`. |
| `tests/server/signInBudget.test.ts` | `SIGN_IN_BUDGET`, its reserve and cap included, and `REGISTER_BUDGET` against `contract/routes.json`'s budgets and the cap's default in `contract/config/options.json`. |
| `tests/server/knownBrowser.test.ts` | `server/knownBrowser.ts` and `takeRequest` against `contract/vectors/known-browser.json`, its cookies, its re-mints and its counts; the cookie's 30 days and `contract/config/options.json`'s default. |
| `tests/tools/vectors/` | `contract/`'s generated files and a fresh run of `tools/vectors`; the migrations on Postgres and `schema/migrated.json`. |
| `tests/repo/vectors.test.ts` | `contract/vectors/` and the code each file pins: every file is checked there, checked in the test named next to it, or skipped by name until its code lands. A change that brings that code moves its file off the skipped list. |
| `tests/http/reply.test.ts` | `CASES` in `src/http/reply.ts` and `contract/errors.json`'s cases: each one's code, status, message, field and next, and the one 429 without `X-Retry-After`. |
| `tests/config/cases.test.ts`, `schema.test.ts` | `src/config/` and `contract/config/`: every case's verdicts, routes, effective settings and fingerprint; the key table against `options.json`; the budgets, their known-browser reserves included, and the route predicates against `routes.json`; `derive()` against `CONTRACT.md`'s derived values, which the test writes out again. |
| `tests/tools/sync/` | `tools/sync/` on two fixture `contract/` trees (`fixtures/before`, `fixtures/after`) in local git repos: case ids, `pending.txt`, the sync commit, its pack and the drift list. It also runs the contract sync's `run:` scripts from the workflow with bash, against a local origin and a stand-in `gh`, including a push step that refuses a commit the sync wouldn't make. |
| `tests/scripts/ownerScripts.test.ts` | `APP_HOST` and `docs/sign-in.md`'s `BETTER_AUTH_URL` line. |
| Tests that read `docs/sign-in.md` | Its quoted prompts, log lines, answers and SQL (`auth.test.ts`, `noTokenBodies.test.ts`, `ownerScripts*.test.ts`, `registrationPostgres.test.ts`, `migrationsPostgres.test.ts`). |
| `auth.test.ts`, `registrationLog.test.ts`, `liveCheck.test.ts`, `ownerTerminal.test.ts`, `ownerScripts.test.ts` | The exact alert and error texts, which name `docs/sign-in.md` sections. |

## 7. Gotchas

- **`BETTER_AUTH_SECRET` can't be rotated in place.** It encrypts every TOTP secret and backup code, and signs the known-browser cookies. A new one ends every session, makes every known-browser cookie useless, locks out every member (remove and invite them again), and needs `npm run owner:reset` for the owner. To make only the known-browser cookies useless, raise `KNOWN_BROWSER_EPOCH` instead (`docs/sign-in.md`, Recovery). Leave `BETTER_AUTH_SECRETS` unset: Better Auth uses it ahead of `BETTER_AUTH_SECRET`.
- **Migration `0003` makes every existing account the owner** and allows one owner. On a new database its update touches no row; on one at `0002` with two or more accounts, `0003` fails and leaves it at `0002`. A new migration's added columns must be nullable or have a default.
- **`TRUST_PROXY_HOPS` picks the client** (1 on Vercel, 0 elsewhere): the socket address at 0, the Nth `X-Forwarded-For` entry from the right at N, an IPv6 one as its /64 (`server/clientIp.ts`). `server/app.ts` drops any `x-locksmith-client-ip` a request sends and sets it to that client, and Better Auth reads only that header, so its per-IP limits, its sessions and each client's share of a budget count the same client. The sign-in log records `req.ip`, which Express picks with the same number. A wrong number lets a client pick its own address, or makes every client behind a proxy one client. The global budgets don't depend on any IP.
- **Without a valid set of the four settings**, or with a refused `KNOWN_BROWSER_EPOCH`, `/api/auth/*` and `/api/me` answer 503. Any path outside `/api/auth/*`, `/api/me` and `/api/health` is a 404.
- **The scripts don't read `.env`.** Only `server/index.ts` loads it into `process.env`. `db:migrate` and `owner:*` use what the shell exports and ask on a terminal for the rest; with piped input they ask nothing.
- **One owner.** `AUTH_OWNER_EMAIL` must be the owner account's email, or the owner gets "This account is not allowed here.". `owner:create` refuses a second owner.
- **The site name and the sign-in host live only in `server/site.ts`.** `docs/sign-in.md` names the host too; change both together.
