// What the production specs check the built site against: vercel.json's site-wide headers, and pages that break no CSP rule and throw nothing.
import { expect, type Page } from "@playwright/test";
import vercel from "../../vercel.json" with { type: "json" };

type Violation = { directive: string; blocked: string };

/** vercel.json's headers for every host, by lowercase name: what Vercel sends with each page, and `vite preview` too (vite.config.ts). */
export const DEPLOYED_HEADERS: Readonly<Record<string, string>> = Object.fromEntries(
  vercel.headers
    .filter((rule) => !("has" in rule) && !("missing" in rule))
    .flatMap((rule) => rule.headers)
    .map(({ key, value }) => [key.toLowerCase(), value]),
);

export const DEPLOYED_CSP = DEPLOYED_HEADERS["content-security-policy"];

/**
 * Records `page`'s CSP violations, its console's CSP errors and its uncaught errors from its next load on.
 * The returned check asserts there were none; call it once the page has loaded.
 */
export async function watchPage(page: Page) {
  const errors: string[] = [];
  const cspErrors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && /Content Security Policy/i.test(message.text())) {
      cspErrors.push(message.text());
    }
  });
  await page.addInitScript(() => {
    const violations: Violation[] = [];
    (window as unknown as { __csp: Violation[] }).__csp = violations;
    document.addEventListener("securitypolicyviolation", (event) =>
      violations.push({ directive: event.violatedDirective, blocked: event.blockedURI }),
    );
  });
  return async () => {
    const violations = await page.evaluate(() => (window as unknown as { __csp?: Violation[] }).__csp ?? null);
    expect(violations, "CSP violations (null: the page never loaded)").toEqual([]);
    expect(cspErrors, "CSP console errors").toEqual([]);
    expect(errors, "page errors").toEqual([]);
  };
}
