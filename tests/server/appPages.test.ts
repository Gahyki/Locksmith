import assert from "node:assert/strict";
import { test } from "node:test";
import { LANDING_PATH, PRIVATE_ASSETS } from "../../server/appGate.js";
import { APP_PAGES, type AppPage, menuFor, pageAt, type RankedRole, rankAtLeast } from "../../server/appPages.js";
import { SIGN_IN_PATH } from "../../server/registrationContract.js";

const ROLES: RankedRole[] = ["member", "family", "owner"];

test("roles rank member, then family, then owner, and each opens its own rank and below", () => {
  const opened = Object.fromEntries(ROLES.map((role) => [role, ROLES.filter((minimum) => rankAtLeast(role, minimum))]));
  assert.deepEqual(opened, {
    member: ["member"],
    family: ["member", "family"],
    owner: ["member", "family", "owner"],
  });
});

test("the menu is each role's pages, in the list's order", () => {
  const pages: AppPage[] = [
    { path: "/a", label: "A", minimumRole: "owner" },
    { path: "/b", label: "B", minimumRole: "member" },
    { path: "/c", label: "C", minimumRole: "family" },
  ];
  assert.deepEqual(menuFor("member", pages), [{ path: "/b", label: "B" }]);
  assert.deepEqual(menuFor("family", pages), [
    { path: "/b", label: "B" },
    { path: "/c", label: "C" },
  ]);
  assert.deepEqual(menuFor("owner", pages), [
    { path: "/a", label: "A" },
    { path: "/b", label: "B" },
    { path: "/c", label: "C" },
  ]);
  assert.deepEqual(menuFor("owner", []), []);
});

test("a page is found only at its exact path", () => {
  assert.equal(pageAt("/private")?.label, "Private page");
  for (const path of ["/private/", "/Private", "/private/x", "private", "/"]) {
    assert.equal(pageAt(path), undefined, path);
  }
});

test("the example private page is the first page, for members", () => {
  assert.deepEqual(APP_PAGES[0], { path: "/private", label: "Private page", minimumRole: "member" });
});

test("no page sits at the landing, the sign-in page, the private page's files or the API", () => {
  const taken = new Set([LANDING_PATH, SIGN_IN_PATH, PRIVATE_ASSETS, "/api"]);
  for (const { path } of APP_PAGES) {
    assert.match(path, /^\/[a-z][a-z0-9-]*$/, path);
    assert.ok(!taken.has(path), path);
    assert.equal(APP_PAGES.filter((page) => page.path === path).length, 1, path);
  }
});
