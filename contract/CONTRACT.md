# Locksmith contract

Both implementations of Locksmith build to this contract: the TypeScript library on `main` and the Kotlin library on `kotlin`. A site can switch between them on the same database by redeploying, when both print the same fingerprint (Config, Fingerprint).

`contract/` on `main` is the only source. `kotlin` holds a byte copy plus `contract/UPSTREAM`, the `main` commit it came from. The files:

| File | What it holds |
|---|---|
| `VERSION` | `major.minor.patch` (Versions) |
| `CONTRACT.md` | this text |
| `errors.json` | the codes, every case with its status, message, field and next, the same-answer groups, the fragment codes and their cases, and Better Auth's callback codes mapped onto those cases |
| `routes.json` | the routes, their schemas, limits, budgets and classes, the cookies, the per-outcome Set-Cookie sets, and the answer shapes |
| `config/options.json` | every config key, its homes, env name, rule, default, secret class and fingerprint rule; the V-rules |
| `config/cases.json` | config inputs mapped to each reader's V-verdicts, shown settings, routes and fingerprint |
| `migrations/*.sql`, `migrations/SHA256SUMS` | the shared migrations and their digests |
| `schema/better-auth-1.7.32.json`, `schema/migrated.json` | what Better Auth needs of the tables, and what the migrations make on Postgres 17 |
| `vectors/` | stored formats and parsing rules as data (Vectors) |

MUST, MUST NOT, SHOULD and MAY are normative. Where this text and a JSON file disagree, that is a bug in the contract; neither wins.

## Scope

**Shared** (MUST be equal on both branches):
- routes and methods, on Better Auth's paths;
- the pre-filter order;
- statuses, codes, messages and JSON key sets, the error body and the four next-step shapes included;
- `Location` shapes and the fragments of R13's redirects, their messages included;
- cookie names, attributes, signing, and the per-outcome Set-Cookie sets (their order is not shared);
- stored rows, the typed pending and invite rows included, the migrations and the ledger;
- the settings file, the env names, and the module choices (TOTP, OIDC) as the fingerprint records them;
- the form a startup problem's setting is shown in (Startup validation), though not the rest of its log line;
- CLI names, flags and exit codes;
- event names and fields;
- the fingerprint;
- the Google claim checks;
- client-IP strings, everywhere they are stored.

**Not shared:**
- header order and case;
- framing below routing, where Tomcat and Node differ (Kotlin supports embedded Tomcat only);
- timing beyond the stated floors;
- log text, so the conformance runner never checks a log line;
- the OAuth state row's payload, so a switch of implementation in the middle of a Google sign-in fails that one round trip with `sign_in_failed` (`state_mismatch`);
- Google URL parameter order;
- which case a race's loser gets, within the set this contract allows (R13, Races);
- the OIDC provider, which is Kotlin-only.

## Config

### Sources and value rules

