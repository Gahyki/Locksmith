# AGENTS.md

This repo is a starter for a website with a secure, invite-only sign-in. The sign-in, the gate, the scripts and their tests are done. A new site built on it changes the look, the words and the page content. Keep every security behavior exactly as it is: section 5 lists them.

The operator guide (settings, setup, invites, recovery, limits, the sign-in log) is [docs/sign-in.md](docs/sign-in.md). Read it before you change a setting, a script or anything in `server/`.

Words used below:

- **Public host**: `SITE_HOST` in `server/site.ts`, now `www.example.com`. Public pages only. No sign-in API.
- **App host**: `APP_HOST`, now `app.example.com`. The sign-in at `/sign-in`, the landing at `/`, and the private pages.
- **The gate**: `server/appGate.ts`. Every app-host path outside `/api` and `/sign-in` goes through it.
- **Guard**: a behavior a test checks on purpose. Change the design to fit it, never the test.
- **Pin**: a test that holds two files to each other. Edit both together.

## 1. What the template gives you

- One Vercel project serves both hosts. `vercel.json` splits them by host.
- Invite-only accounts: one owner (made by a terminal script) and members (registered with an invite link from the owner). No public sign-up.
- Every account signs in with a password (12 to 128 characters), then a TOTP code or one of 10 backup codes. 2FA is always on.
- Roles: `owner` and `member`. Each private page names the lowest role that opens it (`server/appPages.ts`).
- The landing at the app host's `/`: the account, its role, a menu of the pages its role opens, and Sign out. It shows in place of the sign-in, in the same page.
- Private pages are their own Vite builds, outside `dist/`. Only the gate serves them, after the account check.
- A sign-in log in Postgres (`authEvent`, 90 days), and alert emails to the owner (sign-ins, wrong codes, new members).
- Terminal scripts: make, reset, check and sign out the owner; make, list and cancel invites; a live check of production.
- CI: lint, typecheck, build, unit and Postgres tests, three UI test groups, a Docker build.

## 2. Start a new site

Do these in order. Each step is done when its check passes.

