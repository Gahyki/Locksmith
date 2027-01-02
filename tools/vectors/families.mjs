// The vector families of contract/vectors/. Every salt, token, identifier, secret, code and time below is a
// literal. The only value drawn at run time is the nonce of Better Auth's encryption, pinned by withPinnedRandom.
import { createHash, createHmac, scryptSync } from "node:crypto";
import { base32 } from "@better-auth/utils/base32";
import { createOTP } from "@better-auth/utils/otp";
import { createAuthEndpoint } from "better-auth/api";
import { symmetricEncrypt } from "better-auth/crypto";
import * as z from "zod";
import { base64url, sha256 } from "./canonical.mjs";
import { canonical as canonicalIp, clientAddress, subnet } from "./ip.mjs";
import { withPinnedRandom } from "./pinnedRandom.mjs";
import { BETTER_AUTH, BETTER_CALL, ZOD } from "./versions.mjs";

/** The secret every stored-format vector is signed or encrypted with. */
export const SECRET = "contract-vector-secret-0123456789-abcdef";

/** @param {string} value */
const hashedIdentifier = (value) => base64url(sha256(value));

/** @param {string} seed @param {string} data */
const encrypt = (seed, data) => withPinnedRandom(seed, () => symmetricEncrypt({ key: SECRET, data }));

const SCRYPT = { N: 16384, r: 16, p: 1, dkLen: 64 };

/** Better Auth's stored password: scrypt over UTF-8 of NFKC(password), the salt's hex text used as UTF-8. */
export function passwordVectors() {
  const cases = [
    { password: "correct horse battery staple", salt: "4f1c2a9e7b3d5c8a0e6f1b2d3c4a5e6f" },
    { password: "ﬁx Ⅷ ｆｕｌｌｗｉｄｔｈ ½", salt: "9a8b7c6d5e4f30211203f4e5d6c7b8a9" },
    { password: "Kelvin \u212A and Angstrom \u212B", salt: "00112233445566778899aabbccddeeff" },
    { password: "Unicode 17 \uA7F1 becomes S", salt: "ffeeddccbbaa99887766554433221100" },
    { password: "outside the BMP: \u{1F511}\u{1D400}", salt: "0f1e2d3c4b5a69788796a5b4c3d2e1f0" },
  ];
  return {
    description:
      `Better Auth ${BETTER_AUTH}'s scrypt password hash. key = scrypt(UTF-8 of NFKC(password), UTF-8 of the 32-character hex salt text, N=16384, r=16, p=1, dkLen=64); stored is \`<salt>:<hex key>\`. The salt is never hex-decoded.`,
    params: SCRYPT,
    cases: cases.map(({ password, salt }) => {
      const nfkc = password.normalize("NFKC");
      const key = scryptSync(nfkc, salt, SCRYPT.dkLen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 128 * SCRYPT.N * SCRYPT.r * 2 });
      return { password, nfkc, salt, stored: `${salt}:${key.toString("hex")}` };
    }),
  };
}

/** Better Auth's encryption: XChaCha20-Poly1305 under SHA-256(secret), stored as hex of nonce ‖ ciphertext ‖ tag. */
export async function encryptionVectors() {
  const plaintexts = ["", "x", "Tq7mR2xV9pLk4sWz8nB1cY6dF3gH5jK0", "pässwörd ✓ \u{1F511}", JSON.stringify(BACKUP_CODES)];
  const cases = [];
  for (const [index, plaintext] of plaintexts.entries()) {
    const stored = await encrypt(`encryption/${index}`, plaintext);
    cases.push({ plaintext, nonce: stored.slice(0, 48), stored });
  }
  return {
    description:
      `Better Auth ${BETTER_AUTH}'s symmetricEncrypt with a plain string secret: key = SHA-256(UTF-8 secret); stored = lowercase hex of the 24-byte nonce, the ciphertext and the 16-byte tag, so its length is 2 × (40 + UTF-8 length). A \`$ba$\` envelope is refused (V11). The nonces here are pinned; a writer draws a fresh one.`,
    secret: SECRET,
    key: sha256(SECRET).toString("hex"),
    cases,
    refused: [
      { stored: `$ba$1$${cases[2].stored}`, reason: "a $ba$ envelope, which only BETTER_AUTH_SECRETS or options.secrets write" },
      { stored: cases[2].stored.slice(0, -2), reason: "a cut tag" },
      { stored: `${cases[2].stored.slice(0, 60)}${cases[2].stored[60] === "0" ? "1" : "0"}${cases[2].stored.slice(61)}`, reason: "one changed ciphertext digit" },
    ],
  };
}

const TOTP_SECRET = "Tq7mR2xV9pLk4sWz8nB1cY6dF3gH5jK0";
const BACKUP_CODES = [
  "a1b2c-d3e4f",
  "G5h6J-k7L8m",
  "n9P0q-R1s2T",
  "u3V4w-X5y6Z",
  "7a8B9-c0D1e",
  "F2g3H-4i5J6",
  "k7L8m-9N0o1",
  "P2q3R-s4T5u",
  "6V7w8-X9y0Z",
  "aB1cD-2eF3g",
];

/**
 * A signed cookie's Set-Cookie value, from an endpoint of Better Auth's own, so it is signed the way its routes sign theirs.
 * @param {string} value @param {string} secret
 */
async function signed(value, secret) {
  const endpoint = createAuthEndpoint("/sign", { method: "GET" }, async (ctx) => {
    await ctx.setSignedCookie("c", value, secret);
    return null;
  });
  const { headers } = await endpoint({ returnHeaders: true, context: {} });
  return (headers.get("set-cookie") ?? "").slice(2).split(";")[0];
}

/** A signed cookie value as Set-Cookie carries it: encodeURIComponent(value + "." + base64(HMAC-SHA256(secret, value))). */
export async function cookieSignatureVectors() {
  const values = ["S3ss10nT0kenAbCdEfGhIjKlMnOpQrSt", "pending:Pq7Rs8Tu9Vw0Xy1Za2Bc", "St4te-Value_0123456789abcdefghij", "with.a.dot"];
  const accepted = [];
  for (const value of values) {
    const cookie = await signed(value, SECRET);
    const decoded = decodeURIComponent(cookie);
    accepted.push({ value, cookie, signature: decoded.slice(decoded.lastIndexOf(".") + 1) });
  }
  const token = accepted[0];
  const decoded = decodeURIComponent(token.cookie);
  const signature = token.signature;
  const otherSecret = decodeURIComponent(await signed(token.value, "contract-vector-other-secret-0123456789"));
  // The 43rd character carries 2 unused low bits, which atob ignores, so 3 more spellings decode to the same bytes.
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const last = alphabet.indexOf(signature[42]);
  /** @param {number} index */
  const respelled = (index) => encodeURIComponent(`${token.value}.${signature.slice(0, 42)}${alphabet[index]}=`);
  const otherSpellings = [1, 2, 3].map((bits) => ({ value: token.value, cookie: respelled((last & ~3) | ((last + bits) & 3)) }));
  const refused = [
    { cookie: respelled((last + 4) % 64), reason: "a used bit of the 43rd character changed" },
    { cookie: encodeURIComponent(`X${decoded.slice(1)}`), reason: "the value changed" },
    { cookie: encodeURIComponent(otherSecret), reason: "signed with another secret" },
    { cookie: encodeURIComponent(decoded.slice(0, -1)), reason: "a 43-character signature" },
    { cookie: encodeURIComponent(`${decoded.slice(0, -1)}A`), reason: "44 characters that don't end in =" },
    { cookie: encodeURIComponent(`${token.value}${signature}`), reason: "no dot" },
    { cookie: encodeURIComponent(`.${signature}`), reason: "nothing before the dot" },
    { cookie: token.value, reason: "unsigned" },
  ];
  return {
    description:
      `Signed cookies as Better Auth ${BETTER_AUTH}'s endpoints set them (better-call ${BETTER_CALL}'s setSignedCookie). The Set-Cookie value is encodeURIComponent(value + "." + base64(HMAC-SHA256(UTF-8 secret, UTF-8 value))). A reader decodes it, splits at the last dot, needs a value of at least one character and a signature of exactly 44 characters ending in =, decodes the signature as standard base64 with the 2 unused low bits of its 43rd character ignored, as atob does, and compares those bytes with the HMAC in constant time. So otherSpellings, the first accepted cookie with those bits changed, are accepted too. The signature covers the value only, never the cookie name.`,
    secret: SECRET,
    accepted,
    otherSpellings,
    refused,
  };
}

