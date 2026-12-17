import { expect, type Locator, type Page, type Route } from "@playwright/test";
import { SIGN_IN_PATH, TOTP_ISSUER } from "../../server/registrationContract";
import { SITE_NAME } from "../../server/site";
import { REGISTER_COPY } from "../../src/ui/signIn/copy";
import { REGISTER_MESSAGES } from "../../src/ui/signIn/memberRegistration";
import { qrDrawing } from "../../src/ui/signIn/qrPath";
import { test } from "../fixtures";
import {
  expectNormalLetterSpacing,
  expectPasswordShown,
  expectTouchSized,
  fillHints,
  readQrShot,
  selection,
} from "../helpers";

const TOKEN = "aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dE";
const LINK = `${SIGN_IN_PATH}#invite=${TOKEN}`;
const EMAIL = "member@example.com";
const PASSWORD = "correct horse battery 42";
const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const ISSUER = encodeURIComponent(TOTP_ISSUER);
const TOTP_URI = `otpauth://totp/${ISSUER}:member%40example.com?secret=${SECRET}&issuer=${ISSUER}&digits=6&period=30`;
const BACKUP_CODES = Array.from({ length: 10 }, (_, i) => `abcd${i}-efgh${i}`);
const CHECK = "/api/auth/register/check";
const START = "/api/auth/register/start";
const FINISH = "/api/auth/register/finish";
const LENGTH = REGISTER_MESSAGES.PASSWORD_LENGTH;
const KEEP_CODES = REGISTER_COPY.KEEP_CODES;
const REGISTER_TITLE = `Create account — ${SITE_NAME}`;
const SIGN_IN_TITLE = `Sign in — ${SITE_NAME}`;
const INVALID_INVITE =
  REGISTER_MESSAGES.INVALID_INVITE;
const QR_LABEL = REGISTER_COPY.QR_LABEL;

type Reply = { status: number; json?: unknown; headers?: Record<string, string> };
type Sent = { method: string; path: string; type: string | undefined; body: unknown };

/** Better Auth's error body; the page never shows its message. */
const refused = (status: number, code: string): Reply => ({ status, json: { message: "Server words.", code } });

const fulfill = (route: Route, reply: Reply) =>
  route.fulfill({ status: reply.status, headers: reply.headers, json: reply.json });

/**
 * Stubs /api/me (signed out) and /api/auth/* with the current reply per path, which a test may
 * change at any point, and records what reaches /api/auth. Every request the page makes is kept
 * in `requests`, with its headers, to show where the token goes.
 */
async function stubApi(page: Page, overrides: Record<string, Reply> = {}) {
  const replies: Record<string, Reply> = {
    "/api/me": { status: 401, json: { error: "Sign in to continue.", code: "signed_out" } },
    [CHECK]: { status: 200, json: { email: EMAIL } },
    [START]: { status: 200, json: { totpURI: TOTP_URI } },
    [FINISH]: { status: 200, json: { email: EMAIL, backupCodes: BACKUP_CODES } },
    "/api/auth/sign-in/email": { status: 200, json: { twoFactorRedirect: true, twoFactorMethods: ["totp"] } },
    "/api/auth/two-factor/verify-totp": { status: 200, json: { token: "session-token", user: { email: EMAIL } } },
    ...overrides,
  };
  const sent: Sent[] = [];
  const requests: { url: string; headers: Record<string, string>; body: string | null }[] = [];
  page.on("request", (request) =>
    requests.push({ url: request.url(), headers: request.headers(), body: request.postData() }),
  );
  await page.route("**/api/me", (route) => fulfill(route, replies["/api/me"]));
  await page.route("**/api/auth/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    sent.push({ method: request.method(), path, type: request.headers()["content-type"], body: request.postDataJSON() });
    return fulfill(route, replies[path] ?? { status: 404, json: { error: "Not found." } });
  });
  return { replies, sent, requests };
}

/** Holds every request to `url` until `release()`, then answers `reply`. */
async function hold(page: Page, url: string, reply: Reply) {
  let release = () => {};
  const held = new Promise<undefined>((resolve) => {
    release = () => resolve(undefined);
  });
  await page.route(url, (route) => held.then(() => fulfill(route, reply)).catch(() => {}));
  return { release };
}

/** The registration's panel, or the sign-in's with `name`: a region named by its heading. */
const panelOf = (page: Page, name = "Create account") => page.getByRole("region", { name });

async function openLink(page: Page, link = LINK) {
  await page.goto(link);
  return panelOf(page);
}

async function toCodeStep(panel: Locator) {
  await panel.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await panel.getByLabel("Repeat password").fill(PASSWORD);
  await panel.getByRole("button", { name: "Continue" }).click();
  await expect(panel.getByLabel("Code", { exact: true })).toBeFocused();
}

async function submitCode(panel: Locator, code: string) {
  await panel.getByLabel("Code", { exact: true }).fill(code);
  await panel.getByRole("button", { name: "Create account" }).click();
}

/** Opens a new invite link over this page, which changes only the fragment. */
async function openOver(page: Page, token: string) {
  await page.evaluate((link) => {
    location.hash = `#invite=${link}`;
  }, token);
}

