import { expect, type Page, type Route } from "@playwright/test";
import { APP, newMember } from "./accounts";
import { expectLanding, expectPrivatePage, menu, openSignIn, signIn, test } from "./appHost";

async function openPrivatePage(page: Page) {
  const member = await newMember();
  await openSignIn(page);
  await signIn(page, member);
  await expectLanding(page, member, "Member");
  await menu(page).getByRole("link", { name: "Private page" }).click();
  await expectPrivatePage(page, member, "Member");
  return member;
}

test("the private page's link goes back to the landing", async ({ page }) => {
  const member = await openPrivatePage(page);
  await page.getByRole("link", { name: "Back to your account" }).click();
  await expectLanding(page, member, "Member");
});

test("the private page sends a refused /api/me to /sign-in, and says when sign-in is down", async ({ page }) => {
  await openPrivatePage(page);
  for (const [status, code] of [
    [401, "signed_out"],
    [403, "not_allowed"],
  ] as const) {
    await page.route(`${APP}/api/me`, (route) => route.fulfill({ status, json: { error: "Refused.", code } }));
    await page.reload();
    await expect(page, `${status}`).toHaveURL(`${APP}/sign-in`);
    await page.unroute(`${APP}/api/me`);
    await page.goto(`${APP}/private`);
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  }
  await page.route(`${APP}/api/me`, (route) =>
    route.fulfill({ status: 503, json: { error: "Sign-in is temporarily unavailable.", code: "unavailable" } }),
  );
  await page.reload();
  await expect(page.getByRole("status")).toHaveText("Sign-in is unavailable.");
  await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
  await expect(page).toHaveURL(`${APP}/private`);
});

test("a failed Sign out says so and stays, and Sign out works again after", async ({ page }) => {
  await openPrivatePage(page);
  const button = page.getByRole("button", { name: "Sign out" });
  const failures = [(route: Route) => route.fulfill({ status: 503, json: {} }), (route: Route) => route.abort()];
  for (const [index, fail] of failures.entries()) {
    let failed = false;
    await page.route(`${APP}/api/auth/sign-out`, async (route) => {
      await fail(route);
      failed = true;
    });
    await button.click();
    await expect.poll(() => failed, `failure ${index}`).toBe(true);
    await expect(page.getByRole("alert")).toHaveText("Sign-out failed. Try again.");
    await expect(button).not.toHaveAttribute("aria-disabled", "true");
    await expect(page).toHaveURL(`${APP}/private`);
    await page.unroute(`${APP}/api/auth/sign-out`);
  }
  await button.click();
  await expect(page).toHaveURL(`${APP}/sign-in`);
  for (const path of ["/private", "/"]) {
    await page.goto(`${APP}${path}`);
    await expect(page, path).toHaveURL(`${APP}/sign-in`);
  }
});