/** The known_browser cookie: an account's tag, a device, an expiry and the epoch, signed as every cookie is; the reserve, account's share and cap keys each request gets from it, and the device each mint writes. */
export async function knownBrowserVectors() {
  const otherSecret = "contract-vector-other-secret-0123456789";
  const name = "__Secure-acme.known_browser";
  const maxAgeDays = 30;
  const day = 86_400_000;
  const hour = 3_600_000;
  const mintedAt = Date.UTC(2026, 11, 30, 9, 15, 42, 123);
  // Device ids as a writer draws them, 16 random bytes in base64url-nopad.
  const devices = { laptop: "uaPtIYIJneaEOqTZFKMA8A", phone: "D1SxRf-bM0GOnNg2DH1VTw", member: "X26ntF2UIG22lWYH01v2Qg", tablet: "SUjjAGjgHbILt7ErMCwKaA" };
  const drawn = "dQcypplarTeus3XO5YhcbQ";
  /** The tag under the epoch's own key. @param {string} email @param {number} epoch */
  const tagOf = (email, epoch) =>
    base64url(createHmac("sha256", createHmac("sha256", SECRET).update(`known-browser:${epoch}`).digest()).update(email).digest());
  /** @param {string} email @param {string} deviceId @param {number} epoch */
  const mint = async (email, deviceId, epoch) => {
    const tag = tagOf(email, epoch);
    const expiresAt = mintedAt + maxAgeDays * day;
    const value = `${tag}.${deviceId}.${expiresAt}.${epoch}`;
    return { email, deviceId, epoch, mintedAt, maxAgeDays, maxAge: maxAgeDays * 86_400, tag, expiresAt, value, cookie: await signed(value, SECRET) };
  };
  const owner = await mint("owner@acme.example", devices.laptop, 1);
  const phone = await mint("owner@acme.example", devices.phone, 1);
  const member = await mint("member+1@acme.example", devices.member, 1);
  const nextEpoch = await mint("owner@acme.example", devices.tablet, 2);
  const minted = [owner, phone, member, nextEpoch];
  const now = mintedAt + day;
  /** The reserve of the account and device, the account's share, then the cap on every reserve of the budget. @param {string} budget @param {{ tag: string, deviceId: string }} item @param {number} at */
  const key = (budget, item, at) => [`${item.tag}:${item.deviceId}`, item.tag, "all"].map((part) => `known|${budget}|${part}|${(Math.floor(at / hour) + 1) * hour}`);
  /** @param {{ tag: string, deviceId: string }} item */
  const keysOf = (item, at = now) => ({ signIn: key("/sign-in/email", item, at), social: key("/social", item, at) });
  /** @param {string} cookie */
  const sent = (cookie) => `${name}=${cookie}`;
  const valid = keysOf(owner);
  const none = { signIn: null, social: null };
  /** @param {{ value: string, cookie: string }} item */
  const signatureOf = (item) => decodeURIComponent(item.cookie).slice(item.value.length + 1);
  const signature = signatureOf(owner);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const last = alphabet.indexOf(signature[42]);
  const respelled = encodeURIComponent(`${owner.value}.${signature.slice(0, 42)}${alphabet[(last & ~3) | ((last + 1) & 3)]}=`);
  const urlSafe = signatureOf(member).replaceAll("+", "-").replaceAll("/", "_");
  if (urlSafe === signatureOf(member)) throw new Error("The member's signature has no + or /, so it has no base64url spelling to refuse.");
  let unencoded = "";
  for (let later = 1; !unencoded && later <= 64; later += 1) {
    const decoded = decodeURIComponent(await signed(`${owner.tag}.${owner.deviceId}.${owner.expiresAt + later}.1`, SECRET));
    if (decoded.slice(decoded.lastIndexOf(".") + 1).includes("+")) unencoded = decoded;
  }
  if (!unencoded) throw new Error("No signature with a + in 64 expiries, so none to send without percent-encoding.");
  /** @param {string} name @param {string} cookieHeader @param {string} email @param {{ signIn: string[] | null, social: string[] | null }} keys */
  const item = (name, cookieHeader, email, keys, { at = now, epoch = 1 } = {}) => ({ name, cookieHeader, now: at, epoch, email, ...keys });
  const cases = [
    item("valid, for the account of the body's email", sent(owner.cookie), owner.email, valid),
    item("valid, the body's email in another ASCII case: the tag is of the lowercased email", sent(owner.cookie), "Owner@ACME.example", valid),
    item("valid, next to other cookies", `theme=dark; ${sent(owner.cookie)}; other=1`, owner.email, valid),
    item("valid, in double quotes", `${name}="${owner.cookie}"`, owner.email, valid),
    item("valid, after a double quote: its first and last character are cut, whatever the last is", `${name}="${owner.cookie}x`, owner.email, valid),
    item("valid, sent without percent-encoding: a + stays a +", sent(unencoded), owner.email, valid),
    item("valid, with spaces around its name and its value", `theme=dark;  ${name} =  ${owner.cookie}  ; other=1`, owner.email, valid),
    item("valid, one millisecond before its expiry", sent(owner.cookie), owner.email, keysOf(owner, owner.expiresAt - 1), { at: owner.expiresAt - 1 }),
    item("valid, its signature spelled with the unused bits of its 43rd character changed", sent(respelled), owner.email, valid),
    item("valid, the same account's second device: the same tag, a reserve of its own", sent(phone.cookie), owner.email, keysOf(phone)),
    item("valid, minted and read at epoch 2: the tag under that epoch's key", sent(nextEpoch.cookie), owner.email, keysOf(nextEpoch), { epoch: 2 }),
    item("wrong tag: another account's cookie, which only the social routes use", sent(owner.cookie), member.email, { signIn: null, social: valid.social }),
    item(
      "wrong tag: epoch 1's tag in a value of epoch 2, signed right, read at epoch 2: no email's tag, so only the social routes use it",
      sent(await signed(`${owner.tag}.${nextEpoch.deviceId}.${owner.expiresAt}.2`, SECRET)),
      owner.email,
      { signIn: null, social: keysOf({ tag: owner.tag, deviceId: nextEpoch.deviceId }).social },
      { epoch: 2 },
    ),
    item("expired: now is its expiry", sent(owner.cookie), owner.email, none, { at: owner.expiresAt }),
    item("old epoch: minted at epoch 1 and read at epoch 2, on every route", sent(owner.cookie), owner.email, none, { epoch: 2 }),
    item("another epoch: minted at epoch 2 and read at epoch 1", sent(nextEpoch.cookie), owner.email, none),
    item("wrong signature: signed with another secret, as after a secret change", sent(await signed(owner.value, otherSecret)), owner.email, none),
    item("wrong signature: another account's value under this one's signature", sent(encodeURIComponent(`${member.value}.${signature}`)), member.email, none),
    item("wrong signature: the same account's other device under this one's signature", sent(encodeURIComponent(`${phone.value}.${signature}`)), owner.email, none),
    item("wrong signature: in base64url, which standard base64 refuses", sent(encodeURIComponent(`${member.value}.${urlSafe}`)), member.email, none),
    item("unsigned", sent(encodeURIComponent(owner.value)), owner.email, none),
    item("malformed: not percent-encoding", sent("%E0%A4%A"), owner.email, none),
    item("malformed: a leading double quote with no closing one", `${name}="${owner.cookie}`, owner.email, none),
    item("malformed: a closing double quote with no leading one", `${name}=${owner.cookie}"`, owner.email, none),
    item("sent twice", `${sent(owner.cookie)}; ${sent(owner.cookie)}`, owner.email, none),
    item("sent twice, once for each of the account's devices", `${sent(owner.cookie)}; ${sent(phone.cookie)}`, owner.email, none),
    item("under the http name on an https site", `acme.known_browser=${owner.cookie}`, owner.email, none),
  ];
  const { tag, deviceId } = owner;
  const digits = String(owner.expiresAt);
  for (const [why, value] of [
    ["no epoch", `${tag}.${deviceId}.${digits}`],
    ["no device id", `${tag}.${digits}.1`],
    ["no device id and no epoch", `${tag}.${digits}`],
    ["an epoch of 0", `${tag}.${deviceId}.${digits}.0`],
    ["an epoch with a leading zero", `${tag}.${deviceId}.${digits}.01`],
    ["an epoch of ten digits", `${tag}.${deviceId}.${digits}.1000000000`],
    ["an epoch with a plus sign", `${tag}.${deviceId}.${digits}.+1`],
    ["a device id of 21 characters", `${tag}.${deviceId.slice(1)}.${digits}.1`],
    ["a device id of 23 characters", `${tag}.${deviceId}A.${digits}.1`],
    ["a device id in standard base64", `${tag}.+${deviceId.slice(1)}.${digits}.1`],
    ["a device id with base64 padding", `${tag}.${deviceId}==.${digits}.1`],
    ["no expiry", `${tag}.${deviceId}.1`],
    ["an expiry of 12 digits", `${tag}.${deviceId}.${digits.slice(1)}.1`],
    ["an expiry with a leading zero", `${tag}.${deviceId}.0${digits.slice(1)}.1`],
    ["an expiry of 14 digits, in the future", `${tag}.${deviceId}.${digits}0.1`],
    ["an expiry with a plus sign", `${tag}.${deviceId}.+${digits}.1`],
    ["a tag of 42 characters", `${tag.slice(1)}.${deviceId}.${digits}.1`],
    ["a tag in standard base64", `+${tag.slice(1)}.${deviceId}.${digits}.1`],
    ["a fifth part", `${owner.value}.0`],
    ["the device id first", `${deviceId}.${tag}.${digits}.1`],
  ]) {
    cases.push(item(`malformed, signed right: ${why}`, sent(await signed(value, SECRET)), owner.email, none));
  }
  // What a mint writes: the device of a valid cookie of the session's account, else the one it draws.
  /** @param {string} name @param {string} cookieHeader @param {string} email @param {string | null} kept */
  const minting = async (name, cookieHeader, email, kept, { at = now, epoch = 1 } = {}) => {
    const value = `${tagOf(email, epoch)}.${kept ?? drawn}.${at + maxAgeDays * day}.${epoch}`;
    return { name, cookieHeader, now: at, epoch, maxAgeDays, maxAge: maxAgeDays * 86_400, email, drawn, kept: kept !== null, deviceId: kept ?? drawn, value, cookie: await signed(value, SECRET) };
  };
  const remint = [
    await minting("a valid cookie of the session's account: its device kept, with a new expiry", sent(owner.cookie), owner.email, owner.deviceId),
    await minting("a valid cookie of the session's account from its second device: that device kept", sent(phone.cookie), owner.email, phone.deviceId),
    await minting("a valid cookie of the session's account at epoch 2, minted at epoch 2: its device kept", sent(nextEpoch.cookie), owner.email, nextEpoch.deviceId, { epoch: 2 }),
    await minting("no cookie: a new device", "", owner.email, null),
    await minting("another account's valid cookie: a new device of this account", sent(member.cookie), owner.email, null),
    await minting("expired: a new device", sent(owner.cookie), owner.email, null, { at: owner.expiresAt }),
    await minting("of an old epoch, for the session's account: a new device, at the new epoch", sent(owner.cookie), owner.email, null, { epoch: 2 }),
    await minting("wrong signature: the same account's other device under this one's signature: a new device", sent(encodeURIComponent(`${phone.value}.${signature}`)), owner.email, null),
    await minting("sent twice: a new device", `${sent(owner.cookie)}; ${sent(owner.cookie)}`, owner.email, null),
    await minting("malformed, signed right, with no epoch: a new device", sent(await signed(`${tag}.${deviceId}.${digits}`, SECRET)), owner.email, null),
  ];
  // A try on a reserve against rateLimit's counts, at the contract's defaults, each count written by hand.
  const limits = {
    "/sign-in/email": { perMinute: 20, perHour: 40, perClientPerHour: 10, knownBrowserPerHour: 10, knownBrowserPerAccountPerHour: 20, knownBrowserTotalPerHour: 40 },
    "/social": { perMinute: 20, perHour: 100, perClientPerHour: 25, knownBrowserPerHour: 25, knownBrowserPerAccountPerHour: 50, knownBrowserTotalPerHour: 100 },
  };
  const client = "203.0.113.7";
  const minuteEnd = (Math.floor(now / 60_000) + 1) * 60_000;
  const hourEnd = (Math.floor(now / hour) + 1) * hour;
  const hourWait = Math.ceil((hourEnd - now) / 1000);
  /**
   * @param {string} name @param {string} budget @param {Record<string, number>} before @param {Record<string, number>} after
   * @param {number | null} retryAfter @param {{ tag: string, deviceId: string }} device
   */
  const counted = (name, budget, before, after, retryAfter = null, device = owner) => {
    /** @type {Record<string, string>} */
    const keys = {
      reserve: `known|${budget}|${device.tag}:${device.deviceId}|${hourEnd}`,
      firstDevice: `known|${budget}|${owner.tag}:${owner.deviceId}|${hourEnd}`,
      account: `known|${budget}|${device.tag}|${hourEnd}`,
      otherAccount: `known|${budget}|${member.tag}|${hourEnd}`,
      cap: `known|${budget}|all|${hourEnd}`,
      client: `client|${budget}|${client}|${hourEnd}`,
      minute: `global|${budget}|minute|${minuteEnd}`,
      hour: `global|${budget}|hour|${hourEnd}`,
    };
    /** @param {Record<string, number>} counts */
    const keyed = (counts) => Object.fromEntries(Object.entries(counts).map(([row, count]) => [keys[row], count]));
    return { name, budget, tag: device.tag, deviceId: device.deviceId, client, now, before: keyed(before), after: keyed(after), retryAfter };
  };
  const counting = [
    counted("the reserve, the account's share and the cap have room: the try is on them, with no client share and no budget spent", "/sign-in/email", {}, { reserve: 1, account: 1, cap: 1 }),
    counted("the reserve's, the account's share's and the cap's last slots", "/sign-in/email", { reserve: 9, account: 19, cap: 39 }, { reserve: 10, account: 20, cap: 40 }),
    counted(
      "the reserve used up: class A, as without the cookie, with none of the account's share or the cap spent",
      "/sign-in/email",
      { reserve: 10, account: 10, cap: 10 },
      { reserve: 10, account: 10, cap: 10, client: 1, minute: 1, hour: 1 },
    ),
    counted(
      "the same account's second device, its first device's reserve used up: on its own reserve, the account's share and the cap",
      "/sign-in/email",
      { firstDevice: 10, account: 10, cap: 10 },
      { firstDevice: 10, reserve: 1, account: 11, cap: 11 },
      null,
      phone,
    ),
    counted(
      "the account's share used up by its other devices: the reserve's slot given back, then class A, with none of the cap spent",
      "/sign-in/email",
      { reserve: 3, account: 20, cap: 20 },
      { reserve: 3, account: 20, cap: 20, client: 1, minute: 1, hour: 1 },
    ),
    counted(
      "the account's share used up and the reserve not yet counted this hour: its slot given back to 0, then class A",
      "/sign-in/email",
      { firstDevice: 10, account: 20, cap: 20 },
      { firstDevice: 10, account: 20, cap: 20, client: 1, minute: 1, hour: 1 },
      null,
      phone,
    ),
    counted(
      "another account's share used up: this account's reserve, its own share and the cap take the try",
      "/sign-in/email",
      { otherAccount: 20, cap: 20 },
      { otherAccount: 20, reserve: 1, account: 1, cap: 21 },
    ),
    counted(
      "the cap full: the account's share's slot and the reserve's given back, then class A",
      "/sign-in/email",
      { reserve: 3, account: 5, cap: 40 },
      { reserve: 3, account: 5, cap: 40, client: 1, minute: 1, hour: 1 },
    ),
    counted("the cap full and the reserve and the account's share not yet counted this hour: both slots given back to 0, then class A", "/sign-in/email", { cap: 40 }, { cap: 40, client: 1, minute: 1, hour: 1 }),
    counted("the reserve used up and the client's share used up: class A's refusal, to the hour's end", "/sign-in/email", { reserve: 10, client: 10 }, { reserve: 10, client: 10 }, hourWait),
    counted(
      "the reserve used up and the minute used up: the client's share spent, as without the cookie, to the minute's end",
      "/sign-in/email",
      { reserve: 10, minute: 20 },
      { reserve: 10, client: 1, minute: 20 },
      Math.ceil((minuteEnd - now) / 1000),
    ),
    counted(
      "the cap full and the hour used up: the slots given back, the client's share and the minute spent, to the hour's end",
      "/sign-in/email",
      { reserve: 3, account: 3, cap: 40, hour: 40 },
      { reserve: 3, account: 3, cap: 40, client: 1, minute: 1, hour: 40 },
      hourWait,
    ),
    counted("social, the reserve used up: class A on the social budget", "/social", { reserve: 25 }, { reserve: 25, client: 1, minute: 1, hour: 1 }),
    counted("social, the account's share used up: the reserve's slot given back, then class A", "/social", { reserve: 24, account: 50, cap: 50 }, { reserve: 24, account: 50, cap: 50, client: 1, minute: 1, hour: 1 }),
    counted("social, the cap full: the account's share's slot and the reserve's given back, then class A", "/social", { reserve: 24, account: 24, cap: 100 }, { reserve: 24, account: 24, cap: 100, client: 1, minute: 1, hour: 1 }),
  ];
  return {
    description:
      "The known_browser cookie (CONTRACT.md, Known browsers). tag = base64url-nopad(HMAC-SHA256(K, UTF-8 email)) with K = HMAC-SHA256(UTF-8 secret, UTF-8 (\"known-browser:\" + epoch in decimal)), the tag's own key for each epoch, email being the account's email ASCII-lowercased; value = tag + \".\" + deviceId + \".\" + expiresAt + \".\" + epoch, deviceId being base64url-nopad of 16 bytes the writer draws from a CSPRNG (literals here), expiresAt the mint time plus maxAgeDays × 86400000, in epoch milliseconds, and epoch knownBrowser.epoch, in decimal; cookie is the value signed as cookie-signature.json describes, set with Max-Age = maxAgeDays × 86400. minted is what a writer sets for each account and device: the owner on two devices, a member, and the owner at epoch 2 on a device drawn then, since no cookie of epoch 1 is valid at epoch 2 to keep one (remint). A reader takes the cookie only when the Cookie header names it exactly once, its value read as better-call reads one (trimmed; cut by its first and last character when it starts with a double quote; percent-decoded, a + kept as a +, when that decodes, else kept as sent, never an error), its signature verifies, its value matches valuePattern, now < expiresAt, and its epoch is the reader's, the case's epoch. Then signIn is the keys R4 counts the try against when the body's email, ASCII-lowercased, has the cookie's tag under that epoch, else null (class A: the client share and the budget); social is the keys R12, R13 and R14 count against, whichever account the tag is. The keys are in the order they are taken: the reserve of the account and device, known|<budget key>|<tag>:<deviceId>|<hourEndMs>, then the account's share of the cap, known|<budget key>|<tag>|<hourEndMs>, then the cap on all the budget's reserves, known|<budget key>|all|<hourEndMs>, hourEndMs being the end of now's clock hour. A try any of them can't take counts against class A's keys as one without the cookie does: one the account's share refuses gives the reserve's slot back first, and one the cap refuses gives back the account's share's slot and the reserve's. name is the cookie's name on an https site whose cookiePrefix is acme. remint is what a mint for the account of email writes at now under epoch, with maxAgeDays and maxAge as in minted: the deviceId of the cookie the request sends when a reader takes that cookie (as above) and its tag is email's tag under epoch (kept), else drawn, the id the writer draws (one literal here); value and cookie are what it sets. counting is what one try on a reserve (a valid cookie of the account and device tag and deviceId name) does to the rateLimit counts, under limits, each budget's at the contract's defaults: before is the counts it finds, after the counts it leaves, a key in neither having a count of 0, and retryAfter the seconds, rounded up, until the refusing window ends, or null when the try goes on to the per-IP limit. client is the client's key part (ip-normalize.json), and the class A keys are client|<budget key>|<client>|<hourEndMs>, global|<budget key>|minute|<minuteEndMs> and global|<budget key>|hour|<hourEndMs>.",
    secret: SECRET,
    otherSecret,
    name,
    valuePattern: "^[A-Za-z0-9_-]{43}\\.[A-Za-z0-9_-]{22}\\.[1-9][0-9]{12}\\.[1-9][0-9]{0,8}$",
    minted,
    cases,
    remint,
    limits,
    counting,
  };
}

