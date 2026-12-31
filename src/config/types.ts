import type { Pool } from "pg";
import type { TotpSetup, TwoFactorModule } from "../totp/module.js";
import type { Redacted } from "./redact.js";
import type { BudgetName, Limits } from "./schema.js";

export type SignInMethod = "password" | "google";
export type SignUpMethod = "invite" | "password" | "google";

export interface Mailer {
  send(mail: { to: string; subject: string; text: string }, opts: { signal: AbortSignal }): Promise<void>;
}

export type PoolLike = Pick<Pool, "connect" | "query">;

export type Listener = (event: unknown, opts: { signal: AbortSignal }) => void | Promise<void>;

/** The code part: secrets from anywhere, the Mailer, a consumer pool, the TOTP module, a listener, onInvalid. */
export interface CodeConfig {
  readonly baseURL?: string;
  readonly secret?: string;
  readonly database?: { readonly url?: string; readonly migrationUrl?: string };
  readonly google?: { readonly clientSecret?: string };
  readonly mail?: { readonly transport?: Mailer };
  readonly relax?: { readonly consumerDatabase?: PoolLike };
  readonly twoFactor?: TwoFactorModule | null;
  readonly onEvent?: Listener;
  readonly onInvalid?: "off" | "throw";
}

export interface Role {
  readonly name: string;
  readonly label: string;
  readonly alerts: boolean;
}

export type MailTransport =
  | {
      readonly kind: "smtp";
      readonly host: string;
      readonly port: number;
      readonly user: string;
      readonly password: Redacted;
      readonly from: string;
      readonly secure: boolean | null;
    }
  | { readonly kind: "mailer"; readonly mailer: Redacted<Mailer> };

export interface Relax {
  readonly extraTrustedOrigins?: readonly string[];
  readonly sessionMaxAgeSeconds?: number;
  readonly disableBudgets?: readonly BudgetName[];
  readonly passwordMinLength?: number;
  readonly cookieDomain?: string;
  readonly googleSignUpAnyVerifiedEmail?: boolean;
}

/** The effective settings of a config that starts. Secrets and code objects sit in Redacted holders. */
export interface Settings {
  readonly siteName: string;
  /** baseURL's origin. */
  readonly baseURL: string;
  readonly secret: Redacted;
  readonly database: {
    readonly url: Redacted | null;
    readonly migrationUrl: Redacted | null;
    readonly poolMax: number;
    /** relax.consumerDatabase */
    readonly consumer: Redacted<PoolLike> | null;
  };
  /** In answer order: password, google. */
  readonly signIn: readonly SignInMethod[];
  /** In answer order: invite, password, google. */
  readonly signUp: readonly SignUpMethod[];
  readonly signUpRole: string | null;
  readonly selfInviteMinutes: number;
  readonly owner: { readonly email: string; readonly role: string } | null;
  /** Lowest rank first. */
  readonly roles: readonly Role[];
  readonly google: { readonly clientId: string; readonly clientSecret: Redacted; readonly hostedDomain: string | null; readonly link: boolean } | null;
  readonly mail: { readonly notifyAccount: boolean; readonly transport: MailTransport | null };
  readonly alerts: { readonly to: string | null };
  readonly copy: Readonly<Record<string, string>>;
  readonly network: {
    readonly allowedHosts: readonly string[];
    readonly trustProxyHops: "auto" | number;
    /** trustProxyHops with auto worked out: 1 when VERCEL is set, else 0. */
    readonly hops: number;
  };
  readonly basePath: string;
  readonly pages: { readonly signIn: string; readonly afterSignIn: string };
  readonly cookiePrefix: string;
  /** minLength is relax.passwordMinLength when that is given. */
  readonly password: { readonly minLength: number; readonly maxLength: number };
  readonly invites: { readonly days: number; readonly wrongCodes: number };
  readonly knownBrowser: { readonly enabled: boolean; readonly epoch: number; readonly maxAgeDays: number };
  readonly limits: Limits;
  readonly relax: Relax;
  readonly twoFactor: { readonly totp: { readonly requiredFor: readonly string[] | null; readonly setup: TotpSetup; readonly issuer: string } } | null;
  readonly onEvent: Listener | null;
}
