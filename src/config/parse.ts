// The value rules of CONTRACT.md (Config, Sources and value rules; Emails) and the text rules of single keys.

/** A number in the settings file's text that fails the integer rule, such as 10.0, 1e1 or -1. */
export class NumberText {
  constructor(readonly text: string) {}
}

export const MAX_INTEGER = 999_999_999;
const INTEGER_TEXT = /^(0|[1-9][0-9]{0,8})$/;

/** The integer an env or file text holds under the integer rule, else undefined. */
export const integerFromText = (text: string) => (INTEGER_TEXT.test(text) ? Number(text) : undefined);

/** An integer as the file or code holds it: a whole number from 0 to 999999999. */
export const isInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_INTEGER;

/** False for a string holding U+FFFD or an unpaired surrogate (vectors/surrogate-refusal.json). */
export const wellFormed = (text: string) => !/[\uFFFD\p{Cs}]/u.test(text);

export const printableAscii = (text: string) => /^[\x20-\x7e]*$/.test(text);

export const asciiLower = (text: string) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/** The siteName rule, also the TOTP issuer's: 1-64 printable ASCII characters, no ':'. */
export const isSiteName = (text: string) => text.length >= 1 && text.length <= 64 && printableAscii(text) && !text.includes(":");

/** CONTRACT.md's slug(siteName). */
export const slug = (name: string) =>
  asciiLower(name)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/^-+|-+$/g, "");

/** zod 4.6.7's z.email() pattern, the account email rule. */
const ACCOUNT_EMAIL = /^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;
const DOMAIN_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const LAST_LABEL = /^[A-Za-z]{2,63}$/;

export const isAccountEmail = (email: string) => ACCOUNT_EMAIL.test(email);

export function isNewEmail(email: string) {
  if (email.length > 254 || !isAccountEmail(email)) return false;
  const at = email.indexOf("@");
  const labels = email.slice(at + 1).split(".");
  const last = labels.pop() ?? "";
  return at <= 64 && labels.every((label) => DOMAIN_LABEL.test(label)) && LAST_LABEL.test(last);
}

export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** A host the URL standard reads as an IP address: [::1], or one whose last label is a number (digits, or 0x and hex digits). */
export const isIpHost = (host: string) => host === "[::1]" || /(?:^|\.)(?:[0-9]+|0x[0-9a-f]*)$/.test(host);

const IPV4_PART = "(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])";
/** An IPv4 address as the URL standard writes it out: four numbers 0-255, no leading zero. */
const IPV4 = new RegExp(`^${IPV4_PART}(?:\\.${IPV4_PART}){3}$`);

const BASE_URL = /^([Hh][Tt][Tt][Pp]([Ss]?)):\/\/(\[::1\]|[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)(?::([1-9][0-9]{0,4}))?\/?$/;

/** baseURL's rule: its origin, or undefined when the text fails the rule. */
export function originOf(text: string): string | undefined {
  const match = text.match(BASE_URL);
  if (!match) return undefined;
  const https = match[2] !== "";
  const host = asciiLower(match[3]);
  const port = match[4] === undefined ? undefined : Number(match[4]);
  if (port !== undefined && port > 65535) return undefined;
  if (!https && !LOOPBACK_HOSTS.has(host) && !host.endsWith(".localhost")) return undefined;
  // The URL standard reads a host ending in a number as IPv4: browsers send 127.1 as 127.0.0.1 and refuse a.1.
  if (host !== "[::1]" && isIpHost(host) && !IPV4.test(host)) return undefined;
  const shown = port === undefined || port === (https ? 443 : 80) ? "" : `:${port}`;
  return `${https ? "https" : "http"}://${host}${shown}`;
}

/** The host, with its port when it has one, of an origin originOf made. */
export const hostOf = (origin: string) => origin.slice(origin.indexOf("//") + 2);

const HOST = /^(\[::1\]|[a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::([1-9][0-9]{0,4}))?$/;

/** network.allowedHosts' rule: a lowercase host or host:port. */
export function isHost(text: string) {
  const match = text.match(HOST);
  return match !== null && (match[2] === undefined || Number(match[2]) <= 65535);
}

const BETTER_AUTH_EXAMPLE_SECRET = "better-auth-secret-12345678901234567890";

export const isSecret = (text: string) => text.length >= 32 && printableAscii(text) && text !== BETTER_AUTH_EXAMPLE_SECRET;

/** database.url's rule: the URL Locksmith connects with (require read as verify-full), or why it fails. */
export function databaseUrlOf(text: string): { url: string } | { reason: string } {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (url === undefined || (url.protocol !== "postgres:" && url.protocol !== "postgresql:")) return { reason: "must be a postgres:// URL" };
  if (url.hostname === "") return { reason: "must give the host in the URL" };
  const names = [...url.searchParams.keys()];
  if (names.some((name) => name !== "sslmode" && name !== "channel_binding") || new Set(names).size !== names.length) {
    return { reason: "may hold only the sslmode and channel_binding parameters, each once" };
  }
  if (LOOPBACK_HOSTS.has(asciiLower(url.hostname))) return { url: url.href };
  const sslmode = url.searchParams.get("sslmode");
  if (sslmode !== "verify-full" && sslmode !== "require") return { reason: "needs sslmode=verify-full or require for a remote host" };
  url.searchParams.set("sslmode", "verify-full");
  return { url: url.href };
}

export const isBasePath = (text: string) => text.length <= 64 && /^(\/[a-z0-9-]+)+$/.test(text);
export const isPage = (text: string) => /^\/[A-Za-z0-9/_.~-]*$/.test(text) && !text.includes("//");
export const isCookiePrefix = (text: string) => /^[a-z0-9][a-z0-9-]{0,31}$/.test(text);
export const isRoleName = (text: string) => /^[a-z][a-z0-9_-]{0,31}$/.test(text);

/** CONTRACT.md's within: X itself or a path that starts with X + "/". */
export const within = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);
export const overlap = (a: string, b: string) => within(a, b) || within(b, a);

export const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};