/** The typed pending rows of the pending step: identifier, stored identifier, value. */
export async function pendingRowVectors() {
  const userId = "U5er1d0123456789abcdefABCDEFGHIJ";
  /** @param {string} identifier @param {Record<string, unknown>} value */
  const row = (identifier, value) => ({ identifier, storedIdentifier: hashedIdentifier(identifier), value: JSON.stringify(value) });
  const setup = {
    secret: await encrypt("pending/setup/secret", TOTP_SECRET),
    backupCodes: await encrypt("pending/setup/backupCodes", JSON.stringify(BACKUP_CODES)),
  };
  return {
    description:
      "One verification row per pending step. identifier = \"pending:\" + 20 letters and digits, stored as base64url-nopad(SHA-256(UTF-8 identifier)); the pending cookie's signed value is the unhashed identifier. value is strict JSON with exactly the keys kind, userId, firstFactor, tries, and, for kind setup only, setup {secret, backupCodes}, each encrypted as in encryption.json; writers write the keys in this order. The row lives 600 s.",
    secret: SECRET,
    identifierPattern: "^pending:[A-Za-z0-9]{20}$",
    rows: [
      row("pending:Pq7Rs8Tu9Vw0Xy1Za2Bc", { kind: "code", userId, firstFactor: "password", tries: 0 }),
      row("pending:Zz9Yy8Xx7Ww6Vv5Uu4Tt", { kind: "code", userId, firstFactor: "google", tries: 3 }),
      row("pending:Aa1Bb2Cc3Dd4Ee5Ff6Gg", { kind: "setup", userId, firstFactor: "google", tries: 0, setup }),
    ],
    plain: { secret: TOTP_SECRET, backupCodes: BACKUP_CODES },
    refusedIdentifiers: ["invite:Pq7Rs8Tu9Vw0Xy1Za2Bc", "pending:Pq7Rs8Tu9Vw0Xy1Za2B", "pending:Pq7Rs8Tu9Vw0Xy1Za2Bcd", "pending:Pq7Rs8Tu9Vw0Xy1Za2-c"],
    refusedValues: [
      { value: JSON.stringify({ kind: "invite", userId, firstFactor: "password", tries: 0 }), reason: "an unknown kind" },
      { value: JSON.stringify({ kind: "code", userId, firstFactor: "password", tries: 6 }), reason: "tries above 5" },
      { value: JSON.stringify({ kind: "code", userId, firstFactor: "password", tries: "0" }), reason: "tries as a string" },
      { value: JSON.stringify({ kind: "code", userId, firstFactor: "passkey", tries: 0 }), reason: "an unknown first factor" },
      { value: JSON.stringify({ kind: "code", firstFactor: "password", tries: 0 }), reason: "no userId" },
      { value: JSON.stringify({ kind: "code", userId, firstFactor: "password", tries: 0, setup }), reason: "setup on a code row" },
      { value: JSON.stringify({ kind: "setup", userId, firstFactor: "google", tries: 0 }), reason: "a setup row without setup" },
      { value: JSON.stringify({ kind: "code", userId, firstFactor: "password", tries: 0, extra: true }), reason: "an unknown key" },
      { value: `{"kind":"code","kind":"setup","userId":"${userId}","firstFactor":"password","tries":0}`, reason: "a duplicate key" },
    ],
  };
}

