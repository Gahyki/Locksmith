import { expect, type Locator, type Page, type Route } from "@playwright/test";
import { SIGN_IN_PATH } from "../../server/registrationContract";
import { SITE_NAME } from "../../server/site";
import { HOST_PAIRS } from "../../src/hosts";
import { SIGN_IN_COPY } from "../../src/ui/signIn/copy";
import { MESSAGES } from "../../src/ui/signIn/signIn";
import { test } from "../fixtures";
import {
  expectNormalLetterSpacing,
  expectOutlineOnFocus,
  expectPasswordShown,
  expectSeen,
  expectTouchSized,
  fillHints,
  PASSWORD_STEP_HINTS,
  selection,
} from "../helpers";

const EMAIL = "owner@example.com";
const PASSWORD = "correct horse 42";
const CODE_ACCEPTED = MESSAGES.CODE_ACCEPTED;
const CODE_SHAPE = MESSAGES.CODE_SHAPE;
const TOTP = "/api/auth/two-factor/verify-totp";
const BACKUP = "/api/auth/two-factor/verify-backup-code";

type Reply = { status: number; json?: unknown; headers?: Record<string, string> };
type Sent = { method: string; path: string; type: string | undefined; body: unknown };

/** Better Auth's error body. */
const refused = (status: number, code: string): Reply => ({ status, json: { message: "Refused.", code } });

const OWNER: Reply = { status: 200, json: { email: EMAIL, role: "owner" } };
const RATE_LIMITED = { message: "Too many requests. Please try again later." };

/** /api/me's refusals, what each says after a code, and how many times it is asked then. */
const ME_REFUSALS: [Reply, string, number][] = [
  [{ status: 401, json: { error: "Sign in to continue.", code: "signed_out" } }, MESSAGES.SESSION_LOST, 1],
  [{ status: 403, json: { error: "Two-factor sign-in is required.", code: "two_factor_required" } }, MESSAGES.TWO_FACTOR_NOT_SET_UP, 1],
  [{ status: 403, json: { error: "This account is not allowed here.", code: "not_allowed" } }, MESSAGES.NOT_ALLOWED, 1],
  [{ status: 503, json: { error: "Sign-in is not configured.", code: "not_configured" } }, CODE_ACCEPTED, 2],
  [{ status: 503, json: { error: "Sign-in is temporarily unavailable.", code: "unavailable" } }, CODE_ACCEPTED, 2],
];

const fulfill = (route: Route, reply: Reply) =>
  route.fulfill({ status: reply.status, headers: reply.headers, json: reply.json });

/**
 * Stubs /api/me and /api/auth/* with the current reply per path, which a test
 * may change at any point (StrictMode sends a second, aborted GET /api/me in
 * dev, so a queue would drift), and records what reaches /api/auth.
 */
async function stubAuth(page: Page, overrides: Record<string, Reply> = {}) {
  const replies: Record<string, Reply> = {
    "/api/me": ME_REFUSALS[0][0],
    "/api/auth/sign-in/email": { status: 200, json: { twoFactorRedirect: true, twoFactorMethods: ["totp"] } },
    [TOTP]: { status: 200, json: { token: "session-token", user: { email: EMAIL } } },
    [BACKUP]: { status: 200, json: { token: "session-token", user: { email: EMAIL } } },
    "/api/auth/sign-out": { status: 200, json: { success: true } },
    ...overrides,
  };
  const sent: Sent[] = [];
  // For each GET /api/me, how many /api/auth requests came before it.
  const meAfter: number[] = [];
  await page.route("**/api/me", (route) => {
    meAfter.push(sent.length);
    return fulfill(route, replies["/api/me"]);
  });
  await page.route("**/api/auth/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    sent.push({ method: request.method(), path, type: request.headers()["content-type"], body: request.postDataJSON() });
    return fulfill(route, replies[path] ?? { status: 404, json: { error: "Not found." } });
  });
  return { replies, sent, meAfter };
}

/** Holds every request to `url` until `release()`, then answers `reply`; `answered()` settles once each is answered or dropped. */
async function hold(page: Page, url: string, reply: Reply) {
  let release = () => {};
  const held = new Promise<undefined>((resolve) => {
    release = () => resolve(undefined);
  });
  const answers: Promise<unknown>[] = [];
  await page.route(url, (route) => {
    // An aborted request can't be answered.
    const answer = held.then(() => fulfill(route, reply)).catch(() => {});
    answers.push(answer);
    return answer;
  });
  return { release, answered: () => Promise.all(answers) };
}

/** The sign-in or the signed-in panel: a region named by its heading. */
const panelOf = (page: Page, name = "Sign in") => page.getByRole("region", { name });

/** Loads the sign-in, on this single host, where it shows at once. */
async function openSignIn(page: Page) {
  await page.goto(SIGN_IN_PATH);
  return panelOf(page);
}

/** The site's name in the bar over the sign-in: a link to the public home, and the one control outside the panel. */
const siteLink = (page: Page) => page.getByRole("banner").getByRole("link", { name: SITE_NAME, exact: true });

