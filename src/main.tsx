import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { INVITE_FRAGMENT, readInviteFragment } from "../server/registrationContract.js";
import App from "./App";
import { hostRole } from "./hosts";
import { otherHostPage, ROUTE_PATHS, ROUTE_TITLES, routeFromPath } from "./router";
import { bootLanding } from "./ui/landing/landing";
import { holdInviteToken } from "./ui/signIn/inviteToken";

/**
 * Holds an invite link's token for the sign-in, in memory only (null when damaged, which the registration
 * says), and takes the fragment out of the address bar and this history entry. Elsewhere it is dropped.
 */
function takeInvite() {
  const { hash, pathname } = window.location;
  if (!new URLSearchParams(hash.slice(1)).has(INVITE_FRAGMENT)) {
    return;
  }
  const here = routeFromPath(pathname);
  if (here === "signIn") {
    holdInviteToken(readInviteFragment(hash));
  }
  window.history.replaceState({}, "", ROUTE_PATHS[here]);
}

function start() {
  const host = hostRole(window.location);
  const route = routeFromPath(window.location.pathname);
  document.title = ROUTE_TITLES[route];
  if (host.role === "app") {
    bootLanding(ROUTE_PATHS[route]);
  }
  takeInvite();
  // An invite link opened over this page only changes the fragment.
  window.addEventListener("hashchange", takeInvite);

  // Canonicalize (e.g. a trailing slash, or any path the public home answers), so the history entry carries the route's path.
  if (window.location.pathname !== ROUTE_PATHS[route]) {
    window.history.replaceState({}, "", ROUTE_PATHS[route]);
  }

  const rootElement = document.getElementById("root");
  if (!rootElement) {
    throw new Error("The React root element is missing.");
  }
  createRoot(rootElement).render(
    <StrictMode>
      <App host={host} route={route} />
    </StrictMode>,
  );
}

// vercel.json redirects a site host's sign-in too; the page does it again, keeping the fragment.
const elsewhere = otherHostPage(window.location);
if (elsewhere) {
  window.location.replace(elsewhere);
} else {
  start();
}
