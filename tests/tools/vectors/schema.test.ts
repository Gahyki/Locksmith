import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { betterAuthSchema, migratedSchema } from "../../../tools/vectors/schema.mjs";

const serverUrl = process.env.TEST_DATABASE_URL;
/** Skip without TEST_DATABASE_URL, except in CI, where it must be set. */
const skipPostgres = !serverUrl && !process.env.GITHUB_ACTIONS && "TEST_DATABASE_URL is not set";

const committed = (name: string) => JSON.parse(readFileSync(new URL(`../../../contract/schema/${name}`, import.meta.url), "utf8"));

type Column = { name: string; type: string; nullable: boolean; default: string | null };
type Field = { type: string; required: boolean; bigint: boolean; references?: { model: string; field: string; onDelete: string | null } };

describe("contract/migrations on an empty Postgres", { skip: skipPostgres }, () => {
  test("every migration applies, and the schema is the committed snapshot", async () => {
    if (!serverUrl) throw new Error("TEST_DATABASE_URL must be set.");
    assert.deepEqual(await migratedSchema(serverUrl), committed("migrated.json"));
  });
});

describe("the committed snapshots", () => {
  const migrated: Record<string, { columns: Column[]; constraints: Record<string, string> }> = committed("migrated.json").tables;
  const betterAuth: Record<string, Record<string, Field>> = committed("better-auth-1.7.30.json").tables;

  test("Better Auth's schema is what its getSchema gives for Locksmith's declarations", () => {
    assert.deepEqual(betterAuthSchema(), committed("better-auth-1.7.30.json"));
  });

  test("every column Better Auth needs is there with its type and nullability, and every other column is nullable or has a default", () => {
    const sqlType = (field: Field) =>
      ({ string: "text", boolean: "boolean", date: "timestamp with time zone", number: field.bigint ? "bigint" : "integer" })[field.type];
    for (const [table, fields] of Object.entries(betterAuth)) {
      const columns = new Map((migrated[table]?.columns ?? []).map((column) => [column.name, column]));
      assert.ok(columns.has("id"), `${table}.id`);
      for (const [name, field] of Object.entries(fields)) {
        const column = columns.get(name);
        assert.ok(column, `${table}.${name}`);
        assert.equal(column.type, sqlType(field), `${table}.${name}`);
        if (field.required) assert.ok(!column.nullable, `${table}.${name} is not null`);
        else assert.ok(column.nullable || column.default !== null, `${table}.${name} is optional`);
        if (field.references) {
          const reference = `FOREIGN KEY ("${name}") REFERENCES "${field.references.model}"(${field.references.field}) ON DELETE CASCADE`;
          assert.ok(Object.values(migrated[table].constraints).includes(reference), `${table}.${name}: ${reference}`);
        }
      }
      for (const column of columns.values()) {
        if (column.name === "id" || column.name in fields) continue;
        assert.ok(column.nullable || column.default !== null, `${table}.${column.name}`);
      }
    }
  });

  test("the migrations add Locksmith's own tables and the Google and factor unique indexes", () => {
    const tables = Object.keys(migrated).sort();
    assert.deepEqual(tables, ["account", "authEvent", "locksmithSite", "oidcAccessToken", "oidcCode", "oidcRefreshToken", "rateLimit", "session", "twoFactor", "user", "verification"]);
    assert.deepEqual(Object.keys(betterAuth).sort(), ["account", "authEvent", "rateLimit", "session", "twoFactor", "user", "verification"]);
    const indexes = committed("migrated.json").tables as Record<string, { indexes: Record<string, string> }>;
    assert.match(indexes.twoFactor.indexes.twoFactor_userId_key, /^CREATE UNIQUE INDEX .* \("userId"\)$/);
    assert.match(indexes.account.indexes.account_providerId_accountId_key, /^CREATE UNIQUE INDEX .* \("providerId", "accountId"\)$/);
    assert.match(indexes.account.indexes.account_userId_providerId_key, /^CREATE UNIQUE INDEX .* \("userId", "providerId"\)$/);
    assert.equal(committed("migrated.json").postgres, 17);
  });
});
