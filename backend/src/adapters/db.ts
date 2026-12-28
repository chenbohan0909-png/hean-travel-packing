import { Pool, PoolClient, types } from "pg";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
types.setTypeParser(1082, (v) => v);
types.setTypeParser(1700, Number);
export type Db = PoolClient;
export async function transaction<T>(pool: Pool, fn: (db: Db) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const value = await fn(db);
    await db.query("COMMIT");
    return value;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}
export const digest = (s: string) =>
  createHash("sha256").update(s).digest("hex");
// Apply only a suffix of the checked-in migration history. Refuse missing,
// reordered, or rewritten migrations before the API or worker can start.
function migrationFiles() {
  return readdirSync(__dirname + "/../../db/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((name) => {
      const sql = readFileSync(__dirname + "/../../db/migrations/" + name, "utf8");
      return { name, sql, checksum: digest(sql) };
    });
}
async function pending(db: Db) {
  const files = migrationFiles();
  const applied = (
    await db.query<{ name: string; checksum: string }>(
      "SELECT name,checksum FROM migrations ORDER BY name",
    )
  ).rows;
  for (const [index, row] of applied.entries()) {
    const file = files[index];
    if (!file || row.name !== file.name || row.checksum !== file.checksum)
      throw Error("Migration history mismatch");
  }
  return files.slice(applied.length);
}
export const verifySchema = (pool: Pool) =>
  transaction(pool, async (db) => {
    if ((await pending(db)).length) throw Error("Pending migrations");
  });
export const migrate = (pool: Pool) =>
  transaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(167218)");
    await db.query(
      "CREATE TABLE IF NOT EXISTS migrations(name text PRIMARY KEY, checksum text NOT NULL)",
    );
    for (const { name, sql, checksum } of await pending(db)) {
      await db.query(sql);
      await db.query("INSERT INTO migrations VALUES($1,$2)", [name, checksum]);
    }
  });
export function fingerprint(value: unknown) {
  return digest(
    JSON.stringify(value, (_, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, v[k]]),
          )
        : v,
    ),
  );
}