/** Invites: typed verification rows, kept as Better Auth's hashed identifiers. */
export async function inviteRowVectors() {
  const createdAt = Date.UTC(2026, 0, 1);
  /** @param {string} token @param {Record<string, unknown>} value */
  const row = (token, value) => ({
    token,
    identifier: `invite:${token}`,
    storedIdentifier: hashedIdentifier(`invite:${token}`),
    link: `https://acme.example/sign-in#invite=${token}`,
    value: JSON.stringify(value),
  });
  const setup = {
    secret: await encrypt("invite/setup/secret", TOTP_SECRET),
    backupCodes: await encrypt("invite/setup/backupCodes", JSON.stringify(BACKUP_CODES)),
  };
  const operator = { kind: "invite", inviteKind: "operator", email: "ana@acme.example", role: "member", createdAt, wrongCodes: 0 };
  return {
    description:
      "One verification row per open invite. token = 32 letters and digits, carried only in the link's #invite= fragment and in POST bodies; identifier = \"invite:\" + token, stored as base64url-nopad(SHA-256(UTF-8 identifier)). value is strict JSON with exactly the keys kind (\"invite\"), inviteKind (operator, self or owner), email, role, createdAt (epoch milliseconds), wrongCodes (0-5), and, after R8, setup {secret, backupCodes} encrypted as in encryption.json; writers write the keys in this order, so open invites can be listed by the value prefix {\"kind\":\"invite\",. The link is baseURL's origin + pages.signIn + \"#invite=\" + token, here with the default pages.",
    secret: SECRET,
    tokenPattern: "^[A-Za-z0-9]{32}$",
    rows: [
      row("Inv1teT0kenAbCdEfGhIjKlMnOpQrStU", operator),
      row("se1fInv1te0123456789abcdefABCDEF", { kind: "invite", inviteKind: "self", email: "bo@acme.example", role: "member", createdAt, wrongCodes: 0 }),
      row("0wnerInv1teZYXWVUTSRQPONMLKJIHGF", { kind: "invite", inviteKind: "owner", email: "owner@acme.example", role: "owner", createdAt, wrongCodes: 0 }),
      row("Started1nv1te9876543210zyxwvutsr", { ...operator, email: "cy@acme.example", wrongCodes: 2, setup }),
    ],
    plain: { secret: TOTP_SECRET, backupCodes: BACKUP_CODES },
    refusedValues: [
      { value: JSON.stringify({ kind: "invite", email: "ana@acme.example", createdAt, wrongCodes: 0 }), reason: "no inviteKind or role: the pre-library form" },
      { value: JSON.stringify({ ...operator, inviteKind: "admin" }), reason: "an unknown invite kind" },
      { value: JSON.stringify({ ...operator, wrongCodes: 6 }), reason: "wrongCodes above 5" },
      { value: JSON.stringify({ ...operator, createdAt: "2026-01-01T00:00:00.000Z" }), reason: "createdAt as a string" },
      { value: JSON.stringify({ ...operator, setup: { secret: setup.secret } }), reason: "setup without backupCodes" },
    ],
  };
}