A config is merged from three parts:
- the **settings file** `locksmith.json`: non-secret, committed, read by the app and both CLIs;
- the **env names**: per-environment values and secrets;
- **code**: secrets from anywhere, the `Mailer`, listeners, a consumer pool, and the modules (the TOTP module; Kotlin's `Oidc()` option).

Rules:
- A key given in two parts with different values is V23. Nothing wins silently. Values are compared as each part's rules read them, so the number `1` in the file and the text `1` in the env are equal, and emails are compared lowercased (Emails).
- The settings file is text in strict JSON: UTF-8 with no BOM, one JSON object, no key twice in any object, and nothing after it but JSON whitespace. Anything else is V28. Both CLIs, Kotlin, and TypeScript's `readSettingsFile(path)` read the text. A settings object passed in TypeScript code, such as a JSON import, is already parsed: V28 and the integer rule's text part can't see it, so an integer there is checked by its value. Every other rule applies, and `locksmith check`, which reads the text, reports the rest.
- A key's dotted name, as `config/options.json` writes it, is a path through nested objects: `google.clientId` is `{"google": {"clientId": …}}`, in the settings file and in TypeScript's code part. Nested objects are the only shape. A name holding a `.` is one key at any level, never a path, so `{"google.clientId": …}` and `{"database.url": …}` are unknown keys: V19, V18 under `relax`, never V22.
- The settings file never holds a secret-class key (V22): `secret`, `database.url`, `database.migrationUrl`, `google.clientSecret`, `oidc.signingKey` and `oidc.clients`, the keys `config/options.json` marks `secret: true`. `mail.transport` isn't one: only its env name `LOCKSMITH_SMTP_PASSWORD` is secret-class. Any other key the file holds without the file among its homes is V19, as an unknown key is, and V18 under `relax`.
- Kotlin reads no `locksmith.*` Spring properties. With any present, Locksmith is off with "move locksmith.* settings into locksmith.json". Only `EnumerablePropertySource` names that literally start with `locksmith.` count, and the `systemEnvironment` source is skipped.
- Value rules: an integer's text matches `^(0|[1-9][0-9]{0,8})$`, in env text and as the number's own text in the file, so `10.0`, `1e1`, `-1` and ten digits are refused (V14); booleans exactly `true` or `false`; lists with no duplicates; nothing trimmed; U+FFFD and unpaired UTF-16 surrogates refused in every string (`vectors/surrogate-refusal.json`); unknown keys refused at any level (V19, and V18 under `relax`).

Every key, its homes, env name, rule and default is in `config/options.json`. The env names are `LOCKSMITH_BASE_URL`, `LOCKSMITH_SECRET`, `LOCKSMITH_DATABASE_URL`, `LOCKSMITH_DATABASE_URL_UNPOOLED`, `LOCKSMITH_OWNER_EMAIL`, `LOCKSMITH_GOOGLE_CLIENT_ID`, `LOCKSMITH_GOOGLE_CLIENT_SECRET`, `LOCKSMITH_SMTP_HOST`, `LOCKSMITH_SMTP_PORT`, `LOCKSMITH_SMTP_USER`, `LOCKSMITH_SMTP_PASSWORD`, `LOCKSMITH_SMTP_SECURE`, `LOCKSMITH_MAIL_FROM`, `LOCKSMITH_ALERT_TO`, `LOCKSMITH_TRUST_PROXY_HOPS`, `LOCKSMITH_ALLOWED_HOSTS`, and on Kotlin with OIDC `LOCKSMITH_OIDC_SIGNING_KEY` and `LOCKSMITH_OIDC_CLIENTS`. There is no `DATABASE_URL` fallback.

The CLI reads the file named by `LOCKSMITH_CONFIG` (else `./locksmith.json`; Kotlin also accepts `classpath:`) plus the env names. Code-only parts reach it only through the site's own CLI entry. On a TTY it asks, hidden, for missing secrets; piped input means no questions.

### Emails

- **The account email rule** is zod 4.6.7's `z.email()` pattern, `^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$`. R4 and Google claim 2 use it.
- **The new-email rule** is the account email rule plus: at most 254 characters; a local part of at most 64; every domain label before the last matches `[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?`; the last label is 2-63 letters. `owner.email` and `alerts.to` (V9), `LOCKSMITH_MAIL_FROM` (V10), R11 and `invite create` use it.
- Both rules accept only printable ASCII, so an email that isn't plain ASCII fails both. Each pattern matches the whole value, so a line break at the end fails both too.
- Emails are stored and compared ASCII-lowercased (`A`-`Z` to `a`-`z`, nothing else): `user.email`, invite emails, `owner.email` and `alerts.to` (their effective values, so the fingerprint records them lowercased), the R11 slot key, and every comparison between them, V23's included. Nothing is trimmed, so an email with a space fails both rules.
- Vectors: `vectors/email.json`.

### The TOTP module

One choice per site, never per sign-in method: `totp({ requiredFor?, setup?, issuer? })` on TypeScript, `Totp(…)` on Kotlin, or absent.

- `requiredFor`: the roles that must have TOTP; unset means every role.
- `setup`: `auto` (default; setup at sign-in is offered only after a Google first factor) or `at-sign-in` (also after a password: trust on first use).
- `issuer`: the otpauth issuer, under the `siteName` rule; default `siteName`.

With the module, an account that has a factor always owes a code, whatever its role; `requiredFor` decides only who must have one. Without it:
- no TOTP route is mounted: R5, R6, R8, R15 and R16 answer 404 at pre-filter step 2;
- invite registration has no QR or backup-code step;
- stored factors are dormant: every sign-in ends in `done` with the marker false, and the account check makes no 2FA refusal;
- `locksmith check` warns while the database holds factors (any `twoFactor` row, or `twoFactorEnabled = true`).

`locksmith check` also warns when the owner role isn't in `requiredFor`, or when the module is absent on a site with an owner.

### Derived values

Both branches compute these exactly:

```
ownerRole          = owner ? (owner.role ?? last(roles)) : none
totpOn             = twoFactor is totp(…)
totpRequired(r)    = totpOn && (requiredFor unset || r ∈ requiredFor)
totpUsed           = some role r has totpRequired(r)
invitable          = roles − {ownerRole}
googleInvites      = signIn ∋ google && (signUp ∋ invite || (owner && signIn ∌ password))
passwordRedemption = signIn ∋ password && (signUp ∋ invite || signUp ∋ password)
redeemRoles        = (signUp ∋ invite ? invitable : ∅) ∪ (signUp ∋ password ? {signUpRole} : ∅)
inviteTotp         = some r in redeemRoles has totpRequired(r)
googleRoles        = (signUp ∋ google ? {signUpRole} : ∅) ∪ (googleInvites && signUp ∋ invite ? invitable : ∅)
                     ∪ (googleInvites && owner && signIn ∌ password ? {ownerRole} : ∅)
setupOn            = totpOn && ((setup = at-sign-in && totpUsed)
                                || (signIn ∋ google && some r in googleRoles has totpRequired(r)))
offerSetup(f)      = setupOn && (setup = at-sign-in || f = google)          # f: this sign-in's first factor
linkOn             = google.link
kindAllowed(k)     = operator: signUp ∋ invite;  self: signUp ∋ password;  owner: owner && signIn ∋ google && signIn ∌ password
methods(k)         = (k = self || (k = operator && passwordRedemption) ? {password} : ∅)
                     ∪ (k ∈ {operator, owner} && googleInvites ? {google} : ∅)     # derived, never stored
roleOf(stored, email): unknown → null; ownerRole only if email = owner.email; other listed roles only if email ≠ owner.email
hasFactor(u, row)  = totpOn && (u.twoFactorEnabled === true || row exists)
factorUsable(u,row)= totpOn && u.twoFactorEnabled === true && row exists && row.verified !== false
```

In answers (R1, R7 and `Account`), a list of sign-in methods is in the order `password`, `google`, as R7 writes `methods(k)`. The fingerprint sorts its lists instead (Fingerprint).

`slug(siteName)`: ASCII letters lowercased and digits kept; every run of other characters becomes one `-`; then trim `-` from both ends, cut to 32 characters, and trim `-` again. `Acme: Sign-in` gives `acme-sign-in`.

### Startup validation

Any failure turns the instance off: every request Locksmith owns (Wire conventions, Paths) answers 503 `UNAVAILABLE` (`NOT_CONFIGURED`); the account check and the guards refuse with `NOT_CONFIGURED`; one log line per problem, `Locksmith is off: <setting>: <reason>`, never a value. The setting is shown escaped, so the line stays one line: `\` as `\\`, and each UTF-16 code unit outside U+0020-U+007E as `\u` and four lowercase hex digits. So a key `sign`, line feed, `In` shows as `sign\u000aIn`, `é` as `\u00e9`, and an emoji as its two surrogates, `\ud83d\ude00`. With `onInvalid: throw`, startup throws instead, listing every problem, each setting shown the same way. `settings` in a `config/cases.json` verdict lists them as shown. The CLI, tests and conformance use `throw`. Two rules differ: V24 on TypeScript always throws, and V27 on Kotlin turns only OIDC off.

- **V1** `signIn` is non-empty and holds only `password` and `google`; `signUp` holds only `invite`, `password` and `google`.
- **V2** `signUp ∋ password` requires `signIn ∋ password` and mail.
- **V3** `signUp ∋ google` requires `signIn ∋ google`.
- **V4** `signIn ∋ google` if and only if `google.clientId` and `google.clientSecret` are both non-empty. A `google` block nothing uses is refused, and so is a client secret equal to `secret`.
- **V5** `google.link` requires both sign-in methods.
- **V6** `alerts.to` requires mail.
- **V7** `signUp` empty and no owner: "no way to make an account".
- **V8** Roles: at least one, unique names, the name pattern. A given `signUpRole` is listed and isn't `ownerRole`. Unset, it is the lowest role that isn't `ownerRole`, or `null` when there is none, and a `null` one is refused while `signUp ∋ password` or `signUp ∋ google`. `owner.role` is listed and needs `owner.email`. `signUp ∋ invite` needs at least one invitable role.
- **V9** `owner.email` and `alerts.to` pass the new-email rule (Emails).
- **V10** The `baseURL`, `secret`, `database.url`, `network.allowedHosts` and SMTP env rules (`config/options.json`; What counts as mail).
- **V11** The environment defines `BETTER_AUTH_SECRETS` or `BETTER_AUTH_TRUSTED_ORIGINS`. Better Auth reads both itself: the first switches the cookie key and turns encryption into `$ba$` envelopes, the second widens trusted origins.
- **V12** The character rules of `siteName`, the TOTP issuer, `cookiePrefix` (an empty slug included) and role labels.
- **V13** The `basePath` and `pages` rules: neither page is within `basePath` (Paths), and sign-in never redirects to itself.
- **V14** Ranges: password, invites, `selfInviteMinutes`, limits, `knownBrowser.maxAgeDays` (1-400), `knownBrowser.epoch` (1-999999999), hops, pool, the SMTP port (1-65535); `password.maxLength` below the password minimum, `relax.passwordMinLength` included; and an integer whose text fails the integer rule.
- **V15** `google.hostedDomain` is a lowercase domain: what follows the `@` of an address the new-email rule accepts, with no upper-case letter.
- **V16** The TOTP module with `setup: "at-sign-in"` while `totpUsed` is false.
- **V17** Retired.
- **V18** A key under `relax` that is unknown, sits in a home it doesn't have (`relax.consumerDatabase` in the settings file), or fails its own rule, and `relax.passwordMinLength` next to `password.minLength`. Every problem with a key under `relax` is V18, never V14 or V19, except that `password.maxLength` below `relax.passwordMinLength` is V14.
- **V19** Outside `relax`: an unknown config key at any level, a name holding a `.` included, or a key in the settings file whose homes don't include the file and that isn't secret-class.
- **V20** `signIn ∋ google` while `googleRoles` is empty and `!linkOn`.
- **V21 (warning)** `google.hostedDomain` with `signUp ∋ password`.
- **V22** A secret-class key in the settings file.
- **V23** A key given in two parts with different values, compared as each part's rules read them. Emails are compared lowercased. The SMTP env names and a `Mailer` in code are two parts of `mail.transport`. `mail.notifyAccount` is another key, so a file `mail` block next to a `Mailer` is no conflict.
- **V24** TypeScript: any `oidc` part (the file block, or a non-empty `LOCKSMITH_OIDC_*` env name) makes `createLocksmith` throw `LocksmithConfigError` with "the OIDC provider is Kotlin-only in this version", whatever `onInvalid` says. Kotlin: off when the file has an `oidc` block and the code passes no `Oidc()` option, the other way round, or a non-empty `LOCKSMITH_OIDC_*` env name without both. An empty one counts as unset.
- **V25** `requiredFor` empty, or naming a role that isn't listed.
- **V26** `oidc.basePath` fails the `basePath` pattern (`^(/[a-z0-9-]+)+$`, at most 64 characters), or overlaps `basePath`, `pages.signIn` or `pages.afterSignIn`: one is within the other (Paths). So a page within `oidc.basePath` is refused, and the default `pages.afterSignIn` of `/` overlaps nothing. Both readers check it; on TypeScript it comes with V24's throw.
- **V27** (Kotlin) With the `oidc` block and `Oidc()` both given, a missing, blank or unparsable `LOCKSMITH_OIDC_SIGNING_KEY` or `LOCKSMITH_OIDC_CLIENTS` turns only OIDC off: every path under `oidc.basePath` answers 503 `UNAVAILABLE` (`NOT_CONFIGURED`), one log line says `Locksmith OIDC is off: <setting>: <reason>`, and `check` reports it. The shared routes stay on. With `onInvalid: throw` it throws.
- **V28** The settings file's text isn't strict JSON (Sources and value rules). V28 is then the only problem reported: no other rule runs, not even one that reads only env or code.
- On Kotlin, when `basePath` fails V13, the off surface is `/api/auth`.

**What counts as mail** (V2, V6). Mail is given when the code passes a `Mailer`, or when the SMTP env is set and the branch's SMTP adapter is present:
- **The SMTP env** is set when any of `LOCKSMITH_SMTP_HOST`, `LOCKSMITH_SMTP_PORT`, `LOCKSMITH_SMTP_USER`, `LOCKSMITH_SMTP_PASSWORD`, `LOCKSMITH_SMTP_SECURE` and `LOCKSMITH_MAIL_FROM` is non-empty. Then all but `LOCKSMITH_SMTP_SECURE` must be non-empty, `LOCKSMITH_MAIL_FROM` must pass the new-email rule and `LOCKSMITH_SMTP_SECURE` be `true` or `false` when set (V10), and the port must be 1-65535 (V14). Implicit TLS with `LOCKSMITH_SMTP_SECURE=true` or on port 465; otherwise STARTTLS is required, and a server that doesn't offer it fails the send. Either way the server's certificate must chain to the runtime's default trust store and name `LOCKSMITH_SMTP_HOST`, and no setting turns that check off; a test SMTP sink is trusted the runtime's own way, with `NODE_EXTRA_CA_CERTS` on TypeScript and the JVM's trust store on Kotlin. A site with half an SMTP env never starts.
- **TypeScript:** `emailjs`, an optional peer, resolves at startup. Startup only resolves it and never connects; the adapter loads at the first send.
- **Kotlin:** the `SmtpMailer` class is on the classpath. A `Mailer` bean the consumer defines is a `Mailer` in code. The starter's own beans never are: the one it builds from the SMTP env is the env part, and the one it makes without the env is no mail.

`config/cases.json` assumes the adapter is present; "SMTP env set, adapter missing → V2" is each branch's own test.

### Relaxations

Each is logged at start as `Locksmith relaxation: <key>`:
- `extraTrustedOrigins`: more origins for the `Origin` check (also Better Auth's `trustedOrigins` on TypeScript);
- `sessionMaxAgeSeconds`: a session lifetime of 300-2,592,000 s in place of 86400, for the session row's `expiresAt` and the `session_token` Max-Age; 86400 itself is accepted, and recorded like any given relaxation;
- `disableBudgets`: budgets switched off by name, each with its known-browser reserves, their accounts' shares and their cap (Known browsers); per-IP limits stay;
- `passwordMinLength`: the password minimum, 8-128, in place of `password.minLength`;
- `cookieDomain`: a parent host as the cookies' `Domain`;
- `consumerDatabase`: the consumer's pool instead of `database.url` (code only);
- `googleSignUpAnyVerifiedEmail`: open Google sign-up for any verified email (Google claims, rule 5).

Never relaxable: origin or CSRF checks off, or a `Referer` fallback; `trustDevice`; implicit linking; a Google invite redeemed with a different email; stored Google tokens; One Tap or `idToken` sign-in; memory rate limits; session refresh; open sign-up without email proof; adding or resetting a password, unlinking, self-delete; code checks that accept a live session; Better Auth's handler without Locksmith's pre-filter and allowlist in front; Better Auth's two-factor plugin.

### Fingerprint

`fingerprint = base64url-nopad(SHA-256(UTF-8 of JCS(effective)))`, JCS being RFC 8785. `effective` is one JSON object with exactly these keys, every default filled in. A list the table calls sorted is in UTF-16 code unit order, as JCS orders keys, so `signIn` with both methods is `["google","password"]`:

| Key | Value |
|---|---|
| `siteName`, `basePath`, `cookiePrefix`, `selfInviteMinutes` | as configured |
| `baseURL` | its origin: scheme and host lowercased, no default port, no trailing `/` |
| `signUpRole` | as configured, else its default (V8), `null` when there is none |
| `signIn`, `signUp` | sorted lists |
| `roles` | the ordered list of `{name, label, alerts}` |
| `owner` | `{email, role}`, `email` lowercased (Emails), or `null` |
| `google` | `{clientId, hostedDomain, link}` (`hostedDomain` `null` when unset), or `null` without Google |
| `mail` | `{notifyAccount}`; the transport is left out |
| `alerts` | `{to}`, `to` `null` when unset |
| `copy` | an object of the given copy keys only, each `base64url-nopad(SHA-256(UTF-8 text))` |
| `network` | `{allowedHosts, trustProxyHops}`: hosts sorted; hops as given, `"auto"` when unset, else the integer |
| `pages` | `{signIn, afterSignIn}` |
| `password` | `{minLength, maxLength}`, `minLength` being `relax.passwordMinLength` when that is given |
| `invites` | `{days, wrongCodes}` |
| `knownBrowser` | `{enabled, epoch, maxAgeDays}` |
| `limits` | every budget of `routes.json`, each `{perMinute, perHour, perClientPerHour}`, plus `knownBrowserPerHour`, `knownBrowserPerAccountPerHour` and `knownBrowserTotalPerHour` on the budgets with a reserve, `signIn` and `social` |
| `relax` | the given relaxations, `consumerDatabase` left out; set values sorted |
| `twoFactor` | `null`, or `{"totp": {"issuer", "requiredFor", "setup"}}` with `requiredFor` sorted, or `null` when unset |
| `oidc` | `null`, or `{"basePath", "option"}` |

**OIDC is recorded from non-secret inputs only:** the file block's effective `basePath` (the default `/api/oauth2` when the block has none, `null` without a block) and whether the code passed `Oidc()`. `oidc` is `null` when there is neither block nor option. The OIDC client list is never recorded, ids included: it lives only in a secret, and an operator's shell without it would print another fingerprint than the deployment. V27 can't change the fingerprint. TypeScript always records `oidc: null`, since any `oidc` key throws there.

**Left out:** `secret`, `database.*`, `google.clientSecret`, the mail transport, listeners, `relax.consumerDatabase`, `onInvalid`, the OIDC signing key and client list.

`config/cases.json` gives each case's effective settings, written by hand, and the fingerprint `tools/vectors` computes from them. Both readers must reach that value. The OIDC cases expect a Kotlin fingerprint and a TypeScript V24 throw. Their OIDC secrets are placeholders, so Kotlin reports V27 there under `oidcOff`: OIDC is off, the shared routes start, and the fingerprint is the same.

## Wire conventions

`baseURL` stands for its origin everywhere but its own rule (V10): scheme and host lowercased, no default port, no trailing `/`, as the fingerprint records it. Every `Location`, link and `redirect_uri`, the cookie name and the `Origin` checks use the origin, never the text as configured.

### Paths

- A path is **within** `X` when it is `X` or starts with `X + "/"`. Locksmith owns a request whose raw path is within `basePath`, and on Kotlin, with the `oidc` block and `Oidc()` given, within `oidc.basePath`. It answers every request it owns, the pre-filter's 404 included, and hands every other request to the consumer untouched: no header, cookie, log line or query. It serves no files. The consumer's own guards (Consumer API) are apart from this. So `/api/auth` and `/api/auth/` are owned and 404, and `/api/authx` is the consumer's.
- Paths are relative to `basePath`. Matching is exact on the raw path: case-sensitive, no trailing slash, no percent-decoding.
- A `.`, `..` or `%2e` segment in the raw request-target is 404. On TypeScript the raw target comes from the adapter, since `new Request` collapses dot segments.
- Kotlin uses the raw `requestURI`, and is off when the effective context path or servlet path is not empty. `%2F`, `%5C`, `%00`, `TRACE` and `OPTIONS *` are framing, under Tomcat 11's defaults.

### Errors

A JSON error body is `{code, message, field?, next?}`: `code` and `message` always, `field` and `next` only where the answer's case has them, and no other key.

A **case** is one reason for a refusal. `errors.json` gives each case its code, status and message, and its field and next where it has them: the code says what kind of refusal it is, the message what happened. This text writes an answer as its status, code and case, as in 403 `FORBIDDEN` (`NOT_ALLOWED`), or as the code alone where the case has the code's name, and an R13 outcome as its fragment code and case, as in `not_allowed` (`wrong_domain`). A case's name never goes on the wire; the sign-in log records it (Log, alerts, events).

| Code | Status | Cases |
|---|---|---|
| `BAD_REQUEST` | 400, 413, 415 | `VALIDATION_ERROR`, `INVALID_JSON`, `BODY_NOT_ALLOWED`, `UNSUPPORTED_MEDIA_TYPE` (415), `BODY_TOO_LARGE` (413), `INVALID_EMAIL`, `PASSWORD_TOO_SHORT`, `PASSWORD_TOO_LONG`, `CODE_REQUIRED`, `CODE_NOT_ALLOWED`, `SETUP_NOT_STARTED`, `TOTP_NOT_ENABLED`, `BACKUP_CODES_NOT_ENABLED` |
| `INVALID_CREDENTIALS` | 401 | `INVALID_EMAIL_OR_PASSWORD`, `INVALID_CODE`, `INVALID_BACKUP_CODE`, `INVALID_SETUP_CODE`, `INVALID_INVITE` |
| `SIGNED_OUT` | 401 | `SIGNED_OUT`, `NO_PENDING_STEP`, `TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE` |
| `SIGN_IN_INCOMPLETE` | 403 | `TWO_FACTOR_REQUIRED`, `TWO_FACTOR_SETUP_REQUIRED`, `SIGN_IN_INCOMPLETE`, `SESSION_NOT_FRESH` |
| `FORBIDDEN` | 403 | `NOT_ALLOWED`, `ROLE_TOO_LOW`, `METHOD_NOT_ALLOWED`, `TOTP_NOT_REQUIRED`, `TOTP_SETUP_UNAVAILABLE`, `MISSING_OR_NULL_ORIGIN`, `INVALID_ORIGIN` |
| `NOT_FOUND` | 404 | `NOT_FOUND` |
| `CONFLICT` | 409 | `TOTP_ALREADY_ENABLED`, `BACKUP_CODE_CONFLICT`, `INVITE_BUSY`, `GOOGLE_ALREADY_LINKED` |
| `RATE_LIMITED` | 429 | `TOO_MANY_REQUESTS`, `ACCOUNT_TEMPORARILY_LOCKED`, `TOO_MANY_SETUP_CODES` |
| `INTERNAL_ERROR` | 500 | `INTERNAL_ERROR` |
| `UNAVAILABLE` | 503 | `UNAVAILABLE`, `NOT_CONFIGURED` |

- **Messages** are shared: both branches send each case's message as `errors.json` writes it, byte for byte. A message may hold a placeholder `{<key>}`, `<key>` a path into the effective settings (Fingerprint) whose value is an integer, written in decimal: `{password.minLength}` and `{password.maxLength}`. A `{` opens a placeholder and nothing else does. A message has no other parameter, so it never carries an email, a token or anything else from the request. On TypeScript Locksmith writes every error body itself, Better Auth's endpoints included, so Better Auth's own codes and messages never reach a client.
- **`field`** names the input an input error is about, so a page can highlight it: `email`, `password` or `code`, body keys of `routes.json`. Only the cases `errors.json` gives a field have one. The server never sees a repeated password, so no case names one.
- **`next`** comes only with `SIGN_IN_INCOMPLETE` and says what the sign-in still owes: `code` (`TWO_FACTOR_REQUIRED`), `setup` (`TWO_FACTOR_SETUP_REQUIRED`) or `sign-in` (`SIGN_IN_INCOMPLETE`, `SESSION_NOT_FRESH`). No refusal sets a pending cookie, so for each of them the page's way on is a new sign-in (R4 or R12), whose answer then leads to the code or setup step.
- **Telling refusals apart.** A page acts on the code. Where one code covers cases that a page handles differently on the same route, something besides the message tells them apart. On R9, `INVALID_CREDENTIALS` with `"field":"code"` is a wrong setup code, to try again, and without a field a dead invite; `RATE_LIMITED` without `X-Retry-After` is `TOO_MANY_SETUP_CODES`, which has ended the invite, and with it `TOO_MANY_REQUESTS`, a wait (Headers). On R5 and R6, `RATE_LIMITED` (`ACCOUNT_TEMPORARILY_LOCKED`) and `TOO_MANY_REQUESTS` differ only in their message, and a page needs no more: both ask for the wait `X-Retry-After` gives, and a wait longer than what is left of the pending step's 600 s means a new sign-in after it. These differ only in their message too, but a page that follows the contract gets only one side: on R5 and R6, 400 `BAD_REQUEST` (`TOTP_NOT_ENABLED` / `BACKUP_CODES_NOT_ENABLED`), an account whose factor `check` lists under I4, against `VALIDATION_ERROR` and `INVALID_JSON`, which a page that sends `routes.json`'s bodies never gets; on R9, `SETUP_NOT_STARTED`, `CODE_REQUIRED` and `CODE_NOT_ALLOWED`, which a page that follows R7's `totp` never gets.
- **Same answer.** Until a caller proves it, conditions whose answers would show whether an account, an invite, a session, a Google link or a route exists share one case, so one code, status and message, and one fragment on R13, and that case names no field that singles out one of its inputs: `INVALID_EMAIL_OR_PASSWORD` names neither `email` nor `password`. A caller proves an account with a right password (R4) or a Google email that passes the claim checks (R13), and an open invite with its token, which R7 answers with the invite's email. R2's `null` and R11's always-200 keep the same rule without an error body. One thing is past the rule: whoever holds a browser's `known_browser` cookie can confirm the email it is for, from which limit a try meets (Known browsers, R4). The groups (`errors.json`, `sameAnswer`):
  - `INVALID_EMAIL_OR_PASSWORD` (R4): no account has the email; a wrong password; an account with no password, a Google-only one included.
  - `INVALID_INVITE` (R7, R8, R9, R12): an unknown, expired, used or cancelled invite; an account already exists for its email; its role is no longer listed; its kind fails `kindAllowed`; a lost unique-email race at R9.
  - `INVALID_CODE` (R5, R16): a wrong code; a replayed code.
  - `NO_PENDING_STEP` (R5, R6, R15, R16): no valid `pending` cookie; a row that is missing, expired, of the wrong kind or unreadable; a removed user; a lost consume.
  - `SIGNED_OUT` (the account check, R14): no valid `session_token`; a session row that is missing or expired.
  - `SIGN_IN_INCOMPLETE` (R14): an account `roleOf` refuses; a session that owes a code; an account that owes a TOTP setup.
  - `NOT_FOUND` (pre-filter steps 1 and 2): a `Host` not in `allowedHosts`; a method or path off the table; a route whose feature is off.
  - `invite_invalid` (R13): an unknown, expired, used or cancelled invite; an invite race's loser.
  - `state_mismatch` (R13): no valid `state` cookie, or one that doesn't equal the query's `state`; a lost callback claim; a failed state check in Better Auth.
  - `link_session_ended` (R13): the link's session ended; it belongs to another user; it expired; it is older than 600 s.
  - `already_linked` (R13): the Google account is another user's; the account already has a Google account.
- **Past a proof** an answer may show what the caller proved. These show whether an account exists (`errors.json`, `sameAnswer.afterProof`):
  - R4, after a right password: its next-step shapes, `NOT_ALLOWED` and `TOTP_SETUP_UNAVAILABLE`.
  - R13's sign-in and sign-up branches, after the claim checks: `account_not_linked`, `not_allowed` and `totp_setup_unavailable` when an account has the Google account or its email, and `invite_required` and `signup_disabled` when none has.
- A 429 without a route case is `RATE_LIMITED` (`TOO_MANY_REQUESTS`), and a 500 without one is `INTERNAL_ERROR`; on TypeScript Locksmith adds them where Better Auth answers without a code.
- R13 answers with a redirect whose fragment carries the outcome (R13), never the query, so it reaches no server log.
- **Server failures:** a connection-class database error answers 503 `UNAVAILABLE`; any other failure without a route case answers 500 `INTERNAL_ERROR`. This holds on every route, inside Better Auth's own endpoints too, and on R3 (R3). A connection-class error is one where the database can't be reached or the connection breaks: it can't be opened, a wait for it or for a pool slot times out, the socket closes or resets, or Postgres answers SQLSTATE class `08`, `53300`, `57P01`, `57P02` or `57P03`.

### Headers

- Every answer carries `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- A 429 adds `X-Retry-After`: the whole seconds, rounded up, until the limit that refused lets a request through again, so at least 1. That is the end of the refusing window for a budget or a client share, `lastRequest` plus the window for a per-IP limit, and the end of the account's lock for `ACCOUNT_TEMPORARILY_LOCKED`. `TOO_MANY_SETUP_CODES` is the one 429 without it: the invite has ended, so no wait helps (`errors.json`, `codes.RATE_LIMITED`).
- No CORS headers.
- Redirects are bodiless 302s to `baseURL`'s origin.

### Body rule

- A request declares a body when it carries `Content-Length` or `Transfer-Encoding`. One that carries neither has a body when its body stream yields a byte, since HTTP/2 and HTTP/3 frame a body without either header. An adapter hands Locksmith the body stream as the server received it, or none; an empty stream is no body.
- A body needs `Content-Type: application/json` (optionally `; charset=utf-8`): a declared one even with `Content-Length: 0`, an undeclared one once a byte is read. An empty JSON-typed declared body reads as `{}`, and so does an undeclared empty stream of any type. Clients send `Content-Type: application/json` on every POST, R3 and R15 included.

### Times

Times in answers are written as JavaScript's `Date.toJSON` writes them: UTC with milliseconds.

### Client IP

- **Source:** `trustProxyHops` 0 is the socket address; N ≥ 1 is the Nth `X-Forwarded-For` entry from the right, strictly parsed; anything invalid is no IP. `auto` resolves once at startup: 1 when the `VERCEL` env var is non-empty, else 0. With hops ≥ 1, a request with no `X-Forwarded-For` logs `Locksmith: request without X-Forwarded-For while trustProxyHops=N` at most once a minute.
- **`canonical(ip)`:** IPv4 as written; IPv4-mapped IPv6 as IPv4, from any source; other IPv6 as 8 lowercase zero-padded groups; a zone id is invalid.
- **`subnet(ip)`:** IPv6 masked to /64.
- **Where each form goes:** `authEvent.ipAddress` is canonical or null; `rateLimit` keys, log buckets and `session.ipAddress` are the subnet (session: or `""`); with no IP, the key is `no-trusted-ip|…`.
- TypeScript hands the subnet form to Better Auth in one header, `x-locksmith-client-ip`, which it sets itself after dropping any incoming copy; Better Auth reads only that header.
- Vectors: `vectors/ip-normalize.json`.

### Cookies

- **Name** = `pre + cookiePrefix + "." + name`, Better Auth's rule, where `pre` is `__Secure-` when `baseURL`'s origin is https and `""` on http loopback.
- **Attributes:** `Path=/; HttpOnly; SameSite=Lax`, plus `Secure` on https. No `Domain` unless `relax.cookieDomain`.
- **Signing:** better-call's `encodeURIComponent(value + "." + base64(HMAC-SHA256(secret, value)))`, checked in constant time before any database read. A valid signature is exactly 44 characters and ends in `=`. It is compared as bytes: decoded as standard base64, with the 2 unused low bits of its 43rd character ignored as `atob` ignores them, so each signature has 4 accepted spellings. The signature covers the value only, not the name, so no cookie's name grants anything: what a pending cookie may do is decided by the kind stored in its row. Vectors: `vectors/cookie-signature.json`.
- **Parsing** follows better-call's rules: the header split at `;`, each `name=value` part's name and value trimmed, a value that starts with `"` cut by its first and last character, then percent-decoded (a `+` stays a `+`), or kept as sent when that fails, never an error (`vectors/known-browser.json`). Except that a name sent twice counts as an invalid cookie: no database read, and R3 expires the cookies.

| Cookie | Value | Max-Age |
|---|---|---|
| `session_token` | the session's token, signed | 86400, or `relax.sessionMaxAgeSeconds` (the session's lifetime), on every route that mints |
| `pending` | the pending row's unhashed identifier, signed | 600 |
| `state` | the OAuth state, signed | 300 (the state row lives 600 s) |
| `known_browser` | an account's tag, a device id, the cookie's expiry and the epoch, signed (Known browsers) | `knownBrowser.maxAgeDays` × 86400 |
| `session_data`, `dont_remember` | never set, only expired | — |

**Per-outcome Set-Cookie sets** (`routes.json`, `cookieSets`; shared as sets):

| Outcome | Sets | Expires |
|---|---|---|
| Session minted (R4 or R13 `done`; R5, R6, R9, R16 success) | `session_token`, `known_browser` | `pending`, `session_data`, `dont_remember` |
| Pending step made (R4, R13) | `pending` | `session_token`, `session_data`, `dont_remember` |
| First factor refused after it passed (the cases `NOT_ALLOWED` and `TOTP_SETUP_UNAVAILABLE`) | — | `session_token`, `session_data`, `dont_remember` |
| Pending step ended (tries used up, a lost consume) | — | `pending` |
| R3 with a cookie | — | `session_token`, `session_data`, `dont_remember`, and `pending` when one was sent |
| R12, R14 success | `state` | — |
| R13 once Better Auth's state check has passed | — | `state`, together with the outcome's own set |
| R13 before Better Auth's state check has passed (the cases `invalid_request`, `rate_limited`, every `state_mismatch`, and `server_error` for a database failure in the check), and the wrapper's `server_error` | — | — (no Set-Cookie at all) |

`known_browser` is in the session-minted set only with `knownBrowser.enabled`, and in no set that expires a cookie: sign-out and refusals leave it. No other answer writes a Set-Cookie. The request Better Auth sees never carries `dont_remember` or `session_data`.

## Pre-filter

Both branches, in this order:

| # | Check | Answer |
|---|---|---|
| 0 | The instance is off | 503 `UNAVAILABLE` (`NOT_CONFIGURED`) |
| 1 | `Host` not in `allowedHosts` (every method) | 404 `NOT_FOUND`; a log line at most once a minute |
| 2 | (method, path) not on the derived table: HEAD, OPTIONS, case, trailing slash, encoding, dot segments, a feature that is off | 404 `NOT_FOUND` |
| 3 | GET with `Content-Length > 0` or any `Transfer-Encoding`, or with neither and a body stream that yields a byte (read no further than the chunk that holds it) or fails | 400 `BAD_REQUEST` (`BODY_NOT_ALLOWED`) |
| 4 | POST with a body (Body rule): type not `application/json` (optional `charset=utf-8`), encoding not identity, more than 10240 bytes, or not strict JSON (bad UTF-8, a BOM, a duplicate key, trailing data, depth > 8, not an object) or a read that fails. A declared body's type, encoding and `Content-Length` are checked before it is read; an undeclared stream is read first, no further than the chunk that passes 10240 bytes, so a failed read of one is `INVALID_JSON` whatever its type | 415 `BAD_REQUEST` (`UNSUPPORTED_MEDIA_TYPE`), 415 `BAD_REQUEST` (`UNSUPPORTED_MEDIA_TYPE`), 413 `BAD_REQUEST` (`BODY_TOO_LARGE`), 400 `BAD_REQUEST` (`INVALID_JSON`) |
| 5 | POST: `Origin` missing or `null`; not `baseURL`'s origin and not in `extraTrustedOrigins`; or equal to `baseURL`'s origin with `Sec-Fetch-Site` present and not `same-origin`. `Referer` is never read. | 403 `FORBIDDEN` (`MISSING_OR_NULL_ORIGIN` / `INVALID_ORIGIN`) |
| 6 | The route's schema (`routes.json`: body keys, or a GET's query) | 400 `BAD_REQUEST` (`VALIDATION_ERROR`); R13: 302 `#error=sign_in_failed` (`invalid_request`) |
| 7 | Signature-only early answers: R2 and R14 need a valid `session_token` (else R2 answers `null`, R14 401 `SIGNED_OUT`); R3 needs a valid `session_token` or a valid `pending` (else `{success:true}`, with R3's cookie set when either name was sent); R5, R6, R15 and R16 need a valid `pending` (else 401 `SIGNED_OUT` (`NO_PENDING_STEP`)); R13 needs a valid `state` equal to the query's `state`. A name sent twice counts as no cookie. | the route's cookieless answer; R13: 302 `#error=sign_in_failed` (`state_mismatch`) |
| 8 | The route's own steps | per route |

- Steps 0-7 make no database query, write no row and are never written to the sign-in log.
- Steps 0-3 answer JSON on every route, R13 included.
- On TypeScript's Express adapter, a request stream already read (`req.readableDidRead || req.readableEnded`) answers 500 with the log line `Locksmith must be mounted before any body parser.`.
- On Kotlin, the effective forwarded-header strategy decides: `FRAMEWORK` turns Locksmith off; `WEB_SERVER` turns it off when `trustProxyHops` ≥ 1 and warns at 0; a `ForwardedHeaderFilter` wrapper on any request Locksmith answers turns it off. Each with a log line.

## Routes

On Better Auth's paths. TypeScript answers through Better Auth where it has the route; Kotlin answers every row itself, in the same shapes.

| Id | Method + path | On when | Success answer | Per-IP limit | Budget |
|---|---|---|---|---|---|
| R1 | `GET /methods` | always | `{signIn, signUp, twoFactor}` | none | none |
| R2 | `GET /get-session` | always | `{next:"done", account}` or `null` | none | none |
| R3 | `POST /sign-out` | always | `{success:true}` | 100 / 10 s | none |
| R4 | `POST /sign-in/email` | `signIn ∋ password` | a next-step shape | 3 / 10 s | signIn |
| R5 | `POST /two-factor/verify-totp` | `totpOn` | `{next:"done", account}` | 3 / 10 s | code |
| R6 | `POST /two-factor/verify-backup-code` | `totpOn` | `{next:"done", account}` | 3 / 10 s | code |
| R7 | `POST /register/check` | `passwordRedemption \|\| googleInvites` | `{email, methods, totp}` | 5 / 60 s | register |
| R8 | `POST /register/start` | `passwordRedemption && inviteTotp` | `{next:"setup", qr, key}` | 5 / 60 s | register |
| R9 | `POST /register/finish` | `passwordRedemption` | `{next:"backup-codes", codes}` with TOTP, else `{next:"done", account}` | 5 / 60 s | register |
| R10 | retired | — | Google invites ride R12's `additionalData.invite` | — | — |
| R11 | `POST /sign-up/request` | `signUp ∋ password` | `{}`, always 200 | 3 / 60 s | signUp |
| R12 | `POST /sign-in/social` | `signIn ∋ google` | `{url}` | 10 / 60 s | social |
| R13 | `GET /callback/google` | `signIn ∋ google` | 302 | 10 / 60 s | social |
| R14 | `POST /link-social` | `linkOn` | `{url}` | 10 / 60 s | social |
| R15 | `POST /totp-setup/start` | `setupOn` | `{next:"setup", qr, key}` | 5 / 60 s | none |
| R16 | `POST /totp-setup/finish` | `setupOn` | `{next:"backup-codes", codes}` | 5 / 60 s | setup |

- `routes.json` is the only source of these numbers. A per-IP key is `<subnet or no-trusted-ip>|<route path>`, the path relative to `basePath`.
- **R1** answers `{"signIn":[…],"signUp":[…],"twoFactor":[…]}`, each list in a fixed order: `signIn` ⊆ `["password","google"]`, `signUp` ⊆ `["invite","password","google"]`, `twoFactor` is `["totp"]` or `[]`. It says what the site offers, not who must use TOTP. No database, no cookies.
- **R2** runs the account check (Session and 2FA). It answers `{next:"done", account}` on success; `null`, Better Auth's signed-out shape, on the account check's cases `SIGNED_OUT`, `NOT_ALLOWED`, `TWO_FACTOR_REQUIRED` and `TWO_FACTOR_SETUP_REQUIRED`; and 503 `UNAVAILABLE` when the database can't be reached, so a lost database never looks like a sign-out. R2 has no per-IP limit, so it writes no `rateLimit` row.
- **R3** deletes the session row named by a valid `session_token` and the pending row named by a valid `pending`, either one alone included, then answers `{success:true}` with the R3 cookie set. A connection-class error answers 503 `UNAVAILABLE`, any other failure 500 `INTERNAL_ERROR`; neither row is ever left live behind a 200. With no `session_token` and no `pending` cookie it answers `{success:true}` with no Set-Cookie. It never expires `known_browser`, so a signed-out browser stays known (Known browsers).
- The today profile (`{"siteName":"Acme"}`, an owner, `totp()`) derives exactly R1-R9.
- **Never routed** (pre-filter step 2 answers 404 before Better Auth sees the request): Better Auth's `/sign-up/email`, every `/two-factor/*` path other than R5 and R6, `/change-*`, `/update-*`, `/delete-user`, `/revoke-*`, password reset, `/verify-email`, `/send-verification-email`, token routes, `/list-accounts`, `/unlink-account`, `/error`, `/ok`, `POST /callback/*`, `GET /callback/<any provider but google>`, and every other path Better Auth serves (`routes.json`, `neverRouted`).

## The next-step layer and the pending step

### Next-step shapes

Every sign-in and sign-up answer names the next screen. The JSON answers of R4, R5, R6, R8, R9, R15, R16 and R2's signed-in form are one of:

| Shape | When | Cookies |
|---|---|---|
| `{"next":"code"}` | Only after a correct first factor, with the TOTP module on, for an account that `hasFactor` | sets `pending` |
| `{"next":"setup","qr":…,"key":…}` | A factorless account whose role needs TOTP, where setup is offered (R4, R8, R15) | sets `pending` (R4); R8 and R15 set nothing |
| `{"next":"backup-codes","codes":[10 × "xxxxx-xxxxx"]}` | R9 with TOTP, R16 | sets `session_token` and `known_browser` |
| `{"next":"done","account":Account}` | The sign-in or sign-up is complete | sets `session_token` and `known_browser` (R2 sets nothing) |

- `qr` is the `otpauth://` URI for the page to draw; `key` is the URI's secret, for typing.
- `Account` is the public part of the account check: exactly `{email, emailVerified, role, roleLabel, twoFactorEnabled, methods, session: {createdAt, expiresAt, twoFactorVerified}}`. `methods` lists what the account can sign in with now: `password` when it has a `credential` account row with a password and `signIn ∋ password`, then `google` when it has a Google account row and `signIn ∋ google`. So it is `[]`, `["password"]`, `["google"]` or `["password","google"]`.
- Start answers are not screens: R12 and R14 answer `{url}`, R11 `{}`, R7 `{email, methods, totp}`, R3 `{success:true}`.
- **No body carries a token. A session cookie is set only with `done` or `backup-codes`** (R13: only with its done and link-done redirects).

### R13's redirects and fragment codes

R13 always answers a 302 carrying the same outcome:

| Outcome | `Location` |
|---|---|
| done | `pages.afterSignIn` |
| code, setup | `pages.signIn#next=code`, `pages.signIn#next=setup`. For setup the page calls R15 for `qr` and `key`. |
| error | `pages.signIn#error=<code>&message=<enc(message)>` |
| link done | `pages.afterSignIn#linked=google` |
| link error, the flow known to be a link | `pages.afterSignIn#error=<code>&message=<enc(message)>`, except that on TypeScript a link race's loser lands on `pages.signIn#error=server_error` (Races) |
| state unknown, link or not | `pages.signIn#error=sign_in_failed` (`state_mismatch`) |

Every `Location` is `baseURL`'s origin + the page + the fragment. Better Auth's own error page is never used.

**Fragment codes** are lowercase, from one list (`errors.json`, `fragments`): `access_denied`, `not_allowed`, `link_failed`, `rate_limited`, `server_error`, `sign_in_failed`. Each error outcome is a case, which gives the code and the message:

| Code | Cases |
|---|---|
| `access_denied` | `access_denied` |
| `not_allowed` | `signup_disabled`, `invite_required`, `invite_invalid`, `invite_email_mismatch`, `email_not_verified`, `unsupported_email`, `wrong_domain`, `account_not_linked`, `not_allowed`, `totp_setup_unavailable` |
| `link_failed` | `already_linked`, `email_does_not_match`, `link_session_ended` |
| `rate_limited` | `rate_limited` |
| `server_error` | `server_error` |
| `sign_in_failed` | `invalid_request`, `state_mismatch`, `oauth_failed` |

An error fragment is `error=<code>&message=<enc(message)>`, in that order, with its case's message and `enc` = `encodeURIComponent`: each UTF-8 byte as `%XX` in upper-case hex, except `A`-`Z`, `a`-`z`, `0`-`9` and `-_.!~*'()`. `errors.json` writes each case's fragment in full. A fragment message has no placeholder, so a fragment never carries an email or a token. Where this text writes `#error=<code>`, the message comes with it.

Anyone can write a link with any fragment. So a page shows a fragment's message only when it is one `errors.json` pins for that code, and only as text; otherwise it ignores the message.

On TypeScript the layer turns the `?error=` code Better Auth redirects with into one of these cases (`errors.json`, `betterAuthErrors`). When the request's own query carried `error`, Better Auth sees neither `error` nor `code` (step 1), so it runs only its state check: a code from that check is mapped as below, and its `no_code` means the check passed and step 5's rule for Google's error decides. So a crafted `error=` can't pick a fragment. Otherwise a code that is a case is that case: Locksmith's own hooks raise only cases, and Better Auth raises `state_mismatch`, `email_does_not_match` and `account_not_linked` itself. The rest map onto cases, and so onto the codes above: `state_security_mismatch` → `state_mismatch`; `state_not_found` → `state_mismatch`; `state_invalid` → `state_mismatch`; `invalid_code` → `oauth_failed`; `unable_to_get_user_info` → `oauth_failed`; `email_not_found` → `unsupported_email`; `account_already_linked_to_different_user` → `already_linked`; `unable_to_create_user` → `server_error`; `unable_to_create_session` → `server_error`; `internal_server_error` → `server_error`; `unable_to_link_account` → `link_session_ended` on a link and `server_error` on a sign-in; anything else → `oauth_failed`.

### The first factor's finish

`finishFirstFactor(firstFactor)` runs after every first factor that ended with a new session: R4, and R13 in its sign-in, sign-up and invite branches.

1. Read the user's `role` and `twoFactorEnabled`, and whether a `twoFactor` row exists, **from the database** in one query, never from the request's in-memory user.
2. Delete the browser's previous session: the one named by a validly signed incoming `session_token`, if it isn't the new one.
3. Decide:

| Case | Answer |
|---|---|
| `roleOf` null | end the new session → 403 `FORBIDDEN` (`NOT_ALLOWED`) / `#error=not_allowed` |
| the TOTP module off | keep the session, marker false → `done` |
| `hasFactor` | end the new session, make a pending row of kind `code` → `{next:"code"}` |
| no factor, `totpRequired(role)`, `offerSetup(firstFactor)` | end the new session, make a pending row of kind `setup` with a new encrypted secret and backup codes → `{next:"setup", qr, key}` |
| no factor, `totpRequired(role)`, no setup | end the new session → 403 `FORBIDDEN` (`TOTP_SETUP_UNAVAILABLE`) / `#error=not_allowed` (`totp_setup_unavailable`); the operator's fix is `locksmith totp enroll` |
| otherwise | keep the session, marker false → `done` |

"End the new session" deletes its row and expires its cookie (the first-factor-refused or pending-made set). Its token never leaves the server.

### The pending row

One `verification` row per pending step (`vectors/pending-rows.json`):
- `identifier` = `pending:` + 20 letters and digits, stored hashed: `base64url-nopad(SHA-256(UTF-8 identifier))`;
- `value` = strict JSON `{"kind":"code"|"setup","userId":…,"firstFactor":"password"|"google","tries":0-5}`, plus, for `setup` only, `"setup":{"secret":<encrypted>,"backupCodes":<encrypted>}`;
- `expiresAt` = now + 600 s;
- the `pending` cookie's signed value is the unhashed identifier.

Who may consume it:
- R5 and R6 accept only `kind: "code"`; R15 and R16 only `kind: "setup"`. Each also checks the `pending:` prefix and that the user still exists.
- R15 and R16 re-read `twoFactorEnabled` and the `twoFactor` row inside their transaction and refuse with 409 `CONFLICT` (`TOTP_ALREADY_ENABLED`) when a factor exists. A pending row never lets a TOTP account enroll a new key.
- `tries` is updated by compare-and-swap on `value`. A request that finds all five used ends the row: it is deleted, `pending` expired, and the answer is 401 `SIGNED_OUT` (`TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE`). So on R5, R6 and R16 alike the fifth wrong code still answers `INVALID_CREDENTIALS`, and the next request `SIGNED_OUT`.
- A cookie whose row is missing, expired, of the wrong kind, unreadable, or for a removed user: 401 `SIGNED_OUT` (`NO_PENDING_STEP`).

### R4 `POST /sign-in/email`

- Body: exactly `{email, password}`; any other key is 400 `BAD_REQUEST` (`VALIDATION_ERROR`) at step 6.
- Order:
  1. The account email rule (Emails) → 400 `BAD_REQUEST` (`INVALID_EMAIL`); then a password longer than `password.maxLength` UTF-16 units → 400 `BAD_REQUEST` (`PASSWORD_TOO_LONG`). No database, no budget spent.
  2. Class A: the client share, then the signIn budget, then the per-IP limit; or, with a valid `known_browser` cookie of the body email's account, the signIn reserve of that account and the cookie's device, then that account's signIn share, then the signIn reserves' cap, then the per-IP limit, and as without the cookie when the reserve, the account's share or the cap can't take the try (Known browsers).
  3. The password check. A miss (no user, a Google-only user, a credential row with no password) is 401 `INVALID_CREDENTIALS` (`INVALID_EMAIL_OR_PASSWORD`) after a dummy hash.
- On a right password a session is minted, and `finishFirstFactor("password")` decides. `next:"code"` only ever follows a correct password.
- **Log account:** `owner` when the body email, ASCII-lowercased and not trimmed (Emails), is `owner.email`, on every logged R4 answer; otherwise the role on success, else null.

### R5 and R6: the code checks

Class B, in this order:
1. The `pending` cookie's signature (step 7), then the per-IP limit, then the pending row (`kind: "code"`) and its user.
2. `factorUsable`, else 400 `BAD_REQUEST` (`TOTP_NOT_ENABLED` / `BACKUP_CODES_NOT_ENABLED`). R6 refuses `verified = false` rows too.
3. The account's lock, which always applies, whatever the route or cookie.
4. Decrypt the stored secret or codes. On failure: 500 `INTERNAL_ERROR`, nothing counted, one value-free log line by role.
5. Take one of the pending row's 5 tries; none left ends the row (above).
6. The client share, then the code budget. A refusal here gives the try back, so a budget 429 costs no try.
7. The account slot (10 wrong codes → a 900 s lock). A slot that can't be taken gives the try, the budget and the share back, then 429 `RATE_LIMITED` (`ACCOUNT_TEMPORARILY_LOCKED`).
8. Check the code (T−1, T, T+1); `step` is the latest step it matches. A right TOTP code is accepted only through `UPDATE … "lastAcceptedStep" = step, "verified" = true WHERE … ("lastAcceptedStep" IS NULL OR "lastAcceptedStep" < step)`, so a replayed code is refused. A wrong or replayed code is 401 `INVALID_CREDENTIALS` (`INVALID_CODE`); a wrong backup code 401 `INVALID_CREDENTIALS` (`INVALID_BACKUP_CODE`). A right code gives the budget and share back, consumes the pending row and mints a session with the marker true. Two right codes on one row (a TOTP code and a backup code) both pass their checks, but only one consume wins: the loser answers 401 `SIGNED_OUT` (`NO_PENDING_STEP`) with `pending` expired and mints nothing.

- R6 compares in constant time against every stored code and writes the rest back by compare-and-swap; a lost race is 409 `CONFLICT` (`BACKUP_CODE_CONFLICT`). It leaves `lastAcceptedStep` alone.
- `trustDevice` and `disableSession` are unknown keys → 400 `BAD_REQUEST` (`VALIDATION_ERROR`).
- A live session cookie on the request changes nothing.

### R7, R8, R9: invites

- 401 `INVALID_CREDENTIALS` (`INVALID_INVITE`) covers every failure of the invite itself: unknown, expired, used or cancelled; an account already exists for its email; its role is no longer listed; its kind fails `kindAllowed`.
- **R7** answers `{email, methods: methods(kind), totp}`, where `totp` = `totpRequired(invite.role)`: it tells the page whether a password redemption goes through R8 first.
- **R8** answers `{next:"setup", qr, key}` and stores the encrypted setup in the invite row. For an invite whose role needs no TOTP it answers 403 `FORBIDDEN` (`TOTP_NOT_REQUIRED`) and stores nothing. A concurrent write is 409 `CONFLICT` (`INVITE_BUSY`).
- **R9** `{token, password, code?}`; `code` is optional in the schema (6 digits when sent), because the schema step can't know the invite's role. It needs `password ∈ methods(kind)`, else 403 `FORBIDDEN` (`METHOD_NOT_ALLOWED`). After the invite is read, in this order:
  - the role needs TOTP and R8 never ran → 400 `BAD_REQUEST` (`SETUP_NOT_STARTED`);
  - the role needs TOTP and `code` is missing → 400 `BAD_REQUEST` (`CODE_REQUIRED`);
  - the role needs no TOTP and `code` is sent → 400 `BAD_REQUEST` (`CODE_NOT_ALLOWED`).

  None of these uses up the invite or counts a wrong code. Then the password rules, 400 `BAD_REQUEST` (`PASSWORD_TOO_SHORT`, `PASSWORD_TOO_LONG`), and one transaction that consumes the invite (else 409 `CONFLICT` (`INVITE_BUSY`)), checks the code (a wrong one writes `wrongCodes + 1` and answers 401 `INVALID_CREDENTIALS` (`INVALID_SETUP_CODE`); the one that reaches `invites.wrongCodes` ends the invite with 429 `RATE_LIMITED` (`TOO_MANY_SETUP_CODES`)), and creates the account: `role` = the invite's, `emailVerified = true`, `name` = the role label, and, when the role needs TOTP, the verified factor with `lastAcceptedStep`. A unique-email race is 401 `INVALID_CREDENTIALS` (`INVALID_INVITE`). R9 then mints a session, marker true with TOTP, and answers `{next:"backup-codes", codes}`; without TOTP it answers `{next:"done", account}` with a marker-false session.
- Invite rows: `vectors/invite-rows.json`. An invite link is `baseURL`'s origin + `pages.signIn` + `#invite=` + the token; the token travels only in the fragment and in POST bodies.

### R11 `POST /sign-up/request`

Always 200 `{}`, no sooner than 2000 ms after arrival, whatever happened. The per-email slot key is `sign-up|mail|<base64url-nopad HMAC-SHA256(secret, "sign-up:" + email)>|<endMs>`, the email lowercased, `endMs` the next 600 s clock boundary. An email that fails the new-email rule sends nothing. With the slot taken: an existing account gets a "you already have an account" mail with no link; the owner email gets nothing; an open operator or owner invite is never replaced; otherwise a `self` invite (`signUpRole`, `selfInviteMinutes`) is created or replaced and its link mailed.

### R12 and R14: the Google start

- **Bodies** (step 6): R12 exactly `{provider:"google"}` or `{provider:"google", additionalData:{invite:<32 letters and digits>}}`; R14 exactly `{provider:"google"}`. Any other key, `callbackURL`, `errorCallbackURL`, `newUserCallbackURL`, `disableRedirect`, `idToken`, `scopes`, `loginHint` and `requestSignUp` included, is 400 `BAD_REQUEST` (`VALIDATION_ERROR`), and so is an `additionalData` that isn't a plain object.
- **R12 with an invite:** the invite must be open and `kindAllowed(kind)` (else 401 `INVALID_CREDENTIALS` (`INVALID_INVITE`)), with `google ∈ methods(kind)` (else 403 `FORBIDDEN` (`METHOD_NOT_ALLOWED`)). The owner's email comes in only through an owner invite. The raw invite token never reaches the state row: only a sealed copy does.
- **R14:** the account check must pass with the marker true where the module and a factor apply. Its cases `SIGNED_OUT` and `UNAVAILABLE` answer as themselves; any other refusal is 403 `SIGN_IN_INCOMPLETE`. Then the session must be at most 600 s old (else 403 `SIGN_IN_INCOMPLETE` (`SESSION_NOT_FRESH`)), and the account must have no Google account yet (else 409 `CONFLICT` (`GOOGLE_ALREADY_LINKED`)).
- **The authorization URL** is `https://accounts.google.com/o/oauth2/v2/auth` with `response_type=code`, `client_id`, `state`, `scope=email profile openid`, `redirect_uri`, `login_hint` (the invite's or the session's email), `prompt=select_account`, `code_challenge_method=S256`, `code_challenge` and `include_granted_scopes=true`; no `nonce` and no `hd`. `redirect_uri` = `baseURL`'s origin + `basePath` + `/callback/google`, so one Google console entry serves either branch.
- **State:** a `verification` row for 600 s and the signed `state` cookie for 300 s. Each branch keeps its own row payload.
- Every callback target is set by the server from `pages.*`; client values are refused.
- **Limits** (class A): the client share and the social budget, or with a valid `known_browser` cookie the social reserve of its account and device, its account's social share and the social reserves' cap, then the per-IP limit, and as without the cookie when the reserve, the account's share or the cap can't take the request (Known browsers).

### R13 `GET /callback/google`

Always a 302. In order:
1. **Query** (step 6, before anything parses it). The raw query is read as `vectors/callback-query.json` describes: at most 4096 characters; a listed key (`code`, `state`, `error`, `error_description`, `scope`, `authuser`, `prompt`, `hd`, `iss`) twice, or a listed value that isn't form-encoded UTF-8, is `sign_in_failed` (`invalid_request`); unlisted raw keys are ignored, so `co%64e` is unknown; neither `code` nor `error` is `sign_in_failed` (`invalid_request`); with both, `error` wins. On TypeScript the request Better Auth sees carries a query rebuilt from the listed keys the reader kept, and nothing else, so Better Auth reads the same `code` and `state`; when the query carried `error`, it also drops `error`, `error_description` and `code` (R13's redirects and fragment codes).
2. **State, signature only** (step 7). The signed `state` cookie must verify and equal the query's `state`, else `sign_in_failed` (`state_mismatch`). No database.
3. **Limits** (class A): the client share, the social budget, then the per-IP limit, or with a valid `known_browser` cookie the social reserve of its account and device, its account's social share and the social reserves' cap, then the per-IP limit, and as without the cookie when the reserve, the account's share or the cap can't take it (Known browsers); else `rate_limited`.
4. **Claim**: the callback reserves `oauth-callback:<state>` with a first-writer-wins insert on a fixed primary key, so one callback per state is finished. The loser gets `sign_in_failed` (`state_mismatch`).
5. **Better Auth's state check, Google's error, the exchange,** in that order. A failed state check is `sign_in_failed` (`state_mismatch`) whatever the query's `error` says, and a database failure in it is `server_error`. Past it, Google's `access_denied` → `access_denied`; any other Google error → `sign_in_failed` (`oauth_failed`); an exchange error → `sign_in_failed` (`oauth_failed`). One 10 s deadline bounds the whole callback.
6. **ID-token claims** (Google claims). No signature check.
7. **Decide** (Google decisions), for a new user inside the user-and-account transaction.
8. **Finish:** `finishFirstFactor("google")` for sign-in, sign-up and invite; the link outcome for links.
9. **The wrapper** turns any 5xx, any unexpected throw and the 10 s deadline into `pages.signIn#error=server_error`, and a 429 into `#error=rate_limited`, with no Set-Cookie.

