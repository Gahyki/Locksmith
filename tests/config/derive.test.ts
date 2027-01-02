import assert from "node:assert/strict";
import { test } from "node:test";
import { readConfig } from "../../src/config/compose.js";
import { fromEnv } from "../../src/config/env.js";
import type { FactorRow } from "../../src/config/derive.js";
import { totp } from "../../src/totp/module.js";
import { ADAPTER_PRESENT, BASE_ENV, contractCases, GOOGLE_ENV, OWNER_ENV, read, SMTP_ENV, started } from "../helpers/config.js";

const ACME = { siteName: "Acme" };

test("today, {\"siteName\":\"Acme\"} with an owner and totp(), derives exactly R1-R9", () => {
  const { derived } = started(read(ACME, OWNER_ENV, { twoFactor: totp() }));
  assert.deepEqual(derived.routes, ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "R9"]);
});

test("without the TOTP module no case turns on R5, R6, R8, R15 or R16", () => {
  let checked = 0;
  for (const { id, input, ts } of contractCases()) {
    if (input.fileText !== undefined || input.code.mailer || ts === null || ts.throws) continue;
    const result = readConfig({ file: input.file, env: fromEnv(input.env) }, ADAPTER_PRESENT);
    if (!result.on) continue;
    for (const route of ["R5", "R6", "R8", "R15", "R16"] as const) assert.ok(!result.derived.routes.includes(route), `${id}: ${route}`);
    assert.equal(result.derived.totpOn, false, id);
    checked += 1;
  }
  assert.ok(checked >= 20, String(checked));
});

test("totpRequired(role): every role without requiredFor, else only the roles it names; none without the module", () => {
  const roles = { ...ACME, roles: ["member", "admin", "owner"] };
  const every = started(read(roles, OWNER_ENV, { twoFactor: totp() })).derived;
  const some = started(read(roles, OWNER_ENV, { twoFactor: totp({ requiredFor: ["admin", "owner"] }) })).derived;
  const none = started(read(roles, OWNER_ENV)).derived;
  for (const role of ["member", "admin", "owner"]) {
    assert.equal(every.totpRequired(role), true, role);
    assert.equal(some.totpRequired(role), role !== "member", role);
    assert.equal(none.totpRequired(role), false, role);
  }
  assert.deepEqual([some.totpUsed, some.inviteTotp, some.setupOn], [true, true, false]);
  const ownerOnly = started(read(ACME, OWNER_ENV, { twoFactor: totp({ requiredFor: ["owner"] }) })).derived;
  assert.deepEqual([ownerOnly.totpUsed, ownerOnly.inviteTotp], [true, false]);
});

test("methods(kind) and kindAllowed(kind) on each setup of the plan", () => {
  const google = (file: Record<string, unknown>, env: Record<string, string> = {}) => started(read({ ...ACME, ...file }, { ...GOOGLE_ENV, ...env })).derived;
  const setups = {
    today: started(read(ACME, OWNER_ENV, { twoFactor: totp() })).derived,
    openPassword: started(read({ ...ACME, signUp: ["password"] }, SMTP_ENV)).derived,
    googleOpen: google({ signIn: ["google"], signUp: ["google"] }),
    passwordGoogle: google({ signIn: ["password", "google"], google: { link: true } }, OWNER_ENV),
    googleOwner: google({ signIn: ["google"], signUp: [] }, OWNER_ENV),
    everything: google({ signIn: ["password", "google"], signUp: ["invite", "password", "google"] }, { ...OWNER_ENV, ...SMTP_ENV }),
  };
  const expected = {
    today: { operator: ["password"], self: ["password"], owner: [], allowed: ["operator"] },
    openPassword: { operator: ["password"], self: ["password"], owner: [], allowed: ["self"] },
    googleOpen: { operator: [], self: ["password"], owner: [], allowed: [] },
    passwordGoogle: { operator: ["password", "google"], self: ["password"], owner: ["google"], allowed: ["operator"] },
    googleOwner: { operator: ["google"], self: ["password"], owner: ["google"], allowed: ["owner"] },
    everything: { operator: ["password", "google"], self: ["password"], owner: ["google"], allowed: ["operator", "self"] },
  };
  for (const [name, derived] of Object.entries(setups)) {
    const want = expected[name as keyof typeof expected];
    for (const kind of ["operator", "self", "owner"] as const) assert.deepEqual(derived.methods(kind), want[kind], `${name} ${kind}`);
    assert.deepEqual(
      (["operator", "self", "owner"] as const).filter((kind) => derived.kindAllowed(kind)),
      want.allowed,
      name,
    );
  }
});

