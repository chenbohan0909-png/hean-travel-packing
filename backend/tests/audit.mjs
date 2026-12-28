import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { harness } from "./helpers/harness.mjs";
import { runOnce } from "../dist/modules/operations/worker.js";
import { computeGaps } from "../dist/checks/route.js";
import { transaction } from "../dist/adapters/db.js";

const manual = {
  timezone: "Asia/Shanghai",
  trip: {
    city: "杭州",
    start_date: "2027-03-01",
    end_date: "2027-03-02",
    planned_people: 2,
  },
};
const water = { op: "add_item", name: "水", unit: "瓶", scope: "shared" };
test("核对三位小数的业务差额与检查差额", () => {
  const facts = {
    snapshot: {
      items: [
        { id: "r1", scope: "shared", quantity: 999999999.998, unit: "升" },
      ],
    },
    demands: [{ id: "r1", target: 999999999.999, unit: "升", basis: "测试" }],
  };
  assert.equal(computeGaps(facts)[0].missing, 0.001);
});
test("V1.2 边界回归", async (t) => {
  let calls = 0,
    answer = () => ({ suggestions: [] });
  const providers = {
    complete: async (request) => {
      calls++;
      return { text: JSON.stringify(await answer(JSON.parse(request.user))) };
    },
    weather: async () => ({
      status: "forecast",
      source: "fixture",
      detail: "固定测试数据",
    }),
  };
  const { login, req, pool } = await harness(t, providers);
  const a = await login("alice"),
    b = await login("bob");
  async function setup() {
    const d = await req(a, "drafts", manual, 201);
    const trip = (
      await req(
        a,
        "trips",
        { expected_revision: 0, draft_id: d.data.draft_id, mode: "group" },
        201,
      )
    ).data;
    const path = "trips/" + trip.trip_id;
    const inv = await req(a, path + "/invites", { expected_revision: 1 }, 201);
    const join = await req(b, "invites/join", {
      token: inv.data.token,
      confirm: true,
    });
    const change = (u, v, operations, status = 200, key) =>
      req(
        u,
        path + "/changes",
        { expected_revision: v, operations },
        status,
        key,
      );
    const read = (u = a) => req(u, path + "/checklist");
    const queue = async (v, key) =>
      (await req(a, path + "/checks", { expected_revision: v }, 202, key)).data
        .operation_id;
    const op = async (id) => (await req(a, "operations/" + id)).data;
    return { path, trip, change, read, queue, op, bob: join.data };
  }
  await t.test("专属受众不能用于共用行，整批回滚并返回客户端错误", async () => {
    const { change, read, trip } = await setup();
    await change(
      a,
      3,
      [water, { ...water, audience_member_ids: [trip.member_id] }],
      400,
    );
    assert.equal((await read()).revision, 3);
  });
  await t.test("无法入库的日期和空字符在边界拒绝", async () => {
    for (const fields of [{ city: "杭\x00州" }, { start_date: "0000-01-01" }])
      await req(
        a,
        "drafts",
        { ...manual, trip: { ...manual.trip, ...fields } },
        400,
      );
  });
  await t.test("改期清除旧日期原文，缺省字段不变", async () => {
    const d = await req(
      a,
      "drafts",
      { ...manual, trip: { ...manual.trip, date_text: "下周一" } },
      201,
    );
    const p = await req(
      a,
      "drafts/" + d.data.draft_id,
      { expected_revision: 0, trip: { start_date: "2027-03-02" } },
      200,
      undefined,
      {},
      "PATCH",
    );
    assert.equal(p.data.trip.date_text ?? null, null);
    assert.equal(p.data.trip.city, "杭州");
  });
  await t.test("同一资源的 UUID 大小写不导致重复提交", async () => {
    const { path, change, read } = await setup();
    const key = randomUUID();
    await change(a, 3, [water], 200, key);
    await req(
      a,
      "trips/" + path.slice(6).toUpperCase() + "/changes",
      { expected_revision: 3, operations: [water] },
      200,
      key,
    );
    assert.equal((await read()).data.items.length, 1);
  });
  await t.test("用户停用后任务不得出站", async () => {
    const { queue, trip } = await setup();
    const id = await queue(3);
    const before = calls;
    try {
      await pool.query(
        "UPDATE users SET status='disabled' WHERE id=(SELECT owner_id FROM trips WHERE id=$1)",
        [trip.trip_id],
      );
      await runOnce(pool, providers, id);
      assert.equal(calls, before);
      assert.equal(
        (
          await pool.query("SELECT error_code FROM operations WHERE id=$1", [
            id,
          ])
        ).rows[0].error_code,
        "FORBIDDEN",
      );
    } finally {
      await pool.query("UPDATE users SET status='active'");
    }
  });
  await t.test("最后一次成功修改后的管理人必须仍是在队唯一管理人", async () => {
    const { trip } = await setup();
    await assert.rejects(
      transaction(pool, (db) =>
        db.query("UPDATE trip_members SET role='member' WHERE trip_id=$1", [
          trip.trip_id,
        ]),
      ),
      { code: "23514" },
    );
  });
  await t.test("缺口建议在装包后不能静默重置已有认领", async () => {
    const { path, change, queue, op } = await setup();
    const row = (await change(a, 3, [{ ...water, target_qty: 2 }])).data
      .changed_items[0];
    const p = (
      await change(a, 4, [{ op: "claim", item_id: row.item_id, qty: 1 }])
    ).data.changed_items[0].portions[0];
    answer = () => ({
      suggestions: [
        {
          kind: "quantity",
          action: "adjust",
          item_ids: ["r1"],
          member: null,
          unit: "瓶",
          quantity: 1,
          name: "水",
          reason: "缺一瓶",
        },
      ],
    });
    const id = await queue(5);
    await runOnce(pool, providers, id);
    const ref = (await op(id)).result_ref;
    const sid = (await req(a, path + "/checks/" + ref.run_id)).data
      .suggestions[0].suggestion_id;
    await change(a, 5, [
      { op: "set_state", portion_id: p.portion_id, state: "packed" },
    ]);
    await req(
      a,
      path + "/suggestions/" + sid + "/decisions",
      { action: "accept", expected_revision: 5 },
      409,
    );
  });
  await t.test("专属项不会让其他人的空清单显示本人收齐", async () => {
    const { change, read, trip } = await setup();
    await change(a, 3, [
      { ...water, scope: "personal", audience_member_ids: [trip.member_id] },
    ]);
    const other = (await read(b)).data;
    assert.equal(other.items.length, 0);
    assert.equal(other.progress.personal_complete, false);
  });

  await t.test(
    "可选共用物品分成员激活，取消本人选择不撤掉队友选择",
    async () => {
      const { change, read } = await setup();
      const added = await change(a, 3, [{ ...water, priority: "optional" }]);
      const row = added.data.changed_items[0];
      assert.equal(row.activation_state, "suggested");
      const select = (selected) => [
        { op: "select_optional", item_id: row.item_id, selected },
      ];
      await change(a, 4, select(true));
      await change(b, 5, select(false), 403);
      await change(b, 5, select(true));
      await change(a, 6, select(false));
      assert.equal((await read()).data.items[0].gap_qty, 1);
      assert.equal((await read(b)).data.items[0].selected_by_me, true);
      await change(b, 7, select(false));
      assert.equal((await read()).data.items[0].gap_qty, 0);
    },
  );
  await t.test("只有本人或团队已认领的物品能作为自己的替代", async () => {
    const { change, queue, op, path } = await setup();
    const row = (
      await change(a, 3, [{ ...water, scope: "personal", name: "浴袍" }])
    ).data.changed_items[0];
    await change(b, 4, [{ op: "confirm", qty: 1, item_id: row.item_id }]);
    answer = () => ({
      suggestions: [
        {
          kind: "missing",
          item_ids: [],
          member: null,
          reason: "洗澡",
          name: "浴巾",
          unit: "条",
          quantity: 1,
          action: "add",
        },
      ],
    });
    const id = await queue(5);
    await runOnce(pool, providers, id);
    const run = (await op(id)).result_ref.run_id;
    const sid = (await req(a, path + "/checks/" + run)).data.suggestions[0]
      .suggestion_id;
    await req(
      a,
      path + "/suggestions/" + sid + "/decisions",
      {
        action: "substitute",
        substitute_item_id: row.item_id,
        expected_revision: 5,
      },
      400,
    );
  });
  await t.test("更改行程后改回原值不能复活旧预览", async () => {
    const { path, op } = await setup();
    answer = () => ({
      weather_note: "测试数据",
      items: [
        {
          name: "水杯",
          scope: "personal",
          unit: "个",
          quantity: 1,
          priority: "recommended",
          selected: true,
          reason: "饮水",
        },
      ],
    });
    const id = (
      await req(
        a,
        path + "/generate",
        { expected_revision: 3, preview_only: true },
        202,
      )
    ).data.operation_id;
    await runOnce(pool, providers, id);
    const preview = (await op(id)).result_ref.preview_id;
    await req(a, path + "/generation-previews/" + preview);
    await req(
      a,
      path,
      { expected_revision: 3, activities: ["温泉"] },
      200,
      undefined,
      {},
      "PATCH",
    );
    await req(
      a,
      path,
      { expected_revision: 4, activities: [] },
      200,
      undefined,
      {},
      "PATCH",
    );
    assert.equal(
      (await req(a, path + "/generation-previews/" + preview, undefined, 409))
        .error.code,
      "PREVIEW_EXPIRED",
    );
  });
  await t.test(
    "P 解析未完成不能确认旧行程，删除后禁止重放其取消回执",
    async () => {
      let entered, finish;
      const signal = new Promise((r) => (entered = r));
      const gate = new Promise((r) => (finish = r));
      answer = async (input) => {
        entered();
        await gate;
        return { trip: input.known, changes: [], missing: [], question: null };
      };
      const draft = (await req(a, "drafts", manual, 201)).data;
      const pending = req(
        a,
        "drafts/" + draft.draft_id,
        { expected_revision: 0, text: "补充活动" },
        200,
        undefined,
        {},
        "PATCH",
      );
      await signal;
      const create = {
        draft_id: draft.draft_id,
        mode: "group",
        expected_revision: 1,
      };
      try {
        assert.equal(
          (await req(a, "trips", create, 409)).error.code,
          "DRAFT_PROCESSING",
        );
      } finally {
        finish();
      }
      await pending;
      const id = (
        await pool.query("SELECT id FROM operations WHERE draft_id=$1", [
          draft.draft_id,
        ])
      ).rows[0].id;
      const url = "operations/" + id + "/cancel",
        key = randomUUID();
      await req(a, url, {}, 200, key);
      const t = (await req(a, "trips", create, 201)).data.trip_id;
      const intent = await req(a, "trips/" + t + "/closure-intents", {
        expected_revision: 1,
      });
      await req(a, "trips/" + t + "/dissolve", {
        expected_revision: 1,
        confirmation_token: intent.data.confirmation_token,
        confirm: true,
      });
      await req(a, url, {}, 403, key);
    },
  );
});