const paths = (sent: Sent[]) => sent.map((request) => `${request.method} ${request.path}`);

/** Whether `text` is anywhere the page keeps things: its markup, storage, URL or history state. */
async function pageHolds(page: Page, text: string) {
  return page.evaluate(
    (needle) =>
      [
        document.documentElement.outerHTML,
        JSON.stringify({ ...localStorage }),
        JSON.stringify({ ...sessionStorage }),
        document.cookie,
        location.href,
        JSON.stringify(history.state),
      ].some((place) => place.includes(needle)),
    text,
  );
}

test("an invite link leaves the address bar, and the token goes only in register POST bodies; the email is read only", async ({
  page,
}) => {
  const logged: string[] = [];
  page.on("console", (message) => logged.push(message.text()));
  const api = await stubApi(page);
  const panel = await openLink(page);

  const email = panel.getByLabel("Email");
  await expect(email).toHaveValue(EMAIL);
  await expect(email).toHaveAttribute("readonly");
  await email.press("x");
  await expect(email, "typing changes nothing").toHaveValue(EMAIL);
  expect(await fillHints(panel)).toEqual([
    {},
    { name: "email", type: "text", autocomplete: "username" },
    { name: "password", type: "password", autocomplete: "new-password" },
    { name: "repeat", type: "password", autocomplete: "new-password" },
  ]);
  await expect(page).toHaveURL(SIGN_IN_PATH);
  await expect(page, "the tab names the registration").toHaveTitle(REGISTER_TITLE);
  await expect(panel.getByText(LENGTH), "the length rule shows before any error").toBeVisible();
  await expect(panel.getByLabel("Password", { exact: true })).toHaveAccessibleDescription(LENGTH);
  expect(await page.evaluate(() => [location.hash, history.length])).toEqual(["", 2]);
  expect(await pageHolds(page, TOKEN), "the token is kept in memory only").toBe(false);

  await panel.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await panel.getByLabel("Repeat password").fill(PASSWORD);
  expect(await pageHolds(page, PASSWORD), "typed passwords stay out of the markup").toBe(false);
  await panel.getByRole("button", { name: "Continue" }).click();
  await expect(panel.getByLabel("Code", { exact: true })).toBeFocused();
  expect(await pageHolds(page, TOKEN)).toBe(false);
  await submitCode(panel, "123456");
  await expect(panel.getByText(REGISTER_COPY.READY)).toBeVisible();
  expect(await pageHolds(page, TOKEN)).toBe(false);
  expect(await pageHolds(page, PASSWORD), "the password is never in the markup").toBe(false);

  expect(api.sent).toEqual([
    { method: "POST", path: CHECK, type: "application/json", body: { token: TOKEN } },
    { method: "POST", path: START, type: "application/json", body: { token: TOKEN } },
    { method: "POST", path: FINISH, type: "application/json", body: { token: TOKEN, password: PASSWORD, code: "123456" } },
  ]);
  const carriers = api.requests.filter(
    (request) => request.url.includes(TOKEN) || Object.values(request.headers).some((value) => value.includes(TOKEN)),
  );
  expect(carriers, "no URL or header, Referer included, carries the token").toEqual([]);
  expect(
    api.requests.filter((request) => request.body?.includes(TOKEN)).map((request) => new URL(request.url).pathname),
  ).toEqual([CHECK, START, FINISH]);
  expect(
    api.requests.filter((request) => request.body?.includes(PASSWORD)).map((request) => new URL(request.url).pathname),
    "the password goes to finish only",
  ).toEqual([FINISH]);
  expect(logged.filter((line) => line.includes(TOKEN) || line.includes(PASSWORD)), "the console").toEqual([]);
});

test("a short, long or mismatched password sends nothing, says why, and selects the field to fix", async ({ page }) => {
  const api = await stubApi(page);
  const panel = await openLink(page);
  const password = panel.getByLabel("Password", { exact: true });
  const repeat = panel.getByLabel("Repeat password");
  for (const typed of ["x".repeat(11), "x".repeat(129)]) {
    await password.fill(typed);
    await repeat.fill(typed);
    await panel.getByRole("button", { name: "Continue" }).click();
    await expect(panel.getByRole("alert")).toHaveText(LENGTH);
    await expect(password).toHaveAttribute("aria-invalid", "true");
    await expect(password).toBeFocused();
    expect(await selection(password)).toEqual([0, typed.length]);
  }
  await password.fill(PASSWORD);
  await repeat.fill(`${PASSWORD}!`);
  await panel.getByRole("button", { name: "Continue" }).click();
  await expect(panel.getByRole("alert")).toHaveText(REGISTER_MESSAGES.PASSWORDS_DIFFER);
  await expect(repeat).toHaveAttribute("aria-invalid", "true");
  await expect(repeat).toBeFocused();
  await expect(password).not.toHaveAttribute("aria-invalid", "true");
  expect(paths(api.sent)).toEqual([`POST ${CHECK}`]);
});

