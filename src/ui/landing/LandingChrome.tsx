import { useSyncExternalStore } from "react";
import { SITE_NAME } from "../../../server/site.js";
import { shownRegistration, subscribeRegistration } from "../signIn/inviteToken";
import { theme } from "../theme";
import { useLanding } from "./landing";

/**
 * The bar over the sign-in and the landing: the site's name, linking to `home` except while a registration
 * is held, since leaving would lose it; then the landing's menu once /api/me sends it.
 */
export function LandingChrome({ home }: { home: string }) {
  const menu = useLanding()?.menu ?? [];
  const registering = useSyncExternalStore(subscribeRegistration, shownRegistration) !== null;
  return (
    <header className={theme.header}>
      <div className={theme.headerRow}>
        {registering ? (
          <span className={theme.siteName}>{SITE_NAME}</span>
        ) : (
          <a href={home} className={theme.siteName}>
            {SITE_NAME}
          </a>
        )}
        {menu.length > 0 && (
          <nav aria-label="Menu">
            <ul className={theme.menu}>
              {menu.map((item) => (
                <li key={item.path}>
                  <a href={item.path} className={theme.menuLink}>
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </div>
    </header>
  );
}
