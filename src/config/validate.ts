// The V-rules of CONTRACT.md (Config, Startup validation) over the composed parts, and the effective settings.
import { env as betterAuthEnv } from "@better-auth/core/env";
import type { TotpSetup } from "../totp/module.js";
import type { Collected, Given } from "./compose.js";
import { derive } from "./derive.js";
import type { EnvPart } from "./env.js";
import type { ConfigProblem, Rule } from "./errors.js";
import { readSmtp } from "./mail.js";
import {
  asciiLower,
  databaseUrlOf,
  hostOf,
  integerFromText,
  isBasePath,
  isCookiePrefix,
  isHost,
  isInteger,
  isIpHost,
  isNewEmail,
  isPage,
  isPlainObject,
  isRoleName,
  isSecret,
  isSiteName,
  MAX_INTEGER,
  originOf,
  overlap,
  printableAscii,
  slug,
  wellFormed,
  within,
} from "./parse.js";
import { Redacted } from "./redact.js";
import { BUDGET_NAMES, BUDGETS, type BudgetName, type Limit, type Limits, type Reserve } from "./schema.js";
import type { Listener, Mailer, MailTransport, PoolLike, Relax, Role, Settings, SignInMethod, SignUpMethod } from "./types.js";

type Read<T> = { readonly value: T } | { readonly reason: string };
const ok = <T>(value: T): Read<T> => ({ value });
const no = (reason: string): Read<never> => ({ reason });
const then = <T, U>(read: Read<T>, next: (value: T) => Read<U>): Read<U> => ("reason" in read ? read : next(read.value));

const text = (given: Given): Read<string> => {
  if (typeof given.value !== "string") return no("must be text");
  return wellFormed(given.value) ? ok(given.value) : no("holds U+FFFD or an unpaired surrogate");
};
const textWhere = (test: (text: string) => boolean, reason: string) => (given: Given) => then(text(given), (value) => (test(value) ? ok(value) : no(reason)));

const integer = (min: number, max: number) => (given: Given): Read<number> => {
  const value = given.part === "env" ? integerFromText(String(given.value)) : isInteger(given.value) ? given.value : undefined;
  if (value === undefined) return no("must be a whole number written in at most nine digits, with no leading zero");
  return value >= min && value <= max ? ok(value) : no(`must be from ${min} to ${max}`);
};

// No boolean key has an env home.
const boolean = (given: Given): Read<boolean> => (typeof given.value === "boolean" ? ok(given.value) : no("must be true or false"));

const list = (given: Given): Read<string[]> => {
  const items: unknown = given.part === "env" ? String(given.value).split(",") : given.value;
  if (!Array.isArray(items) || !items.every((item): item is string => typeof item === "string")) return no("must be a list of text");
  if (!items.every(wellFormed)) return no("holds U+FFFD or an unpaired surrogate");
  return new Set(items).size === items.length ? ok(items) : no("holds a value twice");
};
const listOf = <T extends string>(allowed: readonly T[], reason: string) => (given: Given) =>
  then(list(given), (items) => (items.every((item) => (allowed as readonly string[]).includes(item)) ? ok(items as T[]) : no(reason)));
const sameSet = (a: readonly string[] | null, b: readonly string[] | null) => a !== null && b !== null && a.length === b.length && a.every((item) => b.includes(item));

const SIGN_IN: readonly SignInMethod[] = ["password", "google"];
const SIGN_UP: readonly SignUpMethod[] = ["invite", "password", "google"];
const ROLE_KEYS = ["name", "label", "alerts"];
const TOTP_KEYS = ["requiredFor", "setup", "issuer"];
const IPV4_FORM = "a host ending in a number must be four numbers 0-255 with no leading zero";

export interface Outcome {
  readonly settings: Settings | undefined;
  readonly problems: readonly ConfigProblem[];
  readonly warnings: readonly ConfigProblem[];
  readonly onInvalid: "off" | "throw";
}

/** Defined once every rule has passed: a key read as undefined has a problem of its own. */
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("a config value is missing after every rule passed");
  return value;
}

