# Sign-in: the operator guide

The site has one owner account and member accounts. The owner makes members by sending invites. There is no public sign-up.

Everyone signs in at `https://app.example.com/sign-in`, the sign-in host: a password, then a TOTP code or a backup code. The site's own pages call this API. Better Auth runs inside the Express API under `/api/auth/*`. Its data lives in Postgres.

## Settings

The API reads these from its environment: Vercel's settings in production, `.env` when `server/index.ts` runs it (`dev:api`, `start:api`). The scripts (`db:migrate`, `owner:*`) don't read `.env`: they use the values your shell exports, and ask for the rest (see **Set up**). Keep all of them server-side.

| Variable | What it is |
|---|---|
| `BETTER_AUTH_URL` | The sign-in host's origin, with no path: `https://app.example.com`. It must be https. Only `localhost`, `127.0.0.1`, `[::1]` and `*.localhost` may use http. Sign-in accepts requests only from pages on this origin. |
| `BETTER_AUTH_SECRET` | 32 or more random characters (`openssl rand -hex 32`). It encrypts the TOTP secrets and backup codes, and the pending setup of each invite. |
| `DATABASE_URL` | The Postgres URL. A remote one must set `sslmode=verify-full` (or `require`). Give the host and port in the URL itself, not as query parameters. |
| `AUTH_OWNER_EMAIL` | The owner's email. Only the account with this email and the owner role can sign in as the owner. |
| `DATABASE_URL_UNPOOLED` | Scripts only: the direct (unpooled) URL. They fall back to `DATABASE_URL`. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`, `ALERT_TO` | The owner's alert emails. Alerts are off unless all six are set. `ALERT_TO` is the owner's private address. |
| `SMTP_SECURE` | `true` connects over TLS from the start. Port 465 does too. Otherwise the mailer uses STARTTLS. |
| `TRUST_PROXY_HOPS` | How many proxies in front of the API add to `X-Forwarded-For`. It picks each client's address: with 0, the connection's; with N, the Nth `X-Forwarded-For` entry from the right. Unset means 1 on Vercel and 0 elsewhere. |
| `KNOWN_BROWSER_EPOCH` | Optional: a whole number from 1 to 999999999, in digits only, with no leading zero or spaces. Unset or empty means 1. Raising it makes every known-browser cookie useless (**Recovery**). Any other value keeps sign-in off. |
| `PORT` / `API_PORT`, `HOST` | Where `server/index.ts` listens: `PORT`, else `API_PORT`, else 3001. `HOST` defaults to `127.0.0.1`, also when it is empty. |

The four sign-in settings work as a set. With all four unset, sign-in is off. With any of them set but one missing or wrong, sign-in stays off too, and the API logs "Sign-in is not configured." with the reason. A wrong `KNOWN_BROWSER_EPOCH` does the same.

## Set up

This repo is only the API. It has no sign-in page and no deploy files. A site serves its own page at `/sign-in`, and runs this API on the sign-in host under `/api`. Steps 1 to 6 use a Vercel deploy as the example; this repo has no Vercel files of its own for now. Where this guide quotes the sign-in form or the invite panel, it quotes the page this repo used to ship. A site's page may word those messages its own way. What the API itself says is in the `error` or `message` of its JSON answers.

Do these in order. `owner:create` ends by signing in to the live site, so the site must already run with the four settings and the tables.

The owner scripts (`owner:create`, `owner:reset`, `owner:check`, `owner:sign-out`, `owner:invite`) ask in the terminal for each setting your shell doesn't export (`db:migrate` asks only for the database URL):

- `BETTER_AUTH_URL`: press Enter for `https://app.example.com`. That is the sign-in host.
- The direct (unpooled) database URL, hidden. It serves as both `DATABASE_URL_UNPOOLED` and `DATABASE_URL`.
- The owner's email. `owner:create` asks for it. The other scripts read it from the database (the one account with the owner role) and show it as `Owner: you@example.com`.
- `BETTER_AUTH_SECRET`, hidden. `owner:reset` asks about it its own way, first (**Recovery**, step 3).

A value your shell exports is used without asking. An exported `AUTH_OWNER_EMAIL` is still checked against the database. The scripts check exported values before they ask anything, and check each answer as you give it. A wrong one stops the script. Hidden answers don't show on screen. With piped input, the scripts ask for no settings, so a missing one is an error.