**Races.** One Google row per `(providerId, accountId)` and per `(userId, providerId)`, by migration 0005's unique indexes, and one user per email. A race's loser answers the settled outcome, `server_error`, or, in an invite race only, `not_allowed` (`invite_invalid`). A link race's loser may land on `pages.afterSignIn` or on `pages.signIn#error=server_error`. The contract pins the rows: exactly one. A retry gets the settled answer.

**Accepted:** if session creation fails after the user is made, the user exists, the invite is spent and the browser sees `server_error`; signing in with Google again reaches the normal next step.

**Link freshness.** Freshness (`now − session.createdAt ≤ 600 s`) is checked at R14 and again at the callback. A session that ended, belongs to another user, has expired or is older than 600 s at the callback → `link_failed` (`link_session_ended`), and no Google row.

### R15 and R16: setup

- **R15** (cookie, per-IP limit, then the pending row of kind `setup`) answers `{next:"setup", qr, key}` from the row. It makes no new secret, so a reload shows the same key.
- **R16**, class C:
  1. the cookie, the per-IP limit, the client share, then the setup budget;
  2. the pending row (kind `setup`) and its user, else 401 `SIGNED_OUT` (`NO_PENDING_STEP`);
  3. take one of the row's 5 tries by compare-and-swap, which commits on its own; none left ends the row;
  4. check the code against the row's secret: a wrong code is 401 `INVALID_CREDENTIALS` (`INVALID_CODE`), and only the try count changed;
  5. only on a right code, one transaction: consume the row (a lost consume → 401 `SIGNED_OUT` (`NO_PENDING_STEP`), `pending` expired, as on R5 and R6); re-check that no factor exists (else 409 `CONFLICT` (`TOTP_ALREADY_ENABLED`)); insert the verified row with `lastAcceptedStep`; set `twoFactorEnabled = true`; delete every other session of the user;
  6. give the budget and share back.

  R16 then mints one session, marker true, and answers `{next:"backup-codes", codes}`.

