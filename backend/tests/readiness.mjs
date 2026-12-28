import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { harness } from "./helpers/harness.mjs";
import { runOnce } from "../dist/modules/operations/worker.js";
import { recover } from "../dist/modules/operations/queue.js";
import { transaction } from "../dist/adapters/db.js";

const trip = {
  city: "杭州",
  start_date: "2027-05-14",
  end_date: "2027-05-15",
  planned_people: 2,
};
const draft = { timezone: "Asia/Shanghai", trip };
const personal = (name) => ({
  op: "add_item",
  name,
  scope: "personal",
  unit: "件",
});
const water = {
  ...personal("饮用水"),
  scope: "shared",
  unit: "瓶",
  priority: "optional",
};
const select = (item_id, selected) => ({
  op: "select_optional",
  item_id,
  selected,
});
const confirm = (item_id) => ({ op: "confirm", item_id, qty: 1 });
const pack = (portion_id, state = "packed") => ({
  op: "set_state",
  portion_id,
  state,
});
const claim = (item_id) => ({ op: "claim", item_id, qty: 1 });
const decline = (item_id) => ({ op: "decline", item_id });
const patch = (req, u, path, data, status = 200, key) =>
  req(u, path, data, status, key, {}, "PATCH");

test("赫安行囊 · 成员、邀请和清单回归", async (t) => {
  // Local protocol fixtures only. Nothing leaves the isolated test process.
  const providers = {
    weather: async () => ({
      status: "forecast",
      source: "fixture",
      detail: "本地固定数据",
    }),
    complete: async () => ({
      text: JSON.stringify({
        weather_note: "固定天气",
        items: [
          {
            name: "身份证",
            unit: "张",
            quantity: 1,
            scope: "personal",
            priority: "required",
            selected: true,
            reason: "住宿登记要用",
          },
        ],
      }),
    }),
  };
  const { req, pool, app, login } = await harness(t, providers);
  const a = await login("A"),
    b = await login("B"),
    c = await login("C");
  async function create(people = 2, display_name) {
    const d = await req(
      a,
      "drafts",
      { ...draft, trip: { ...trip, planned_people: people } },
      201,
    );
    const r = await req(
      a,
      "trips",
      {
        mode: "group",
        draft_id: d.data.draft_id,
        expected_revision: 0,
        display_name,
      },
      201,
    );
    const root = "trips/" + r.data.trip_id;
    const invite = await req(
      a,
      root + "/invites",
      { expected_revision: 1 },
      201,
    );
    const token = invite.data.token;
    const join = async (u, display_name, status = 200) =>
      req(u, "invites/join", { token, confirm: true, display_name }, status);
    const read = async (u = a) => (await req(u, root + "/checklist")).data;
    const change = async (u, v, ...operations) =>
      (await req(u, root + "/changes", { expected_revision: v, operations }))
        .data;
    return {
      root,
      tid: r.data.trip_id,
      owner: r.data.member_id,
      invite: invite.data,
      token,
      join,
      read,
      change,
    };
  }
  await t.test("昵称隔离、重名、重复加入和邀请预览的实时校验", async () => {
    const { root, tid, invite, token, join, read } = await create(2, "小李");
    const preview = async (u, status = 200) =>
      req(u, "invites/preview", { token }, status, "preview");
    const pre = await app.inject({
      method: "POST",
      url: "/v1/invites/preview",
      headers: { authorization: "Bearer " + b },
      payload: { token },
    });
    assert.equal(pre.statusCode, 200);
    const data = pre.json().data;
    assert.deepEqual(data, {
      ...trip,
      timezone: draft.timezone,
      joined_people: 1,
      owner_display_name: "小李",
      inviter_display_name: "小李",
      already_joined: false,
      expires_at: invite.expires_at,
    });
    await preview("", 401);
    await preview(b);
    assert.equal(
      (
        await pool.query("SELECT used_count FROM invites WHERE id=$1", [
          invite.invite_id,
        ])
      ).rows[0].used_count,
      0,
    );
    assert.equal((await req(a, root)).revision, 2);
    await req(b, root + "/checklist", undefined, 403);
    const rename = (u, v, name, status, key) =>
      patch(
        req,
        u,
        root + "/members/me",
        { expected_revision: v, display_name: name },
        status,
        key,
      );
    await rename(b, 2, "新名字", 403);
    assert.equal(
      (await join(b, " 小李 ", 409)).error.code,
      "DISPLAY_NAME_TAKEN",
    );
    assert.equal((await join(b, "小王")).data.display_name, "小王");
    assert.equal((await join(b, "王二")).data.display_name, "小王");
    assert.equal((await preview(b)).data.already_joined, true);
    assert.equal((await preview(c, 409)).error.code, "TRIP_FULL");
    await rename(b, 3, " ", 400);
    await rename(b, 3, "小李", 409);
    await rename(b, 2, "王同学", 409);
    for (let n = 0; n < 2; n++)
      assert.equal((await rename(b, 3, "王同学", 200, "rename")).revision, 4);
    assert.equal((await read(b)).me.display_name, "王同学");
    assert.deepEqual(
      (await read()).members.map((m) => m.display_name),
      ["小李", "王同学"],
    );
    await req(
      a,
      root + "/invites/" + invite.invite_id,
      undefined,
      200,
      undefined,
      { "if-match": '"4"' },
      "DELETE",
    );
    await preview(b, 410);
    assert.equal((await req(a, root)).revision, 5);
    const other = await create();
    assert.notEqual((await other.read()).me.display_name, "小李");
    await pool.query(
      "UPDATE invites SET expires_at=now()-interval '1 minute' WHERE trip_id=$1",
      [other.tid],
    );
    await req(b, "invites/preview", { token: other.token }, 410);
    assert.notEqual(tid, other.tid);
  });
  await t.test("账号首次昵称和默认重名处理", async () => {
    const first = (
      await req("", "sessions/wechat", { code: "D", display_name: "阿安" })
    ).data;
    assert.equal(first.user.display_name, "阿安");
    const second = (
      await req("", "sessions/wechat", { code: "D", display_name: "其他" })
    ).data;
    assert.equal(second.user.display_name, "阿安");
    const s = await create(2, "阿安");
    assert.equal(
      (await s.join(second.session_token)).data.display_name,
      "阿安·2",
    );
  });
  await t.test(
    "专属项和未选项不会使空清单收齐，明确拒绝与未选分开",
    async () => {
      const { owner, join, root, change, read, tid } = await create();
      await join(b);
      assert.equal((await read()).progress.personal_complete, false);
      const rows = (
        await change(
          a,
          3,
          { ...personal("私人物品"), audience_member_ids: [owner] },
          { ...personal("书"), priority: "optional" },
        )
      ).changed_items;
      const mine = rows.find((i) => i.name === "私人物品"),
        book = rows.find((i) => i.name === "书");
      assert.equal((await read(b)).progress.personal_complete, false);
      await change(
        a,
        4,
        confirm(mine.item_id),
        pack(mine.portions[0].portion_id),
      );
      const other = await read(b);
      assert.deepEqual(
        other.items.map((i) => i.name),
        ["书"],
      );
      assert.equal(other.progress.personal_complete, false);
      assert.equal(other.progress.team_complete, false);
      assert.equal(other.progress.personal_total, 0);
      assert.equal(other.progress.team_packed, 1);
      assert.equal((await read()).progress.personal_complete, true);
      const list = (await req(b, "trips")).data.items.find(
        (i) => i.trip_id === tid,
      );
      assert.deepEqual(list.progress, other.progress);
      await change(b, 5, select(book.item_id, true), decline(book.item_id));
      assert.equal((await read(b)).progress.team_complete, true);
      assert.equal((await req(b, root)).revision, 6);
    },
  );
  await t.test("共用选择和认领按两种次序撤回，结果一致", async () => {
    for (const choiceFirst of [true, false]) {
      const { join, change, read } = await create();
      await join(b);
      const { item_id } = (await change(a, 3, water)).changed_items[0];
      await change(a, 4, select(item_id, true));
      const p = (await change(b, 5, claim(item_id))).changed_items[0]
        .portions[0];
      const steps = [
        [a, select(item_id, false)],
        [b, { op: "release", portion_id: p.portion_id }],
      ];
      if (!choiceFirst) steps.reverse();
      await change(steps[0][0], 6, steps[0][1]);
      assert.equal((await read()).items[0].activation_state, "active");
      await change(steps[1][0], 7, steps[1][1]);
      const state = await read();
      assert.equal(state.items[0].activation_state, "suggested");
      assert.equal(state.items[0].gap_qty, 0);
      assert.equal(state.progress.unclaimed_items, 0);
      assert.equal(state.progress.team_complete, false);
    }
  });
  await t.test("退出后仅重放本人当期回执，重入不会恢复共用选择", async () => {
    const { join, change, read, root } = await create();
    await join(b);
    const { item_id } = (await change(a, 3, water)).changed_items[0];
    await change(b, 4, select(item_id, true), claim(item_id));
    const leave = (u, v, status) =>
      req(u, root + "/leave", { expected_revision: v }, status, "leave");
    const left = await leave(b, 5, 200);
    const again = await leave(b, 5, 200);
    assert.deepEqual(again.data, { released_count: 1 });
    assert.equal(again.revision, left.revision);
    assert.equal((await leave(b, 4, 409)).error.code, "IDEMPOTENCY_MISMATCH");
    await leave(c, 5, 403);
    await req(b, root + "/checklist", undefined, 403);
    assert.equal((await read()).items[0].activation_state, "suggested");
    const rejoined = await join(b);
    assert.equal(rejoined.revision, 7);
    assert.equal((await read(b)).items[0].gap_qty, 0);
    await leave(b, 5, 403);
    await change(b, 7, select(item_id, true));
    await req(b, root + "/leave", { expected_revision: 8 });
    assert.equal((await read()).items[0].gap_qty, 0);
  });
  await t.test("过期键可重新使用，旧凭证不复活，未决计费任务保留", async () => {
    const { root, tid } = await create();
    const edit = (v, name, status) =>
      req(
        a,
        root + "/changes",
        { expected_revision: v, operations: [personal(name)] },
        status,
        "reuse",
      );
    const expire = () =>
      pool.query(
        "UPDATE idempotency_records SET expires_at=now()-interval '1 minute' WHERE trip_id=$1",
        [tid],
      );
    await edit(2, "物品甲", 200);
    await edit(3, "物品乙", 409);
    await expire();
    await edit(3, "物品乙", 200);
    assert.equal((await edit(3, "物品乙", 200)).revision, 4);
    await expire();
    await transaction(pool, recover);
    const count = async () =>
      (
        await pool.query(
          "SELECT count(*)::int n FROM idempotency_records WHERE trip_id=$1",
          [tid],
        )
      ).rows[0].n;
    assert.equal(await count(), 0);
    const intent = async () =>
      (
        await req(
          a,
          root + "/closure-intents",
          { expected_revision: 4 },
          200,
          "close",
        )
      ).data.confirmation_token;
    const token = await intent();
    assert.equal(await intent(), token);
    await expire();
    assert.notEqual(await intent(), token);
    const schedule = async () =>
      (
        await req(
          a,
          root + "/generate",
          { preview_only: true, expected_revision: 4 },
          202,
          "generate",
        )
      ).data.operation_id;
    const id = await schedule();
    await expire();
    await transaction(pool, recover);
    assert.equal(await count(), 1);
    assert.equal(await schedule(), id);
    await pool.query(
      "UPDATE operations SET status='uncertain',sent_at=now() WHERE id=$1",
      [id],
    );
    await transaction(pool, recover);
    assert.equal(await count(), 1);
    assert.equal(await schedule(), id);
  });
  await t.test(
    "日期、人数及批量物品字段错误能定位，失败不增加版本",
    async () => {
      const bad = { ...draft, trip: { ...trip, end_date: "2027-05-01" } };
      const badDate = await req(a, "drafts", bad, 400);
      assert.deepEqual(badDate.error.fields, [
        "trip.start_date",
        "trip.end_date",
      ]);
      const d = (await req(a, "drafts", draft, 201)).data;
      const badEdit = await patch(
        req,
        a,
        "drafts/" + d.draft_id,
        { expected_revision: 0, trip: { end_date: "2027-05-01" } },
        400,
      );
      assert.ok(badEdit.error.fields.includes("trip.end_date"));
      const { root, join } = await create();
      await join(b);
      for (const [field, value] of [
        ["end_date", "2027-01-01"],
        ["planned_people", 1],
      ]) {
        const r = await patch(
          req,
          a,
          root,
          { expected_revision: 3, [field]: value },
          400,
        );
        assert.ok(r.error.fields.includes(field));
      }
      const wrong = await req(
        a,
        root + "/changes",
        { expected_revision: 3, operations: [water, claim(randomUUID())] },
        400,
      );
      assert.deepEqual(wrong.error.fields, ["operations.1.item_id"]);
      assert.equal((await req(a, root)).revision, 3);
    },
  );
  await t.test(
    "首次生成理由可供后加入成员查看，调整默认数量后仍保留",
    async () => {
      const { root, read, join, change } = await create();
      const start = await req(
        a,
        root + "/generate",
        { expected_revision: 2 },
        202,
      );
      await runOnce(pool, providers, start.data.operation_id);
      const done = (await req(a, "operations/" + start.data.operation_id)).data;
      assert.equal(done.status, "succeeded");
      assert.equal(done.result_ref.url, "/v1/" + root + "/checklist");
      assert.equal((await read()).items[0].reason, "住宿登记要用");
      await join(b);
      const item = (await read(b)).items[0];
      assert.equal(item.reason, "住宿登记要用");
      await change(a, 4, {
        op: "edit_item",
        item_id: item.item_id,
        target_qty: 2,
      });
      assert.equal((await read(b)).items[0].reason, "住宿登记要用");
    },
  );
  await t.test("设计稿进度 2/4 → 2/5，数量不混加，自带不抵共用", async () => {
    const { join, owner, change, read } = await create();
    await join(b);
    const rows = (
      await change(
        a,
        3,
        ...["身份证", "充电器", "薄外套", "洗发水"].map(personal),
        { ...water, priority: "required", target_qty: 2 },
      )
    ).changed_items;
    const drink = rows.find((i) => i.scope === "shared");
    const plan = rows.filter((i) => i.scope === "personal");
    const packed = plan
      .slice(0, 2)
      .map((i) =>
        pack(i.portions.find((p) => p.member_id === owner).portion_id),
      );
    await change(
      a,
      4,
      ...plan.map((i) => ({ ...confirm(i.item_id), qty: 3 })),
      ...packed,
    );
    await change(b, 5, claim(drink.item_id));
    const before = (await read()).progress;
    assert.deepEqual(
      [before.personal_packed, before.personal_total, before.unclaimed_items],
      [2, 4, 1],
    );
    const after = (await change(a, 6, claim(drink.item_id))).progress;
    assert.deepEqual(
      [
        after.personal_packed,
        after.personal_total,
        after.personal_remaining,
        after.unclaimed_items,
      ],
      [2, 5, 3, 0],
    );
    const self = await change(a, 7, {
      op: "bring_self",
      item_id: drink.item_id,
      qty: 2,
    });
    assert.equal(self.progress.personal_total, 6);
    assert.equal(self.changed_items[0].claimed_qty, 2);
    assert.equal(self.changed_items[0].packed_qty, 0);
    assert.equal(
      self.progress.team_remaining,
      (await read(b)).progress.team_remaining,
    );
  });
  await t.test("两人转共用后第三人没有重复待办，已有真实责任保留", async () => {
    for (const keepOther of [false, true]) {
      const { root, join, owner, change, read } = await create(3);
      const bob = (await join(b)).data.member_id;
      const items = (
        await change(
          a,
          3,
          ...["洗发水", "洗发露"].map((name) => ({
            ...personal(name),
            unit: "瓶",
          })),
        )
      ).changed_items;
      const [x, y] = ["洗发水", "洗发露"].map((name) =>
        items.find((i) => i.name === name),
      );
      const p = x.portions.find((i) => i.member_id === owner).portion_id;
      const q = y.portions.find((i) => i.member_id === bob).portion_id;
      const profile = (portion_id) => ({
        op: "set_profile",
        portion_id,
        use: "洗护",
        spec: "100ml",
        usage_group: "全队",
        sharing_preference: "willing",
      });
      await change(a, 4, confirm(x.item_id), profile(p), decline(y.item_id));
      await change(
        b,
        5,
        confirm(y.item_id),
        profile(q),
        keepOther ? confirm(x.item_id) : decline(x.item_id),
      );
      const prop = (
        await req(a, root + "/share-proposals", {
          expected_revision: 6,
          source_portion_ids: [p, q],
          proposed_name: "洗发水",
          unit: "瓶",
          target_qty: 1,
        })
      ).data;
      const vote = root + "/share-proposals/" + prop.proposal_id + "/votes";
      await req(a, vote, {
        expected_revision: 7,
        choice: "accept",
        claim_qty: 1,
      });
      assert.equal(
        (
          await req(b, vote, {
            expected_revision: 8,
            choice: "accept",
            claim_qty: 0,
          })
        ).data.status,
        "converted",
      );
      assert.equal((await read()).items.length, keepOther ? 2 : 1);
      const third = await join(c);
      const next = await read(c);
      assert.equal(next.items.filter((i) => i.scope === "shared").length, 1);
      assert.equal(
        next.items
          .flatMap((i) => i.portions)
          .filter((p) => p.member_id === third.data.member_id).length,
        0,
      );
      if (keepOther) {
        const row = next.items.find((i) => i.item_id === x.item_id);
        assert.equal(row.portions[0].member_id, bob);
        assert.equal(row.portions[0].state, "planned");
        await change(b, 10, decline(x.item_id));
        assert.equal((await read()).items.length, 1);
      }
    }
  });
});
