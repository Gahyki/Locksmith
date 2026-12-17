import { expect, type Locator, type Page } from "@playwright/test";
import { SIGN_IN_PATH } from "../../server/registrationContract";
import { SITE_NAME } from "../../server/site";
import { MESSAGES } from "../../src/ui/signIn/signIn";
import { test } from "../fixtures";
import {
  bottomOf,
  expectNormalLetterSpacing,
  expectOutlineOnFocus,
  expectPasswordShown,
  expectSeen,
  expectTouchSized,
  fillHints,
  outlinesOffScreen,
  PASSWORD_STEP_HINTS,
  selection,
  systemColor,
} from "../helpers";

const UNAVAILABLE = MESSAGES.UNAVAILABLE;
const EMAIL = "owner@example.com";
// The typed-fit checks type a 19-character address.
const LONGER_EMAIL = "abcdefghi@gmail.com";
const PASSWORD = "correct horse 42";
const SIGN_IN_TITLE = `Sign in — ${SITE_NAME}`;

// The server before sign-in is set up: every sign-in call fails.
test.beforeEach(async ({ page }) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ status: 503, json: { error: "Sign-in is not configured.", code: "not_configured" } }),
  );
  await page.route("**/api/auth/**", (route) =>
    route.fulfill({ status: 503, json: { error: "Sign-in is not configured." } }),
  );
});

/** The sign-in: a region named by its heading. */
const panelOf = (page: Page) => page.getByRole("region", { name: "Sign in" });

/** The site's name in the bar over the sign-in: a link to the public home, and the one control outside the panel. */
const siteLink = (page: Page) => page.getByRole("banner").getByRole("link", { name: SITE_NAME, exact: true });

/** Opens the sign-in as a visitor does: the public home's Sign in link, clicked, or tapped with `tap`. */
async function openSignIn(page: Page, { tap = false } = {}) {
  await page.goto("/");
  await expect(page).toHaveTitle(SITE_NAME);
  const link = page.getByRole("link", { name: "Sign in", exact: true });
  await (tap ? link.tap() : link.click());
  const panel = panelOf(page);
  await expect(panel.getByLabel("Email")).toBeFocused();
  await expect(page).toHaveURL(SIGN_IN_PATH);
  await expect(page).toHaveTitle(SIGN_IN_TITLE);
  await expectSeen(panel.getByRole("button", { name: "Sign in" }));
  return panel;
}

async function fillCredentials(panel: Locator, email = EMAIL) {
  await panel.getByLabel("Email").fill(email);
  await panel.getByLabel("Password").fill(PASSWORD);
}

/** Tabs from Email through the rest of the form, asserting each control is wholly in view as it takes focus. */
async function expectTabbedInView(page: Page, panel: Locator) {
  for (const control of [
    panel.getByLabel("Password"),
    panel.getByRole("button", { name: "Show password" }),
    panel.getByRole("button", { name: "Sign in" }),
  ]) {
    await page.keyboard.press("Tab");
    await expect(control).toBeFocused();
    await expect(control, "the focused control is in view").toBeInViewport({ ratio: 1 });
  }
}

/** The parts whose content scrolls sideways: a field by its name, anything else by its markup. */
async function overflowing(panel: Locator) {
  return panel
    .locator("label, input, button")
    .evaluateAll((elements) =>
      elements
        .filter((element) => element.scrollWidth > element.clientWidth)
        .map((element) => element.getAttribute("name") ?? element.outerHTML),
    );
}

/** Asserts each part lies inside the screen's width. */
async function expectInsideWidth(page: Page, parts: Locator) {
  const { width } = page.viewportSize() ?? { width: 0 };
  const boxes = await parts.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().toJSON()));
  expect(boxes.length, "parts").toBeGreaterThan(0);
  for (const box of boxes as DOMRect[]) {
    expect(box.left, "right of the left edge").toBeGreaterThanOrEqual(0);
    expect(box.right, "left of the right edge").toBeLessThanOrEqual(width);
  }
}

test("password managers may fill and save the email and the password", async ({ page }) => {
  const panel = await openSignIn(page);
  expect(await fillHints(panel)).toEqual(PASSWORD_STEP_HINTS);
});

