import type { ComponentType } from "react";
import type { HostRole } from "./hosts";
import { homeHref, type PublicRoute, type Route, signInHref } from "./router";
import { LandingChrome } from "./ui/landing/LandingChrome";
import { useLandingRechecks } from "./ui/landing/landing";
import { PublicHome } from "./ui/PublicHome";
import { SignInScreen } from "./ui/signIn/SignInScreen";
import { theme } from "./ui/theme";

/** The sign-in, which on an app host is also the landing; keyed on the landing's rechecks, so a page the browser kept checks /api/me again. */
function SignInPage({ host }: { host: HostRole }) {
  const rechecks = useLandingRechecks();
  return (
    <>
      <LandingChrome home={homeHref(host)} />
      <main className={theme.signInMain}>
        <SignInScreen key={rechecks} />
      </main>
    </>
  );
}

/** Each public page's component, by its route in router.ts's PUBLIC_PAGES; `signIn` is the sign-in's address. */
const PUBLIC_VIEWS: Record<PublicRoute, ComponentType<{ signIn: string }>> = { home: PublicHome };

/** What `route` shows on `host`: an app host has only the sign-in and its landing, a site host only the public pages. */
export default function App({ host, route }: { host: HostRole; route: Route }) {
  const PublicPage = PUBLIC_VIEWS[route === "signIn" ? "home" : route];
  return (
    <div className={theme.page}>
      {host.role === "app" || (host.role === "single" && route === "signIn") ? (
        <SignInPage host={host} />
      ) : (
        <PublicPage signIn={signInHref(host)} />
      )}
    </div>
  );
}
