import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookieValues } from "./cookieHeader.js";

/** A browser that signed in before spends the reserve of its account and device (contract/CONTRACT.md, Known browsers), at the contract's defaults. */
export const KNOWN_BROWSER_COOKIE = "known_browser";
export const KNOWN_BROWSER_MAX_AGE_DAYS = 30;

/** What signs and tags the cookie: the secret, and the epoch, which revokes every cookie of an older one. */
export type KnownBrowserKeys = { secret: string; epoch: number };
/** The account a valid cookie is for, as its tag, and the device it was minted on. */
export type KnownBrowser = { tag: string; deviceId: string };

const DAY = 86_400_000;
const VALUE = /^([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{22})\.([1-9][0-9]{12})\.([1-9][0-9]{0,8})$/;
const SIGNATURE = /^[A-Za-z0-9+/]{43}=$/;

const asciiLower = (email: string) => email.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/** Which account a cookie is for, under a key of its own for each epoch, so no tag is a cookie signature; without the secret no one can work out an email's tag. */
export const accountTag = ({ secret, epoch }: KnownBrowserKeys, email: string) =>
  createHmac("sha256", createHmac("sha256", secret).update(`known-browser:${epoch}`).digest()).update(asciiLower(email)).digest("base64url");

/** A device id for a browser that gets a new one: 16 random bytes. */
export const newDeviceId = () => randomBytes(16).toString("base64url");

/** The cookie's value, before it is signed: the account's tag, the device, when the cookie expires, and the epoch. */
export const knownBrowserValue = (keys: KnownBrowserKeys, email: string, deviceId: string, now: number) =>
  `${accountTag(keys, email)}.${deviceId}.${now + KNOWN_BROWSER_MAX_AGE_DAYS * DAY}.${keys.epoch}`;

/** The account and device of a valid known_browser cookie: sent once, signed with the secret, well formed, unexpired and of this epoch. Read with no database. */
export function knownBrowserOf(cookieHeader: string | undefined, name: string, keys: KnownBrowserKeys, now: number): KnownBrowser | undefined {
  const sent = cookieValues(cookieHeader, name);
  // A name sent twice is no cookie.
  const cookie = sent.length === 1 ? sent[0] : "";
  const dot = cookie.lastIndexOf(".");
  if (dot < 1 || !SIGNATURE.test(cookie.slice(dot + 1))) {
    return undefined;
  }
  const value = cookie.slice(0, dot);
  const expected = createHmac("sha256", keys.secret).update(value).digest();
  if (!timingSafeEqual(Buffer.from(cookie.slice(dot + 1), "base64"), expected)) {
    return undefined;
  }
  const parts = value.match(VALUE);
  return parts && now < Number(parts[3]) && parts[4] === String(keys.epoch) ? { tag: parts[1], deviceId: parts[2] } : undefined;
}

/** Whether the email is the tag's account. One the account email rule refuses never is: every tag is of an email it passed. */
function isTagOf(tag: string, keys: KnownBrowserKeys, email: unknown) {
  if (typeof email !== "string") {
    return false;
  }
  return timingSafeEqual(Buffer.from(tag), Buffer.from(accountTag(keys, email)));
}

/** A valid known_browser cookie of the email's account: the one R4's reserve takes, and the one a mint keeps the device of. */
export function knownBrowserFor(cookieHeader: string | undefined, name: string, keys: KnownBrowserKeys, now: number, email: unknown): KnownBrowser | undefined {
  const browser = knownBrowserOf(cookieHeader, name, keys, now);
  return browser !== undefined && isTagOf(browser.tag, keys, email) ? browser : undefined;
}
