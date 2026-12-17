import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { SITE_NAME } from "../../server/site";
import { API_PORT, APP, APP_BUILD_DIR, newInvite, PREVIEW_PORT, SITE } from "./accounts";
import { registration, signInForm, siteLink, test } from "./appHost";

test("the public home links to the app host's sign-in, whose form takes focus, and its name links back home", async ({ page }) => {
  await page.goto(`${SITE}/`);
  await expect(page).toHaveTitle(SITE_NAME);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(SITE_NAME);
  const link = page.getByRole("link", { name: "Sign in" });
  await expect(link).toHaveAttribute("href", `${APP}/sign-in`);
  // The public host has no sign-in of its own.
  await expect(signInForm(page)).toHaveCount(0);
  const entries = await page.evaluate(() => history.length);

  await link.click();
  await expect(page).toHaveURL(`${APP}/sign-in`);
  await expect(signInForm(page).getByLabel("Email")).toBeFocused();
  await expect(page).toHaveTitle(`Sign in — ${SITE_NAME}`);
  expect(await page.evaluate(() => history.length), "one new entry").toBe(entries + 1);

  await siteLink(page).click();
  await expect(page).toHaveURL(`${SITE}/`);
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
  expect(await page.evaluate(() => history.length), "one more entry").toBe(entries + 2);
  await page.goBack();
  await expect(page).toHaveURL(`${APP}/sign-in`);
  await expect(signInForm(page).getByLabel("Email")).toBeVisible();
});

test("any other path on the public host shows the public home at /", async ({ page }) => {
  for (const path of ["/nope", "/private", "/index.html", "/sign-in/extra"]) {
    await page.goto(`${SITE}${path}`);
    await expect(page, path).toHaveURL(`${SITE}/`);
    await expect(page.getByRole("link", { name: "Sign in" }), path).toHaveAttribute("href", `${APP}/sign-in`);
  }
});

test("an invite link to the site's /sign-in opens the registration on the app host, and the invite leaves the address bar", async ({
  page,
}) => {
  const invite = await newInvite();
  const response = page.waitForResponse(`${SITE}/sign-in`);
  await page.goto(`${SITE}/sign-in#invite=${invite.token}`);
  // The preview's 307, as vercel.json's: its Location has no fragment, which the browser keeps.
  expect((await response).status()).toBe(307);
  await expect(page).toHaveURL(`${APP}/sign-in`);
  await expect(registration(page).getByLabel("Email")).toHaveValue(invite.email);
  await expect(registration(page).getByLabel("Password", { exact: true })).toBeFocused();
  expect(new URL(page.url()).hash).toBe("");
});

test("served the page at the site's /sign-in, the client sends it to the app host's, keeping an invite link's fragment", async ({
  page,
}) => {
  const invite = await newInvite();
  // As if vercel.json's redirect hadn't run: the site's page, at its /sign-in.
  const sitePage = fileURLToPath(new URL(`../../${APP_BUILD_DIR}/index.html`, import.meta.url));
  await page.route(`${SITE}/sign-in`, (route) => route.fulfill({ path: sitePage }));
  const loads: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest()) {
      loads.push(request.url());
    }
  });
  await page.goto(`${SITE}/sign-in#invite=${invite.token}`);
  await expect(page).toHaveURL(`${APP}/sign-in`);
  await expect(registration(page).getByLabel("Email")).toHaveValue(invite.email);
  expect(new URL(page.url()).hash).toBe("");
  expect(loads, "the site's page, then the app host's").toEqual([`${SITE}/sign-in`, `${APP}/sign-in`]);
});

test("as in vercel.json, the site's /sign-in is the app host's, the app host's other paths go to its gate, and the site has no sign-in API", async ({
  request,
}) => {
  // Node may not resolve *.localhost, so these go to the preview's address with the host named.
  const at = (host: string, path: string, method = "GET") =>
    request.fetch(`http://127.0.0.1:${PREVIEW_PORT}${path}`, { method, headers: { host: new URL(host).host }, maxRedirects: 0 });
  const siteSignIn = await at(SITE, "/sign-in");
  expect(siteSignIn.status()).toBe(307);
  expect(siteSignIn.headers().location).toBe(`${APP}/sign-in`);

  const appSignIn = await at(APP, "/sign-in");
  expect(appSignIn.status()).toBe(200);
  expect(appSignIn.headers()["content-type"]).toMatch(/^text\/html/);
  for (const path of ["/", "/nope"]) {
    const response = await at(APP, path);
    expect(response.status(), path).toBe(302);
    expect(response.headers().location, path).toBe("/sign-in");
  }
  // The gate refuses a /sign-in that reaches it, rather than send it to itself.
  const misrouted = await request.get(`http://127.0.0.1:${API_PORT}/sign-in`, { maxRedirects: 0 });
  expect(misrouted.status()).toBe(404);

  expect((await at(APP, "/api/auth/get-session")).status()).toBe(200);
  expect((await at(APP, "/api/me")).status()).toBe(401);
  expect((await at(APP, "/api/health")).status()).toBe(200);
  expect((await at(SITE, "/api/auth/get-session")).status()).toBe(404);
  expect((await at(SITE, "/api/auth/sign-in/email", "POST")).status()).toBe(404);
  expect((await at(SITE, "/api/me")).status()).toBe(404);
  expect((await at(SITE, "/api/health")).status()).toBe(200);
});
