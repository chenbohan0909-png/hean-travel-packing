import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { harness } from "./helpers/harness.mjs";
import { runOnce } from "../dist/modules/operations/worker.js";
import { recover, claim } from "../dist/modules/operations/queue.js";
import { transaction } from "../dist/adapters/db.js";
import { config } from "../dist/config/index.js";
import { resolveDate } from "../dist/skills/understand-trip/index.js";

const weather = {
  status: "forecast",
  detail: "本地测试固定数据",
  source: "fixture",
};
const item = (name, scope = "personal") => ({
  op: "add_item",
  name,
  scope,
  unit: "瓶",
});
const generated = (name) => ({
  name,
  scope: "personal",
  unit: "件",
  quantity: 1,
  priority: "recommended",
  selected: true,
  reason: "测试",
});
const missing = (name) => ({
  kind: "missing",
  name,
  member: null,
  item_ids: [],
  reason: "温泉",
  action: "add",
  quantity: 1,
  unit: "件",
});
const text = { timezone: "Asia/Shanghai", text: "周五去杭州两天" };
const manual = {
  timezone: text.timezone,
  trip: {
    city: "杭州",
    start_date: "2027-02-01",
    end_date: "2027-02-02",
    planned_people: 2,
    activities: ["温泉"],
  },
};
const generate = (names) => ({
  weather_note: "晴",
  items: names.map(generated),
});
test("外部开关和时区日期", () => {
  const env = {
    DATABASE_URL: "postgres://localhost/test",
    TOKEN_KEY: randomUUID(),
    MODEL_API_KEY: "dummy",
    MODEL_ENDPOINT: "https://example.invalid",
    ALLOW_EXTERNAL: "true",
    ALLOW_PAID: "true",
  };
  assert.equal(config(env).providers.complete, undefined);
  assert.throws(() => config({ ...env, LOCAL_LOGIN: "true" }));
  assert.equal(
    resolveDate("周五", "Asia/Shanghai", "2027-01-07T21:00:00Z"),
    "2027-01-08",
  );
  assert.equal(
    resolveDate("明天", "Asia/Shanghai", "2027-01-07T21:00:00Z"),
    "2027-01-09",
  );
});
test("第一阶段协作与异步接口", async (t) => {
  let reply,
    received,
    calls = 0;
  const providers = {
    complete: async (request) => {
      calls++;
      received = JSON.parse(request.user);
      const result = await reply(received);
      return {
        text: typeof result === "string" ? result : JSON.stringify(result),
        providerId: "provider-test",
        usage: { total_tokens: 10 },
      };
    },
    weather: async () => weather,
    timeoutMs: 5000,
  };
  const { pool, req, login } = await harness(t, providers);
  const a = await login("a"),
    b = await login("b");
  const run = (id) => runOnce(pool, providers, id);
  const job = (id, u = a, status = 200) =>
    req(u, "operations/" + id, undefined, status).then((r) => r.data);
  async function setup(group = true, auto = false) {
    const d = (await req(a, "drafts", manual, 201)).data;
    const r = await req(
      a,
      "trips",
      {
        draft_id: d.draft_id,
        expected_revision: 0,
        mode: "group",
        generate: false,
      },
      201,
    );
    const root = "trips/" + r.data.trip_id;
    let v = 1;
    const post = async (
      url,
      payload = {},
      u = a,
      status = 200,
      revision = v,
      key,
    ) => {
      const result = await req(
        u,
        root + "/" + url,
        { expected_revision: revision, ...payload },
        status,
        key,
      );
      if (status === 200 && result.revision > v) v = result.revision;
      return result.data;
    };
    const read = async (u = a) => {
      const r = await req(u, root + "/checklist");
      v = r.revision;
      return r.data;
    };
    const change = async (u, ...operations) =>
      (await post("changes", { operations }, u)).changed_items;
    const invite = async () => {
      const link = await post("invites", {}, a, 201);
      const join = await req(b, "invites/join", {
        token: link.token,
        confirm: true,
      });
      v = join.revision;
      return join.data;
    };
    const bob = group ? await invite() : null;
    return {
      root,
      post,
      read,
      change,
      invite,
      bob,
      get v() {
        return v;
      },
      operation: auto
        ? (await post("generate", {}, a, 202)).operation_id
        : undefined,
    };
  }
  await t.test("P 保留日期原文、必填提示只一次、澄清上限与跳过", async () => {
    const fact = {
      city: null,
      date_text: "周五",
      days: 2,
      planned_people: null,
      activities: [],
      constraints: [],
    };
    reply = () => ({
      trip: fact,
      changes: [],
      missing: ["city"],
      question: null,
    });
    const d = (await req(a, "drafts", text, 201)).data;
    assert.ok(d.question);
    assert.equal(d.clarification, "unused");
    const patch = (v, payload, status = 200) =>
      req(
        a,
        "drafts/" + d.draft_id,
        { expected_revision: v, ...payload },
        status,
        undefined,
        {},
        "PATCH",
      );
    assert.equal((await patch(0, { text: "还没定" })).data.question, null);
    reply = () => ({
      trip: { ...fact, city: "杭州" },
      changes: ["目的地"],
      missing: [],
      question: "是否泡温泉？",
    });
    const x = (await patch(1, { text: "杭州" })).data;
    assert.equal(x.clarification, "asked");
    assert.equal(x.trip.date_text, "周五");
    assert.equal(
      Date.parse(x.trip.end_date) - Date.parse(x.trip.start_date),
      86400000,
    );
    await patch(2, { text: "是" }, 502);
    assert.equal(
      (await patch(3, { clarification: "skipped" })).data.question,
      null,
    );
    assert.equal(received.clarification, "asked");
  });
  await t.test("双方投票、专属隔离、拒绝、失效与转换", async () => {
    const { post, change, read, root, bob } = await setup();
    const members = (await read()).members;
    const alice = members.find((m) => m.member_id !== bob.member_id).member_id;
    const [privateItem] = await change(a, {
      ...item("本人专属"),
      audience_member_ids: [alice],
    });
    assert.equal((await read(b)).items.length, 0);
    await post(
      "changes",
      {
        operations: [
          { op: "edit_item", item_id: privateItem.item_id, target_qty: 3 },
        ],
      },
      b,
      403,
    );
    const [one] = await change(a, item("洗发水"));
    const [two] = await change(b, item("洗发露"));
    const refs = [];
    for (const [u, i, mid] of [
      [a, one, alice],
      [b, two, bob.member_id],
    ]) {
      const portion_id = i.portions.find((p) => p.member_id === mid).portion_id;
      refs.push(portion_id);
      await change(
        u,
        { op: "confirm", item_id: i.item_id, qty: 1 },
        {
          op: "set_profile",
          portion_id,
          use: "洗护",
          spec: "100ml",
          usage_group: "全队",
          sharing_preference: "willing",
        },
      );
    }
    const propose = () =>
      post("share-proposals", {
        source_portion_ids: refs,
        proposed_name: "洗发水",
        unit: "瓶",
        target_qty: 1,
      });
    const vote = (id, u, q, status = 200) =>
      post(
        "share-proposals/" + id + "/votes",
        q === null ? { choice: "reject" } : { choice: "accept", claim_qty: q },
        u,
        status,
      );
    const first = await propose();
    await vote(first.proposal_id, a, 1);
    assert.equal((await vote(first.proposal_id, b, null)).status, "rejected");
    const stale = await propose();
    await change(b, { op: "set_quantity", portion_id: refs[1], qty: 2 });
    await vote(stale.proposal_id, a, 1, 409);
    const { proposal_id } = await propose();
    await vote(proposal_id, a, 1);
    await vote(proposal_id, b, 1, 409);
    const result = await vote(proposal_id, b, 0);
    assert.equal(result.gap_qty, 0);
    const items = (await read()).items;
    assert.equal(
      items.find((i) => i.item_id === result.item_id).portions[0].state,
      "planned",
    );
    assert.ok(
      !items
        .flatMap((i) => i.portions)
        .some((x) => refs.includes(x.portion_id)),
    );
    assert.equal(
      (await req(b, root + "/share-proposals")).data.proposals.length,
      3,
    );
  });
  await t.test("G 已建行程生成、并发编辑、预览重新比较与一次提交", async () => {
    const s = await setup(false, true);
    reply = () => generate(["充电器", "泳衣", "拖鞋"]);
    await s.change(a, { ...item("充电器"), unit: "件" });
    await run(s.operation);
    const j = await job(s.operation);
    assert.equal(j.status, "succeeded", JSON.stringify(j));
    const path = "generation-previews/" + j.result_ref.preview_id;
    const read = async () => (await req(a, s.root + "/" + path)).data;
    const preview = await read();
    assert.equal(preview.skipped.length, 1);
    const selected = { candidate_ids: [preview.additions[0].candidate_id] };
    const old = s.v;
    await s.change(a, item("行李箱"));
    await s.post(path + "/apply", selected, a, 409, old);
    await read();
    await s.post(path + "/apply", selected);
    await s.post(path + "/apply", selected, a, 409);
    assert.equal((await s.read()).items.length, 3);
    assert.equal(
      (await s.read()).items.find((i) => i.name === preview.additions[0].name)
        .reason,
      "测试",
    );
    await s.post("generate", {}, a, 409);
  });
  await t.test("已创建的空行程单独生成只产生待确认责任", async () => {
    const s = await setup(false, true);
    reply = () => generate(["充电器"]);
    await run(s.operation);
    assert.equal((await s.read()).items[0].portions[0].state, "pending");
    assert.equal((await s.read()).items[0].reason, "测试");
    await s.change(a, {
      op: "edit_item",
      item_id: (await s.read()).items[0].item_id,
      name: "手机支架",
    });
    assert.equal((await s.read()).items[0].reason, null);
    await job(s.operation, b, 403);
  });
  await t.test("C 并发复用、零认领、匿名引用、独立采纳和过期建议", async () => {
    const s = await setup();
    const [water] = await s.change(a, {
      ...item("水", "shared"),
      target_qty: 2,
    });
    const before = calls;
    reply = () => ({
      suggestions: [
        missing("泳衣"),
        missing("拖鞋"),
        missing("浴巾"),
        { ...missing("水"), unit: "瓶" },
      ],
    });
    const check = () => s.post("checks", {}, a, 202);
    const [u, v] = await Promise.all([check(), check()]);
    assert.equal(u.operation_id, v.operation_id);
    await Promise.all([run(u.operation_id), run(v.operation_id)]);
    assert.equal(calls, before + 1);
    assert.deepEqual(received.items, []);
    assert.deepEqual(received.gaps, []);
    assert.deepEqual(
      received.members.map((m) => m.id),
      ["m1", "m2"],
    );
    const j = await job(u.operation_id);
    assert.equal(j.status, "succeeded", JSON.stringify(j));
    const cached = await s.post("checks");
    assert.equal(cached.reused, true);
    const url = s.root + "/checks/" + cached.run_id;
    await req(b, url, undefined, 403);
    const list = (await req(a, url)).data.suggestions;
    assert.equal(list.length, 4);
    assert.equal(
      list.filter(
        (i) =>
          i.kind === "quantity" &&
          i.item_ids[0] === water.item_id &&
          i.quantity === 2,
      ).length,
      1,
    );
    const decide = (name, action, status = 200) =>
      s.post(
        "suggestions/" +
          list.find((i) => i.name === name).suggestion_id +
          "/decisions",
        { action },
        a,
        status,
        4,
      );
    await decide("泳衣", "accept");
    await decide("拖鞋", "accept");
    await s.change(b, item("浴巾"), {
      op: "claim",
      item_id: water.item_id,
      qty: 1,
    });
    await decide("浴巾", "accept", 409);
    reply = (input) => ({
      suggestions: [
        {
          kind: "quantity",
          name: "水",
          item_ids: [input.gaps[0].item_id],
          quantity: 1,
          unit: "瓶",
          reason: "缺一瓶",
          member: null,
          action: "adjust",
        },
      ],
    });
    const next = await check();
    await run(next.operation_id);
    assert.equal(received.gaps[0].missing, 1);
    assert.equal(JSON.stringify(received).includes(water.item_id), false);
    const result = await job(next.operation_id);
    const sid = (await req(a, s.root + "/checks/" + result.result_ref.run_id))
      .data.suggestions[0].suggestion_id;
    await s.change(a, { op: "claim", item_id: water.item_id, qty: 1 });
    await s.post(
      "suggestions/" + sid + "/decisions",
      { action: "accept" },
      a,
      409,
    );
  });
  await t.test("取消后迟到、发出前重启、未知结果不重发", async () => {
    const s = await setup(false);
    const request = () => s.post("generate", {}, a, 202);
    const id = (await request()).operation_id;
    let resolve, started;
    const sent = new Promise((r) => (started = r));
    reply = () =>
      new Promise((r) => {
        resolve = r;
        started();
      });
    const pending = run(id);
    await sent;
    await req(a, "operations/" + id + "/cancel", {});
    resolve(generate(["迟到"]));
    await pending;
    assert.equal((await job(id)).status, "cancelled");
    assert.equal((await s.read()).items.length, 0);
    const second = (await request()).operation_id;
    await transaction(pool, (db) => claim(db, second));
    const expire = async () => {
      await pool.query(
        "UPDATE operations SET lease_until=now()-interval '1 second' WHERE id=$1",
        [second],
      );
      await transaction(pool, recover);
    };
    await expire();
    assert.equal((await job(second)).status, "queued");
    await transaction(pool, (db) => claim(db, second));
    await pool.query("UPDATE operations SET sent_at=now() WHERE id=$1", [
      second,
    ]);
    await expire();
    assert.equal((await job(second)).status, "uncertain");
    assert.equal((await request()).operation_id, second);
    assert.equal(await run(second), false);
  });
  await t.test("格式错误、权限撤销与解散后缓存不可读", async () => {
    const s = await setup();
    reply = () => "{";
    const id = (await s.post("checks", {}, a, 202)).operation_id;
    await run(id);
    assert.equal((await job(id)).error_code, "AI_OUTPUT_INVALID");
    const other = (await s.post("checks", {}, b, 202)).operation_id;
    await s.post("leave", {}, b);
    await job(other, b, 403);
    assert.equal(await run(other), false);
    const d = await s.post("closure-intents");
    await s.post("dissolve", {
      confirmation_token: d.confirmation_token,
      confirm: true,
    });
    await job(id, a, 403);
  });

  await t.test("替代、忽略和条件改变后重新显示", async () => {
    const s = await setup(false);
    const [row] = await s.change(a, item("浴袍"));
    await s.change(a, { op: "confirm", item_id: row.item_id, qty: 1 });
    reply = () => ({ suggestions: [missing("浴巾"), missing("泳衣")] });
    const fetchList = async () => {
      const start = await s.post("checks", {}, a, 202);
      await run(start.operation_id);
      const j = await job(start.operation_id);
      assert.equal(j.status, "succeeded");
      return (await req(a, s.root + "/checks/" + j.result_ref.run_id)).data
        .suggestions;
    };
    const original = await fetchList();
    const decide = (name, data) =>
      s.post(
        "suggestions/" +
          original.find((x) => x.name === name).suggestion_id +
          "/decisions",
        data,
      );
    await decide("浴巾", {
      action: "substitute",
      substitute_item_id: row.item_id,
    });
    await decide("泳衣", { action: "ignore" });
    assert.equal((await fetchList()).length, 0);
    await s.change(a, { op: "decline", item_id: row.item_id });
    const again = await fetchList();
    assert.deepEqual(
      again.map((x) => x.name),
      ["浴巾"],
    );
    await s.post("suggestions/" + again[0].suggestion_id + "/decisions", {
      action: "modify",
      changes: { name: "速干浴巾", unit: "条" },
    });
    assert.ok((await s.read()).items.some((x) => x.name === "速干浴巾"));
  });
  await t.test("成员重入不可读取旧检查和个人专属行", async () => {
    const s = await setup();
    await s.change(b, {
      ...item("专属"),
      audience_member_ids: [s.bob.member_id],
    });
    reply = () => ({ suggestions: [] });
    const id = (await s.post("checks", {}, b, 202)).operation_id;
    await run(id);
    const ref = (await job(id, b)).result_ref;
    await s.post("leave", {}, b);
    await s.invite();
    await job(id, b, 403);
    await req(b, s.root + "/checks/" + ref.run_id, undefined, 403);
    assert.equal((await s.read(b)).items.length, 0);
  });
  await t.test("并发更新行程使生成失效，结果不落库", async () => {
    const s = await setup(false, true);
    reply = async () => {
      await req(
        a,
        s.root,
        { expected_revision: 1, activities: ["新活动"] },
        200,
        undefined,
        {},
        "PATCH",
      );
      return generate(["泳衣"]);
    };
    await run(s.operation);
    assert.equal((await job(s.operation)).error_code, "PREVIEW_EXPIRED");
    assert.equal((await s.read()).items.length, 0);
  });
});
