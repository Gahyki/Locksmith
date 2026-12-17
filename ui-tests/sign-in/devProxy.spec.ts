import { expect } from "@playwright/test";
import { test } from "../fixtures";

/** The one spec here that reaches the real dev API: through the dev server's /api proxy (vite.config.ts). */
test("the dev server's proxy reaches the API's health endpoint", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: "ok" });
});
