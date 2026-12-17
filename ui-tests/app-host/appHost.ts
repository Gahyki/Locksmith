import { expect, type Page } from "@playwright/test";
import { APP_PAGES, menuFor } from "../../server/appPages";
import { SITE_NAME } from "../../server/site";
import { MESSAGES } from "../../src/ui/signIn/signIn";
import { totpCode } from "../../tests/helpers/totp";
import { test as base } from "../fixtures";
import { type Account, APP, type Invite, SITE } from "./accounts";

let clients = 0;

/**
 * The UI fixtures, with each test its own client address: every request reaches the API through
 * one proxy, and Better Auth's per-IP limits would otherwise share one bucket across tests.
 */
export const test = base.extend<{ clientAddress: string }>({
  clientAddress: [
    async ({ page }, use, testInfo) => {
      clients += 1;
      const address = `10.${testInfo.workerIndex % 256}.${clients % 256}.1`;
      await page.setExtraHTTPHeaders({ "x-forwarded-for": address });
      await use(address);
    },
    { auto: true },
  ],
});

/** The longest the app host holds the form for /api/me (SignInDialog's CHECK_WAIT_MS). */
export const CHECK_WAIT_MS = 5_000;

export const SIGN_IN_TITLE = `Sign in — ${SITE_NAME}`;
export const REGISTER_TITLE = `Create account — ${SITE_NAME}`;

export const signInForm = (page: Page) => page.getByRole("region", { name: "Sign in" });
export const accountPanel = (page: Page) => page.getByRole("region", { name: "Account" });
export const registration = (page: Page) => page.getByRole("region", { name: "Create account" });
export const menu = (page: Page) => page.getByRole("navigation", { name: "Menu" });
/** The header's site name, which links to the public home. */
export const siteLink = (page: Page) => page.getByRole("banner").getByRole("link", { name: SITE_NAME, exact: true });

/** Opens the app host's /sign-in, signed out, and waits out the check at load until the form takes input. */
export async function openSignIn(page: Page) {
  const response = await page.goto(`${APP}/sign-in`);
  await expect(signInForm(page)).not.toHaveAttribute("inert");
  return response;
}

/** Password, then a TOTP code, on the app host's /sign-in. */
export async function signIn(page: Page, account: Account) {
  const form = signInForm(page);
  await form.getByLabel("Email").fill(account.email);
  await form.getByLabel("Password").fill(account.password);
  await form.getByRole("button", { name: "Sign in" }).click();
  await form.getByLabel("Code", { exact: true }).fill(totpCode(account.totpURI));
  await form.getByRole("button", { name: "Verify" }).click();
}

/** The landing at "/": the signed-in panel for `account`, the menu /api/me sent, and the site's name as title and home link. */
export async function expectLanding(page: Page, account: Pick<Account, "email">, role: "Owner" | "Member") {
  await expect(page).toHaveURL(`${APP}/`);
  const panel = accountPanel(page);
  await expect(panel.getByText("Signed in", { exact: true })).toBeVisible();
  await expect(panel.getByText(account.email, { exact: true })).toBeVisible();
  await expect(panel.getByText(role, { exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Sign out" })).toBeVisible();
  const menuLabels = menuFor(role === "Owner" ? "owner" : "member", APP_PAGES).map((item) => item.label);
  await expect(menu(page).getByRole("link")).toHaveText(menuLabels);
  await expect(siteLink(page)).toHaveAttribute("href", `${SITE}/`);
  await expect(signInForm(page)).toHaveCount(0);
  await expect(page).toHaveTitle(SITE_NAME);
}

/** The private page at /private, showing `account`. */
export async function expectPrivatePage(page: Page, account: Pick<Account, "email">, role: "Owner" | "Member") {
  await expect(page).toHaveURL(`${APP}/private`);
  await expect(page.getByRole("heading", { name: "Private page" })).toBeVisible();
  await expect(page.getByText(account.email, { exact: true })).toBeVisible();
  await expect(page.getByText(role, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

/** Marks this document, so a later check tells whether the page was loaded again. */
export const markDocument = (page: Page) => page.evaluate(() => Object.assign(window, { __sameDocument: true }));
export const sameDocument = (page: Page) =>
  page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument === true);

/** Every page the tab loads from now on. */
export function documentLoads(page: Page) {
  const loads: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "document" && request.frame() === page.mainFrame()) {
      loads.push(request.url());
    }
  });
  return loads;
}

/** Holds every request to `url` until `release()`; a request the page dropped meanwhile is let go. */
export async function hold(page: Page, url: string) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let asked = false;
  await page.route(url, async (route) => {
    asked = true;
    await held;
    await route.continue().catch(() => {});
  });
  return { asked: () => asked, release };
}

/**
 * Runs the page's timers `ms` ahead, at once: with the clock installed (page.clock.install()) before the page
 * loaded, any timer due within `ms` has fired when this returns, so whatever it would change shows now.
 */
export const passTime = (page: Page, ms: number) => page.clock.fastForward(ms);

/** Registers `invite` in its open "Create account" panel, up to the backup codes; returns the setup key. */
export async function register(page: Page, invite: Invite, password: string) {
  const panel = registration(page);
  await expect(panel.getByLabel("Email")).toHaveValue(invite.email);
  await panel.getByLabel("Password", { exact: true }).fill(password);
  await panel.getByLabel("Repeat password").fill(password);
  await panel.getByRole("button", { name: "Continue" }).click();
  const key = (await panel.getByText(/^(?:[A-Z2-7]{4} )+[A-Z2-7]{1,4}$/).textContent()) ?? "";
  await panel.getByLabel("Code", { exact: true }).fill(totpCode(key));
  await panel.getByRole("button", { name: "Create account" }).click();
  await expect(panel.getByRole("list", { name: "Backup codes" }).getByRole("listitem")).toHaveCount(10);
  return key;
}

/** What the app host's hold tells screen readers. */
export const CHECKING = MESSAGES.CHECKING;

/** The text a screen reader can reach: Chromium's accessibility tree, which leaves out what is inert or hidden. */
export async function readableText(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const { nodes } = await cdp.send("Accessibility.getFullAXTree");
  await cdp.detach();
  return nodes.filter((node) => !node.ignored && node.role?.value === "StaticText").map((node) => node.name?.value);
}

/**
 * From the next page load on, notes each time CHECKING shows: "later" when set in a status line already
 * on the page, which screen readers read out; "with" when it came with its line. checkingShown() reads them.
 */
export const recordChecking = (page: Page) =>
  page.addInitScript((text) => {
    const shown: string[] = [];
    Object.assign(window, { __checking: shown });
    const status = '[role="status"]';
    const lines = (node: Node) =>
      node instanceof Element ? [node, ...node.querySelectorAll(status)].filter((line) => line.matches(status)) : [];
    new MutationObserver((records) => {
      for (const { type, target, addedNodes } of records) {
        const set =
          type === "characterData" ? target.textContent === text : [...addedNodes].some((node) => node instanceof Text && node.data === text);
        if (set) {
          shown.push("later");
        }
        for (const node of addedNodes) {
          if (lines(node).some((line) => line.textContent === text)) {
            shown.push("with");
          }
        }
      }
    }).observe(document, { childList: true, characterData: true, subtree: true });
  }, CHECKING);
export const checkingShown = (page: Page) => page.evaluate(() => (window as unknown as { __checking: string[] }).__checking);
