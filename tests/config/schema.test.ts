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

test("the budgets' default limits are routes.json's", () => {
  const fromContract = Object.fromEntries(
    Object.entries(routes.budgets as Record<string, { perMinute: number; perHour: number; perClientPerHour: number }>).map(([name, { perMinute, perHour, perClientPerHour }]) => [
      name,
      { perMinute, perHour, perClientPerHour },
    ]),
  );
  assert.deepEqual(BUDGETS, fromContract);
});

/** Every combination of the inputs the predicates read, on three roles. */
function* inputs(): Generator<DeriveInput> {
  const signIns = [["password"], ["google"], ["password", "google"]] as const;
  const signUps = [[], ["invite"], ["password"], ["google"], ["invite", "password", "google"]] as const;
  const roles = [{ name: "member" }, { name: "admin" }, { name: "owner" }];
  const totps = [null, { requiredFor: null, setup: "auto" }, { requiredFor: ["owner"], setup: "auto" }, { requiredFor: ["admin"], setup: "at-sign-in" }] as const;
  for (const signIn of signIns)
    for (const signUp of signUps)
      for (const owner of [null, { email: "owner@acme.example", role: "owner" }])
        for (const link of [false, true])
          for (const totp of totps) {
            yield { signIn, signUp, signUpRole: "member", roles, owner, google: { link }, twoFactor: totp && { totp } };
          }
}

test("each route is on exactly when its routes.json predicate holds for the derived values", () => {
  type Route = { id: string; on: string };
  let checked = 0;
  for (const input of inputs()) {
    const derived = derive(input);
    const values: Record<string, boolean> = {
      always: true,
      totpOn: derived.totpOn,
      passwordRedemption: derived.passwordRedemption,
      googleInvites: derived.googleInvites,
      inviteTotp: derived.inviteTotp,
      linkOn: derived.linkOn,
      setupOn: derived.setupOn,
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
      JSON.stringify(input),
    );
    checked += 1;
  }
  assert.equal(checked, 240);
});
