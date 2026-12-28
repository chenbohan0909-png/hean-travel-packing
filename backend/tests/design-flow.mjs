import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { harness } from "./helpers/harness.mjs";
import { runOnce } from "../dist/modules/operations/worker.js";

const trip = {
  city: "杭州",
  start_date: "2027-05-14",
  end_date: "2027-05-15",
  planned_people: 2,
};
const manual = { timezone: "Asia/Shanghai", trip };
const suggested = (name, unit, scope = "personal", priority = "required") => ({
  name,
  unit,
  scope,
  priority,
  quantity: 1,
  selected: priority !== "optional",
  reason: name + "的依据",
});
const items = [
  suggested("身份证", "张"),
  suggested("充电器", "个"),
  suggested("薄外套", "件"),
  suggested("洗发水", "瓶"),
  suggested("雨伞", "把", "personal", "optional"),
  suggested("饮用水", "瓶", "shared"),
];

test("雾蓝珍珠白 02、03、16 · 双游客 HTTP 和临时 PostgreSQL", async (t) => {
  let weather = "forecast",
    checkReply = () => [],
    generationCalls = 0,
    failGeneration = false;
  const locations = [];
  const providers = {
    weather: async (loc) => {
      locations.push(loc);
      if (weather === "fail") throw Error("offline");
      return {
        status: weather,
        source: "fixture",
        detail: loc.city + "固定数据",
      };
    },
    complete: async ({ module, user }) => {
      const data = JSON.parse(user);
      if (module === "P")
        return {
          text: JSON.stringify({
            trip: {
              city: "杭州",
              date_text: "2027-05-14",
              days: 2,
              planned_people: 2,
              activities: [],
              constraints: [],
            },
            missing: [],
            question: null,
            changes: [],
          }),
        };
      if (module === "C")
        return { text: JSON.stringify({ suggestions: checkReply(data) }) };
      generationCalls++;
      if (failGeneration) return { text: "{}" };
      const weather_note =
        data.weather.status === "unavailable"
          ? "天气未获取"
          : data.weather.status === "sample"
            ? "样例天气"
            : data.weather.detail;
      return { text: JSON.stringify({ weather_note, items }) };
    },
  };
  const { app, pool } = await harness(t, providers, { demoGuest: true });
  const base = (await app.listen({ host: "127.0.0.1", port: 0 })) + "/v1/";
  let requests = 0;
  async function http(
    token,
    url,
    body,
    status = 200,
    method = body ? "POST" : "GET",
    key = randomUUID(),
  ) {
    const headers = { "Idempotency-Key": key };
    if (token) headers.authorization = "Bearer " + token;
    if (body) headers["content-type"] = "application/json";
    const r = await fetch(base + url, {
      method,
      headers,
      body: JSON.stringify(body),
    });
    requests++;
    const result = await r.json();
    assert.equal(
      r.status,
      status,
      method + " " + url + " " + JSON.stringify(result).slice(0, 300),
    );
    return result.data ?? result.error;
  }
  const guest = async (name) =>
    (await http(null, "sessions/guest", { display_name: name })).session_token;
  const a = await guest("小李"),
    b = await guest("小王");
  const save = (body = manual) => http(a, "drafts", body, 201);
  const patch = (d, body) =>
    http(
      a,
      "drafts/" + d.draft_id,
      { expected_revision: d.revision, ...body },
      200,
      "PATCH",
    );
  const params = (d) => ({
    expected_revision: d.revision,
    draft_id: d.draft_id,
    mode: "group",
  });
  const begin = (d, key) =>
    http(a, "trips", { ...params(d), generate: true }, 202, "POST", key);
  const finish = async (j, user = a) => {
    assert.equal(await runOnce(pool, providers, j.operation_id), true);
    const op = await http(user, "operations/" + j.operation_id);
    assert.equal(op.status, "succeeded", JSON.stringify(op));
    return op.result_ref;
  };
  const preview = async (d) => finish(await begin(d));
  const publish = (d, p) => ({
    ...params(d),
    preview_id: p.preview_id,
    selections: p.items
      .filter((i) => i.selected)
      .map((i) => ({ candidate_id: i.candidate_id })),
  });

  await t.test(
    "02 天气早于生成，手填与一句话均可用，改日期、目的地或时区刷新，失败和样例有提示",
    async () => {
      const partial = await save({
        timezone: manual.timezone,
        trip: { city: "杭州" },
      });
      assert.equal(partial.weather.status, "not_requested");
      assert.equal(locations.length, 0);
      const key = randomUUID();
      const retry = () =>
        http(
          a,
          "drafts/" + partial.draft_id,
          { expected_revision: 0, trip },
          200,
          "PATCH",
          key,
        );
      const d = await retry();
      assert.equal(d.weather.detail, "杭州固定数据");
      assert.equal(d.weather.status, "forecast");
      const skipped = await patch(d, { clarification: "skipped" });
      assert.equal(skipped.weather_note, d.weather_note);
      assert.equal(locations.length, 1);
      const city = await patch(skipped, { trip: { city: "苏州" } });
      assert.equal(city.weather.detail, "苏州固定数据");
      await patch(city, {
        timezone: "Asia/Tokyo",
        trip: { city: "东京", start_date: "2027-05-13" },
      });
      assert.equal(locations.at(-1).timezone, "Asia/Tokyo");
      assert.equal(locations.at(-1).start_date, "2027-05-13");
      const calls = locations.length;
      assert.deepEqual(await retry(), d);
      assert.equal(locations.length, calls);
      weather = "sample";
      const natural = await save({
        text: "去杭州两天",
        timezone: manual.timezone,
      });
      assert.equal(natural.weather.status, "sample");
      assert.match(natural.weather_note, /样例/);
      weather = "fail";
      const failed = await save();
      assert.equal(failed.weather_note, "未获取到天气，先按行程和人数准备。");
      assert.deepEqual(failed.weather, {
        status: "unavailable",
        source: null,
        detail: null,
      });
      assert.equal(generationCalls, 0);
      assert.equal((await preview(failed)).weather.status, "unavailable");
      weather = "forecast";
    },
  );

  await t.test(
    "03 预览只属于草稿，编辑行程、过期和失败都不能发布旧结果",
    async () => {
      const d = await save(),
        p = await preview(d);
      const changed = await patch(d, { trip: { activities: ["泡温泉"] } });
      assert.equal(
        (await http(a, "trips", publish(changed, p), 409)).code,
        "PREVIEW_EXPIRED",
      );
      await http(a, "operations/" + p.preview_id, undefined, 409);
      const waiting = await begin(changed);
      const edited = await patch(changed, { trip: { planned_people: 3 } });
      assert.equal(await runOnce(pool, providers, waiting.operation_id), false);
      assert.equal(
        (await http(a, "operations/" + waiting.operation_id)).status,
        "cancelled",
      );
      const p2 = await preview(edited);
      await pool.query(
        "UPDATE weather_snapshots SET expires_at=now() WHERE draft_id=$1",
        [d.draft_id],
      );
      assert.equal(
        (await http(a, "trips", publish(edited, p2), 409)).code,
        "PREVIEW_EXPIRED",
      );
      await http(a, "operations/" + p2.preview_id, undefined, 409);
      failGeneration = true;
      const j = await begin(edited);
      await runOnce(pool, providers, j.operation_id);
      assert.equal(
        (await http(a, "operations/" + j.operation_id)).status,
        "failed",
      );
      failGeneration = false;
      assert.deepEqual((await http(a, "trips")).items, []);
    },
  );

  await t.test(
    "03 勾选、改量、取消和补录一次提交，16 缺口定位、撤销、补齐与重检",
    async () => {
      const d = await save();
      const before = locations.length,
        key = randomUUID();
      const j = await begin(d, key);
      assert.equal(j.trip_id, undefined);
      assert.equal((await begin(d)).operation_id, j.operation_id);
      assert.equal(
        (await http(a, "trips", params(d), 409)).code,
        "DRAFT_PROCESSING",
      );
      const p = await finish(j);
      assert.equal(locations.length, before);
      assert.equal(p.weather_note, d.weather.detail);
      assert.equal(p.items.find((i) => i.name === "雨伞").selected, false);
      const replay = await http(
        a,
        "trips",
        { ...params(d), generate: true },
        200,
        "POST",
        key,
      );
      assert.equal(replay.preview_id, p.preview_id);
      assert.equal(replay.trip_id, undefined);
      await http(b, "operations/" + j.operation_id, undefined, 403);
      await http(
        a,
        "trips/" + d.draft_id + "/invites",
        { expected_revision: 1 },
        403,
      );
      assert.equal((await pool.query("SELECT id FROM trips")).rowCount, 0);
      assert.deepEqual((await http(a, "trips")).items, []);
      const body = publish(d, p);
      body.selections = p.items
        .filter((i) => i.selected && i.name !== "洗发水")
        .map((i) => ({
          candidate_id: i.candidate_id,
          quantity: ["饮用水", "充电器"].includes(i.name) ? 2 : 1,
        }));
      body.additions = [
        {
          name: "眼镜",
          scope: "personal",
          quantity: 1,
          unit: "副",
          only_me: true,
        },
      ];
      await http(b, "trips", body, 403);
      await http(
        a,
        "trips",
        { ...body, selections: [{ candidate_id: randomUUID() }] },
        400,
      );
      await http(
        a,
        "trips",
        { ...body, selections: [body.selections[0], body.selections[0]] },
        400,
      );
      await http(
        a,
        "trips",
        { ...body, additions: [{ ...body.additions[0], scope: "shared" }] },
        400,
      );
      assert.equal((await pool.query("SELECT id FROM trips")).rowCount, 0);
      const receipt = randomUUID(),
        confirm = () => http(a, "trips", body, 201, "POST", receipt);
      const [created, retry] = await Promise.all([confirm(), confirm()]);
      assert.deepEqual(retry, created);
      await http(a, "trips", body, 409);
      assert.equal((await http(a, "trips")).items.length, 1);
      const root = "trips/" + created.trip_id + "/";
      const read = (user = a) => http(user, root + "checklist");
      const initial = await read();
      assert.equal(initial.trip.revision, 1);
      assert.equal(initial.items.length, 5);
      assert.equal(initial.progress.personal_total, 4);
      assert.equal(initial.progress.personal_packed, 0);
      assert.equal(initial.progress.waiting_members, 1);
      assert.ok(
        initial.items.every((i) => !["洗发水", "雨伞"].includes(i.name)),
      );
      const charger = initial.items.find((i) => i.name === "充电器");
      assert.equal(charger.portions[0].qty, 2);
      assert.equal(charger.portions[0].state, "planned");
      assert.equal(charger.reason, "充电器的依据");
      const water = initial.items.find((i) => i.name === "饮用水");
      assert.equal(initial.quantity_gaps[0].item_id, water.item_id);
      assert.equal(initial.quantity_gaps[0].gap_qty, 2);
      assert.deepEqual(water.portions, []);
      const invite = await http(
        a,
        root + "invites",
        { expected_revision: 1 },
        201,
      );
      const peer = await http(b, "invites/join", {
        token: invite.token,
        confirm: true,
      });
      const other = await read(b);
      assert.ok(!other.items.some((i) => i.name === "眼镜"));
      assert.equal(
        other.items
          .find((i) => i.name === "充电器")
          .portions.find((p) => p.member_id === peer.member_id).state,
        "pending",
      );
      const change = (user, v, ...operations) =>
        http(user, root + "changes", { operations, expected_revision: v });
      const claim = { op: "claim", item_id: water.item_id, qty: 1 };
      const partial = await change(b, 3, claim, { ...claim, op: "bring_self" });
      const card = partial.quantity_gaps[0];
      assert.equal(card.title, "饮用水还差 1 瓶");
      assert.equal(card.reason, "全队需要 2 瓶，小王已认领 1 瓶。");
      const packed = await change(
        a,
        4,
        ...["身份证", "薄外套"].map((name, index) => ({
          op: "set_state",
          portion_id: initial.items.find((i) => i.name === name).portions[0]
            .portion_id,
          state: index === 0 ? "carried" : "packed",
        })),
      );
      assert.deepEqual(
        [packed.progress.personal_packed, packed.progress.personal_total],
        [2, 4],
      );
      assert.deepEqual(card.claims, [
        { member_id: peer.member_id, display_name: "小王", qty: 1 },
      ]);
      const inspect = async (v) => {
        const ticket = await http(
          a,
          root + "checks",
          { expected_revision: v },
          202,
        );
        const ref = await finish(ticket);
        return http(a, root + "checks/" + ref.run_id);
      };
      const checked = await inspect(5);
      assert.deepEqual(checked.quantity_gaps, [card]);
      assert.equal(checked.suggestions.length, 1);
      const gap = checked.suggestions[0];
      assert.equal(gap.kind, "quantity");
      assert.deepEqual(gap.item_ids, [water.item_id]);
      assert.equal(gap.quantity, 1);
      const full = await change(a, 5, claim);
      assert.deepEqual(
        [full.progress.personal_packed, full.progress.personal_total],
        [2, 5],
      );
      assert.deepEqual(full.quantity_gaps, []);
      assert.deepEqual(
        (await http(a, root + "checks/" + checked.run_id)).quantity_gaps,
        [],
      );
      await http(
        a,
        root + "suggestions/" + gap.suggestion_id + "/decisions",
        { action: "accept", expected_revision: 5 },
        409,
      );
      const mine = full.changed_items[0].portions.find(
        (p) => p.member_id === created.member_id,
      );
      assert.deepEqual(
        (await change(a, 6, { op: "release", portion_id: mine.portion_id }))
          .quantity_gaps,
        [card],
      );
      checkReply = (data) =>
        Array(2).fill({
          kind: "quantity",
          name: "饮用水",
          quantity: 1,
          unit: "瓶",
          member: null,
          action: "adjust",
          item_ids: [data.gaps[0].item_id],
          reason: "缺一瓶",
        });
      const repeated = await inspect(7);
      assert.equal(
        repeated.suggestions.length + repeated.pending_suggestions.length,
        1,
      );
      const [active] = [
        ...repeated.suggestions,
        ...repeated.pending_suggestions,
      ];
      await http(
        a,
        root + "suggestions/" + active.suggestion_id + "/decisions",
        { action: "accept", expected_revision: 7 },
      );
      assert.deepEqual((await read(b)).quantity_gaps, []);
      assert.equal((await read(b)).progress.team_complete, false);
      assert.equal(
        (await pool.query("SELECT * FROM provider_budget")).rowCount,
        0,
      );
    },
  );
  t.diagnostic(requests + " 次本地 HTTP 请求。天气与生成/检查均为固定数据。");
});