1. **Database:** add a Postgres database, for example Neon from the Vercel Marketplace. Connect it to Production only. Keep the direct (unpooled) URL in your password manager. `db:migrate` and the owner scripts ask for it.
2. **Secret:** make one with `openssl rand -hex 32`. Save it in your password manager. Add it to Vercel as `BETTER_AUTH_SECRET`, for Production only. `owner:create` needs exactly this value. If you lose your copy, sign-in keeps working, and `owner:reset` can make a new one (**Recovery**).
3. **Hosts and settings (Vercel, Production only):** in Settings → Domains, add `app.example.com` for Production, and the DNS records Vercel shows. Wait for Valid Configuration. Then set `BETTER_AUTH_URL` to `https://app.example.com`, `AUTH_OWNER_EMAIL`, and `DATABASE_URL` with `sslmode=verify-full` (or `require`). Add the six mailer settings if you want alerts.
4. **Tables:** run `npm run db:migrate` and paste the direct URL. It applies each file in `db/migrations/` once, in name order, each in its own transaction. Run it on the new, empty database before the first deploy, or redeploy after it: an instance that saw the tables missing keeps failing until it restarts. Run it again before you deploy a release that adds a migration. If an owner script says your email is a member account made by an owner script, the account is named Owner but has the member role (an account written without a role gets `member`). Make it the owner with `update "user" set "role" = 'owner' where "email" = lower('you@example.com') and "name" = 'Owner';`.
5. **Rate limit:** in the Vercel project's Firewall, add a rate-limit rule on `/api/auth/sign-in/email`, with no hostname condition. Pick the limit, then Review Changes and Publish: an unpublished rule does nothing. The registration routes rely on the API's own limits (**Limits to know**).
6. **Deploy:** redeploy production. Vercel applies changed settings only to new deployments. Then check, as a signed-out client:
   - `GET https://app.example.com/api/auth/get-session` answers 200 (`null`). That shows the settings were read. A 503 means production runs without a valid set of the four, or with a `KNOWN_BROWSER_EPOCH` it refused (**Settings**).
   - `GET https://app.example.com/api/me` answers 401.
7. **Owner and TOTP:** run `npm run owner:create`. Press Enter at the `BETTER_AUTH_URL` prompt, and give it `AUTH_OWNER_EMAIL` and exactly the production secret. Use a long random password from your password manager. The script:
   - creates the account;
   - shows a QR code and the setup key for your authenticator app (the QR code only when the output is a terminal; piped output gets the key and its `otpauth://` URI);
   - checks a code from the app (3 tries; it uses this computer's clock, so keep it within about 30 s of the phone's);
   - signs the owner out of every session;
   - prints 10 backup codes, once.

   The authenticator entry is named after `SITE_NAME` (`server/site.ts`) and your email, the same on every run. Only the newest works, so before you scan, delete any entry from an earlier `owner:create` or `owner:reset` against this database. Use a different email for a local or test owner, or its entry gets the same name as production's.

   Until TOTP is on, sign-in refuses the password with "This account needs an authenticator app. Ask the site owner to set one up." and keeps no session.

   Then the script checks that production can use the setup. It names the site and asks you to type its host (`app.example.com`). Anything else sends nothing. It also sends nothing when `NODE_TLS_REJECT_UNAUTHORIZED=0` is set, or over http to any host but `localhost`, `127.0.0.1` or `[::1]` (such as `http://app.localhost:3001`). It signs in as the browser does, reads `/api/me`, signs out, and makes sure the session is gone. The code it sends uses production's clock (the Date header), so this computer's clock may be up to 2 minutes off. The sign-in sends an "Owner sign-in" alert and uses one of the hour's 40 sign-ins. A refused code counts as a wrong code. If the check fails, the script says what is wrong and exits with an error. Setup itself is done, so keep the backup codes and the new authenticator entry. If it says the databases differ and this terminal's is the wrong one, delete them instead.
8. **Check:** `npm run owner:check` runs the same live check again. It reads the TOTP secret with the `BETTER_AUTH_SECRET` you give it, and says so if that secret can't read it, before it asks the password. It checks the password against the database before it sends anything. Then sign in once at `https://app.example.com/sign-in` with a TOTP code (each backup code works once).

If the form refuses:

