import { expect, type Page } from "@playwright/test";
import { APP_PAGES, menuFor } from "../../server/appPages";
import { MESSAGES } from "../../src/ui/signIn/signIn";
import { expectOutlineOnFocus, outlinesOffScreen } from "../helpers";
import { APP, newInvite, newMember } from "./accounts";
import {
  accountPanel,
  CHECK_WAIT_MS,
  CHECKING,
  checkingShown,
  documentLoads,
  expectLanding,
  expectPrivatePage,
  hold,
  markDocument,
  menu,
  openSignIn,
  passTime,
  REGISTER_TITLE,
  readableText,
  recordChecking,
  register,
  registration,
  SIGN_IN_TITLE,
  sameDocument,
  signIn,
  signInForm,
  siteLink,
  test,
} from "./appHost";

/** Shows the page again as the back/forward cache would. */
const showAgain = (page: Page) => page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));

/** From the next page load on, notes when, on the page's clock, the sign-in's panel first stops being inert. */
const recordLive = (page: Page) =>
  page.addInitScript(() => {
    new MutationObserver((records, observer) => {
      if (records.some(({ target }) => target instanceof Element && !target.hasAttribute("inert"))) {
        Object.assign(window, { __liveAt: performance.now() });
        observer.disconnect();
      }
    }).observe(document, { attributes: true, attributeFilter: ["inert"], subtree: true });
  });
const liveAt = (page: Page) => page.evaluate(() => (window as unknown as { __liveAt?: number }).__liveAt);

test("after the code, the landing takes /sign-in's place in the same page, focused on the account; Enter keeps it, and Sign out brings back the form there", async ({
  page,
}) => {
  await page.clock.install();
  const member = await newMember();
  const loads = documentLoads(page);
  await openSignIn(page);
  await markDocument(page);
  await signIn(page, member);
  await expectLanding(page, member, "Member");
  await expect(menu(page).getByRole("link", { name: "Private page" })).toHaveAttribute("href", "/private");

  // Not Sign out, so one Enter too many after the code doesn't sign out.
  await expect(page.locator("[data-account]")).toBeFocused();
  await page.keyboard.press("Enter");
  // Nothing moves on by itself: the landing stays at "/", past every timer the page has.
  await passTime(page, 2 * CHECK_WAIT_MS);
  await expectLanding(page, member, "Member");

  await accountPanel(page).getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(`${APP}/sign-in`);
  const form = signInForm(page);
  await expect(form.getByLabel("Email")).toHaveValue(member.email);
  await expect(form.getByLabel("Password")).toBeFocused();
  await expect(form.getByRole("status")).toHaveText(MESSAGES.SIGNED_OUT);
  await expect(menu(page)).toHaveCount(0);
  await expect(page).toHaveTitle(SIGN_IN_TITLE);
  expect(await sameDocument(page), "the same page").toBe(true);
  expect(loads, "one page load").toEqual([`${APP}/sign-in`]);

  await page.goto(`${APP}/`);
  await expect(page).toHaveURL(`${APP}/sign-in`);
});

for (const path of ["/", "/sign-in"]) {
  test(`signed in and loaded at ${path}, the page holds the form while /api/me answers, telling screen readers it checks, then shows the landing`, async ({
    page,
  }) => {
    await page.clock.install();
    const member = await newMember();
    await openSignIn(page);
    await signIn(page, member);
    await expectLanding(page, member, "Member");

    const me = await hold(page, `${APP}/api/me`);
    await recordChecking(page);
    const loads = documentLoads(page);
    await page.goto(`${APP}${path}`);
    await expect(siteLink(page)).toBeVisible();
    await expect(signInForm(page)).toHaveAttribute("inert", "");
    await expect(menu(page)).toHaveCount(0);
    await expect(page).toHaveURL(`${APP}${path}`);
    await expect.poll(() => readableText(page), { message: "the hold's status, outside the inert form" }).toContain(CHECKING);
    await expect(signInForm(page), "still held").toHaveAttribute("inert", "");
    expect(me.asked(), "/api/me asked").toBe(true);

    me.release();
    await expectLanding(page, member, "Member");
    await expect(accountPanel(page)).not.toHaveAttribute("inert");
    await expect(page.locator("[data-account]")).toBeFocused();
    expect(await readableText(page)).not.toContain(CHECKING);
    expect(await checkingShown(page), "set once, in a line already on the page").toEqual(["later"]);
    expect(loads, "one page load").toEqual([`${APP}${path}`]);
    // Past the check's cap, which the answer called off.
    await passTime(page, 2 * CHECK_WAIT_MS);
    await expectLanding(page, member, "Member");
  });
}

