import { expect, type Locator, type Page } from "@playwright/test";
import { SIGN_IN_PATH } from "../../server/registrationContract";
import { test } from "../fixtures";
import { expectOutlineOnFocus, expectPasswordShown, expectTouchSized } from "../helpers";

const PASSWORD = "correct horse battery 42";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

/** The sign-in, with sign-in not set up. */
async function openSignIn(page: Page) {
  await page.route("**/api/me", (route) => route.fulfill({ status: 503, json: { error: "Sign-in is not configured." } }));
  await page.goto(SIGN_IN_PATH);
  const panel = page.getByRole("region", { name: "Sign in" });
  await expect(panel.getByLabel("Email")).toBeFocused();
  return panel;
}

/** The registration from an invite link, at its password step. */
async function openRegistration(page: Page) {
  await page.route("**/api/me", (route) => route.fulfill({ status: 401, json: { error: "Sign in to continue." } }));
  await page.route("**/api/auth/register/check", (route) => route.fulfill({ json: { email: "member@example.com" } }));
  await page.goto(`${SIGN_IN_PATH}#invite=aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dE`);
  const panel = page.getByRole("region", { name: "Create account" });
  await expect(panel.getByLabel("Password", { exact: true })).toBeFocused();
  return panel;
}

/** Asserts the show button of the field labelled `label` sits at the field's right end, leaving its border clear, and is a 44px+ target. */
async function expectInsideBorder(panel: Locator, label: string) {
  const field = panel.getByLabel(label, { exact: true });
  const show = panel.getByRole("button", { name: `Show ${label.toLowerCase()}`, exact: true });
  const border = await field.evaluate((input) => Number.parseFloat(getComputedStyle(input).borderTopWidth));
  expect(border, "the field has a border").toBeGreaterThan(0);
  const fieldBox = (await field.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
  const showBox = (await show.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
  expect(showBox.x, "at the right end").toBeGreaterThan(fieldBox.x + fieldBox.width / 2);
  // Inside the border, with half a pixel for rounding, so a backplate never hides it.
  expect(showBox.y, "below the top border").toBeGreaterThanOrEqual(fieldBox.y + border - 0.5);
  expect(showBox.y + showBox.height, "above the bottom border").toBeLessThanOrEqual(fieldBox.y + fieldBox.height - border + 0.5);
  expect(showBox.x + showBox.width, "left of the right border").toBeLessThanOrEqual(fieldBox.x + fieldBox.width - border + 0.5);
  expect(showBox.width, "44px+ wide").toBeGreaterThanOrEqual(44);
  expect(showBox.height, "44px+ tall").toBeGreaterThanOrEqual(44);
  const room = await field.evaluate((input) => Number.parseFloat(getComputedStyle(input).paddingRight));
  expect(room, "the typed text stops short of it").toBeGreaterThanOrEqual(showBox.width);
}

/**
 * Asserts the show button of the field labelled `label` is a 44px+ target over the field's right
 * end, with the typed text kept clear of it, and that a tap shows the password and another hides
 * it, keeping the text and the focus on the button.
 */
async function expectTapToShow(panel: Locator, label: string) {
  const field = panel.getByLabel(label, { exact: true });
  const show = panel.getByRole("button", { name: `Show ${label.toLowerCase()}`, exact: true });
  await expectInsideBorder(panel, label);

  await field.fill(PASSWORD);
  await show.tap();
  await expectPasswordShown(panel, label, true);
  await expect(show).toBeFocused();
  await expect(field).toHaveValue(PASSWORD);
  await show.tap();
  await expectPasswordShown(panel, label, false);
  await expect(show).toBeFocused();
  await expect(field).toHaveValue(PASSWORD);
}

test("on a phone, the sign-in's Show password is a 44px+ target in its field, and a tap shows and hides the password", async ({
  page,
}) => {
  const panel = await openSignIn(page);
  await expectTouchSized(panel);
  await expectTapToShow(panel, "Password");
});

test("on a phone, the registration's two show buttons are 44px+ targets in their fields, and each tap shows or hides only its own field", async ({
  page,
}) => {
  const panel = await openRegistration(page);
  await expectTouchSized(panel);
  await expectTapToShow(panel, "Password");
  await panel.getByRole("button", { name: "Show password", exact: true }).tap();
  await expectTapToShow(panel, "Repeat password");
  await expectPasswordShown(panel, "Password", true);
});

test("on a phone under forced colors, the show buttons sit inside their fields' borders, still 44px+, and draw their focus outline inside", async ({
  page,
}) => {
  // Dark, where ButtonFace matches Canvas and a backplate over the border would hide it.
  await page.emulateMedia({ forcedColors: "active", colorScheme: "dark" });
  const panel = await openRegistration(page);
  for (const label of ["Password", "Repeat password"]) {
    await expectInsideBorder(panel, label);
    const show = panel.getByRole("button", { name: `Show ${label.toLowerCase()}`, exact: true });
    await expectOutlineOnFocus(page, show);
    const offset = await show.evaluate((button) => Number.parseFloat(getComputedStyle(button).outlineOffset));
    expect(offset, "the outline sits inside the button").toBeLessThan(0);
  }
});
