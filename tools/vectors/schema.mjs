// The schema snapshots of contract/schema/ and the migrations' SHA256SUMS.
//   node tools/vectors/schema.mjs <loopback postgres url> [<out file>]
// applies contract/migrations to a new database on that server, writes its snapshot, and drops the database.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getSchema } from "better-auth/db";
import pg from "pg";
import { sha256 } from "./canonical.mjs";
import { BETTER_AUTH } from "./versions.mjs";

export const CONTRACT = fileURLToPath(new URL("../../contract/", import.meta.url));
const MIGRATION = /^[0-9]{4}_[a-z0-9_]+\.sql$/;

/** @param {string} contract */
export const migrationFiles = (contract) =>
  readdirSync(join(contract, "migrations"))
    .filter((name) => MIGRATION.test(name))
    .sort();

/** sha256sum's format: `<hex>  <name>`, one line per migration, in name order. @param {string} contract */
export function migrationSums(contract) {
  return migrationFiles(contract)
    .map((name) => `${sha256(readFileSync(join(contract, "migrations", name))).toString("hex")}  ${name}\n`)
    .join("");
}

/**
 * The fields Locksmith declares to Better Auth on top of its base tables (CONTRACT.md, Database): the two user
 * fields, the session marker, database rate limiting, the sign-in log's table and the twoFactor model.
 * @type {import("better-auth").BetterAuthOptions}
 */
const DECLARED = {
  user: {
    additionalFields: {
      role: { type: "string", required: true, input: false },
      twoFactorEnabled: { type: "boolean", required: false, defaultValue: false, input: false },
    },
  },
  session: { additionalFields: { twoFactorVerified: { type: "boolean", required: false, defaultValue: false, input: false } } },
  rateLimit: { enabled: true, storage: "database" },
  plugins: [
    {
      id: "auth-events",
      schema: {
        authEvent: {
          fields: {
            createdAt: { type: "date", required: true, index: true },
            ipAddress: { type: "string", required: false },
            userAgent: { type: "string", required: false },
            path: { type: "string", required: true },
            status: { type: "number", required: true },
            code: { type: "string", required: false },
            account: { type: "string", required: false },
            bucket: { type: "string", required: false, unique: true },
            count: { type: "number", required: true, defaultValue: 1 },
          },
        },
      },
    },
    {
      id: "locksmith",
      schema: {
        twoFactor: {
          fields: {
            secret: { type: "string", required: true, returned: false, index: true },
            backupCodes: { type: "string", required: true, returned: false },
            userId: { type: "string", required: true, returned: false, references: { model: "user", field: "id" }, index: true },
            verified: { type: "boolean", required: false, defaultValue: true, input: false },
            failedVerificationCount: { type: "number", required: false, defaultValue: 0, input: false, returned: false },
            lockedUntil: { type: "date", required: false, input: false, returned: false },
            lastAcceptedStep: { type: "number", bigint: true, required: false, input: false, returned: false },
          },
        },
      },
    },
  ],
};

/** Better Auth's getSchema for those options: every table and column Better Auth writes or checks. */
export function betterAuthSchema() {
  const schema = getSchema(DECLARED);
  /** @type {Record<string, Record<string, unknown>>} */
  const tables = {};
  for (const table of Object.keys(schema).sort()) {
    /** @type {Record<string, unknown>} */
    const fields = {};
    for (const [key, field] of Object.entries(schema[table].fields)) {
      fields[field.fieldName ?? key] = {
        type: field.type,
        required: field.required === true,
        unique: field.unique === true,
        bigint: field.bigint === true,
        hasDefault: field.defaultValue !== undefined,
        ...(field.references
          ? { references: { model: field.references.model, field: field.references.field, onDelete: field.references.onDelete ?? null } }
          : {}),
      };
    }
    tables[table] = fields;
  }
  return {
    description:
      `Better Auth ${BETTER_AUTH}'s getSchema for the fields Locksmith declares. Each column is required (not null), or nullable or with a default; hasDefault says whether Better Auth fills one. The migrated database must hold every column here, with a matching type, and any other column must be nullable or have a default.`,
    betterAuth: BETTER_AUTH,
    tables,
  };
}

