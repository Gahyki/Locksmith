import assert from "node:assert/strict";
import { test } from "node:test";
import { SIGN_IN_PATH } from "../../server/registrationContract.js";
import { APP_HOST, SITE_HOST, SITE_NAME } from "../../server/site.js";
import { hostRole } from "../../src/hosts.js";
import {
  homeHref,
  otherHostPage,
  REGISTER_TITLE,
  ROUTE_PATHS,
  ROUTE_TITLES,
  routeFromPath,
  signInHref,
} from "../../src/router.js";

const SITE = `https://${SITE_HOST}`;
const APP = `https://${APP_HOST}`;
const pageFor = (href: string) => otherHostPage(new URL(href));

test("every route's canonical path round-trips through routeFromPath", () => {
  for (const [route, path] of Object.entries(ROUTE_PATHS)) {
    assert.equal(routeFromPath(path), route);
  }
});

test("the sign-in lives at SIGN_IN_PATH, with or without trailing slashes", () => {
  assert.equal(ROUTE_PATHS.signIn, SIGN_IN_PATH);
  assert.equal(routeFromPath("/sign-in/"), "signIn");
  assert.equal(routeFromPath("/sign-in///"), "signIn");
});

test("every other path is home, at /", () => {
  assert.equal(ROUTE_PATHS.home, "/");
  for (const path of ["/", "//", "/index.html", "/nope", "/home", "/SIGN-IN", "/sign-in/x", "/sign-inx", "/private"]) {
    assert.equal(routeFromPath(path), "home", path);
  }
});

test("titles carry the site's name", () => {
  assert.equal(ROUTE_TITLES.home, SITE_NAME);
  assert.equal(ROUTE_TITLES.signIn, `Sign in — ${SITE_NAME}`);
  assert.equal(REGISTER_TITLE, `Create account — ${SITE_NAME}`);
});

test("a site host's sign-in is the app host's, with its fragment", () => {
  assert.equal(pageFor(`${SITE}/sign-in#invite=abc`), `${APP}/sign-in#invite=abc`);
  assert.equal(pageFor(`${SITE}/sign-in/?q=1`), `${APP}/sign-in`);
  assert.equal(pageFor("http://site.localhost:4176/sign-in#invite=abc"), "http://app.localhost:4176/sign-in#invite=abc");
  for (const path of ["/", "/nope", "/index.html", "/private"]) {
    assert.equal(pageFor(`${SITE}${path}`), null, path);
  }
});

test("an app host keeps the sign-in and the landing, and sends any other path to its site's home", () => {
  for (const path of ["/", "/index.html", "/sign-in", "/sign-in/", "/sign-in#invite=abc"]) {
    assert.equal(pageFor(`${APP}${path}`), null, path);
  }
  for (const path of ["/nope", "/home", "/private", "//", "/index.html/"]) {
    assert.equal(pageFor(`${APP}${path}?q=1#x`), `${SITE}/`, path);
  }
  assert.equal(pageFor("http://app.localhost:4176/nope"), "http://site.localhost:4176/");
});

test("a single host serves every path in place", () => {
  for (const path of ["/", "/sign-in", "/nope"]) {
    assert.equal(pageFor(`http://localhost:5173${path}`), null, path);
  }
});

test("links between the hosts: the public home's Sign in, and the sign-in's way home", () => {
  const at = (href: string) => hostRole(new URL(href));
  assert.equal(signInHref(at(`${SITE}/`)), `${APP}/sign-in`);
  assert.equal(signInHref(at("http://site.localhost:4176/")), "http://app.localhost:4176/sign-in");
  assert.equal(signInHref(at("http://localhost:5173/")), "/sign-in");
  assert.equal(homeHref(at(`${APP}/sign-in`)), `${SITE}/`);
  assert.equal(homeHref(at("http://localhost:5173/sign-in")), "/");
});
