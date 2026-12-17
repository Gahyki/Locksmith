import { expect, test } from "@playwright/test";
import { APP, newMember } from "./accounts";
import { expectLanding, expectPrivatePage, menu, openSignIn, signIn } from "./appHost";

// Playwright's own test, not appHost's: its page.route() stubs would turn off the HTTP cache this checks.
test("after Sign out, the browser has kept neither the landing nor the private page's files, so they go through the gate", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.10" });
  const member = await newMember();
  await openSignIn(page);
  const assets: string[] = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname.startsWith("/private-assets/") && response.status() === 200) {
      assets.push(response.url());
    }
  });
  await signIn(page, member);
  await expectLanding(page, member, "Member");
  await page.reload();
  await expectLanding(page, member, "Member");
  await menu(page).getByRole("link", { name: "Private page" }).click();
  await expectPrivatePage(page, member, "Member");
  expect(assets.length).toBeGreaterThan(0);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(`${APP}/sign-in`);
  for (const asset of [`${APP}/`, `${APP}/private`, ...new Set(assets)]) {
    // force-cache takes any copy the browser kept. Not followed: the CSP upgrades the redirect to https, which isn't served here.
    const kept = await page.evaluate(async (url) => (await fetch(url, { cache: "force-cache", redirect: "manual" })).type, asset);
    expect(kept, asset).toBe("opaqueredirect");
  }
});
