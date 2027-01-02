// Every config key with its homes, env names and secret class, as contract/config/options.json has them,
// and the budgets of contract/routes.json. tests/config/schema.test.ts holds both to the contract.

export type Home = "file" | "env" | "code";

export interface KeySpec {
  readonly key: string;
  readonly homes: readonly Home[];
  readonly env?: string | readonly string[];
  /** true: the key is secret-class (V22). A list: only those env names are. */
  readonly secret?: true | readonly string[];
}

const SMTP_ENV = [
  "LOCKSMITH_SMTP_HOST",
  "LOCKSMITH_SMTP_PORT",
  "LOCKSMITH_SMTP_USER",
  "LOCKSMITH_SMTP_PASSWORD",
  "LOCKSMITH_SMTP_SECURE",
  "LOCKSMITH_MAIL_FROM",
] as const;

const key = (name: string, homes: Home[], env?: KeySpec["env"], secret?: KeySpec["secret"]): KeySpec => ({
  key: name,
  homes,
  ...(env === undefined ? {} : { env }),
  ...(secret === undefined ? {} : { secret }),
});

export const KEYS: readonly KeySpec[] = [
  key("siteName", ["file"]),
  key("baseURL", ["env", "code"], "LOCKSMITH_BASE_URL"),
  key("secret", ["env", "code"], "LOCKSMITH_SECRET", true),
  key("database.url", ["env", "code"], "LOCKSMITH_DATABASE_URL", true),
  key("database.migrationUrl", ["env", "code"], "LOCKSMITH_DATABASE_URL_UNPOOLED", true),
  key("database.poolMax", ["file"]),
  key("signIn", ["file"]),
  key("signUp", ["file"]),
  key("signUpRole", ["file"]),
  key("selfInviteMinutes", ["file"]),
  key("owner.email", ["env", "file"], "LOCKSMITH_OWNER_EMAIL"),
  key("owner.role", ["file"]),
  key("roles", ["file"]),
  key("roles[].name", ["file"]),
  key("roles[].label", ["file"]),
  key("roles[].alerts", ["file"]),
  key("google.clientId", ["env", "file"], "LOCKSMITH_GOOGLE_CLIENT_ID"),
  key("google.clientSecret", ["env", "code"], "LOCKSMITH_GOOGLE_CLIENT_SECRET", true),
  key("google.hostedDomain", ["file"]),
  key("google.link", ["file"]),
  key("mail.transport", ["env", "code"], SMTP_ENV, ["LOCKSMITH_SMTP_PASSWORD"]),
  key("mail.notifyAccount", ["file"]),
  key("alerts.to", ["env", "file"], "LOCKSMITH_ALERT_TO"),
  key("copy", ["file"]),
  key("network.trustProxyHops", ["env", "file"], "LOCKSMITH_TRUST_PROXY_HOPS"),
  key("network.allowedHosts", ["env", "file"], "LOCKSMITH_ALLOWED_HOSTS"),
  key("basePath", ["file"]),
  key("pages.signIn", ["file"]),
  key("pages.afterSignIn", ["file"]),
  key("cookiePrefix", ["file"]),
  key("password.minLength", ["file"]),
  key("password.maxLength", ["file"]),
  key("invites.days", ["file"]),
  key("invites.wrongCodes", ["file"]),
  key("knownBrowser.enabled", ["file"]),
  key("knownBrowser.epoch", ["file"]),
  key("knownBrowser.maxAgeDays", ["file"]),
  key("limits.<budget>.perMinute", ["file"]),
  key("limits.<budget>.perHour", ["file"]),
  key("limits.<budget>.perClientPerHour", ["file"]),
  key("limits.signIn.knownBrowserPerHour", ["file"]),
  key("limits.social.knownBrowserPerHour", ["file"]),
  key("limits.signIn.knownBrowserPerAccountPerHour", ["file"]),
  key("limits.social.knownBrowserPerAccountPerHour", ["file"]),
  key("limits.signIn.knownBrowserTotalPerHour", ["file"]),
  key("limits.social.knownBrowserTotalPerHour", ["file"]),
  key("oidc", ["file"]),
  key("oidc.basePath", ["file"]),
  key("oidc.signingKey", ["env", "code"], "LOCKSMITH_OIDC_SIGNING_KEY", true),
  key("oidc.clients", ["env", "code"], "LOCKSMITH_OIDC_CLIENTS", true),
  key("relax.extraTrustedOrigins", ["file"]),
  key("relax.sessionMaxAgeSeconds", ["file"]),
  key("relax.disableBudgets", ["file"]),
  key("relax.passwordMinLength", ["file"]),
  key("relax.cookieDomain", ["file"]),
  key("relax.consumerDatabase", ["code"]),
  key("relax.googleSignUpAnyVerifiedEmail", ["file"]),
  key("twoFactor", ["code"]),
  key("twoFactor.totp.requiredFor", ["code"]),
  key("twoFactor.totp.setup", ["code"]),
  key("twoFactor.totp.issuer", ["code"]),
  key("onEvent", ["code"]),
  key("onInvalid", ["code"]),
];

