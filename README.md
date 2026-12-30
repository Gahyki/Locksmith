# TheTemplate

The server side of an invite-only sign-in with required TOTP: an Express API over Better Auth and Postgres, the owner's terminal scripts, and their tests. There is no frontend here. A site brings its own pages and calls this API.

- One owner and invited members. Every account uses a password and a TOTP code (or a backup code).
- `/api/auth/*` for sign-in, sign-out, the code checks and invite registration; `/api/me` for the signed-in account and its role.
- A sign-in log, alert emails to the owner, terminal scripts for the owner and invites, and a live check of production.

**For AI agents and new builders: read [AGENTS.md](AGENTS.md) first.** The operator guide is [docs/sign-in.md](docs/sign-in.md).

## Quick start

Use Node.js 26.

```sh
npm ci
cp .env.example .env
npm run dev:api
```

The API listens on `127.0.0.1:3001`. With the sign-in settings empty, `/api/auth/*` answers 503 "Sign-in is not configured.". To sign in locally, follow [AGENTS.md](AGENTS.md), section 2.

## Scripts

| Script | What it does |
|---|---|
| `npm run dev:api` | The API, with reload. It reads `.env`. |
| `npm run build` | Typecheck, then build the server into `build/server`. |
| `npm run start:api` | Run the compiled API (`build/server`). |
| `npm run lint` | Biome. |
| `npm run typecheck` | Every TypeScript project. |
| `npm test` | Unit tests, and the Postgres tests when `TEST_DATABASE_URL` is set. |
| `npm run db:migrate` | Apply `db/migrations/` to the database. |
| `npm run db:generate` | Print the SQL a schema change needs. |
| `npm run owner:create` | Make the owner account and its TOTP, then check production. |
| `npm run owner:check` | Check that production signs the owner in. |
| `npm run owner:reset` | Set the owner up again, with a new password and TOTP. |
| `npm run owner:sign-out` | End every session of the owner. |
| `npm run owner:invite` | Make, list (`list`) or cancel (`cancel <email>`) member invites. |