test("the email field turns off autocorrect, autocapitalize, and spellcheck, and both fields are required", async ({
  page,
}) => {
  const panel = await openSignIn(page);
  const email = panel.getByLabel("Email");
  for (const [name, value] of [
    ["autocorrect", "off"],
    ["autocapitalize", "none"],
    ["spellcheck", "false"],
  ]) {
    await expect(email, name).toHaveAttribute(name, value);
  }
  for (const field of [email, panel.getByLabel("Password")]) {
    await expect(field).toHaveAttribute("required");
  }
});

test("the panel is a region named by its Sign in heading, and its button says Sign in", async ({ page }) => {
  const panel = await openSignIn(page);
  await expect(panel).toHaveAccessibleName("Sign in");
  await expect(panel.getByRole("heading")).toHaveCount(1);
  await expect(panel.getByRole("heading", { level: 1 })).toHaveText("Sign in");
  await expect(panel.getByRole("button", { name: "Sign in" })).toHaveText("Sign in");
});

test("the form says method=post, so a native submit keeps the password out of the URL", async ({ page }) => {
  const panel = await openSignIn(page);
  await expect(panel.locator("form")).toHaveAttribute("method", "post");
});

test("typed text in the fields has normal letter-spacing", async ({ page }) => {
  await expectNormalLetterSpacing(await openSignIn(page));
});

test("a failing reply says sign-in is unavailable, keeps what was typed, and leaves focus where it was", async ({
  page,
}) => {
  const panel = await openSignIn(page);
  const requests: string[] = [];
  page.on("request", (request) => requests.push(`${request.method()} ${new URL(request.url()).pathname}`));
  await fillCredentials(panel);
  const email = panel.getByLabel("Email");
  const password = panel.getByLabel("Password");
  const submit = panel.getByRole("button", { name: "Sign in" });
  await submit.click();

  await expect(panel.getByRole("alert")).toHaveText(UNAVAILABLE);
  await expectSeen(panel.getByRole("alert"));
  await expect(panel.getByRole("status")).toHaveText("");
  await expect(email).toHaveValue(EMAIL);
  await expect(password).toHaveValue(PASSWORD);
  expect(await password.evaluate((input) => input.outerHTML), "the password stays out of the markup").not.toContain(
    PASSWORD,
  );
  await expect(password).not.toHaveAttribute("aria-invalid", "true");
  await expect(submit).toBeEnabled();
  await expect(submit).toBeFocused();
  for (const control of [email, password, submit]) {
    await expect(control).toHaveAccessibleDescription(UNAVAILABLE);
  }

  await panel.getByRole("alert").evaluate((alert) => alert.setAttribute("data-old", ""));
  await password.press("Enter");
  await expect(panel.locator("[role=alert]:not([data-old])"), "a new reply").toHaveText(UNAVAILABLE);
  await expect(password).toBeFocused();
  await expect(submit).toBeEnabled();
  await expect(page).toHaveURL(SIGN_IN_PATH);
  expect(requests).toEqual(["POST /api/auth/sign-in/email", "POST /api/auth/sign-in/email"]);
});

test("Back goes to the public home and Forward to the sign-in again, focused on Email, and the title follows", async ({
  page,
}) => {
  const panel = await openSignIn(page);
  await page.goBack();
  await expect(page).toHaveURL("/");
  await expect(panel).toHaveCount(0);
  await expect(page).toHaveTitle(SITE_NAME);

  await page.goForward();
  await expect(page).toHaveURL(SIGN_IN_PATH);
  await expect(panel.getByLabel("Email")).toBeFocused();
  await expect(page).toHaveTitle(SIGN_IN_TITLE);
});