## Google claims

No signature check on Google's ID token, on either branch: a token fetched straight from Google's token endpoint over TLS, with the client secret, is trusted. There is no JWKS fetch.

The checks, on the decoded payload, on every Google path (an already-linked sign-in included); the first that fails names the case, and so the fragment code (`vectors/google-claims.json`). First, an `email` that isn't a non-empty string → `not_allowed` (`unsupported_email`), before any rule below. On TypeScript Locksmith checks this before Better Auth uses the user info; `email_not_found` → `unsupported_email` is only a fallback. Then, in this order:
1. `email_verified === true`, a JSON boolean → else `not_allowed` (`email_not_verified`). The string `"true"` is refused.
2. The email is plain printable ASCII (`^[\x21-\x7e]+$`) and passes the account email rule → else `not_allowed` (`unsupported_email`). A Kelvin sign would otherwise lowercase to `k`.
3. With `google.hostedDomain` set, `hd` is a string equal to it → else `not_allowed` (`wrong_domain`). Locksmith checks `hd` itself and doesn't send one.
4. `sub` is 1-255 printable ASCII characters other than space (`^[\x21-\x7e]{1,255}$`) → else `sign_in_failed` (`oauth_failed`).
5. When a user is created without an invite, Google is authoritative for the email (its domain, lowercased, is `gmail.com` or `googlemail.com`, or the token carries `hd` as a non-empty string) unless `relax.googleSignUpAnyVerifiedEmail` → else `not_allowed` (`signup_disabled`).