test("each password field has its own show button, named for it, that shows only its field; Tab goes Password, its button, Repeat password, its button, Continue", async ({
  page,
}) => {
  await stubApi(page);
  const panel = await openLink(page);
  const password = panel.getByLabel("Password", { exact: true });
  const repeat = panel.getByLabel("Repeat password");
  const showPassword = panel.getByRole("button", { name: "Show password", exact: true });
  const showRepeat = panel.getByRole("button", { name: "Show repeat password", exact: true });
  await expect(password).toBeFocused();
  for (const [show, field] of [
    [showPassword, password],
    [showRepeat, repeat],
  ] as const) {
    await expect(show).toHaveAttribute("type", "button");
    await expect(show).toHaveAttribute("aria-controls", (await field.getAttribute("id")) ?? "");
  }
  for (const control of [showPassword, repeat, showRepeat, panel.getByRole("button", { name: "Continue" })]) {
    await page.keyboard.press("Tab");
    await expect(control).toBeFocused();
  }

  await password.fill(PASSWORD);
  await repeat.fill(`${PASSWORD}!`);
  await showRepeat.click();
  await expectPasswordShown(panel, "Repeat password", true);
  await expectPasswordShown(panel, "Password", false);
  await expect(showRepeat).toBeFocused();
  await showPassword.press("Space");
  await expectPasswordShown(panel, "Password", true);
  await expect(showPassword).toBeFocused();
  await expect(password).toHaveValue(PASSWORD);
  await expect(repeat).toHaveValue(`${PASSWORD}!`);
  expect(await fillHints(panel), "the fill hints, but for the type").toEqual([
    {},
    { name: "email", type: "text", autocomplete: "username" },
    { name: "password", type: "text", autocomplete: "new-password" },
    { name: "repeat", type: "text", autocomplete: "new-password" },
  ]);
  for (const field of [password, repeat]) {
    await expect(field).toHaveAttribute("spellcheck", "false");
    await expect(field).toHaveAttribute("autocorrect", "off");
    await expect(field).toHaveAttribute("autocapitalize", "none");
  }
  await expect(password, "the length rule still describes it").toHaveAccessibleDescription(LENGTH);
  expect(await pageHolds(page, PASSWORD), "shown passwords stay out of the markup").toBe(false);
});

test("Continue hides both passwords again; a mismatch still marks, focuses and selects the field to fix, and the next step starts hidden", async ({
  page,
}) => {
  const api = await stubApi(page, { [FINISH]: refused(400, "SETUP_NOT_STARTED") });
  const panel = await openLink(page);
  const password = panel.getByLabel("Password", { exact: true });
  const repeat = panel.getByLabel("Repeat password");
  const showBoth = async () => {
    await panel.getByRole("button", { name: "Show password", exact: true }).click();
    await panel.getByRole("button", { name: "Show repeat password", exact: true }).click();
    await expectPasswordShown(panel, "Password", true);
    await expectPasswordShown(panel, "Repeat password", true);
  };
  await password.fill(PASSWORD);
  await repeat.fill(`${PASSWORD}!`);
  await showBoth();
  await panel.getByRole("button", { name: "Continue" }).click();
  await expect(panel.getByRole("alert")).toHaveText(REGISTER_MESSAGES.PASSWORDS_DIFFER);
  await expectPasswordShown(panel, "Password", false);
  await expectPasswordShown(panel, "Repeat password", false);
  await expect(repeat).toHaveAttribute("aria-invalid", "true");
  await expect(repeat).toHaveAccessibleDescription(REGISTER_MESSAGES.PASSWORDS_DIFFER);
  await expect(repeat).toBeFocused();
  expect(await selection(repeat)).toEqual([0, PASSWORD.length + 1]);
  await expect(password).toHaveAccessibleDescription(`The passwords don't match. ${LENGTH}`);

  await repeat.fill(PASSWORD);
  await showBoth();
  await repeat.press("Enter");
  await expect(panel.getByLabel("Code", { exact: true })).toBeFocused();
  await submitCode(panel, "123456");
  await expect(panel.getByRole("alert")).toHaveText(REGISTER_MESSAGES.SETUP_NOT_STARTED);
  await expect(password).toBeFocused();
  await expectPasswordShown(panel, "Password", false);
  await expectPasswordShown(panel, "Repeat password", false);
  expect(api.sent.find((request) => request.path === FINISH)?.body).toEqual({ token: TOKEN, password: PASSWORD, code: "123456" });
});

test("a new link opened over a registration with its passwords shown starts again with them hidden", async ({ page }) => {
  const api = await stubApi(page);
  const panel = await openLink(page);
  await panel.getByRole("button", { name: "Show password", exact: true }).click();
  await panel.getByRole("button", { name: "Show repeat password", exact: true }).click();
  await expectPasswordShown(panel, "Password", true);
  await expectPasswordShown(panel, "Repeat password", true);

  api.replies[CHECK] = { status: 200, json: { email: "second@example.com" } };
  await openOver(page, "zY9xW7vU5tS3rQ1pO9nM7lK5jI3hG1fE");
  await expect(panel.getByLabel("Email")).toHaveValue("second@example.com");
  await expectPasswordShown(panel, "Password", false);
  await expectPasswordShown(panel, "Repeat password", false);
});