export function validate(collected: Collected, env: EnvPart, smtpAdapterPresent: () => boolean): Outcome {
  const problems: ConfigProblem[] = [...collected.problems];
  const warnings: ConfigProblem[] = [];
  const problem = (rule: Rule, setting: string, reason: string) => problems.push({ rule, setting, reason });
  const givens = (key: string) => collected.given.get(key) ?? [];
  const has = (key: string) => givens(key).length > 0;

  /** The key's value: the fallback when no part gives it, undefined when every part's value fails its rule. */
  function value<T>(key: string, rule: Rule, read: (given: Given) => Read<T>, fallback: T, same: (a: T, b: T) => boolean = Object.is): T | undefined {
    if (!has(key)) return fallback;
    let first: { value: T } | undefined;
    for (const given of givens(key)) {
      const result = read(given);
      if ("reason" in result) problem(rule, given.setting, result.reason);
      else if (first === undefined) first = result;
      else if (!same(first.value, result.value)) problem("V23", key, "is given in two parts with different values");
    }
    return first?.value;
  }
  const need = (key: string, rule: Rule) => {
    if (!has(key)) problem(rule, key, "is required");
  };

  // Site and secrets.
  const siteName = value("siteName", "V12", textWhere(isSiteName, "must be 1-64 printable ASCII characters, without ':'"), undefined);
  need("siteName", "V12");
  const origin = (raw: string) => {
    const read = originOf(raw);
    return read === undefined ? no(`must be an https origin, or http on loopback, and ${IPV4_FORM}`) : ok(read);
  };
  const baseURL = value("baseURL", "V10", (given) => then(text(given), origin), undefined);
  need("baseURL", "V10");
  const secret = value("secret", "V10", textWhere(isSecret, "must be 32 or more printable ASCII characters, not Better Auth's example"), undefined);
  need("secret", "V10");

  const consumer = value("relax.consumerDatabase", "V18", (given) => (isPool(given.value) ? ok(given.value) : no("must be a pool with connect and query")), null);
  const databaseUrl = (given: Given) =>
    then(text(given), (raw) => {
      const read = databaseUrlOf(raw);
      return "reason" in read ? no(read.reason) : ok(read.url);
    });
  const url = value("database.url", "V10", databaseUrl, null);
  if (!has("relax.consumerDatabase")) need("database.url", "V10");
  const migrationUrl = value("database.migrationUrl", "V10", databaseUrl, null);
  const poolMax = value("database.poolMax", "V14", integer(1, 20), 5);

  // Sign-in and sign-up.
  const signIn = value<SignInMethod[]>("signIn", "V1", (given) => then(listOf(SIGN_IN, "may hold only password and google")(given), (items) => (items.length > 0 ? ok(items) : no("needs a method"))), ["password"]);
  const signUp = value<SignUpMethod[]>("signUp", "V1", listOf(SIGN_UP, "may hold only invite, password and google"), ["invite"]);
  const signInHas = (method: SignInMethod) => signIn?.includes(method);
  const signUpHas = (method: SignUpMethod) => signUp?.includes(method);

  // Owner and roles.
  const ownerGiven = has("owner.email");
  const ownerEmail = value("owner.email", "V9", (given) => then(textWhere(isNewEmail, "must pass the new-email rule")(given), (email) => ok(asciiLower(email))), null);
  const ownerRoleName = value("owner.role", "V8", text, null);
  if (has("owner.role") && !ownerGiven) problem("V8", "owner.role", "needs owner.email");
  const roleInputs = has("roles") ? readRoles(givens("roles")[0], problem) : [{ name: "member" }, ...(ownerGiven ? [{ name: "owner" }] : [])];
  const roleNames = roleInputs?.map((role) => role.name);
  const ownerRole = !ownerGiven ? null : roleNames === undefined || ownerRoleName === undefined ? undefined : (ownerRoleName ?? roleNames[roleNames.length - 1]);
  if (ownerRoleName !== null && ownerRoleName !== undefined && roleNames && !roleNames.includes(ownerRoleName)) problem("V8", "owner.role", "must be a listed role");
  const invitable = roleNames === undefined || ownerRole === undefined ? undefined : roleNames.filter((role) => role !== ownerRole);
  if (signUpHas("invite") && invitable?.length === 0) problem("V8", "roles", "invites need a role that isn't the owner role");
  const signUpRoleGiven = value("signUpRole", "V8", text, null);
  let signUpRole: string | null | undefined = signUpRoleGiven;
  if (signUpRoleGiven !== null && signUpRoleGiven !== undefined && roleNames !== undefined && ownerRole !== undefined) {
    if (!roleNames.includes(signUpRoleGiven) || signUpRoleGiven === ownerRole) problem("V8", "signUpRole", "must be a listed role that isn't the owner role");
  } else if (signUpRoleGiven === null) {
    signUpRole = invitable === undefined ? undefined : (invitable[0] ?? null);
  }
  if (signUpRole === null && (signUpHas("password") || signUpHas("google"))) problem("V8", "signUpRole", "no role can take open sign-up");
  const roles: Role[] | undefined =
    roleInputs && ownerRole !== undefined
      ? roleInputs.map((role) => ({
          name: role.name,
          label: role.label ?? role.name.charAt(0).toUpperCase() + role.name.slice(1),
          alerts: role.alerts ?? role.name === ownerRole,
        }))
      : undefined;
  const selfInviteMinutes = value("selfInviteMinutes", "V14", integer(5, 1440), 60);

  // Google.
  const clientId = value("google.clientId", "V4", textWhere((id) => id.length <= 256, "must be at most 256 characters"), null);
  const clientSecret = value("google.clientSecret", "V4", text, null);
  const hostedDomain = value("google.hostedDomain", "V15", textWhere((domain) => isNewEmail(`a@${domain}`) && domain === asciiLower(domain), "must be a lowercase domain"), null);
  const link = value("google.link", "V5", boolean, false);
  if (signIn !== undefined && clientId !== undefined && clientSecret !== undefined) {
    if (signInHas("google") && (!clientId || !clientSecret)) problem("V4", "google", "Google sign-in needs google.clientId and google.clientSecret");
    if (!signInHas("google") && (collected.fileKeys.has("google") || has("google.clientId") || has("google.clientSecret"))) {
      problem("V4", "google", "is given while signIn has no google");
    }
  }
  if (clientSecret && clientSecret === secret) problem("V4", "google.clientSecret", "must differ from secret");
  if (link === true && signIn !== undefined && !(signInHas("password") && signInHas("google"))) problem("V5", "google.link", "needs both sign-in methods");

  // Mail and alerts.
  const transports = givens("mail.transport");
  const smtpGiven = transports.find((given) => given.part === "env");
  const mailerGiven = transports.find((given) => given.part === "code");
  if (smtpGiven && mailerGiven) problem("V23", "mail.transport", "the SMTP env and a Mailer in code are both given");
  const smtp = smtpGiven === undefined ? undefined : readSmtp(smtpGiven.value as Record<string, string>);
  for (const item of smtp?.problems ?? []) problem(item.rule, item.setting, item.reason);
  const mailer = mailerGiven === undefined ? undefined : isMailer(mailerGiven.value) ? mailerGiven.value : undefined;
  if (mailerGiven !== undefined && mailer === undefined) problem("V10", "mail.transport", "must be a Mailer with a send function");
  const adapter = smtpGiven !== undefined && smtpAdapterPresent();
  const mailGiven = mailerGiven !== undefined || adapter;
  const needsMail = smtpGiven !== undefined && !adapter ? "needs mail: the SMTP env is set, but the SMTP adapter, emailjs, isn't installed" : "needs mail";
  const transport: MailTransport | null = mailer ? { kind: "mailer", mailer: new Redacted(mailer) } : adapter ? (smtp?.transport ?? null) : null;
  const notifyAccount = value("mail.notifyAccount", "V19", boolean, true);
  const alertsTo = value("alerts.to", "V9", (given) => then(textWhere(isNewEmail, "must pass the new-email rule")(given), (email) => ok(asciiLower(email))), null);
  if (has("alerts.to") && !mailGiven) problem("V6", "alerts.to", needsMail);
  if (signUpHas("password")) {
    if (signIn !== undefined && !signInHas("password")) problem("V2", "signUp", "password sign-up needs password sign-in");
    if (!mailGiven) problem("V2", "signUp", `password sign-up ${needsMail}`);
  }
  if (has("copy")) {
    const copy = givens("copy")[0].value;
    if (!isPlainObject(copy)) problem("V19", "copy", "must be an object");
    else for (const name of Object.keys(copy)) problem("V19", `copy.${name}`, "isn't a copy key");
  }

  // Network.
  const hopsRule = (given: Given): Read<"auto" | number> => {
    if (given.value === "auto") return ok("auto");
    const read = integer(0, 10)(given);
    return "reason" in read ? no("must be auto or a whole number from 0 to 10, with no leading zero") : read;
  };
  const trustProxyHops = value("network.trustProxyHops", "V14", hopsRule, "auto");
  const hostList = (hosts: string[]) => (hosts.length === 0 ? no("must name a host") : hosts.every(isHost) ? ok(hosts) : no("must be lowercase host or host:port names"));
  const allowedHosts = value<string[] | null>("network.allowedHosts", "V10", (given) => then(list(given), hostList), null, sameSet);

  // Paths and cookies.
  const basePath = value("basePath", "V13", textWhere(isBasePath, "must match ^(/[a-z0-9-]+)+$, at most 64 characters"), "/api/auth");
  const pageRule = textWhere(isPage, "must match ^/[A-Za-z0-9/_.~-]*$ without //");
  const signInPage = value("pages.signIn", "V13", pageRule, "/sign-in");
  const afterSignIn = value("pages.afterSignIn", "V13", pageRule, "/");
  for (const [setting, page] of [["pages.signIn", signInPage], ["pages.afterSignIn", afterSignIn]] as const) {
    if (page !== undefined && basePath !== undefined && within(page, basePath)) problem("V13", setting, "must not be within basePath");
  }
  if (signInPage !== undefined && signInPage === afterSignIn) problem("V13", "pages.afterSignIn", "must differ from pages.signIn");
  const cookiePrefixGiven = value("cookiePrefix", "V12", textWhere(isCookiePrefix, "must match ^[a-z0-9][a-z0-9-]{0,31}$"), null);
  const cookiePrefix = cookiePrefixGiven ?? (siteName === undefined ? undefined : slug(siteName));
  if (cookiePrefix === "") problem("V12", "cookiePrefix", "siteName's slug is empty, so cookiePrefix must be given");

  // Lengths, invites, limits.
  const minLength = value("password.minLength", "V14", integer(12, 128), 12);
  const maxLength = value("password.maxLength", "V14", integer(12, 128), 128);
  const relaxMinLength = value("relax.passwordMinLength", "V18", integer(8, 128), undefined);
  if (has("relax.passwordMinLength") && has("password.minLength")) problem("V18", "relax.passwordMinLength", "can't be given next to password.minLength");
  const passwordMin = has("relax.passwordMinLength") ? relaxMinLength : minLength;
  if (maxLength !== undefined && passwordMin !== undefined && maxLength < passwordMin) problem("V14", "password.maxLength", "must not be below the password minimum");
  const days = value("invites.days", "V14", integer(1, 7), 7);
  const wrongCodes = value("invites.wrongCodes", "V14", integer(1, 5), 5);
  const knownBrowser = {
    enabled: value("knownBrowser.enabled", "V19", boolean, true),
    epoch: value("knownBrowser.epoch", "V14", integer(1, MAX_INTEGER), 1),
    maxAgeDays: value("knownBrowser.maxAgeDays", "V14", integer(1, 400), 30),
  };
  const limitField = (budget: BudgetName, name: keyof (Limit & Reserve), fallback: number | undefined) =>
    value<number | undefined>(`limits.${budget}.${name}`, "V14", integer(1, MAX_INTEGER), fallback);
  const limits = BUDGET_NAMES.map((budget) => {
    const defaults = BUDGETS[budget];
    const perMinute = limitField(budget, "perMinute", defaults.perMinute);
    const perHour = limitField(budget, "perHour", defaults.perHour);
    const limit = { perMinute, perHour, perClientPerHour: limitField(budget, "perClientPerHour", defaults.perClientPerHour) };
    // The reserves' cap follows the budget's perHour, as the site sets it.
    const reserve =
      "knownBrowserPerHour" in defaults
        ? {
            knownBrowserPerHour: limitField(budget, "knownBrowserPerHour", defaults.knownBrowserPerHour),
            knownBrowserPerAccountPerHour: limitField(budget, "knownBrowserPerAccountPerHour", defaults.knownBrowserPerAccountPerHour),
            knownBrowserTotalPerHour: limitField(budget, "knownBrowserTotalPerHour", perHour),
          }
        : null;
    return { budget, limit, reserve };
  });

  // Relaxations.
  const extraTrustedOrigins = value(
    "relax.extraTrustedOrigins",
    "V18",
    (given) =>
      then(list(given), (items) => {
        const origins = items.map(originOf);
        if (!origins.every((origin): origin is string => origin?.startsWith("https://") === true)) return no(`must be https origins, and ${IPV4_FORM}`);
        return new Set(origins).size === origins.length ? ok(origins) : no("holds an origin twice");
      }),
    undefined,
  );
  const sessionMaxAgeSeconds = value("relax.sessionMaxAgeSeconds", "V18", integer(300, 2_592_000), undefined);
  const disableBudgets = value("relax.disableBudgets", "V18", listOf(BUDGET_NAMES, "may hold only budget names"), undefined);
  const isCookieDomain = (name: string) => isHost(name) && !name.includes(":");
  const cookieDomain = value("relax.cookieDomain", "V18", textWhere(isCookieDomain, "must be a lowercase host name: no port, no IPv6 address"), undefined);
  if (cookieDomain !== undefined && baseURL !== undefined) {
    // RFC 6265 domain-match: only a host name has parents.
    const host = hostOf(baseURL).replace(/:[0-9]+$/, "");
    if (host === "[::1]") problem("V18", "relax.cookieDomain", "baseURL's host is an IPv6 address, which a cookie Domain can't name: leave cookieDomain out");
    else if (isIpHost(host)) {
      if (cookieDomain !== host) problem("V18", "relax.cookieDomain", "must be baseURL's host itself: an IP address has no parent");
    } else if (host !== cookieDomain && !host.endsWith(`.${cookieDomain}`)) problem("V18", "relax.cookieDomain", "must be baseURL's host or a parent of it");
  }
  const googleSignUpAnyVerifiedEmail = value("relax.googleSignUpAnyVerifiedEmail", "V18", boolean, undefined);

  // The TOTP module.
  const module = has("twoFactor") ? readTotp(givens("twoFactor")[0].value, problem) : null;
  const requiredFor = module?.requiredFor;
  if (requiredFor !== undefined && requiredFor !== null && roleNames !== undefined) {
    if (requiredFor.length === 0) problem("V25", "twoFactor.totp.requiredFor", "must name at least one role");
    if (requiredFor.some((role) => !roleNames.includes(role))) problem("V25", "twoFactor.totp.requiredFor", "must name only listed roles");
  }
  const issuer = module?.issuer ?? siteName;

  // Code-only settings.
  const onEvent = value("onEvent", "V19", (given) => (typeof given.value === "function" ? ok(given.value as Listener) : no("must be a function")), null);
  const onInvalid = value<"off" | "throw">("onInvalid", "V19", (given) => (given.value === "off" || given.value === "throw" ? ok(given.value) : no("must be off or throw")), "off");

  // OIDC is Kotlin-only (V24); its basePath is still checked (V26).
  if (collected.oidc) problem("V24", "oidc", "the OIDC provider is Kotlin-only in this version");
  if (collected.fileKeys.has("oidc")) {
    const oidcPath = value("oidc.basePath", "V26", textWhere(isBasePath, "must match ^(/[a-z0-9-]+)+$, at most 64 characters"), "/api/oauth2");
    for (const [setting, path] of [["basePath", basePath], ["pages.signIn", signInPage], ["pages.afterSignIn", afterSignIn]] as const) {
      if (oidcPath !== undefined && path !== undefined && overlap(oidcPath, path)) problem("V26", "oidc.basePath", `overlaps ${setting}`);
    }
  }

  // Better Auth reads these two from the process env itself, whatever the parts hold. Empty counts as unset there too.
  for (const name of ["BETTER_AUTH_SECRETS", "BETTER_AUTH_TRUSTED_ORIGINS"]) {
    if (env.get(name) !== undefined || (betterAuthEnv[name] ?? "") !== "") problem("V11", name, "must not be set: Better Auth would read it");
  }

  // Rules across keys. V16 and V20 read derive()'s values.
  if (signUp?.length === 0 && !ownerGiven) problem("V7", "signUp", "no way to make an account: no sign-up and no owner");
  if (signUpHas("google") && signIn !== undefined && !signInHas("google")) problem("V3", "signUp", "Google sign-up needs Google sign-in");
  const owner = !ownerGiven ? null : typeof ownerEmail === "string" && typeof ownerRole === "string" ? { email: ownerEmail, role: ownerRole } : undefined;
  const twoFactor = module === null ? null : module === undefined || requiredFor === undefined ? undefined : { totp: { requiredFor, setup: module.setup } };
  if (signIn && signUp && roles && signUpRole !== undefined && owner !== undefined && link !== undefined && twoFactor !== undefined) {
    const derived = derive({ signIn, signUp, signUpRole, roles, owner, google: { link }, twoFactor });
    if (twoFactor?.totp.setup === "at-sign-in" && !derived.totpUsed) problem("V16", "twoFactor.totp.setup", "at-sign-in needs a role that needs TOTP");
    if (signInHas("google") && derived.googleRoles.length === 0 && !derived.linkOn) problem("V20", "signIn", "Google sign-in has no role to admit and linking is off");
  }
  if (hostedDomain && signUpHas("password")) warnings.push({ rule: "V21", setting: "google.hostedDomain", reason: "doesn't limit open password sign-up" });

  // An onInvalid that fails its own rule throws, so the mistake shows at startup.
  const settled = onInvalid ?? "throw";
  if (problems.length > 0) return { settings: undefined, problems, warnings, onInvalid: settled };

  const relax: Relax = {
    ...(extraTrustedOrigins === undefined ? {} : { extraTrustedOrigins }),
    ...(sessionMaxAgeSeconds === undefined ? {} : { sessionMaxAgeSeconds }),
    ...(disableBudgets === undefined ? {} : { disableBudgets }),
    ...(relaxMinLength === undefined ? {} : { passwordMinLength: relaxMinLength }),
    ...(cookieDomain === undefined ? {} : { cookieDomain }),
    ...(googleSignUpAnyVerifiedEmail === undefined ? {} : { googleSignUpAnyVerifiedEmail }),
  };
  const base = must(baseURL);
  const hops = must(trustProxyHops);
  const settings: Settings = {
    siteName: must(siteName),
    baseURL: base,
    secret: new Redacted(must(secret)),
    database: {
      url: url ? new Redacted(url) : null,
      migrationUrl: migrationUrl ? new Redacted(migrationUrl) : null,
      poolMax: must(poolMax),
      consumer: consumer ? new Redacted(consumer) : null,
    },
    signIn: SIGN_IN.filter((method) => signInHas(method)),
    signUp: SIGN_UP.filter((method) => signUpHas(method)),
    signUpRole: must(signUpRole),
    selfInviteMinutes: must(selfInviteMinutes),
    owner: must(owner),
    roles: must(roles),
    google: signInHas("google") && clientId && clientSecret ? { clientId, clientSecret: new Redacted(clientSecret), hostedDomain: must(hostedDomain), link: must(link) } : null,
    mail: { notifyAccount: must(notifyAccount), transport },
    alerts: { to: must(alertsTo) },
    copy: {},
    network: { allowedHosts: must(allowedHosts) ?? [hostOf(base)], trustProxyHops: hops, hops: hops === "auto" ? (env.get("VERCEL") === undefined ? 0 : 1) : hops },
    basePath: must(basePath),
    pages: { signIn: must(signInPage), afterSignIn: must(afterSignIn) },
    cookiePrefix: must(cookiePrefix),
    password: { minLength: must(passwordMin), maxLength: must(maxLength) },
    invites: { days: must(days), wrongCodes: must(wrongCodes) },
    knownBrowser: { enabled: must(knownBrowser.enabled), epoch: must(knownBrowser.epoch), maxAgeDays: must(knownBrowser.maxAgeDays) },
    limits: Object.fromEntries(
      limits.map(({ budget, limit, reserve }) => {
        const own = { perMinute: must(limit.perMinute), perHour: must(limit.perHour), perClientPerHour: must(limit.perClientPerHour) };
        const reserved = reserve && {
          knownBrowserPerHour: must(reserve.knownBrowserPerHour),
          knownBrowserPerAccountPerHour: must(reserve.knownBrowserPerAccountPerHour),
          knownBrowserTotalPerHour: must(reserve.knownBrowserTotalPerHour),
        };
        return [budget, { ...own, ...reserved }];
      }),
    ) as Limits,
    relax,
    twoFactor: module === null ? null : { totp: { requiredFor: must(requiredFor), setup: must(module).setup, issuer: must(issuer) } },
    onEvent: must(onEvent),
  };
  return { settings, problems, warnings, onInvalid: settled };
}

