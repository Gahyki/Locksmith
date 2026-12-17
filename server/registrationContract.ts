// What the registration routes, the owner scripts and the sign-in page share. Imports only site.ts, which has none: the page bundles this file.
import { SITE_NAME } from "./site.js";

/** The app host's sign-in page, which also runs an invite link's registration. */
export const SIGN_IN_PATH = "/sign-in";

export type AccountRole = "owner" | "member";

/** How pages name each role. */
export const ROLE_LABELS: Readonly<Record<AccountRole, string>> = { owner: "Owner", member: "Member" };

/** Whether `value` is a role an account can hold. */
export function isAccountRole(value: unknown): value is AccountRole {
  return typeof value === "string" && Object.keys(ROLE_LABELS).includes(value);
}

/** An app-host page the account may open, as its menu lists it. */
export type MenuItem = { path: string; label: string };

/** GET /api/me's 200 body; `menu` is server/appPages.ts's list for the role. */
export type MeResponse = { email: string; role: AccountRole; menu: MenuItem[] };

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export const INVITE_DAYS = 7;
export const INVITE_TTL_MS = INVITE_DAYS * 24 * 60 * 60 * 1000;
/** Wrong codes an invite allows; the last of them ends it. */
export const INVITE_WRONG_CODES = 5;
export const INVITE_TOKEN = /^[A-Za-z0-9]{32}$/;
export const TOTP_CODE = /^\d{6}$/;

/** Paths under /api/auth, all POST with a JSON body. */
export const REGISTER_CHECK_PATH = "/register/check";
export const REGISTER_START_PATH = "/register/start";
export const REGISTER_FINISH_PATH = "/register/finish";
export const REGISTER_PATHS: ReadonlySet<string> = new Set([REGISTER_CHECK_PATH, REGISTER_START_PATH, REGISTER_FINISH_PATH]);

export type RegisterCheckResponse = { email: string };
export type RegisterStartResponse = { totpURI: string };
export type RegisterFinishResponse = { email: string; backupCodes: string[] };

/** Registration's own refusals: the body is `{ code, message }` with this status. */
export const REGISTER_ERRORS = {
  INVALID_INVITE: {
    status: 401,
    message: "This invite isn't valid. It may have expired, been used or been cancelled. If you haven't registered, ask for a new invite.",
  },
  ALREADY_REGISTERED: { status: 409, message: "An account already exists for this email." },
  INVITE_BUSY: { status: 409, message: "This invite is busy in another tab. Try again." },
  SETUP_NOT_STARTED: { status: 400, message: "Start the setup again." },
  INVALID_SETUP_CODE: { status: 401, message: "Wrong code." },
  TOO_MANY_SETUP_CODES: { status: 403, message: "Too many wrong codes. This invite has ended. Ask for a new invite." },
} as const;

export type RegisterErrorCode = keyof typeof REGISTER_ERRORS;

/** The fragment key of an invite link. A fragment never reaches the server, its logs or a Referer. */
export const INVITE_FRAGMENT = "invite";

/** The link the owner sends: the sign-in page, which runs the registration, with the token in the fragment. */
export function inviteLink(baseURL: string, token: string) {
  return `${new URL(baseURL).origin}${SIGN_IN_PATH}#${INVITE_FRAGMENT}=${token}`;
}

/** The token in a location.hash such as "#invite=…", or null. */
export function readInviteFragment(hash: string) {
  const token = new URLSearchParams(hash.replace(/^#/, "")).get(INVITE_FRAGMENT);
  return token !== null && INVITE_TOKEN.test(token) ? token : null;
}

/** Every authenticator entry's issuer: the entry is named "<SITE_NAME>:" and the account's email. */
export const TOTP_ISSUER = SITE_NAME;

/** The base32 setup key in an otpauth:// URI, for typing into an app by hand. */
export function setupKeyOf(totpURI: string) {
  try {
    return new URL(totpURI).searchParams.get("secret");
  } catch {
    return null;
  }
}