test("the code step shows the note above the QR of the setup URI, the key in groups of 4, and a numeric one-time Code field", async ({
  page,
}) => {
  await stubApi(page);
  const panel = await openLink(page);
  await toCodeStep(panel);
  const note =
    "If your authenticator app has an entry for this email from a different QR code or key, such as an earlier try" +
    " or invite, delete it first: only this one works.";

  const qr = panel.getByRole("img", { name: QR_LABEL });
  await expect(qr).toBeVisible();
  const drawn = qrDrawing(TOTP_URI);
  expect(await qr.getAttribute("viewBox")).toBe(drawn.viewBox);
  expect(await qr.locator("path").getAttribute("d"), "the QR encodes the setup URI").toBe(drawn.path);
  expect(await qr.locator("rect").evaluate((rect) => [rect.getAttribute("fill"), rect.getAttribute("width")])).toEqual([
    "#fff",
    String(drawn.side),
  ]);
  const box = await qr.boundingBox();
  expect((box?.width ?? Number.NaN) % drawn.side, "whole pixels per module").toBe(0);
  expect(box?.height).toBe(box?.width);
  expect(await readQrShot(page, await qr.screenshot()), "a QR reader reads it").toBe(TOTP_URI);
  await expect(panel.getByText("JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP", { exact: true })).toBeVisible();
  const shown = panel.getByText(note, { exact: true });
  await expect(shown).toBeVisible();
  const [noteBox, qrBox] = [await shown.boundingBox(), await qr.boundingBox()];
  expect((noteBox?.y ?? Number.NaN) + (noteBox?.height ?? 0), "read before scanning").toBeLessThanOrEqual(qrBox?.y ?? Number.NaN);
  const code = panel.getByLabel("Code", { exact: true });
  await expect(code, "focus on Code reads the steps before it").toHaveAccessibleDescription(
    `Scan this with your authenticator app, or type the setup key into it. ${note} Enter the 6-digit code from the app.`,
  );
  await expect(code).toHaveAttribute("autocomplete", "one-time-code");
  await expect(code).toHaveAttribute("inputmode", "numeric");
  await expect(code).toHaveValue("");
  await expect(panel.getByLabel("Password", { exact: true })).toHaveCount(0);
});

test("a malformed code sends nothing; a wrong code, a 429, a busy invite and a failed write stay at the code step with their messages", async ({
  page,
}) => {
  const api = await stubApi(page);
  const panel = await openLink(page);
  await toCodeStep(panel);
  const code = panel.getByLabel("Code", { exact: true });

  await submitCode(panel, "12345");
  await expect(panel.getByRole("alert")).toHaveText(REGISTER_MESSAGES.CODE_SHAPE);
  expect(paths(api.sent)).toEqual([`POST ${CHECK}`, `POST ${START}`]);

  for (const [reply, message] of [
    [refused(401, "INVALID_SETUP_CODE"), REGISTER_MESSAGES.WRONG_CODE],
    [
      { status: 429, json: { message: "Too many requests. Please try again later." }, headers: { "X-Retry-After": "42" } },
      "Too many tries. Try again in 42 seconds.",
    ],
    [refused(409, "INVITE_BUSY"), REGISTER_MESSAGES.INVITE_BUSY],
    [{ status: 503, json: { error: "Sign-in is not configured." } }, REGISTER_MESSAGES.UNAVAILABLE],
    [refused(500, "REGISTRATION_FAILED"), REGISTER_MESSAGES.FAILED],
  ] as const) {
    api.replies[FINISH] = reply;
    await submitCode(panel, "123 456");
    await expect(panel.getByRole("alert")).toHaveText(message);
    await expect(code).toBeVisible();
    await expect(panel.getByRole("img", { name: QR_LABEL })).toBeVisible();
  }
  await expect(code, "a wrong code marks the field").not.toHaveAttribute("aria-invalid", "true");
  api.replies[FINISH] = refused(401, "INVALID_SETUP_CODE");
  await submitCode(panel, "654321");
  await expect(code).toHaveAttribute("aria-invalid", "true");
  await expect(code).toBeFocused();
  expect(api.sent.filter((request) => request.path === FINISH).map((request) => request.body)).toEqual(
    ["123456", "123456", "123456", "123456", "123456", "654321"].map((sentCode) => ({
      token: TOKEN,
      password: PASSWORD,
      code: sentCode,
    })),
  );
});

test("one request at a time: a second Create account while finish is out sends nothing", async ({ page }) => {
  const api = await stubApi(page);
  const panel = await openLink(page);
  await toCodeStep(panel);
  const finish = await hold(page, `**${FINISH}`, { status: 200, json: { email: EMAIL, backupCodes: BACKUP_CODES } });
  await panel.getByLabel("Code", { exact: true }).fill("123456");
  const submit = panel.getByRole("button", { name: "Create account" });
  await submit.click();
  await expect(panel.getByRole("status")).toHaveText(REGISTER_COPY.CREATING);
  await expect(submit).toHaveAttribute("aria-disabled", "true");
  // Playwright won't click an aria-disabled button, but a person can.
  await submit.dispatchEvent("click");
  await panel.getByLabel("Code", { exact: true }).press("Enter");
  finish.release();
  await expect(panel.getByText(REGISTER_COPY.READY)).toBeVisible();
  expect(api.requests.filter((request) => request.url.endsWith(FINISH))).toHaveLength(1);
});

