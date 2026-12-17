import { test as base, expect } from "@playwright/test";

/** What the Vite client throws when its HMR socket never opens (only with an HMR client port, as under TUNNEL_HOST). */
const VITE_SOCKET_ERROR = "WebSocket closed without opened.";

/** Playwright's test, failing any test whose page throws an uncaught error other than VITE_SOCKET_ERROR. */
export const test = base.extend<{ pageErrors: undefined }>({
  pageErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await use(undefined);
      expect(errors.filter((message) => message !== VITE_SOCKET_ERROR), "page errors").toEqual([]);
    },
    { auto: true },
  ],
});