- "Sign-in is unavailable.": run `npm run owner:check`, which says what is wrong, or read Vercel's runtime logs. "Sign-in failed to start." or "Unhandled API error." there means a start-up or database problem, not a wrong password. "Sign-in: BETTER_AUTH_SECRET can't read the owner's TOTP secret" at the code step means Vercel's secret isn't the one setup used: put that one in Vercel and redeploy, or follow **Recovery**. Putting it in Vercel locks out members who registered with Vercel's value (**Members**). `Invalid origin:` means the page's origin isn't `BETTER_AUTH_URL`: open `/sign-in` on the sign-in host.
- "This account is not allowed here." after a correct password: the account's email isn't Vercel's `AUTH_OWNER_EMAIL`. Fix Vercel's and redeploy, or change the owner account's email with `update "user" set "email" = lower('you@example.com') where "role" = 'owner';`.
- "Wrong code.": a typo, or an entry from an earlier `owner:create` or `owner:reset` run (step 7). Retype. If it still fails, try the other entry, and once one works, delete the other.
- "This account needs an authenticator app. Ask the site owner to set one up." right after the password: `owner:create` or `owner:reset` stopped before it accepted a code, so the account has no TOTP. Run `npm run owner:create`.

## Members

Members are people you invite. They sign in at `https://app.example.com/sign-in` like the owner, and `/api/me` gives their role as `member`. The database allows only `owner` and `member`. Only the server sets a role: the owner scripts make the one owner, and registration makes members. The browser has no owner-only routes.

These scripts ask for the settings as in **Set up**. The owner account must exist.

- **Invite someone:** `npm run owner:invite someone@example.com`. It prints a link to `/sign-in` on `BETTER_AUTH_URL`, such as `https://app.example.com/sign-in#invite=…`. It works once, for 7 days. Send it yourself, over a channel you trust: anyone with the link can register as that email, and nothing checks that they own it. The invite is in the part after `#`, which the browser never sends to a server. A new invite for the same email replaces the old one. The script refuses the owner's email and any email that already has an account.
- **See open invites:** `npm run owner:invite list`. Each line shows the email, when the invite was made and when it ends, whether setup has started, and the wrong codes so far (of 5).
- **Cancel an invite:** `npm run owner:invite cancel someone@example.com`. The link stops working at once. If the invitee is using it at that moment, the script may ask you to run it again.

**What the invitee sees.** The link opens a "Create account" panel at `/sign-in`, and the invite leaves the address bar. The panel shows the invited email, which they can't change, and asks for a password twice (12 to 128 characters). Continue shows a QR code and the setup key, with a "Copy key" button, and asks for a code from the app. The entry is named after `SITE_NAME` and their email. "Create account" makes the account and shows 10 backup codes, once. Its "Sign in" button opens the sign-in with the email filled in.

- Nothing they can use exists until the code is accepted. If they stop before that, the link keeps working until it ends. Each Continue makes a new key, so an app entry from an earlier try stops working.
- 5 wrong codes end the invite. Send a new one.
- A reload drops the invite and shows the sign-in. Opening the link again starts over.
- An invite that expired, was used, cancelled or replaced, or ended after wrong codes shows a short message and a Sign in button. So does a damaged link, which sends nothing.

**When an invitee reports a problem:**

- "Registration failed.": the last step's database write failed and was undone, so trying again can work. With `invalid tag` next to "Registration failed." in the runtime logs, the secret changed after they started, and only opening the link again works.
- "This invite link is damaged.": part of the link was lost or changed, often by line wrapping. Send it again on its own line, or make a new invite.
- "Your last try may have created your account.": "Create account" got no answer, and the next try found the invite used up. If they can sign in, the first try made the account, but they never saw its backup codes: remove the member and invite them again.
- "Registration is unavailable.": read the runtime logs. "Sign-in failed to start." or "Unhandled API error." means a database or start-up problem. `Invalid origin:` means the link's origin isn't production's: make the invite again with production's `BETTER_AUTH_URL`. "Sign-in is not configured." means production is missing a setting (Set up, step 6).
- "Too many tries.": the registration limits (**Limits to know**).