1. **Copy.** Copy the repo into a new one. Set `name` and the repository URLs in `package.json`.
2. **Install.** Use Node 26 (`engines` asks for it). Run `npm ci`.
3. **Name and hosts.** Run `npm run site:configure -- --name "Acme" --domain acme.io`. That makes the public host `www.acme.io` and the app host `app.acme.io`. `--site-host` and `--app-host` set each host by hand, `--dry-run` shows the changes, `--help` lists the options. It rewrites `server/site.ts`, every host condition and destination in `vercel.json`, and the hosts named in `docs/sign-in.md`, `.env.example`, `README.md`, `deploy/README.md` and this file. Done when `npx tsx --test tests/config/vercelConfig.test.ts tests/src/hosts.test.ts tests/scripts/siteConfigure.test.ts` passes. Don't use `acme.dev`: `siteConfigure.test.ts` uses it as its own target, so it fails when the site already has those hosts.
4. **Restyle.** Follow section 3. Replace the text in `src/ui/PublicHome.tsx`, build the private page in `private/`, and replace `public/favicon.svg`.
5. **Run it locally.**
   - The look, on one host: `cp .env.example .env`, then `npm run dev`. It serves `http://localhost:5173`: the public home at `/`, the sign-in at `/sign-in`. With the sign-in settings empty, the form loads and a sign-in attempt says "Sign-in is unavailable.". Vite proxies `/api` to the API on `127.0.0.1:3001`.
   - A real sign-in, on two hosts (`site.localhost` and `app.localhost`, as `vercel.json` splits production's):
     1. Start a local Postgres: `docker run --rm -d --name site-db -e POSTGRES_PASSWORD=localdev -p 127.0.0.1:5432:5432 postgres:17-alpine`.
     2. In `.env` set `BETTER_AUTH_URL=http://app.localhost:4173`, `BETTER_AUTH_SECRET=` the output of `openssl rand -hex 32`, `DATABASE_URL=postgres://postgres:localdev@127.0.0.1:5432/postgres`, and `AUTH_OWNER_EMAIL=` your email.
     3. `npm run db:migrate`, and paste that `DATABASE_URL` when it asks. The scripts don't read `.env`.
     4. Terminal 1: `npm run dev:api` (it reads `.env`).
     5. Terminal 2: `npm run build:private && npx vite build && npm run preview`. `vite preview` serves port 4173, applies `vercel.json`'s host split, and sends the app host's other paths to the API's gate.
     6. Terminal 3: `npm run owner:create`. Type `http://app.localhost:4173` at the `BETTER_AUTH_URL` prompt, then paste the database URL, your email and the `.env` secret. Use another email than production's owner, so the two authenticator entries get different names. Its live check refuses to send a password over http to `app.localhost`, so it ends with an error, but setup is done.
     7. Open `http://app.localhost:4173/sign-in` and sign in. Done when the landing shows your email and "Owner", and its menu opens `/private`.
     8. Invite: `npm run owner:invite friend@example.com`. Type `http://app.localhost:4173` at its `BETTER_AUTH_URL` prompt too (Enter would give production's), then the database URL and the secret. It prints a `http://app.localhost:4173/sign-in#invite=…` link.
   - The API serves the landing from `dist/index.html`, so run `npx vite build` again after a change in `src/`. `npm run build:private -- --watch` rebuilds the private page on save; the API reads it on each request.
6. **Check.** `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:ui` (section 7). Done when all four pass.
7. **Deploy** (details in [docs/sign-in.md](docs/sign-in.md), **Set up**):
   1. Push the repo. In Vercel, import it as a new project. `vercel.json` sets the install, build and output.
   2. Settings → Domains: add both hosts for Production.
   3. Add a Postgres database (for example Neon from the Vercel Marketplace), for Production. Keep its direct (unpooled) URL.
   4. Environment variables, Production only: `BETTER_AUTH_URL=https://<app host>`, `BETTER_AUTH_SECRET` (`openssl rand -hex 32`, saved in a password manager), `DATABASE_URL` (with `sslmode=verify-full` or `require`), `AUTH_OWNER_EMAIL`. For alerts, all of `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`, `ALERT_TO` (and `SMTP_SECURE` if needed).
   5. `npm run db:migrate`, pasting the direct URL.
   6. Redeploy production. Done when, signed out, `https://<app host>/api/auth/get-session` answers 200, the same path on the public host answers 404, and `https://<app host>/` and `/private` answer a 302 to `/sign-in`.
   7. Vercel Firewall: a rate-limit rule on `/api/auth/sign-in/email`, with no hostname condition. Publish it.
   8. `npm run owner:create`. Press Enter at the `BETTER_AUTH_URL` prompt for `https://<app host>`, and give it exactly Vercel's secret. Done when its live check says "Production signed in with the password and a TOTP code, then signed out again."
   9. `npm run owner:invite someone@example.com`, and send the link yourself.
   10. `npm run owner:check` runs the live check again at any time.

## 3. Change the look

Restyle in this order:

- `src/ui/theme.ts`: every class the UI draws with, in one object. Most of a restyle happens here. Write each Tailwind class out whole, so Tailwind finds it.
- `src/style.css`: the Tailwind import, the base font and the color scheme.
- The view components (below): markup and layout.
- Words: `src/ui/signIn/copy.ts`, `MESSAGES` in `src/ui/signIn/signIn.ts`, `REGISTER_MESSAGES` in `src/ui/signIn/memberRegistration.ts`. The UI specs import these, so they follow.
- `private/style.css`: the private page's own plain CSS. The private build runs no Tailwind and ships only React (a test pins both).
- `public/favicon.svg`. `index.html`'s title comes from `SITE_NAME` (`vite.config.ts`), and each page sets its own (`src/router.ts`).

What each component shows:

| File | Shows |
|---|---|
| `src/App.tsx` | Picks the view by host: the app host shows only the sign-in and the landing; the public host shows public pages; any other host ("single": localhost, previews) shows public pages and `/sign-in` in place. |
| `src/ui/PublicHome.tsx` | The public home: the site's name, a placeholder paragraph, a "Sign in" link to the app host. |
| `src/ui/landing/LandingChrome.tsx` | The header over the sign-in and the landing: the site's name (a link to the public home, plain text while a registration shows), then the landing's menu (`nav` named "Menu"). |
| `src/ui/signIn/SignInScreen.tsx` | The registration while an invite is held, else the sign-in. |
| `src/ui/signIn/SignInDialog.tsx` | The sign-in steps: Email and Password, then Code, then the signed-in panel. It also holds the shared frame (`DialogFrame`), status lines (`StatusLines`), and the step and focus hooks. |
| `src/ui/landing/AccountPanel.tsx` | Signed in: "Signed in", the email, the role, Sign out. On the app host this is the landing. On a "single" host the role shows for members only. |
| `src/ui/signIn/RegisterDialog.tsx` | The invite steps: checking (Try again on failure), password twice, the QR code with the setup key, Copy key and Code, the 10 backup codes with Sign in, or an ended invite with Sign in. |
| `src/ui/signIn/PasswordField.tsx` | A password input with its show button (an eye icon). |
| `src/ui/signIn/QrCode.tsx` | The TOTP QR code as inline SVG. |
| `private/main.tsx` | The example private page: who is signed in, the role, Sign out, a link back to the landing. |

You may freely change markup, layout, element order, classes, icons and copy; add public pages (section 4); and show more of `/api/me`'s answer on the landing.

Keep these behaviors (they are guards; most have a UI test):

- **Field names**: `email`, `password`, `code`, `repeat`. FormData and the refused-field focus read them.
- **Autofill**: sign-in Email `type="text"` `autoComplete="username"` `inputMode="email"` `maxLength={254}`; Password `current-password`; Code `one-time-code` with no `inputMode` or `pattern` (backup codes have letters). Registration: read-only Email `username` (so a password manager saves it with the new password), both passwords `new-password`, Code `one-time-code` `inputMode="numeric"`. Keep each field's `autoCapitalize`, `autoCorrect`, `spellCheck` and `required` as they are.
- **Forms**: each step is a `<form method="post">` with its own `key`, so React never reuses one step's inputs in the next, and a native submit keeps the password out of the URL.
- **Uncontrolled passwords**: password inputs have no `value`; the submit reads them with `new FormData(form)`. React never writes a password into the markup.
- **Show password**: `type="button"`, `aria-pressed`, `aria-controls`, a hidden "Show <label>" name. It hides the password again on submit (before the request), on `pagehide`, and when the page is hidden.
- **Busy buttons**: `aria-disabled={busy}`, never `disabled`, so focus stays. `useStepRunner` sends one request at a time.
- **Live regions**: the status line is `role="status" aria-live="polite"`; the error is `role="alert"` with an `id` that the fields and the button list in `aria-describedby`. The error scrolls into view.
- **Focus**: each new step focuses its first control before paint (`data-first`, `data-account`, `data-sign-out` mark where). A refused field takes focus with its text selected, unless the person moved or typed meanwhile. Focus outside the panel is never taken; the status tells screen readers instead.
- **Panels**: each is a `<section aria-labelledby>` named by its `<h1>` ("Sign in", "Account", "Create account"). The tests find them as regions by these names.
- **The 5 s hold** (app host): the form stays drawn but unseen (`theme.panelHeld`) and `inert` while `/api/me` answers, at most 5 s (`CHECK_WAIT_MS`). After 1 s a status outside the panel says "Checking sign-in…". A password manager's fill keeps the check; typing in the shown form stops it. A later answer with an account still goes on to the landing.
- **Landing in place**: after sign-in, `showLanding` moves the address to `/` (`replaceState`) and sets the title; Sign out moves it to `/sign-in`. Back and Forward keep `/`. A page restored from the back/forward cache checks `/api/me` again (`pageshow`, `useLandingRechecks`).
- **Menu**: only items from `/api/me`, only paths on this host (`signIn.ts` filters them), as plain `<a href>` links, so each opens through the gate.
- **Invite fragment**: `src/main.tsx` takes `#invite=` only on `/sign-in`, keeps the token in memory only (never storage, the URL or the DOM), and takes the fragment out of the address bar on every path, on load and on `hashchange`. The public host's `/sign-in` moves to the app host's with the fragment.
- **Registration**: focus starts on the backup codes, not on Sign in, so a second Enter can't skip them. The codes stay until their Sign in, even if a newer invite link opens meanwhile. That Sign in opens the sign-in with the email filled in. The header's site name is not a link while a registration shows. The title is `Create account — <SITE_NAME>` while it shows.
- **QR code**: drawn in the page as SVG, with no network and no data URL; black on white with its 4-module border, whole pixels per module (`SCALE`), `forced-color-adjust-none`. The setup key shows in groups of 4; Copy key copies it without spaces. The entry hint reads before the QR code.
- **Public pages** call neither `/api/me` nor `/api/auth`, so they look the same signed in or out.
- **The private page** goes to `/sign-in` on a 401 or 403 from `/api/me` and after Sign out, imports nothing from `src/`, and uses only React and plain CSS.
- **CSP**: every script, style, font and image comes from this origin (images may also be `data:`). No inline `<script>`, `<style>` or `on…=` attributes, no CDN, no remote fonts.
- **Sizes**: fields 16px+ text and 44px+ tall, buttons 44px+ each way, the landing's menu links 44px+ tall, show buttons 44x44 inside their field's border, solid focus outlines that survive forced colors, busy buttons GrayText under forced colors.

`src/` ships in `dist/`, which both hosts serve to anyone. Put only `/api/me`'s data on the landing, and put private UI in a gated build (section 4).

## 4. Add a page or a role

**A public page.** Add it to `PUBLIC_PAGES` in `src/router.ts` and its component to `PUBLIC_VIEWS` in `src/App.tsx`. `vercel.json` already serves every public-host path the page.

**Grow the private page.** Everything in `private/` is gated. The gate serves exact paths only (`/private/x` is a 404), so show sub-views with in-page state or a `#hash`. Import `private/session.ts` for `/api/me` and Sign out.

**Change who opens a page.** Set `minimumRole` in `APP_PAGES` (`server/appPages.ts`). The gate, its assets and the menu follow. `tests/server/appPages.test.ts` pins the example page's entry.

**Add another gated page** (its own build, so its code is sent only to its role). For a page at `/reports` (checked in a copy of this repo):

1. `reports/index.html`, `reports/main.tsx`, `reports/style.css`, copied from `private/`. Import `../private/session` for the account.
2. `vite.reports.config.ts`, copied from `vite.private.config.ts`: root `./reports`, `outDir` `./build/reports`, `assetsDir` `reports-assets`.
3. `package.json`: a `build:reports` script, and `npm run build:reports` in `build` before the final `vite build`.
4. `vercel.json`: `functions["api/index.ts"].includeFiles` becomes `{build/private/**,build/reports/**,dist/index.html}`.
5. `server/appGate.ts`: `REPORTS_PATH` and `REPORTS_ASSETS`; `reportsDir` in `GatedBuilds` and `BUILD_DIRS`; in `minimumRoleAt`, map `/reports-assets/*` to `REPORTS_PATH`; in the build check, check `reportsDir` for those paths; a `router.get(REPORTS_PATH, …)` that sends its `index.html`, and an `express.static` for `REPORTS_ASSETS` with the private one's options.
6. `server/app.ts`: `reportsDir` in `AppOptions`, passed to `createAppGate` like `privateDir`.
7. `server/appPages.ts`: `{ path: "/reports", label: "Reports", minimumRole: "owner" }` in `APP_PAGES`.
8. `tsconfig.json` `include`: add `reports`. `biome.json` `files.includes`: add `reports/**` and `vite.reports.config.ts`. (No tsconfig includes the `vite.*.config.ts` files.)
9. Tests: `tests/config/vercelConfig.test.ts` (the `includeFiles` pin), the build fixture in `tests/server/appGate.test.ts` (give it a `reportsDir` with an `index.html`), and a copy of `tests/config/privateBundle.test.ts` for the new build. For UI specs, add `npm run build:reports` to the app-host web server in `playwright.config.ts`.

`vercel.json`'s rewrites need no change: every app-host path outside `/api` already goes to the gate. Done when `npm test` and `npm run build` pass and a member gets a 404 at `/reports`.

**Add a role.** This is security work. TypeScript flags only `ROLE_LABELS`; find every other place by hand:

1. `server/registrationContract.ts`: `AccountRole` and `ROLE_LABELS`.
2. `server/appPages.ts`: the role's place in `RANK` (lowest first; `family` is already there).
3. `server/betterAuth.ts`: the `role` field's type list, and `roleOf`, which refuses any role it doesn't name (so a new role is locked out until you add it there).
4. A new migration in `db/migrations/` that drops and re-adds `user_role_check` with the new role (section 8 on migrations).
5. How an account gets it: registration always writes `member` (`server/registration.ts`). Either extend the invite (`server/inviteStore.ts`, `scripts/inviteCommand.ts`, `server/registration.ts`) or promote a member with SQL.
6. `server/authLog.ts`: alerts go out for every account that isn't `member` (`event.account !== "member"`, twice), and `accountOf` logs a non-owner's accepted password as `member`. Decide what the new role should do.
7. `server/appGate.ts`: `minimumRoleAt` opens the landing for `member` and up, so a role ranked below `member` gets a 404 at `/`.
8. `src/ui/landing/AccountPanel.tsx`: on a "single" host the role shows only for `member`.
9. `scripts/ownerSetup.ts`: `newSecretWarning` counts only members as locked out by a new secret.
10. Tests: `tests/server/appPages.test.ts`, `tests/server/appGate.test.ts` (each page's minimum role), and the role checks in `tests/scripts/ownerScriptsPostgres.test.ts`.

## 5. Security rules

Each rule lives in `server/` or `vercel.json`. Keep each one as it is.

1. **Nothing private in `dist/` or `api/`.** Vercel serves every file in `dist/` and every `api/*.ts` function on every host, before rewrites. Private UI goes in a gated build; a private API goes behind `createRequireAccount` inside `createApp`. `api/` holds only `index.ts` and `health.ts` (a test pins it).
2. **The browser's auth routes are a fixed list** (`HTTP_AUTH_ROUTES` in `server/betterAuth.ts`): sign-in, sign-out, get-session, the two code checks, the three registration steps. Sign-up, 2FA setup and removal, and account changes stay script-only.
3. **The API filters first** (`server/app.ts`): 503 when sign-in isn't configured, 404 for any route or method off the list, 415 for a body whose Content-Type isn't JSON, 400 for malformed JSON, 413 for a JSON body over 10 kB. Better Auth's limiter stores a row for every path it sees, and a cross-site HTML form can't send a JSON body.
4. **2FA is required for everything.** `checkAccount` (`server/accountGate.ts`) needs `twoFactorEnabled` and the session's `twoFactorVerified`, which is set only when a TOTP or backup-code check makes the session. A password-only session opens nothing.
5. **`roleOf` binds roles to the owner's email.** The owner role counts only for `AUTH_OWNER_EMAIL`, and the member role never for it. Any other value is refused. There is one owner (a unique index in `0003`).
6. **The gate's order** (`server/appGate.ts`): GET and HEAD only; `/sign-in` is a 404 (it must never redirect to itself); the account check runs before the page lookup, so every signed-out path is the same 302 and none tells which pages exist; an unknown path or a role too low is a 404; the builds are read only after the check. Every answer gets `no-store`, `noindex` and `PRIVATE_CSP`; the landing gets `SITE_CSP`.
7. **Origin and CSRF checks stay on.** `trustedOrigins` is only `BETTER_AUTH_URL`'s origin; `disableOriginCheck` and `disableCSRFCheck` are false; the registration steps use `formCsrfMiddleware`.
8. **Settings fail closed** (`server/authConfig.ts`): https origin (http only for loopback and `*.localhost`), a secret of 32+ characters that isn't the library's default, a remote database only with verified TLS and the host in the URL. One bad setting keeps sign-in off.
9. **Floods are capped.** Global budgets (`server/signInBudget.ts`): sign-in 20 a minute and 40 an hour; registration 10 and 30. Per IP: Better Auth's defaults, and 5 a minute per registration step. The sign-in budget keeps a flood from running enough password checks to use up the CPU allowance.
10. **The invite link is the credential.** A 32-character token stored as its SHA-256, only in the link's `#` fragment (never sent to a server, a log or a Referer), 7 days, one use, 5 wrong codes end it, the last step in one transaction. Registration never makes a session and always makes a member.
11. **Sessions** last 24 hours with no refresh; "trust this device" is refused; cookies are Secure on https. TOTP secrets and backup codes are encrypted with `BETTER_AUTH_SECRET`.
12. **`vercel.json`'s host rules are exact** (`{ "eq": host }`). The sign-in API and `/api/me` exist only on the app host. The public host's `/sign-in` is a 307, not a 308, which a browser may keep. There is one CSP header, same-origin only, with no `'unsafe-inline'`; the app host also gets `X-Robots-Tag: noindex`.
13. **The log keeps no secrets.** `server/authLog.ts` never stores a body: no password, code, invite, setup key or backup code.
14. **The scripts protect what they handle.** Hidden prompts; the live check refuses `NODE_TLS_REJECT_UNAUTHORIZED=0` and http to any host but loopback, and sends nothing until you type the host.
15. **Secrets stay server-side.** `.env` is ignored by git and Docker. Vite hands `VITE_` variables to the page's code, which ships in the public `dist/`, so no setting gets that prefix.

## 6. Map of the code

| Path | What it is |
|---|---|
| `server/site.ts` | `SITE_NAME`, `SITE_HOST`, `APP_HOST`: the one place for the name and hosts. No imports. |
| `server/app.ts` | `createApp()`: headers, the auth pre-filter, Better Auth, `/api/me`, `/api/health`, the gate, errors. |
| `server/appGate.ts` | The gate; `PRIVATE_CSP`, `SITE_CSP`, `BUILD_DIRS`, `PRIVATE_PATH`, `PRIVATE_ASSETS`. |
| `server/appPages.ts` | `APP_PAGES` (path, label, lowest role), role ranks, the menu per role. |
| `server/accountGate.ts` | `checkAccount`, shared by `/api/me` and the gate; `/api/me`'s refusals. |
| `server/betterAuth.ts` | Better Auth options, the route list, `roleOf`, the `twoFactorVerified` marker, the log table's schema. |
| `server/authConfig.ts` | Reads and checks the four sign-in settings. |
| `server/registration.ts` | The three invite registration endpoints (a Better Auth plugin). |
| `server/registrationContract.ts` | What the server, scripts and page share: `SIGN_IN_PATH`, roles, password and invite rules, error codes, `inviteLink`, `TOTP_ISSUER`. Imports only `site.ts`. |
| `server/inviteStore.ts` | Invites in Better Auth's `verification` table: make, read, list, cancel. |
| `server/signInBudget.ts` | The global per-minute and per-hour budgets. |
| `server/authLog.ts` | The sign-in log and the owner's alerts. |
| `server/mailer.ts` | SMTP settings and `sendOwnerAlert`. |
| `server/totpSecret.ts` | Decrypts a stored TOTP secret, to tell a wrong `BETTER_AUTH_SECRET`. |
| `server/index.ts` | The long-running API (`dev:api`, `start:api`, Docker). Loads `.env`. Binds `127.0.0.1` unless `HOST` is set. |
| `api/index.ts`, `api/health.ts` | The Vercel functions: both `export default createApp()`. |
| `db/migrations/` | The schema, applied in name order by `npm run db:migrate`. |
| `src/main.tsx` | Boot: the other-host redirect, the invite fragment, the canonical path, the landing's hold. |
| `src/router.ts` | Routes, titles, `PUBLIC_PAGES`, which host serves which path. |
| `src/hosts.ts` | `HOST_PAIRS` (production's, then `site.localhost`/`app.localhost`), `hostRole`, `vercel.json` source matching. |
| `src/App.tsx` | Picks the view by host and route. |
| `src/ui/theme.ts` | Every class string. |
| `src/ui/PublicHome.tsx` | The public home stub. |
| `src/ui/landing/` | The landing's state (`landing.ts`), the header (`LandingChrome.tsx`), the signed-in panel (`AccountPanel.tsx`). |
| `src/ui/signIn/` | The sign-in and registration: flows (`signIn.ts`, `memberRegistration.ts`, `requests.ts`), the in-memory invite (`inviteToken.ts`), views (`*.tsx`), words (`copy.ts`), the QR path (`qrPath.ts`). |
| `private/` | The example private page (`index.html`, `main.tsx`, `session.ts`, `style.css`). |
| `index.html`, `public/` | The SPA's page and its static files (served on both hosts). |
| `vite.config.ts` | The SPA build, the dev proxy, and `vite preview`'s copy of `vercel.json`'s host split and headers. |
| `vite.private.config.ts` | The private build into `build/private`. |
| `vercel.json` | Install, build, host rules, headers, and the files bundled into `api/index.ts`. |
| `scripts/site-configure.ts` | `npm run site:configure`. |
| `scripts/create-owner.ts`, `reset-owner.ts`, `check-owner.ts`, `sign-out-owner.ts`, `invite.ts` | The `owner:*` entry points. |
| `scripts/ownerSetup.ts`, `ownerScript.ts`, `inviteCommand.ts`, `liveCheck.ts`, `terminalQr.ts` | What the owner scripts do: setup, prompts, invites, the live check, the terminal QR code. |
| `scripts/db-migrate.ts`, `db-generate-migration.ts` | `npm run db:migrate` and `npm run db:generate`. |
| `tests/` | Unit and Postgres tests, one folder per source folder, plus `tests/config/` (pins). |
| `ui-tests/` | Playwright specs, one folder per group; `helpers.ts` (shared guards), `fixtures.ts`, `app-host/server.ts` (a test-only API). |
| `Dockerfile`, `compose.yaml` | The API alone in a container (see `deploy/README.md`). |
| `.github/` | CI, Dependabot, and auto-merge for low-risk Dependabot groups. |

## 7. Tests

**Unit and Postgres tests:** `npm test` runs every `tests/**/*.test.ts`. One file: `npx tsx --test tests/server/appGate.test.ts`.

The Postgres suites skip without `TEST_DATABASE_URL` (CI requires it). Point it at an empty local database whose user may create databases:

```sh
docker run --rm -d --name test-db -e POSTGRES_PASSWORD=localtest -p 127.0.0.1:5433:5432 postgres:17-alpine
TEST_DATABASE_URL=postgres://postgres:localtest@127.0.0.1:5433/postgres npm test
```

`tests/server/authPostgres.test.ts` migrates that database and leaves its tables, so empty it before each run: `docker exec test-db psql -U postgres -c 'drop schema public cascade; create schema public;'`. The other suites make and drop their own databases.

**UI tests:** install the browser once with `npx playwright install chromium`. `npm run test:ui` runs every group; `UI_GROUP=sign-in npm run test:ui` runs one, as CI does. The specs assume the dev API on 3001 (`npm run dev:api`, which reads `.env`) has no sign-in settings, as in CI. Outside CI, Playwright reuses a dev API or dev server already running on its port, so stop the ones from section 2 first.

| Group | Runs against |
|---|---|
| `sign-in` | The dev server on `127.0.0.1:4174`, with `/api` stubbed per test (the dev API on 3001 answers the rest). |
| `app-host` | `vite preview` on `site.localhost`/`app.localhost:4176`, and `ui-tests/app-host/server.ts` on 3002: the real `createApp` and gate over an in-memory database. |
| `production` | `vite build` and `vite preview` on 4175, with `vercel.json`'s site-wide headers. |

A new group is a new folder under `ui-tests/` plus its name in `ci.yml`'s matrix (`tests/config/uiGroups.test.ts` checks both).

**CI** (`.github/workflows/ci.yml`): `lint-typecheck-build`, `backend-tests` (with a Postgres container), one `ui-tests (<group>)` job per group plus the `ui-tests` check, and `docker`.

**Pins (edit both sides together):**

| Test | Holds together |
|---|---|
| `tests/config/vercelConfig.test.ts` | `vercel.json` with `server/site.ts`'s hosts, `src/router.ts`'s routes, `SITE_CSP`, `BUILD_DIRS` (`includeFiles`, `outputDirectory`), the build scripts, and `api/`. |
| `tests/config/bundle.test.ts` | README's "Safari/iOS 16.4+" with Vite's build target; vendor chunks. |
| `tests/config/privateBundle.test.ts` | The private build's files and libraries; no private file in `dist/`. |
| `tests/config/uiGroups.test.ts` | `ui-tests/` folders, `playwright.config.ts`, and the CI matrix. |
| `tests/config/unitTests.test.ts` | Test file layout and the `npm test` glob. |
| `tests/config/dependabot.test.ts` | `.github/dependabot.yml`'s `auth` group, `package.json`, and `@better-auth/utils`'s version. |
| `tests/src/hosts.test.ts` | `HOST_PAIRS[0]` and `server/site.ts`. |
| `tests/server/appPages.test.ts` | The example page's entry in `APP_PAGES`. |
| `tests/db/authSchema.test.ts`, `migrationsPostgres.test.ts` | `db/migrations/` and the auth options. |
| `tests/scripts/siteConfigure.test.ts` | `TEXT_FILES` (each must exist) and `docs/sign-in.md`'s `BETTER_AUTH_URL` line. |
| Tests that read `docs/sign-in.md` | Its quoted prompts, log lines and SQL (`auth.test.ts`, `ownerScripts*.test.ts`, `registrationPostgres.test.ts`, `migrationsPostgres.test.ts`). |
| `auth.test.ts`, `registrationLog.test.ts`, `liveCheck.test.ts`, `ownerTerminal.test.ts`, `ownerScripts.test.ts` | The exact alert and error texts, which name `docs/sign-in.md` sections. |

**After a restyle**, expect to update UI specs that find things by name or measure layout: the region names ("Sign in", "Account", "Create account"), the banner's site-name link, the "Menu" navigation, field labels (Email, Password, Repeat password, Code), button names, the private page's heading and "Back to your account" link, the fit-the-screen and in-view checks at phone and zoomed sizes, the show button's place over its field, and the steps marked "Design pin". Update a selector or a size to the new design; keep what the test asserts.

**Never weaken** the guards listed at the top of `ui-tests/helpers.ts` (touch sizes, forced-colors outlines, the QR checks, the hold's fill, focus and "Checking sign-in…"), nor the specs that check security: `app-host/signIn.spec.ts` (signed out, nothing private is sent), `app-host/cache.spec.ts` (nothing kept after Sign out), `app-host/hosts.spec.ts` (the host split), `app-host/private.spec.ts` (refusals), `production/prod.spec.ts` and `registerCsp.spec.ts` (no inline code, the deployed CSP), and the sign-in specs on the password never in the markup or storage, the invite only in POST bodies, and the public home sending nothing to the API.

## 8. Gotchas

- **Vercel's order.** As `tests/config/vercelConfig.test.ts` models it: `routes`, then `redirects`, then `headers`, then the filesystem (`dist/` and `api/*.ts`), then the first matching rewrite. The one `routes` entry sends the app host's `/` and `/index.html` to the gate before the filesystem could serve `dist/index.html` without it. An answer from `routes` skips `vercel.json`'s headers, so the gate sets `SITE_CSP` on the landing itself.
- **`includeFiles`.** `api/index.ts` ships only the files `includeFiles` names: `build/private/**` and `dist/index.html`. A gated build left out of it answers 503 "… isn't built." in production, though it works locally.
- **`SITE_CSP` equals `vercel.json`'s CSP**, byte for byte (a pin). Change both together. `PRIVATE_CSP` is separate and stricter.
- **`BETTER_AUTH_SECRET` can't be rotated in place.** It encrypts every TOTP secret and backup code. A new one ends every session, locks out every member (remove and invite them again), and needs `npm run owner:reset` for the owner. Leave `BETTER_AUTH_SECRETS` unset: Better Auth uses it ahead of `BETTER_AUTH_SECRET`.
- **Migration `0003` makes every existing account the owner** and allows one owner. On a new database its update touches no row; on one at `0002` with two or more accounts, `0003` fails and leaves it at `0002`. A new migration's added columns must be nullable or have a default.
- **`X-Forwarded-For` is trusted as sent.** Better Auth's per-IP limits read it, and use it only when it holds one address (else those clients share one count). Run the API only behind a proxy that sets the header to the client's one address. `server/app.ts` assumes Vercel puts exactly one proxy in front. `TRUST_PROXY_HOPS` decides only the IP the sign-in log records (1 on Vercel, 0 elsewhere). The global budgets don't depend on any IP.
- **The Docker image is API-only.** It has no `dist/` and no `build/private`, so after sign-in the gate answers 503 "The app isn't built." and "The private page isn't built.". Without a valid set of the four settings, every GET outside `/api` but `/sign-in` (a 404) is 503 "Sign-in is unavailable.". See `deploy/README.md`.
- **The scripts don't read `.env`.** Only `server/index.ts` loads it into `process.env` (Vite reads it only for `VITE_` variables). `db:migrate` and `owner:*` use what the shell exports and ask on a terminal for the rest; with piped input they ask nothing.
- **One owner.** `AUTH_OWNER_EMAIL` must be the owner account's email, or the owner gets "This account is not allowed here.". `owner:create` refuses a second owner.
- **Exact paths.** The gate matches `APP_PAGES` paths exactly: `/private/` and `/private/x` are 404s.
- **Previews** (`*.vercel.app`) are "single" hosts with no sign-in API: a sign-in there says "Sign-in is unavailable.".
- **Vercel applies a changed setting only to new deployments.** Redeploy after each change.
- **The site name and hosts live only in `server/site.ts`.** Change them with `npm run site:configure`, which keeps `vercel.json` in step. `index.html`'s title is filled from `SITE_NAME` at build time.