export type BudgetName = "signIn" | "register" | "code" | "setup" | "signUp" | "social";

export interface Limit {
  readonly perMinute: number;
  readonly perHour: number;
  readonly perClientPerHour: number;
}

/** A known-browser reserve, each account's share of the cap, and the cap on the reserves (CONTRACT.md, Known browsers). */
export interface Reserve {
  readonly knownBrowserPerHour: number;
  readonly knownBrowserPerAccountPerHour: number;
  readonly knownBrowserTotalPerHour: number;
}

/** routes.json's budgets: the default limits, and the default reserve and account's share of a budget that has them. */
export const BUDGETS = {
  signIn: { perMinute: 20, perHour: 40, perClientPerHour: 10, knownBrowserPerHour: 10, knownBrowserPerAccountPerHour: 20 },
  register: { perMinute: 10, perHour: 30, perClientPerHour: 8 },
  code: { perMinute: 10, perHour: 60, perClientPerHour: 15 },
  setup: { perMinute: 10, perHour: 30, perClientPerHour: 8 },
  signUp: { perMinute: 10, perHour: 30, perClientPerHour: 8 },
  social: { perMinute: 20, perHour: 100, perClientPerHour: 25, knownBrowserPerHour: 25, knownBrowserPerAccountPerHour: 50 },
} as const satisfies { readonly [B in BudgetName]: Limit & Partial<Pick<Reserve, "knownBrowserPerHour" | "knownBrowserPerAccountPerHour">> };

type ReserveBudget = { [B in BudgetName]: "knownBrowserPerHour" extends keyof (typeof BUDGETS)[B] ? B : never }[BudgetName];

/** Each budget's limits, and the reserve, the account's share and the cap on a budget whose defaults hold a reserve. */
export type Limits = { readonly [B in BudgetName]: B extends ReserveBudget ? Limit & Reserve : Limit };

export const BUDGET_NAMES = Object.keys(BUDGETS) as BudgetName[];

/** The keys a part's objects are read by: limits spelled out per budget; roles[] and twoFactor.* are read inside their key. */
export const LEAVES: ReadonlyMap<string, KeySpec> = new Map(
  KEYS.flatMap((spec): [string, KeySpec][] => {
    if (spec.key.includes("[]") || spec.key.startsWith("twoFactor.") || spec.key === "oidc") return [];
    const field = spec.key.match(/^limits\.<budget>\.(\w+)$/)?.[1];
    if (field !== undefined) return BUDGET_NAMES.map((budget) => [`limits.${budget}.${field}`, spec]);
    return [[spec.key, spec]];
  }),
);

/** The objects that hold leaves, such as google, limits.signIn and oidc. */
export const CONTAINERS: ReadonlySet<string> = new Set(
  [...LEAVES.keys()].flatMap((leaf) => {
    const parts = leaf.split(".");
    return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join("."));
  }),
);

export const SMTP_ENV_NAMES: readonly string[] = SMTP_ENV;