test("offerSetup(first factor): after Google whenever setup is on, after a password only with at-sign-in", () => {
  const googleSite = { ...ACME, signIn: ["google"], signUp: ["google"] };
  const auto = started(read(googleSite, GOOGLE_ENV, { twoFactor: totp() })).derived;
  assert.deepEqual([auto.setupOn, auto.offerSetup("google"), auto.offerSetup("password")], [true, true, false]);
  const atSignIn = started(read(ACME, OWNER_ENV, { twoFactor: totp({ setup: "at-sign-in" }) })).derived;
  assert.deepEqual([atSignIn.setupOn, atSignIn.offerSetup("password"), atSignIn.offerSetup("google")], [true, true, true]);
  assert.deepEqual(atSignIn.routes, ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "R9", "R15", "R16"]);
  const passwordAuto = started(read(ACME, OWNER_ENV, { twoFactor: totp() })).derived;
  assert.deepEqual([passwordAuto.setupOn, passwordAuto.offerSetup("password")], [false, false]);
});

test("roleOf: the owner role only for owner.email, the other listed roles only for other emails, unknown roles never", () => {
  const { derived } = started(read({ ...ACME, roles: ["member", "admin", "owner"] }, OWNER_ENV));
  assert.equal(derived.roleOf("owner", "owner@acme.example"), "owner");
  assert.equal(derived.roleOf("owner", "Owner@Acme.Example"), "owner");
  assert.equal(derived.roleOf("owner", "ana@acme.example"), null);
  assert.equal(derived.roleOf("admin", "ana@acme.example"), "admin");
  assert.equal(derived.roleOf("member", "owner@acme.example"), null);
  assert.equal(derived.roleOf("root", "ana@acme.example"), null);
  const noOwner = started(read({ ...ACME, signUp: ["password"] }, SMTP_ENV)).derived;
  assert.equal(noOwner.ownerRole, null);
  assert.equal(noOwner.roleOf("member", "owner@acme.example"), "member");
  assert.equal(noOwner.roleOf("owner", "owner@acme.example"), null);
});

test("hasFactor and factorUsable read the module, the user's flag and the row", () => {
  const on = started(read(ACME, OWNER_ENV, { twoFactor: totp() })).derived;
  const off = started(read(ACME, OWNER_ENV)).derived;
  assert.equal(on.hasFactor({ twoFactorEnabled: true }, null), true);
  assert.equal(on.hasFactor({}, {}), true);
  assert.equal(on.hasFactor({ twoFactorEnabled: false }, null), false);
  assert.equal(off.hasFactor({ twoFactorEnabled: true }, {}), false);
  assert.equal(on.factorUsable({ twoFactorEnabled: true }, {}), true);
  assert.equal(on.factorUsable({ twoFactorEnabled: true }, { verified: null }), true);
  assert.equal(on.factorUsable({ twoFactorEnabled: true }, { verified: false }), false);
  assert.equal(on.factorUsable({ twoFactorEnabled: true }, null), false);
  assert.equal(on.factorUsable({}, {}), false);
  assert.equal(off.factorUsable({ twoFactorEnabled: true }, {}), false);
  // An undefined row, such as the first of an empty result, is no row.
  const rows: FactorRow[] = [];
  assert.equal(on.hasFactor({ twoFactorEnabled: false }, rows[0]), false);
  assert.equal(on.factorUsable({ twoFactorEnabled: true }, rows[0]), false);
});

test("the effective lists keep the answers' order; signUpRole, roles and owner fall back to their defaults", () => {
  const { settings } = started(
    readConfig({ file: { ...ACME, signIn: ["google", "password"], signUp: ["google", "invite"] }, env: fromEnv({ ...BASE_ENV, ...OWNER_ENV, ...GOOGLE_ENV }) }),
  );
  assert.deepEqual(settings.signIn, ["password", "google"]);
  assert.deepEqual(settings.signUp, ["invite", "google"]);
  assert.equal(settings.signUpRole, "member");
  assert.deepEqual(settings.roles, [
    { name: "member", label: "Member", alerts: false },
    { name: "owner", label: "Owner", alerts: true },
  ]);
  assert.deepEqual(settings.owner, { email: "owner@acme.example", role: "owner" });
  const promoted = started(read({ ...ACME, roles: ["member", "admin", "owner"], owner: { role: "admin" }, signUpRole: "owner" }, OWNER_ENV)).settings;
  assert.deepEqual(promoted.owner, { email: "owner@acme.example", role: "admin" });
  assert.deepEqual(
    promoted.roles.map((role) => role.alerts),
    [false, true, false],
  );
});
