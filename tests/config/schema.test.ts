import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { derive, type DeriveInput } from "../../src/config/derive.js";
import { BUDGETS, KEYS } from "../../src/config/schema.js";

const contract = (path: string) => JSON.parse(readFileSync(new URL(`../../contract/${path}`, import.meta.url), "utf8"));
const options = contract("config/options.json");
const routes = contract("routes.json");

test("src/config's key table is options.json's: every key, its homes, env names and secret class", () => {
  type Option = { key: string; homes: string[]; env?: string | string[]; secret?: boolean | string[] };
  const fromContract = (options.options as Option[]).map(({ key, homes, env, secret }) => ({ key, homes, ...(env === undefined ? {} : { env }), ...(secret === undefined ? {} : { secret }) }));
  assert.deepEqual(
    KEYS.map((spec) => ({ ...spec, homes: [...spec.homes], ...(Array.isArray(spec.env) ? { env: [...spec.env] } : {}), ...(Array.isArray(spec.secret) ? { secret: [...spec.secret] } : {}) })),
    fromContract,
  );
});

test("the budgets' default limits, known-browser reserves and accounts' shares are routes.json's, a reserve and a share on exactly the budgets it gives them", () => {
  type Budget = { perMinute: number; perHour: number; perClientPerHour: number; knownBrowserPerHour?: number; knownBrowserPerAccountPerHour?: number };
  const fromContract = Object.fromEntries(
    Object.entries(routes.budgets as Record<string, Budget>).map(([name, { perMinute, perHour, perClientPerHour, knownBrowserPerHour, knownBrowserPerAccountPerHour }]) => [
      name,
      {
        perMinute,
        perHour,
        perClientPerHour,
        ...(knownBrowserPerHour === undefined ? {} : { knownBrowserPerHour }),
        ...(knownBrowserPerAccountPerHour === undefined ? {} : { knownBrowserPerAccountPerHour }),
      },
    ]),
  );
  assert.deepEqual(BUDGETS, fromContract);
});

/** Every combination of the inputs the derived values read, on three roles. */
function* inputs(): Generator<DeriveInput> {
  const signIns = [["password"], ["google"], ["password", "google"]] as const;
  const signUps = [[], ["invite"], ["password"], ["google"], ["invite", "password", "google"]] as const;
  const roles = [{ name: "member" }, { name: "admin" }, { name: "owner" }];
  const owners = [null, { email: "owner@acme.example", role: "owner" }, { email: "owner@acme.example", role: "admin" }];
  const totps = [
    null,
    { requiredFor: null, setup: "auto" },
    { requiredFor: ["owner"], setup: "auto" },
    { requiredFor: ["member"], setup: "auto" },
    { requiredFor: ["admin"], setup: "at-sign-in" },
    { requiredFor: null, setup: "at-sign-in" },
  ] as const;
  for (const signIn of signIns)
    for (const signUp of signUps)
      for (const signUpRole of ["member", null])
        for (const owner of owners)
          for (const link of [false, true])
            for (const totp of totps) {
              yield { signIn, signUp, signUpRole, roles, owner, google: { link }, twoFactor: totp && { totp } };
            }
}

const KINDS = ["operator", "self", "owner"] as const;