test("too many wrong codes ends the invite, offering only Sign in, which shows the sign-in", async ({ page }) => {
  const api = await stubApi(page, { [FINISH]: refused(403, "TOO_MANY_SETUP_CODES") });
  const panel = await openLink(page);
  await toCodeStep(panel);
  await submitCode(panel, "123456");
  await expect(panel.getByRole("alert")).toHaveText(REGISTER_MESSAGES.TOO_MANY_CODES);
  await expect(panel.locator("input")).toHaveCount(0);
  await expect(panel.getByRole("button")).toHaveText(["Sign in"]);
  await expect(panel.getByRole("button", { name: "Sign in" })).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(panelOf(page, "Sign in").getByLabel("Email")).toBeFocused();
  await expect(panelOf(page)).toHaveCount(0);
  await expect(page).toHaveURL(SIGN_IN_PATH);
  await expect(page).toHaveTitle(SIGN_IN_TITLE);
  expect(paths(api.sent)).toEqual([`POST ${CHECK}`, `POST ${START}`, `POST ${FINISH}`]);
});

test("a code step answer that the password or the setup is wrong goes back to the password step", async ({ page }) => {
  const api = await stubApi(page, { [FINISH]: refused(400, "SETUP_NOT_STARTED") });
  const panel = await openLink(page);
  await toCodeStep(panel);
  await submitCode(panel, "123456");
  await expect(panel.getByRole("alert")).toHaveText(REGISTER_MESSAGES.SETUP_NOT_STARTED);
  await expect(panel.getByLabel("Password", { exact: true })).toBeFocused();
  await expect(panel.getByLabel("Email")).toHaveValue(EMAIL);
  api.replies[FINISH] = { status: 200, json: { email: EMAIL, backupCodes: BACKUP_CODES } };
  await toCodeStep(panel);
  await submitCode(panel, "123456");
  await expect(panel.getByText(REGISTER_COPY.READY)).toBeVisible();
});

test("success shows the 10 backup codes once; Sign in then opens the sign-in with the email, and a member signs in", async ({
  page,
}) => {
  const api = await stubApi(page);
  const panel = await openLink(page);
  await toCodeStep(panel);
  await submitCode(panel, "123456");

  await expect(panel.getByText(REGISTER_COPY.READY)).toBeVisible();
  const codes = panel.getByRole("list", { name: "Backup codes" });
  await expect(codes, "focus starts on the codes, not on Sign in").toBeFocused();
  await expect(codes.getByRole("listitem")).toHaveText(BACKUP_CODES);
  await expect(panel.getByText(KEEP_CODES)).toBeVisible();
  await expect(codes, "the codes and Sign in both say to save them").toHaveAccessibleDescription(KEEP_CODES);
  await expect(panel.getByRole("button", { name: "Sign in" })).toHaveAccessibleDescription(KEEP_CODES);
  await expect(panel.locator("input")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(codes, "Enter on the codes does nothing").toBeVisible();

  await expect(page).toHaveTitle(REGISTER_TITLE);
  await panel.getByRole("button", { name: "Sign in" }).click();
  const form = panelOf(page, "Sign in");
  await expect(form.getByLabel("Email")).toHaveValue(EMAIL);
  await expect(form.getByLabel("Password")).toBeFocused();
  await expect(page.getByText(BACKUP_CODES[0])).toHaveCount(0);
  await expect(page, "the sign-in's title again").toHaveTitle(SIGN_IN_TITLE);

  await form.getByLabel("Password").fill(PASSWORD);
  await form.getByRole("button", { name: "Sign in" }).click();
  api.replies["/api/me"] = { status: 200, json: { email: EMAIL, role: "member" } };
  await form.getByLabel("Code", { exact: true }).fill("123456");
  await form.getByRole("button", { name: "Verify" }).click();
  await expect(form.getByText("Signed in", { exact: true })).toBeVisible();
  await expect(form.getByText(EMAIL, { exact: true })).toBeVisible();
  await expect(form.getByText("Member", { exact: true })).toBeVisible();
  expect(paths(api.sent).slice(3)).toEqual(["POST /api/auth/sign-in/email", "POST /api/auth/two-factor/verify-totp"]);
});

test("after a Create account with no answer, a used-up invite says the account may exist, and Sign in fills in the email", async ({
  page,
}) => {
  const api = await stubApi(page);
  const panel = await openLink(page);
  await toCodeStep(panel);
  await page.route(`**${FINISH}`, (route) => route.abort("connectionreset"), { times: 1 });
  await submitCode(panel, "123456");
  await expect(panel.getByRole("alert")).toHaveText(REGISTER_MESSAGES.UNAVAILABLE);
  api.replies[FINISH] = refused(401, "INVALID_INVITE");
  await submitCode(panel, "123456");
  await expect(panel.getByRole("alert")).toHaveText(
    "Your last try may have created your account. Try signing in. " +
      "Its backup codes weren't shown, so ask for a new invite to get new ones.",
  );
  await expect(panel.getByRole("button")).toHaveText(["Sign in"]);
  await expect(panel.getByRole("button", { name: "Sign in" })).toBeFocused();
  await page.keyboard.press("Enter");
  const form = panelOf(page, "Sign in");
  await expect(form.getByLabel("Email")).toHaveValue(EMAIL);
  await expect(form.getByLabel("Password")).toBeFocused();
});

test("with another account signed in on this browser, the registration's Sign in still opens the form with the new email", async ({
  page,
}) => {
  const api = await stubApi(page, { "/api/me": { status: 200, json: { email: "owner@example.com", role: "owner" } } });
  const panel = await openLink(page);
  await toCodeStep(panel);
  await submitCode(panel, "123456");
  await panel.getByRole("button", { name: "Sign in" }).click();
  const form = panelOf(page, "Sign in");
  await expect(form.getByLabel("Email")).toHaveValue(EMAIL);
  await expect(form.getByLabel("Password")).toBeFocused();
  await expect(page.getByText("owner@example.com")).toHaveCount(0);
  expect(api.requests.filter((request) => request.url.endsWith("/api/me")), "no session check").toEqual([]);
});

test("Copy key copies the setup key without its spaces and says so, or says to type it", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await stubApi(page);
  const panel = await openLink(page);
  await toCodeStep(panel);
  const copy = panel.getByRole("button", { name: "Copy key" });
  await copy.click();
  await expect(panel.getByRole("status")).toHaveText(REGISTER_COPY.KEY_COPIED);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(SECRET);
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException("Denied", "NotAllowedError"));
  });
  await copy.click();
  await expect(panel.getByRole("status")).toHaveText(REGISTER_COPY.COPY_FAILED);
  await submitCode(panel, "123456");
  await expect(panel.getByText(REGISTER_COPY.READY)).toBeVisible();
  await expect(panel.getByRole("status")).toHaveText("");
});

