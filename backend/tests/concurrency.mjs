import test from "node:test";
import assert from "node:assert/strict";
import { harness } from "./helpers/harness.mjs";
import { runOnce } from "../dist/modules/operations/worker.js";

test("两位成员核对洗护同义物，条件改变后才恢复提醒", async (t) => {
  const p = {
    weather: async () => ({
      status: "forecast",
      detail: "固定测试数据",
      source: "fixture",
    }),
    complete: async () => ({ text: '{"suggestions":[]}' }),
  };
  const { req, login, pool } = await harness(t, p);
  const alice = await login("alice"),
    bob = await login("bob");
  const draft = await req(
    alice,
    "drafts",
    {
      timezone: "Asia/Shanghai",
      trip: {
        city: "杭州",
        start_date: "2027-01-01",
        end_date: "2027-01-02",
        planned_people: 2,
      },
    },
    201,
  );
  const trip = await req(
    alice,
    "trips",
    { mode: "group", expected_revision: 0, draft_id: draft.data.draft_id },
    201,
  );
  const root = "trips/" + trip.data.trip_id + "/";
  const invite = await req(
    alice,
    root + "invites",
    { expected_revision: 1 },
    201,
  );
  const join = await req(bob, "invites/join", {
    confirm: true,
    token: invite.data.token,
  });
  let v = join.revision;
  async function post(user, url, x, status = 200) {
    const r = await req(
      user,
      root + url,
      { expected_revision: v, ...x },
      status,
    );
    if (r.revision > v) v = r.revision;
    return r.data;
  }
  async function list() {
    const start = await post(alice, "checks", {}, 202);
    await runOnce(pool, p, start.operation_id);
    const j = (await req(alice, "operations/" + start.operation_id)).data;
    assert.equal(j.status, "succeeded", JSON.stringify(j));
    return (await req(alice, root + "checks/" + j.result_ref.run_id)).data
      .suggestions;
  }
  const changes = (user, ...operations) =>
    post(user, "changes", { operations });
  const { changed_items } = await changes(
    alice,
    ...["洗发水", "洗发露"].map((name) => ({
      op: "add_item",
      scope: "personal",
      name,
      unit: "瓶",
    })),
  );
  const profile = {
    op: "set_profile",
    use: "洗护",
    spec: "100ml",
    usage_group: "共用",
    sharing_preference: "willing",
  };
  let last;
  for (const [u, m, i] of [
    [alice, trip.data.member_id, changed_items[0]],
    [bob, join.data.member_id, changed_items[1]],
  ]) {
    last = i.portions.find((x) => x.member_id === m).portion_id;
    await changes(
      u,
      { op: "confirm", qty: 1, item_id: i.item_id },
      { ...profile, portion_id: last },
    );
  }
  const [duplicate] = await list();
  assert.equal(duplicate.kind, "duplicate");
  assert.equal(duplicate.refs.length, 2);
  await post(
    alice,
    "suggestions/" + duplicate.suggestion_id + "/decisions",
    { action: "accept" },
    400,
  );
  await post(alice, "suggestions/" + duplicate.suggestion_id + "/decisions", {
    action: "ignore",
  });
  assert.deepEqual(await list(), []);
  await changes(bob, { op: "set_quantity", portion_id: last, qty: 2 });
  assert.equal((await list()).length, 1);
  await changes(bob, { ...profile, portion_id: last, spec: "不兼容" });
  assert.deepEqual(await list(), []);
});