/** otpauth URIs with both issuer parts percent-encoded, and TOTP codes. */
export async function otpauthVectors() {
  /** @param {string} value */
  const enc = (value) => encodeURIComponent(value);
  /** The HMAC key a stored secret gives: after base32: the bytes the rest decodes to, else its UTF-8. @param {string} stored */
  const keyOf = (stored) => (stored.startsWith("base32:") ? base32.decode(stored.slice("base32:".length).toUpperCase()) : stored);
  /** @param {string} issuer @param {string} email @param {string} secret */
  const uri = (issuer, email, secret) =>
    `otpauth://totp/${enc(issuer)}:${enc(email)}?secret=${base32.encode(keyOf(secret), { padding: false })}&issuer=${enc(issuer)}&digits=6&period=30`;
  const rfc = "12345678901234567890";
  const uris = [
    { issuer: "Acme Corp", email: "ana@acme.example", secret: TOTP_SECRET },
    { issuer: "R&D Lab", email: "bo+tests@acme.example", secret: "a-z0-9A-Z-_alphabet_secret-01234" },
    { issuer: "Acme", email: "owner@acme.example", secret: "0123456789abcdefghijABCDEFGHIJ-_" },
    // Lower case, so a builder that copies the text after base32: shows another key.
    { issuer: "Acme", email: "owner@acme.example", secret: `base32:${base32.encode(rfc, { padding: false }).toLowerCase()}` },
  ].map((item) => ({ ...item, uri: uri(item.issuer, item.email, item.secret) }));
  const codeCases = [
    { stored: rfc, time: 59_000 },
    { stored: rfc, time: 1_111_111_109_000 },
    { stored: rfc, time: 1_234_567_890_000 },
    { stored: rfc, time: 2_000_000_000_000 },
    { stored: `base32:${base32.encode(rfc, { padding: false })}`, time: 59_000 },
    { stored: `base32:${base32.encode(rfc, { padding: false }).toLowerCase()}`, time: 59_000 },
    { stored: TOTP_SECRET, time: Date.UTC(2026, 0, 1) },
    { stored: TOTP_SECRET, time: Date.UTC(2026, 0, 1) + 29_999 },
    { stored: TOTP_SECRET, time: Date.UTC(2026, 0, 1) + 30_000 },
  ];
  const codes = [];
  for (const { stored, time } of codeCases) {
    const key = keyOf(stored);
    const step = Math.floor(time / 30_000);
    codes.push({ stored, time, step, code: await createOTP(key).hotp(step) });
  }
  return {
    description:
      "otpauth://totp/<enc(issuer)>:<enc(email)>?secret=<base32 of the stored secret's HMAC key, no padding>&issuer=<enc(issuer)>&digits=6&period=30, enc = encodeURIComponent, so a space is %20 in both places (Better Auth's own URL writes + in the query). The key is the one TOTP below uses, so a base32: secret shows its decoded bytes, written again in upper case. TOTP: HMAC-SHA1 keyed with the UTF-8 of the stored secret, or with the bytes RFC 4648 base32 decodes, without padding and in either case, when it starts with base32:, 6 digits, 30 s steps, step = floor(epoch ms / 30000). The first four codes are RFC 6238's SHA-1 vectors cut to 6 digits.",
    uris,
    codes,
  };
}

