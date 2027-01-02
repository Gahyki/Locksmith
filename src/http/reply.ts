// Locksmith's own answers (CONTRACT.md, Wire conventions: Errors, Headers). tests/http/reply.test.ts holds CASES to errors.json.

/** Every case of contract/errors.json: its code, status and message, and its field and next where it has them. */
export const CASES = {
  VALIDATION_ERROR: { code: "BAD_REQUEST", status: 400, message: "The request's fields aren't valid." },
  INVALID_JSON: { code: "BAD_REQUEST", status: 400, message: "The request body isn't valid JSON." },
  BODY_NOT_ALLOWED: { code: "BAD_REQUEST", status: 400, message: "This request can't have a body." },
  UNSUPPORTED_MEDIA_TYPE: { code: "BAD_REQUEST", status: 415, message: "Send the request body as JSON." },
  BODY_TOO_LARGE: { code: "BAD_REQUEST", status: 413, message: "The request body is too large." },
  INVALID_EMAIL: { code: "BAD_REQUEST", status: 400, message: "Enter a valid email address.", field: "email" },
  PASSWORD_TOO_SHORT: { code: "BAD_REQUEST", status: 400, message: "Choose a password of at least {password.minLength} characters.", field: "password" },
  PASSWORD_TOO_LONG: { code: "BAD_REQUEST", status: 400, message: "Passwords can have at most {password.maxLength} characters.", field: "password" },
  CODE_REQUIRED: { code: "BAD_REQUEST", status: 400, message: "Enter the 6-digit code from your authenticator app.", field: "code" },
  CODE_NOT_ALLOWED: { code: "BAD_REQUEST", status: 400, message: "This invite doesn't use an authenticator code.", field: "code" },
  SETUP_NOT_STARTED: { code: "BAD_REQUEST", status: 400, message: "Start the authenticator setup first." },
  TOTP_NOT_ENABLED: { code: "BAD_REQUEST", status: 400, message: "This account has no authenticator app." },
  BACKUP_CODES_NOT_ENABLED: { code: "BAD_REQUEST", status: 400, message: "This account has no backup codes." },
  INVALID_EMAIL_OR_PASSWORD: { code: "INVALID_CREDENTIALS", status: 401, message: "Wrong email or password." },
  INVALID_CODE: { code: "INVALID_CREDENTIALS", status: 401, message: "That code didn't work. Try again.", field: "code" },
  INVALID_BACKUP_CODE: { code: "INVALID_CREDENTIALS", status: 401, message: "That backup code didn't work.", field: "code" },
  INVALID_SETUP_CODE: { code: "INVALID_CREDENTIALS", status: 401, message: "That code didn't work. Check your authenticator app and try again.", field: "code" },
  INVALID_INVITE: { code: "INVALID_CREDENTIALS", status: 401, message: "This invite link doesn't work. Ask for a new one." },
  SIGNED_OUT: { code: "SIGNED_OUT", status: 401, message: "Sign in to continue." },
  NO_PENDING_STEP: { code: "SIGNED_OUT", status: 401, message: "This sign-in has ended. Sign in again." },
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: { code: "SIGNED_OUT", status: 401, message: "Too many wrong codes. Sign in again." },
  TWO_FACTOR_REQUIRED: { code: "SIGN_IN_INCOMPLETE", status: 403, message: "Sign in again and enter your authenticator code.", next: "code" },
  TWO_FACTOR_SETUP_REQUIRED: { code: "SIGN_IN_INCOMPLETE", status: 403, message: "This account needs an authenticator app. Sign in again to set it up.", next: "setup" },
  SIGN_IN_INCOMPLETE: { code: "SIGN_IN_INCOMPLETE", status: 403, message: "Finish signing in first.", next: "sign-in" },
  SESSION_NOT_FRESH: { code: "SIGN_IN_INCOMPLETE", status: 403, message: "Sign in again to link Google.", next: "sign-in" },
  NOT_ALLOWED: { code: "FORBIDDEN", status: 403, message: "This account is not allowed here." },
  ROLE_TOO_LOW: { code: "FORBIDDEN", status: 403, message: "This account doesn't have access." },
  METHOD_NOT_ALLOWED: { code: "FORBIDDEN", status: 403, message: "This invite can't be used with this sign-in method." },
  TOTP_NOT_REQUIRED: { code: "FORBIDDEN", status: 403, message: "This invite doesn't use an authenticator app." },
  TOTP_SETUP_UNAVAILABLE: { code: "FORBIDDEN", status: 403, message: "This account needs an authenticator app. Ask the site owner to set one up." },
  MISSING_OR_NULL_ORIGIN: { code: "FORBIDDEN", status: 403, message: "This request has no origin." },
  INVALID_ORIGIN: { code: "FORBIDDEN", status: 403, message: "This request comes from another site." },
  TOTP_ALREADY_ENABLED: { code: "CONFLICT", status: 409, message: "This account already has an authenticator app. Sign in again." },
  BACKUP_CODE_CONFLICT: { code: "CONFLICT", status: 409, message: "That didn't go through. Try again." },
  INVITE_BUSY: { code: "CONFLICT", status: 409, message: "This invite is in use right now. Try again." },
  GOOGLE_ALREADY_LINKED: { code: "CONFLICT", status: 409, message: "Google is already linked to this account." },
  TOO_MANY_REQUESTS: { code: "RATE_LIMITED", status: 429, message: "Too many attempts. Try again later." },
  ACCOUNT_TEMPORARILY_LOCKED: { code: "RATE_LIMITED", status: 429, message: "Too many wrong codes. This account is locked for up to 15 minutes." },
  TOO_MANY_SETUP_CODES: { code: "RATE_LIMITED", status: 429, message: "Too many wrong codes. Ask for a new invite." },
  NOT_FOUND: { code: "NOT_FOUND", status: 404, message: "Not found." },
  UNAVAILABLE: { code: "UNAVAILABLE", status: 503, message: "Sign-in is unavailable right now. Try again soon." },
  NOT_CONFIGURED: { code: "UNAVAILABLE", status: 503, message: "Sign-in is off on this site." },
  INTERNAL_ERROR: { code: "INTERNAL_ERROR", status: 500, message: "Something went wrong. Try again." },
} as const;

