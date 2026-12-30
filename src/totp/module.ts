export type TotpSetup = "auto" | "at-sign-in";

export interface TotpOptions<R extends string = string> {
  /** The roles that must have TOTP; unset means every role. */
  readonly requiredFor?: readonly R[];
  /** "auto": setup at sign-in only after Google; "at-sign-in": after a password too. */
  readonly setup?: TotpSetup;
  /** The otpauth issuer, under the siteName rule; default siteName. */
  readonly issuer?: string;
}

/** The TOTP module's choice. The config reader checks its options (V12, V16, V25). */
export interface TwoFactorModule<R extends string = string> {
  readonly totp: TotpOptions<R>;
}

export function totp<const R extends string = string>(options: TotpOptions<R> = {}): TwoFactorModule<R> {
  const { requiredFor } = options;
  const copy = Array.isArray(requiredFor) ? { ...options, requiredFor: Object.freeze([...requiredFor]) } : { ...options };
  return Object.freeze({ totp: Object.freeze(copy) });
}
