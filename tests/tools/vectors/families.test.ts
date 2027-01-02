import assert from "node:assert/strict";
import { createHash, createHmac, scryptSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { test } from "node:test";
import { isValidIP, normalizeIP } from "@better-auth/core/utils/ip";
import { base32 } from "@better-auth/utils/base32";
import { base64Url } from "@better-auth/utils/base64";
import { createHash as betterAuthHash } from "@better-auth/utils/hash";
import { createAuthEndpoint } from "better-auth/api";
import { symmetricDecrypt, verifyPassword } from "better-auth/crypto";
import { google } from "better-auth/social-providers";
import * as z from "zod";

const vector = (name: string) => JSON.parse(readFileSync(new URL(`../../../contract/vectors/${name}`, import.meta.url), "utf8"));

/** Better Auth's hashed verification identifier, as its default key hasher makes it. */
async function hashed(identifier: string) {
  const digest = await betterAuthHash("SHA-256").digest(new TextEncoder().encode(identifier));
  return base64Url.encode(new Uint8Array(digest), { padding: false });
}

/** A signed cookie's value as a Better Auth endpoint reads it, or null when refused. */
async function readSigned(cookie: string, secret: string) {
  const endpoint = createAuthEndpoint("/read", { method: "GET" }, async (ctx) => ({ value: await ctx.getSignedCookie("c", secret) }));
  return (await endpoint({ headers: new Headers({ cookie: `c=${cookie}` }), context: {} })).value;
}

/** The ID-token payload Better Auth's Google provider reads; it throws when the token doesn't decode. */
async function googlePayload(idToken: string) {
  const info = await google({ clientId: "contract", clientSecret: "contract" }).getUserInfo({ idToken });
  return info?.data;
}

/** RFC 4226's HOTP, for checking the TOTP codes without Better Auth. */
function hotp(key: Buffer, step: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", key).update(counter).digest();
  const offset = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** Strict JSON with exactly `keys`, written in that order: the writer's form. */
function inWriterForm(value: string, keys: string[]) {
  const parsed = JSON.parse(value);
  return JSON.stringify(parsed) === value && JSON.stringify(Object.keys(parsed)) === JSON.stringify(keys.filter((key) => key in parsed));
}

test("password: Better Auth verifies each stored hash, the salt is used as text, and NFKC is the runtime's", async () => {
  const { cases, params } = vector("password.json");
  assert.deepEqual(params, { N: 16384, r: 16, p: 1, dkLen: 64 });
  for (const { password, nfkc, salt, stored } of cases) {
    assert.match(salt, /^[0-9a-f]{32}$/);
    assert.equal(nfkc, password.normalize("NFKC"));
    assert.ok(await verifyPassword({ hash: stored, password }), password);
    assert.ok(!(await verifyPassword({ hash: stored, password: `${password}x` })), password);
    const decodedSalt = scryptSync(nfkc, Buffer.from(salt, "hex"), 64, { N: 16384, r: 16, p: 1, maxmem: 64 * 1024 * 1024 }).toString("hex");
    assert.notEqual(`${salt}:${decodedSalt}`, stored);
  }
  assert.ok(cases.some(({ password, nfkc }: { password: string; nfkc: string }) => password !== nfkc));
});

test("encryption: Better Auth decrypts each case, the layout is nonce, ciphertext, tag, and the refused ones fail", async () => {
  const { secret, key, cases, refused } = vector("encryption.json");
  assert.equal(key, createHash("sha256").update(secret).digest("hex"));
  for (const { plaintext, nonce, stored } of cases) {
    assert.equal(await symmetricDecrypt({ key: secret, data: stored }), plaintext);
    assert.match(stored, /^[0-9a-f]+$/);
    assert.equal(stored.length, 2 * (24 + Buffer.byteLength(plaintext) + 16));
    assert.ok(stored.startsWith(nonce) && nonce.length === 48);
  }
  assert.equal(new Set(cases.map(({ nonce }: { nonce: string }) => nonce)).size, cases.length);
  for (const { stored } of refused) await assert.rejects(symmetricDecrypt({ key: secret, data: stored }));
});

test("cookie signature: a Better Auth endpoint reads every accepted value and refuses the rest", async () => {
  const { secret, accepted, otherSpellings, refused } = vector("cookie-signature.json");
  for (const { value, cookie, signature } of accepted) {
    assert.equal(await readSigned(cookie, secret), value);
    assert.equal(decodeURIComponent(cookie), `${value}.${signature}`);
    assert.equal(signature, createHmac("sha256", secret).update(value).digest("base64"));
  }
  const spellings = new Set<string>();
  for (const { value, cookie } of otherSpellings) {
    assert.equal(await readSigned(cookie, secret), value);
    const signature = decodeURIComponent(cookie).slice(value.length + 1);
    assert.notEqual(signature, accepted[0].signature);
    assert.deepEqual(Buffer.from(signature, "base64"), createHmac("sha256", secret).update(value).digest());
    spellings.add(signature);
  }
  assert.equal(spellings.size, 3);
  for (const { cookie, reason } of refused) assert.ok(!(await readSigned(cookie, secret)), reason);
});

/** An account's tag, under the epoch's own key. */
const knownBrowserTagOf = (secret: string, epoch: number, email: string) =>
  createHmac("sha256", createHmac("sha256", secret).update(`known-browser:${epoch}`).digest()).update(email).digest("base64url");

type KnownBrowserCase = { name: string; cookieHeader: string; now: number; epoch: number; email: string; signIn: string[] | null; social: string[] | null };
type RemintCase = {
  name: string;
  cookieHeader: string;
  now: number;
  epoch: number;
  maxAgeDays: number;
  maxAge: number;
  email: string;
  drawn: string;
  kept: boolean;
  deviceId: string;
  value: string;
  cookie: string;
};

/** The account and device of the cookie a reader takes from this Cookie header at this epoch, by the rule written again. */
async function knownBrowserIn(cookieHeader: string, name: string, secret: string, now: number, epoch: number) {
  const sent = cookieHeader.split(";").flatMap((part) => {
    const at = part.indexOf("=");
    return at > 0 && part.slice(0, at).trim() === name ? [part.slice(at + 1).trim()] : [];
  });
  if (sent.length !== 1) return undefined;
  // The signature as a Better Auth endpoint checks it.
  const value = await readSigned(sent[0], secret);
  const parts = typeof value === "string" ? /^([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{22})\.([1-9][0-9]{12})\.([1-9][0-9]{0,8})$/.exec(value) : null;
  if (!parts || now >= Number(parts[3]) || Number(parts[4]) !== epoch) return undefined;
  return { tag: parts[1], deviceId: parts[2] };
}

const lower = (email: string) => email.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/** The keys a request with this Cookie header and body email counts against, in order. */
async function knownBrowserKeys({ cookieHeader, now, epoch, email }: KnownBrowserCase, name: string, secret: string) {
  const browser = await knownBrowserIn(cookieHeader, name, secret, now, epoch);
  if (!browser) return { signIn: null, social: null };
  const hourEnd = (Math.floor(now / 3_600_000) + 1) * 3_600_000;
  // The reserve of the account and device, the account's share, then the cap on every reserve of the budget.
  const keys = (budget: string) => [`known|${budget}|${browser.tag}:${browser.deviceId}|${hourEnd}`, `known|${budget}|${browser.tag}|${hourEnd}`, `known|${budget}|all|${hourEnd}`];
  return { signIn: knownBrowserTagOf(secret, epoch, lower(email)) === browser.tag ? keys("/sign-in/email") : null, social: keys("/social") };
}

type Limits = {
  perMinute: number;
  perHour: number;
  perClientPerHour: number;
  knownBrowserPerHour: number;
  knownBrowserPerAccountPerHour: number;
  knownBrowserTotalPerHour: number;
};
type CountingCase = {
  name: string;
  budget: string;
  tag: string;
  deviceId: string;
  client: string;
  now: number;
  before: Record<string, number>;
  after: Record<string, number>;
  retryAfter: number | null;
};

/** The counts one try on a reserve leaves, and its wait, by class A's rule written again. */
function countTry({ budget, tag, deviceId, client, now, before }: CountingCase, limit: Limits) {
  const counts = new Map(Object.entries(before));
  const take = (key: string, max: number) => {
    const count = counts.get(key) ?? 0;
    if (count >= max) return false;
    counts.set(key, count + 1);
    return true;
  };
  const minuteEnd = (Math.floor(now / 60_000) + 1) * 60_000;
  const hourEnd = (Math.floor(now / 3_600_000) + 1) * 3_600_000;
  const reserve = `known|${budget}|${tag}:${deviceId}|${hourEnd}`;
  const account = `known|${budget}|${tag}|${hourEnd}`;
  const left = () => Object.fromEntries([...counts].filter(([, count]) => count > 0));
  const giveBack = (key: string) => counts.set(key, (counts.get(key) ?? 1) - 1);
  if (take(reserve, limit.knownBrowserPerHour)) {
    if (take(account, limit.knownBrowserPerAccountPerHour)) {
      if (take(`known|${budget}|all|${hourEnd}`, limit.knownBrowserTotalPerHour)) return { after: left(), retryAfter: null };
      giveBack(account);
    }
    giveBack(reserve);
  }
  const wait = (end: number) => Math.ceil((end - now) / 1000);
  const refused = !take(`client|${budget}|${client}|${hourEnd}`, limit.perClientPerHour)
    ? wait(hourEnd)
    : !take(`global|${budget}|minute|${minuteEnd}`, limit.perMinute)
      ? wait(minuteEnd)
      : !take(`global|${budget}|hour|${hourEnd}`, limit.perHour)
        ? wait(hourEnd)
        : null;
  return { after: left(), retryAfter: refused };
}

/** 16 bytes in base64url-nopad, spelled as base64url spells them. */
const isDeviceId = (id: string) => /^[A-Za-z0-9_-]{22}$/.test(id) && Buffer.from(id, "base64url").length === 16 && Buffer.from(id, "base64url").toString("base64url") === id;

test("known browser: each minted value is the tag, device, expiry and epoch, signed; the rule written again gives every case's keys, re-mint and counts", async () => {
  const { secret, otherSecret, name, valuePattern, minted, cases, remint, limits, counting } = vector("known-browser.json");
  assert.equal(name, "__Secure-acme.known_browser");
  for (const { email, deviceId, epoch, mintedAt, maxAgeDays, maxAge, tag, expiresAt, value, cookie } of minted) {
    assert.equal(email, email.toLowerCase());
    assert.equal(tag, knownBrowserTagOf(secret, epoch, email));
    assert.ok(isDeviceId(deviceId), deviceId);
    // Its holder reads the tag, so it must be no cookie's signature: not of the email, nor of the label and the email.
    const asSignature = Buffer.from(tag, "base64url").toString("base64");
    for (const signed of [email, `known-browser:${email}`, `known-browser:${epoch}${email}`]) {
      assert.equal(await readSigned(encodeURIComponent(`${signed}.${asSignature}`), secret), false, signed);
    }
    assert.equal(expiresAt, mintedAt + maxAgeDays * 86_400_000);
    assert.equal(maxAge, maxAgeDays * 86_400);
    assert.equal(value, `${tag}.${deviceId}.${expiresAt}.${epoch}`);
    assert.match(value, new RegExp(valuePattern));
    assert.equal(await readSigned(cookie, secret), value);
    assert.equal(await readSigned(cookie, otherSecret), false);
  }
  const owners = (minted as { email: string; deviceId: string; epoch: number; tag: string }[]).filter((item) => item.email === minted[0].email);
  // Two devices of one account share the tag; a new epoch gives the account a new one.
  assert.equal(new Set(owners.filter((item) => item.epoch === 1).map((item) => item.tag)).size, 1);
  assert.equal(new Set(owners.filter((item) => item.epoch === 1).map((item) => item.deviceId)).size, 2);
  const later = owners.find((item) => item.epoch === 2);
  assert.notEqual(later?.tag, minted[0].tag);
  // Nor does a device outlive its epoch: at epoch 2 no cookie of epoch 1 is valid to keep one from.
  assert.ok(!owners.some((item) => item.epoch === 1 && item.deviceId === later?.deviceId));
  for (const item of cases as KnownBrowserCase[]) {
    assert.deepEqual(await knownBrowserKeys(item, name, secret), { signIn: item.signIn, social: item.social }, item.name);
  }
  const names = (cases as KnownBrowserCase[]).map((item) => item.name);
  for (const kind of ["valid", "expired", "old epoch", "another epoch", "wrong signature", "wrong tag", "malformed", "sent twice"]) assert.ok(names.some((item) => item.startsWith(kind)), kind);
  assert.ok((cases as KnownBrowserCase[]).some((item) => item.signIn === null && item.social !== null), "a cookie only the social routes use");
  for (const item of remint as RemintCase[]) {
    const sent = await knownBrowserIn(item.cookieHeader, name, secret, item.now, item.epoch);
    const kept = sent !== undefined && sent.tag === knownBrowserTagOf(secret, item.epoch, lower(item.email));
    assert.equal(item.kept, kept, item.name);
    assert.equal(item.deviceId, kept ? sent?.deviceId : item.drawn, item.name);
    assert.ok(isDeviceId(item.drawn), item.name);
    assert.equal(item.maxAge, item.maxAgeDays * 86_400, item.name);
    assert.equal(item.value, `${knownBrowserTagOf(secret, item.epoch, item.email)}.${item.deviceId}.${item.now + item.maxAgeDays * 86_400_000}.${item.epoch}`, item.name);
    assert.equal(await readSigned(item.cookie, secret), item.value, item.name);
  }
  assert.ok((remint as RemintCase[]).some((item) => item.kept) && (remint as RemintCase[]).some((item) => !item.kept));
  // A device is kept at an epoch other than 1 too, so a writer that reads at a fixed epoch fails one.
  assert.ok((remint as RemintCase[]).some((item) => item.kept && item.epoch !== 1));
  for (const item of counting as CountingCase[]) {
    assert.equal(item.tag, minted[0].tag, item.name);
    assert.deepEqual(countTry(item, limits[item.budget]), { after: item.after, retryAfter: item.retryAfter }, item.name);
  }
  const kinds = (counting as CountingCase[]).map((item) => item.name);
  for (const kind of [
    "the reserve, the account's share and the cap have room",
    "the reserve used up",
    "the same account's second device",
    "the account's share used up",
    "another account's share used up",
    "the cap full",
    "social, the reserve used up",
    "social, the account's share used up",
    "social, the cap full",
  ]) {
    assert.ok(kinds.some((item) => item.startsWith(kind)), kind);
  }
  assert.ok((counting as CountingCase[]).some((item) => item.retryAfter !== null), "a try class A refuses");
});

const PENDING_KEYS = ["kind", "userId", "firstFactor", "tries", "setup"];

/** What a reader accepts as a pending row's value. */
function pendingValue(value: string) {
  if (!inWriterForm(value, PENDING_KEYS)) return false;
  const row = JSON.parse(value);
  const extra = Object.keys(row).filter((key) => !PENDING_KEYS.includes(key));
  const setupOk = row.kind === "setup" ? typeof row.setup?.secret === "string" && typeof row.setup?.backupCodes === "string" : row.setup === undefined;
  return (
    extra.length === 0 &&
    (row.kind === "code" || row.kind === "setup") &&
    typeof row.userId === "string" &&
    (row.firstFactor === "password" || row.firstFactor === "google") &&
    Number.isInteger(row.tries) &&
    row.tries >= 0 &&
    row.tries <= 5 &&
    setupOk
  );
}

test("pending rows: Better Auth's identifier hash, values a reader accepts, setup data that decrypts, and the refused ones", async () => {
  const { secret, identifierPattern, rows, plain, refusedIdentifiers, refusedValues } = vector("pending-rows.json");
  const pattern = new RegExp(identifierPattern);
  for (const { identifier, storedIdentifier, value } of rows) {
    assert.match(identifier, pattern);
    assert.equal(storedIdentifier, await hashed(identifier));
    assert.ok(pendingValue(value), value);
    const row = JSON.parse(value);
    if (row.setup) {
      assert.equal(await symmetricDecrypt({ key: secret, data: row.setup.secret }), plain.secret);
      assert.deepEqual(JSON.parse(await symmetricDecrypt({ key: secret, data: row.setup.backupCodes })), plain.backupCodes);
    }
  }
  for (const identifier of refusedIdentifiers) assert.doesNotMatch(identifier, pattern);
  for (const { value, reason } of refusedValues) assert.ok(!pendingValue(value), reason);
  for (const code of plain.backupCodes) assert.match(code, /^[A-Za-z0-9]{5}-[A-Za-z0-9]{5}$/);
  assert.equal(plain.backupCodes.length, 10);
});

const INVITE_KEYS = ["kind", "inviteKind", "email", "role", "createdAt", "wrongCodes", "setup"];

/** What a reader accepts as an invite row's value. */
function inviteValue(value: string) {
  if (!inWriterForm(value, INVITE_KEYS)) return false;
  const row = JSON.parse(value);
  const setupOk = row.setup === undefined || (typeof row.setup.secret === "string" && typeof row.setup.backupCodes === "string");
  return (
    Object.keys(row).every((key) => INVITE_KEYS.includes(key)) &&
    row.kind === "invite" &&
    ["operator", "self", "owner"].includes(row.inviteKind) &&
    typeof row.email === "string" &&
    typeof row.role === "string" &&
    Number.isSafeInteger(row.createdAt) &&
    Number.isInteger(row.wrongCodes) &&
    row.wrongCodes >= 0 &&
    row.wrongCodes <= 5 &&
    setupOk
  );
}

test("invite rows: tokens, Better Auth's identifier hash, links, values a reader accepts, and the refused ones", async () => {
  const { secret, tokenPattern, rows, plain, refusedValues } = vector("invite-rows.json");
  for (const { token, identifier, storedIdentifier, link, value } of rows) {
    assert.match(token, new RegExp(tokenPattern));
    assert.equal(identifier, `invite:${token}`);
    assert.equal(storedIdentifier, await hashed(identifier));
    assert.equal(link, `https://acme.example/sign-in#invite=${token}`);
    assert.ok(inviteValue(value), value);
    assert.ok(value.startsWith('{"kind":"invite",'));
    const row = JSON.parse(value);
    if (row.setup) assert.equal(await symmetricDecrypt({ key: secret, data: row.setup.secret }), plain.secret);
  }
  for (const { value, reason } of refusedValues) assert.ok(!inviteValue(value), reason);
});

test("otpauth: both issuer parts percent-encoded, the base32 of the key the stored secret gives, and TOTP codes RFC 6238 agrees with", () => {
  const { uris, codes } = vector("otpauth.json");
  /** The HMAC key a stored secret gives: after base32: the bytes the rest decodes to, else its UTF-8. */
  const keyOf = (stored: string) => (stored.startsWith("base32:") ? Buffer.from(base32.decode(stored.slice(7).toUpperCase())) : Buffer.from(stored, "utf8"));
  for (const { issuer, email, secret, uri } of uris) {
    assert.match(secret, /^([a-zA-Z0-9_-]{32}|base32:[a-z2-7]{32})$/);
    const url = new URL(uri);
    assert.equal(url.protocol, "otpauth:");
    assert.equal(url.host, "totp");
    assert.equal(decodeURIComponent(url.pathname.slice(1)), `${issuer}:${email}`);
    assert.equal(url.pathname.slice(1), `${encodeURIComponent(issuer)}:${encodeURIComponent(email)}`);
    assert.ok(uri.includes(`?secret=`) && uri.includes(`&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`), uri);
    assert.match(url.searchParams.get("secret") ?? "", /^[A-Z2-7]+$/);
    assert.deepEqual(Buffer.from(base32.decode(url.searchParams.get("secret") ?? "")), keyOf(secret), secret);
    assert.doesNotMatch(uri, /\+/);
  }
  assert.ok(uris.some(({ issuer }: { issuer: string }) => issuer.includes(" ")) && uris.some(({ issuer }: { issuer: string }) => issuer.includes("&")));
  assert.ok(uris.some(({ secret }: { secret: string }) => secret.startsWith("base32:")), "a base32: secret's URI");
  for (const { stored, time, step, code } of codes) {
    const key = keyOf(stored);
    assert.equal(step, Math.floor(time / 30_000));
    assert.equal(code, hotp(key, step), `${stored} at ${time}`);
  }
  assert.deepEqual(
    codes.slice(0, 4).map(({ code }: { code: string }) => code),
    ["287082", "081804", "005924", "279037"],
  );
  const base32Codes = codes.filter(({ stored }: { stored: string }) => stored.startsWith("base32:"));
  assert.ok(base32Codes.some(({ stored }: { stored: string }) => /[a-z]/.test(stored.slice(7))) && base32Codes.every(({ code }: { code: string }) => code === codes[0].code));
});

test("ip-normalize: Better Auth's normalizeIP agrees on every address it accepts, and forwarded picks the hops-th from the right", () => {
  const { addresses, forwarded } = vector("ip-normalize.json");
  // Node and Better Auth take a zone id; the contract doesn't.
  const strict = new Set(["fe80::1%eth0"]);
  for (const { input, canonical, subnet } of addresses) {
    if (canonical === null) {
      assert.equal(subnet, null);
      assert.ok(isIP(input) === 0 || strict.has(input), input);
      continue;
    }
    assert.ok(isValidIP(input), input);
    assert.equal(normalizeIP(input, { ipv6Subnet: 128 }), canonical, input);
    assert.equal(normalizeIP(canonical, { ipv6Subnet: 64 }), subnet, input);
    assert.match(canonical, /^([0-9]{1,3}(\.[0-9]{1,3}){3}|[0-9a-f]{4}(:[0-9a-f]{4}){7})$/);
  }
  const canonicalOf = new Map<string, string | null>(addresses.map(({ input, canonical }: { input: string; canonical: string | null }) => [input, canonical]));
  for (const { hops, socket = null, forwardedFor = [], client, key } of forwarded) {
    let picked: string | null;
    if (hops === 0) picked = socket;
    else {
      const entries = forwardedFor.length === 0 ? [] : forwardedFor.join(",").split(",").map((entry: string) => entry.replace(/^[ \t]+|[ \t]+$/g, ""));
      picked = entries.length >= hops ? entries[entries.length - hops] : null;
    }
    const expected = picked === null ? null : canonicalOf.has(picked) ? (canonicalOf.get(picked) ?? null) : isIP(picked) ? normalizeIP(picked, { ipv6Subnet: 128 }) : null;
    assert.equal(client, expected, JSON.stringify({ hops, socket, forwardedFor }));
    assert.equal(key, `${client === null ? "no-trusted-ip" : normalizeIP(client, { ipv6Subnet: 64 })}|/sign-in/email`);
  }
});

const LISTED = ["code", "state", "error", "error_description", "scope", "authuser", "prompt", "hd", "iss"];

/** The callback query reader, written again from its rule. */
function readQuery(raw: string) {
  if (raw.length > 4096) return null;
  const params: Record<string, string> = {};
  for (const part of raw.split("&")) {
    if (part === "") continue;
    const at = part.indexOf("=");
    const key = at === -1 ? part : part.slice(0, at);
    if (!LISTED.includes(key)) continue;
    if (key in params) return null;
    try {
      params[key] = decodeURIComponent((at === -1 ? "" : part.slice(at + 1)).replaceAll("+", " "));
    } catch {
      return null;
    }
  }
  if (!("code" in params) && !("error" in params)) return null;
  return { params, use: "error" in params ? "error" : "code" };
}

test("callback query: the rule, written again, gives every case, and URLSearchParams agrees on the values", () => {
  const { cases } = vector("callback-query.json");
  for (const item of cases) {
    const read = readQuery(item.raw);
    if (item.invalid) {
      assert.equal(read, null, item.reason);
      continue;
    }
    assert.deepEqual(read, { params: item.params, use: item.use }, item.raw.slice(0, 80));
    const plain = new URLSearchParams(item.raw);
    for (const [key, value] of Object.entries(item.params)) assert.equal(plain.get(key), value, key);
  }
  assert.ok(cases.some((item: { raw: string; invalid: boolean }) => item.raw.length === 4096 && !item.invalid));
  assert.ok(cases.some((item: { raw: string; invalid: boolean }) => item.raw.length === 4097 && item.invalid));
});

type Context = { flow: string; invite: boolean; hostedDomain: string | null; anyVerifiedEmail: boolean };

/** The claim checks, written again from their rule. */
function checkClaims(claims: Record<string, unknown>, context: Context) {
  const email = claims.email;
  if (typeof email !== "string" || email === "") return "unsupported_email";
  if (claims.email_verified !== true) return "email_not_verified";
  if (!/^[\x21-\x7e]+$/.test(email) || !z.email().safeParse(email).success) return "unsupported_email";
  if (context.hostedDomain !== null && claims.hd !== context.hostedDomain) return "wrong_domain";
  if (typeof claims.sub !== "string" || !/^[\x21-\x7e]{1,255}$/.test(claims.sub)) return "oauth_failed";
  if (context.flow === "create-user" && !context.invite && !context.anyVerifiedEmail) {
    const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
    const carriesHd = typeof claims.hd === "string" && claims.hd !== "";
    if (domain !== "gmail.com" && domain !== "googlemail.com" && !carriesHd) return "signup_disabled";
  }
  return "ok";
}

test("google claims: the checks, written again, give every case; Better Auth's Google provider decodes exactly the ID tokens that aren't server_error", async () => {
  const { claims, idTokens } = vector("google-claims.json");
  for (const { name, claims: payload, context, result } of claims) assert.equal(checkClaims(payload, context), result, name);
  const results = new Set<string>(claims.map(({ result }: { result: string }) => result));
  for (const code of ["ok", "email_not_verified", "unsupported_email", "wrong_domain", "oauth_failed", "signup_disabled"]) assert.ok(results.has(code), code);
  // Every refusal is a fragment case of errors.json, so it has a fragment code and a message.
  const fragmentCases = JSON.parse(readFileSync(new URL("../../../contract/errors.json", import.meta.url), "utf8")).fragments.cases;
  for (const result of results) assert.ok(result === "ok" || result in fragmentCases, result);
  for (const { result } of idTokens as { result: string }[]) assert.ok(result === "claims" || result in fragmentCases, result);
  for (const { name, idToken, result, claims: payload } of idTokens) {
    if (result === "server_error") await assert.rejects(googlePayload(idToken), name);
    else assert.deepEqual(await googlePayload(idToken), payload, name);
  }
});

/** The new-email rule, written again from its words. */
function isNewEmail(email: string) {
  if (email.length > 254 || !z.email().safeParse(email).success) return false;
  const at = email.indexOf("@");
  const labels = email.slice(at + 1).split(".");
  return at <= 64 && labels.slice(0, -1).every((label) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label)) && /^[A-Za-z]{2,63}$/.test(labels.at(-1) ?? "");
}

test("email: zod gives every account-rule result, the new-email rule written again gives the rest, and only plain ASCII passes", () => {
  const { cases } = vector("email.json");
  for (const { email, account, newEmail, why } of cases) {
    assert.equal(z.email().safeParse(email).success, account, why);
    assert.equal(isNewEmail(email), newEmail, why);
    if (account) assert.match(email, /^[\x21-\x7e]+$/, why);
  }
  assert.ok(cases.some(({ account, newEmail }: { account: boolean; newEmail: boolean }) => account && !newEmail));
  assert.ok(cases.some(({ email, newEmail }: { email: string; newEmail: boolean }) => newEmail && email.length === 254));
});

test("config cases: V9 exactly where owner.email or alerts.to fails the new-email rule written again", () => {
  type Case = { id: string; input: { file: { owner?: { email?: string }; alerts?: { to?: string } }; env: Record<string, string> }; ts: { problems: string[] } | null; kotlin: { problems: string[] } | null };
  const { cases } = JSON.parse(readFileSync(new URL("../../../contract/config/cases.json", import.meta.url), "utf8")) as { cases: Case[] };
  let refused = 0;
  for (const { id, input, ts, kotlin } of cases) {
    const emails = [input.env.LOCKSMITH_OWNER_EMAIL, input.env.LOCKSMITH_ALERT_TO, input.file.owner?.email, input.file.alerts?.to].filter((email) => email !== undefined);
    const v9 = emails.some((email) => !isNewEmail(email));
    for (const expect of [ts, kotlin]) if (expect !== null) assert.equal(expect.problems.includes("V9"), v9, id);
    if (v9) refused += 1;
  }
  assert.ok(refused >= 4, String(refused));
});

test("surrogate refusal: refused exactly when the string holds U+FFFD or doesn't survive UTF-8", () => {
  const { cases } = vector("surrogate-refusal.json");
  for (const { name, utf16, refused } of cases) {
    const value = String.fromCharCode(...utf16);
    // TextEncoder writes U+FFFD for a lone surrogate, so only a well-formed string comes back as it went in.
    assert.equal(refused, value.includes("\uFFFD") || new TextDecoder().decode(new TextEncoder().encode(value)) !== value, name);
  }
});
