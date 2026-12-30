import { createHmac, timingSafeEqual } from "node:crypto";
import * as z from "zod";

/** A browser that signed in before spends its account's own reserve (contract/CONTRACT.md, Known browsers), at the contract's defaults. */
export const KNOWN_BROWSER_COOKIE = "known_browser";
export const KNOWN_BROWSER_MAX_AGE_DAYS = 30;

const DAY = 86_400_000;
const VALUE = /^([A-Za-z0-9_-]{43})\.([1-9][0-9]{12})$/;
const SIGNATURE = /^[A-Za-z0-9+/]{43}=$/;

const asciiLower = (email: string) => email.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/** The account's tag: which account a cookie is for, which only the secret's holder can tell. */
export const accountTag = (secret: string, email: string) =>
  createHmac("sha256", secret).update(`known-browser:${asciiLower(email)}`).digest("base64url");

/** The cookie's value, before it is signed: the account's tag and when the cookie expires. */
export const knownBrowserValue = (secret: string, email: string, now: number) =>
  `${accountTag(secret, email)}.${now + KNOWN_BROWSER_MAX_AGE_DAYS * DAY}`;

/** The cookie's value when the Cookie header names it exactly once, read as better-call reads a value. */
function sentOnce(cookieHeader: string | undefined, name: string) {
  const sent = (cookieHeader ?? "").split(";").flatMap((part) => {
    const at = part.indexOf("=");
    return at > 0 && part.slice(0, at).trim() === name ? [part.slice(at + 1).trim()] : [];
  });
  if (sent.length !== 1) {
    return undefined;
  }
  const raw = sent[0].startsWith('"') ? sent[0].slice(1, -1) : sent[0];
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** The tag of a valid known_browser cookie: sent once, signed with the secret, well formed and unexpired. Read with no database. */
export function knownBrowserTag(cookieHeader: string | undefined, name: string, secret: string, now: number) {
  const cookie = sentOnce(cookieHeader, name);
  const dot = cookie?.lastIndexOf(".") ?? -1;
  if (cookie === undefined || dot < 1 || !SIGNATURE.test(cookie.slice(dot + 1))) {
    return undefined;
  }
  const value = cookie.slice(0, dot);
  const expected = createHmac("sha256", secret).update(value).digest();
  if (!timingSafeEqual(Buffer.from(cookie.slice(dot + 1), "base64"), expected)) {
    return undefined;
  }
  const parts = value.match(VALUE);
  return parts && now < Number(parts[2]) ? parts[1] : undefined;
}

/** Whether the sign-in body's email is the tag's account, once the email passes the account email rule. */
export function isTagOf(tag: string, secret: string, email: unknown) {
  if (typeof email !== "string" || !z.email().safeParse(email).success) {
    return false;
  }
  return timingSafeEqual(Buffer.from(tag), Buffer.from(accountTag(secret, email)));
}