Each pattern matches the whole string, so a line break at the end fails it. An ID token that doesn't decode to a JSON object → `server_error`. Only the payload segment is read: the header and the signature never are. A payload with a duplicate key is not shared behaviour.

### Google decisions

| Branch | Rule | Outcome |
|---|---|---|
| Sign-in | `(google, sub)` exists → that user (`roleOf` null → `not_allowed`). The email exists without a Google link → `not_allowed` (`account_not_linked`), never an implicit link. | `finishFirstFactor` |
| Invite | Unseal the state's invite, re-read it, compare emails (plain ASCII, so lowercasing is safe), and consume it in the same transaction. Else `not_allowed` (`invite_invalid` / `invite_email_mismatch`), with nothing written and the invite still open. | a user with `role` = the invite's, then `finishFirstFactor` |
| Sign-up | `signUp ∋ google`, not the owner email, and claim 5 → `signUpRole`; else `not_allowed` (`invite_required` on an invite-only site, else `signup_disabled`) | a user with `role = signUpRole`, then `finishFirstFactor` |
| Link | The link's session is live, the state's user and at most 600 s old (else `link_failed` (`link_session_ended`)); the claim checks; the email equals the session's (else `link_failed` (`email_does_not_match`)); `(google, sub)` isn't another user's (else `link_failed` (`already_linked`)); the user has no Google account yet (else `link_failed` (`already_linked`)) | `pages.afterSignIn#linked=google` |