/** Raw client-IP strings: canonical, subnet, and the address trustProxyHops picks. */
export function ipVectors() {
  const inputs = [
    "192.0.2.1",
    "0.0.0.0",
    "255.255.255.255",
    "2001:db8::1",
    "2001:DB8:0:0:8:800:200C:417A",
    "2001:0db8:85a3:0000:0000:8a2e:0370:7334",
    "::1",
    "::",
    "fe80::1:2:3:4",
    "1::",
    "1:2:3:4:5:6:7::",
    "::2:3:4:5:6:7:8",
    "::ffff:192.0.2.1",
    "::FFFF:192.0.2.1",
    "0:0:0:0:0:ffff:c000:0201",
    "::ffff:0:192.0.2.1",
    "64:ff9b::192.0.2.1",
    "2001:db8::192.0.2.1",
    "192.0.2.01",
    "192.0.2.256",
    "192.0.2",
    " 192.0.2.1",
    "fe80::1%eth0",
    "2001:db8:::1",
    "2001:db8::1::2",
    "1:2:3:4:5:6:7:8:9",
    "12345::1",
    "g::1",
    "[2001:db8::1]",
    "",
    "localhost",
  ];
  const forwarded = [
    { hops: 0, socket: "203.0.113.7", forwardedFor: ["198.51.100.1"] },
    { hops: 0, socket: "::ffff:127.0.0.1" },
    { hops: 0, socket: null },
    { hops: 1, forwardedFor: ["203.0.113.7"] },
    { hops: 1, forwardedFor: ["198.51.100.1, 203.0.113.7"] },
    { hops: 2, forwardedFor: ["198.51.100.1, 203.0.113.7"] },
    { hops: 3, forwardedFor: ["198.51.100.1, 203.0.113.7"] },
    { hops: 1, forwardedFor: ["198.51.100.1", "203.0.113.7"] },
    { hops: 2, forwardedFor: ["198.51.100.1", "203.0.113.7"] },
    { hops: 1, forwardedFor: ["\t2001:DB8::1 "] },
    { hops: 1, forwardedFor: ["198.51.100.1,"] },
    { hops: 2, forwardedFor: ["198.51.100.1,,203.0.113.7"] },
    { hops: 1, forwardedFor: ["203.0.113.7:443"] },
    { hops: 1, forwardedFor: ["unknown"] },
    { hops: 1, forwardedFor: [] },
  ];
  return {
    description:
      "canonical(ip): IPv4 as written (strict dotted quad, no leading zeros); IPv4-mapped IPv6 (::ffff:0:0/96) as IPv4; any other IPv6 as 8 lowercase groups of 4 hex digits; anything else, a zone id or brackets included, is no address (null). subnet(ip): IPv4 as is, IPv6 with the last 4 groups zeroed (/64). With trustProxyHops 0 the client is canonical(socket address); with N ≥ 1 it is canonical(the Nth X-Forwarded-For entry from the right), header lines joined with commas and each entry trimmed of spaces and tabs only, and null when there are fewer than N entries. A null client keys as no-trusted-ip.",
    addresses: inputs.map((input) => {
      const canonical = canonicalIp(input);
      return { input, canonical, subnet: canonical === null ? null : subnet(canonical) };
    }),
    forwarded: forwarded.map((request) => {
      const client = clientAddress(request);
      return { ...request, client, key: `${client === null ? "no-trusted-ip" : subnet(client)}|/sign-in/email` };
    }),
  };
}

/** Raw R13 queries and what the callback's query reader makes of them. Expected values are written by hand. */
export function callbackQueryVectors() {
  const longCode = `code=${"a".repeat(4096 - "code=&state=s".length)}&state=s`;
  /** @param {string} raw @param {Record<string, string>} params @param {"code" | "error"} use */
  const ok = (raw, params, use) => ({ raw, invalid: false, params, use });
  /** @param {string} raw @param {string} reason */
  const invalid = (raw, reason) => ({ raw, invalid: true, reason });
  return {
    description:
      "The callback's query reader (R13 step 1). raw = the request-target's text after ? (never decoded as a whole), at most 4096 characters. Split on &, skip empty parts; a part's key is its raw text before the first =, compared as is, so co%64e is not code; a part with no = has the empty value. Listed keys: code, state, error, error_description, scope, authuser, prompt, hd, iss. A listed key seen twice, or a listed key's value that isn't form-encoded UTF-8 (a % not followed by two hex digits, or bytes that aren't UTF-8 after decoding; + is a space), is invalid_request. Unlisted keys are ignored and never decoded. Neither code nor error is invalid_request; with both, error wins. params holds the decoded listed keys; state may be missing, which the state check then refuses.",
    cases: [
      ok("code=4%2F0Ab_c-1&state=Xy-z_09", { code: "4/0Ab_c-1", state: "Xy-z_09" }, "code"),
      ok("state=s&code=c", { code: "c", state: "s" }, "code"),
      ok("error=access_denied&state=s", { error: "access_denied", state: "s" }, "error"),
      ok("code=c&error=access_denied&state=s", { code: "c", error: "access_denied", state: "s" }, "error"),
      ok("error=server_error&error_description=Try+again%21", { error: "server_error", error_description: "Try again!" }, "error"),
      ok(
        "code=c&state=s&scope=email+profile+openid+https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fuserinfo.email&authuser=0&prompt=consent&hd=acme.example&iss=https%3A%2F%2Faccounts.google.com",
        {
          authuser: "0",
          code: "c",
          hd: "acme.example",
          iss: "https://accounts.google.com",
          prompt: "consent",
          scope: "email profile openid https://www.googleapis.com/auth/userinfo.email",
          state: "s",
        },
        "code",
      ),
      ok("code=c&co%64e=d&state=s", { code: "c", state: "s" }, "code"),
      ok("code=c&state=s&utm=%zz&utm=again", { code: "c", state: "s" }, "code"),
      ok("&code=c&&state=s&", { code: "c", state: "s" }, "code"),
      ok("code", { code: "" }, "code"),
      ok("code=c", { code: "c" }, "code"),
      ok("code=a=b&state=s", { code: "a=b", state: "s" }, "code"),
      ok("code=%C3%A9t%C3%A9&state=s", { code: "été", state: "s" }, "code"),
      ok(longCode, { code: "a".repeat(4096 - "code=&state=s".length), state: "s" }, "code"),
      invalid(`${longCode}x`, "4097 characters"),
      invalid("", "neither code nor error"),
      invalid("state=s", "neither code nor error"),
      invalid("co%64e=c&state=s", "neither code nor error: the key is compared raw"),
      invalid("Code=c&state=s", "neither code nor error: keys are case-sensitive"),
      invalid("code=a&code=b&state=s", "code twice"),
      invalid("code=c&state=s&state=s", "state twice, even with one value"),
      invalid("code=c&state=s&scope=a&scope=b", "a listed key twice"),
      invalid("code=c&state=s&error_description=&error_description=", "a listed key twice"),
      invalid("code=%zz&state=s", "a % without two hex digits"),
      invalid("code=c&state=%", "a % at the end"),
      invalid("code=%C3%28&state=s", "bytes that aren't UTF-8"),
      invalid("code=%ED%A0%80&state=s", "an encoded surrogate"),
    ],
  };
}