const isPool = (value: unknown): value is PoolLike =>
  typeof value === "object" && value !== null && typeof (value as PoolLike).connect === "function" && typeof (value as PoolLike).query === "function";
const isMailer = (value: unknown): value is Mailer => typeof value === "object" && value !== null && typeof (value as Mailer).send === "function";

type Problem = (rule: Rule, setting: string, reason: string) => void;
type RoleInput = { name: string; label?: string; alerts?: boolean };

/** roles: names or {name, label, alerts}, at least one, names unique (V8); labels under V12; other keys V19. */
function readRoles(given: Given, problem: Problem): RoleInput[] | undefined {
  if (!Array.isArray(given.value) || given.value.length === 0) {
    problem("V8", "roles", "must be a list of at least one role");
    return undefined;
  }
  let valid = true;
  const roles = given.value.map((item: unknown, index): RoleInput => {
    const at = `roles[${index}]`;
    const fields = typeof item === "string" ? { name: item } : isPlainObject(item) ? item : undefined;
    if (fields === undefined) {
      valid = false;
      problem("V8", at, "must be a name or {name, label, alerts}");
      return { name: "" };
    }
    for (const name of Object.keys(fields).filter((name) => !ROLE_KEYS.includes(name))) {
      valid = false;
      problem("V19", `${at}.${name}`, "isn't a config key");
    }
    const { name, label, alerts } = fields;
    if (typeof name !== "string" || !isRoleName(name)) {
      valid = false;
      problem("V8", `${at}.name`, "must match ^[a-z][a-z0-9_-]{0,31}$");
    }
    if (label !== undefined && (typeof label !== "string" || label.length < 1 || label.length > 64 || !printableAscii(label))) {
      valid = false;
      problem("V12", `${at}.label`, "must be 1-64 printable ASCII characters");
    }
    if (alerts !== undefined && typeof alerts !== "boolean") {
      valid = false;
      problem("V8", `${at}.alerts`, "must be true or false");
    }
    return { name: String(name), ...(typeof label === "string" ? { label } : {}), ...(typeof alerts === "boolean" ? { alerts } : {}) };
  });
  if (new Set(roles.map((role) => role.name)).size !== roles.length) {
    valid = false;
    problem("V8", "roles", "holds a name twice");
  }
  return valid ? roles : undefined;
}