test("an aria-disabled (busy) button looks different from an enabled one, and under forced colors turns GrayText at full strength", async ({
  page,
}) => {
  const panel = await openSignIn(page);
  const submit = panel.getByRole("button", { name: "Sign in" });
  const look = () =>
    submit.evaluate((button) => {
      const style = getComputedStyle(button);
      return [style.opacity, style.color, style.backgroundColor, style.borderTopColor].join(" ");
    });
  const enabled = await look();
  await submit.evaluate((button) => button.setAttribute("aria-disabled", "true"));
  // Design pin: change with the design. Outside forced colors, the busy look only has to differ.
  await expect.poll(look, "busy looks different").not.toBe(enabled);
  await page.emulateMedia({ forcedColors: "active" });
  await expect(submit).toHaveCSS("opacity", "1");
  const gray = await systemColor(page, "GrayText");
  await expect(submit).toHaveCSS("color", gray);
  await expect(submit).toHaveCSS("border-top-color", gray);
  await submit.evaluate((button) => button.setAttribute("aria-disabled", "false"));
  await expect(submit).not.toHaveCSS("color", gray);
  await expect(submit).not.toHaveCSS("border-top-color", gray);
});

test("fields, buttons and the site's name keep a focus outline under forced colors", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  const panel = await openSignIn(page);
  await expect(panel.getByLabel("Email")).toHaveCSS("outline-style", "solid");
  await expectOutlineOnFocus(page, panel.getByLabel("Password"));
  await expectOutlineOnFocus(page, panel.getByRole("button", { name: "Show password" }));
  await expectOutlineOnFocus(page, panel.getByRole("button", { name: "Sign in" }));
  await expectOutlineOnFocus(page, siteLink(page));
});

test("Show password is a plain button over the end of the Password field, clear of its typed text: a click, Enter or Space shows or hides the password, focus stays on it, and nothing is sent", async ({
  page,
}) => {
  const panel = await openSignIn(page);
  const sent: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/auth")) {
      sent.push(request.url());
    }
  });
  await fillCredentials(panel);
  const password = panel.getByLabel("Password");
  const show = panel.getByRole("button", { name: "Show password" });
  await expect(show).toHaveAttribute("type", "button");
  await expect(show).toHaveAttribute("aria-controls", (await password.getAttribute("id")) ?? "");
  await expect(show.locator("svg")).toBeVisible();
  const [field, button] = [await password.boundingBox(), await show.boundingBox()];
  expect(button?.x ?? 0, "over the field's right end").toBeGreaterThan((field?.x ?? 0) + (field?.width ?? 0) / 2);
  const border = await password.evaluate((input) => Number.parseFloat(getComputedStyle(input).borderRightWidth));
  expect((button?.x ?? 0) + (button?.width ?? 0), "inside its border").toBeLessThanOrEqual((field?.x ?? 0) + (field?.width ?? 0) - border + 0.5);
  const room = await password.evaluate((input) => Number.parseFloat(getComputedStyle(input).paddingRight));
  expect(room, "the typed text stops short of it").toBeGreaterThanOrEqual(button?.width ?? Number.POSITIVE_INFINITY);
  await expectPasswordShown(panel, "Password", false);

  await show.click();
  await expectPasswordShown(panel, "Password", true);
  await expect(show).toBeFocused();
  await page.keyboard.press("Enter");
  await expectPasswordShown(panel, "Password", false);
  await expect(show).toBeFocused();
  await page.keyboard.press("Space");
  await expectPasswordShown(panel, "Password", true);
  await expect(show).toBeFocused();
  await expect(password).toHaveValue(PASSWORD);
  await expect(panel.getByRole("status")).toHaveText("");
  await expect(panel.getByRole("alert")).toHaveCount(0);
  expect(sent, "nothing sent").toEqual([]);
});

test("Tab goes Email, Password, Show password, Sign in, and Shift+Tab back; Show password draws an outline from the keyboard", async ({
  page,
}) => {
  const panel = await openSignIn(page);
  const show = panel.getByRole("button", { name: "Show password" });
  const order = [panel.getByLabel("Email"), panel.getByLabel("Password"), show, panel.getByRole("button", { name: "Sign in" })];
  await expect(show).toHaveCSS("outline-style", "none");
  for (const control of order.slice(1)) {
    await page.keyboard.press("Tab");
    await expect(control).toBeFocused();
  }
  for (const control of order.slice(0, -1).reverse()) {
    await page.keyboard.press("Shift+Tab");
    await expect(control).toBeFocused();
  }
  await panel.getByLabel("Password").press("Tab");
  await expect(show).toBeFocused();
  await expect(show).toHaveCSS("outline-style", "solid");
});