for (const [code, status, message] of [
  ["INVALID_INVITE", 401, INVALID_INVITE],
  ["ALREADY_REGISTERED", 409, REGISTER_MESSAGES.ALREADY_REGISTERED],
] as const) {
  test(`a check answered ${code} says so, shows no fields, and offers Sign in`, async ({ page }) => {
    const api = await stubApi(page, { [CHECK]: refused(status, code) });
    const panel = await openLink(page);
    await expect(panel.getByRole("alert")).toHaveText(message);
    await expect(panel.locator("input")).toHaveCount(0);
    await expect(panel.getByRole("button")).toHaveText(["Sign in"]);
    await expect(panel.getByRole("button", { name: "Sign in" })).toBeFocused();
    await panel.getByRole("button", { name: "Sign in" }).click();
    await expect(panelOf(page, "Sign in").getByLabel("Email")).toBeFocused();
    expect(paths(api.sent)).toEqual([`POST ${CHECK}`]);
  });
}

test("a check that fails says registration is unavailable and offers Try again, which keeps focus and can still work", async ({
  page,
}) => {
  const api = await stubApi(page, { [CHECK]: { status: 503, json: { error: "Sign-in is not configured." } } });
  const panel = await openLink(page);
  await expect(panel.getByRole("alert")).toHaveText(REGISTER_MESSAGES.UNAVAILABLE);
  const again = panel.getByRole("button", { name: "Try again" });
  await expect(again).toBeFocused();
  const retry = await hold(page, `**${CHECK}`, { status: 503, json: { error: "Sign-in is not configured." } });
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("status")).toHaveText(REGISTER_COPY.CHECKING);
  await expect(again, "drawn while the retry is out").toBeFocused();
  await expect(again).toHaveAttribute("aria-disabled", "true");
  retry.release();
  await expect(panel.getByRole("alert")).toHaveText(REGISTER_MESSAGES.UNAVAILABLE);
  await expect(again, "a second failure leaves focus on Try again").toBeFocused();
  await page.unroute(`**${CHECK}`);
  api.replies[CHECK] = { status: 200, json: { email: EMAIL } };
  await page.keyboard.press("Enter");
  await expect(panel.getByLabel("Password", { exact: true })).toBeFocused();
  expect(api.requests.filter((request) => request.url.endsWith(CHECK))).toHaveLength(3);
});

test("a check that fails after the panel shows puts focus on Try again", async ({ page }) => {
  await stubApi(page);
  const check = await hold(page, `**${CHECK}`, { status: 503, json: { error: "Sign-in is not configured." } });
  const panel = await openLink(page);
  await expect(panel.getByRole("status")).toHaveText(REGISTER_COPY.CHECKING);
  check.release();
  await expect(panel.getByRole("alert")).toHaveText(REGISTER_MESSAGES.UNAVAILABLE);
  await expect(panel.getByRole("button", { name: "Try again" })).toBeFocused();
});

test("a reload drops the token and shows the sign-in form; opening the link again works", async ({ page }) => {
  const api = await stubApi(page);
  let panel = await openLink(page);
  await expect(panel.getByLabel("Password", { exact: true })).toBeFocused();
  await page.reload();
  await expect(panelOf(page, "Sign in").getByLabel("Email")).toBeFocused();
  await expect(panelOf(page)).toHaveCount(0);
  await expect(page).toHaveURL(SIGN_IN_PATH);
  expect(paths(api.sent)).toEqual([`POST ${CHECK}`]);

  panel = await openLink(page);
  await expect(panel.getByLabel("Password", { exact: true })).toBeFocused();
  expect(paths(api.sent)).toEqual([`POST ${CHECK}`, `POST ${CHECK}`]);
});