**Remove a member.** Run `delete from "user" where "email" = lower('someone@example.com') and "role" = 'member';`. It should delete one row (`DELETE 1` in psql). Zero means no member has that email. Postgres deletes their sessions, password and two-factor row with it, so they are signed out at once. Their known-browser cookies (**Limits to know**) don't end with it: they need no account, so each stays valid until it expires, up to 30 days, and counts for that email again if you invite it again. They let no one in, but each still spends its browser's 10 tries an hour, and all of them together up to 20 of the 40 every known browser shares. With another account's browsers taking the other 20, they can use up the 40 every hour and leave your own browsers on the shared budget. Raising `KNOWN_BROWSER_EPOCH` (**Recovery**) cuts them off. The sign-in log keeps their rows. To sign a member out but keep the account, run `delete from "session" where "userId" in (select "id" from "user" where "email" = lower('someone@example.com') and "role" = 'member');`. A sign-in still waiting for its code can then finish for up to 10 minutes.

**Recovery for a member.** A member who lost their device, authenticator or backup codes, or whose password leaked, has no reset. Remove the account, then send a new invite. A "New member registered" email for an invite you didn't send means someone else had the link: remove that account.

**Members and the secret.** A member's TOTP secret and backup codes work only with the `BETTER_AUTH_SECRET` production had when they registered. If it changes, their code step answers "Sign-in is unavailable.", and the runtime logs say "Sign-in: BETTER_AUTH_SECRET can't read this member's TOTP secret". Remove the member and invite them again. `owner:check` signs in only the owner, so it passes while members are locked out.

## What the browser can call

On the sign-in host:

- `POST sign-in/email`, `POST sign-out`, `GET get-session`, `POST two-factor/verify-totp`, `POST two-factor/verify-backup-code`;
- the three registration steps, `POST register/check`, `POST register/start` and `POST register/finish`;
- `GET /api/me`, which answers 200 with the email and the role only after both sign-in steps.

`get-session` answers the session only after both sign-in steps too. Before them, or for an account that isn't allowed, it answers `null`, as signed out; if the database can't be read, 503.

