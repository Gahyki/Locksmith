import { env as betterAuthEnv } from "@better-auth/core/env";

const DEFAULT_LIBRARY_SECRET = "better-auth-secret-12345678901234567890";
const MIN_SECRET_LENGTH = 32;
export const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type AuthConfig = {
  baseURL: string;
  secret: string;
  databaseUrl: string;
  ownerEmail: string;
  trustedOrigins: string[];
  /** KNOWN_BROWSER_EPOCH: raising it revokes every known_browser cookie (knownBrowser.ts). */
  knownBrowserEpoch: number;
};

export type AuthConfigResult = { config: AuthConfig } | { error: string } | { unset: true };

const REQUIRED = ["BETTER_AUTH_URL", "BETTER_AUTH_SECRET", "DATABASE_URL", "AUTH_OWNER_EMAIL"] as const;
const BETTER_AUTH_ONLY = ["BETTER_AUTH_SECRETS", "BETTER_AUTH_TRUSTED_ORIGINS"] as const;

export function parseBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("BETTER_AUTH_URL must be an absolute URL.");
  }
  // Browsers send *.localhost to this machine too, which local two-host runs use.
  const local = LOOPBACK_HOSTS.has(url.hostname) || url.hostname.endsWith(".localhost");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error("BETTER_AUTH_URL must use https (http is allowed only for localhost and *.localhost).");
  }
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new Error("BETTER_AUTH_URL must be a bare origin, e.g. https://example.com.");
  }
  return url.origin;
}

export function parseSecret(value: string): string {
  if (value.length < MIN_SECRET_LENGTH || value === DEFAULT_LIBRARY_SECRET) {
    throw new Error(`BETTER_AUTH_SECRET must be a random value of at least ${MIN_SECRET_LENGTH} characters.`);
  }
  return value;
}

/** Postgres URL with verified TLS, unless it points at this machine. */
export function parseDatabaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("DATABASE_URL must be a postgres:// connection string.");
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new Error("DATABASE_URL must be a postgres:// connection string.");
  }
  // pg lets these override the host in the URL, which would dodge the TLS rule below.
  if (["host", "hostaddr", "port"].some((name) => url.searchParams.has(name))) {
    throw new Error("DATABASE_URL must give the host and port in the URL itself, not as query parameters.");
  }
  if (LOOPBACK_HOSTS.has(url.hostname)) {
    return url.href;
  }
  const sslmode = url.searchParams.get("sslmode");
  if (sslmode !== "require" && sslmode !== "verify-full") {
    throw new Error("DATABASE_URL must set sslmode=verify-full (or require) for a remote database.");
  }
  // pg already treats require as verify-full; spelling it out silences its warning.
  url.searchParams.set("sslmode", "verify-full");
  return url.href;
}

/** Unset or empty is 1; else an integer of 1 to 999999999, written with no sign, leading zero or fraction. */
function parseKnownBrowserEpoch(value: string | undefined): number {
  if (value === undefined || value === "") {
    return 1;
  }
  if (!/^[1-9][0-9]{0,8}$/.test(value)) {
    throw new Error("KNOWN_BROWSER_EPOCH must be a whole number from 1 to 999999999, in digits only, with no leading zero or spaces.");
  }
  return Number(value);
}

export function parseOwnerEmail(value: string): string {
  const email = value.trim().toLowerCase();
  if (!EMAIL.test(email)) {
    throw new Error("AUTH_OWNER_EMAIL must be an email address.");
  }
  return email;
}

/**
 * src/config's V11 line for each of BETTER_AUTH_SECRETS and BETTER_AUTH_TRUSTED_ORIGINS set in `env` or in the
 * process env Better Auth reads itself: one replaces the secret, the other widens the origins. Empty is unset there too.
 */
export function refusedBetterAuthEnv(env: NodeJS.ProcessEnv): string | undefined {
  const lines = BETTER_AUTH_ONLY.filter((name) => env[name] || betterAuthEnv[name]).map(
    (name) => `${name}: must not be set: Better Auth would read it (V11)`,
  );
  return lines.length > 0 ? lines.join("\n") : undefined;
}

/**
 * Reads the sign-in settings. All four unset means sign-in is simply off;
 * any of them set but incomplete or invalid is an error, and sign-in stays off,
 * as it does with BETTER_AUTH_SECRETS or BETTER_AUTH_TRUSTED_ORIGINS set.
 */
export function parseAuthConfig(env: NodeJS.ProcessEnv): AuthConfigResult {
  const present = REQUIRED.filter((name) => env[name]);
  if (present.length === 0) {
    return { unset: true };
  }
  const missing = REQUIRED.filter((name) => !env[name]);
  if (missing.length > 0) {
    return { error: `Missing ${missing.join(", ")}.` };
  }
  const refused = refusedBetterAuthEnv(env);
  if (refused) {
    return { error: refused };
  }
  try {
    const baseURL = parseBaseUrl(env.BETTER_AUTH_URL as string);
    return {
      config: {
        baseURL,
        secret: parseSecret(env.BETTER_AUTH_SECRET as string),
        databaseUrl: parseDatabaseUrl(env.DATABASE_URL as string),
        ownerEmail: parseOwnerEmail(env.AUTH_OWNER_EMAIL as string),
        trustedOrigins: [baseURL],
        knownBrowserEpoch: parseKnownBrowserEpoch(env.KNOWN_BROWSER_EPOCH),
      },
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
