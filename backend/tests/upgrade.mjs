import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { isolatedPostgres } from "./helpers/postgres.mjs";
import { migrate, verifySchema, digest } from "../dist/adapters/db.js";

test("从 004 升级，保留当前选择并排除旧周期，迁移可重复执行", async (t) => {
  const pg = await isolatedPostgres();
  const pool = new Pool({ connectionString: pg.url, max: 1 });
  const ended = new Promise((resolve) =>
    pool.once("connect", (client) => client.once("end", resolve)),
  );
  t.after(async () => {
    await pool.end();
    await ended;
    await pg.close();
  });
  await pool.query(
    "CREATE TABLE migrations(name text PRIMARY KEY,checksum text NOT NULL)",
  );
  for (const name of [
    "001_manual.sql",
    "002_collaboration.sql",
    "003_operations.sql",
    "004_validity.sql",
  ]) {
    const sql = readFileSync("db/migrations/" + name, "utf8");
    await pool.query(sql);
    await pool.query("INSERT INTO migrations VALUES($1,$2)", [
      name,
      digest(sql),
    ]);
  }
  await assert.rejects(verifySchema(pool), /Pending migrations/);
  const one = async (sql, args) => (await pool.query(sql, args)).rows[0].id;
  const owner = await one("INSERT INTO users DEFAULT VALUES RETURNING id");
  const peer = await one("INSERT INTO users DEFAULT VALUES RETURNING id");
  const draft = await one(
    "INSERT INTO drafts(user_id,trip_data,missing,status) VALUES($1,'{}','{}','confirmed') RETURNING id",
    [owner],
  );
  const trip = await one(
    `INSERT INTO trips(draft_id,created_by,owner_id,mode,city,start_date,end_date,timezone,planned_people,activities,constraints,revision)
 VALUES($1,$2,$2,'group','杭州','2027-03-01','2027-03-02','Asia/Shanghai',2,'{}','{}',5) RETURNING id`,
    [draft, owner],
  );
  const a = await one(
    "INSERT INTO trip_members(trip_id,user_id,role) VALUES($1,$2,'owner') RETURNING id",
    [trip, owner],
  );
  const b = await one(
    "INSERT INTO trip_members(trip_id,user_id,membership_epoch) VALUES($1,$2,2) RETURNING id",
    [trip, peer],
  );
  const add = (name) =>
    one(
      "INSERT INTO items(trip_id,name,scope,unit,target_qty,priority,activation_state) VALUES($1,$2,'shared','瓶',1,'optional','active') RETURNING id",
      [trip, name],
    );
  const first = await add("饮用水"),
    second = await add("洗手液");
  async function event(v, actor, op, data) {
    await pool.query(
      "INSERT INTO trip_events VALUES($1,$2,$3,$4,$5,gen_random_uuid())",
      [trip, v, actor, op, JSON.stringify(data)],
    );
  }
  await event(1, a, "create", {});
  await event(2, a, "changes", [
    { op: "select_optional", selected: true, item_id: first },
  ]);
  await event(3, b, "changes", [
    { op: "select_optional", selected: true, item_id: second },
  ]);
  await event(4, b, "leave", {});
  await event(5, b, "join", {});
  // An older conversion left a declined portion on the source row.
  const original = await one(
    "INSERT INTO items(trip_id,name,scope,unit,target_qty,priority,activation_state) VALUES($1,'洗发露','personal','瓶',1,'required','active') RETURNING id",
    [trip],
  );
  const related = await one(
    "INSERT INTO items(trip_id,name,scope,unit,target_qty,priority,activation_state) VALUES($1,'洗发水','shared','瓶',1,'required','active') RETURNING id",
    [trip],
  );
  const source = async (m) =>
    one(
      `INSERT INTO portions(trip_id,item_id,member_id,membership_epoch,kind,qty,state,revoked_at)
    VALUES($1,$2,$3,1,'personal',1,'planned',now()) RETURNING id`,
      [trip, original, m],
    );
  const converted = [await source(a), await source(b)];
  const declined = await one(
    "INSERT INTO portions(trip_id,item_id,member_id,membership_epoch,kind,state) VALUES($1,$2,$3,2,'personal','declined') RETURNING id",
    [trip, original, b],
  );
  await pool.query(
    `INSERT INTO share_proposals(trip_id,source_refs,source_fingerprint,sources,proposed_name,unit,target_qty,status,result_item_id)
    VALUES($1,$2,'legacy','[]','洗发水','瓶',1,'converted',$3)`,
    [trip, converted, related],
  );
  await migrate(pool);
  await migrate(pool);
  await verifySchema(pool);
  assert.deepEqual((await pool.query("SELECT * FROM shared_choices")).rows, [
    { trip_id: trip, item_id: first, member_id: a, membership_epoch: 1 },
  ]);
  const events = (
    await pool.query(
      "SELECT revision,op,delta FROM trip_events ORDER BY revision",
    )
  ).rows;
  assert.deepEqual(
    events.map((e) => e.op),
    ["create", "changes", "changes", "leave", "join", "migration_007"],
  );
  assert.deepEqual(events.at(-1), {
    revision: 6,
    op: "migration_007",
    delta: { repaired_items: 2 },
  });
  assert.equal(
    (await pool.query("SELECT revision FROM trips")).rows[0].revision,
    6,
  );
  assert.equal(
    (
      await pool.query("SELECT activation_state FROM items WHERE id=$1", [
        second,
      ])
    ).rows[0].activation_state,
    "suggested",
  );
  const members = (await pool.query("SELECT display_name FROM trip_members"))
    .rows;
  assert.equal(new Set(members.map((m) => m.display_name)).size, 2);
  assert.equal(
    (await pool.query("SELECT count(*)::int n FROM items")).rows[0].n,
    4,
  );
  assert.ok(
    (await pool.query("SELECT archived_at FROM items WHERE id=$1", [original]))
      .rows[0].archived_at,
  );
  const old = (
    await pool.query("SELECT state,revoked_at FROM portions WHERE id=$1", [
      declined,
    ])
  ).rows[0];
  assert.equal(old.state, "declined");
  assert.ok(old.revoked_at);
  await pool.query(
    "UPDATE migrations SET checksum='modified' WHERE name='004_validity.sql'",
  );
  await assert.rejects(verifySchema(pool), /history mismatch/);
});
