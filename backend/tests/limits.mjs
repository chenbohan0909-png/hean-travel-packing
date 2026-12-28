import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { harness } from "./helpers/harness.mjs";
import { runOnce } from "../dist/modules/operations/worker.js";
import {
  chatCompletion,
  forecast,
  wechat,
} from "../dist/adapters/providers.js";
import { config } from "../dist/config/index.js";

test("外部适配器只使用本地 HTTP 替身", async (t) => {
  const urls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const u = new URL(url);
    urls.push(u.host);
    assert.equal(options.redirect, "error");
    switch (u.host) {
      case "api.weixin.qq.com":
        return Response.json({ openid: "test-subject", session_key: "hidden" });
      case "geocoding-api.open-meteo.com":
        return Response.json({
          results: [
            {
              id: 1,
              name: "杭州",
              latitude: 30,
              longitude: 120,
              timezone: "Asia/Shanghai",
            },
          ],
        });
      case "api.open-meteo.com":
        return Response.json({
          daily: {
            time: [u.searchParams.get("start_date")],
            temperature_2m_min: [2],
            temperature_2m_max: [9],
            precipitation_probability_max: [20],
          },
        });
      case "example.invalid":
        return Response.json({
          id: "local-id",
          choices: [{ finish_reason: "stop", message: { content: "{}" } }],
          usage: { total_tokens: 2 },
        });
      default:
        throw Error("Unexpected host");
    }
  });
  const login = await wechat("app", "secret")("token");
  assert.deepEqual(login, { appId: "app", subject: "test-subject" });
  const today = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
  }).format(new Date());
  const w = await forecast(
    {
      city: "杭州",
      timezone: "Asia/Shanghai",
      start_date: today,
      end_date: today,
    },
    new AbortController().signal,
  );
  assert.equal(w.status, "forecast");
  const res = await chatCompletion(
    "https://example.invalid",
    "key",
  )({
    model: "fixture",
    system: "test",
    user: "{}",
    signal: new AbortController().signal,
  });
  assert.equal(res.text, "{}");
  assert.equal(urls.length, 4);
});
test("降级、复用、跨旅行隔离、付费上限与超时", async (t) => {
  let count = 0;
  const providers = {
    complete: async () => {
      count++;
      return { text: JSON.stringify({ suggestions: [] }) };
    },
    weather: async () => {
      throw Error();
    },
    retrieve: () => {
      throw Error();
    },
  };
  const { login, req, pool } = await harness(t, providers);
  const a = await login("a"),
    b = await login("b");
  async function create(user = a) {
    const draft = (
      await req(
        user,
        "drafts",
        {
          timezone: "Asia/Shanghai",
          trip: {
            city: "杭州",
            start_date: "2027-01-01",
            end_date: "2027-01-02",
          },
        },
        201,
      )
    ).data;
    return (
      "trips/" +
      (
        await req(
          user,
          "trips",
          { draft_id: draft.draft_id, mode: "solo", expected_revision: 0 },
          201,
        )
      ).data.trip_id
    );
  }
  const root = await create(),
    other = await create();
  const add = async (path, operations, expected_revision = 1, status = 200) =>
    req(a, path + "/changes", { expected_revision, operations }, status);
  const { item_id } = (
    await add(root, [
      {
        op: "add_item",
        scope: "shared",
        name: "水",
        target_qty: 2,
        unit: "瓶",
      },
    ])
  ).data.changed_items[0];
  await add(other, [{ op: "claim", item_id, qty: 1 }], 1, 400);
  const self = (await add(root, [{ op: "bring_self", item_id, qty: 1 }], 2))
    .data.changed_items[0];
  assert.equal(self.gap_qty, 2);
  const check = async (key) =>
    (await req(a, root + "/checks", { expected_revision: 3 }, 202, key)).data
      .operation_id;
  const job = async (id) => (await req(a, "operations/" + id)).data;
  const run = async (id) => {
    await runOnce(pool, providers, id);
    return job(id);
  };
  const id = await check("same");
  assert.equal(id, await check("same"));
  const degraded = await run(id);
  assert.deepEqual(degraded.degraded_tools, ["weather", "knowledge"]);
  assert.equal(degraded.source, null);
  assert.equal(degraded.detail, null);
  const audit = (
    await pool.query("SELECT * FROM ai_runs WHERE operation_id=$1", [id])
  ).rows[0];
  assert.equal(audit.retrieved_ids, null);
  assert.equal(count, 1);
  const next = await check();
  assert.notEqual(id, next);
  await req(b, "operations/" + id, undefined, 403);
  await req(a, "operations/" + next + "/cancel", {});
  assert.equal((await run(next)).status, "cancelled");
  const late = await check();
  await pool.query(
    "UPDATE operations SET deadline_at=now()-interval '1 minute' WHERE id=$1",
    [late],
  );
  assert.equal((await run(late)).status, "timed_out");
  providers.budget = { batch: "test", limit: 1 };
  assert.equal((await run(await check())).status, "succeeded");
  assert.equal((await run(await check())).error_code, "BUDGET_EXHAUSTED");
  assert.equal(count, 2);
  const close = (
    await req(a, root + "/closure-intents", { expected_revision: 3 })
  ).data;
  await req(a, root + "/dissolve", {
    expected_revision: 3,
    confirmation_token: close.confirmation_token,
    confirm: true,
  });
  await req(a, root + "/checklist", undefined, 403, undefined, {
    "if-none-match": '"3"',
  });
  await req(a, root + "/checks", { expected_revision: 3 }, 403, "same");
  await req(a, "operations/" + id, undefined, 403);
});
test("本地 HTTP 入口、缺凭证降级与限流", async (t) => {
  const { app, login, req, pool } = await harness(t);
  await req("", "sessions/guest", {}, 503);
  const offline = await (
    await import("../dist/app.js")
  ).buildApp(pool, randomUUID());
  t.after(() => offline.close());
  const base = await offline.listen({ host: "127.0.0.1", port: 0 });
  const r = await fetch(base + "/v1/sessions/wechat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: "fixture" }),
  });
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error.code, "PROVIDER_UNAVAILABLE");
  const u = await login("solo");
  const p = await req(
    u,
    "drafts",
    { timezone: "Asia/Shanghai", text: "测试" },
    503,
  );
  assert.ok(p.error.draft_id);
  const d = await req(
    u,
    "drafts/" + p.error.draft_id,
    {
      expected_revision: 0,
      trip: { city: "杭州", start_date: "2027-01-01", end_date: "2027-01-02" },
    },
    200,
    undefined,
    {},
    "PATCH",
  );
  const preview = await req(
    u,
    "trips",
    {
      expected_revision: d.revision,
      draft_id: p.error.draft_id,
      mode: "solo",
      generate: true,
    },
    200,
  );
  assert.equal(preview.data.generation_error, "PROVIDER_UNAVAILABLE");
  assert.equal(preview.data.trip_id, undefined);
  assert.deepEqual((await req(u, "trips")).data.items, []);
  const trip = await req(
    u,
    "trips",
    {
      expected_revision: d.revision,
      draft_id: p.error.draft_id,
      mode: "solo",
      additions: [
        { name: "身份证", quantity: 1, unit: "张", scope: "personal" },
      ],
    },
    201,
  );
  await req(
    u,
    "trips/" + trip.data.trip_id + "/checks",
    { expected_revision: 1 },
    503,
  );
  for (let index = 0; index < 121; index++) {
    const res = await app.inject({
      url: "/v1/trips",
      remoteAddress: "127.0.1.1",
    });
    assert.equal(res.statusCode, index < 120 ? 401 : 429);
  }
});
