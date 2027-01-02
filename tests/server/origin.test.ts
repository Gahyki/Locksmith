import assert from "node:assert/strict";
import { test } from "node:test";
import { originRefusal } from "../../server/origin.js";
import { originRefusal as libraryRefusal } from "../../src/http/origin.js";

test("the server's Origin check decides every case as src/http/origin.ts does", () => {
  const baseURL = "https://acme.example";
  const origins = [
    undefined,
    "null",
    "NULL",
    "",
    baseURL,
    "https://ACME.example",
    "http://acme.example",
    "https://acme.example:443",
    "https://acme.example/",
    "https://app.acme.example",
    "https://evil.example",
    `${baseURL}, ${baseURL}`,
  ];
  const sites = [undefined, "same-origin", "same-site", "cross-site", "none", "", "Same-Origin"];
  // As app.ts passes them, baseURL's origin among the trusted ones; and with an extra one, which skips Sec-Fetch-Site.
  const settings = [{ baseURL, extraTrustedOrigins: [baseURL] }, { baseURL, extraTrustedOrigins: [baseURL, "https://app.acme.example"] }];
  for (const origin of origins) {
    for (const site of sites) {
      const headers = new Headers({ referer: `${baseURL}/sign-in`, ...(origin === undefined ? {} : { origin }), ...(site === undefined ? {} : { "sec-fetch-site": site }) });
      for (const trusted of settings) {
        assert.equal(originRefusal(headers, trusted), libraryRefusal(headers, trusted), `${origin} ${site} ${trusted.extraTrustedOrigins}`);
      }
    }
  }
});
