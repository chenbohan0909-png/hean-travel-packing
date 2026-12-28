import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { config } from "../dist/config/index.js";
import { harness } from "./helpers/harness.mjs";
import { runOnce } from "../dist/modules/operations/worker.js";

const requirement = "场馆要求自备泳衣";
const missing = (name = "泳衣", reason = "泡温泉，场馆要求自备泳衣") => ({
  kind: "missing",
  name,
  reason,
  action: "add",
  item_ids: [],
  member: null,
  quantity: 1,
  unit: "件",
});
const add = (name, scope = "personal") => ({
  op: "add_item",
  name,
  scope,
  unit: "瓶",
  target_qty: 2,
});
const pathFor = (s) => "suggestions/" + s.suggestion_id + "/decisions";

test("游客开关仅在本地离线开发默认开启", () => {
  const enabled = (env) =>
    config({
      DATABASE_URL: "postgres://localhost/dev",
      TOKEN_KEY: randomUUID(),
      NODE_ENV: "development",
      ...env,
    }).settings.demoGuest;
  assert.equal(enabled({}), true);
  assert.equal(enabled({ DEMO_GUEST: "false" }), false);
  assert.equal(enabled({ NODE_ENV: "production" }), false);
  assert.equal(enabled({ ALLOW_EXTERNAL: "true" }), false);
  assert.equal(enabled({ DEMO_GUEST: "true", ALLOW_EXTERNAL: "true" }), true);
});

