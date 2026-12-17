# TheTemplate

A starter for a website with a secure, invite-only sign-in. Build a new site on it and spend your time on the look and the content: the sign-in is done.

- A public site on `www.example.com`, and an app host on `app.example.com` with the sign-in, a landing page and private pages.
- One owner and invited members. Every account uses a password and a TOTP code (or a backup code).
- Private pages are separate builds that the server sends only to a signed-in account whose role opens them.
- A sign-in log, alert emails to the owner, terminal scripts for the owner and invites, and a live check of production.

Built with React, TypeScript, Vite, Tailwind CSS, Express, Better Auth and Postgres. It deploys to Vercel as one project for both hosts.

**For AI agents and new builders: read [AGENTS.md](AGENTS.md) first.** The operator guide is [docs/sign-in.md](docs/sign-in.md). Running the API alone in a container: [deploy/README.md](deploy/README.md).

## Quick start

Use Node.js 26.

```sh
npm ci
npm run site:configure -- --name "Acme" --domain acme.io
cp .env.example .env
npm run dev
```

`site:configure` sets the site's name and its two hosts (`www.acme.io` and `app.acme.io` here). `npm run dev` serves the site at `http://localhost:5173` and runs the API on `127.0.0.1:3001`; Vite proxies `/api` to it. With the sign-in settings empty, a sign-in attempt says "Sign-in is unavailable.". To sign in locally on two hosts (`site.localhost` and `app.localhost`), or to deploy, follow [AGENTS.md](AGENTS.md), section 2.

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` | The Vite dev server and the API, with reload. `dev:web` and `dev:api` run one each. |
| `npm run build` | Typecheck, then build the server, the private page (`build:private`) and the site (`dist/`). |
| `npm run preview` | Serve the built site on port 4173 with `vercel.json`'s site-wide headers, and its host split on `site.localhost` and `app.localhost`. |
| `npm run start:api` | Run the compiled API (`build/server`). |
| `npm run lint` | Biome. |
| `npm run typecheck` | Every TypeScript project. |
| `npm test` | Unit tests, and the Postgres tests when `TEST_DATABASE_URL` is set. |
| `npm run test:ui` | Playwright UI tests (`UI_GROUP=<group>` for one group). Install the browser once: `npx playwright install chromium`. |
| `npm run site:configure` | Set the site's name and hosts. |
| `npm run db:migrate` | Apply `db/migrations/` to the database. |
| `npm run db:generate` | Print the SQL a schema change needs. |
| `npm run owner:create` | Make the owner account and its TOTP, then check production. |
| `npm run owner:check` | Check that production signs the owner in. |
| `npm run owner:reset` | Set the owner up again, with a new password and TOTP. |
| `npm run owner:sign-out` | End every session of the owner. |
| `npm run owner:invite` | Make, list (`list`) or cancel (`cancel <email>`) member invites. |

## Browsers

Evergreen Chrome, Edge and Firefox, and Safari/iOS 16.4+. That is the build target.