Rows written on both branches: `account.providerId = "google"`, `accountId = sub`; **no tokens**: every token column, both expiries and `scope` are null, also after a later sign-in and a repeated link. A new user gets `emailVerified = true`, `name` = the role label and `image` = null, never Google's name or picture.

## Budgets and keys

| Budget | Default per minute / per hour | Per-client share per hour (per /64) | Known-browser reserve per hour (per account and device) | Known-browser share per hour (per account) | Covers |
|---|---|---|---|---|---|
| signIn | 20 / 40 | 10 | 10 | 20 | R4 |
| register | 10 / 30 | 8 | none | none | R7-R9 |
| code | 10 / 60 | 15 | none | none | R5, R6 (a right code gives back its budget and share) |
| setup | 10 / 30 | 8 | none | none | R16 (a right code gives them back) |
| signUp | 10 / 30 | 8 | none | none | R11 |
| social | 20 / 100 | 25 | 25 | 50 | R12-R14 |

Windows are clock minutes and hours, UTC.

**Orders.** In each class a refusal at one step spends nothing at the later ones.
- **Class A** (R4, R7-R9, R11, R12, R14, and R13 after its signature-only state check): client share → global budget → per-IP limit. A request that a valid known_browser cookie puts on a reserve (Known browsers: on R4 a cookie of the body email's account, on R12-R14 any account's) takes the reserve of its account and device → its account's share → the reserves' cap → per-IP limit instead, and spends no client share and no global budget. When the reserve, the account's share or the cap refuses, it takes client share → global budget → per-IP limit, as without the cookie, and spends nothing of the reserve or the account's share: a refusal of the account's share gives the reserve's slot back, and a cap refusal gives both slots back.
- **Class B** (R5, R6): the cookie signature, the per-IP limit, the pending row and one of its tries, then client share → code budget; a share or budget refusal gives the try back.
- **Class C** (R16): the cookie signature, the per-IP limit, client share → setup budget, then the row, one try, the code, and only after a right code the transaction. R15 has no budget: cookie, per-IP limit, then its row.

**Keys in `rateLimit`** (MUST, so limits carry across a switch):

| Kind | Key | `lastRequest` |
|---|---|---|
| Global budgets | `global\|<name>\|minute\|<endMs>`, `global\|<name>\|hour\|<endMs>`; names `/sign-in/email`, `/register`, `/two-factor`, `/totp-setup`, `/sign-up`, `/social` | window end |
| Client share | `client\|<name>\|<subnet or no-trusted-ip>\|<hourEndMs>` | window end |
| Known-browser reserves | `known\|<name>\|<tag>:<deviceId>\|<hourEndMs>`; names `/sign-in/email`, `/social` | window end |
| Known-browser accounts' shares | `known\|<name>\|<tag>\|<hourEndMs>`; names `/sign-in/email`, `/social` | window end |
| Known-browser reserves' cap | `known\|<name>\|all\|<hourEndMs>`; names `/sign-in/email`, `/social` | window end |
| Per IP | `<subnet or no-trusted-ip>\|<route path>` | the last allowed request |
| Slots | `sign-in-log\|counted-rows\|<hourEnd>`, `sign-in-log\|wrong-code\|<hourEnd>`, `sign-in-log\|prune\|<hourEnd>`, `sign-up\|mail\|<hmac>\|<endMs>` | window end |