/** Google ID-token claims and the fragment case each check gives. Expected values are written by hand. */
export function googleClaimVectors() {
  const signIn = { flow: "sign-in", invite: false, hostedDomain: null, anyVerifiedEmail: false };
  const signUp = { ...signIn, flow: "create-user" };
  const base = { sub: "109876543210987654321", email: "ana@gmail.com", email_verified: true };
  /** @param {string} name @param {Record<string, unknown>} claims @param {Record<string, unknown>} context @param {string} result */
  const item = (name, claims, context, result) => ({ name, claims, context, result });
  /** @param {Record<string, unknown>} payload */
  const token = (payload) =>
    [Buffer.from('{"alg":"RS256","kid":"contract","typ":"JWT"}'), Buffer.from(JSON.stringify(payload)), Buffer.from("not-a-signature")]
      .map((part) => part.toString("base64url"))
      .join(".");
  return {
    description:
      `The Google claim checks, on the decoded ID-token payload; the first that fails names the fragment case, which gives the fragment code and message (errors.json, fragments.cases). First, an email that isn't a non-empty string is unsupported_email. Then, in this order, 1: email_verified is the JSON boolean true, else email_not_verified. 2: email is a string of printable ASCII (^[\\x21-\\x7e]+$) that passes the account email rule (zod ${ZOD}'s z.email()), else unsupported_email. 3: with google.hostedDomain set, hd is a string equal to it, else wrong_domain. 4: sub is a string of 1-255 printable ASCII characters other than space (^[\\x21-\\x7e]{1,255}$), else oauth_failed. 5: when a user is created without an invite (flow create-user, invite false) and relax.googleSignUpAnyVerifiedEmail is off, Google is authoritative for the email: its domain, ASCII-lowercased, is gmail.com or googlemail.com, or the token carries hd as a non-empty string; else signup_disabled. Each pattern matches the whole string, so a line break at the end fails it. The signature is never checked. An ID token that doesn't decode to a JSON object is server_error; only the payload segment is read, never the header or the signature.`,
    claims: [
      item("a Gmail sign-in", base, signIn, "ok"),
      item("email_verified false", { ...base, email_verified: false }, signIn, "email_not_verified"),
      item("email_verified as the string true", { ...base, email_verified: "true" }, signIn, "email_not_verified"),
      item("email_verified missing", { sub: base.sub, email: base.email }, signIn, "email_not_verified"),
      item("email_verified 1", { ...base, email_verified: 1 }, signIn, "email_not_verified"),
      item("rule 1 before rule 2", { ...base, email: "änne@gmail.com", email_verified: false }, signIn, "email_not_verified"),
      item("a Kelvin sign in the email", { ...base, email: "\u212Aim@gmail.com" }, signIn, "unsupported_email"),
      item("a non-ASCII local part", { ...base, email: "änne@gmail.com" }, signIn, "unsupported_email"),
      item("a non-ASCII domain", { ...base, email: "ana@bücher.example" }, signIn, "unsupported_email"),
      item("a space", { ...base, email: "ana @gmail.com" }, signIn, "unsupported_email"),
      item("no top-level domain", { ...base, email: "ana@localhost" }, signIn, "unsupported_email"),
      item("a line break after the email", { ...base, email: "ana@gmail.com\n" }, signIn, "unsupported_email"),
      item("email missing", { sub: base.sub, email_verified: true }, signIn, "unsupported_email"),
      item("email missing before rule 1", { sub: base.sub, email_verified: false }, signIn, "unsupported_email"),
      item("email empty before rule 1", { ...base, email: "", email_verified: false }, signIn, "unsupported_email"),
      item("email null before rule 1", { ...base, email: null, email_verified: "true" }, { ...signIn, flow: "link" }, "unsupported_email"),
      item("email not a string before rule 1", { ...base, email: ["ana@gmail.com"], email_verified: false }, signIn, "unsupported_email"),
      item("email 0 before rule 1", { ...base, email: 0, email_verified: false }, signIn, "unsupported_email"),
      item("email not a string", { ...base, email: ["ana@gmail.com"] }, signIn, "unsupported_email"),
      item("upper case is ASCII", { ...base, email: "Ana.Lee@Gmail.com" }, signIn, "ok"),
      item("the hosted domain", { ...base, email: "ana@acme.example", hd: "acme.example" }, { ...signIn, hostedDomain: "acme.example" }, "ok"),
      item("no hd with a hosted domain", { ...base, email: "ana@acme.example" }, { ...signIn, hostedDomain: "acme.example" }, "wrong_domain"),
      item("another hd", { ...base, email: "ana@other.example", hd: "other.example" }, { ...signIn, hostedDomain: "acme.example" }, "wrong_domain"),
      item("hd in another case", { ...base, email: "ana@acme.example", hd: "Acme.example" }, { ...signIn, hostedDomain: "acme.example" }, "wrong_domain"),
      item("rule 2 before rule 3", { ...base, email: "änne@acme.example" }, { ...signIn, hostedDomain: "acme.example" }, "unsupported_email"),
      item("hd without a hosted domain", { ...base, email: "ana@acme.example", hd: "acme.example" }, signIn, "ok"),
      item("hd null with a hosted domain", { ...base, email: "ana@acme.example", hd: null }, { ...signIn, hostedDomain: "acme.example" }, "wrong_domain"),
      item("hd a number with a hosted domain", { ...base, email: "ana@acme.example", hd: 1 }, { ...signIn, hostedDomain: "acme.example" }, "wrong_domain"),
      item("hd empty with a hosted domain", { ...base, email: "ana@acme.example", hd: "" }, { ...signIn, hostedDomain: "acme.example" }, "wrong_domain"),
      item("sub empty", { ...base, sub: "" }, signIn, "oauth_failed"),
      item("sub 255 characters", { ...base, sub: "1".repeat(255) }, signIn, "ok"),
      item("sub 256 characters", { ...base, sub: "1".repeat(256) }, signIn, "oauth_failed"),
      item("sub with a space", { ...base, sub: "1098 7654" }, signIn, "oauth_failed"),
      item("a line break after sub", { ...base, sub: "109876543210987654321\n" }, signIn, "oauth_failed"),
      item("sub a number", { ...base, sub: 109876543210 }, signIn, "oauth_failed"),
      item("sub missing", { email: base.email, email_verified: true }, signIn, "oauth_failed"),
      item("rule 3 before rule 4", { ...base, sub: "" }, { ...signIn, hostedDomain: "acme.example" }, "wrong_domain"),
      item("open sign-up with Gmail", base, signUp, "ok"),
      item("open sign-up with Googlemail", { ...base, email: "ana@googlemail.com" }, signUp, "ok"),
      item("open sign-up with Gmail in upper case", { ...base, email: "Ana@GMAIL.COM" }, signUp, "ok"),
      item("open sign-up with hd", { ...base, email: "ana@acme.example", hd: "acme.example" }, signUp, "ok"),
      item("open sign-up, not authoritative", { ...base, email: "ana@acme.example" }, signUp, "signup_disabled"),
      item("open sign-up, hd empty", { ...base, email: "ana@acme.example", hd: "" }, signUp, "signup_disabled"),
      item("open sign-up, hd null", { ...base, email: "ana@acme.example", hd: null }, signUp, "signup_disabled"),
      item("open sign-up, hd a number", { ...base, email: "ana@acme.example", hd: 1 }, signUp, "signup_disabled"),
      item("open sign-up, a Gmail look-alike domain", { ...base, email: "ana@gmail.com.example" }, signUp, "signup_disabled"),
      item("open sign-up with any verified email", { ...base, email: "ana@acme.example" }, { ...signUp, anyVerifiedEmail: true }, "ok"),
      item("an invite needs no authoritative email", { ...base, email: "ana@acme.example" }, { ...signUp, invite: true }, "ok"),
      item("rule 5 only at create-user", { ...base, email: "ana@acme.example" }, signIn, "ok"),
      item("rule 5 not on a link", { ...base, email: "ana@acme.example" }, { ...signIn, flow: "link" }, "ok"),
      item("rule 4 before rule 5", { ...base, email: "ana@acme.example", sub: "" }, signUp, "oauth_failed"),
    ],
    idTokens: [
      { name: "three base64url segments with a JSON object", idToken: token(base), result: "claims", claims: base },
      {
        name: "a header that isn't JSON",
        idToken: [Buffer.from("not json"), Buffer.from(JSON.stringify(base)), Buffer.from("x")].map((part) => part.toString("base64url")).join("."),
        result: "claims",
        claims: base,
      },
      { name: "an empty header", idToken: `.${Buffer.from(JSON.stringify(base)).toString("base64url")}.x`, result: "claims", claims: base },
      { name: "no dots", idToken: "eyJhbGciOiJSUzI1NiJ9", result: "server_error" },
      { name: "two segments", idToken: token(base).split(".").slice(0, 2).join("."), result: "server_error" },
      {
        name: "a payload that isn't JSON",
        idToken: [Buffer.from('{"alg":"RS256"}'), Buffer.from("not json"), Buffer.from("x")].map((part) => part.toString("base64url")).join("."),
        result: "server_error",
      },
      {
        name: "a payload that is a JSON array",
        idToken: [Buffer.from('{"alg":"RS256"}'), Buffer.from("[1]"), Buffer.from("x")].map((part) => part.toString("base64url")).join("."),
        result: "server_error",
      },
    ],
  };
}

