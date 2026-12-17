import { SITE_NAME } from "../../server/site.js";
import { theme } from "./theme";

/** The public site's home: a stub to replace, with the way to the sign-in. */
export function PublicHome({ signIn }: { signIn: string }) {
  return (
    <main className={theme.main}>
      <h1 className={theme.heading}>{SITE_NAME}</h1>
      <p className={theme.text}>This is the public home page. Replace this text with the site's own.</p>
      <p>
        <a href={signIn} className={theme.link}>
          Sign in
        </a>
      </p>
    </main>
  );
}
