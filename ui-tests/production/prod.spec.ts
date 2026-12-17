import { expect, test } from "@playwright/test";
import { SIGN_IN_PATH } from "../../server/registrationContract";
import { SITE_NAME } from "../../server/site";
import { ROUTE_TITLES } from "../../src/router";
import { MESSAGES } from "../../src/ui/signIn/signIn";
import { DEPLOYED_CSP, DEPLOYED_HEADERS, watchPage } from "./deployed";

/**
 * Production smoke (the "prod" project): the built bundle under `vite preview`, which serves vercel.json's
 * site-wide headers and proxies /api to the real dev API. 127.0.0.1 is a "single" host (src/hosts.ts):
 * the public home at "/", and the sign-in in place at /sign-in.
 */

test("the preview proxy reaches the API's health endpoint", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: "ok" });
});

test("the built page has no inline script, style or event handler, so the CSP needs no 'unsafe-inline'", async ({ request }) => {
  expect(DEPLOYED_CSP).toBeTruthy();
  expect(DEPLOYED_CSP).not.toContain("unsafe-inline");
  const html = await (await request.get("/")).text();
  expect(html).toContain('<div id="root">');
  expect(html.match(/<script\b(?![^>]*\ssrc=)[^>]*>/gi), "inline scripts").toBeNull();
  expect(html.match(/<style\b/gi), "style elements").toBeNull();
  expect(html.match(/\sstyle=/gi), "style attributes").toBeNull();
  expect(html.match(/\son[a-z]+=/gi), "event handler attributes").toBeNull();
});

test.describe("in the browser", () => {
  let checkPage: Awaited<ReturnType<typeof watchPage>>;

  test.beforeEach(async ({ page }) => {
    checkPage = await watchPage(page);
  });

  test.afterEach(async () => {
    await checkPage();
  });

  test("the public home loads the vendor chunks and renders under the deployed headers", async ({ page }) => {
    const served = new Map<string, number>();
    page.on("response", (response) => served.set(new URL(response.url()).pathname, response.status()));

    const response = await page.goto("/");
    expect(Object.keys(DEPLOYED_HEADERS).length).toBeGreaterThan(1);
    for (const [name, value] of Object.entries(DEPLOYED_HEADERS)) {
      expect(response?.headers()[name], name).toBe(value);
    }
    await expect(page.getByRole("heading", { level: 1, name: SITE_NAME })).toBeVisible();
    await expect(page).toHaveTitle(ROUTE_TITLES.home);

    const modules = await page
      .locator('script[type="module"], link[rel="modulepreload"]')
      .evaluateAll((elements) =>
        elements.map(
          (element) => new URL((element as HTMLScriptElement).src || (element as HTMLLinkElement).href).pathname,
        ),
      );
    for (const chunk of ["react-vendor", "vendor"]) {
      const path = modules.find((module) => module.startsWith(`/assets/${chunk}-`));
      expect(path, chunk).toBeDefined();
      expect(served.get(path as string), chunk).toBe(200);
    }
  });

  test("the public home's Sign in link opens the sign-in in place", async ({ page }) => {
    await page.goto("/");
    const link = page.getByRole("link", { name: "Sign in", exact: true });
    await expect(link).toHaveAttribute("href", SIGN_IN_PATH);
    await link.click();
    await expect(page).toHaveURL(SIGN_IN_PATH);
    await expect(page.getByRole("region", { name: "Sign in" }).getByLabel("Email")).toBeFocused();
  });

  test("any other path is the public home, at /", async ({ page }) => {
    await page.goto("/some/deep/link/");
    await expect(page.getByRole("heading", { level: 1, name: SITE_NAME })).toBeVisible();
    await expect(page).toHaveURL("/");
  });

  test("the private page isn't in the site's build: /private is the public home", async ({ page }) => {
    const loaded: string[] = [];
    page.on("request", (request) => {
      if (request.resourceType() !== "document") {
        loaded.push(new URL(request.url()).pathname);
      }
    });
    await page.goto("/private");
    await expect(page.getByRole("heading", { level: 1, name: SITE_NAME })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Private page" })).toHaveCount(0);
    await expect(page).toHaveURL("/");
    expect(loaded.length, "files the page loaded").toBeGreaterThan(0);
    expect(loaded.filter((path) => /private/i.test(path)), "private files the page loaded").toEqual([]);
  });

  test("/sign-in opens the sign-in in place under the deployed CSP", async ({ page }) => {
    const response = await page.goto(SIGN_IN_PATH);
    expect(response?.headers()["content-security-policy"]).toBe(DEPLOYED_CSP);
    await expect(page.getByRole("region", { name: "Sign in" }).getByLabel("Email")).toBeFocused();
    await expect(page).toHaveTitle(ROUTE_TITLES.signIn);
    await expect(page).toHaveURL(SIGN_IN_PATH);
  });

  test("the sign-in's POST reaches the real API through the preview proxy, and the form shows the refusal", async ({
    page,
  }) => {
    await page.goto(SIGN_IN_PATH);
    const form = page.getByRole("region", { name: "Sign in" });
    await form.getByLabel("Email").fill("member@example.com");
    await form.getByLabel("Password", { exact: true }).fill("correct horse battery 42");
    const reply = page.waitForResponse("**/api/auth/sign-in/email");
    await form.getByRole("button", { name: "Sign in" }).click();

    // The dev API has no sign-in settings here (as in CI), so it refuses: with its own JSON and no-store, not the preview's.
    const response = await reply;
    expect(response.ok()).toBe(false);
    expect(response.headers()["content-type"]).toContain("application/json");
    expect(response.headers()["cache-control"]).toBe("no-store");
    await expect(form.getByRole("alert")).toHaveText(MESSAGES.UNAVAILABLE);
    await expect(page).toHaveURL(SIGN_IN_PATH);
  });
});
