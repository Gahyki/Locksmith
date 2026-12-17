import { expect } from "@playwright/test";
import { totpCode } from "../../tests/helpers/totp";
import { APP, newInvite, SITE } from "./accounts";
import { CHECK_WAIT_MS, expectLanding, passTime, REGISTER_TITLE, register, registration, signInForm, test } from "./appHost";

test("a real invite registers, shows the backup codes until Sign in, then signs in to the landing", async ({ page }) => {
  await page.clock.install();
  const invite = await newInvite();
  const password = "a long passphrase for the app host";
  await page.goto(`${SITE}/sign-in#invite=${invite.token}`);
  await expect(page).toHaveURL(`${APP}/sign-in`);
  const key = await register(page, invite, password);
  const panel = registration(page);
  const codes = panel.getByRole("list", { name: "Backup codes" });
  // Nothing moves on by itself: the codes stay until their Sign in, past every timer the page has.
  await passTime(page, 2 * CHECK_WAIT_MS);
  await expect(page).toHaveURL(`${APP}/sign-in`);
  await expect(page).toHaveTitle(REGISTER_TITLE);
  await expect(codes.getByRole("listitem")).toHaveCount(10);

  await panel.getByRole("button", { name: "Sign in" }).click();
  const form = signInForm(page);
  await expect(form.getByLabel("Email")).toHaveValue(invite.email);
  await expect(form.getByLabel("Password")).toBeFocused();
  await form.getByLabel("Password").fill(password);
  await form.getByRole("button", { name: "Sign in" }).click();
  await form.getByLabel("Code", { exact: true }).fill(totpCode(key));
  await form.getByRole("button", { name: "Verify" }).click();
  await expectLanding(page, invite, "Member");
});