test("if the session is gone when the landing checks /api/me, it shows the sign-in in its place", async ({ page }) => {
  const member = await newMember();
  await openSignIn(page);
  await signIn(page, member);
  await expectLanding(page, member, "Member");

  // The gate still lets the page in; its own check finds the session gone.
  await page.route(`${APP}/api/me`, (route) => route.fulfill({ status: 401, json: { error: "Sign in to continue.", code: "signed_out" } }));
  const loads = documentLoads(page);
  await page.goto(`${APP}/`);
  await expect(page).toHaveURL(`${APP}/sign-in`);
  await expect(signInForm(page).getByLabel("Email")).toBeFocused();
  await expect(menu(page)).toHaveCount(0);
  await expect(page).toHaveTitle(SIGN_IN_TITLE);
  expect(loads, "one page load").toEqual([`${APP}/`]);
});

test("signed out, / goes to /sign-in, and a sign-in the browser kept keeps its form when shown again", async ({ page }) => {
  await page.goto(`${APP}/`);
  await expect(page).toHaveURL(`${APP}/sign-in`);
  await expect(signInForm(page).getByLabel("Email")).toBeFocused();
  await markDocument(page);
  await showAgain(page);
  await expect(page).toHaveURL(`${APP}/sign-in`);
  await expect(signInForm(page)).not.toHaveAttribute("inert");
  await expect(signInForm(page).getByLabel("Email")).toBeVisible();
  expect(await sameDocument(page), "the same page").toBe(true);
});

test("signed out at /sign-in, the form shows once /api/me answers, with the header in place; meanwhile screen readers hear that it checks", async ({
  page,
}) => {
  const me = await hold(page, `${APP}/api/me`);
  await page.goto(`${APP}/sign-in`);
  await expect(signInForm(page)).toHaveAttribute("inert", "");
  await expect(menu(page)).toHaveCount(0);
  await expect.poll(() => readableText(page), { message: "the hold's status, outside the inert form" }).toContain(CHECKING);
  const headerBox = await siteLink(page).boundingBox();
  await expect(signInForm(page), "still held").toHaveAttribute("inert", "");
  me.release();
  await expect(signInForm(page)).not.toHaveAttribute("inert");
  await expect(signInForm(page).getByLabel("Email")).toBeFocused();
  await expect(menu(page)).toHaveCount(0);
  expect(await siteLink(page).boundingBox(), "the site's name where the hold had it").toEqual(headerBox);
  expect(await readableText(page)).not.toContain(CHECKING);
  await expect(page).toHaveURL(`${APP}/sign-in`);
  await expect(page).toHaveTitle(SIGN_IN_TITLE);
});

test("if /api/me doesn't answer in time, /sign-in shows its form at the cap, not before, and a later answer with an account still goes on to the landing", async ({
  page,
}) => {
  const member = await newMember();
  await openSignIn(page);
  await signIn(page, member);
  await expectLanding(page, member, "Member");

  const me = await hold(page, `${APP}/api/me`);
  await recordLive(page);
  const loads = documentLoads(page);
  await page.goto(`${APP}/sign-in`);
  await expect(signInForm(page)).toHaveAttribute("inert", "");
  const email = signInForm(page).getByLabel("Email");
  await expect(email).toBeFocused({ timeout: 3 * CHECK_WAIT_MS });
  expect(await email.evaluate((field) => field.closest("[inert]") === null), "the form takes input").toBe(true);
  expect(await liveAt(page), "ms from the page's start to the live form").toBeGreaterThanOrEqual(CHECK_WAIT_MS);
  expect(me.asked(), "/api/me asked").toBe(true);
  await expect(menu(page)).toHaveCount(0);
  await expect(page).toHaveURL(`${APP}/sign-in`);
  await expect(page).toHaveTitle(SIGN_IN_TITLE);

  me.release();
  await expectLanding(page, member, "Member");
  expect(loads, "one page load").toEqual([`${APP}/sign-in`]);
});

test("an invite link opened while /sign-in's check runs shows its registration, and its Sign in shows the form", async ({ page }) => {
  await page.clock.install();
  const invite = await newInvite();
  const password = "a long passphrase for the app host";
  const me = await hold(page, `${APP}/api/me`);
  await page.goto(`${APP}/sign-in`);
  await expect(signInForm(page)).toHaveAttribute("inert", "");
  await page.evaluate((token) => {
    window.location.hash = `invite=${token}`;
  }, invite.token);
  const panel = registration(page);
  await expect(panel.getByLabel("Email")).toHaveValue(invite.email);
  await expect(page).toHaveURL(`${APP}/sign-in`);
  // Past the cap of the check the registration ended.
  await passTime(page, 2 * CHECK_WAIT_MS);
  await expect(page).toHaveTitle(REGISTER_TITLE);
  await expect(panel.getByLabel("Email")).toHaveValue(invite.email);
  await expect(page).toHaveURL(`${APP}/sign-in`);
  me.release();

  const key = await register(page, invite, password);
  await panel.getByRole("button", { name: "Sign in" }).click();
  await expect(signInForm(page)).not.toHaveAttribute("inert");
  await expect(signInForm(page).getByLabel("Email")).toHaveValue(invite.email);
  // totpCode reads a setup key too.
  await signIn(page, { email: invite.email, password, totpURI: key });
  await expectLanding(page, invite, "Member");
});

