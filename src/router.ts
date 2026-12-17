// The page's routes, their titles, and which host serves each (vercel.json routes the same split).
import { SIGN_IN_PATH } from "../server/registrationContract.js";
import { SITE_NAME } from "../server/site.js";
import { type HostRole, hostRole } from "./hosts.js";

/** The public site's pages, on a site or single host: add a page here and its component in App.tsx. */
export const PUBLIC_PAGES = {
  home: { path: "/", title: SITE_NAME },
} as const satisfies Record<string, { path: string; title: string }>;

export type PublicRoute = keyof typeof PUBLIC_PAGES;

/** "home" is the public home on a site or single host, and the landing on an app host. */
export type Route = PublicRoute | "signIn";

const PUBLIC_ROUTES = Object.keys(PUBLIC_PAGES) as PublicRoute[];
const publicField = (field: "path" | "title") =>
  Object.fromEntries(PUBLIC_ROUTES.map((route) => [route, PUBLIC_PAGES[route][field]])) as Record<PublicRoute, string>;

export const ROUTE_PATHS: Record<Route, string> = { ...publicField("path"), signIn: SIGN_IN_PATH };

export const ROUTE_TITLES: Record<Route, string> = { ...publicField("title"), signIn: `Sign in — ${SITE_NAME}` };

/** The sign-in page's title while it shows the registration. */
export const REGISTER_TITLE = `Create account — ${SITE_NAME}`;

/** Ignores trailing slashes; any path that is no route's is home, which main.tsx then canonicalizes to "/". */
export function routeFromPath(pathname: string): Route {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === SIGN_IN_PATH) {
    return "signIn";
  }
  return PUBLIC_ROUTES.find((route) => PUBLIC_PAGES[route].path === path) ?? "home";
}

/**
 * Where an app host's page may boot as the landing: vercel.json's routes send both to the gate, which serves
 * the landing only at "/" ("/index.html" is a 404 there); the dev server, which has no gate, serves the page at both.
 */
const LANDING_PATHS: readonly string[] = ["/", "/index.html"];

/**
 * The address of the page another host serves in place of this one, or null. A site host's sign-in is
 * the app host's, with the fragment, which carries an invite link's token. An app host has only the
 * sign-in and the landing, and sends any other path to that public page on its site (else the home).
 */
export function otherHostPage(location: { protocol: string; hostname: string; port: string; pathname: string; hash: string }) {
  const host = hostRole(location);
  const route = routeFromPath(location.pathname);
  if (host.role === "site" && route === "signIn") {
    return `${host.app}${SIGN_IN_PATH}${location.hash}`;
  }
  if (host.role === "app" && route !== "signIn" && !LANDING_PATHS.includes(location.pathname)) {
    return `${host.site}${ROUTE_PATHS[route]}`;
  }
  return null;
}

/** The public home's address, from a page on `host`. */
export const homeHref = (host: HostRole) => (host.role === "app" ? `${host.site}${ROUTE_PATHS.home}` : ROUTE_PATHS.home);

/** The sign-in's address, from a page on `host`. */
export const signInHref = (host: HostRole) => (host.role === "site" ? `${host.app}${SIGN_IN_PATH}` : SIGN_IN_PATH);
