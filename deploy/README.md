# Deployment

The site and the API deploy together on Vercel, as one project for both hosts. The API can also run alone in a Node.js 26 container (below). The full operator steps, with what each check means, are in [docs/sign-in.md](../docs/sign-in.md), **Set up**.

## Vercel

`vercel.json` sets the install (`npm ci --include=dev`), the build (`npm run build`) and the output (`dist/`). `api/index.ts` and `api/health.ts` are the functions. `api/index.ts` also carries the private page's build and the landing's `dist/index.html` (`includeFiles`).

1. **Project:** import the repo as a new Vercel project.
2. **Domains:** in Settings → Domains, add `www.example.com` and `app.example.com` for Production, and the DNS records Vercel shows. Wait for Valid Configuration. `vercel.json`'s host rules name exactly these two hosts.
3. **Database:** add a Postgres database (for example Neon from the Vercel Marketplace), for Production only. Keep its direct (unpooled) URL for the scripts.
4. **Settings (Environment Variables, Production only):**

   | Variable | Value |
   |---|---|
   | `BETTER_AUTH_URL` | `https://app.example.com` |
   | `BETTER_AUTH_SECRET` | `openssl rand -hex 32`; keep a copy in your password manager |
   | `DATABASE_URL` | the pooled URL, with `sslmode=verify-full` (or `require`) |
   | `AUTH_OWNER_EMAIL` | the owner's email |
   | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`, `ALERT_TO` | for alert emails; all six, or alerts stay off |
   | `SMTP_SECURE` | optional: `true` for TLS from the start (port 465 does it by itself) |

   Previews get none of these. They have no sign-in API, so a sign-in there says "Sign-in is unavailable.".
5. **Tables:** on your computer, run `npm run db:migrate` and paste the direct URL when it asks.
6. **Deploy:** redeploy production, since Vercel applies settings only to new deployments. Then, signed out:
   - `https://app.example.com/api/auth/get-session` answers 200;
   - `https://www.example.com/api/auth/get-session` answers 404;
   - `https://app.example.com/` and `https://app.example.com/private` answer a 302 to `/sign-in`.
7. **Rate limit:** in the Firewall, add a rate-limit rule on `/api/auth/sign-in/email` with no hostname condition, and publish it.
8. **Owner:** run `npm run owner:create`. Press Enter at the `BETTER_AUTH_URL` prompt, and give it exactly Vercel's `BETTER_AUTH_SECRET`. It sets up TOTP, prints 10 backup codes once, and then signs in to production to check the setup.
9. **Members:** run `npm run owner:invite someone@example.com` and send the link yourself.

The scripts don't read `.env`. They use the values your shell exports and ask for the rest.

## The API in a container

The image holds the API alone: no `dist/` and no `build/private`. After sign-in, its gate answers 503 "The app isn't built." at `/` and "The private page isn't built." at `/private`. Without a valid set of the four sign-in settings, every GET outside `/api` but `/sign-in` (a 404) answers 503 "Sign-in is unavailable.". `/api/health` answers 200 either way.

### Local container

1. Copy `.env.example` to `.env`, and fill in the settings you need.
2. Start the API with `docker compose up --build`.
3. Check it with `curl http://127.0.0.1:3001/api/health`.

`compose.yaml` publishes port 3001 on `127.0.0.1` only. `npm run dev:web` (Vite alone) then proxies `/api` to it. `npm run dev` would try to start a second API on the same port.

### Production container

```sh
docker build -t site-api .
docker run --env-file .env.production \
  -e PORT=3001 \
  -p 127.0.0.1:3001:3001 \
  site-api
```

Keep `.env.production` out of the image and out of git. The image listens on `PORT`, sets `HOST=0.0.0.0` so the container network can reach it, runs as the non-root `node` user, and checks `/api/health` as its Docker health check. Don't set `HOST` in the env file: it would override the image's, and a loopback value makes the published port unreachable while the health check still passes.

The published port decides who can reach the API. The container speaks plain HTTP, so put a TLS-terminating reverse proxy in front of it. The command above publishes on `127.0.0.1` only, for a proxy on the same machine. For a proxy on another machine, publish on a private interface (`-p <private-ip>:3001:3001`), never a bare `-p 3001:3001`, which listens on every interface.

Set `TRUST_PROXY_HOPS` to the number of proxies in front of the container (1 for one), so the sign-in log records the client's IP. Better Auth's per-IP limits read `X-Forwarded-For` directly, so the proxy must set that header itself. Sign-in and registration limits live in Postgres, so containers on one database share them.

The page calls `/api` on its own origin only: its CSP (`vercel.json`) allows `connect-src 'self'`, the API sends no CORS headers, and sign-in accepts requests only from `BETTER_AUTH_URL`'s origin.
