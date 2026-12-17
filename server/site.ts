// The site's name and its two hosts: the one place to change them (`npm run site:configure`, which also
// rewrites vercel.json's host rules; a test fails if the two disagree). No imports: the server, the
// scripts, the page, vite.config.ts and the tests all read this file.

/** Shown in page titles, the authenticator entry's issuer and the owner's alert emails. */
export const SITE_NAME = "TheTemplate";

/** The public site's host. */
export const SITE_HOST = "www.example.com";

/** The sign-in host: sign-in, the landing and the private pages. Its https origin is BETTER_AUTH_URL. */
export const APP_HOST = "app.example.com";