export type Case = keyof typeof CASES;

/** The 429s that carry no X-Retry-After (errors.json, codes.RATE_LIMITED.withoutRetryAfter). */
export const WITHOUT_RETRY_AFTER = ["TOO_MANY_SETUP_CODES"] as const;

type CaseWhere<T> = { [C in Case]: (typeof CASES)[C] extends T ? C : never }[Case];
/** The cases that carry X-Retry-After. */
export type RetryCase = Exclude<CaseWhere<{ status: 429 }>, (typeof WITHOUT_RETRY_AFTER)[number]>;
/** The cases whose message holds a {<key>} placeholder. */
export type PlaceholderCase = CaseWhere<{ message: `${string}{${string}` }>;
/** A case errorReply answers with nothing more: no wait and no setting. Every pre-filter refusal is one. */
export type Refusal = Exclude<Case, RetryCase | PlaceholderCase>;

/** What new Headers() takes, from Node's own types, so this file needs no DOM types. */
type HeadersInit = ConstructorParameters<typeof Headers>[0];

const FIXED_HEADERS = [
  ["cache-control", "no-store"],
  ["x-content-type-options", "nosniff"],
  ["referrer-policy", "no-referrer"],
] as const;

/** The headers every answer carries, Better Auth's included. */
export function setFixedHeaders(headers: Headers) {
  for (const [name, value] of FIXED_HEADERS) headers.set(name, value);
}

function headersOf(init: HeadersInit | undefined) {
  const headers = new Headers(init);
  setFixedHeaders(headers);
  return headers;
}

export function jsonReply(status: number, body: unknown, init?: HeadersInit) {
  const headers = headersOf(init);
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), { status, headers });
}

/** The setting at a path such as password.minLength. */
function settingAt(settings: object | undefined, path: string) {
  let value: unknown = settings;
  for (const key of path.split(".")) {
    value = typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
  }
  return value;
}

/** A case's message with each {<key>} written as the integer at that path in the effective settings. */
function messageOf(name: Case, settings: object | undefined) {
  return CASES[name].message.replace(/\{([^}]*)\}/g, (_, path: string) => {
    const value = settingAt(settings, path);
    if (!Number.isSafeInteger(value)) throw new TypeError(`${name} needs the integer setting ${path}`);
    return String(value);
  });
}

type ReplyOptions = { headers?: HeadersInit };

/**
 * A case's answer: its status and {code, message, field?, next?}, never the case's own name. A 429 other than
 * TOO_MANY_SETUP_CODES needs retryAfter, whole seconds of at least 1, for X-Retry-After.
 */
export function errorReply(name: RetryCase, options: ReplyOptions & { retryAfter: number }): Response;
export function errorReply(name: PlaceholderCase, options: ReplyOptions & { settings: object }): Response;
export function errorReply(name: Refusal, options?: ReplyOptions): Response;
export function errorReply(name: Case, options: ReplyOptions & { retryAfter?: number; settings?: object } = {}) {
  const answer: { code: string; status: number; message: string; field?: string; next?: string } = CASES[name];
  const headers = new Headers(options.headers);
  if (answer.status === 429 && !(WITHOUT_RETRY_AFTER as readonly Case[]).includes(name)) {
    const { retryAfter } = options;
    if (retryAfter === undefined || !Number.isSafeInteger(retryAfter) || retryAfter < 1) throw new TypeError(`${name} needs a retryAfter of at least 1 whole second`);
    headers.set("x-retry-after", String(retryAfter));
  }
  const { code, field, next } = answer;
  return jsonReply(answer.status, { code, message: messageOf(name, options.settings), field, next }, headers);
}

/** A bodiless 302 to baseURL's origin + target, a path whose first "/" isn't followed by "/" or "\". */
export function redirectReply(origin: string, target: string, init?: HeadersInit) {
  if (!/^\/(?![/\\])/.test(target)) throw new TypeError("a redirect target is a path on baseURL's origin");
  const headers = headersOf(init);
  headers.set("location", `${origin}${target}`);
  return new Response(null, { status: 302, headers });
}