/** The two email rules. `account` comes from zod's z.email(); `newEmail` is written by hand. */
export function emailVectors() {
  const label63 = "b".repeat(63);
  /** @param {string} email @param {boolean} newEmail @param {string} why */
  const item = (email, newEmail, why) => ({ email, account: z.email().safeParse(email).success, newEmail, why });
  return {
    description:
      `The account email rule is zod ${ZOD}'s z.email() pattern, ${z.regexes.email.source}. The new-email rule is the account email rule plus: at most 254 characters, a local part of at most 64, every domain label before the last matching [A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?, and a last label of 2-63 letters. Both accept only printable ASCII. Each pattern matches the whole value, so a line break at the end fails it. Emails are stored and compared ASCII-lowercased; nothing is trimmed.`,
    cases: [
      item("ana@acme.example", true, "plain"),
      item("Ana.Lee@Acme.Example", true, "upper case is kept here and lowercased where it is stored"),
      item("ana+tag_1@sub.acme.example", true, "+ and _ in the local part, a subdomain"),
      item("o'brien@acme.example", true, "an apostrophe inside the local part"),
      item("o'@acme.example", false, "an apostrophe at the end of the local part"),
      item(".ana@acme.example", false, "a leading dot"),
      item("ana..lee@acme.example", false, "two dots"),
      item("ana@localhost", false, "no dot in the domain"),
      item("ana@acme.c", false, "a one-letter last label"),
      item("ana@acme.123", false, "a last label of digits"),
      item("ana@-acme.example", false, "a label that starts with a hyphen"),
      item("ana@acme-.example", false, "a label that ends with a hyphen: the account rule takes it"),
      item("ana@acme_x.example", false, "an underscore in the domain"),
      item("ana@xn--bcher-kva.example", true, "an internationalized domain written in ASCII"),
      item(`${"a".repeat(64)}@acme.example`, true, "a 64-character local part"),
      item(`${"a".repeat(65)}@acme.example`, false, "a 65-character local part: the account rule takes it"),
      item(`ana@${"b".repeat(64)}.example`, false, "a 64-character label: the account rule takes it"),
      item(`ana@acme.${"c".repeat(63)}`, true, "a 63-letter last label"),
      item(`ana@acme.${"c".repeat(64)}`, false, "a 64-letter last label: the account rule takes it"),
      item(`${"a".repeat(64)}@${label63}.${label63}.${"d".repeat(53)}.example`, true, "254 characters"),
      item(`${"a".repeat(64)}@${label63}.${label63}.${"d".repeat(54)}.example`, false, "255 characters: the account rule takes it"),
      item("\u00e4nne@acme.example", false, "a non-ASCII local part"),
      item("\u212Aim@acme.example", false, "a Kelvin sign, which lowercases to k"),
      item("ana@b\u00fccher.example", false, "a non-ASCII domain"),
      item("ana @acme.example", false, "a space"),
      item(" ana@acme.example", false, "a leading space: nothing is trimmed"),
      item("ana@acme.example.", false, "a trailing dot"),
      item("ana@acme.example\n", false, "a line break at the end: each pattern matches the whole value"),
      item("ana@acme.example\r\n", false, "CR LF at the end"),
      item("ana@@acme.example", false, "two @"),
      item("", false, "empty"),
    ],
  };
}

/** Config string values a reader refuses because they hold U+FFFD or an unpaired surrogate. */
export function surrogateVectors() {
  /** @param {string} name @param {number[]} utf16 @param {boolean} refused */
  const item = (name, utf16, refused) => ({ name, utf16, refused });
  return {
    description:
      "Every config string value is refused when it holds U+FFFD or a UTF-16 surrogate that isn't half of a pair; any other value passes this rule (and then meets its own key's rules). The strings are given as UTF-16 code units, since a lone surrogate can't be written as UTF-8 JSON text. Why: TextEncoder writes U+FFFD for a lone surrogate and Java's getBytes(UTF_8) writes ?, so a hash over the text would differ between branches.",
    cases: [
      item("plain ASCII", [0x41, 0x63, 0x6d, 0x65], false),
      item("an empty string", [], false),
      item("a BMP letter", [0x41, 0x00e9], false),
      item("a surrogate pair", [0x41, 0xd83d, 0xdd11], false),
      item("U+FFFD", [0x41, 0xfffd], true),
      item("a lone high surrogate at the end", [0x41, 0xd83d], true),
      item("a lone high surrogate before a letter", [0xd83d, 0x41], true),
      item("a lone low surrogate", [0x41, 0xdd11], true),
      item("a pair in the wrong order", [0xdd11, 0xd83d], true),
      item("two high surrogates and one low", [0xd83d, 0xd83d, 0xdd11], true),
      item("U+FFFE is not U+FFFD", [0xfffe], false),
    ],
  };
}

/**
 * The NFKC digest file, in the format of the NFKC digest test the Kotlin branch ports: for every code point from 0 to
 * 0x10FFFF except the surrogates, the 4-byte big-endian code point, the 4-byte big-endian length of the UTF-8
 * of its NFKC form, then that UTF-8; the file holds the SHA-256 of it all, after the runtime that made it.
 */
export function nfkcFile() {
  const hash = createHash("sha256");
  const head = Buffer.alloc(8);
  for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1) {
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
    const bytes = Buffer.from(String.fromCodePoint(codePoint).normalize("NFKC"), "utf8");
    head.writeUInt32BE(codePoint, 0);
    head.writeUInt32BE(bytes.length, 4);
    hash.update(head);
    hash.update(bytes);
  }
  const node = process.version.slice(1);
  return `node ${node}\nicu ${process.versions.icu}\nunicode ${process.versions.unicode}\nsha256 ${hash.digest("hex")}\n`;
}