test("shown, the password keeps its value, caret, name and fill hints, turns off spellcheck, autocorrect and autocapitalize, stays out of the markup, and the eye is struck through", async ({
  page,
}) => {
  const panel = await openSignIn(page);
  const password = panel.getByLabel("Password");
  const show = panel.getByRole("button", { name: "Show password" });
  await password.fill(PASSWORD);
  await password.evaluate((input: HTMLInputElement) => input.setSelectionRange(3, 7));
  const strokes = show.locator("svg path");
  await expect(strokes, "an open eye").toHaveCount(1);

  await show.click();
  await expect(password).toHaveAttribute("type", "text");
  await expect(password).toHaveValue(PASSWORD);
  expect(await selection(password), "the caret").toEqual([3, 7]);
  const [form, email, field] = PASSWORD_STEP_HINTS;
  expect(await fillHints(panel)).toEqual([form, email, { ...field, type: "text" }]);
  for (const [name, value] of [
    ["spellcheck", "false"],
    ["autocorrect", "off"],
    ["autocapitalize", "none"],
  ]) {
    await expect(password, name).toHaveAttribute(name, value);
  }
  expect(await page.content(), "the password stays out of the markup").not.toContain(PASSWORD);
  await expect(strokes, "struck through").toHaveCount(2);

  await show.click();
  await expect(password).toHaveAttribute("type", "password");
  expect(await selection(password)).toEqual([3, 7]);
  expect(await fillHints(panel)).toEqual(PASSWORD_STEP_HINTS);
  await expect(strokes).toHaveCount(1);
  await show.click();
  await password.focus();
  await page.keyboard.type("X");
  await expect(password, "typing goes on at the caret").toHaveValue(`${PASSWORD.slice(0, 3)}X${PASSWORD.slice(7)}`);
});

test("a send hides the password again, from Sign in, Enter in a field or a script, before the request is made, and the reply's error still describes it", async ({
  page,
}) => {
  const panel = await openSignIn(page);
  const password = panel.getByLabel("Password");
  const sent: unknown[] = [];
  await page.route("**/api/auth/sign-in/email", async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ status: 503, json: { error: "Sign-in is not configured." } });
  });
  // The field's type as fetch is called for each sign-in.
  await page.evaluate(() => {
    const send = window.fetch;
    const types: unknown[] = [];
    Object.assign(window, { typesAtSend: types });
    window.fetch = (input, init) => {
      if (String(input).startsWith("/api/auth/sign-in/")) {
        types.push(document.querySelector<HTMLInputElement>("input[name=password]")?.type);
      }
      return send(input, init);
    };
  });
  await fillCredentials(panel);
  const show = panel.getByRole("button", { name: "Show password" });
  const newReply = () => panel.locator("[role=alert]:not([data-old])");
  await show.click();
  await panel.getByRole("button", { name: "Sign in" }).click();
  await expect(panel.getByRole("alert")).toHaveText(UNAVAILABLE);
  await expectPasswordShown(panel, "Password", false);
  await expect(password).toHaveAccessibleDescription(UNAVAILABLE);

  await show.click();
  await panel.getByRole("alert").evaluate((alert) => alert.setAttribute("data-old", ""));
  await password.press("Enter");
  await expect(newReply(), "a new reply").toHaveText(UNAVAILABLE);
  await expectPasswordShown(panel, "Password", false);
  await expect(password).toHaveValue(PASSWORD);
  await expect(password).toBeFocused();

  // From a script, as a password manager may send it, no microtasks run between the form's listeners.
  await show.click();
  await panel.getByRole("alert").evaluate((alert) => alert.setAttribute("data-old", ""));
  await password.evaluate((input: HTMLInputElement) => input.form?.requestSubmit());
  await expect(newReply(), "a new reply").toHaveText(UNAVAILABLE);
  await expectPasswordShown(panel, "Password", false);
  const credentials = { email: EMAIL, password: PASSWORD };
  expect(sent).toEqual([credentials, credentials, credentials]);
  expect(await page.evaluate(() => (window as unknown as { typesAtSend: unknown[] }).typesAtSend)).toEqual([
    "password",
    "password",
    "password",
  ]);
});

