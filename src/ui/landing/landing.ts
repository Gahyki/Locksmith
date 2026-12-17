// The app host's landing at "/": the signed-in panel and the account's menu, in the page the sign-in loads.
// This code ships in dist/, which every host serves: show only /api/me's data, and put private UI in a gated page.
import { useSyncExternalStore } from "react";
import type { MenuItem } from "../../../server/registrationContract.js";
import { ROUTE_PATHS, ROUTE_TITLES } from "../../router";
import { shownRegistration, subscribeRegistration } from "../signIn/inviteToken";

/**
 * At "/" with the menu /api/me sent, once signed in; with no menu, at "/" or the sign-in's path as the
 * page opens, while the check at load holds the form.
 */
export type Landing = { at: string; menu: readonly MenuItem[] };

let landing: Landing | null = null;
/** Counts the times a landing the browser kept showed again; each mounts the sign-in afresh, which checks /api/me. */
let rechecks = 0;
const listeners = new Set<() => void>();

function setLanding(next: Landing | null, recheck = false) {
  landing = next;
  if (recheck) {
    rechecks += 1;
  }
  for (const listener of listeners) {
    listener();
  }
}

function subscribeLanding(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The landing, or null when the page is the sign-in. */
export const landingState = () => landing;

export const useLanding = () => useSyncExternalStore(subscribeLanding, landingState);

export const useLandingRechecks = () => useSyncExternalStore(subscribeLanding, () => rechecks);

/** True while this page's address is the landing's "/": shown, or loading there. */
const atLanding = () => landing?.at === ROUTE_PATHS.home;

/**
 * On an app host, at `at` ("/" or the sign-in's path): the page holds as the landing, with no menu yet,
 * until /api/me answers (SignInDialog caps the wait), so a signed-in account doesn't see the form
 * first. An invite link's registration ends that at once.
 */
export function bootLanding(at: string) {
  landing = { at, menu: [] };
  subscribeRegistration(() => {
    if (shownRegistration() !== null && landing) {
      leaveLanding();
    }
  });
  window.addEventListener("popstate", keepLanding);
  window.addEventListener("pageshow", keepLanding);
}

/**
 * Back, Forward, a new fragment or a page the browser kept: the landing keeps "/", and a kept one holds
 * and checks /api/me again, as the session may have ended meanwhile; otherwise "/" is the sign-in's.
 */
function keepLanding(event: PopStateEvent | PageTransitionEvent) {
  if ("persisted" in event && !event.persisted) {
    return;
  }
  if (atLanding()) {
    if (window.location.pathname !== ROUTE_PATHS.home) {
      window.history.replaceState({}, "", ROUTE_PATHS.home);
    }
    if ("persisted" in event) {
      setLanding({ at: ROUTE_PATHS.home, menu: [] }, true);
    }
  } else if (window.location.pathname === ROUTE_PATHS.home) {
    window.history.replaceState({}, "", ROUTE_PATHS.signIn);
  }
}

/** Signed in on the app host: the landing takes the sign-in's place, in this page and its history entry. */
export function showLanding({ menu }: { menu: readonly MenuItem[] }) {
  setLanding({ at: ROUTE_PATHS.home, menu });
  if (window.location.pathname !== ROUTE_PATHS.home) {
    window.history.replaceState({}, "", ROUTE_PATHS.home);
  }
  document.title = ROUTE_TITLES.home;
}

/** Signed out, or the check at load found no account in time: the sign-in, in place. */
export function leaveLanding() {
  setLanding(null);
  if (window.location.pathname !== ROUTE_PATHS.signIn) {
    window.history.replaceState({}, "", ROUTE_PATHS.signIn);
  }
  document.title = ROUTE_TITLES.signIn;
}
