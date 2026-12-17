import { readdirSync } from "node:fs";
import { type APIRequestContext, expect, type Page } from "@playwright/test";
import vercel from "../../vercel.json" with { type: "json" };
import { PRIVATE_CSP } from "../../server/appGate";
import { APP, newMember, PREVIEW_PORT, readOwner, SITE } from "./accounts";
import { documentLoads, expectLanding, expectPrivatePage, menu, openSignIn, signIn, signInForm, test } from "./appHost";

type Violation = { directive: string; blocked: string };

const DEPLOYED_CSP = vercel.headers
  .flatMap((rule) => rule.headers)
  .find((header) => header.key === "Content-Security-Policy")?.value;

/** CSP violations on every page the test opens, and the origin of every request. */
async function watch(page: Page) {
  const violations: Violation[] = [];
  const origins = new Set<string>();
  page.on("request", (request) => origins.add(new URL(request.url()).origin));
  await page.exposeFunction("__reportCsp", (violation: Violation) => violations.push(violation));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) =>
      (window as unknown as { __reportCsp: (violation: Violation) => void }).__reportCsp({
        directive: event.violatedDirective,
        blocked: event.blockedURI,
      }),
    );
  });
  return { violations, origins };
}

/** `path` on the app host, through the preview: Node may not resolve *.localhost, so this names the host instead. */
const onAppHost = (request: APIRequestContext, path: string) =>
  request.get(`http://127.0.0.1:${PREVIEW_PORT}${path}`, { headers: { host: new URL(APP).host }, maxRedirects: 0 });

test("signed out, the landing and every private path end at /sign-in, and none of their files is sent", async ({ page, request }) => {
  await page.goto(`${APP}/`);
  await expect(page).toHaveURL(`${APP}/sign-in`);
  await expect(signInForm(page).getByLabel("Email")).toBeFocused();

  const assets = readdirSync(new URL("../../build/private/private-assets/", import.meta.url));
  expect(assets.length).toBeGreaterThan(0);
  for (const path of ["/", "/index.html", "/private", "/nope", ...assets.map((name) => `/private-assets/${name}`)]) {
    const response = await onAppHost(request, path);
    expect(response.status(), path).toBe(302);
    expect(response.headers().location, path).toBe("/sign-in");
    expect(response.headers()["cache-control"], path).toBe("no-store");
    expect(await response.text(), path).toBe("");
  }
});

for (const [who, role] of [
  ["owner", "Owner"],
  ["member", "Member"],
] as const) {
  test(`the ${who} signs in at /sign-in, lands on the landing, opens the private page from its menu, and Sign out ends it`, async ({
    page,
  }) => {
    const account = who === "owner" ? readOwner() : await newMember();
    const { violations, origins } = await watch(page);
    const signInResponse = await openSignIn(page);
    expect(signInResponse?.headers()["content-security-policy"]).toBe(DEPLOYED_CSP);
    const signInPage = await signInResponse?.text();

    await signIn(page, account);
    await expectLanding(page, account, role);
    await expect(menu(page).getByRole("link", { name: "Private page" })).toHaveAttribute("href", "/private");

    // Loaded through the gate, the landing is the same page as /sign-in, under the same CSP.
    const landing = await page.reload();
    expect(await landing?.text()).toBe(signInPage);
    expect(landing?.headers()["content-security-policy"]).toBe(DEPLOYED_CSP);
    expect(landing?.headers()["cache-control"]).toBe("no-store");
    expect(landing?.headers()["x-robots-tag"]).toBe("noindex");
    await expectLanding(page, account, role);

    const privatePage = page.waitForResponse(`${APP}/private`);
    await menu(page).getByRole("link", { name: "Private page" }).click();
    await expectPrivatePage(page, account, role);
    const privateHeaders = (await privatePage).headers();
    expect(privateHeaders["content-security-policy"]).toBe(PRIVATE_CSP);
    expect(privateHeaders["cache-control"]).toBe("no-store");
    expect(privateHeaders["x-robots-tag"]).toBe("noindex");

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(`${APP}/sign-in`);
    await expect(signInForm(page).getByLabel("Email")).toBeVisible();
    for (const path of ["/", "/private"]) {
      await page.goto(`${APP}${path}`);
      await expect(page, path).toHaveURL(`${APP}/sign-in`);
    }

    expect(violations, "CSP violations").toEqual([]);
    expect([...origins], "requests stay on the app host").toEqual([APP]);
  });
}

test("signed in, /sign-in shows the landing in its place, in the same page, and any other path is the gate's 404", async ({
  page,
}) => {
  const member = await newMember();
  await page.goto(`${SITE}/`);
  await openSignIn(page);
  await signIn(page, member);
  await expectLanding(page, member, "Member");
  // The landing takes /sign-in's history entry; left behind, a signed-in /sign-in would send Back on to the landing.
  await page.goBack();
  await expect(page).toHaveURL(`${SITE}/`);
  const loads = documentLoads(page);
  await page.goto(`${APP}/sign-in`);
  await expectLanding(page, member, "Member");
  expect(loads, "one page load").toEqual([`${APP}/sign-in`]);

  for (const path of ["/nope", "/private/", "/private-assets/nope.js"]) {
    const response = await page.goto(`${APP}${path}`);
    expect(response?.status(), path).toBe(404);
    expect(response?.headers()["cache-control"], path).toBe("no-store");
    expect(await response?.text(), path).toBe("Not found.");
    await expect(page, path).toHaveURL(`${APP}${path}`);
  }
});
