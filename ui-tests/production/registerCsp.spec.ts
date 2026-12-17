import { expect, test } from "@playwright/test";
import { SIGN_IN_PATH, TOTP_ISSUER } from "../../server/registrationContract";
import { REGISTER_TITLE } from "../../src/router";
import { qrDrawing } from "../../src/ui/signIn/qrPath";
import { lightOf, readQrShot } from "../helpers";
import { DEPLOYED_CSP, watchPage } from "./deployed";

/** The registration's QR in the built bundle, under vercel.json's headers (the "prod" project); the API is stubbed. */

const TOKEN = "aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dE";
const EMAIL = "member@example.com";
const PASSWORD = "correct horse battery 42";
const TOTP_URI = `otpauth://totp/${TOTP_ISSUER}:member%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=${TOTP_ISSUER}&digits=6&period=30`;

test("the registration draws its QR under the deployed CSP, from the page alone, with no CSP errors", async ({ page }) => {
  const checkPage = await watchPage(page);
  const origins = new Set<string>();
  page.on("request", (request) => origins.add(new URL(request.url()).origin));
  await page.route("**/api/me", (route) => route.fulfill({ status: 401, json: { error: "Sign in to continue.", code: "signed_out" } }));
  await page.route("**/api/auth/register/check", (route) => route.fulfill({ json: { email: EMAIL } }));
  await page.route("**/api/auth/register/start", (route) => route.fulfill({ json: { totpURI: TOTP_URI } }));

  const response = await page.goto(`${SIGN_IN_PATH}#invite=${TOKEN}`);
  expect(DEPLOYED_CSP).toBeTruthy();
  expect(response?.headers()["content-security-policy"]).toBe(DEPLOYED_CSP);
  const panel = page.getByRole("region", { name: "Create account" });
  await expect(panel.getByLabel("Password", { exact: true })).toBeFocused();
  await expect(page).toHaveURL(SIGN_IN_PATH);
  await expect(page).toHaveTitle(REGISTER_TITLE);
  await panel.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await panel.getByLabel("Repeat password").fill(PASSWORD);
  await panel.getByRole("button", { name: "Continue" }).click();

  const qr = panel.getByRole("img", { name: "QR code for your authenticator app" });
  await expect(qr).toBeVisible();
  expect(await qr.locator("path").getAttribute("d")).toBe(qrDrawing(TOTP_URI).path);
  const shot = await qr.screenshot();
  const box = await qr.boundingBox();
  const { lit } = await lightOf(page, shot, 128);
  const pixels = (box?.width ?? 0) * (box?.height ?? 0);
  // Drawn black on white: light border and light modules, about half the code dark.
  expect(lit / pixels, "share of light pixels").toBeGreaterThan(0.45);
  expect(lit / pixels, "share of light pixels").toBeLessThan(0.85);
  expect(await readQrShot(page, shot), "a QR reader reads the setup URI off the screen").toBe(TOTP_URI);

  await checkPage();
  expect([...origins], "requests stay on the page's origin").toEqual([new URL(page.url()).origin]);
});