/**
 * The public schema of the database `client` is connected to: columns in order, indexes and constraints.
 * @param {pg.ClientBase} client
 */
export async function snapshot(client) {
  const version = await client.query("show server_version_num");
  const columns = await client.query(
    `select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns
     where table_schema = 'public' order by table_name, ordinal_position`,
  );
  const indexes = await client.query(`select tablename, indexname, indexdef from pg_indexes where schemaname = 'public' order by tablename, indexname`);
  const constraints = await client.query(
    `select c.relname as table_name, k.conname, pg_get_constraintdef(k.oid) as definition from pg_constraint k
     join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' order by c.relname, k.conname`,
  );
  /** @type {Record<string, { columns: unknown[], indexes: Record<string, string>, constraints: Record<string, string> }>} */
  const tables = {};
  /** @param {string} name */
  const table = (name) => {
    tables[name] ??= { columns: [], indexes: {}, constraints: {} };
    return tables[name];
  };
  for (const row of columns.rows) {
    table(row.table_name).columns.push({ name: row.column_name, type: row.data_type, nullable: row.is_nullable === "YES", default: row.column_default });
  }
  for (const row of indexes.rows) table(row.tablename).indexes[row.indexname] = row.indexdef;
  for (const row of constraints.rows) table(row.table_name).constraints[row.conname] = row.definition;
  return {
    description:
      "The schema contract/migrations make on an empty Postgres database, read from information_schema and pg_catalog. The ledger and the role constraints `locksmith migrate` writes from config are not in it.",
    postgres: Math.floor(Number(version.rows[0].server_version_num) / 10000),
    tables: Object.fromEntries(Object.keys(tables).sort().map((name) => [name, tables[name]])),
  };
}

/**
 * The pg settings of a loopback Postgres URL. pg would follow a `host` query parameter, so the URL may have
 * no query at all, and pg gets each part on its own rather than the URL.
 * @param {string} serverUrl
 */
export function loopbackServer(serverUrl) {
  const url = new URL(serverUrl);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.search !== "") {
    throw new Error("the Postgres server must be a postgres: URL on loopback, with no query");
  }
  return {
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port: Number(url.port || 5432),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)) || "postgres",
  };
}

/**
 * Applies every migration, each in its own transaction with the contract's lock timeout, to a new database
 * on the loopback server at `serverUrl`, and returns its snapshot. The database is dropped after.
 * @param {string} serverUrl
 * @param {string} [contract]
 */
export async function migratedSchema(serverUrl, contract = CONTRACT) {
  const server = loopbackServer(serverUrl);
  const name = `contract_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client(server);
  await admin.connect();
  await admin.query(`create database "${name}"`);
  const client = new pg.Client({ ...server, database: name });
  try {
    await client.connect();
    for (const file of migrationFiles(contract)) {
      await client.query("begin");
      await client.query("set local lock_timeout = '5s'");
      await client.query(readFileSync(join(contract, "migrations", file), "utf8"));
      await client.query("commit");
    }
    return await snapshot(client);
  } finally {
    await client.end();
    await admin.query(`drop database "${name}" with (force)`);
    await admin.end();
  }
}

/** @param {unknown} value */
export const jsonText = (value) => `${JSON.stringify(value, null, 2)}\n`;

if (import.meta.main) {
  const [serverUrl, out = join(CONTRACT, "schema", "migrated.json")] = process.argv.slice(2);
  if (!serverUrl) {
    console.error("usage: node tools/vectors/schema.mjs <loopback postgres url> [<out file>]");
    process.exit(2);
  }
  writeFileSync(out, jsonText(await migratedSchema(serverUrl)));
}
