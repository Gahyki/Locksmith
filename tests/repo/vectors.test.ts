import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { hashPassword, symmetricDecrypt, symmetricEncrypt, verifyPassword } from "better-auth/crypto";
import { clientIpReader, canonicalIp, forwardedClient, ipKeyPart, subnetIp } from "../../src/http/clientIp.js";
import { parseCookies, signedCookie } from "../../src/http/cookies.js";
import { readCallbackQuery } from "../../src/http/query.js";
import { hotp, matchingStep, stepAt, totpKey } from "../../src/totp/hotp.js";
import { otpauthUri } from "../../src/totp/otpauth.js";

const VECTORS = new URL("../../contract/vectors/", import.meta.url);
const text = (name: string) => readFileSync(new URL(name, VECTORS), "utf8");
const vector = (name: string) => JSON.parse(text(name));

/** The vector files this file checks against Locksmith's code, or against the Better Auth functions it uses. */
const CHECKED_HERE = ["nfkc-node.txt", "ip-normalize.json", "callback-query.json", "otpauth.json", "cookie-signature.json", "password.json", "encryption.json"];
/** Checked in the config tests, where their code is. */
const CHECKED_ELSEWHERE: Record<string, string> = { "email.json": "tests/config/parse.test.ts", "surrogate-refusal.json": "tests/config/parse.test.ts" };
/** Skipped until their code lands; each change that brings it moves its file to CHECKED_HERE. */
const NOT_YET: Record<string, string> = {
  "pending-rows.json": "the pending step's rows",
  "invite-rows.json": "invite rows",
  "google-claims.json": "the Google claim checks",
};

test("every vector file is checked here, checked in another test, or waits for its code by name", () => {
  const listed = [...CHECKED_HERE, ...Object.keys(CHECKED_ELSEWHERE), ...Object.keys(NOT_YET)];
  assert.equal(new Set(listed).size, listed.length);
  assert.deepEqual(listed.sort(), readdirSync(VECTORS).sort());
  for (const [name, file] of Object.entries(CHECKED_ELSEWHERE)) {
    assert.ok(readFileSync(new URL(`../../${file}`, import.meta.url), "utf8").includes(`vector("${name}")`), `${file} reads ${name}`);
  }
});

for (const [name, code] of Object.entries(NOT_YET)) test(name, { skip: `waits for ${code}` }, () => {});

test("nfkc-node.txt: this runtime's NFKC gives the file's digest over every code point but the surrogates", () => {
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
  const digest = text("nfkc-node.txt").match(/^sha256 ([0-9a-f]{64})$/m)?.[1];
  assert.equal(hash.digest("hex"), digest, `Node ${process.version}, ICU ${process.versions.icu}, Unicode ${process.versions.unicode}`);
});

test("ip-normalize.json: canonical and subnet forms, the address trustProxyHops picks, and its key", () => {
  const { addresses, forwarded } = vector("ip-normalize.json");
  for (const { input, canonical, subnet } of addresses) {
    assert.equal(canonicalIp(input), canonical, input);
    if (canonical !== null) assert.equal(subnetIp(canonical), subnet, input);
  }
  for (const { hops, socket = null, forwardedFor = [], client, key } of forwarded) {
    const headers = new Headers();
    for (const line of forwardedFor) headers.append("x-forwarded-for", line);
    const read = clientIpReader(hops, () => {});
    const label = JSON.stringify({ hops, socket, forwardedFor });
    assert.equal(read(headers, socket), client, label);
    assert.equal(`${ipKeyPart(read(headers, socket))}|/sign-in/email`, key, label);
    if (hops > 0 && forwardedFor.length > 0) assert.equal(forwardedClient(forwardedFor.join(","), hops), client, label);
  }
});

test("callback-query.json: the raw query reader's verdict and values for every case", () => {
  const { cases } = vector("callback-query.json");
  for (const item of cases) {
    const read = readCallbackQuery(item.raw);
    if (item.invalid) assert.equal(read, undefined, item.reason);
    else assert.deepEqual(read, { params: item.params, use: item.use }, item.raw.slice(0, 80));
  }
});

test("otpauth.json: the URI with both issuer parts encoded, and the code at each step from either key form", () => {
  const { uris, codes } = vector("otpauth.json");
  for (const { issuer, email, secret, uri } of uris) assert.equal(otpauthUri({ issuer, email, secret }), uri);
  for (const { stored, time, step, code } of codes) {
    const key = totpKey(stored);
    assert.ok(key, stored);
    assert.equal(stepAt(time), step);
    assert.equal(hotp(key, step), code, `${stored} at ${time}`);
    assert.equal(matchingStep(key, code, time), step, `${stored} at ${time}`);
  }
});

test("cookie-signature.json: the signed value of every accepted spelling, and nothing for the refused ones", () => {
  const { secret, accepted, otherSpellings, refused } = vector("cookie-signature.json");
  const read = (cookie: string) => signedCookie(parseCookies(`__Secure-acme.session_token=${cookie}`), "__Secure-acme.session_token", secret);
  for (const { value, cookie } of [...accepted, ...otherSpellings]) assert.equal(read(cookie), value, cookie);
  for (const { cookie, reason } of refused) assert.equal(read(cookie), undefined, reason);
});

test("password.json: Better Auth's verifyPassword takes every stored hash, and hashPassword writes the same layout", async () => {
  const { cases } = vector("password.json");
  for (const { password, nfkc, stored } of cases) {
    assert.ok(await verifyPassword({ hash: stored, password }), password);
    assert.ok(await verifyPassword({ hash: stored, password: nfkc }), nfkc);
    assert.ok(!(await verifyPassword({ hash: stored, password: `${password}x` })), password);
  }
  const fresh = await hashPassword(cases[1].password);
  assert.match(fresh, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
  assert.ok(await verifyPassword({ hash: fresh, password: cases[1].nfkc }));
});

test("encryption.json: Better Auth's symmetricDecrypt reads every case and refuses the rest, and symmetricEncrypt writes the layout", async () => {
  const { secret, cases, refused } = vector("encryption.json");
  for (const { plaintext, stored } of cases) assert.equal(await symmetricDecrypt({ key: secret, data: stored }), plaintext);
  for (const { stored, reason } of refused) await assert.rejects(symmetricDecrypt({ key: secret, data: stored }), reason);
  const fresh = await symmetricEncrypt({ key: secret, data: cases[3].plaintext });
  assert.match(fresh, /^[0-9a-f]+$/);
  assert.equal(fresh.length, 2 * (24 + Buffer.byteLength(cases[3].plaintext) + 16));
  assert.equal(await symmetricDecrypt({ key: secret, data: fresh }), cases[3].plaintext);
});