test("a link opened over the sign-in, which only changes the fragment, starts the registration and leaves the address bar", async ({
  page,
}) => {
  const api = await stubApi(page);
  await page.goto(SIGN_IN_PATH);
  await expect(panelOf(page, "Sign in").getByLabel("Email")).toBeFocused();
  await openOver(page, TOKEN);
  const panel = panelOf(page);
  await expect(panel.getByLabel("Email")).toHaveValue(EMAIL);
  await expect(page).toHaveURL(SIGN_IN_PATH);
  await expect(page).toHaveTitle(REGISTER_TITLE);
  expect(await pageHolds(page, TOKEN)).toBe(false);
  expect(paths(api.sent)).toEqual([`POST ${CHECK}`]);
});

test("a new link opened over an open or an ended registration starts again with the new invite", async ({ page }) => {
  const OTHER = "zY9xW7vU5tS3rQ1pO9nM7lK5jI3hG1fE";
  const api = await stubApi(page);
  const panel = await openLink(page);
  await expect(panel.getByLabel("Password", { exact: true })).toBeFocused();

  api.replies[CHECK] = { status: 200, json: { email: "second@example.com" } };
  await openOver(page, OTHER);
  await expect(panel.getByLabel("Email")).toHaveValue("second@example.com");
  await expect(panel.getByLabel("Password", { exact: true })).toBeFocused();
  await expect(page).toHaveURL(SIGN_IN_PATH);

  api.replies[START] = refused(401, "INVALID_INVITE");
  await panel.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await panel.getByLabel("Repeat password").fill(PASSWORD);
  await panel.getByRole("button", { name: "Continue" }).click();
  await expect(panel.getByRole("alert")).toHaveText(INVALID_INVITE);

  api.replies[CHECK] = { status: 200, json: { email: EMAIL } };
  api.replies[START] = { status: 200, json: { totpURI: TOTP_URI } };
  await openOver(page, TOKEN);
  await toCodeStep(panel);
  await submitCode(panel, "123456");
  await expect(panel.getByText(REGISTER_COPY.READY)).toBeVisible();
  expect(api.sent.map((request) => [request.path, (request.body as { token: string }).token])).toEqual([
    [CHECK, TOKEN],
    [CHECK, OTHER],
    [START, OTHER],
    [CHECK, TOKEN],
    [START, TOKEN],
    [FINISH, TOKEN],
  ]);
  expect(await pageHolds(page, OTHER)).toBe(false);
});

test("a newer link opened while Create account is out gives way to the codes; their Sign in brings it back mid-request, and its answer shows", async ({
  page,
}) => {
  const OTHER = "zY9xW7vU5tS3rQ1pO9nM7lK5jI3hG1fE";
  const api = await stubApi(page);
  /** Holds `path`'s requests for `token` until `release()`; every other request goes on to stubApi's route. */
  const holdFor = async (path: string, token: string) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`**${path}`, async (route) => {
      if ((route.request().postDataJSON() as { token?: string } | null)?.token === token) {
        await held;
      }
      await route.fallback();
    });
    return { release };
  };
  const finish = await holdFor(FINISH, TOKEN);
  const start = await holdFor(START, OTHER);

  const panel = await openLink(page);
  await toCodeStep(panel);
  await submitCode(panel, "123456");
  await expect(panel.getByRole("status")).toHaveText(REGISTER_COPY.CREATING);

  api.replies[CHECK] = { status: 200, json: { email: "second@example.com" } };
  await openOver(page, OTHER);
  await expect(panel.getByLabel("Email")).toHaveValue("second@example.com");
  await panel.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await panel.getByLabel("Repeat password").fill(PASSWORD);
  await panel.getByRole("button", { name: "Continue" }).click();
  await expect(panel.getByRole("status")).toHaveText(REGISTER_COPY.SETTING_UP);

  finish.release();
  await expect(panel.getByText(REGISTER_COPY.READY)).toBeVisible();
  await panel.getByRole("button", { name: "Sign in" }).click();
  await expect(panel.getByLabel("Email")).toHaveValue("second@example.com");
  await expect(panel.getByRole("status")).toHaveText(REGISTER_COPY.SETTING_UP);

  start.release();
  await expect(panel.getByLabel("Code", { exact: true })).toBeVisible();
  expect(
    api.sent.filter((request) => request.path === START && (request.body as { token: string }).token === OTHER),
    "one start for the newer link",
  ).toHaveLength(1);
});

test("while a registration shows, the site's name in the banner is not a link, so a click can't lose the backup codes", async ({
  page,
}) => {
  await stubApi(page);
  const banner = page.getByRole("banner");
  const panel = await openLink(page);
  await toCodeStep(panel);
  await submitCode(panel, "123456");
  await expect(panel.getByText(REGISTER_COPY.READY)).toBeVisible();
  await expect(banner).toContainText(SITE_NAME);
  await expect(banner.getByRole("link", { name: SITE_NAME, exact: true })).toHaveCount(0);
  await panel.getByRole("button", { name: "Sign in" }).click();
  await expect(panelOf(page, "Sign in").getByLabel("Email")).toHaveValue(EMAIL);
  await expect(banner.getByRole("link", { name: SITE_NAME, exact: true })).toBeVisible();
});