/** CONTRACT.md's derived values (Config, Derived values), written out again here so the test doesn't take them from derive(). */
function contractValues(input: DeriveInput) {
  const signIn = (method: string) => (input.signIn as readonly string[]).includes(method);
  const signUp = (method: string) => (input.signUp as readonly string[]).includes(method);
  const roles = input.roles.map((role) => role.name);
  const ownerRole = input.owner === null ? null : input.owner.role;
  const totp = input.twoFactor === null ? null : input.twoFactor.totp;
  const totpRequired = (role: string) => totp !== null && (totp.requiredFor === null || totp.requiredFor.includes(role));
  const totpUsed = roles.some(totpRequired);
  const invitable = roles.filter((role) => role !== ownerRole);
  const googleInvites = signIn("google") && (signUp("invite") || (input.owner !== null && !signIn("password")));
  const passwordRedemption = signIn("password") && (signUp("invite") || signUp("password"));
  const signUpRole = input.signUpRole === null ? [] : [input.signUpRole];
  const set = (...parts: (readonly string[])[]) => [...new Set(parts.flat())].sort();
  const redeemRoles = set(signUp("invite") ? invitable : [], signUp("password") ? signUpRole : []);
  const googleRoles = set(
    signUp("google") ? signUpRole : [],
    googleInvites && signUp("invite") ? invitable : [],
    googleInvites && input.owner !== null && !signIn("password") && ownerRole !== null ? [ownerRole] : [],
  );
  const setupOn = totp !== null && ((totp.setup === "at-sign-in" && totpUsed) || (signIn("google") && googleRoles.some(totpRequired)));
  return {
    ownerRole,
    totpOn: totp !== null,
    totpUsed,
    invitable,
    googleInvites,
    passwordRedemption,
    redeemRoles,
    inviteTotp: redeemRoles.some(totpRequired),
    googleRoles,
    setupOn,
    linkOn: input.google?.link === true,
    totpRequired: roles.map(totpRequired),
    offerSetup: (["password", "google"] as const).map((first) => setupOn && (totp?.setup === "at-sign-in" || first === "google")),
    kindAllowed: KINDS.map((kind) => (kind === "operator" ? signUp("invite") : kind === "self" ? signUp("password") : input.owner !== null && signIn("google") && !signIn("password"))),
    methods: KINDS.map((kind) => [
      ...(kind === "self" || (kind === "operator" && passwordRedemption) ? ["password"] : []),
      ...((kind === "operator" || kind === "owner") && googleInvites ? ["google"] : []),
    ]),
  };
}

test("every derived value is CONTRACT.md's formula, and each route is on exactly when its routes.json predicate holds", () => {
  type Route = { id: string; on: string };
  let checked = 0;
  for (const input of inputs()) {
    const derived = derive(input);
    const want = contractValues(input);
    const at = JSON.stringify(input);
    assert.deepEqual(
      {
        ownerRole: derived.ownerRole,
        totpOn: derived.totpOn,
        totpUsed: derived.totpUsed,
        invitable: derived.invitable,
        googleInvites: derived.googleInvites,
        passwordRedemption: derived.passwordRedemption,
        redeemRoles: [...derived.redeemRoles].sort(),
        inviteTotp: derived.inviteTotp,
        googleRoles: [...derived.googleRoles].sort(),
        setupOn: derived.setupOn,
        linkOn: derived.linkOn,
        totpRequired: input.roles.map((role) => derived.totpRequired(role.name)),
        offerSetup: [derived.offerSetup("password"), derived.offerSetup("google")],
        kindAllowed: KINDS.map((kind) => derived.kindAllowed(kind)),
        methods: KINDS.map((kind) => derived.methods(kind)),
      },
      want,
      at,
    );
    const values: Record<string, boolean> = {
      always: true,
      totpOn: want.totpOn,
      passwordRedemption: want.passwordRedemption,
      googleInvites: want.googleInvites,
      inviteTotp: want.inviteTotp,
      linkOn: want.linkOn,
      setupOn: want.setupOn,
    };
    for (const method of ["password", "google"] as const) values[`signIn ∋ ${method}`] = input.signIn.includes(method);
    for (const method of ["invite", "password", "google"] as const) values[`signUp ∋ ${method}`] = input.signUp.includes(method);
    const term = (name: string) => {
      assert.ok(name in values, name);
      return values[name];
    };
    const holds = (on: string) => on.split(" || ").some((all) => all.split(" && ").every(term));
    assert.deepEqual(
      derived.routes,
      (routes.routes as Route[]).filter((route) => holds(route.on)).map((route) => route.id),
      at,
    );
    checked += 1;
  }
  assert.equal(checked, 3 * 5 * 2 * 3 * 2 * 6);
});
