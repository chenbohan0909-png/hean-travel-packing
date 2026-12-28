import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { isolatedPostgres } from "./helpers/postgres.mjs";
import handler from "../../api/index.js";

test("线上入口不使用本机转发，独立建库、创建行程、邀请与双端读取", async (t) => {
  const db = await isolatedPostgres();
  t.after(() => db.close());
  process.env.DATABASE_URL = db.url;
  process.env.TOKEN_KEY = randomUUID();
  delete process.env.MODEL_API_KEY;
  delete process.env.HEAN_BRIDGE;
  async function call(route, token, body) {
    const headers = { "idempotency-key": randomUUID() };
    if (token) headers.authorization = "Bearer " + token;
    if (body) headers["content-type"] = "application/json";
    let result;
    await handler(
      {
        method: body ? "POST" : "GET",
        url: "/api?route=" + encodeURIComponent(route),
        headers,
        body,
        socket: { remoteAddress: "127.0.0.1" },
      },
      {
        setHeader() {},
        end(v) {
          result = { status: this.statusCode, ...JSON.parse(v) };
        },
      },
    );
    assert.ok(
      result.status < 300,
      route + " " + result.status + " " + result.error?.code,
    );
    return result.data;
  }
  const a = (await call("sessions/guest", null, {})).session_token;
  const b = (await call("sessions/guest", null, {})).session_token;
  const draft = await call("drafts", a, {
    timezone: "Asia/Shanghai",
    trip: {
      city: "杭州",
      planned_people: 2,
      start_date: "2020-01-01",
      end_date: "2020-01-02",
    },
  });
  const { trip_id } = await call("trips", a, {
    draft_id: draft.draft_id,
    mode: "group",
    expected_revision: 0,
  });
  const path = "trips/" + trip_id;
  const invite = await call(path + "/invites", a, { expected_revision: 1 });
  await call("invites/join", b, { token: invite.token, confirm: true });
  await call(path + "/changes", a, {
    expected_revision: 3,
    operations: [
      {
        op: "add_item",
        name: "雨伞",
        scope: "shared",
        unit: "把",
        target_qty: 1,
      },
    ],
  });
  assert.equal((await call(path + "/checklist", b)).items[0].name, "雨伞");
});
