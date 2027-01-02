// contract/config/cases.json, written by hand: each case's inputs, the V-verdicts each reader must reach, and,
// for a case that starts, the effective settings its fingerprint is computed from. No reader computes these.

const BASE_URL = "https://acme.example";
const OWNER_EMAIL = "owner@acme.example";

const ENV = {
  LOCKSMITH_BASE_URL: BASE_URL,
  LOCKSMITH_SECRET: "contract-case-secret-0123456789-abcdefghij",
  LOCKSMITH_DATABASE_URL: "postgres://locksmith:contract-case@127.0.0.1:5432/locksmith",
};
const OWNER_ENV = { LOCKSMITH_OWNER_EMAIL: OWNER_EMAIL };
const SMTP_ENV = {
  LOCKSMITH_SMTP_HOST: "127.0.0.1",
  LOCKSMITH_SMTP_PORT: "2525",
  LOCKSMITH_SMTP_USER: "locksmith",
  LOCKSMITH_SMTP_PASSWORD: "contract-case-smtp-password",
  LOCKSMITH_SMTP_SECURE: "false",
  LOCKSMITH_MAIL_FROM: "sign-in@acme.example",
};
const GOOGLE_ENV = {
  LOCKSMITH_GOOGLE_CLIENT_ID: "contract-case-client-id",
  LOCKSMITH_GOOGLE_CLIENT_SECRET: "contract-case-google-client-secret",
};
// The key is a placeholder, so Kotlin reports V27 (OIDC off, the rest on) wherever the block and the option are both given.
// The client hashes are of "contract-case-client-secret-1" and "-2".
const OIDC_ENV = {
  LOCKSMITH_OIDC_SIGNING_KEY: "contract-case-placeholder-not-a-key",
  LOCKSMITH_OIDC_CLIENTS:
    '[{"id":"notes","redirectUris":["https://notes.example/callback"],"secretSha256":["8n69Wf2kNM9XIwNOfShCLNtrVkEj1dDz2QdT9FaoduE"]}]',
};
const OIDC_OTHER_CLIENTS =
  '[{"id":"notes","redirectUris":["https://notes.example/callback"],"secretSha256":["8n69Wf2kNM9XIwNOfShCLNtrVkEj1dDz2QdT9FaoduE"]},{"id":"wiki","redirectUris":["https://wiki.example/auth/done"],"secretSha256":["Mk7j3JgfXn2IBkOQMA8N2NqYmyR-3RiIMJCISNS6vjc"]}]';

const LIMITS = {
  code: { perClientPerHour: 15, perHour: 60, perMinute: 10 },
  register: { perClientPerHour: 8, perHour: 30, perMinute: 10 },
  setup: { perClientPerHour: 8, perHour: 30, perMinute: 10 },
  signIn: { knownBrowserPerAccountPerHour: 20, knownBrowserPerHour: 10, knownBrowserTotalPerHour: 40, perClientPerHour: 10, perHour: 40, perMinute: 20 },
  signUp: { perClientPerHour: 8, perHour: 30, perMinute: 10 },
  social: { knownBrowserPerAccountPerHour: 50, knownBrowserPerHour: 25, knownBrowserTotalPerHour: 100, perClientPerHour: 25, perHour: 100, perMinute: 20 },
};

const MEMBER = { alerts: false, label: "Member", name: "member" };
const OWNER = { alerts: true, label: "Owner", name: "owner" };

/** The effective settings of `{"siteName":"Acme"}` with the base env and nothing else. */
const BASE = {
  alerts: { to: null },
  basePath: "/api/auth",
  baseURL: BASE_URL,
  cookiePrefix: "acme",
  copy: {},
  google: null,
  invites: { days: 7, wrongCodes: 5 },
  knownBrowser: { enabled: true, epoch: 1, maxAgeDays: 30 },
  limits: LIMITS,
  mail: { notifyAccount: true },
  network: { allowedHosts: ["acme.example"], trustProxyHops: "auto" },
  oidc: null,
  owner: null,
  pages: { afterSignIn: "/", signIn: "/sign-in" },
  password: { maxLength: 128, minLength: 12 },
  relax: {},
  roles: [MEMBER],
  selfInviteMinutes: 60,
  signIn: ["password"],
  signUp: ["invite"],
  signUpRole: "member",
  siteName: "Acme",
  twoFactor: null,
};
const WITH_OWNER = { owner: { email: OWNER_EMAIL, role: "owner" }, roles: [MEMBER, OWNER] };
const GOOGLE = { clientId: "contract-case-client-id", hostedDomain: null, link: false };

/**
 * @param {{ requiredFor?: string[] | null, setup?: string, issuer?: string }} [options]
 */
const totp = ({ requiredFor = null, setup = "auto", issuer = "Acme" } = {}) => ({ totp: { issuer, requiredFor, setup } });

/** @param {Record<string, unknown>[]} parts */
const effective = (...parts) => Object.assign({}, BASE, ...parts);

const ALL_ROUTES = ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "R9", "R11", "R12", "R13", "R14", "R15", "R16"];
/** @param {string} from @param {string} to */
const span = (from, to) => ALL_ROUTES.slice(ALL_ROUTES.indexOf(from), ALL_ROUTES.indexOf(to) + 1);

/**
 * @typedef {{ problems: string[], settings?: string[], oidcOff?: string[], warnings?: string[], routes?: string[], throws?: boolean } | null} Expect
 * @typedef {{ twoFactor: unknown, mailer: boolean, oidc: boolean, consumerDatabase: boolean }} Code
 * @typedef {{
 *   id: string,
 *   description: string,
 *   input: { file: Record<string, unknown>, fileText?: string, env: Record<string, string>, code: Code },
 *   effective?: Record<string, unknown>,
 *   ts: Expect,
 *   kotlin: Expect,
 * }} ConfigCase
 */

/**
 * @param {string} id
 * @param {string} description
 * @param {{ file: Record<string, unknown>, fileText?: string, env?: Record<string, string>, withoutEnv?: string[], twoFactor?: unknown, mailer?: boolean, oidc?: boolean, consumerDatabase?: boolean }} input
 * @param {{ effective?: Record<string, unknown>, ts?: Expect, kotlin?: Expect, both?: Expect }} expect
 * @returns {ConfigCase}
 */
function configCase(id, description, input, expect) {
  const both = expect.both;
  /** @type {Record<string, string>} */
  const env = { ...ENV, ...input.env };
  for (const name of input.withoutEnv ?? []) delete env[name];
  return {
    id,
    description,
    input: {
      file: input.file,
      ...(input.fileText === undefined ? {} : { fileText: input.fileText }),
      env,
      code: { twoFactor: input.twoFactor ?? null, mailer: input.mailer ?? false, oidc: input.oidc ?? false, consumerDatabase: input.consumerDatabase ?? false },
    },
    ...(expect.effective ? { effective: expect.effective } : {}),
    ts: expect.ts === undefined ? (both ?? null) : expect.ts,
    kotlin: expect.kotlin === undefined ? (both ?? null) : expect.kotlin,
  };
}

