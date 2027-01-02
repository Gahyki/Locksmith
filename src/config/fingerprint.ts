// CONTRACT.md (Config, Fingerprint): base64url-nopad(SHA-256(UTF-8 of JCS(effective))).
import { createHash } from "node:crypto";
import { BUDGET_NAMES } from "./schema.js";
import type { Settings } from "./types.js";

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("base64url");
const sorted = (list: readonly string[]) => [...list].sort();

/** RFC 8785 for what effective settings hold: null, booleans, safe integers, strings, arrays and plain objects. */
export function canonical(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" && Number.isSafeInteger(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const record = value as Record<string, unknown>;
    // The default sort is by UTF-16 code units, as RFC 8785 orders keys.
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
      .join(",")}}`;
  }
  throw new TypeError("not a value effective settings hold");
}

/** The object the fingerprint is taken over: exactly the keys of CONTRACT.md's table. TypeScript records oidc as null. */
export function effectiveOf(settings: Settings): Record<string, unknown> {
  const { relax, twoFactor } = settings;
  return {
    alerts: { to: settings.alerts.to },
    basePath: settings.basePath,
    baseURL: settings.baseURL,
    cookiePrefix: settings.cookiePrefix,
    copy: Object.fromEntries(Object.entries(settings.copy).map(([key, text]) => [key, sha256(text)])),
    google: settings.google && { clientId: settings.google.clientId, hostedDomain: settings.google.hostedDomain, link: settings.google.link },
    invites: { ...settings.invites },
    knownBrowser: { enabled: settings.knownBrowser.enabled, epoch: settings.knownBrowser.epoch, maxAgeDays: settings.knownBrowser.maxAgeDays },
    limits: Object.fromEntries(BUDGET_NAMES.map((name) => [name, { ...settings.limits[name] }])),
    mail: { notifyAccount: settings.mail.notifyAccount },
    network: { allowedHosts: sorted(settings.network.allowedHosts), trustProxyHops: settings.network.trustProxyHops },
    oidc: null,
    owner: settings.owner && { ...settings.owner },
    pages: { ...settings.pages },
    password: { ...settings.password },
    relax: Object.fromEntries(Object.entries(relax).map(([key, value]) => [key, Array.isArray(value) ? sorted(value) : value])),
    roles: settings.roles.map((role) => ({ ...role })),
    selfInviteMinutes: settings.selfInviteMinutes,
    signIn: sorted(settings.signIn),
    signUp: sorted(settings.signUp),
    signUpRole: settings.signUpRole,
    siteName: settings.siteName,
    twoFactor: twoFactor && {
      totp: { issuer: twoFactor.totp.issuer, requiredFor: twoFactor.totp.requiredFor && sorted(twoFactor.totp.requiredFor), setup: twoFactor.totp.setup },
    },
  };
}

export const fingerprintOf = (settings: Settings) => sha256(canonical(effectiveOf(settings)));
