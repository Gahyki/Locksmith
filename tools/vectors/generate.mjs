// Writes the generated files of contract/:
//   NODE_ENV=production node tools/vectors/generate.mjs [<contract dir to write>]
// vectors/*, config/cases.json, schema/better-auth-<version>.json and migrations/SHA256SUMS. The migrations are
// read from this repo's contract/. Every run writes the same bytes: the values that would be random are fixed
// literals in families.mjs, and the encryption nonces come from withPinnedRandom. It runs only on Node 26.
// nfkc-node.txt also names the Node, ICU and Unicode versions that made it, so on another 26.x release only its
// first lines change; its digest is what a reader compares.
// contract/schema/migrated.json needs Postgres, so schema.mjs writes it.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fingerprint } from "./canonical.mjs";
import { CONFIG_CASES } from "./configCases.mjs";
import {
  callbackQueryVectors,
  cookieSignatureVectors,
  emailVectors,
  encryptionVectors,
  googleClaimVectors,
  inviteRowVectors,
  ipVectors,
  knownBrowserVectors,
  nfkcFile,
  otpauthVectors,
  passwordVectors,
  pendingRowVectors,
  surrogateVectors,
} from "./families.mjs";
import { betterAuthSchema, CONTRACT, jsonText, migrationSums } from "./schema.mjs";
import { BETTER_AUTH } from "./versions.mjs";

/** contract/config/cases.json: each case with the fingerprint of its effective settings filled in. */
export function configCases() {
  return {
    description:
      "Config inputs and what each reader must make of them. input.file is locksmith.json; input.fileText, when given, is its exact text, which the reader reads instead (the integer rule reads a number's text and V28 the file's JSON syntax, which input.file can't hold); input.file is then what JSON.parse makes of it, or {} when that is no object. A TypeScript reader reads the text as readSettingsFile does. input.env is the env names, input.code the code-only parts: twoFactor is the TOTP module's options ({totp: {...}}) or null, mailer whether a Mailer is passed, oidc whether Kotlin's Oidc() option is passed (TypeScript has none and its reader ignores it), consumerDatabase whether a consumer pool is passed. ts and kotlin give each reader's problems (sorted V-ids), warnings and derived routes; settings, when given, is the distinct settings of those problems, sorted, as the reader shows them (CONTRACT.md, Startup validation: escaped, so each is printable ASCII); oidcOff lists Kotlin's V27, which turns only OIDC off; throws means the reader throws whatever onInvalid says; null means the case doesn't apply to that reader. Under onInvalid: throw every problem throws, V27 included. A case where a reader starts (no problems; oidcOff doesn't count) has effective settings and a fingerprint, base64url(SHA-256(JCS(effective))), computed by tools/vectors from the settings written here by hand; every reader that starts must reach it.",
    cases: CONFIG_CASES.map((item) => ({
      ...item,
      ...(item.effective ? { fingerprint: fingerprint(item.effective) } : {}),
    })),
  };
}

/** Every generated file, by path under contract/. */
export async function generatedFiles() {
  return {
    "config/cases.json": jsonText(configCases()),
    "migrations/SHA256SUMS": migrationSums(CONTRACT),
    [`schema/better-auth-${BETTER_AUTH}.json`]: jsonText(betterAuthSchema()),
    "vectors/callback-query.json": jsonText(callbackQueryVectors()),
    "vectors/cookie-signature.json": jsonText(await cookieSignatureVectors()),
    "vectors/email.json": jsonText(emailVectors()),
    "vectors/encryption.json": jsonText(await encryptionVectors()),
    "vectors/google-claims.json": jsonText(googleClaimVectors()),
    "vectors/invite-rows.json": jsonText(await inviteRowVectors()),
    "vectors/ip-normalize.json": jsonText(ipVectors()),
    "vectors/known-browser.json": jsonText(await knownBrowserVectors()),
    "vectors/nfkc-node.txt": nfkcFile(),
    "vectors/otpauth.json": jsonText(await otpauthVectors()),
    "vectors/password.json": jsonText(passwordVectors()),
    "vectors/pending-rows.json": jsonText(await pendingRowVectors()),
    "vectors/surrogate-refusal.json": jsonText(surrogateVectors()),
  };
}

if (import.meta.main) {
  // Better Auth reads NODE_ENV for cookie names, IP fallbacks and its limiter, so vectors are made as production runs.
  if (process.env.NODE_ENV !== "production") {
    console.error("Run with NODE_ENV=production.");
    process.exit(2);
  }
  // nfkc-node.txt pins Node 26's NFKC.
  if (process.versions.node.split(".")[0] !== "26") {
    console.error(`Run with Node 26, not ${process.versions.node}.`);
    process.exit(2);
  }
  const out = process.argv[2] ?? CONTRACT;
  for (const [path, text] of Object.entries(await generatedFiles())) {
    mkdirSync(dirname(join(out, path)), { recursive: true });
    writeFileSync(join(out, path), text);
  }
}