test("Back and Forward keep the landing at /, past the entry an invite link added in place, and signed out, / is /sign-in", async ({
  page,
}) => {
  await page.clock.install();
  const invite = await newInvite();
  const password = "a long passphrase for the app host";
  await openSignIn(page);
  await markDocument(page);
  // An invite link opened over the page adds an entry, which keeps /sign-in's path.
  await page.evaluate((token) => {
    window.location.hash = `invite=${token}`;
  }, invite.token);
  await expect(page).toHaveURL(`${APP}/sign-in`);
  const key = await register(page, invite, password);
  await registration(page).getByRole("button", { name: "Sign in" }).click();
  await signIn(page, { email: invite.email, password, totpURI: key });
  await expectLanding(page, invite, "Member");

  await page.goBack();
  await expectLanding(page, invite, "Member");
  await page.goForward();
  await expectLanding(page, invite, "Member");
  await page.goBack();
  await expectLanding(page, invite, "Member");

  await accountPanel(page).getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(`${APP}/sign-in`);
  // The entry the landing left ahead is "/", which signed out is the sign-in's.
  await page.goForward();
  await expect(page).toHaveURL(`${APP}/sign-in`);
  await expect(signInForm(page).getByLabel("Email")).toBeVisible();
  await passTime(page, 2 * CHECK_WAIT_MS);
  await expect(page).toHaveURL(`${APP}/sign-in`);
  expect(await sameDocument(page), "the same page").toBe(true);
});

test("a landing the browser kept checks /api/me again when shown: still signed in, it stays at /; signed out meanwhile, it shows the form, hiding the account while it checks", async ({
  page,
}) => {
  await page.clock.install();
  const member = await newMember();
  await openSignIn(page);
  await signIn(page, member);
  await expectLanding(page, member, "Member");
  await markDocument(page);
  const checked = page.waitForResponse(`${APP}/api/me`);
  await showAgain(page);
  expect((await checked).status(), "/api/me checked again").toBe(200);
  await expectLanding(page, member, "Member");
  await passTime(page, 2 * CHECK_WAIT_MS);
  await expectLanding(page, member, "Member");

  // As another tab's Sign out would.
  const signOut = { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" };
  expect(await page.evaluate(async (init) => (await fetch("/api/auth/sign-out", init)).status, signOut)).toBe(200);
  const me = await hold(page, `${APP}/api/me`);
  await showAgain(page);
  await expect(page.getByText(member.email, { exact: true })).toHaveCount(0);
  await expect(menu(page)).toHaveCount(0);
  await expect(page).toHaveURL(`${APP}/`);
  me.release();
  await expect(page).toHaveURL(`${APP}/sign-in`);
  await expect(signInForm(page).getByLabel("Email")).toBeFocused();
  await expect(page).toHaveTitle(SIGN_IN_TITLE);
  expect(await sameDocument(page), "the same page").toBe(true);
});

test("under forced colors, the landing's menu link, site name and Sign out keep a keyboard focus outline", async ({ page }) => {
  const member = await newMember();
  await openSignIn(page);
  await signIn(page, member);
  await expectLanding(page, member, "Member");
  await page.emulateMedia({ forcedColors: "active" });
  await expectOutlineOnFocus(page, menu(page).getByRole("link", { name: "Private page" }));
  await expectOutlineOnFocus(page, siteLink(page));
  await expectOutlineOnFocus(page, accountPanel(page).getByRole("button", { name: "Sign out" }));
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("the landing's menu link is a 44px+ target, its links and Sign out keep their keyboard focus outlines on the screen under forced colors, and a tap on the menu opens the private page", async ({
    page,
  }) => {
    const member = await newMember();
    await openSignIn(page);
    await signIn(page, member);
    await expectLanding(page, member, "Member");

    const link = menu(page).getByRole("link", { name: "Private page" });
    expect((await link.boundingBox())?.height ?? 0, "a 44px+ target").toBeGreaterThanOrEqual(44);

    await page.emulateMedia({ forcedColors: "active" });
    const controls = page.getByRole("banner").getByRole("link").or(accountPanel(page).getByRole("button"));
    // The site's name, the member's menu, and Sign out.
    await expect(controls).toHaveCount(2 + menuFor("member", APP_PAGES).length);
    expect(await outlinesOffScreen(page, controls), "focus outlines missing or off the screen").toEqual([]);
    await page.emulateMedia({ forcedColors: null });

    await link.tap();
    await expectPrivatePage(page, member, "Member");
  });
});
