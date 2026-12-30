// Locksmith's own answers (CONTRACT.md, Wire conventions: Errors, Headers). tests/http/reply.test.ts holds STATUS to errors.json.

/** Every code of contract/errors.json with its status. */
export const STATUS = {
  NOT_CONFIGURED: 503,
  NOT_FOUND: 404,
  BODY_NOT_ALLOWED: 400,
  UNSUPPORTED_MEDIA_TYPE: 415,
  BODY_TOO_LARGE: 413,
  INVALID_JSON: 400,
  MISSING_OR_NULL_ORIGIN: 403,
  INVALID_ORIGIN: 403,
  VALIDATION_ERROR: 400,
  TOO_MANY_REQUESTS: 429,
  UNAVAILABLE: 503,
  INTERNAL_ERROR: 500,
  SIGNED_OUT: 401,
  NOT_ALLOWED: 403,
  TWO_FACTOR_REQUIRED: 403,
  TWO_FACTOR_SETUP_REQUIRED: 403,
  ROLE_TOO_LOW: 403,
  INVALID_EMAIL: 400,
  PASSWORD_TOO_LONG: 400,
  INVALID_EMAIL_OR_PASSWORD: 401,
  TOTP_SETUP_UNAVAILABLE: 403,
  NO_PENDING_STEP: 401,
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: 400,
  TOTP_NOT_ENABLED: 400,
  BACKUP_CODES_NOT_ENABLED: 400,
  ACCOUNT_TEMPORARILY_LOCKED: 429,
  INVALID_CODE: 401,
  INVALID_BACKUP_CODE: 401,
  BACKUP_CODE_CONFLICT: 409,
  TOTP_ALREADY_ENABLED: 409,
  INVALID_INVITE: 401,
  METHOD_NOT_ALLOWED: 403,
  TOTP_NOT_REQUIRED: 403,
  SETUP_NOT_STARTED: 400,
  CODE_REQUIRED: 400,
  CODE_NOT_ALLOWED: 400,
  PASSWORD_TOO_SHORT: 400,
  INVALID_SETUP_CODE: 401,
  TOO_MANY_SETUP_CODES: 403,
  INVITE_BUSY: 409,
  SIGN_IN_INCOMPLETE: 403,
  SESSION_NOT_FRESH: 403,
  GOOGLE_ALREADY_LINKED: 409,
} as const satisfies Record<string, number>;

export type ErrorCode = keyof typeof STATUS;
/** The codes whose status is 429, which carry X-Retry-After. */
export type RetryCode = { [C in ErrorCode]: (typeof STATUS)[C] extends 429 ? C : never }[ErrorCode];

/** A refusal before any answer is built: the code and its message. No refusal is a 429. */
export interface Refusal {
  readonly code: Exclude<ErrorCode, RetryCode>;
  readonly message: string;
}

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

/** A {code, message} body with the code's status; a 429 needs retryAfter, in seconds, for X-Retry-After. */
export function errorReply(code: RetryCode, message: string, options: { retryAfter: number; headers?: HeadersInit }): Response;
export function errorReply(code: Exclude<ErrorCode, RetryCode>, message: string, options?: { headers?: HeadersInit }): Response;
export function errorReply(code: ErrorCode, message: string, options: { retryAfter?: number; headers?: HeadersInit } = {}) {
  const status = STATUS[code];
  const headers = new Headers(options.headers);
  if (status === 429) {
    const { retryAfter } = options;
    if (retryAfter === undefined || !Number.isSafeInteger(retryAfter) || retryAfter < 0) throw new TypeError(`${code} needs a retryAfter in whole seconds`);
    headers.set("x-retry-after", String(retryAfter));
  }
  return jsonReply(status, { code, message }, headers);
}

/** A bodiless 302 to baseURL's origin + target, a path whose first "/" isn't followed by "/" or "\". */
export function redirectReply(origin: string, target: string, init?: HeadersInit) {
  if (!/^\/(?![/\\])/.test(target)) throw new TypeError("a redirect target is a path on baseURL's origin");
  const headers = headersOf(init);
  headers.set("location", `${origin}${target}`);
  return new Response(null, { status: 302, headers });
}
