import assert from "node:assert/strict";
import { test } from "node:test";
import { APP_HOST, SITE_HOST } from "../../server/site.js";
import { HOST_PAIRS, hostRole, vercelSource } from "../../src/hosts.js";

const roleAt = (href: string) => hostRole(new URL(href));

test("production's site and app hosts point at each other over https", () => {
  assert.deepEqual(roleAt(`https://${SITE_HOST}/`), { role: "site", app: `https://${APP_HOST}` });
  assert.deepEqual(roleAt(`https://${APP_HOST}/sign-in#invite=x`), { role: "app", site: `https://${SITE_HOST}` });
});

test("the local pair keeps the page's scheme and port", () => {
  assert.deepEqual(roleAt("http://site.localhost:4176/sign-in"), { role: "site", app: "http://app.localhost:4176" });
  assert.deepEqual(roleAt("http://app.localhost:4176/sign-in"), { role: "app", site: "http://site.localhost:4176" });
  assert.deepEqual(roleAt("http://app.localhost/"), { role: "app", site: "http://site.localhost" });
});

test("every other host is one host for both", () => {
  for (const href of [
    "http://127.0.0.1:4174/sign-in",
    "http://localhost:5173/sign-in",
    `https://${SITE_HOST.replace(/^www\./, "")}/sign-in`,
    "https://thetemplate-git-main-example.vercel.app/sign-in",
    "https://thetemplate.vercel.app/",
    `https://${APP_HOST}.example.com/sign-in`,
    `https://${SITE_HOST}.evil.example/sign-in`,
    "http://other.localhost:4176/sign-in",
  ]) {
    assert.deepEqual(roleAt(href), { role: "single" }, href);
  }
});

test("production's pair is the first, server/site.ts's, which vercel.json's host rules name", () => {
  assert.deepEqual(HOST_PAIRS[0], { site: SITE_HOST, app: APP_HOST });
});

test("vercelSource throws on source forms it doesn't read as Vercel does", () => {
  // Vercel's: "." is itself, "?", "*" or "+" after a group take the "/" before it too, "{...}" groups, ":name" is a segment.
  for (const source of ["/robots.txt", "/sign-in/:rest(.*)?", "/a/(b)*", "/a/(b)+", "/a{b}", "/:name", "/a(b", "/a)b"]) {
    assert.throws(() => vercelSource(source), /^Error: Unsupported vercel\.json source: /, source);
  }
  assert.ok(vercelSource("/a-b_1/((?!x(?:/|$)).*)").test("/a-b_1/xy"));
});
