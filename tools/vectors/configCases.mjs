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
// The key is a placeholder and the client hashes are of "contract-case-client-secret-1" and "-2": no case here asserts V27.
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
  signIn: { perClientPerHour: 10, perHour: 40, perMinute: 20 },
  signUp: { perClientPerHour: 8, perHour: 30, perMinute: 10 },
  social: { perClientPerHour: 25, perHour: 100, perMinute: 20 },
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
 * @typedef {{ problems: string[], warnings?: string[], routes?: string[], throws?: boolean } | null} Expect
 * @typedef {{
 *   id: string,
 *   description: string,
 *   input: { file: Record<string, unknown>, env: Record<string, string>, code: { twoFactor: unknown, mailer: boolean, oidc: boolean } },
 *   effective?: Record<string, unknown>,
 *   ts: Expect,
 *   kotlin: Expect,
 * }} ConfigCase
 */

/**
 * @param {string} id
 * @param {string} description
 * @param {{ file: Record<string, unknown>, env?: Record<string, string>, twoFactor?: unknown, mailer?: boolean, oidc?: boolean }} input
 * @param {{ effective?: Record<string, unknown>, ts?: Expect, kotlin?: Expect, both?: Expect }} expect
 * @returns {ConfigCase}
 */
function configCase(id, description, input, expect) {
  const both = expect.both;
  return {
    id,
    description,
    input: {
      file: input.file,
      env: { ...ENV, ...input.env },
      code: { twoFactor: input.twoFactor ?? null, mailer: input.mailer ?? false, oidc: input.oidc ?? false },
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
        limits: {
          signIn: { perMinute: 20, perHour: 40, perClientPerHour: 10 },
          register: { perMinute: 10, perHour: 30, perClientPerHour: 8 },
          code: { perMinute: 10, perHour: 60, perClientPerHour: 15 },
          setup: { perMinute: 10, perHour: 30, perClientPerHour: 8 },
          signUp: { perMinute: 10, perHour: 30, perClientPerHour: 8 },
          social: { perMinute: 20, perHour: 100, perClientPerHour: 25 },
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
  configCase(
    "oidc-on",
    "The oidc block and the Oidc() option. Kotlin starts and records the block's default basePath; TypeScript throws V24.",
    { file: { siteName: "Acme", oidc: {} }, env: { ...OWNER_ENV, ...OIDC_ENV }, twoFactor: { totp: {} }, oidc: true },
    { effective: OIDC_DEFAULT, kotlin: on(TODAY_ROUTES), ts: tsThrows("V24") },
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
    { effective: OIDC_DEFAULT, kotlin: on(TODAY_ROUTES), ts: tsThrows("V24") },
  ),
  configCase(
    "oidc-base-path",
    "An oidc block with its own basePath.",
    { file: { siteName: "Acme", oidc: { basePath: "/oauth" } }, env: { ...OWNER_ENV, ...OIDC_ENV }, twoFactor: { totp: {} }, oidc: true },
    {
      effective: effective(WITH_OWNER, { oidc: { basePath: "/oauth", option: true }, twoFactor: totp() }),
      kotlin: on(TODAY_ROUTES),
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
    "oidc-base-path-overlap",
    "oidc.basePath under basePath.",
    { file: { siteName: "Acme", oidc: { basePath: "/api/auth/oauth2" } }, env: { ...OWNER_ENV, ...OIDC_ENV }, twoFactor: { totp: {} }, oidc: true },
    { kotlin: off("V26"), ts: tsThrows("V24", "V26") },
  ),
  configCase(
    "oidc-unknown-key",
    "An unknown key inside the oidc block.",
    { file: { siteName: "Acme", oidc: { issuer: BASE_URL } }, env: { ...OWNER_ENV, ...OIDC_ENV }, twoFactor: { totp: {} }, oidc: true },
    { kotlin: off("V19"), ts: tsThrows("V19", "V24") },
  ),
];