test("a damaged invite link at the sign-in says so, offers Sign in and sends nothing", async ({ page }) => {
  const api = await stubApi(page);
  for (const link of [
    `${SIGN_IN_PATH}#invite=${TOKEN.slice(1)}`,
    `${SIGN_IN_PATH}/#invite=${TOKEN}!`,
    `${SIGN_IN_PATH}#invite=`,
  ]) {
    const panel = await openLink(page, link);
    await expect(page, link).toHaveURL(SIGN_IN_PATH);
    await expect(panel.getByRole("alert"), link).toHaveText(
      REGISTER_MESSAGES.DAMAGED_LINK,
    );
    await expect(panel.getByRole("button"), link).toHaveText(["Sign in"]);
    await expect(panel.getByRole("button", { name: "Sign in" }), link).toBeFocused();
    expect(await pageHolds(page, TOKEN.slice(1)), link).toBe(false);
  }
  await panelOf(page).getByRole("button", { name: "Sign in" }).click();
  await expect(panelOf(page, "Sign in").getByLabel("Email")).toBeFocused();
  expect(api.sent).toEqual([]);
});

test("an invite fragment anywhere but the sign-in leaves the URL and starts nothing, even once the public home's Sign in opens it", async ({
  page,
}) => {
  const api = await stubApi(page);
  for (const link of [`/#invite=${TOKEN}`, `/elsewhere#invite=${TOKEN}`]) {
    await page.goto(link);
    await expect(page, link).toHaveURL("/");
    await expect(page.getByRole("heading", { level: 1, name: SITE_NAME }), link).toBeVisible();
    expect(await pageHolds(page, TOKEN), link).toBe(false);
  }
  await openOver(page, TOKEN);
  await expect(page, "a link opened over the public home").toHaveURL("/");
  expect(await pageHolds(page, TOKEN)).toBe(false);
  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(panelOf(page, "Sign in").getByLabel("Email")).toBeFocused();
  await expect(panelOf(page)).toHaveCount(0);
  expect(api.sent).toEqual([]);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("each step has touch-sized fields and buttons, and the QR fits and reads", async ({ page }) => {
    await stubApi(page);
    const panel = await openLink(page);
    await expect(panel.getByLabel("Password", { exact: true })).toBeFocused();
    await expectTouchSized(panel);
    await expectNormalLetterSpacing(panel);
    await toCodeStep(panel);
    await expectTouchSized(panel);
    const qr = panel.getByRole("img", { name: QR_LABEL });
    const box = await qr.boundingBox();
    expect((box?.x ?? -1) >= 0 && (box?.x ?? 0) + (box?.width ?? 0) <= 390, "inside the screen").toBe(true);
    expect(await readQrShot(page, await qr.screenshot()), "a QR reader reads it").toBe(TOTP_URI);
  });
});

test.describe("sideways phone", () => {
  test.use({ viewport: { width: 568, height: 320 }, isMobile: true, hasTouch: true });

  test("the QR stays square inside the screen, and still reads", async ({ page }) => {
    await stubApi(page);
    const panel = await openLink(page);
    await toCodeStep(panel);
    const qr = panel.getByRole("img", { name: QR_LABEL });
    await qr.scrollIntoViewIfNeeded();
    const box = await qr.boundingBox();
    expect(Math.abs((box?.width ?? 0) - (box?.height ?? -1)), "square").toBeLessThan(1);
    expect((box?.x ?? -1) >= 0 && (box?.x ?? 0) + (box?.width ?? 0) <= 568, "inside the screen").toBe(true);
    expect(await readQrShot(page, await qr.screenshot()), "a QR reader reads it").toBe(TOTP_URI);
  });

  test("the backup codes fit the column, each on one line", async ({ page }) => {
    await stubApi(page);
    const panel = await openLink(page);
    await toCodeStep(panel);
    await submitCode(panel, "123456");
    const items = panel.getByRole("list", { name: "Backup codes" }).getByRole("listitem");
    await expect(items).toHaveText(BACKUP_CODES);
    const column = await panel.getByRole("button", { name: "Sign in" }).boundingBox();
    const boxes = await items.evaluateAll((elements) =>
      elements.map((element) => {
        const text = document.createRange();
        text.selectNodeContents(element);
        const { left, right } = text.getBoundingClientRect();
        const { height } = element.getBoundingClientRect();
        return { left, right, height, line: Number.parseFloat(getComputedStyle(element).lineHeight) };
      }),
    );
    const [left, right] = [column?.x ?? Number.NaN, (column?.x ?? 0) + (column?.width ?? 0)];
    for (const [i, box] of boxes.entries()) {
      expect(box.height, `${BACKUP_CODES[i]} on one line`).toBeLessThanOrEqual(box.line);
      expect(box.left >= left && box.right <= right, `${BACKUP_CODES[i]} inside the column`).toBe(true);
    }
  });
});