type TotpRead = { requiredFor: string[] | null | undefined; setup: TotpSetup; issuer: string | undefined };

/** The TOTP module's options: requiredFor a list of names (V25), setup auto or at-sign-in (V16), issuer the siteName rule (V12). */
function readTotp(module: unknown, problem: Problem): TotpRead | undefined {
  const options = isPlainObject(module) ? module.totp : undefined;
  if (!isPlainObject(module) || Object.keys(module).some((name) => name !== "totp") || !isPlainObject(options)) {
    problem("V19", "twoFactor", "must be the TOTP module, totp(...), or absent");
    return undefined;
  }
  let valid = true;
  for (const name of Object.keys(options).filter((name) => !TOTP_KEYS.includes(name))) {
    valid = false;
    problem("V19", `twoFactor.totp.${name}`, "isn't a config key");
  }
  const { requiredFor, setup, issuer } = options;
  let roles: string[] | null | undefined = null;
  if (requiredFor !== undefined) {
    const items = Array.isArray(requiredFor) && requiredFor.every((role) => typeof role === "string") ? (requiredFor as string[]) : undefined;
    roles = items !== undefined && new Set(items).size === items.length ? [...items] : undefined;
    if (roles === undefined) problem("V25", "twoFactor.totp.requiredFor", "must be a list of role names, each once");
  }
  if (setup !== undefined && setup !== "auto" && setup !== "at-sign-in") {
    valid = false;
    problem("V16", "twoFactor.totp.setup", "must be auto or at-sign-in");
  }
  if (issuer !== undefined && (typeof issuer !== "string" || !isSiteName(issuer))) {
    valid = false;
    problem("V12", "twoFactor.totp.issuer", "must be 1-64 printable ASCII characters, without ':'");
  }
  if (!valid) return undefined;
  return { requiredFor: roles, setup: (setup as TotpSetup | undefined) ?? "auto", issuer: issuer as string | undefined };
}