test("Demo 游客与四项设计稿回归", async (t) => {
  const weather = [];
  let results;
  const providers = {
    weather: async (loc) => {
      weather.push(loc);
      return {
        status: "forecast",
        detail: loc.city + "固定数据",
        source: "fixture",
      };
    },
    complete: async ({ module, user }) => {
      const data = JSON.parse(user);
      if (module === "G")
        return {
          text: JSON.stringify({
            weather_note: "固定数据",
            items: [
              {
                name: "帽子",
                quantity: 1,
                scope: "personal",
                unit: "件",
                priority: "recommended",
                selected: true,
                reason: data.trip.city,
              },
            ],
          }),
        };
      assert.equal(module, "C");
      return { text: JSON.stringify({ suggestions: await results(data) }) };
    },
  };
  const { req, pool } = await harness(t, providers, { demoGuest: true });
  const guest = async () =>
    (await req("", "sessions/guest", { display_name: "游客" })).data;
  await req("", "sessions/guest", { user_id: randomUUID() }, 400);
  async function setup() {
    results = () => [missing()];
    const first = await guest(),
      second = await guest();
    assert.notEqual(first.user.id, second.user.id);
    const a = first.session_token,
      b = second.session_token;
    const draft = await req(
      a,
      "drafts",
      {
        timezone: "Asia/Shanghai",
        trip: {
          city: "杭州",
          place_id: "old",
          start_date: "2027-05-14",
          end_date: "2027-05-15",
          planned_people: 2,
          activities: ["泡温泉"],
          constraints: [requirement],
        },
      },
      201,
    );
    const created = await req(
      a,
      "trips",
      { expected_revision: 0, draft_id: draft.data.draft_id, mode: "group" },
      201,
    );
    const trip = created.data.trip_id,
      root = "trips/" + trip;
    const invitation = await req(
      a,
      root + "/invites",
      { expected_revision: 1 },
      201,
    );
    const join = () =>
      req(b, "invites/join", { confirm: true, token: invitation.data.token });
    const member = await join();
    let revision = member.revision;
    const read = async (u = a) => (await req(u, root + "/checklist")).data;
    const write = async (
      path,
      body = {},
      user = a,
      status = 200,
      key,
      version = revision,
    ) => {
      const r = await req(
        user,
        root + (path ? "/" + path : ""),
        { expected_revision: version, ...body },
        status,
        key,
        {},
        path ? "POST" : "PATCH",
      );
      if (r.status < 300 && r.revision > revision) revision = r.revision;
      return r.data ?? r.error;
    };
    const changes = async (u, ...operations) =>
      (await write("changes", { operations }, u)).changed_items;
    const run = async (path = "checks", u = a) => {
      const j = await write(
        path,
        path === "generate" ? { preview_only: true } : {},
        u,
        202,
      );
      await runOnce(pool, providers, j.operation_id);
      const result = (await req(u, "operations/" + j.operation_id)).data;
      assert.equal(result.status, "succeeded", JSON.stringify(result));
      return { ...result.result_ref, operation_id: j.operation_id };
    };
    const inspect = async (u = a) => {
      const result = await run("checks", u);
      const data = (await req(u, root + "/checks/" + result.run_id)).data;
      assert.deepEqual(
        result.new_suggestion_ids.toSorted(),
        data.suggestions.map((s) => s.suggestion_id).sort(),
      );
      return data;
    };
    const rejoin = async () => {
      await write("leave", {}, b);
      revision = (await join()).revision;
    };
    return {
      a,
      b,
      root,
      trip,
      owner: created.data.member_id,
      peer: member.data.member_id,
      write,
      changes,
      read,
      run,
      inspect,
      rejoin,
      get revision() {
        return revision;
      },
    };
  }

  await t.test(
    "09 换城市清掉旧地点编号和派生结果，保留双方清单、认领与装包",
    async () => {
      const s = await setup();
      const [water] = await s.changes(s.a, add("水", "shared"));
      const [claimed] = await s.changes(s.b, {
        op: "claim",
        item_id: water.item_id,
        qty: 1,
      });
      await s.changes(s.b, {
        op: "set_state",
        portion_id: claimed.portions[0].portion_id,
        state: "packed",
      });
      const before = await s.read(s.b);
      const ownerBefore = await s.read();
      const check = await s.inspect();
      const preview = await s.run("generate");
      const job = await s.write("generate", { preview_only: true }, s.a, 202);
      for (const bad of [
        { city: " " },
        { timezone: "Invalid/Timezone" },
        { place_id: "" },
      ])
        await s.write("", bad, s.a, 400);
      await s.write("", { city: "苏州" }, s.b, 403);
      await s.write("", { city: "苏州" }, s.a, 409, undefined, s.revision - 1);
      const key = randomUUID(),
        v = s.revision;
      const patch = () => s.write("", { city: "苏州" }, s.a, 200, key, v);
      const res = await patch();
      assert.equal(res.changes.place_id, null);
      assert.equal(res.changes.timezone, "Asia/Shanghai");
      assert.deepEqual(await patch(), res);
      const after = await s.read(s.b);
      assert.equal(after.trip.city, "苏州");
      assert.equal(after.trip.place_id, null);
      assert.deepEqual(after.items, before.items);
      assert.deepEqual(after.progress, before.progress);
      assert.deepEqual((await s.read()).progress, ownerBefore.progress);
      assert.equal((await req(s.a, "trips")).data.items[0].city, "苏州");
      const old = (await req(s.a, s.root + "/checks/" + check.run_id)).data;
      assert.equal(old.suggestions[0].valid, false);
      assert.equal(old.meta.weather.detail, null);
      const past = (await req(s.a, "operations/" + preview.operation_id)).data;
      assert.equal(past.detail, null);
      assert.equal(past.result_ref.weather_note, undefined);
      assert.equal(
        (
          await s.write(
            pathFor(check.suggestions[0]),
            { action: "accept" },
            s.a,
            409,
          )
        ).code,
        "STALE_SUGGESTION",
      );
      assert.equal(
        (
          await req(
            s.a,
            s.root + "/generation-previews/" + preview.preview_id,
            undefined,
            409,
          )
        ).error.code,
        "PREVIEW_EXPIRED",
      );
      assert.equal(
        (await req(s.a, "operations/" + job.operation_id)).data.status,
        "cancelled",
      );
      assert.equal(await runOnce(pool, providers, job.operation_id), false);
      assert.equal((await s.inspect()).meta.weather.detail, "苏州固定数据");
      assert.equal(weather.at(-1).place_id, null);
      await s.write("", {
        city: "东京",
        place_id: "new",
        timezone: "Asia/Tokyo",
      });
      await s.inspect();
      assert.equal(weather.at(-1).timezone, "Asia/Tokyo");
      assert.equal(weather.at(-1).place_id, "new");
      await s.write("", { place_id: null });
      assert.equal((await s.read()).trip.place_id, null);
    },
  );

  await t.test("换目的地后迟到的检查结果不能写回", async () => {
    const s = await setup();
    const started = Promise.withResolvers(),
      answer = Promise.withResolvers();
    results = () => {
      started.resolve();
      return answer.promise;
    };
    const job = await s.write("checks", {}, s.a, 202);
    const running = runOnce(pool, providers, job.operation_id);
    await Promise.race([
      started.promise,
      running.then(() => assert.fail("检查任务未执行")),
    ]);
    try {
      await s.write("", { city: "南京" });
    } finally {
      answer.resolve([missing()]);
      await running;
    }
    const done = (await req(s.a, "operations/" + job.operation_id)).data;
    assert.equal(done.status, "cancelled");
    assert.equal(done.result_ref, null);
    const saved = await pool.query(
      "SELECT id FROM suggestions WHERE trip_id=$1",
      [s.trip],
    );
    assert.equal(saved.rowCount, 0);
  });

  await t.test("共用品改名后旧补量建议失效，重检后才能认领新物品", async () => {
    const s = await setup();
    results = () => [];
    const [item] = await s.changes(s.a, add("饮用水", "shared"));
    const first = await s.inspect();
    const original = first.suggestions[0];
    const revision = s.revision;
    assert.equal(original.name, "饮用水");
    assert.equal(original.quantity, 2);
    await s.changes(s.b, {
      op: "edit_item",
      item_id: item.item_id,
      name: "防晒霜",
    });
    const old = await req(s.a, s.root + "/checks/" + first.run_id);
    assert.equal(old.data.suggestions[0].valid, false);
    for (const v of [revision, s.revision]) {
      const error = await s.write(
        pathFor(original),
        { action: "accept" },
        s.a,
        409,
        undefined,
        v,
      );
      assert.equal(error.code, "STALE_SUGGESTION");
    }
    const current = await s.read();
    assert.equal(current.items[0].claimed_qty, 0);
    assert.equal(current.quantity_gaps[0].gap_qty, 2);
    const [fresh] = (await s.inspect()).suggestions;
    assert.equal(fresh.name, "防晒霜");
    assert.notEqual(fresh.suggestion_id, original.suggestion_id);
    await s.write(pathFor(fresh), { action: "accept" });
    assert.equal((await s.read(s.b)).items[0].claimed_qty, 2);
  });

  await t.test("补量建议不能指定受众，原始缺口不变时保留编号", async () => {
    const s = await setup();
    const [item] = await s.changes(s.a, add("饮用水", "shared"));
    await s.changes(s.b, { op: "claim", item_id: item.item_id, qty: 1 });
    results = (data) => [
      {
        kind: "quantity",
        name: "饮用水",
        quantity: 1,
        unit: "瓶",
        member: null,
        action: "adjust",
        item_ids: [data.gaps[0].item_id],
        reason: "缺一瓶",
      },
    ];
    const [gap] = (await s.inspect()).suggestions;
    await s.write(
      pathFor(gap),
      { action: "accept", audience_member_ids: [s.owner] },
      s.a,
      400,
    );
    await s.write(
      pathFor(gap),
      {
        action: "modify",
        changes: { target_qty: 1, audience_member_ids: [s.owner] },
      },
      s.a,
      400,
    );
    await s.write("", { activities: ["泡温泉", "散步"] });
    const recheck = await s.inspect();
    assert.equal(recheck.suggestions.length, 0);
    assert.equal(
      recheck.pending_suggestions[0].suggestion_id,
      gap.suggestion_id,
    );
    await s.write(pathFor(gap), { action: "accept" });
    assert.equal((await s.read(s.b)).items[0].gap_qty, 0);
  });

  await t.test(
    "11 本人直接采纳、修改后采纳、全员默认和非法受众回滚",
    async () => {
      const s = await setup();
      results = () => [missing(), missing("浴巾"), missing("拖鞋")];
      const list = (await s.inspect()).suggestions;
      const decide = (name) => pathFor(list.find((i) => i.name === name));
      const mine = [s.owner];
      for (const audience_member_ids of [
        [s.peer],
        [s.owner, randomUUID()],
        [s.owner, s.owner],
        [],
      ])
        await s.write(
          decide("泳衣"),
          { action: "accept", audience_member_ids },
          s.a,
          400,
        );
      await s.write(
        decide("泳衣"),
        {
          action: "modify",
          changes: { scope: "shared", audience_member_ids: mine },
        },
        s.a,
        400,
      );
      await s.write(
        decide("泳衣"),
        { action: "ignore", audience_member_ids: mine },
        s.a,
        400,
      );
      await s.write(
        decide("泳衣"),
        { action: "accept", audience_member_ids: mine },
        s.b,
        403,
      );
      assert.equal((await s.read()).items.length, 0);
      const key = randomUUID(),
        v = s.revision;
      const only = () =>
        s.write(
          decide("泳衣"),
          { action: "accept", audience_member_ids: mine },
          s.a,
          200,
          key,
          v,
        );
      assert.deepEqual(await only(), await only());
      await s.write(decide("浴巾"), {
        action: "modify",
        changes: {
          name: "速干浴巾",
          target_qty: 2,
          scope: "personal",
          audience_member_ids: mine,
        },
      });
      const first = await s.read(),
        second = await s.read(s.b);
      assert.equal(first.items.length, 2);
      assert.ok(
        first.items.every(
          (i) =>
            i.audience === "specific" &&
            i.portions.length === 1 &&
            i.portions[0].member_id === s.owner,
        ),
      );
      assert.equal(
        first.items.find((i) => i.name === "速干浴巾").target_qty,
        2,
      );
      assert.equal(first.progress.personal_remaining, 2);
      assert.deepEqual(second.items, []);
      assert.equal(second.progress.personal_total, 0);
      await s.write(decide("拖鞋"), { action: "accept" });
      assert.deepEqual(
        (await s.read(s.b)).items.map((i) => i.name),
        ["拖鞋"],
      );
      assert.deepEqual((await s.inspect()).suggestions, []);
      const towel = first.items.find((i) => i.name === "速干浴巾");
      await s.changes(s.a, { op: "remove_item", item_id: towel.item_id });
      assert.deepEqual(
        (await s.inspect()).suggestions.map((i) => i.name),
        ["浴巾"],
      );
      await s.rejoin();
      assert.deepEqual(
        (await s.read(s.b)).items.map((i) => i.name),
        ["拖鞋"],
      );
    },
  );

  await t.test(
    "重检沿用未处理建议，不重复提醒，忽略按相关条件、成员和入队周期隔离",
    async () => {
      const s = await setup();
      const [water] = await s.changes(s.a, add("饮用水", "shared"));
      const initial = await s.inspect();
      const original = initial.suggestions.find((i) => i.name === "泳衣");
      assert.equal(
        initial.suggestions.find((i) => i.kind === "quantity").quantity,
        2,
      );
      assert.equal(original.is_new, true);
      const cached = await s.write("checks");
      assert.equal(cached.reused, true);
      assert.deepEqual(cached.new_suggestion_ids, []);
      assert.equal(cached.run_id, initial.run_id);
      await s.changes(s.b, { op: "claim", item_id: water.item_id, qty: 1 });
      results = () => [missing(), missing("毛巾", "泡温泉时需要擦干")];
      const next = await s.inspect();
      assert.deepEqual(
        next.suggestions.map((x) => x.name).sort(),
        ["毛巾", "饮用水"].sort(),
      );
      const carried = next.pending_suggestions[0];
      assert.equal(carried.suggestion_id, original.suggestion_id);
      assert.equal(carried.is_new, false);
      assert.equal(carried.valid, true);
      await s.write("", {
        constraints: [requirement, "只带登机箱"],
        activities: ["泡温泉", "古镇漫步"],
      });
      const again = await s.inspect();
      assert.equal(again.suggestions.length, 0);
      assert.equal(again.pending_suggestions.length, 3);
      await s.write(
        pathFor(next.suggestions.find((i) => i.kind === "quantity")),
        { action: "accept" },
      );
      await s.write(pathFor(original), { action: "ignore" });
      await s.write(pathFor(next.suggestions.find((i) => i.name === "毛巾")), {
        action: "accept",
        audience_member_ids: [s.owner],
      });
      results = () => [missing()];
      assert.deepEqual((await s.inspect()).suggestions, []);
      await s.write("", {
        constraints: ["只带登机箱", requirement, "早上八点出发"],
      });
      const ignored = await s.inspect();
      assert.deepEqual(ignored.suggestions, []);
      assert.deepEqual(ignored.pending_suggestions, []);
      const peer = (await s.inspect(s.b)).suggestions[0];
      assert.notEqual(peer.suggestion_id, original.suggestion_id);
      await s.write(pathFor(peer), { action: "ignore" }, s.b);
      await s.rejoin();
      assert.deepEqual(
        (await s.inspect(s.b)).suggestions.map((i) => i.name).sort(),
        ["泳衣", "饮用水"].sort(),
      );
      await s.write("", { constraints: ["泳衣须备两件"] });
      const changed = (await s.inspect()).suggestions;
      assert.ok(
        changed.some(
          (i) =>
            i.name === "泳衣" && i.suggestion_id !== original.suggestion_id,
        ),
      );
    },
  );

  await t.test(
    "同名防晒霜和洗发水别名先提示核对，资料冲突或意愿不足不报，双人投票后才转换",
    async () => {
      const s = await setup();
      const rows = await s.changes(
        s.a,
        ...["洗发水", "洗发露", "防晒霜", "防晒霜"].map((name) => add(name)),
      );
      const [one, two] = rows.filter((i) => i.name === "防晒霜");
      const portion = (i, m) =>
        i.portions.find((p) => p.member_id === m).portion_id;
      const left = portion(one, s.owner),
        right = portion(two, s.peer);
      const confirm = (i, sharing_preference = "willing") => ({
        op: "confirm",
        item_id: i.item_id,
        qty: 1,
        sharing_preference,
      });
      await s.changes(
        s.a,
        confirm(one),
        confirm(rows.find((i) => i.name === "洗发露")),
      );
      await s.changes(
        s.b,
        confirm(two, "unwilling"),
        confirm(rows.find((i) => i.name === "洗发水")),
      );
      results = () => [];
      const sample = await s.inspect();
      assert.equal(sample.suggestions.length, 1);
      assert.equal(sample.suggestions[0].needs_profile, true);
      await s.changes(s.b, confirm(two));
      const pending = await s.inspect();
      const pair = pending.suggestions[0];
      assert.equal(pair.action, "review");
      assert.equal(pair.kind, "duplicate");
      assert.equal(pair.name, "防晒霜");
      assert.equal(pair.needs_profile, true);
      assert.deepEqual(
        pair.refs.map((x) => x.portion_id).sort(),
        [left, right].sort(),
      );
      await s.write(pathFor(pair), { action: "accept" }, s.a, 400);
      const proposal = {
        source_portion_ids: [left, right],
        proposed_name: "防晒霜",
        unit: "瓶",
        target_qty: 1,
      };
      await s.write("share-proposals", proposal, s.a, 409);
      const profile = (portion_id, spec = "100ml") => ({
        op: "set_profile",
        use: "防晒",
        spec,
        usage_group: "全队",
        sharing_preference: "willing",
        portion_id,
      });
      await s.changes(s.a, profile(left));
      await s.changes(s.b, profile(right, "200ml"));
      results = (snap) => [
        {
          kind: "duplicate",
          name: "防晒霜",
          item_ids: snap.items
            .filter((i) => i.name === "防晒霜")
            .map((i) => i.id),
          member: null,
          action: "review",
          quantity: null,
          unit: null,
          reason: "同名",
        },
      ];
      assert.deepEqual((await s.inspect()).suggestions, []);
      await s.changes(s.b, profile(right));
      const matched = await s.inspect();
      assert.equal(matched.suggestions.length, 1);
      assert.equal(matched.suggestions[0].needs_profile, false);
      assert.equal(matched.suggestions[0].name, "防晒霜");
      assert.equal(matched.pending_suggestions.length, 1);
      const { proposal_id } = await s.write("share-proposals", proposal);
      const vote = "share-proposals/" + proposal_id + "/votes";
      assert.equal(
        (await s.write(vote, { choice: "accept", claim_qty: 1 })).status,
        "pending",
      );
      assert.equal(
        (await s.write(vote, { choice: "accept", claim_qty: 0 }, s.b)).status,
        "converted",
      );
      assert.equal(
        (await s.read(s.b)).items.filter((i) => i.scope === "shared").length,
        1,
      );
    },
  );
  assert.equal(
    (await pool.query("SELECT count(*)::int n FROM provider_budget")).rows[0].n,
    0,
  );
  assert.equal(
    (await pool.query("SELECT count(*)::int n FROM identities")).rows[0].n,
    0,
  );
});