/** @param {string[]} routes @param {string[]} [warnings] */
const on = (routes, warnings = []) => ({ problems: [], warnings, routes });
/** @param {string[]} problems */
const off = (...problems) => ({ problems });
/** @param {string[]} problems */
const tsThrows = (...problems) => ({ problems, throws: true });
/** Kotlin with the block, the option and the placeholder key: V27 turns only OIDC off. @param {NonNullable<Expect>} expect */
const oidcOff = (expect) => ({ ...expect, oidcOff: ["V27"] });

const TODAY_ROUTES = span("R1", "R9");
const TODAY = effective(WITH_OWNER, { twoFactor: totp() });
const OIDC_DEFAULT = effective(WITH_OWNER, { oidc: { basePath: "/api/oauth2", option: true }, twoFactor: totp() });
const OPEN_PASSWORD = effective({ signUp: ["password"] });

/** @type {ConfigCase[]} */
export const CONFIG_CASES = [
  configCase(
    "today",
    "Invite-only, password and TOTP, with an owner.",
    { file: { siteName: "Acme" }, env: OWNER_ENV, twoFactor: { totp: {} } },
    { effective: TODAY, both: on(TODAY_ROUTES) },
  ),
  configCase(
    "today-explicit-defaults",
    "The today setup with every default written out; the same effective settings, so the same fingerprint.",
    {
      file: {
        siteName: "Acme",
        signIn: ["password"],
        signUp: ["invite"],
        signUpRole: "member",
        roles: ["member", { name: "owner", label: "Owner", alerts: true }],
        owner: { role: "owner" },
        selfInviteMinutes: 60,
        mail: { notifyAccount: true },
        network: { trustProxyHops: "auto", allowedHosts: ["acme.example"] },
        basePath: "/api/auth",
        pages: { signIn: "/sign-in", afterSignIn: "/" },
        cookiePrefix: "acme",
        password: { minLength: 12, maxLength: 128 },
        invites: { days: 7, wrongCodes: 5 },
        knownBrowser: { enabled: true, epoch: 1, maxAgeDays: 30 },
        limits: {
          signIn: { perMinute: 20, perHour: 40, perClientPerHour: 10, knownBrowserPerHour: 10, knownBrowserPerAccountPerHour: 20, knownBrowserTotalPerHour: 40 },
          register: { perMinute: 10, perHour: 30, perClientPerHour: 8 },
          code: { perMinute: 10, perHour: 60, perClientPerHour: 15 },
          setup: { perMinute: 10, perHour: 30, perClientPerHour: 8 },
          signUp: { perMinute: 10, perHour: 30, perClientPerHour: 8 },
          social: { perMinute: 20, perHour: 100, perClientPerHour: 25, knownBrowserPerHour: 25, knownBrowserPerAccountPerHour: 50, knownBrowserTotalPerHour: 100 },
        },
      },
      env: OWNER_ENV,
      twoFactor: { totp: { setup: "auto", issuer: "Acme" } },
    },
    { effective: TODAY, both: on(TODAY_ROUTES) },
  ),
  configCase(
    "today-without-totp",
    "The today file and env without the TOTP module: no code routes, and no R8.",
    { file: { siteName: "Acme" }, env: OWNER_ENV },
    { effective: effective(WITH_OWNER), both: on(["R1", "R2", "R3", "R4", "R7", "R9"]) },
  ),
  configCase(
    "same-value-in-two-parts",
    "The owner email in the file and in the env, with the same value, is no conflict.",
    { file: { siteName: "Acme", owner: { email: OWNER_EMAIL } }, env: OWNER_ENV, twoFactor: { totp: {} } },
    { effective: TODAY, both: on(TODAY_ROUTES) },
  ),
  configCase(
    "a-open-password",
    "Setup (a): open password sign-up without TOTP, mail from the SMTP env with no Mailer in code, so no V2.",
    { file: { siteName: "Acme", signUp: ["password"] }, env: SMTP_ENV },
    { effective: OPEN_PASSWORD, both: on(["R1", "R2", "R3", "R4", "R7", "R9", "R11"]) },
  ),
  configCase(
    "a-open-password-mailer",
    "Setup (a) with a Mailer in code instead of the SMTP env. The transport is left out of the fingerprint.",
    { file: { siteName: "Acme", signUp: ["password"] }, mailer: true },
    { effective: OPEN_PASSWORD, both: on(["R1", "R2", "R3", "R4", "R7", "R9", "R11"]) },
  ),
  configCase(
    "mail-block-and-mailer",
    "A file mail block next to a Mailer in code: mail.notifyAccount and mail.transport are two keys, so no V23.",
    { file: { siteName: "Acme", signUp: ["password"], mail: { notifyAccount: false } }, mailer: true },
    { effective: effective({ mail: { notifyAccount: false }, signUp: ["password"] }), both: on(["R1", "R2", "R3", "R4", "R7", "R9", "R11"]) },
  ),
  configCase(
    "a-prime-owner-totp",
    "Setup (a'): invite-only, TOTP for the owner only, so no invitable role needs TOTP and R8 is off.",
    { file: { siteName: "Acme" }, env: OWNER_ENV, twoFactor: { totp: { requiredFor: ["owner"] } } },
    { effective: effective(WITH_OWNER, { twoFactor: totp({ requiredFor: ["owner"] }) }), both: on(["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R9"]) },
  ),
  configCase(
    "b-open-password-totp",
    "Setup (b): open password sign-up with TOTP.",
    { file: { siteName: "Acme", signUp: ["password"] }, env: SMTP_ENV, twoFactor: { totp: {} } },
    { effective: effective({ signUp: ["password"], twoFactor: totp() }), both: on([...TODAY_ROUTES, "R11"]) },
  ),
  configCase(
    "e-some-roles-totp",
    "Setup (e): TOTP for admin and owner only; an admin invite needs it, so R8 is on.",
    { file: { siteName: "Acme", roles: ["member", "admin", "owner"] }, env: OWNER_ENV, twoFactor: { totp: { requiredFor: ["owner", "admin"] } } },
    {
      effective: effective(WITH_OWNER, {
        roles: [MEMBER, { alerts: false, label: "Admin", name: "admin" }, OWNER],
        twoFactor: totp({ requiredFor: ["admin", "owner"] }),
      }),
      both: on(TODAY_ROUTES),
    },
  ),
  configCase(
    "c-google",
    "Setup (c): Google sign-in and open Google sign-up, no TOTP.",
    { file: { siteName: "Acme", signIn: ["google"], signUp: ["google"] }, env: GOOGLE_ENV },
    { effective: effective({ google: GOOGLE, signIn: ["google"], signUp: ["google"] }), both: on(["R1", "R2", "R3", "R12", "R13"]) },
  ),
  configCase(
    "d-google-totp",
    "Setup (d): setup (c) with TOTP, so setup is offered after Google.",
    { file: { siteName: "Acme", signIn: ["google"], signUp: ["google"] }, env: GOOGLE_ENV, twoFactor: { totp: {} } },
    {
      effective: effective({ google: GOOGLE, signIn: ["google"], signUp: ["google"], twoFactor: totp() }),
      both: on(["R1", "R2", "R3", "R5", "R6", "R12", "R13", "R15", "R16"]),
    },
  ),
  configCase(
    "password-google-link",
    "Password and Google, invites, linking, TOTP and an owner.",
    { file: { siteName: "Acme", signIn: ["password", "google"], google: { link: true } }, env: { ...OWNER_ENV, ...GOOGLE_ENV }, twoFactor: { totp: {} } },
    {
      effective: effective(WITH_OWNER, { google: { ...GOOGLE, link: true }, signIn: ["google", "password"], twoFactor: totp() }),
      both: on([...TODAY_ROUTES, ...span("R12", "R16")]),
    },
  ),
  configCase(
    "google-owner",
    "Google only with an owner and no sign-up: the owner comes in through an owner invite.",
    { file: { siteName: "Acme", signIn: ["google"], signUp: [] }, env: { ...OWNER_ENV, ...GOOGLE_ENV }, twoFactor: { totp: {} } },
    {
      effective: effective(WITH_OWNER, { google: GOOGLE, signIn: ["google"], signUp: [], twoFactor: totp() }),
      both: on(["R1", "R2", "R3", "R5", "R6", "R7", "R12", "R13", "R15", "R16"]),
    },
  ),
  configCase(
    "hops-and-hosts",
    "trustProxyHops is recorded as given, and allowedHosts as a sorted set.",
    { file: { siteName: "Acme", network: { trustProxyHops: 1 } }, env: { ...OWNER_ENV, LOCKSMITH_ALLOWED_HOSTS: "www.acme.example,acme.example" } },
    {
      effective: effective(WITH_OWNER, { network: { allowedHosts: ["acme.example", "www.acme.example"], trustProxyHops: 1 } }),
      both: on(["R1", "R2", "R3", "R4", "R7", "R9"]),
    },
  ),
  configCase(
    "hops-in-two-parts",
    "trustProxyHops as the number 1 in the file and the text 1 in the env: each part's rules read 1, so no V23.",
    { file: { siteName: "Acme", network: { trustProxyHops: 1 } }, env: { ...OWNER_ENV, LOCKSMITH_TRUST_PROXY_HOPS: "1" } },
    { effective: effective(WITH_OWNER, { network: { allowedHosts: ["acme.example"], trustProxyHops: 1 } }), both: on(["R1", "R2", "R3", "R4", "R7", "R9"]) },
  ),
  configCase(
    "base-url-normalized",
    "baseURL with upper case, the default port and a trailing slash is recorded as its origin, so the fingerprint is today-without-totp's.",
    { file: { siteName: "Acme" }, env: { ...OWNER_ENV, LOCKSMITH_BASE_URL: "HTTPS://Acme.Example:443/" } },
    { effective: effective(WITH_OWNER), both: on(["R1", "R2", "R3", "R4", "R7", "R9"]) },
  ),
  configCase(
    "owner-only",
    "Only the owner role and no sign-up: signUpRole has no role to take, so it is null, and nothing needs it.",
    { file: { siteName: "Acme", roles: ["owner"], signUp: [] }, env: OWNER_ENV },
    { effective: effective({ owner: { email: OWNER_EMAIL, role: "owner" }, roles: [OWNER], signUp: [], signUpRole: null }), both: on(["R1", "R2", "R3", "R4"]) },
  ),
  configCase(
    "relax-password-min-length",
    "relax.passwordMinLength is the password minimum, so the effective password.minLength is 8.",
    { file: { siteName: "Acme", relax: { passwordMinLength: 8 } }, env: OWNER_ENV },
    { effective: effective(WITH_OWNER, { password: { maxLength: 128, minLength: 8 }, relax: { passwordMinLength: 8 } }), both: on(["R1", "R2", "R3", "R4", "R7", "R9"]) },
  ),
  configCase(
    "relax-session-86400",
    "relax.sessionMaxAgeSeconds at 86400 is accepted, and recorded like any given relaxation.",
    { file: { siteName: "Acme", relax: { sessionMaxAgeSeconds: 86400 } }, env: OWNER_ENV },
    { effective: effective(WITH_OWNER, { relax: { sessionMaxAgeSeconds: 86400 } }), both: on(["R1", "R2", "R3", "R4", "R7", "R9"]) },
  ),
  configCase(
    "owner-email-mixed-case",
    "The today setup with the owner email in mixed case: emails are compared and recorded lowercased, so the fingerprint is today's.",
    { file: { siteName: "Acme" }, env: { LOCKSMITH_OWNER_EMAIL: "Owner@Acme.Example" }, twoFactor: { totp: {} } },
    { effective: TODAY, both: on(TODAY_ROUTES) },
  ),
  configCase(
    "owner-email-case-in-two-parts",
    "The owner email in the file in mixed case and in the env in lower case: V23 compares emails lowercased, so no conflict.",
    { file: { siteName: "Acme", owner: { email: "Owner@Acme.Example" } }, env: OWNER_ENV, twoFactor: { totp: {} } },
    { effective: TODAY, both: on(TODAY_ROUTES) },
  ),
  configCase(
    "alerts-to-mixed-case",
    "An alert address in mixed case is recorded lowercased.",
    { file: { siteName: "Acme" }, env: { ...OWNER_ENV, ...SMTP_ENV, LOCKSMITH_ALERT_TO: "Alerts@Acme.Example" } },
    { effective: effective(WITH_OWNER, { alerts: { to: "alerts@acme.example" } }), both: on(["R1", "R2", "R3", "R4", "R7", "R9"]) },
  ),
  configCase(
    "non-defaults",
    "The today routes with many fields away from their defaults: a consumer pool instead of the database URL (left out of the fingerprint), relaxations (sets sorted), pages, basePath, alerts, a role label, the TOTP issuer and roles, lengths, invites, two limits (the signIn reserves' cap following signIn's perHour), and hops from the env.",
    {
      file: {
        siteName: "Acme",
        roles: ["member", { name: "owner", label: "Site owner" }],
        basePath: "/auth",
        pages: { signIn: "/login", afterSignIn: "/app" },
        password: { minLength: 16, maxLength: 64 },
        invites: { days: 3, wrongCodes: 3 },
        limits: { signIn: { perHour: 30 }, code: { perMinute: 5 } },
        relax: { disableBudgets: ["signIn", "code"], extraTrustedOrigins: ["https://www.acme.example", "https://admin.acme.example"], sessionMaxAgeSeconds: 3600 },
      },
      env: { ...OWNER_ENV, ...SMTP_ENV, LOCKSMITH_ALERT_TO: "alerts@acme.example", LOCKSMITH_TRUST_PROXY_HOPS: "2" },
      withoutEnv: ["LOCKSMITH_DATABASE_URL"],
      consumerDatabase: true,
      twoFactor: { totp: { requiredFor: ["owner", "member"], issuer: "Acme Sign-in" } },
    },
    {
      effective: effective(WITH_OWNER, {
        alerts: { to: "alerts@acme.example" },
        basePath: "/auth",
        invites: { days: 3, wrongCodes: 3 },
        limits: {
          ...LIMITS,
          code: { perClientPerHour: 15, perHour: 60, perMinute: 5 },
          signIn: { knownBrowserPerAccountPerHour: 20, knownBrowserPerHour: 10, knownBrowserTotalPerHour: 30, perClientPerHour: 10, perHour: 30, perMinute: 20 },
        },
        network: { allowedHosts: ["acme.example"], trustProxyHops: 2 },
        pages: { afterSignIn: "/app", signIn: "/login" },
        password: { maxLength: 64, minLength: 16 },
        relax: { disableBudgets: ["code", "signIn"], extraTrustedOrigins: ["https://admin.acme.example", "https://www.acme.example"], sessionMaxAgeSeconds: 3600 },
        roles: [MEMBER, { alerts: true, label: "Site owner", name: "owner" }],
        twoFactor: totp({ requiredFor: ["member", "owner"], issuer: "Acme Sign-in" }),
      }),
      both: on(TODAY_ROUTES),
    },
  ),
  configCase(
    "known-browser-off",
    "The today setup with knownBrowser.enabled false: no known_browser cookie and no reserve, the same routes, another fingerprint.",
    { file: { siteName: "Acme", knownBrowser: { enabled: false } }, env: OWNER_ENV, twoFactor: { totp: {} } },
    { effective: effective(TODAY, { knownBrowser: { enabled: false, epoch: 1, maxAgeDays: 30 } }), both: on(TODAY_ROUTES) },
  ),
  configCase(
    "known-browser-max-age-1",
    "knownBrowser.maxAgeDays at its lower bound.",
    { file: { siteName: "Acme", knownBrowser: { maxAgeDays: 1 } }, env: OWNER_ENV, twoFactor: { totp: {} } },
    { effective: effective(TODAY, { knownBrowser: { enabled: true, epoch: 1, maxAgeDays: 1 } }), both: on(TODAY_ROUTES) },
  ),
  configCase(
    "known-browser-max-age-400",
    "knownBrowser.maxAgeDays at its upper bound, the 400 days browsers keep a cookie at most.",
    { file: { siteName: "Acme", knownBrowser: { maxAgeDays: 400 } }, env: OWNER_ENV, twoFactor: { totp: {} } },
    { effective: effective(TODAY, { knownBrowser: { enabled: true, epoch: 1, maxAgeDays: 400 } }), both: on(TODAY_ROUTES) },
  ),
  configCase(
    "known-browser-epoch-2",
    "knownBrowser.epoch raised to 2, as to revoke every known_browser cookie: the same routes, another fingerprint.",
    { file: { siteName: "Acme", knownBrowser: { epoch: 2 } }, env: OWNER_ENV, twoFactor: { totp: {} } },
    { effective: effective(TODAY, { knownBrowser: { enabled: true, epoch: 2, maxAgeDays: 30 } }), both: on(TODAY_ROUTES) },
  ),
  configCase(
    "known-browser-reserves",
    "Password and Google with linking, and both known-browser reserves away from their defaults; the other limits of signIn and social keep theirs.",
    {
      file: { siteName: "Acme", signIn: ["password", "google"], google: { link: true }, limits: { signIn: { knownBrowserPerHour: 3 }, social: { knownBrowserPerHour: 50 } } },
      env: { ...OWNER_ENV, ...GOOGLE_ENV },
      twoFactor: { totp: {} },
    },
    {
      effective: effective(WITH_OWNER, {
        google: { ...GOOGLE, link: true },
        limits: {
          ...LIMITS,
          signIn: { ...LIMITS.signIn, knownBrowserPerHour: 3 },
          social: { ...LIMITS.social, knownBrowserPerHour: 50 },
        },
        signIn: ["google", "password"],
        twoFactor: totp(),
      }),
      both: on([...TODAY_ROUTES, ...span("R12", "R16")]),
    },
  ),
  configCase(
    "known-browser-caps",
    "Password and Google with linking, and both reserves' caps away from their defaults; every other limit keeps its default.",
    {
      file: {
        siteName: "Acme",
        signIn: ["password", "google"],
        google: { link: true },
        limits: { signIn: { knownBrowserTotalPerHour: 50 }, social: { knownBrowserTotalPerHour: 1000 } },
      },
      env: { ...OWNER_ENV, ...GOOGLE_ENV },
      twoFactor: { totp: {} },
    },
    {
      effective: effective(WITH_OWNER, {
        google: { ...GOOGLE, link: true },
        limits: {
          ...LIMITS,
          signIn: { ...LIMITS.signIn, knownBrowserTotalPerHour: 50 },
          social: { ...LIMITS.social, knownBrowserTotalPerHour: 1000 },
        },
        signIn: ["google", "password"],
        twoFactor: totp(),
      }),
      both: on([...TODAY_ROUTES, ...span("R12", "R16")]),
    },
  ),
  configCase(
    "known-browser-account-shares",
    "Password and Google with linking, and both accounts' shares away from their defaults: signIn's below one reserve and social's above the cap. Both are allowed, since no rule ties the share to the reserve or the cap; the lower one binds first.",
    {
      file: {
        siteName: "Acme",
        signIn: ["password", "google"],
        google: { link: true },
        limits: { signIn: { knownBrowserPerAccountPerHour: 5 }, social: { knownBrowserPerAccountPerHour: 200 } },
      },
      env: { ...OWNER_ENV, ...GOOGLE_ENV },
      twoFactor: { totp: {} },
    },
    {
      effective: effective(WITH_OWNER, {
        google: { ...GOOGLE, link: true },
        limits: {
          ...LIMITS,
          signIn: { ...LIMITS.signIn, knownBrowserPerAccountPerHour: 5 },
          social: { ...LIMITS.social, knownBrowserPerAccountPerHour: 200 },
        },
        signIn: ["google", "password"],
        twoFactor: totp(),
      }),
      both: on([...TODAY_ROUTES, ...span("R12", "R16")]),
    },
  ),
  configCase(
    "known-browser-cap-below-reserve",
    "A signIn reserves' cap below one reserve is allowed: no rule ties the two, and the cap's 5 binds first. What a try past it does is in vectors/known-browser.json (counting).",
    { file: { siteName: "Acme", limits: { signIn: { knownBrowserTotalPerHour: 5 } } }, env: OWNER_ENV, twoFactor: { totp: {} } },
    { effective: effective(TODAY, { limits: { ...LIMITS, signIn: { ...LIMITS.signIn, knownBrowserTotalPerHour: 5 } } }), both: on(TODAY_ROUTES) },
  ),
  configCase(
    "known-browser-cap-default-follows-per-hour",
    "Each cap left out is its budget's perHour, so it follows a perHour the site sets: 60 for signIn and 250 for social.",
    {
      file: { siteName: "Acme", signIn: ["password", "google"], google: { link: true }, limits: { signIn: { perHour: 60 }, social: { perHour: 250 } } },
      env: { ...OWNER_ENV, ...GOOGLE_ENV },
      twoFactor: { totp: {} },
    },
    {
      effective: effective(WITH_OWNER, {
        google: { ...GOOGLE, link: true },
        limits: {
          ...LIMITS,
          signIn: { ...LIMITS.signIn, perHour: 60, knownBrowserTotalPerHour: 60 },
          social: { ...LIMITS.social, perHour: 250, knownBrowserTotalPerHour: 250 },
        },
        signIn: ["google", "password"],
        twoFactor: totp(),
      }),
      both: on([...TODAY_ROUTES, ...span("R12", "R16")]),
    },
  ),
  configCase(
    "known-browser-reserve-with-budget-off",
    "A signIn reserve next to relax.disableBudgets naming signIn: allowed, and it does nothing, since the reserve goes with its budget.",
    { file: { siteName: "Acme", limits: { signIn: { knownBrowserPerHour: 5 } }, relax: { disableBudgets: ["signIn"] } }, env: OWNER_ENV, twoFactor: { totp: {} } },
    {
      effective: effective(TODAY, { limits: { ...LIMITS, signIn: { ...LIMITS.signIn, knownBrowserPerHour: 5 } }, relax: { disableBudgets: ["signIn"] } }),
      both: on(TODAY_ROUTES),
    },
  ),
  configCase(
    "v21-hosted-domain-open-password",
    "A hosted domain with open password sign-up starts, with warning V21.",
    {
      file: { siteName: "Acme", signIn: ["password", "google"], signUp: ["password", "google"], google: { hostedDomain: "acme.example" } },
      env: { ...SMTP_ENV, ...GOOGLE_ENV },
    },
    {
      effective: effective({ google: { ...GOOGLE, hostedDomain: "acme.example" }, signIn: ["google", "password"], signUp: ["google", "password"] }),
      both: on(["R1", "R2", "R3", "R4", "R7", "R9", "R11", "R12", "R13"], ["V21"]),
    },
  ),
  configCase("v2-no-mail", "Open password sign-up with neither the SMTP env nor a Mailer.", { file: { siteName: "Acme", signUp: ["password"] } }, { both: off("V2") }),
  configCase(
    "v4-google-unused",
    "Google client env on a site whose sign-in doesn't use Google.",
    { file: { siteName: "Acme" }, env: { ...OWNER_ENV, ...GOOGLE_ENV } },
    { both: off("V4") },
  ),
  configCase("v7-no-way-in", "No sign-up and no owner: no way to make an account.", { file: { siteName: "Acme", signUp: [] } }, { both: off("V7") }),
  configCase(
    "v12-site-name-colon",
    "A siteName with a colon fails the character rules; the TOTP issuer defaults to it and fails the same rule.",
    { file: { siteName: "Acme: Sign-in" }, env: OWNER_ENV, twoFactor: { totp: {} } },
    { both: off("V12") },
  ),
  configCase(
    "v16-v25-empty-required-for",
    "requiredFor empty (V25), so no role needs TOTP, and setup at sign-in is then dead (V16).",
    { file: { siteName: "Acme" }, env: OWNER_ENV, twoFactor: { totp: { setup: "at-sign-in", requiredFor: [] } } },
    { both: off("V16", "V25") },
  ),
  configCase(
    "v25-unknown-role",
    "requiredFor names a role that isn't listed.",
    { file: { siteName: "Acme" }, env: OWNER_ENV, twoFactor: { totp: { requiredFor: ["admin"] } } },
    { both: off("V25") },
  ),
  configCase(
    "v19-unknown-key",
    "An unknown key in the settings file.",
    { file: { siteName: "Acme", signin: ["password"] }, env: OWNER_ENV },
    { both: off("V19") },
  ),
  configCase(
    "v19-mail-transport-in-file",
    "mail.transport in the settings file: only its env name LOCKSMITH_SMTP_PASSWORD is secret-class, so the key is V19, not V22.",
    { file: { siteName: "Acme", mail: { transport: { host: "127.0.0.1" } } }, env: OWNER_ENV },
    { both: off("V19") },
  ),
  configCase(
    "v19-reserve-on-a-budget-without-one",
    "limits.code.knownBrowserPerHour: only signIn and social have a known-browser reserve, so the key is unknown.",
    { file: { siteName: "Acme", limits: { code: { knownBrowserPerHour: 5 } } }, env: OWNER_ENV },
    { both: off("V19") },
  ),
  configCase(
    "v19-cap-on-a-budget-without-one",
    "limits.register.knownBrowserTotalPerHour: only signIn and social have reserves to cap, so the key is unknown.",
    { file: { siteName: "Acme", limits: { register: { knownBrowserTotalPerHour: 100 } } }, env: OWNER_ENV },
    { both: off("V19") },
  ),
  configCase(
    "v19-account-share-on-a-budget-without-one",
    "limits.signUp.knownBrowserPerAccountPerHour: only signIn and social have reserves, so only they have accounts' shares, and the key is unknown.",
    { file: { siteName: "Acme", limits: { signUp: { knownBrowserPerAccountPerHour: 20 } } }, env: OWNER_ENV },
    { both: off("V19") },
  ),
  configCase(
    "v19-known-browser-unknown-key",
    "An unknown key inside the knownBrowser block.",
    { file: { siteName: "Acme", knownBrowser: { maxAgeSeconds: 86400 } }, env: OWNER_ENV },
    { both: off("V19") },
  ),
  configCase(
    "v19-key-shown-escaped",
    "Unknown keys holding a line feed, a backslash, a letter outside ASCII, an emoji, both ends of printable ASCII and the controls just past them: each problem shows its setting escaped, so it stays one line.",
    { file: { siteName: "Acme", "sign\nIn": ["password"], "a\\b": 1, "caf\u00e9": 1, "\u{1f600}": 1, "a b~": 1, "\u001f\u007f": 1 }, env: OWNER_ENV },
    { both: { ...off("V19"), settings: ["\\u001f\\u007f", "\\ud83d\\ude00", "a b~", "a\\\\b", "caf\\u00e9", "sign\\u000aIn"] } },
  ),
  configCase(
    "v19-dotted-secret-key",
    "database.url written as one dotted name: a name holding a dot is one key, so it is unknown (V19), not the secret-class database.url (V22).",
    { file: { siteName: "Acme", "database.url": ENV.LOCKSMITH_DATABASE_URL }, env: OWNER_ENV },
    { both: off("V19") },
  ),
  configCase(
    "v19-dotted-file-key",
    "google.clientId written as one dotted name: an unknown key (V19), not google's clientId, so Google sign-in has no client id (V4).",
    { file: { siteName: "Acme", signIn: ["password", "google"], "google.clientId": GOOGLE_ENV.LOCKSMITH_GOOGLE_CLIENT_ID }, env: { ...OWNER_ENV, LOCKSMITH_GOOGLE_CLIENT_SECRET: GOOGLE_ENV.LOCKSMITH_GOOGLE_CLIENT_SECRET } },
    { both: off("V4", "V19") },
  ),
  configCase(
    "v19-dotted-nested-key",
    "limits.signIn.perHour written inside limits as one dotted name: a name holding a dot is one key at any level, so it is unknown (V19) and sets no limit.",
    { file: { siteName: "Acme", limits: { "signIn.perHour": 5 } }, env: OWNER_ENV },
    { both: off("V19") },
  ),
  configCase(
    "v19-dotted-relax-name",
    "relax.cookieDomain written at the top as one dotted name: a name holding a dot is one key, so it is an unknown top-level key (V19), not one under relax (V18).",
    { file: { siteName: "Acme", "relax.cookieDomain": "acme.example" }, env: OWNER_ENV },
    { both: off("V19") },
  ),
  configCase(
    "v20-google-without-roles",
    "Google sign-in with no Google sign-up, no Google invites and no linking.",
    { file: { siteName: "Acme", signIn: ["password", "google"], signUp: ["password"] }, env: { ...SMTP_ENV, ...GOOGLE_ENV } },
    { both: off("V20") },
  ),
  configCase(
    "v22-secret-in-file",
    "The secret in the settings file, with the same value as the env, is still refused.",
    { file: { siteName: "Acme", secret: ENV.LOCKSMITH_SECRET }, env: OWNER_ENV },
    { both: off("V22") },
  ),
  configCase(
    "v23-conflict",
    "The owner email in the file and in the env with different values.",
    { file: { siteName: "Acme", owner: { email: "boss@acme.example" } }, env: OWNER_ENV },
    { both: off("V23") },
  ),
  configCase("v1-empty-sign-in", "No sign-in method.", { file: { siteName: "Acme", signIn: [] }, env: OWNER_ENV }, { both: off("V1") }),
  configCase("v3-google-sign-up-only", "Google sign-up without Google sign-in.", { file: { siteName: "Acme", signUp: ["google"] } }, { both: off("V3") }),
  configCase(
    "v5-link-without-password",
    "Linking on a Google-only site.",
    { file: { siteName: "Acme", signIn: ["google"], signUp: ["google"], google: { link: true } }, env: GOOGLE_ENV },
    { both: off("V5") },
  ),
  configCase(
    "v6-alerts-without-mail",
    "An alert address with no mail.",
    { file: { siteName: "Acme" }, env: { ...OWNER_ENV, LOCKSMITH_ALERT_TO: "alerts@acme.example" } },
    { both: off("V6") },
  ),
  configCase(
    "v8-owner-role-unlisted",
    "owner.role names a role the list doesn't have.",
    { file: { siteName: "Acme", roles: ["member"], owner: { role: "admin" } }, env: OWNER_ENV },
    { both: off("V8") },
  ),
  configCase(
    "v8-sign-up-role-none",
    "Open password sign-up where the only role is the owner role: signUpRole has no role to take.",
    { file: { siteName: "Acme", roles: ["owner"], signUp: ["password"] }, env: { ...OWNER_ENV, ...SMTP_ENV } },
    { both: off("V8") },
  ),
  configCase(
    "v8-owner-role-without-email",
    "owner.role with no owner email: an owner setting that nothing uses.",
    { file: { siteName: "Acme", owner: { role: "member" } } },
    { both: off("V8") },
  ),
  configCase(
    "v9-owner-email-not-ascii",
    "An owner email that isn't plain ASCII.",
    { file: { siteName: "Acme" }, env: { LOCKSMITH_OWNER_EMAIL: "\u00f3wner@acme.example" } },
    { both: off("V9") },
  ),
  configCase(
    "v9-owner-email-long-local-part",
    "A 65-character local part: the account email rule takes it, the new-email rule doesn't.",
    { file: { siteName: "Acme" }, env: { LOCKSMITH_OWNER_EMAIL: `${"a".repeat(65)}@acme.example` } },
    { both: off("V9") },
  ),
  configCase(
    "v9-owner-email-255",
    "A 255-character owner email whose parts each fit.",
    { file: { siteName: "Acme" }, env: { LOCKSMITH_OWNER_EMAIL: `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(54)}.example` } },
    { both: off("V9") },
  ),
  configCase(
    "v9-alerts-to-label-hyphen",
    "An alert address whose domain label ends with a hyphen: the account email rule takes it, the new-email rule doesn't.",
    { file: { siteName: "Acme" }, env: { ...OWNER_ENV, ...SMTP_ENV, LOCKSMITH_ALERT_TO: "alerts@acme-.example" } },
    { both: off("V9") },
  ),
  configCase(
    "v10-http-base-url",
    "An http baseURL off loopback.",
    { file: { siteName: "Acme" }, env: { ...OWNER_ENV, LOCKSMITH_BASE_URL: "http://acme.example" } },
    { both: off("V10") },
  ),
  configCase(
    "v10-remote-database-without-tls",
    "A remote database URL with no sslmode.",
    { file: { siteName: "Acme" }, env: { ...OWNER_ENV, LOCKSMITH_DATABASE_URL: "postgres://locksmith:contract-case@db.acme.example:5432/locksmith" } },
    { both: off("V10") },
  ),
  configCase(
    "v10-smtp-incomplete",
    "Open password sign-up with only LOCKSMITH_SMTP_HOST: half an SMTP env is refused, not taken as no mail.",
    { file: { siteName: "Acme", signUp: ["password"] }, env: { LOCKSMITH_SMTP_HOST: "127.0.0.1" } },
    { both: off("V10") },
  ),
  configCase(
    "v10-allowed-host-upper-case",
    "An allowed host with an upper-case letter.",
    { file: { siteName: "Acme" }, env: { ...OWNER_ENV, LOCKSMITH_ALLOWED_HOSTS: "Acme.example" } },
    { both: off("V10") },
  ),
  configCase(
    "v11-better-auth-secrets",
    "BETTER_AUTH_SECRETS in the environment.",
    { file: { siteName: "Acme" }, env: { ...OWNER_ENV, BETTER_AUTH_SECRETS: "1:contract-case-better-auth-secret-0123456789" } },
    { both: off("V11") },
  ),
  configCase(
    "v11-better-auth-trusted-origins",
    "BETTER_AUTH_TRUSTED_ORIGINS in the environment.",
    { file: { siteName: "Acme" }, env: { ...OWNER_ENV, BETTER_AUTH_TRUSTED_ORIGINS: "https://other.example" } },
    { both: off("V11") },
  ),
  configCase(
    "v13-sign-in-under-base-path",
    "The sign-in page under basePath.",
    { file: { siteName: "Acme", pages: { signIn: "/api/auth/sign-in" } }, env: OWNER_ENV },
    { both: off("V13") },
  ),
  configCase(
    "v13-sign-in-redirects-to-itself",
    "The sign-in page is also the page after sign-in.",
    { file: { siteName: "Acme", pages: { signIn: "/start", afterSignIn: "/start" } }, env: OWNER_ENV },
    { both: off("V13") },
  ),
  configCase("v14-out-of-range", "invites.days above 7.", { file: { siteName: "Acme", invites: { days: 8 } }, env: OWNER_ENV }, { both: off("V14") }),
  configCase(
    "v14-ten-digit-integer",
    "A limit with ten digits fails the integer rule.",
    { file: { siteName: "Acme", limits: { signIn: { perHour: 3000000000 } } }, env: OWNER_ENV },
    { both: off("V14") },
  ),
  configCase(
    "v14-integer-with-fraction",
    "60.0 in the file: the integer rule reads the number's text, given in fileText.",
    { file: { siteName: "Acme", selfInviteMinutes: 60 }, fileText: '{"siteName":"Acme","selfInviteMinutes":60.0}', env: OWNER_ENV },
    { both: off("V14") },
  ),
  configCase(
    "v14-integer-with-exponent",
    "7e0 in the file.",
    { file: { siteName: "Acme", invites: { days: 7 } }, fileText: '{"siteName":"Acme","invites":{"days":7e0}}', env: OWNER_ENV },
    { both: off("V14") },
  ),
  configCase(
    "v14-password-min-above-max",
    "password.minLength above password.maxLength, each in its range.",
    { file: { siteName: "Acme", password: { minLength: 100, maxLength: 20 } }, env: OWNER_ENV },
    { both: off("V14") },
  ),
  configCase(
    "v14-password-max-below-relax-min",
    "password.maxLength below relax.passwordMinLength, each in its range: the problem is password.maxLength's, so V14, not V18.",
    { file: { siteName: "Acme", password: { maxLength: 20 }, relax: { passwordMinLength: 30 } }, env: OWNER_ENV },
    { both: off("V14") },
  ),
  configCase(
    "v14-known-browser-max-age-0",
    "knownBrowser.maxAgeDays below 1.",
    { file: { siteName: "Acme", knownBrowser: { maxAgeDays: 0 } }, env: OWNER_ENV },
    { both: off("V14") },
  ),
  configCase(
    "v14-known-browser-max-age-401",
    "knownBrowser.maxAgeDays above the 400 days browsers keep a cookie.",
    { file: { siteName: "Acme", knownBrowser: { maxAgeDays: 401 } }, env: OWNER_ENV },
    { both: off("V14") },
  ),
  configCase(
    "v14-known-browser-max-age-fraction",
    "30.0 days in the file: the integer rule reads the number's text.",
    { file: { siteName: "Acme", knownBrowser: { maxAgeDays: 30 } }, fileText: '{"siteName":"Acme","knownBrowser":{"maxAgeDays":30.0}}', env: OWNER_ENV },
    { both: off("V14") },
  ),
  configCase(
    "v14-known-browser-epoch-0",
    "knownBrowser.epoch below 1.",
    { file: { siteName: "Acme", knownBrowser: { epoch: 0 } }, env: OWNER_ENV },
    { both: off("V14") },
  ),
  configCase(
    "v14-known-browser-epoch-ten-digits",
    "knownBrowser.epoch with ten digits fails the integer rule.",
    { file: { siteName: "Acme", knownBrowser: { epoch: 1000000000 } }, env: OWNER_ENV },
    { both: off("V14") },
  ),
  configCase(
    "v14-known-browser-epoch-fraction",
    "2.0 in the file: the integer rule reads the number's text.",
    { file: { siteName: "Acme", knownBrowser: { epoch: 2 } }, fileText: '{"siteName":"Acme","knownBrowser":{"epoch":2.0}}', env: OWNER_ENV },
    { both: off("V14") },
  ),
  configCase(
    "v14-sign-in-reserve-0",
    "limits.signIn.knownBrowserPerHour below 1.",
    { file: { siteName: "Acme", limits: { signIn: { knownBrowserPerHour: 0 } } }, env: OWNER_ENV },
    { both: off("V14") },
  ),
  configCase(
    "v14-social-reserve-ten-digits",
    "limits.social.knownBrowserPerHour with ten digits fails the integer rule.",
    { file: { siteName: "Acme", limits: { social: { knownBrowserPerHour: 3000000000 } } }, env: OWNER_ENV },
    { both: off("V14") },
  ),
  configCase(
    "v14-sign-in-account-share-0",
    "limits.signIn.knownBrowserPerAccountPerHour below 1.",
    { file: { siteName: "Acme", limits: { signIn: { knownBrowserPerAccountPerHour: 0 } } }, env: OWNER_ENV },
    { both: off("V14") },
  ),
  configCase(
    "v14-social-account-share-ten-digits",
    "limits.social.knownBrowserPerAccountPerHour with ten digits fails the integer rule.",
    { file: { siteName: "Acme", limits: { social: { knownBrowserPerAccountPerHour: 5000000000 } } }, env: OWNER_ENV },
    { both: off("V14") },
  ),
  configCase(
    "v14-account-share-fraction",
    "20.0 in the file: the integer rule reads the number's text.",
    {
      file: { siteName: "Acme", limits: { social: { knownBrowserPerAccountPerHour: 20 } } },
      fileText: '{"siteName":"Acme","limits":{"social":{"knownBrowserPerAccountPerHour":20.0}}}',
      env: OWNER_ENV,
    },
    { both: off("V14") },
  ),
  configCase(
    "v14-sign-in-cap-0",
    "limits.signIn.knownBrowserTotalPerHour below 1.",
    { file: { siteName: "Acme", limits: { signIn: { knownBrowserTotalPerHour: 0 } } }, env: OWNER_ENV },
    { both: off("V14") },
  ),
  configCase(
    "v14-social-cap-ten-digits",
    "limits.social.knownBrowserTotalPerHour with ten digits fails the integer rule.",
    { file: { siteName: "Acme", limits: { social: { knownBrowserTotalPerHour: 1000000000 } } }, env: OWNER_ENV },
    { both: off("V14") },
  ),
  configCase(
    "v14-cap-fraction",
    "200.0 in the file: the integer rule reads the number's text.",
    { file: { siteName: "Acme", limits: { signIn: { knownBrowserTotalPerHour: 200 } } }, fileText: '{"siteName":"Acme","limits":{"signIn":{"knownBrowserTotalPerHour":200.0}}}', env: OWNER_ENV },
    { both: off("V14") },
  ),
  configCase(
    "v14-smtp-port",
    "An SMTP port above 65535.",
    { file: { siteName: "Acme", signUp: ["password"] }, env: { ...SMTP_ENV, LOCKSMITH_SMTP_PORT: "70000" } },
    { both: off("V14") },
  ),
  configCase(
    "v15-hosted-domain-upper-case",
    "A hosted domain with an upper-case letter.",
    { file: { siteName: "Acme", signIn: ["password", "google"], google: { hostedDomain: "Acme.example", link: true } }, env: { ...OWNER_ENV, ...GOOGLE_ENV } },
    { both: off("V15") },
  ),
  configCase(
    "v18-unknown-relax-key",
    "A relaxation that doesn't exist.",
    { file: { siteName: "Acme", relax: { trustDevice: true } }, env: OWNER_ENV },
    { both: off("V18") },
  ),
  configCase(
    "v18-dotted-relax-key",
    "password.minLength written inside relax as one dotted name: an unknown relax key, so V18, not V19.",
    { file: { siteName: "Acme", relax: { "password.minLength": 8 } }, env: OWNER_ENV },
    { both: off("V18") },
  ),
  configCase(
    "v18-relax-key-out-of-home",
    "relax.consumerDatabase, a code-only key, in the settings file: a problem under relax is V18, not V19.",
    { file: { siteName: "Acme", relax: { consumerDatabase: true } }, env: OWNER_ENV },
    { both: off("V18") },
  ),
  configCase(
    "v18-relax-out-of-range",
    "relax.sessionMaxAgeSeconds below 300: a problem under relax is V18, not V14.",
    { file: { siteName: "Acme", relax: { sessionMaxAgeSeconds: 100 } }, env: OWNER_ENV },
    { both: off("V18") },
  ),
  configCase(
    "v18-password-min-length-twice",
    "relax.passwordMinLength next to password.minLength: a problem under relax.",
    { file: { siteName: "Acme", password: { minLength: 16 }, relax: { passwordMinLength: 8 } }, env: OWNER_ENV },
    { both: off("V18") },
  ),
  configCase(
    "v23-smtp-env-and-mailer",
    "The SMTP env and a Mailer in code: two parts of mail.transport.",
    { file: { siteName: "Acme", signUp: ["password"] }, env: SMTP_ENV, mailer: true },
    { both: off("V23") },
  ),
  configCase(
    "v28-duplicate-key",
    "siteName twice in the file: JSON.parse would keep the last one, and strict JSON refuses it.",
    { file: { siteName: "Acme" }, fileText: '{"siteName":"Other","siteName":"Acme"}', env: OWNER_ENV },
    { both: off("V28") },
  ),
  configCase("v28-bom", "A file that starts with a BOM.", { file: {}, fileText: '\uFEFF{"siteName":"Acme"}', env: OWNER_ENV }, { both: off("V28") }),
  configCase("v28-trailing-data", "Text after the object.", { file: {}, fileText: '{"siteName":"Acme"} {}', env: OWNER_ENV }, { both: off("V28") }),
  configCase(
    "v28-bom-and-better-auth-secrets",
    "A file with a BOM next to BETTER_AUTH_SECRETS: V28 is then the only problem reported, so no V11.",
    { file: {}, fileText: '\uFEFF{"siteName":"Acme"}', env: { ...OWNER_ENV, BETTER_AUTH_SECRETS: "1:contract-case-better-auth-secret-0123456789" } },
    { both: off("V28") },
  ),
  configCase(
    "oidc-on",
    "The oidc block and the Oidc() option. Kotlin starts with OIDC off (V27: the key is a placeholder) and records the block's default basePath; TypeScript throws V24.",
    { file: { siteName: "Acme", oidc: {} }, env: { ...OWNER_ENV, ...OIDC_ENV }, twoFactor: { totp: {} }, oidc: true },
    { effective: OIDC_DEFAULT, kotlin: oidcOff(on(TODAY_ROUTES)), ts: tsThrows("V24") },
  ),
  configCase(
    "oidc-other-clients",
    "oidc-on with only LOCKSMITH_OIDC_CLIENTS changed: the client list is left out, so the fingerprint is the same.",
    {
      file: { siteName: "Acme", oidc: {} },
      env: { ...OWNER_ENV, ...OIDC_ENV, LOCKSMITH_OIDC_CLIENTS: OIDC_OTHER_CLIENTS },
      twoFactor: { totp: {} },
      oidc: true,
    },
    { effective: OIDC_DEFAULT, kotlin: oidcOff(on(TODAY_ROUTES)), ts: tsThrows("V24") },
  ),
  configCase(
    "oidc-base-path",
    "An oidc block with its own basePath.",
    { file: { siteName: "Acme", oidc: { basePath: "/oauth" } }, env: { ...OWNER_ENV, ...OIDC_ENV }, twoFactor: { totp: {} }, oidc: true },
    {
      effective: effective(WITH_OWNER, { oidc: { basePath: "/oauth", option: true }, twoFactor: totp() }),
      kotlin: oidcOff(on(TODAY_ROUTES)),
      ts: tsThrows("V24"),
    },
  ),
  configCase(
    "oidc-block-without-option",
    "The oidc block with no Oidc() option in code.",
    { file: { siteName: "Acme", oidc: {} }, env: { ...OWNER_ENV, ...OIDC_ENV }, twoFactor: { totp: {} } },
    { kotlin: off("V24"), ts: tsThrows("V24") },
  ),
  configCase(
    "oidc-option-without-block",
    "The Oidc() option with no oidc block in the file. TypeScript has no Oidc() option, so the case is Kotlin's only.",
    { file: { siteName: "Acme" }, env: { ...OWNER_ENV, ...OIDC_ENV }, twoFactor: { totp: {} }, oidc: true },
    { kotlin: off("V24"), ts: null },
  ),
  configCase(
    "oidc-env-only",
    "The LOCKSMITH_OIDC_* env names with neither the block nor the option.",
    { file: { siteName: "Acme" }, env: { ...OWNER_ENV, ...OIDC_ENV }, twoFactor: { totp: {} } },
    { kotlin: off("V24"), ts: tsThrows("V24") },
  ),
  configCase(
    "oidc-env-empty",
    "The LOCKSMITH_OIDC_* env names set to empty text count as unset: no oidc part, so both readers start with today's fingerprint.",
    { file: { siteName: "Acme" }, env: { ...OWNER_ENV, LOCKSMITH_OIDC_SIGNING_KEY: "", LOCKSMITH_OIDC_CLIENTS: "" }, twoFactor: { totp: {} } },
    { effective: TODAY, both: on(TODAY_ROUTES) },
  ),
  configCase(
    "oidc-base-path-overlap",
    "oidc.basePath under basePath.",
    { file: { siteName: "Acme", oidc: { basePath: "/api/auth/oauth2" } }, env: { ...OWNER_ENV, ...OIDC_ENV }, twoFactor: { totp: {} }, oidc: true },
    { kotlin: oidcOff(off("V26")), ts: tsThrows("V24", "V26") },
  ),
  configCase(
    "oidc-page-within-base-path",
    "pages.signIn within oidc.basePath: on Kotlin Locksmith would own the sign-in page.",
    {
      file: { siteName: "Acme", pages: { signIn: "/api/oauth2/login" }, oidc: {} },
      env: { ...OWNER_ENV, ...OIDC_ENV },
      twoFactor: { totp: {} },
      oidc: true,
    },
    { kotlin: oidcOff(off("V26")), ts: tsThrows("V24", "V26") },
  ),
  configCase(
    "oidc-unknown-key",
    "An unknown key inside the oidc block.",
    { file: { siteName: "Acme", oidc: { issuer: BASE_URL } }, env: { ...OWNER_ENV, ...OIDC_ENV }, twoFactor: { totp: {} }, oidc: true },
    { kotlin: oidcOff(off("V19")), ts: tsThrows("V19", "V24") },
  ),
];