A correct password leads to the code step only for an account that has TOTP and is allowed here. Otherwise `sign-in/email` answers 403 with the code `FORBIDDEN` and one of two messages: "This account needs an authenticator app. Ask the site owner to set one up." for an account without TOTP, and "This account is not allowed here." for one the account check refuses (an owner whose email isn't `AUTH_OWNER_EMAIL`, a member with that email, or any other role). A correct code after the password, for an account that is no longer allowed, gets the second one too. Each of these deletes the session the step made and sets no cookie, only expires them (the session cookies, and after a code the two-factor cookie too), so nothing signs in. A correct code sent with a live session makes no new session and answers 200, even for an account that is no longer allowed; `/api/me` and `get-session` still refuse that session.

A code check that signs in also sets the known-browser cookie (see **Limits to know**). No other answer sets it, and sign-out leaves it.

No answer body carries the session token or a cookie's value. Better Auth's answers keep the rest of their shape: a code check answers `{ user }`, and `get-session` the session without its token.

Any other path or method under `/api/auth` gets 404. A body must be sent as `application/json` (else 415), parse as JSON (else 400) and be at most 10 kB (else 413). The registration steps take the invite in the JSON body. They never set a cookie or make a session. Better Auth's own sign-up, 2FA setup and removal, and account changes are script-only. "Trust this device" and a code check's `disableSession` are refused. Without the session cookie, `get-session`, `sign-out` and `/api/me` don't reach the database. The code checks don't either unless they carry the two-factor cookie.

## Limits to know

- Wrong passwords are rate-limited only: 3 per 10 s per IP, plus the Firewall rule from Set up step 5. Wrong codes lock the code step for 15 minutes after 10 in a row. With the password, requests sent at the same time can go past the lock.
- All clients together get 20 sign-in requests a minute and 40 an hour (clock hours, UTC). Each client (one IPv4 address, or one IPv6 /64) gets 10 of the hour's first, so one address can't use up the hour alone. The client's share is counted first, then the cap for all, then the per-IP limit; a request refused at one isn't counted at the ones after it. Past any of them, sign-in answers 429 until the minute or the hour ends. So sign-in runs at most 80 password checks an hour: these 40, and the known browsers' 40 (below). Known browsers skip the minute's 20, so up to 60 can come in one minute. What one check costs in CPU on Vercel hasn't been measured. Both 40s are the contract's defaults, and the tests hold this server to them, so raising either is a contract change: make it only if your plan can take that many checks.
- Four clients can still use up the hour and block sign-in until it ends for every browser that isn't known (the next point): four IPv4 addresses, or four /64s, which one IPv6 /56 or /48 holds. The share stops one address, not one attacker. Refused requests still run the function, so only the Firewall rule keeps a flood off the CPU. Once the flood stops, you can clear the hour's count with `delete from "rateLimit" where key like 'global|/sign-in/email|hour|%';`, and one client's share with `delete from "rateLimit" where key like 'client|/sign-in/email|<address>|%';` (an IPv6 address as its /64, all 8 groups written out).
- A browser that has signed in here before keeps signing in while strangers use up the hour. Each code check that signs in sets the known-browser cookie for the next 30 days. It names the account by a keyed hash of its email, made with `BETTER_AUTH_SECRET`, and the browser by a random device id, so it holds no email and no token, and without the secret no one can work out an email's hash. A browser keeps its device id while it signs in to the same account before the cookie expires; any other sign-in (no cookie, or one that is expired, forged, sent twice, of an older `KNOWN_BROWSER_EPOCH`, or another account's) gets a new one. A password try for that account's email from that browser counts against that browser's own 10 an hour, then against 20 an hour for all of that account's browsers together, then against 40 an hour for every known browser together, instead of the client's share and the cap for all; the per-IP limit still applies. Past the browser's 10, the account's 20 or the 40, the try counts against the client's share and the cap for all, as a try from a new browser does. So a known browser is never worse off than a stranger: it still gets in while the shared budget has room, and gets the shared budget's 429 once that is used up too. It covers only `sign-in/email`, and only that account. A new browser, another account's email, and a cookie that is forged, expired, sent twice or of an older `KNOWN_BROWSER_EPOCH` take the shared budget as before, with the same answers. Registration has no reserve: an invitee has no cookie yet. Sign-out keeps the cookie. The log doesn't say whether a try counted against a reserve: the answers are the same either way. The reserves are on top of the cap for all, so known browsers add at most 40 password checks an hour.
- The 10 are each browser's, for each account: your laptop and your phone each have their own. Someone who has a copy of one browser's cookie (a shared computer after sign-out, a stolen device) gets that browser's 10 tries an hour, and still not the password or the code. If they use them up, that browser takes the shared budget until the hour ends, as a private window does; your other browsers still have the other 10 of your account's 20 between them, each up to its own 10. Copies of two of your browsers' cookies can use up all 20, and then every browser of yours takes the shared budget until the hour ends. And they can tell which email the cookie is for: once their client's share is spent, a try for that email still reaches the password check and a try for any other gets the 429. The 20 are each account's: each full sign-in from a new browser, or one that sends no cookie, makes a new known browser, but all of an account's browsers together get 20 an hour, however many there are. The 40 are shared: the browsers of 2 accounts, 2 each, can use them up for the hour, and then every known browser takes the shared budget. Clear the hour's counts of every browser, every account's 20 and the 40 with `delete from "rateLimit" where key like 'known|/sign-in/email|%';`. To make every cookie useless, see **Recovery**.
- Registration: each IP gets 5 requests a minute on each of the three steps (an IPv6 client is its /64). All clients together get 10 registration requests a minute and 30 an hour, one count for the three steps, apart from sign-in's, and each client gets 8 of the hour's first, so here too four clients use up the hour. They are counted in that order, before the per-IP limit and before the invite is read. The Firewall rule doesn't cover these routes. Clear the hour's count with `delete from "rateLimit" where key like 'global|/register|hour|%';`. Registration hashes the password only after a correct code.
- The per-IP limits and each client's share count the address `TRUST_PROXY_HOPS` picks. Set it to the number of proxies in front that add to `X-Forwarded-For`: too high, and a client picks its own address; too low, and every client behind the proxy counts as the proxy. A request whose picked entry is missing or isn't an address counts with all the others like it. The caps for all clients don't depend on it.
- A TOTP code can be used again for about a minute after it appears. That includes a new member's registration code at their first sign-in.
- A session ends 24 hours after sign-in. Nothing extends it. `npm run owner:sign-out` ends every session of the owner; members stay signed in. A sign-in still waiting for its code can finish for up to 10 minutes. For a lost or stolen device, use **Recovery**.
- Running out of database compute takes sign-in down. Running out of Vercel Active CPU takes the whole site down. Check both usage pages now and then.