**Algorithms.**
- Slots: `UPDATE … count + 1 WHERE key = ? AND count < max`, then read, then insert, retrying once.
- Per IP (Better Auth 1.7.32's database path): reset when `now − lastRequest ≥ window`, and on each reset delete every `rateLimit` row with `lastRequest < now − W`, where **W = max(10, 60, every per-IP window in `routes.json`)** seconds; refuse when `count ≥ max`; else `count + 1, lastRequest = now`. Budget and slot rows store their window end, a future time, so a reset never deletes a live one.
- **Hourly prune** (whoever takes the `prune` slot): `authEvent` rows older than 90 days, and expired `verification` rows (invites, pending steps, OAuth state, callback claims). On Kotlin with OIDC, also expired OIDC token rows, and `oidcCode` rows an hour after they expire.

### Known browsers

A browser that has signed in before keeps signing in when strangers use up a shared budget, while its reserve, its account's share and the reserves' cap have room: OWASP's device cookie, tied to the account and to the device. Each account and device has a reserve of its own: the account is the cookie's `<tag>`, and the device is the browser that holds the cookie, named by its `<deviceId>`. All of an account's reserves together take at most the account's share. The cookie only ever adds: a request that sends one is never refused where it would pass without it. It is on unless `knownBrowser.enabled` is false; then Locksmith never sets `known_browser` and ignores one a request sends. That revokes nothing: set back to true, every valid cookie counts again. Raising `knownBrowser.epoch` revokes them, and so does a new `secret` (The secret).

- **Set.** Every answer that mints a session sets `known_browser` with `session_token` (the session-minted set), with a new expiry, so a browser holds one, for the account that last signed in on it. Its Max-Age is `knownBrowser.maxAgeDays` × 86400. No outcome expires it: R3 and every refusal leave it, so a signed-out browser stays known. Lowering `knownBrowser.maxAgeDays` shortens only the cookies minted after.
- **Re-mint.** A mint keeps the `<deviceId>` of the `known_browser` cookie the request sends when that cookie is valid (below) and its tag is the tag of the new session's account. Every other mint draws a new `<deviceId>`: with no cookie, or one that is invalid, expired, of another epoch or for another account. So a browser keeps its device, and its reserve, while it signs in to the same account before its cookie expires, and a browser that signs in to another account is a new device of that account. A new device at every mint would give every sign-in a reserve of its own. So every route that mints reads the cookie (`routes.json`, `reads`).
- **Value:** `<tag>.<deviceId>.<expiresAt>.<epoch>`. `<tag>` = `base64url-nopad(HMAC-SHA256(K, email))`, under the tag's own key `K` = `HMAC-SHA256(secret, "known-browser:" + epoch)`, `epoch` being `knownBrowser.epoch` in decimal and `email` the account's email ASCII-lowercased (Emails). A cookie's signature is keyed by `secret` itself (Cookies), so no tag is one; and `K` would be the signature of the value `known-browser:<epoch>`, which no answer signs. `<deviceId>` is `base64url-nopad` of 16 bytes from a CSPRNG, kept or drawn at each mint (Re-mint) and compared as text. `<expiresAt>` is the mint time plus `knownBrowser.maxAgeDays` days, in epoch milliseconds, as 13 decimal digits. `<epoch>` is `knownBrowser.epoch` in decimal. The value is signed as every cookie is (Cookies), so it is checked with no database read. It holds no token, user id or email, and without `secret` no one can work out the tag of an email. Both branches write it byte for byte, the drawn `<deviceId>` aside (`vectors/known-browser.json`).
- **Valid** means: sent once (a name sent twice is no cookie), a signature that verifies, a value that matches `^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{22}\.[1-9][0-9]{12}\.[1-9][0-9]{0,8}$`, now < `<expiresAt>`, and `<epoch>` equal to `knownBrowser.epoch`. Anything else counts as no cookie: never an error, and never another answer. A second copy, such as one left with the old `Domain` after `relax.cookieDomain` changes or one a sibling host sets, makes the browser unknown until that copy's own Max-Age ends, since a mint rewrites only the copy with its own `Domain` and `Path`; it takes the reserve away and gives none.
- **R4:** a valid cookie whose tag is the tag of the body's email, ASCII-lowercased once it passes the account email rule, puts the try on the reserve of that account and the cookie's device: the key `known|/sign-in/email|<tag>:<deviceId>|<hourEndMs>`, at most `limits.signIn.knownBrowserPerHour` per clock hour, then the account's share, then the cap, then the per-IP limit. It spends no client share and no signIn budget. Every other request, one with a valid cookie for another email included, takes class A as without the cookie. A try past the limit steps gets the answer it would get without the cookie. Which limit it meets is not hidden: whoever can send a browser's cookie can confirm the email it is for, one guess per try, since only that email spends the reserve and any other spends the client share. That shows only the cookie's own account, to someone who holds its cookie.
- **R12, R14, and R13 after its signature-only state check:** a valid cookie, whichever account its tag is, puts the request on the social reserve of that account and the cookie's device: the key `known|/social|<tag>:<deviceId>|<hourEndMs>`, at most `limits.social.knownBrowserPerHour` per clock hour, then the account's share, then the cap, then the per-IP limit, in place of the client share and the social budget.
- **The account's share.** All of one account's reserves of a budget together take at most `limits.<budget>.knownBrowserPerAccountPerHour` per clock hour, in the key `known|<name>|<tag>|<hourEndMs>`: 20 for signIn and 50 for social by default. A request takes its reserve first, then its account's share, so a reserve that is used up spends none of the account's share. When the account's share refuses, the request gives the reserve's slot back, `UPDATE … count − 1 WHERE key = ? AND count > 0` on the key it took, before it goes on. So one browser's cookie, or a copy of it, spends at most its reserve of the account's share, and the account's other devices keep the rest: at the defaults a reserve is half the account's share, so copies of two devices' cookies can use it up, and then every device of the account takes class A until the hour ends. No rule ties the account's share to the reserve or the cap: below `knownBrowserPerHour` it binds before the reserve does, and above `knownBrowserTotalPerHour` the cap binds first. By default the cap follows `perHour` and the account's share doesn't, so a site that lowers `perHour` or the cap should lower the account's share with it: at the cap or above, one account can use the cap up.
- **The cap.** All of a budget's reserves together take at most `limits.<budget>.knownBrowserTotalPerHour` per clock hour, in the key `known|<name>|all|<hourEndMs>`. No two of the three kinds of key can be the same: `<tag>:<deviceId>` has 66 characters and `<tag>` 43 with no `:`, and neither is `all`. The cap defaults to the budget's `perHour`: 40 for signIn and 100 for social. A request takes its reserve first, then its account's share, then the cap, so a reserve or an account's share that is used up spends none of the cap. When the cap refuses, the request gives back the slot it took of the account's share, then the reserve's, the same way, before it goes on. So, while the signIn budget is on, R4 runs at most `limits.signIn.perHour` + `limits.signIn.knownBrowserTotalPerHour` password checks per clock hour, 80 at the defaults: class A's and the reserves'. Raise either only if the host can take that many checks; the contract doesn't measure what one costs. A try on a reserve takes no slot of the minute's budget, so one minute can hold `limits.signIn.perMinute` + `limits.signIn.knownBrowserTotalPerHour` of them, 60 at the defaults.
- **Past a reserve.** A request that its reserve, its account's share or the cap can't take takes class A as a request without the cookie does: the client share, then the global budget, then the per-IP limit. None of the three refusals is an answer of its own: the answer is class A's, and so is the sign-in log's code, so the log doesn't tell the ways apart.
- **One reserve per account and device, inside the account's share and one cap.** An account with known browsers on N devices has N reserves, and they take at most the account's share together. Whoever holds a copy of one browser's cookie (a shared computer after sign-out, R3, or a stolen device) spends that browser's reserve and no other: the account's other devices keep theirs, as far as the account's share has room after that reserve. The copy keeps its own expiry and the browser keeps its device at each mint (Re-mint), so the two share that reserve until the copy expires, however often the browser signs in again; raising `knownBrowser.epoch` cuts the copy off. Once the copy has used it up, that browser takes class A until the hour ends, as a browser without the cookie does, so it is never worse off than a stranger. A mint that sends no cookie, as after the browser's cookies are cleared, only parts the two, the copy keeping the old device's reserve. The account's share is the bound on what one account's reserves add: whoever has an account's password and code gets a new device, and a new reserve, at each mint that sends no valid cookie of the account, and all of them together still take at most the account's share. Removing the account (`account remove`) revokes none of its cookies: they need no account, so each stays valid until it expires and keeps spending its device's reserve, the account's share and the cap, and counts for the email again if an account is made with it again; raising `knownBrowser.epoch` cuts them off. The reserves are outside the global budgets, and the cap bounds them: together they add at most `knownBrowserTotalPerHour` an hour to the budget's `perHour`, however many accounts and devices have cookies. The cap is shared too: one account takes at most its share of it, but the cookies of enough accounts can use it up for the hour (at the defaults, 2 devices of each of 2 accounts, on each budget), and every known browser then takes class A, so a flood that also uses up the shared budget keeps them out, as it would with no reserves. Where `signUp` holds `password` or `google`, anyone can make accounts and their devices, so the account's share bounds one account and not one person, and a social reserve can pay for the R12 and R13 requests of the Google sign-ups that make them, within the cap.
- **Only signIn and social have a reserve.** register, code, setup and signUp don't: a new user or an invitee has no cookie yet, and the code and setup budgets are spent only after a right password or with a pending step.
- `relax.disableBudgets` naming signIn or social turns that budget's reserves, their accounts' shares and their cap off too: with no budget there is nothing to go around.
- **The secret.** The contract has one `secret` (V11 refuses Better Auth's `BETTER_AUTH_SECRETS` list), and the cookie is signed with it and tagged under a key made from it, as `session_token` is signed with it. To revoke every `known_browser` cookie, raise `knownBrowser.epoch`: every cookie of an older epoch is then invalid on every route, R12-R14 included, which take any account's valid cookie with no tag check, so `K` changing alone would not revoke there. It signs nobody out and touches no TOTP data; every browser is unknown until its next mint. Lowering it again makes the unexpired cookies of that epoch valid again. A new `secret` revokes every `known_browser` cookie too, and signs everyone out. Should a list of secrets come, `known_browser` follows `session_token`: signed and tagged with the current secret, accepted when its signature and its tag hold under one listed secret, and revoked with a dropped one.

## Session and 2FA

| Object | Storage | Lifetime | Written by |
|---|---|---|---|
| Pending step, kind `code` or `setup` | a `verification` row `pending:<20>`, plus `pending` | 600 s | `finishFirstFactor` after R4 or R13 |
| Session | a `session` row with the `twoFactorVerified` marker | 86400 s, or `relax.sessionMaxAgeSeconds`, from creation, never extended | R4 and R13 `done` (marker false); R5, R6, R9, R16 (marker true where TOTP applies) |
| Factor | a verified `twoFactor` row and `twoFactorEnabled = true`, set together | until `totp clear` or removal | R9, R16, the CLI |
| OAuth state | a `verification` row and the signed `state` cookie | row 600 s, cookie 300 s | R12, R14 |
| Callback claim | a `verification` row reserved for `oauth-callback:<state>` | 600 s | R13 |
| Known browser | the signed `known_browser` cookie, no row | `knownBrowser.maxAgeDays` days from its last mint | every answer that mints a session |

**The account check** (R2, R14, the consumer API, the live check), in this order:

```
off → 503 UNAVAILABLE (NOT_CONFIGURED) · no valid signed session_token (or a duplicate) → 401 SIGNED_OUT, no database
database error → 503 UNAVAILABLE · missing, now > expiresAt or now > createdAt + lifetime → 401 SIGNED_OUT
roleOf null → 403 FORBIDDEN (NOT_ALLOWED) · hasFactor && !marker → 403 SIGN_IN_INCOMPLETE (TWO_FACTOR_REQUIRED)
!hasFactor && totpRequired(role) → 403 SIGN_IN_INCOMPLETE (TWO_FACTOR_SETUP_REQUIRED) · rank < minRole → 403 FORBIDDEN (ROLE_TOO_LOW)
→ { id, email, emailVerified, role, roleLabel, rank, twoFactorEnabled, methods, session: {id, createdAt, expiresAt, twoFactorVerified} }
```

- Without the TOTP module neither 2FA refusal occurs.
- The check uses `hasFactor`, not `twoFactorEnabled` alone, so a broken I4 fails closed. It reads the `twoFactor` row in the same query as the session.
- `checkSession(sessionId, {role?})` runs the same steps from the session row on.

| First factor | Account | TOTP module, `totpRequired` | Result |
|---|---|---|---|
| Password or Google | any | module off | marker-false session (`done`) |
| Password or Google | `hasFactor` | module on, either | pending `code` → R5/R6 → `done`, marker true |
| Password or Google | no factor | module on, false | marker-false session |
| Password | no factor | module on, true | pending `setup` under `setup: at-sign-in`; else `TOTP_SETUP_UNAVAILABLE` |
| Google | no factor | module on, true | pending `setup` if `offerSetup(google)`; else `totp_setup_unavailable` |
| After a pending `setup` | — | — | R15 → R16 → `backup-codes`, marker-true session |
| R9 redemption | new | module on, role needs TOTP / not | QR and backup codes inside registration, then a marker-true / marker-false session |
| Google invite or sign-up | new | module on, true / false | pending `setup` / marker-false session |

**Invariants**, each pinned by conformance cases:
- **I1** Only R5 and R6 (after consuming a `code` row), R9 (after the new key's code) and R16 (after consuming a `setup` row and the new key's code) write `twoFactorVerified = true`.
- **I2** With the module on, a factor account gets no session without a code, from either first factor.
- **I3** An account whose role needs TOTP and has none gets only a pending `setup` step, never a session.
- **I4** `twoFactorEnabled` ⇔ a verified row. `check` lists violations; `hasFactor` fails closed on them.
- **I5** No HTTP route writes an unverified row.
- **I6** Code checks never read the session cookie.
- **I7** Sessions are never extended.
- **I8** No body carries a token.
- **I9** Pre-filter refusals make no query.
- **I10** Every operator command that ends sessions also deletes the user's pending rows: `account sign-out`, `owner sign-out`, `account role`, `account unlink-google`, `totp clear`, `account remove`, `owner reset`.
- **I11** A Google sign-in ends the browser's previous session. R14's freshness holds at the callback.
- **I12** A pending row is consumed only by the routes of its kind, and a `setup` row never enrolls an account the database shows with a factor.
- **I13** Google account rows hold no tokens.
- **I14** A callback is finished at most once per state.

**Changing the TOTP module on a live site.** Added: live sessions of factorless accounts in required roles fail closed at once (`TWO_FACTOR_SETUP_REQUIRED`); at the next sign-in, Google accounts get `setup` under `auto`, and password accounts need `setup: "at-sign-in"` or `locksmith totp enroll <email>`; `check` counts the stuck accounts by role. Removed: factors go dormant; `check` warns while they are stored; `totp clear` removes them.

## Database

For new sites. Postgres only.

**Tables:**
- Better Auth 1.7.32's base: `user` (`name` = the role label, `image` null, plus `twoFactorEnabled` and `role`), `session` (with `twoFactorVerified`), `account` (Google rows: `accountId = sub`, every token column, both expiries and `scope` null), `verification`, `twoFactor` (with `lastAcceptedStep bigint null`), `rateLimit`;
- `authEvent`, the sign-in log, with `account`;
- `locksmithSite`: `id = 1`, `secretCheck`, `siteName`, `createdAt`;
- the ledger `locksmithMigration`;
- the OIDC provider's `oidcCode`, `oidcRefreshToken` and `oidcAccessToken`, empty unless Kotlin's OIDC is on.

There are no invite or setup tables: invites are typed `verification` rows, and setup data lives in the invite row (R8) or the pending row. `verification` holds invites (`invite:`, hashed), pending steps (`pending:`, hashed), Better Auth's OAuth state rows, callback claims, and the hourly prune's targets, told apart by identifier prefix and, for Locksmith's rows, by the `kind` in the value.

**What Better Auth needs.** On TypeScript, Better Auth checks the schema before requests: every table and column it writes must exist, and every other column must be nullable or have a default; it ignores indexes and extra tables. Locksmith declares `role` and `twoFactorEnabled` on `user`, `twoFactorVerified` on `session`, database rate limiting, the `authEvent` model and the `twoFactor` model with `lastAcceptedStep`, with or without the TOTP module. `schema/better-auth-1.7.32.json` is Better Auth's view of those declarations; `schema/migrated.json` is what the migrations make on an empty Postgres 17 database. Every column of the first must be in the second with its type (`string` text, `boolean` boolean, `date` timestamptz, `number` integer, or bigint when marked), not null when required, and every other column of the second must be nullable or have a default. A new column on a Better Auth table must therefore be nullable or have a default.

**Stored formats** (MUST; `vectors/`):
- **Password:** Better Auth's scrypt (N=16384, r=16, p=1, dkLen 64) over the UTF-8 of NFKC(password), stored `<salt>:<key>`, the salt being the hex text of 16 random bytes, used as UTF-8 text, never decoded (`password.json`). NFKC must match Node 26's (Unicode 17) on every code point (`nfkc-node.txt`).
- **Encryption:** Better Auth's XChaCha20-Poly1305 under SHA-256(secret), lowercase hex of `nonce ‖ ciphertext ‖ tag`; a `$ba$` envelope is refused (`encryption.json`).
- **TOTP:** a 32-character secret from `a-z0-9A-Z-_`; HMAC-SHA1 over its UTF-8, 6 digits, 30 s steps, ±1 step. Readers also accept `base32:<secret>`, keyed with the bytes RFC 4648 base32 decodes, without padding and in either case; writers never write it (`otpauth.json`).
- **Backup codes:** 10 codes `xxxxx-xxxxx` of letters and digits, stored as encrypted JSON.
- **Verification identifiers:** `invite:` and `pending:` identifiers stored as `base64url-nopad(SHA-256(UTF-8 identifier))`, Better Auth's hashed form; other identifiers plain.
- **Pending and invite values:** the typed JSON of the pending row and of `invite-rows.json`, in that key order.
- **Known browser:** the `known_browser` value `<tag>.<deviceId>.<expiresAt>.<epoch>` and its tag (Known browsers; `known-browser.json`).
- **otpauth:** `otpauth://totp/<enc(issuer)>:<enc(email)>?secret=<base32, no padding>&issuer=<enc(issuer)>&digits=6&period=30`, `enc` = `encodeURIComponent`, so a space is `%20` in both places. The secret is the base32 of the key the stored secret gives (TOTP): a plain secret's UTF-8, or a `base32:` secret's decoded bytes, written again in upper case. A stored secret whose key would be empty (an empty secret, or `base32:` alone) or whose `base32:` text doesn't decode gives no key, so it has no URI.
- **Ids:** 32 letters and digits.

**Migrations** (`migrations/`, pinned by `SHA256SUMS` in `sha256sum` format):
- They apply in name order, each in its own transaction that starts with `set local lock_timeout = '5s'`, recorded in the ledger by file name. The ledger is `create table if not exists "locksmithMigration" ("name" text primary key, "appliedAt" timestamptz not null default now())`.
- `0001`, `0002`: Better Auth's base and the sign-in log, byte for byte as the TypeScript repo shipped them before the library.
- `0003`: the `role` column (default `''`, which fails closed under the role check) and `authEvent.account`.
- `0004`: `twoFactor.lastAcceptedStep`.
- `0005`: unique `twoFactor("userId")`, `account("providerId","accountId")` and `account("userId","providerId")`: one factor per user, one user per Google account, one Google account per user. It drops `twoFactor_userId_idx` and `account_userId_idx`, which the first and third cover.
- `0006`: `locksmithSite`.
- `0007`: the OIDC tables, shared so the ledger is the same on both branches and a site can switch while OIDC is off.
- After the files, `migrate` reconciles two objects from config, in one transaction, with the same DDL text on both branches, changing each only when its definition differs: `alter table "user" add constraint "user_role_check" check ("role" in ('<role>', …))`, the roles in config order, and, only with an owner, `create unique index "user_one_owner_idx" on "user" ("role") where "role" = '<ownerRole>'`. It refuses, with counts per role, while rows hold a role the config doesn't list.
- Later migrations land on `main` first; they never drop, rename or retype a column.

**Secret check.** `secretCheck = base64url-nopad(HMAC-SHA256(secret, "locksmith-secret-check-v1"))`. `migrate` writes the site row only when it is missing; only `secret accept` and `owner reset --new-secret` overwrite it. `check` says plainly when the shell's secret isn't the recorded one.

**Gates** (a soft memo per instance):
- On the first database use, one query checks the ledger and the site row, and reads `user_role_check` (`pg_get_constraintdef`) and `user_one_owner_idx` (`pg_get_indexdef`), comparing them as text with what `migrate` would write.
- A failure turns the instance off and is re-checked at most once a minute; a success is kept; a connection error is only `UNAVAILABLE`.
- On TypeScript, Better Auth's own schema check runs too. Its mismatch turns the gate off (503 `UNAVAILABLE` (`NOT_CONFIGURED`)), and each re-check of a failing gate first clears Better Auth's kept verdict, so a fixed schema is seen without a restart.

## Log, alerts, events

- **`authEvent`** logs the routes `routes.json` marks `logged` (R4-R16). Steps 0-7 of the pre-filter are never written to it. The answer waits for its row; a failed write still answers.
  - **Own rows** (`bucket` null, `count` 1) for: every R4 answer past the signIn budget, or a known browser's reserve, its account's share and the cap, but a 429; every R5 and R6 answer that is a 200 or used one of the pending row's tries; every R7, R8 and R9 answer past a valid invite; every R15 and R16 answer past a valid pending row; every R13 outcome once Better Auth's state check has passed.
  - **Counted rows** for every other logged answer: the bucket is `<subnet or no-trusted-ip>|<path>|<status>|<code>|<role>|<hour>`, `<code>` and `<role>` empty when null and `<hour>` = floor(epoch ms / 3,600,000). A row is made once, with `count` 1, and each later answer in the bucket adds 1. At most 50 new counted rows an hour, through the `sign-in-log|counted-rows|<hourEnd>` slot (`<hourEnd>` the hour's end in epoch ms); past that, the bucket is `*|<path>|<status>|<code>|<role>|<hour>`, with `ipAddress` and `userAgent` null.
  - `path` is relative to `basePath`. `code` is the answer's case, or null on a 200, so the log keeps the reason the generic code leaves to the message. For R13 it is the fragment's case, or `SIGNED_IN`, `SIGNED_UP`, `TOTP_CODE`, `TOTP_SETUP` or `LINKED` (`errors.json`, `logCodes`).
  - `account` is a role name or null. It never holds an email, user id, body, code, token, state or claim. `ipAddress` is canonical or null; `userAgent` is cut to 256.
- **Built-in alerts** need mail and `alerts.to`: a sign-in for an alert role, the first wrong code in an hour, a new account, Google linked, Google unlinked by the CLI, TOTP set up, TOTP cleared, TOTP enrolled by the CLI. Subjects are `<subject> — <siteName>`. Each send waits at most 3 s inside the request; a send still running then is cancelled, counts as failed and gives its slot back.
- **Account mail:** with mail and `mail.notifyAccount` (default true), the account's own address is mailed when Google is linked (R13) and when TOTP is set up in the browser (R16), with or without `alerts.to`, under the same 3 s cap.
- **Events:**

  | `type` | Fields (plus `at`, `ip`, `userAgent`) |
  |---|---|
  | `signed-in` | `firstFactor`, `secondFactor` |
  | `wrong-code` | — |
  | `account-created` | `via`: `invite-password`, `invite-google`, `open-password`, `open-google`, `owner-invite` or `cli` |
  | `account-linked` | — |
  | `account-unlinked` (CLI only) | — |
  | `totp-enrolled` | `via`: `registration`, `browser` or `cli` |
  | `signed-out` | — |
  | `totp-cleared`, `account-removed`, `role-changed` | — |

  Events are delivered after commit, awaited inside the request, at most once, under the same 3 s cap with cancellation. A listener's error never changes the answer.

## Consumer API

| | TypeScript | Kotlin |
|---|---|---|
| Check | `await locksmith.check(request \| headers, { role? })` → `{account} \| {refused: {status, case, body}}` | `LocksmithAccounts.check(req, role?)` → `Allowed(account) \| Refused(status, case, body)` |
| Check by session id | `await locksmith.checkSession(sessionId, { role? })` | `LocksmithAccounts.checkSession(sessionId, role?)` |
| Route guard | Express `requireAccount(locksmith, {role?, mode, allowCrossOrigin?})`; fetch `locksmith.guard(request, opts)` | `@RequireAccount(role, mode)` and a `LocksmithAccount` argument |
| Area guard | `locksmithArea(locksmith, { prefix, role?, mode })` | `locksmith.area("/app/**", role, mode)` |
| Events | `onEvent(e)` | a `LocksmithEventListener` bean |
| Mail | a `Mailer` object | a `Mailer` bean |
| Admin | `locksmith.admin.*` | the `LocksmithAdmin` bean |

- **A refusal** from `check` or `checkSession` carries its status, its case and its error body `{code, message, next?}` (Errors), the body the guards send. So a site that answers a refusal itself can send that body, and tells `TWO_FACTOR_REQUIRED` from `TWO_FACTOR_SETUP_REQUIRED` by `next`, and `NOT_ALLOWED` from `ROLE_TOO_LOW` or `NOT_CONFIGURED` from `UNAVAILABLE` by the case. The case is for the site's own use, such as its log; no guard sends it.
- **Refusals** go by code: `UNAVAILABLE` → 503. `SIGNED_OUT` and `SIGN_IN_INCOMPLETE` → the JSON body, or in page mode a 302 to `pages.signIn`. `FORBIDDEN` → the JSON body, or in page mode 404.
- **Origin:** unsafe methods need `Origin` = the site's origin unless `allowCrossOrigin`.
- **The area guard** checks the account for every path under its prefix before the consumer's routing. Page mode answers GET and HEAD only; other methods are 404. Every signed-out path gets the same 302. A role too low is 404. Every answer is `no-store`, and every answer under the prefix carries `X-Robots-Tag: noindex`. `pages.signIn` must not fall under the prefix: mounting such an area is a startup problem. It matches the decoded, normalized path, and answers 404 to any non-canonical raw path whose normalized form falls under the prefix: a `;`, a `%`, `//`, a `.` or `..` segment, or the prefix in another ASCII case.
- Kotlin's starter is servlet-only and sets no Spring Security `Authentication`. A TypeScript consumer running its own Better Auth in the same process must never call Locksmith from inside its own Better Auth endpoints or transactions.

## CLI

`npx locksmith <cmd>` or `runCli(argv, {parts, io})` on TypeScript; `bin/locksmith <cmd>` or `LocksmithCli.run(args, config, io)` on Kotlin. Exit codes: 0 ok; 1 `Error: <msg>`; 2 usage; Ctrl-C prints `Stopped.`.

| Command | Behaviour |
|---|---|
| `migrate` | Database, Migrations. Writes the site row only if missing. |
| `check` | Read-only: V-verdicts, the fingerprint, relaxations, migrations, the column snapshot, the `$ba$` count, unlisted roles, config roles against `user_role_check` and `user_one_owner_idx`, the owner row, the site row against this shell's secret, I4 violations, stuck accounts and their path, the Google-account count, and the TOTP warnings (Config). On Kotlin, an OIDC-only problem (V27). |
| `owner create` | Password sites: password, TOTP if the owner role needs it, sign out everywhere, backup codes, the live check. Google-only sites: a 7-day owner invite. |
| `owner reset [--new-secret]`, `owner check`, `owner sign-out` | Sign-out also ends pending steps. |
| `invite create <email> [--role R] [--send]` | Refused when `signUp ∌ invite`, for the owner email, for existing accounts, for roles that can't be invited, and for an email that fails the new-email rule. `--send` mails the link and needs mail. |
| `invite list`, `invite cancel <email>` | — |
| `account role <email> <role>` | Never to or from the owner role. Shows the account's sign-in methods and asks for a typed confirmation. Rewrites `user.name` to the new role's label. Ends sessions and pending steps. |
| `account sign-out <email>`, `account remove <email>` | Typed confirmation; ends pending steps. Neither revokes the account's `known_browser` cookies (Known browsers, One reserve per account and device). |
| `account unlink-google <email>` | Deletes the Google account row, ends sessions and pending steps, and alerts. Typed confirmation. On an account with no password it says the account then has no way to sign in. |
| `totp clear <email>\|--all` | Deletes the rows, sets `twoFactorEnabled = false`, ends sessions and pending steps. Works with or without the module. |
| `totp enroll <email>` | Needs the module. Enrollment with the person present: the QR on the TTY, 3 tries, records the step, ends sessions, prints backup codes, alerts. |
| `secret new`, `secret accept` | — |
| `oidc key`, `oidc client <id> <redirect-uri>…` | Kotlin only. TypeScript answers "the OIDC provider is Kotlin-only in this version", exit 1. |

**The live check** refuses `NODE_TLS_REJECT_UNAUTHORIZED=0`, JDK hostname-verification overrides and http off loopback; sends nothing until the host is typed; runs R1 → 200, R4 → `{next:"code"}` (or `done` without the module), R5 → `{next:"done"}`, R2 → `{next:"done"}`, R3, R2 → `null`; sends `baseURL`'s origin as `Origin`, and `Content-Type: application/json`, on every POST; reads R4's `next`, never a token; prints a request id only when the answer has one (`x-vercel-id`, else `x-request-id`).

## Vectors

`vectors/` holds stored formats and parsing rules as data. `tools/vectors` on `main` writes them from Better Auth 1.7.32 and Node 26 with `NODE_ENV=production`; every run writes the same bytes. Each JSON file starts with a `description` of its rule.

| File | What it pins |
|---|---|
| `nfkc-node.txt` | The runtime that made it (Node, ICU, Unicode) and one SHA-256 digest over every code point from 0 to 0x10FFFF but the surrogates, each written as its 4-byte big-endian value, the 4-byte big-endian length of the UTF-8 of its NFKC form, and that UTF-8. A runtime whose NFKC gives another digest can't hash passwords the same way. |
| `email.json` | the account email rule and the new-email rule, accepted and refused |
| `ip-normalize.json` | `canonical`, `subnet`, the address `trustProxyHops` picks, and the per-IP key |
| `callback-query.json` | R13's query reader |
| `google-claims.json` | the claim checks, and which ID tokens decode |
| `otpauth.json` | otpauth URIs with a space and a `&` in the issuer and one for a `base32:` secret, and TOTP codes, `base32:` secrets in either case included |
| `cookie-signature.json` | signed cookie values, the other accepted spellings of a signature, and the ones a reader refuses |
| `known-browser.json` | `known_browser` values as minted, which cookies R4 and the social routes take, with their reserve, account's share and cap keys, which device a mint keeps or draws, and the counts a try on a reserve leaves: on the reserve, the account's share and the cap, or past any of them on class A's keys with the slots it took given back |
| `pending-rows.json` | pending identifiers, their stored hashes, values, and refused values |
| `invite-rows.json` | invite tokens, identifiers, hashes, links, values, and refused values |
| `password.json` | password hashes, the salt used as hex text |
| `encryption.json` | the encryption key and layout, and refused envelopes |
| `surrogate-refusal.json` | config strings refused for U+FFFD or an unpaired surrogate |

A branch checks a vector file in the change that brings the code it pins.

## Versions

`VERSION` is `major.minor.patch`. Until the first release, every contract change bumps only the patch, so `major.minor` stays `0.1`. After that a stored-format change bumps the major, and the owner picks minor or patch for the rest. A release tag's `major.minor` must be `VERSION`'s, and a site switches implementation only between equal `major.minor`, after `locksmith check` prints the same fingerprint on both.
