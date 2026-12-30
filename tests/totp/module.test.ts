import assert from "node:assert/strict";
import { test } from "node:test";
import { totp } from "../../src/totp/module.js";
import { OWNER_ENV, read, started } from "../helpers/config.js";

test("totp() holds its options only: frozen, its own copy of requiredFor, and the reader fills the defaults", () => {
  assert.deepEqual(totp(), { totp: {} });
  const roles = ["owner"];
  const module = totp({ requiredFor: roles, setup: "at-sign-in", issuer: "Acme Sign-in" });
  roles.push("member");
  assert.deepEqual(module, { totp: { requiredFor: ["owner"], setup: "at-sign-in", issuer: "Acme Sign-in" } });
  assert.ok(Object.isFrozen(module) && Object.isFrozen(module.totp) && Object.isFrozen(module.totp.requiredFor));
  assert.deepEqual(started(read({ siteName: "Acme" }, OWNER_ENV, { twoFactor: totp() })).settings.twoFactor, {
    totp: { requiredFor: null, setup: "auto", issuer: "Acme" },
  });
  assert.equal(started(read({ siteName: "Acme" }, OWNER_ENV)).settings.twoFactor, null);
});