test("leaving takes the shown password off the page, and Back shows the sign-in with it hidden", async ({ page }) => {
  const panel = await openSignIn(page);
  await fillCredentials(panel);
  await panel.getByRole("button", { name: "Show password" }).click();
  await expectPasswordShown(panel, "Password", true);
  await siteLink(page).click();
  await expect(page).toHaveURL("/");
  await expect(panel).toHaveCount(0);

  await page.goBack();
  await expect(page).toHaveURL(SIGN_IN_PATH);
  await expect(panel.getByLabel("Email")).toBeFocused();
  await expectPasswordShown(panel, "Password", false);
});

test("the shown password is kept nowhere: storage, the URL and history don't change, the page going away hides it, and a reload starts hidden", async ({
  page,
}) => {
  const panel = await openSignIn(page);
  const kept = () =>
    page.evaluate(() =>
      JSON.stringify([location.href, history.length, history.state, { ...localStorage }, { ...sessionStorage }, document.cookie]),
    );
  await fillCredentials(panel);
  const before = await kept();
  const show = panel.getByRole("button", { name: "Show password" });
  await show.click();
  await expectPasswordShown(panel, "Password", true);
  expect(await kept()).toBe(before);

  // As when the browser leaves the page or puts it in its back/forward cache, before it saves the form:
  // hidden by the time the event returns, not in a later task that may never run.
  const typeAfterPagehide = await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    return document.querySelector<HTMLInputElement>("input[name=password]")?.type;
  });
  expect(typeAfterPagehide).toBe("password");
  await expectPasswordShown(panel, "Password", false);
  await show.click();
  await page.reload();
  await expect(panel.getByLabel("Email")).toBeFocused();
  await expectPasswordShown(panel, "Password", false);
  await expect(panel.getByLabel("Password")).toHaveValue("");
});

test("a shown password hides when the page is hidden, as when another tab or app comes to the front, and stays hidden back in view", async ({
  page,
}) => {
  const panel = await openSignIn(page);
  await fillCredentials(panel);
  await panel.getByRole("button", { name: "Show password" }).click();
  // The field's type as the page's visibility changes to `state`, read as the event returns.
  const typeOnChange = (state: DocumentVisibilityState) =>
    page.evaluate((state) => {
      Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
      return document.querySelector<HTMLInputElement>("input[name=password]")?.type;
    }, state);
  expect(await typeOnChange("visible"), "still in view").toBe("text");
  expect(await typeOnChange("hidden"), "hidden").toBe("password");
  expect(await typeOnChange("visible"), "back in view").toBe("password");
  await expectPasswordShown(panel, "Password", false);
});

test("under forced colors, Show password draws its focus outline inside the field and its eye on a backplate", async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: "active" });
  const panel = await openSignIn(page);
  const show = panel.getByRole("button", { name: "Show password" });
  await expectOutlineOnFocus(page, show);
  const offset = await show.evaluate((button) => Number.parseFloat(getComputedStyle(button).outlineOffset));
  expect(offset, "the outline sits inside the button").toBeLessThan(0);
  await expect(show).toHaveCSS("background-color", await systemColor(page, "ButtonFace"));
});

