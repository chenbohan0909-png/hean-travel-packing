import test from "node:test";
import assert from "node:assert/strict";
import { harness } from "./helpers/harness.mjs";
test("转为私密保留份额和状态", async (t) => {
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
  const read = async u => (await req(u,path+"checklist")).data.items;
  const add = async (v,name) => (await change(a,v,[{op:"add_item",name,scope:"personal",unit:"件",target_qty:1}])).data.changed_items[0].item_id;
  const first = await add(3,"个人用品");
  const confirm = (item_id,qty) => ({op:"confirm",item_id,qty});
  const hide = item_id => ({op:"make_private",item_id});
  await change(a,4,[confirm(first,2)]);
  const own = (await read(a))[0].portions.find(p=>p.qty);
  await change(a,5,[{op:"set_state",portion_id:own.portion_id,state:"packed"},hide(first)]);
  assert.equal((await read(b)).length,0);
  assert.equal((await read(a))[0].portions[0].state,"packed");
  await change(b,6,[hide(first)],403);
  const id=await add(6,"耳机");
  await change(a,7,[confirm(id,2)]);
  await change(b,8,[confirm(id,1)]);
  await change(a,9,[hide(id)]);
  const mine=(await read(a)).find(i=>i.name==="耳机");
  assert.deepEqual(mine.portions.map(p=>Number(p.qty)),[2]);
  assert.deepEqual((await read(b))[0].portions.map(p=>Number(p.qty)),[1]);

  const restore = item_id => ({op:"make_personal",item_id});
  await change(b,10,[restore(first)],403);
  await change(a,10,[restore(first)]);
  const restored=(await read(b)).find(i=>i.item_id===first);
  assert.equal(restored.audience,"all");
  assert.equal(restored.portions.find(p=>p.portion_id===own.portion_id).state,"packed");
  await change(a,11,[restore(mine.item_id)]);
  assert.equal((await read(a)).filter(i=>i.name==="耳机").length,1);
  await change(b,12,[restore(id)]);
  const rows=(await read(a)).filter(i=>i.name==="耳机");
  assert.equal(rows.length,1);
  assert.deepEqual(rows[0].portions.map(p=>Number(p.qty)).sort(),[1,2]);
});