## Sign-in log

The `authEvent` table is the sign-in log. It keeps rows for at least 90 days: time, IP, user agent, path, status, error code, account, and a count. The log never stores a request or response body, so it holds no invite, password, code, setup key or backup code. It has no link to the user, so removing an account keeps its rows.

- The account is `owner` or `member` when the row is known to be for one: a `sign-in/email` with the owner's email (`AUTH_OWNER_EMAIL`), any other `sign-in/email` 200, a code check whose session or pending sign-in the log could read, and a finished registration. Otherwise it is empty.
- Own rows: each `sign-in/email` answer except a 429; each accepted code, each correct code refused because the account isn't allowed, and each wrong code that used up a try; each registration answer past a valid invite (a 200, or a refusal such as a wrong code, a refused password or a failed write).
- A correct password or code that was refused logs why as its code: `TOTP_SETUP_UNAVAILABLE` (no TOTP) or `NOT_ALLOWED`.
- Counted rows: the other answers on these paths, such as 429s (the caps and each client's share log as `SIGN_IN_BUDGET` and `REGISTER_BUDGET`), a locked-out code, a stale cookie, an invalid invite (`INVALID_INVITE`), a malformed body or a refused origin. One row per client, path, status, code, account and clock hour, with a count. At most 50 such rows are added each hour. After that, clients share one row per answer, with no IP or user agent.
- Not logged: `get-session`, `sign-out`, and requests the API refuses first (a code check with neither sign-in cookie, a wrong method or content type, a body that isn't JSON or is over 10 kB).
- Each instance deletes rows older than 90 days after its first successful log write in each clock hour.
- If a write fails, the answer still goes out, and the logs say "Sign-in log write failed.".

Read it with `select "createdAt", "ipAddress", "userAgent", "path", "status", "code", "account", "count" from "authEvent" order by "createdAt" desc limit 50;`.

## Alert emails

With all six mailer settings, the owner gets these at `ALERT_TO`. Each subject ends with ` — ` and `SITE_NAME`. Each body ends with the IP and the user agent on their own lines. The client sends its own user agent, so it can say anything.

- "Owner sign-in": each accepted code (a 200) whose account is the owner or unknown. Members' sign-ins send none.
- "Wrong sign-in code": the first wrong or locked-out code in each clock hour (UTC) whose account is the owner or unknown. Later ones that hour are only in the log. A member's wrong code doesn't use up the hour's email.
- "New member registered": each finished registration, with the invited email.

A correct password on its own sends no email, and neither does a correct password or code that is refused (`TOTP_SETUP_UNAVAILABLE` or `NOT_ALLOWED` in the log). So while Vercel's `AUTH_OWNER_EMAIL` is wrong, only the log shows the owner's password in use. The answer waits up to 3 seconds for the email. If it takes longer, the logs say "Sign-in alert still sending after 3 s." and the email may be lost. A failed email doesn't fail the sign-in; the logs say "Sign-in alert failed.", and for a "Wrong sign-in code" email the hour's next wrong code tries again. If one of your own sign-ins sends no "Owner sign-in" email, alerts are broken: check the mailer settings.

A "Wrong sign-in code" email you didn't cause means someone has the password or a live session: follow **Recovery**.

## Recovery

Use this for the owner's lost or stolen device, a lost authenticator, used-up backup codes, a leaked password, or a lost, leaked or possibly wrong secret. For a member, see **Members**.

A stolen device also carries a known-browser cookie (**Limits to know**). Its holder gets that browser's 10 tries an hour on top of the shared budget, which also count against your account's 20 and the 40 every known browser shares; your other browsers still have the other 10 of your 20 between them, each up to its own 10. Two stolen devices, or copies of two browsers' cookies, can use up all 20, and then every browser of yours takes the shared budget until the hour ends. If the cookie was copied from a browser you still use, signing in again there doesn't cut the copy off: the browser keeps its device id, so the copy shares its 10 until the copy expires, up to 30 days after it was set. Clearing that browser's cookies for this site before you sign in again only parts the two: that sign-in takes the shared budget and gives the browser a new device id with 10 of its own, and the copy keeps the old 10, still counted against your 20 and the 40, until it expires. The `delete from "rateLimit"` lines there clear those counts. No single cookie can be revoked, only every one, and that is what `KNOWN_BROWSER_EPOCH` is for: set it in Vercel (Production) to one more than it is now (unset is 1, so 2 the first time) and redeploy. Then check that `get-session` answers 200, as in Set up step 6: a 503 means the value was refused and sign-in is off. Every known-browser cookie then counts as none, the stolen one included, until each browser's next full sign-in. It signs nobody out and touches no password, session or TOTP data, but it makes your own browsers unknown too: your next full sign-in takes the shared budget, so clear the hour's count first if a flood has used it up. Never lower it or unset it, and once production runs with the new value, don't use Instant Rollback to a deployment from before it: each makes the old cookies, the stolen one included, count again until they expire. A new `BETTER_AUTH_SECRET` (steps 2 and 3) also makes every cookie useless, and signs everyone out and locks out every member.

If you only think the secret might be wrong, run `npm run owner:check` first. It says whether the secret you give it can read the TOTP secret, then signs in to production, which fails at the code step if Vercel's can't. If only Vercel's is wrong, put the right one in Vercel and redeploy; no reset is needed. That locks out members who registered with Vercel's value.

Signs of a leaked password: wrong codes you didn't send. Codes are checked only after a correct password. Look at `select "failedVerificationCount", "lockedUntil" from "twoFactor" where "userId" in (select "id" from "user" where "role" = 'owner');` before your next sign-in (a correct code resets the count), and at the [sign-in log](#sign-in-log): wrong or locked-out codes, or a `sign-in/email` 200 for the owner (or a 403 `TOTP_SETUP_UNAVAILABLE` while it has no TOTP, or a 403 `NOT_ALLOWED` with no account while `AUTH_OWNER_EMAIL` is wrong), that you didn't send. Each run of `owner:create`, `owner:reset` and `owner:check` adds one sign-in from this computer with the user agent `<SITE_NAME> owner live check`. Any client can send that user agent, so go by the time and IP too.

The scripts ask for the settings as in **Set up**.

1. If the database URL leaked, change the database password at your provider. Update Vercel's `DATABASE_URL` and the direct URL you keep, then redeploy.
2. If the secret is lost or leaked, or no copy you have can read the TOTP secret, let `owner:reset` make a new one (step 3). Then replace your password manager's copy and Vercel's with it. A new secret ends every session, makes every known-browser cookie useless and locks out every member: remove each member and invite them again (**Members**). Open invites keep working, but an invitee who already started must open their link again. Once production runs with the new secret, don't use Instant Rollback, which brings the old secret back.
3. Run `npm run owner:reset`. It first asks `Make a new BETTER_AUTH_SECRET? (yes/no)`. Answer yes or no (or y or n); it asks again for anything else. Then it asks for the other settings.
   - **Yes:** it needs no `BETTER_AUTH_SECRET`. Before you confirm, it says what the new secret does and how many members it locks out. After the new password, it prints the new secret on its own line. Nothing saves it. Save it in your password manager, set it as Vercel's `BETTER_AUTH_SECRET` (Production), and redeploy. After the backup codes, type `deployed` once the redeploy is Ready, and it checks the live site. Press Enter instead to check later with `npm run owner:check`. The last lines show the new secret again. If your shell exports the old one, run `unset BETTER_AUTH_SECRET` before the next owner script, so it asks for the new one. If the reset stops before the backup codes, run `npm run owner:create` once the redeploy is Ready, and paste the new secret.
   - **No:** paste the production secret (or press Enter to use the one your shell exports). If it can't read your current TOTP secret, the reset stops before it deletes anything and says: "This secret can't read your current authenticator key, so nothing changed. Run the script again with the secret it was set up with, or answer yes to make a new one." If the reset stops before the backup codes, run `npm run owner:create` to finish.

   The reset prints the session record (save it: the reset deletes the sessions; the sign-in log stays) and the database host, and asks you to type the owner email. Then it asks for a new password and refuses the current one. It deletes the owner with their sessions, password and two-factor row. Members, their sessions and open invites stay. Then it sets the account up again as `owner:create` does: delete the old authenticator entry before you scan. It ends with the same live check.
4. Throw away the old backup codes.
5. Sign in once at `https://app.example.com/sign-in` (Set up, step 8).

## Schema changes

After a Better Auth upgrade or an options change, generate the next migration from a database at the current schema, such as a local one. Set both `DATABASE_URL` and `DATABASE_URL_UNPOOLED` to it (`db:migrate` reads `DATABASE_URL_UNPOOLED` first; `db:generate` reads only `DATABASE_URL`). Run `npm run db:migrate`, then `npm run db:generate`, which prints only what is missing. Save that as the next `db/migrations/NNNN_*.sql`. Apply it to production with `npm run db:migrate` before you deploy the code that needs it.

A column added to an existing table must be nullable or have a default. Better Auth refuses to run when a column it doesn't write is required, so the live release would fail until the new one is out. `db:generate` prints a required field as `not null` with no default; edit it, as `0003` does. `tests/db/migrationsPostgres.test.ts` fails if a migration breaks this rule, and `tests/db/authSchema.test.ts` fails if the committed SQL misses a table or column. Don't generate against an empty database: that prints the whole schema again.

To test against a real Postgres, point `TEST_DATABASE_URL` at an empty local database and run `npm test`. Some test files make their own databases on the same server, so its user must be allowed to create databases. CI does this on every PR.

## Library updates

Every version in `package.json` is exact (`tests/config/dependabot.test.ts`). Dependabot groups Better Auth (`better-auth`, `@better-auth/*`), `pg`, `lean-qr` (it draws the QR codes of TOTP secrets) and `zod` (Better Auth depends on it) minor and patch updates into one `auth` PR, which nothing merges on its own. CI runs the Postgres suite on it. Tests pin the library defaults that **Limits to know** names (3 sign-ins per 10 s per IP, the lock after 10 wrong codes, the IPv6 /64 grouping, how long a code works, the 10-minute code step), but no test covers the TLS connection to the database, and a release can change what no test reaches, so read the release notes before you merge. If the schema test fails, add a migration on that branch (**Schema changes**).

`@better-auth/utils` is the exception: Dependabot never offers it. Registration and the live check use its TOTP code, which must match the two-factor plugin's, so it stays at exactly the version `better-auth` pins. When a `better-auth` update pins a newer one, `tests/config/dependabot.test.ts` fails on the `auth` PR: set `@better-auth/utils` in `package.json` to that version on the same branch and run `npm install`.

`@better-auth/core` moves with `better-auth` too. `better-auth` pins it exactly, and the server imports it (`server/authLog.ts`, `server/registration.ts`), so there must be one copy at one version. When the two disagree, on the `auth` PR or after a hand bump, the same test fails: set `@better-auth/core` in `package.json` to the version `better-auth` pins and run `npm install`.

The contract names the `better-auth`, `better-call` and `zod` versions it was made with: in its text, zod's where it quotes `z.email()`'s pattern, and `better-auth`'s in the name of its schema snapshot too, `contract/schema/better-auth-<version>.json`. When an `auth` PR moves any of them, `tests/repo/contractPin.test.ts` and `tests/tools/vectors/` fail until the contract follows on the same branch: run `NODE_ENV=production node tools/vectors/generate.mjs` on Node 26 and delete the snapshot it no longer writes, change the version where `contract/CONTRACT.md` and `contract/errors.json` name it, and raise `contract/VERSION` by one patch (`contract/CONTRACT.md`, Versions). The migrations keep their `Better Auth <version> schema` header: it records the version each was made for. A snapshot whose tables changed is a schema change too (**Schema changes**), and a new `z.email()` pattern changes the account email rule: write the new pattern where `contract/CONTRACT.md` gives it. After the merge, the contract sync opens a PR into `kotlin`: approve its CI and merge it.

On a PR that changes a package in Better Auth's dependency tree (the packages `node tools/gate/betterAuthTree.mjs list package-lock.json` prints), the required `better-auth-gate` check runs the Postgres suite, and the auto-merge workflow leaves the PR for review, even in the `minor-and-patch` group: a lockfile regenerated for another bump can move one of Better Auth's own dependencies. The auto-merge run's summary says so. It compares the PR with `main`, so a PR based before a tree change on `main` waits too: rebase it (comment `@dependabot rebase` on it). Once you have added commits to a PR, rebase it by hand: `@dependabot recreate` makes the PR again from scratch, without them.
