import test from "node:test";
import assert from "node:assert/strict";
import { harness } from "./helpers/harness.mjs";
test("杭州双人行程", async (t) => {
  const { req, login } = await harness(t);
  const a = await login("a"),
    b = await login("b"),
    c = await login("c");
  const d = (
    await req(
      a,
      "drafts",
      {
        timezone: "Asia/Shanghai",
        trip: {
          city: "杭州",
          planned_people: 2,
          start_date: "2027-01-01",
          end_date: "2027-01-02",
        },
      },
      201,
    )
  ).data;
  const trip = (
    await req(
      a,
      "trips",
      { draft_id: d.draft_id, mode: "group", expected_revision: 0 },
      201,
    )
  ).data;
  const path = "trips/" + trip.trip_id + "/";
  const inv = await req(
    a,
    path + "invites",
    { expected_revision: 1 },
    201,
    "invite",
  );
  assert.equal(
    (await req(a, path + "invites", { expected_revision: 1 }, 201, "invite"))
      .data.token,
    inv.data.token,
  );
  const join = { token: inv.data.token, confirm: true };
  const bob = (await req(b, "invites/join", join)).data;
  assert.equal((await req(b, "invites/join", join)).revision, 3);
  await req(c, "invites/join", join, 409);
  const change = (u, v, ops, status = 200, key) =>
    req(
      u,
      path + "changes",
      { expected_revision: v, operations: ops },
      status,
      key,
    );
  const water = {
    op: "add_item",
    name: "饮用水",
    unit: "瓶",
    scope: "shared",
    target_qty: 2,
  };
  const row = (await change(a, 3, [water])).data.changed_items[0];
  assert.equal(row.gap_qty, 2);
  const claim = { op: "claim", item_id: row.item_id, qty: 1 };
  await change(a, 4, [claim], 200, "first");
  await change(a, 4, [claim], 200, "first");
  await change(a, 4, [{ ...claim, qty: 2 }], 409, "first");
  const read = async (u) => (await req(u, path + "checklist")).data;
  const own = (await read(a)).items[0].portions[0].portion_id;
  const pack = (portion_id, state = "packed") => ({
    op: "set_state",
    portion_id,
    state,
  });
  await change(b, 5, [claim, pack(own)], 403);
  assert.equal((await read(b)).items[0].gap_qty, 1);
  const race = await Promise.all([
    change(b, 5, [claim], 0),
    change(a, 5, [{ op: "set_quantity", portion_id: own, qty: 2 }], 0),
  ]);
  assert.deepEqual(race.map((x) => x.status).sort(), [200, 409]);
  if (race[1].status === 200) {
    await change(a, 6, [{ op: "set_quantity", portion_id: own, qty: 1 }]);
    await change(b, 7, [claim]);
  }
  let v = (await req(b, path + "checklist")).revision;
  const other = (await read(b)).items[0].portions.find(
    (x) => x.member_id === bob.member_id,
  ).portion_id;
  await change(
    b,
    v,
    [{ op: "edit_item", item_id: row.item_id, target_qty: 1 }],
    409,
  );
  await change(a, v++, [pack(own)]);
  assert.equal(
    (await change(b, v++, [pack(other, "last")])).data.progress.team_complete,
    false,
  );
  assert.equal(
    (await change(b, v++, [pack(other)])).data.progress.team_complete,
    true,
  );
  await req(b, path + "checklist", undefined, 304, undefined, {
    "if-none-match": '"' + v + '"',
  });
  await change(a, v++, [{ ...water, scope: "personal", name: "充电器" }]);
  await req(b, path + "leave", { expected_revision: v++ });
  await req(b, path + "checklist", undefined, 403);
  assert.equal(
    (await read(a)).items.find((x) => x.scope === "shared").gap_qty,
    1,
  );
  assert.equal((await req(b, "invites/join", join)).data.membership_epoch, 2);
  v++;
  assert.equal(
    (await read(b)).items
      .flatMap((i) => i.portions)
      .find((p) => p.member_id === bob.member_id).state,
    "pending",
  );
  await req(a, path + "leave", { expected_revision: v }, 409);
  const intent = async (u) =>
    (await req(u, path + "closure-intents", { expected_revision: v })).data
      .confirmation_token;
  const stale = await intent(a);
  await req(a, path + "owner-transfer", {
    expected_revision: v++,
    target_member_id: bob.member_id,
  });
  await req(
    a,
    path + "dissolve",
    { expected_revision: v, confirmation_token: stale, confirm: true },
    403,
  );
  const close = {
    expected_revision: v,
    confirmation_token: await intent(b),
    confirm: true,
  };
  for (let i = 0; i < 2; i++)
    await req(b, path + "dissolve", close, 200, "close");
  await req(a, path + "checklist", undefined, 403);
  await req(c, "invites/join", join, 410);
  assert.deepEqual((await req(a, "trips")).data.items, []);

  const blank = (
    await req(a, "drafts", { timezone: "Asia/Shanghai", trip: {} }, 201)
  ).data;
  const setup = {
    draft_id: blank.draft_id,
    mode: "solo",
    expected_revision: 0,
  };
  await req(a, "trips", setup, 422);
  await req(
    a,
    "drafts/" + blank.draft_id,
    {
      expected_revision: 0,
      trip: { city: "苏州", start_date: "2027-03-01", end_date: "2027-03-02" },
    },
    200,
    undefined,
    {},
    "PATCH",
  );
  const solo = (await req(a, "trips", { ...setup, expected_revision: 1 }, 201))
    .data;
  const root = "trips/" + solo.trip_id;
  const edit = (v, op, status) =>
    req(
      a,
      root + "/changes",
      { expected_revision: v, operations: [op] },
      status,
    );
  await edit(1, { ...water, target_qty: 0.1234 }, 400);
  const optional = (
    await edit(1, { ...water, scope: "personal", priority: "optional" })
  ).data;
  assert.equal(optional.progress.team_complete, false);
  const item_id = optional.changed_items[0].item_id;
  await edit(2, { op: "select_optional", item_id, selected: true });
  const confirmed = await edit(3, { op: "confirm", item_id, qty: 1 });
  const portion_id = confirmed.data.changed_items[0].portions[0].portion_id;
  assert.equal(
    (await edit(4, pack(portion_id))).data.progress.personal_complete,
    true,
  );
  await req(
    a,
    root,
    { expected_revision: 5, mode: "group", planned_people: 2 },
    200,
    undefined,
    {},
    "PATCH",
  );
  const link = (await req(a, root + "/invites", { expected_revision: 6 }, 201))
    .data;
  await req(
    a,
    root + "/invites/" + link.invite_id,
    undefined,
    200,
    undefined,
    { "if-match": '"7"' },
    "DELETE",
  );
  await req(b, "invites/join", { confirm: true, token: link.token }, 410);
  await req(a, "sessions/current", undefined, 204, undefined, {}, "DELETE");
  await req(a, "trips", undefined, 401);
});