/** The sign-in on the local app host, which the dev server serves as well: there it holds the form while /api/me answers. */
function appHostSignIn(baseURL: string | undefined) {
  const url = new URL(SIGN_IN_PATH, baseURL);
  url.hostname = HOST_PAIRS[1].app;
  return url.href;
}

async function submitPassword(panel: Locator) {
  await panel.getByLabel("Email").fill(EMAIL);
  await panel.getByLabel("Password").fill(PASSWORD);
  await panel.getByRole("button", { name: "Sign in" }).click();
}

async function toCodeStep(panel: Locator) {
  await submitPassword(panel);
  await expect(panel.getByLabel("Code")).toBeFocused();
}

async function submitCode(panel: Locator, code: string) {
  await panel.getByLabel("Code").fill(code);
  await panel.getByRole("button", { name: "Verify" }).click();
}

/** The status's height on screen: 0 while what it says is for screen readers only. */
const statusHeight = (panel: Locator) =>
  panel.getByRole("status").evaluate((element) => element.getBoundingClientRect().height);

/** Waits 200 ms past a reply, so the form has had its chance to change or take focus. */
const settle = (page: Page) => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)));

const paths = (sent: Sent[]) => sent.map((request) => `${request.method} ${request.path}`);

/** The parts of the panel whose content runs past their box. */
async function overflowing(panel: Locator) {
  return panel
    .locator("*")
    .evaluateAll((elements) =>
      elements.filter((element) => element.scrollWidth > element.clientWidth).map((element) => element.outerHTML),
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

/** Right after the /api/me check is sent, fills both fields as a password manager does; the read says whether the form was still inert. */
async function fillOnCheck(page: Page) {
  await page.addInitScript((email) => {
    const send = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const sent = send(input, init);
      setTimeout(() => {
        const fields = document.querySelectorAll<HTMLInputElement>("section input");
        if (input !== "/api/me" || fields.length !== 2 || fields[0].value !== "") {
          return;
        }
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        const fill = (field: HTMLInputElement, value: string) => {
          setValue?.call(field, value);
          field.dispatchEvent(new Event("input", { bubbles: true }));
        };
        fill(fields[0], email);
        fill(fields[1], "filled");
        (window as unknown as { __filledInert?: boolean }).__filledInert = fields[0].closest("section")?.inert;
      });
      return sent;
    };
  }, EMAIL);
  return () => page.evaluate(() => (window as unknown as { __filledInert?: boolean }).__filledInert);
}

test("a wrong password says so, keeps the email, and selects the password", async ({ page }) => {
  const api = await stubAuth(page, { "/api/auth/sign-in/email": refused(401, "INVALID_EMAIL_OR_PASSWORD") });
  const panel = await openSignIn(page);
  await submitPassword(panel);

  await expect(panel.getByRole("alert")).toHaveText(MESSAGES.WRONG_PASSWORD);
  const password = panel.getByLabel("Password");
  await expect(password).toHaveAttribute("aria-invalid", "true");
  await expect(password).toBeFocused();
  await expect(password).toHaveValue(PASSWORD);
  expect(await selection(password), "the password is selected").toEqual([0, PASSWORD.length]);
  await expect(panel.getByLabel("Email")).toHaveValue(EMAIL);
  await expect(panel.getByLabel("Email")).not.toHaveAttribute("aria-invalid", "true");
  await expect(panel.getByRole("status")).toHaveText("");
  expect(api.sent).toEqual([
    {
      method: "POST",
      path: "/api/auth/sign-in/email",
      type: "application/json",
      body: { email: EMAIL, password: PASSWORD },
    },
  ]);
});

test("a wrong password sent while shown comes back hidden, marked, described, focused and selected, and showing it again keeps all that", async ({
  page,
}) => {
  await stubAuth(page, { "/api/auth/sign-in/email": refused(401, "INVALID_EMAIL_OR_PASSWORD") });
  const panel = await openSignIn(page);
  const password = panel.getByLabel("Password");
  await panel.getByLabel("Email").fill(EMAIL);
  await password.fill(PASSWORD);
  await panel.getByRole("button", { name: "Show password" }).click();
  await panel.getByRole("button", { name: "Sign in" }).click();

  await expect(panel.getByRole("alert")).toHaveText(MESSAGES.WRONG_PASSWORD);
  await expectPasswordShown(panel, "Password", false);
  await expect(password).toHaveAttribute("aria-invalid", "true");
  await expect(password).toHaveAccessibleDescription(MESSAGES.WRONG_PASSWORD);
  await expect(password).toBeFocused();
  expect(await selection(password), "the password is selected").toEqual([0, PASSWORD.length]);

  await panel.getByRole("button", { name: "Show password" }).click();
  await expectPasswordShown(panel, "Password", true);
  await expect(password).toHaveAttribute("aria-invalid", "true");
  await expect(password).toHaveAccessibleDescription(MESSAGES.WRONG_PASSWORD);
  expect(await selection(password)).toEqual([0, PASSWORD.length]);
});

test("a password that needs a code shows the code step: one empty, focused Code field that says what to enter, and Verify", async ({ page }) => {
  await stubAuth(page);
  const panel = await openSignIn(page);
  await submitPassword(panel);

  const code = panel.getByLabel("Code");
  await expect(code).toBeFocused();
  await expect(code, "a fresh field, not the password step's").toHaveValue("");
  await expect(panel.getByLabel("Email")).toHaveCount(0);
  await expect(panel.getByLabel("Password")).toHaveCount(0);
  await expect(panel.getByRole("button")).toHaveText(["Verify"]);
  await expect(panel.locator("input")).toHaveCount(1);
  for (const [name, value] of [
    ["name", "code"],
    ["type", "text"],
    ["autocomplete", "one-time-code"],
    ["autocapitalize", "none"],
    ["autocorrect", "off"],
    ["spellcheck", "false"],
  ]) {
    await expect(code, name).toHaveAttribute(name, value);
  }
  await expect(code).toHaveAttribute("required");
  // Backup codes have letters, and a length cap would cut a paste with a leading space.
  for (const name of ["inputmode", "maxlength", "pattern"]) {
    await expect(code, name).not.toHaveAttribute(name);
  }
  await expect(panel.locator("form")).toHaveAttribute("method", "post");
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(panel.getByRole("status")).toHaveText("");
  await expect(code, "the field says what to enter").toHaveAccessibleDescription(CODE_SHAPE);
  // Design pin: change with the design, if it shows this note.
  await expect(panel.getByText(CODE_SHAPE), "heard, not seen").toBeHidden();
  await expect(panel.getByRole("button", { name: "Verify" })).toHaveAccessibleDescription("");
});

test("a wrong code says so, in the alert and to the Code field and Verify, and selects it, still at the code step", async ({ page }) => {
  const api = await stubAuth(page, { [TOTP]: refused(401, "INVALID_CODE") });
  const panel = await openSignIn(page);
  await toCodeStep(panel);
  await submitCode(panel, "123456");

  await expect(panel.getByRole("alert")).toHaveText(MESSAGES.WRONG_CODE);
  const code = panel.getByLabel("Code");
  await expect(code).toHaveAttribute("aria-invalid", "true");
  await expect(code).toBeFocused();
  expect(await selection(code), "the code is selected").toEqual([0, 6]);
  await expect(code).toHaveAccessibleDescription(`Wrong code. ${CODE_SHAPE}`);
  await expect(panel.getByRole("button")).toHaveText(["Verify"]);
  await expect(panel.getByRole("button", { name: "Verify" })).toHaveAccessibleDescription(MESSAGES.WRONG_CODE);
  expect(api.sent.at(-1)).toEqual({ method: "POST", path: TOTP, type: "application/json", body: { code: "123456" } });
});

test("a code step that ended, ran out of tries, or is locked goes back to the password step, keeping the email", async ({
  page,
}) => {
  const api = await stubAuth(page);
  const panel = await openSignIn(page);
  for (const [reply, message] of [
    [refused(401, "INVALID_TWO_FACTOR_COOKIE"), MESSAGES.CODE_STEP_ENDED],
    [refused(400, "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE"), MESSAGES.TOO_MANY_CODES],
    // No X-Retry-After, and it outlasts the code step.
    [refused(429, "ACCOUNT_TEMPORARILY_LOCKED"), MESSAGES.LOCKED],
  ] as const) {
    api.replies[TOTP] = reply;
    await toCodeStep(panel);
    await submitCode(panel, "123456");

    await expect(panel.getByRole("alert"), message).toHaveText(message);
    await expect(panel.getByLabel("Code")).toHaveCount(0);
    await expect(panel.getByLabel("Email")).toHaveValue(EMAIL);
    const password = panel.getByLabel("Password");
    await expect(password).toHaveValue("");
    await expect(password).toBeFocused();
  }
});

test("a backup code goes to verify-backup-code exactly as typed, and signs in; a malformed one sends nothing", async ({
  page,
}) => {
  const api = await stubAuth(page, { [BACKUP]: refused(401, "INVALID_BACKUP_CODE") });
  const panel = await openSignIn(page);
  await toCodeStep(panel);
  const before = api.sent.length;
  const alert = panel.getByRole("alert");
  const code = panel.getByLabel("Code");

  await submitCode(panel, "abcde12345");
  await expect(alert).toHaveText(CODE_SHAPE);
  await expect(code).toHaveAttribute("aria-invalid", "true");
  await expect(code, "the hint once").toHaveAccessibleDescription(CODE_SHAPE);
  expect(api.sent.length, "nothing sent").toBe(before);

  await submitCode(panel, "AbCdE-00000");
  await expect(alert).toHaveText(MESSAGES.WRONG_CODE);

  api.replies[BACKUP] = { status: 200, json: { token: "session-token", user: { email: EMAIL } } };
  api.replies["/api/me"] = OWNER;
  await submitCode(panel, "AbCdE-12345");
  await expect(panel.getByText("Signed in", { exact: true })).toBeVisible();
  expect(api.sent.slice(before)).toEqual([
    { method: "POST", path: BACKUP, type: "application/json", body: { code: "AbCdE-00000" } },
    { method: "POST", path: BACKUP, type: "application/json", body: { code: "AbCdE-12345" } },
  ]);
  expect(paths(api.sent)).not.toContain(`POST ${TOTP}`);
});

test("too many tries says how long to wait, from X-Retry-After, or later without it, keeping what was typed and focus on Sign in", async ({
  page,
}) => {
  const api = await stubAuth(page);
  const panel = await openSignIn(page);
  for (const [headers, message] of [
    [{ "X-Retry-After": "7" }, "Too many tries. Try again in 7 seconds."],
    [undefined, "Too many tries. Try again later."],
  ] as const) {
    api.replies["/api/auth/sign-in/email"] = { status: 429, json: RATE_LIMITED, headers };
    await submitPassword(panel);

    await expect(panel.getByRole("alert"), message).toHaveText(message);
    await expect(panel.getByLabel("Email")).toHaveValue(EMAIL);
    await expect(panel.getByLabel("Password")).toHaveValue(PASSWORD);
    await expect(panel.getByRole("button", { name: "Sign in" })).toBeFocused();
  }
});

test("a rate-limited code says how long to wait and stays at the code step", async ({ page }) => {
  await stubAuth(page, { [TOTP]: { status: 429, json: RATE_LIMITED, headers: { "X-Retry-After": "3" } } });
  const panel = await openSignIn(page);
  await toCodeStep(panel);
  await submitCode(panel, "123456");

  await expect(panel.getByRole("alert")).toHaveText("Too many tries. Try again in 3 seconds.");
  await expect(panel.getByLabel("Code")).toHaveValue("123456");
  await expect(panel.getByRole("button", { name: "Verify" })).toBeFocused();
});

test("the password, then a code, then /api/me signs the owner in; Sign out then keeps the email and starts on Password", async ({
  page,
}) => {
  const api = await stubAuth(page);
  const panel = await openSignIn(page);
  await toCodeStep(panel);
  api.replies["/api/me"] = OWNER;
  const verdict = page.waitForRequest("**/api/me");
  await submitCode(panel, "123456");
  await verdict;

  await expect(panel.getByText("Signed in", { exact: true })).toBeVisible();
  await expect(panel.getByText(EMAIL, { exact: true })).toBeVisible();
  const signOut = panel.getByRole("button", { name: "Sign out" });
  await expect(signOut).toBeFocused();
  await expect(signOut, "the status says nothing, so Sign out reads the email").toHaveAccessibleDescription(EMAIL);
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(panel.getByRole("status")).toHaveText("");
  await expect(page, "no landing on this host: the panel stays in place").toHaveURL(SIGN_IN_PATH);
  expect(paths(api.sent)).toEqual(["POST /api/auth/sign-in/email", `POST ${TOTP}`]);
  expect(api.meAfter.at(-1), "GET /api/me after the code").toBe(2);

  await signOut.click();
  await expect(panel.getByRole("status")).toHaveText(MESSAGES.SIGNED_OUT);
  await expect(panel.getByLabel("Email")).toHaveValue(EMAIL);
  await expect(panel.getByLabel("Password")).toBeFocused();
  expect(paths(api.sent).at(-1)).toBe("POST /api/auth/sign-out");
});

test("each new step takes focus as it appears, so focus never rests on the page in between", async ({ page }) => {
  const api = await stubAuth(page);
  const panel = await openSignIn(page);
  await expect(panel.getByLabel("Email")).toBeFocused();
  // A mutation observer runs before the browser can paint: it sees where focus is as each change lands.
  await panel.evaluate((element) => {
    const seen: string[] = [];
    (window as unknown as { __focusAtChange?: string[] }).__focusAtChange = seen;
    new MutationObserver(() => {
      const active = document.activeElement;
      seen.push(active === document.body ? "the page" : (active?.getAttribute("name") ?? active?.textContent ?? ""));
    }).observe(element, { childList: true, subtree: true, characterData: true });
  });
  await toCodeStep(panel);
  api.replies["/api/me"] = OWNER;
  await submitCode(panel, "123456");
  const signOut = panel.getByRole("button", { name: "Sign out" });
  await expect(signOut).toBeFocused();
  await signOut.click();
  await expect(panel.getByLabel("Password")).toBeFocused();

  const seen = await page.evaluate(() => (window as unknown as { __focusAtChange: string[] }).__focusAtChange);
  expect(seen, "focus at each change").toEqual(expect.arrayContaining(["code", "Sign out", "password"]));
  expect(seen, "focus at each change").not.toContain("the page");
});

test("signed in at load, Sign out posts {} and brings the form back, focused on Email, saying so", async ({ page }) => {
  const api = await stubAuth(page, { "/api/me": OWNER });
  const panel = await openSignIn(page);
  const signOut = panel.getByRole("button", { name: "Sign out" });
  await expect(signOut).toBeFocused();

  await signOut.click();
  await expect(panel.getByLabel("Email")).toBeFocused();
  await expect(panel.getByLabel("Email")).toHaveValue("");
  await expect(panel.getByRole("status")).toHaveText(MESSAGES.SIGNED_OUT);
  expect(await statusHeight(panel), "seen").toBeGreaterThan(0);
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(panel.getByText("Signed in", { exact: true })).toHaveCount(0);
  expect(api.sent).toEqual([{ method: "POST", path: "/api/auth/sign-out", type: "application/json", body: {} }]);
});

test("a failed sign-out stays signed in, says so, and keeps focus on Sign out", async ({ page }) => {
  await stubAuth(page, { "/api/me": OWNER, "/api/auth/sign-out": { status: 503, json: { error: "Sign-in is not configured." } } });
  const panel = await openSignIn(page);
  const signOut = panel.getByRole("button", { name: "Sign out" });
  await expect(signOut).toBeFocused();
  await signOut.click();

  await expect(panel.getByRole("alert")).toHaveText(MESSAGES.SIGN_OUT_FAILED);
  await expect(signOut).toBeFocused();
  await expect(signOut).toHaveAccessibleDescription(`${EMAIL} Sign-out failed. Try again.`);
  await expect(panel.getByText(EMAIL, { exact: true })).toBeVisible();
});

test("each /api/me refusal after a code goes back to the password step with its message; a 503 is asked twice first", async ({
  page,
}) => {
  const api = await stubAuth(page);
  const panel = await openSignIn(page);
  for (const [reply, message, asks] of ME_REFUSALS) {
    api.replies["/api/me"] = reply;
    await toCodeStep(panel);
    await submitCode(panel, "123456");

    const label = JSON.stringify(reply.json);
    await expect(panel.getByRole("alert"), label).toHaveText(message);
    await expect(panel.getByLabel("Email")).toHaveValue(EMAIL);
    await expect(panel.getByLabel("Password")).toBeFocused();
    expect(api.meAfter.filter((before) => before === api.sent.length).length, label).toBe(asks);
  }
});

test("a lost /api/me after a code is asked again, and its answer signs the owner in", async ({ page }) => {
  const api = await stubAuth(page);
  const panel = await openSignIn(page);
  await toCodeStep(panel);
  api.replies["/api/me"] = OWNER;
  let asked = 0;
  await page.route("**/api/me", (route) => (asked++ === 0 ? route.abort() : route.fallback()));
  await submitCode(panel, "123456");

  await expect(panel.getByRole("button", { name: "Sign out" })).toBeFocused();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  expect(asked, "asked twice").toBe(2);
});

test("each /api/me refusal at load leaves the form at rest", async ({ page }) => {
  const api = await stubAuth(page);
  for (const [reply] of ME_REFUSALS) {
    api.replies["/api/me"] = reply;
    const answered = page.waitForResponse("**/api/me");
    const panel = await openSignIn(page);
    await answered;
    await settle(page);

    const label = String(reply.status);
    await expect(panel.getByLabel("Email"), label).toBeFocused();
    await expect(panel.getByRole("alert"), label).toHaveCount(0);
    await expect(panel.getByRole("status"), label).toHaveText("");
    await expect(panel.getByText("Signed in"), label).toHaveCount(0);
    expect(await fillHints(panel), label).toEqual(PASSWORD_STEP_HINTS);
  }
  expect(api.sent).toEqual([]);
});

test("a late /api/me 200 shows the signed-in view, unless the owner has started typing", async ({ page }) => {
  await stubAuth(page);
  const typed = await hold(page, "**/api/me", OWNER);
  let panel = await openSignIn(page);
  const email = panel.getByLabel("Email");
  await expect(email).toBeFocused();
  await email.fill(EMAIL);
  typed.release();
  await typed.answered();
  await settle(page);
  await expect(email).toBeFocused();
  await expect(email).toHaveValue(EMAIL);
  await expect(panel.getByText("Signed in"), "typed").toHaveCount(0);

  const untouched = await hold(page, "**/api/me", OWNER);
  panel = await openSignIn(page);
  await expect(panel.getByLabel("Email")).toBeFocused();
  untouched.release();
  await expect(panel.getByRole("button", { name: "Sign out" }), "not typed").toBeFocused();
  await expect(panel.getByText(EMAIL, { exact: true })).toBeVisible();
});

test("a late reply, a new step or a refused field, leaves focus where it went outside the panel, and a sign-in says so", async ({
  page,
}) => {
  await stubAuth(page);
  const outside = siteLink(page);
  const wrong = await hold(page, "**/api/auth/sign-in/email", refused(401, "INVALID_EMAIL_OR_PASSWORD"));
  let panel = await openSignIn(page);
  await submitPassword(panel);
  await expect(panel.getByRole("status")).toHaveText(SIGN_IN_COPY.SIGNING_IN);
  expect(await statusHeight(panel), "seen").toBeGreaterThan(0);
  await outside.focus();
  wrong.release();
  await expect(panel.getByRole("alert")).toHaveText(MESSAGES.WRONG_PASSWORD);
  await settle(page);
  await expect(outside, "a refused field").toBeFocused();

  const signedIn = await hold(page, "**/api/me", OWNER);
  panel = await openSignIn(page);
  await expect(panel.getByLabel("Email")).toBeFocused();
  await outside.focus();
  signedIn.release();
  const signOut = panel.getByRole("button", { name: "Sign out" });
  await expect(signOut).toBeVisible();
  await expect(panel.getByRole("status"), "the check at load").toHaveText(MESSAGES.SIGNED_IN);
  // Design pin: change with the design, if it shows these notes.
  expect(await statusHeight(panel), "heard, not seen").toBe(0);
  await settle(page);
  await expect(outside, "a new step").toBeFocused();
  await expect(signOut).not.toBeFocused();
});

test("a refused field leaves focus where the owner moved it while the reply was out, and doesn't select what they typed", async ({
  page,
}) => {
  await stubAuth(page);
  const wrong = await hold(page, "**/api/auth/sign-in/email", refused(401, "INVALID_EMAIL_OR_PASSWORD"));
  const panel = await openSignIn(page);
  const status = panel.getByRole("status");
  const email = panel.getByLabel("Email");
  await submitPassword(panel);
  await expect(status).toHaveText(SIGN_IN_COPY.SIGNING_IN);
  await email.focus();
  wrong.release();
  await expect(panel.getByRole("alert")).toHaveText(MESSAGES.WRONG_PASSWORD);
  await settle(page);
  await expect(email, "moved").toBeFocused();
  await expect(email).toHaveValue(EMAIL);

  const typed = await hold(page, `**${TOTP}`, refused(401, "INVALID_CODE"));
  await page.unroute("**/api/auth/sign-in/email");
  await toCodeStep(panel);
  const code = panel.getByLabel("Code");
  await code.fill("123456");
  await code.press("Enter");
  await expect(status).toHaveText(SIGN_IN_COPY.SIGNING_IN);
  await page.keyboard.type("7");
  typed.release();
  await expect(panel.getByRole("alert")).toHaveText(MESSAGES.WRONG_CODE);
  await settle(page);
  await expect(code).toBeFocused();
  await expect(code).toHaveValue("1234567");
  expect(await selection(code), "typed, so not selected").toEqual([7, 7]);
});

test("a code accepted after focus left the panel leaves it there, and the status says Signed in. to screen readers", async ({
  page,
}) => {
  const api = await stubAuth(page);
  const accepted = await hold(page, `**${TOTP}`, { status: 200, json: { token: "session-token", user: { email: EMAIL } } });
  const panel = await openSignIn(page);
  await toCodeStep(panel);
  api.replies["/api/me"] = OWNER;
  await submitCode(panel, "123456");
  await expect(panel.getByRole("status")).toHaveText(SIGN_IN_COPY.SIGNING_IN);
  const outside = siteLink(page);
  await outside.focus();
  accepted.release();
  await expect(panel.getByRole("status")).toHaveText(MESSAGES.SIGNED_IN);
  // Design pin: change with the design, if it shows these notes.
  expect(await statusHeight(panel), "heard, not seen").toBe(0);
  await expect(panel.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(outside).toBeFocused();
});

test("a code step reached after focus left the panel leaves it there and tells screen readers what to enter; a wrong code there is the alert's to say", async ({
  page,
}) => {
  await stubAuth(page);
  const outside = siteLink(page);
  const codeStep = await hold(page, "**/api/auth/sign-in/email", {
    status: 200,
    json: { twoFactorRedirect: true, twoFactorMethods: ["totp"] },
  });
  const panel = await openSignIn(page);
  const status = panel.getByRole("status");
  await submitPassword(panel);
  await expect(status).toHaveText(SIGN_IN_COPY.SIGNING_IN);
  await outside.focus();
  codeStep.release();
  await expect(panel.getByLabel("Code")).toBeVisible();
  await expect(status).toHaveText(CODE_SHAPE);
  // Design pin: change with the design, if it shows these notes.
  expect(await statusHeight(panel), "heard, not seen").toBe(0);
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await settle(page);
  await expect(outside, "a new step").toBeFocused();

  const wrong = await hold(page, `**${TOTP}`, refused(401, "INVALID_CODE"));
  await submitCode(panel, "123456");
  await expect(status).toHaveText(SIGN_IN_COPY.SIGNING_IN);
  await outside.focus();
  wrong.release();
  await expect(panel.getByRole("alert")).toHaveText(MESSAGES.WRONG_CODE);
  await settle(page);
  await expect(status, "the same step").toHaveText("");
  await expect(outside).toBeFocused();
});

test("signed in, the panel is still the sign-in: Signed in, the email, and only Sign out, drawn and focused", async ({
  page,
}) => {
  await stubAuth(page, { "/api/me": OWNER });
  const panel = await openSignIn(page);
  const signOut = panel.getByRole("button", { name: "Sign out" });
  await expect(signOut).toBeFocused();
  await expectSeen(signOut);
  await expect(panel.getByRole("heading", { level: 1 })).toHaveText("Sign in");
  await expect(panel.getByRole("button")).toHaveText(["Sign out"]);
  await expect(panel.locator("input")).toHaveCount(0);
  for (const part of [panel.getByText("Signed in", { exact: true }), panel.getByText(EMAIL, { exact: true })]) {
    await expect(part).toBeVisible();
  }
  await expect(page).toHaveTitle(`Sign in — ${SITE_NAME}`);
});

test("a member's session shows the email and Member; the owner's shows no role", async ({ page }) => {
  const member = "member@example.com";
  const api = await stubAuth(page, { "/api/me": { status: 200, json: { email: member, role: "member" } } });
  let panel = await openSignIn(page);
  await expect(panel.getByRole("button", { name: "Sign out" })).toBeFocused();
  await expect(panel.getByText(member, { exact: true })).toBeVisible();
  await expect(panel.getByText("Member", { exact: true })).toBeVisible();

  api.replies["/api/me"] = OWNER;
  panel = await openSignIn(page);
  await expect(panel.getByRole("button", { name: "Sign out" })).toBeFocused();
  await expect(panel.getByText("Member", { exact: true })).toHaveCount(0);

  api.replies["/api/me"] = { status: 200, json: { email: EMAIL } };
  panel = await openSignIn(page);
  await expect(panel.getByLabel("Email"), "a 200 without a role is not signed in").toBeFocused();
});

test("signed in, Sign out keeps a focus outline under forced colors", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await stubAuth(page, { "/api/me": OWNER });
  const panel = await openSignIn(page);
  const signOut = panel.getByRole("button", { name: "Sign out" });
  await expect(signOut).toBeFocused();
  await expectOutlineOnFocus(page, signOut);
});

test("the public home sends nothing to /api/me or /api/auth, so looks the same signed in or not, and shows no sign-in; its Sign in asks", async ({
  page,
}) => {
  const api = await stubAuth(page, { "/api/me": OWNER });
  for (const path of ["/", "/elsewhere/"]) {
    await page.goto(path);
    await expect(page, path).toHaveURL("/");
    await expect(page.getByRole("heading", { level: 1, name: SITE_NAME }), path).toBeVisible();
    await expect(page.getByText("Signed in"), path).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Sign out" }), path).toHaveCount(0);
    await expect(page.getByRole("region"), path).toHaveCount(0);
  }
  expect(api.meAfter, "no /api/me requests").toEqual([]);
  expect(api.sent, "no /api/auth requests").toEqual([]);

  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(SIGN_IN_PATH);
  await expect(panelOf(page).getByRole("button", { name: "Sign out" })).toBeFocused();
  expect(api.meAfter.length, "the sign-in asks /api/me").toBeGreaterThan(0);
});

test.describe("on the app host, while the check at load holds the form", () => {
  test("a fill before the form shows, like a password manager's, keeps the /api/me check, which goes on to the landing", async ({
    page,
    baseURL,
  }) => {
    await stubAuth(page);
    const me = await hold(page, "**/api/me", OWNER);
    const filledInert = await fillOnCheck(page);
    await page.goto(appHostSignIn(baseURL));
    const panel = page.getByRole("region");
    await expect(panel.getByLabel("Email")).toHaveValue(EMAIL);
    expect(await filledInert(), "filled while the form was inert").toBe(true);
    me.release();
    await expect(panel).toHaveAccessibleName("Account");
    await expect(page.locator("[data-account]"), "the reveal moves focus to the account").toBeFocused();
    await expect(panel.getByText(EMAIL, { exact: true })).toBeVisible();
    await expect(panel.getByRole("status")).toHaveText("");
    await expect(page).toHaveURL(new URL("/", appHostSignIn(baseURL)).href);
    await expect(page).toHaveTitle(SITE_NAME);
  });

  test("a control focused while the form is held keeps its focus as the form appears", async ({ page, baseURL }) => {
    await stubAuth(page);
    const me = await hold(page, "**/api/me", ME_REFUSALS[0][0]);
    await page.goto(appHostSignIn(baseURL));
    const panel = panelOf(page);
    const outside = siteLink(page);
    await outside.focus();
    expect(await panel.evaluate((element) => (element as HTMLElement).inert), "focused before the form showed").toBe(true);
    me.release();
    await expectSeen(panel.getByLabel("Email"));
    expect(await panel.evaluate((element) => (element as HTMLElement).inert), "shown").toBe(false);
    await expect(outside).toBeFocused();
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("signed in, Sign out is a 44px+ target in view", async ({ page }) => {
    await stubAuth(page, { "/api/me": OWNER });
    const panel = await openSignIn(page);
    const signOut = panel.getByRole("button", { name: "Sign out" });
    await expect(signOut).toBeFocused();
    await expectSeen(signOut);
    const box = await signOut.boundingBox();
    expect(box?.height ?? 0, "a 44px+ tall button").toBeGreaterThanOrEqual(44);
    expect(box?.width ?? 0, "a 44px+ wide button").toBeGreaterThanOrEqual(44);
    await expect(signOut).toBeInViewport({ ratio: 1 });
  });

  test("at the code step, the Code field is touch-sized and types with normal letter-spacing", async ({ page }) => {
    await stubAuth(page);
    const panel = await openSignIn(page);
    await toCodeStep(panel);
    await expectTouchSized(panel);
    await expectNormalLetterSpacing(panel);
  });
});

test.describe("phone on its side", () => {
  test.use({ viewport: { width: 568, height: 320 }, isMobile: true, hasTouch: true });

  test("signed in at 568x320, a long email wraps, and nothing runs past the screen", async ({ page }) => {
    const long = "first.middle.lastname.owner@subdomain.example.com";
    await stubAuth(page, { "/api/me": { status: 200, json: { email: long, role: "owner" } } });
    const panel = await openSignIn(page);
    const signOut = panel.getByRole("button", { name: "Sign out" });
    await expect(signOut).toBeFocused();
    await expect(signOut).toBeInViewport({ ratio: 1 });

    const email = panel.getByText(long, { exact: true });
    await expectInsideWidth(page, panel.locator("p, button"));
    const lines = await email.evaluate(
      (element) => element.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(element).lineHeight),
    );
    expect(lines, "the email wraps").toBeGreaterThanOrEqual(2);
    expect(await overflowing(panel)).toEqual([]);
  });

  test("at the code step at 568x320, error line included, nothing runs past the screen and the error is in view", async ({
    page,
  }) => {
    await stubAuth(page);
    const panel = await openSignIn(page);
    await toCodeStep(panel);
    await submitCode(panel, "12345");
    const alert = panel.getByRole("alert");
    await expect(alert).toHaveText(CODE_SHAPE);
    await expect(alert).toBeInViewport({ ratio: 1 });
    await expectInsideWidth(page, panel.locator("label, input, button, [role=alert]"));
    expect(await overflowing(panel)).toEqual([]);
  });
});

test.describe("a short, narrow window, like a desktop zoomed to 300-400%", () => {
  for (const viewport of [
    { width: 320, height: 256 },
    { width: 455, height: 256 },
  ]) {
    test.describe(`${viewport.width}x${viewport.height}`, () => {
      test.use({ viewport });

      test("signed in at load, Sign out takes focus in view", async ({ page }) => {
        await stubAuth(page, { "/api/me": OWNER });
        const panel = await openSignIn(page);
        const signOut = panel.getByRole("button", { name: "Sign out" });
        await expect(signOut).toBeFocused();
        await expectSeen(signOut);
        await expect(signOut, "the focused control is in view").toBeInViewport({ ratio: 1 });
      });

      test("on the app host, a fill while the form is held puts focus on Password, in view, once it shows", async ({
        page,
        baseURL,
      }) => {
        await stubAuth(page);
        const me = await hold(page, "**/api/me", ME_REFUSALS[0][0]);
        const filledInert = await fillOnCheck(page);
        await page.goto(appHostSignIn(baseURL));
        const panel = panelOf(page);
        await expect(panel.getByLabel("Email")).toHaveValue(EMAIL);
        me.release();
        const password = panel.getByLabel("Password");
        await expect(password).toBeFocused();
        expect(await filledInert(), "filled while the form was inert").toBe(true);
        await expect(password, "the focused control is in view").toBeInViewport({ ratio: 1 });
      });

      test("from the password to the code to signed in, each step's focused control is in view", async ({ page }) => {
        const api = await stubAuth(page);
        const panel = await openSignIn(page);
        const focused = page.locator(":focus");
        // Keys only, as a user tabs: Playwright's fill selects before it focuses, which scrolls differently.
        await expect(panel.getByLabel("Email")).toBeFocused();
        await page.keyboard.type(EMAIL);
        await page.keyboard.press("Tab");
        await expect(panel.getByLabel("Password")).toBeFocused();
        await expect(focused, "Password").toBeInViewport({ ratio: 1 });

        await page.keyboard.type(PASSWORD);
        await page.keyboard.press("Enter");
        await expect(panel.getByLabel("Code")).toBeFocused();
        await expect(focused, "Code").toBeInViewport({ ratio: 1 });

        api.replies["/api/me"] = OWNER;
        await page.keyboard.type("123456");
        await page.keyboard.press("Enter");
        await expect(panel.getByRole("button", { name: "Sign out" })).toBeFocused();
        await expect(focused, "Sign out").toBeInViewport({ ratio: 1 });
      });

      test("a late /api/me 200 moves focus to Sign out in view", async ({ page }) => {
        await stubAuth(page);
        const late = await hold(page, "**/api/me", OWNER);
        const panel = await openSignIn(page);
        await expect(panel.getByLabel("Email")).toBeFocused();
        late.release();
        const signOut = panel.getByRole("button", { name: "Sign out" });
        await expect(signOut).toBeFocused();
        await expect(signOut, "the focused control is in view").toBeInViewport({ ratio: 1 });
      });
    });
  }
});
