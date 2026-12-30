// CONTRACT.md (Config, Derived values), computed exactly, and the routes routes.json's predicates turn on.
import type { TotpSetup } from "../totp/module.js";
import { asciiLower } from "./parse.js";
import type { SignInMethod, SignUpMethod } from "./types.js";

/** What the derived values read: a Settings object, or a draft of one while the rules run. */
export interface DeriveInput {
  readonly signIn: readonly SignInMethod[];
  readonly signUp: readonly SignUpMethod[];
  readonly signUpRole: string | null;
  readonly roles: readonly { readonly name: string }[];
  readonly owner: { readonly email: string; readonly role: string } | null;
  readonly google: { readonly link: boolean } | null;
  readonly twoFactor: { readonly totp: { readonly requiredFor: readonly string[] | null; readonly setup: TotpSetup } } | null;
}

export type InviteKind = "operator" | "self" | "owner";
export type RouteId = "R1" | "R2" | "R3" | "R4" | "R5" | "R6" | "R7" | "R8" | "R9" | "R11" | "R12" | "R13" | "R14" | "R15" | "R16";

export interface FactorUser {
  readonly twoFactorEnabled?: boolean | null;
}
export interface FactorRow {
  readonly verified?: boolean | null;
}

export interface Derived {
  readonly ownerRole: string | null;
  readonly totpOn: boolean;
  totpRequired(role: string): boolean;
  readonly totpUsed: boolean;
  readonly invitable: readonly string[];
  readonly googleInvites: boolean;
  readonly passwordRedemption: boolean;
  readonly redeemRoles: readonly string[];
  readonly inviteTotp: boolean;
  readonly googleRoles: readonly string[];
  readonly setupOn: boolean;
  /** firstFactor: this sign-in's first factor. */
  offerSetup(firstFactor: SignInMethod): boolean;
  readonly linkOn: boolean;
  kindAllowed(kind: InviteKind): boolean;
  /** In answer order: password, google. Derived, never stored. */
  methods(kind: InviteKind): readonly SignInMethod[];
  roleOf(stored: string, email: string): string | null;
  /** row: the user's twoFactor row; null or undefined when there is none. */
  hasFactor(user: FactorUser, row: FactorRow | null | undefined): boolean;
  factorUsable(user: FactorUser, row: FactorRow | null | undefined): boolean;
  /** The routes that are on, in routes.json's order. */
  readonly routes: readonly RouteId[];
}

const union = (...lists: (readonly string[])[]) => [...new Set(lists.flat())];

export function derive(settings: DeriveInput): Derived {
  const signIn = (method: SignInMethod) => settings.signIn.includes(method);
  const signUp = (method: SignUpMethod) => settings.signUp.includes(method);
  const roles = settings.roles.map((role) => role.name);
  const owner = settings.owner;
  const ownerRole = owner?.role ?? null;
  const totp = settings.twoFactor?.totp ?? null;
  const signUpRole = settings.signUpRole === null ? [] : [settings.signUpRole];

  const totpOn = totp !== null;
  const totpRequired = (role: string) => totp !== null && (totp.requiredFor === null || totp.requiredFor.includes(role));
  const totpUsed = roles.some(totpRequired);
  const invitable = roles.filter((role) => role !== ownerRole);
  const googleInvites = signIn("google") && (signUp("invite") || (owner !== null && !signIn("password")));
  const passwordRedemption = signIn("password") && (signUp("invite") || signUp("password"));
  const redeemRoles = union(signUp("invite") ? invitable : [], signUp("password") ? signUpRole : []);
  const inviteTotp = redeemRoles.some(totpRequired);
  const googleRoles = union(
    signUp("google") ? signUpRole : [],
    googleInvites && signUp("invite") ? invitable : [],
    googleInvites && ownerRole !== null && !signIn("password") ? [ownerRole] : [],
  );
  const setupOn = totp !== null && ((totp.setup === "at-sign-in" && totpUsed) || (signIn("google") && googleRoles.some(totpRequired)));
  const linkOn = settings.google?.link === true;
  const isOwnerEmail = (email: string) => owner !== null && asciiLower(email) === owner.email;

  const on: Record<RouteId, boolean> = {
    R1: true,
    R2: true,
    R3: true,
    R4: signIn("password"),
    R5: totpOn,
    R6: totpOn,
    R7: passwordRedemption || googleInvites,
    R8: passwordRedemption && inviteTotp,
    R9: passwordRedemption,
    R11: signUp("password"),
    R12: signIn("google"),
    R13: signIn("google"),
    R14: linkOn,
    R15: setupOn,
    R16: setupOn,
  };

  return {
    ownerRole,
    totpOn,
    totpRequired,
    totpUsed,
    invitable,
    googleInvites,
    passwordRedemption,
    redeemRoles,
    inviteTotp,
    googleRoles,
    setupOn,
    offerSetup: (firstFactor) => setupOn && (totp?.setup === "at-sign-in" || firstFactor === "google"),
    linkOn,
    kindAllowed: (kind) => (kind === "operator" ? signUp("invite") : kind === "self" ? signUp("password") : owner !== null && signIn("google") && !signIn("password")),
    methods: (kind) => [
      ...(kind === "self" || (kind === "operator" && passwordRedemption) ? (["password"] as const) : []),
      ...(kind !== "self" && googleInvites ? (["google"] as const) : []),
    ],
    roleOf: (stored, email) => {
      if (!roles.includes(stored)) return null;
      // The owner role only for owner.email, every other listed role only for any other email.
      return (stored === ownerRole) === isOwnerEmail(email) ? stored : null;
    },
    hasFactor: (user, row) => totpOn && (user.twoFactorEnabled === true || row != null),
    factorUsable: (user, row) => totpOn && user.twoFactorEnabled === true && row != null && row.verified !== false,
    routes: (Object.keys(on) as RouteId[]).filter((id) => on[id]),
  };
}
