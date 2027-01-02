import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { betterAuthSchema, loopbackServer, migratedSchema } from "../../../tools/vectors/schema.mjs";
import { BETTER_AUTH } from "../../../tools/vectors/versions.mjs";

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

test("schema.mjs takes only a loopback server, and no query that could send pg elsewhere", () => {
  assert.deepEqual(loopbackServer("postgres://u:p%40ss@127.0.0.1:5433/db"), { host: "127.0.0.1", port: 5433, user: "u", password: "p@ss", database: "db" });
  assert.equal(loopbackServer("postgresql://u:p@[::1]/").host, "::1");
  for (const url of [
    "postgres://u:p@localhost:5432/db?host=db.example.net",
    "postgres://u:p@localhost/db?sslmode=disable",
    "postgres://u:p@db.example.net/db",
    "mysql://u:p@127.0.0.1/db",
  ]) {
    assert.throws(() => loopbackServer(url), /loopback/, url);
  }
});

describe("the committed snapshots", () => {
  const migrated: Record<string, { columns: Column[]; constraints: Record<string, string> }> = committed("migrated.json").tables;
  const snapshot = `better-auth-${BETTER_AUTH}.json`;
  const betterAuth: Record<string, Record<string, Field>> = committed(snapshot).tables;

  test("Better Auth's schema is what its getSchema gives for Locksmith's declarations", () => {
    assert.deepEqual(betterAuthSchema(), committed(snapshot));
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
    assert.deepEqual(Object.keys(indexes.twoFactor.indexes).sort(), ["twoFactor_pkey", "twoFactor_secret_idx", "twoFactor_userId_key"]);
    assert.ok(!("account_userId_idx" in indexes.account.indexes));
    assert.equal(committed("migrated.json").postgres, 17);
  });
});