test("Edge's own show button is hidden, so the Password field has one", async ({ page }) => {
  const panel = await openSignIn(page);
  // Chromium drops ::-ms-reveal rules, so this reads the stylesheets' text, as CSS: without the Accept, Vite's dev server sends a module.
  const hidden = await panel.getByLabel("Password").evaluate(async (input) => {
    const links = [...document.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")];
    const css = [
      ...[...document.querySelectorAll("style")].map((style) => style.textContent ?? ""),
      ...(await Promise.all(links.map(async (link) => (await fetch(link.href, { headers: { Accept: "text/css" } })).text()))),
    ].join("\n");
    return [...input.classList].some((name) => {
      const at = css.indexOf(`.${CSS.escape(name)}::-ms-reveal`);
      return at >= 0 && /^[^{]*\{\s*display:\s*none/.test(css.slice(at));
    });
  });
  expect(hidden, "a rule hides its ::-ms-reveal").toBe(true);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("the sign-in has 16px fields and 44px+ targets, error line included, and typed text has normal letter-spacing", async ({
    page,
  }) => {
    const panel = await openSignIn(page, { tap: true });
    await expectNormalLetterSpacing(panel);
    const expectPhoneSized = async () => {
      await expectTouchSized(panel);
      await expect(panel.getByRole("button")).toHaveText(["Show password", "Sign in"]);
    };
    await expectPhoneSized();

    await fillCredentials(panel);
    await panel.getByRole("button", { name: "Sign in" }).tap();
    await expect(panel.getByRole("alert")).toHaveText(UNAVAILABLE);
    await expectPhoneSized();
    await expect(panel.getByRole("alert"), "the error line is in view").toBeInViewport({ ratio: 1 });
  });

  test("the site's name, the fields and the buttons keep a focus outline under forced colors, and no outline runs off the screen", async ({
    page,
  }) => {
    await page.emulateMedia({ forcedColors: "active" });
    const panel = await openSignIn(page, { tap: true });
    await expectOutlineOnFocus(page, siteLink(page));
    for (const control of [panel.getByLabel("Password"), panel.getByRole("button", { name: "Sign in" })]) {
      await expectOutlineOnFocus(page, control);
    }
    expect(await outlinesOffScreen(page, page.locator("a, input, button"))).toEqual([]);
  });
});

test.describe("phone on its side", () => {
  test.use({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });

  test("the sign-in fits the screen's width, error line included", async ({ page }) => {
    const panel = await openSignIn(page, { tap: true });
    await fillCredentials(panel);
    await panel.getByRole("button", { name: "Sign in" }).tap();
    await expect(panel.getByRole("alert")).toHaveText(UNAVAILABLE);
    await expectInsideWidth(page, panel.locator("label, input, button, [role=alert]"));
    expect(await overflowing(panel)).toEqual([]);
  });

  test("on a shorter screen focus and the error line stay in view", async ({ page }) => {
    await page.setViewportSize({ width: 667, height: 320 });
    const panel = await openSignIn(page, { tap: true });
    await expectTabbedInView(page, panel);

    await fillCredentials(panel);
    await panel.getByRole("button", { name: "Sign in" }).tap();
    const alert = panel.getByRole("alert");
    await expect(alert).toHaveText(UNAVAILABLE);
    await expect(alert, "the error line is in view").toBeInViewport({ ratio: 1 });
  });
});

test.describe("a short, narrow window, like a desktop zoomed to 300-400%", () => {
  for (const viewport of [
    { width: 320, height: 256 },
    { width: 455, height: 256 },
  ]) {
    test.describe(`${viewport.width}x${viewport.height}`, () => {
      test.use({ viewport });

      test("fits every field, a 19-character email and the password included, and keeps focus and the error line in view", async ({
        page,
      }) => {
        const panel = await openSignIn(page);
        await expectInsideWidth(page, panel.locator("label, input, button"));
        await expectTabbedInView(page, panel);
        await fillCredentials(panel, LONGER_EMAIL);
        expect(await overflowing(panel)).toEqual([]);

        // Sign in at the window's bottom edge, so the error line below it shows only if the page scrolls to it.
        const submit = panel.getByRole("button", { name: "Sign in" });
        await submit.evaluate((button) => button.scrollIntoView({ block: "end" }));
        const scrolledBy = () => page.evaluate(() => window.scrollY);
        const before = await scrolledBy();
        await submit.click();
        const alert = panel.getByRole("alert");
        await expect(alert).toHaveText(UNAVAILABLE);
        await expect(alert, "the error line is in view").toBeInViewport({ ratio: 1 });
        expect(await scrolledBy(), "the error line scrolled the page").toBeGreaterThan(before);
        expect(await bottomOf(alert), "above the window's bottom edge").toBeLessThanOrEqual(viewport.height);
        expect(await overflowing(panel)).toEqual([]);

        // The check above would pass if nothing could scroll: an address too long for the field does.
        await panel.getByLabel("Email").fill(`${"a".repeat(64)}@example.com`);
        expect(await overflowing(panel)).toEqual(["email"]);
      });
    });
  }
});
