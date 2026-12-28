// Exercise the compiled CLI, server, real TCP requests and restart. Never inherit
// application credentials or any production database from the parent shell.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { isolatedPostgres, freePort } from "../tests/helpers/postgres.mjs";
import { Pool } from "pg";

const pg = await isolatedPostgres();
const port = await freePort();
const base = "http://127.0.0.1:" + port + "/v1/";
const env = {
  NODE_ENV: "development",
  DEMO_GUEST: "true",
  LOCAL_LOGIN: "false",
  ALLOW_EXTERNAL: "false",
  ALLOW_PAID: "false",
  FREE_WEATHER: "false",
  BUDGET_MAX_CALLS: "0",
  DATABASE_URL: pg.url,
  TOKEN_KEY: randomUUID(),
  PORT: String(port),
};
let proc,
  requests = 0;
let logs = "";
async function start() {
  proc = spawn(process.execPath, ["dist/server.js"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.on("data", (chunk) => {
    logs += chunk;
  });
  proc.stderr.on("data", (chunk) => {
    logs += chunk;
  });
  for (let i = 0; i < 100; i++) {
    if (proc.exitCode !== null) throw Error("服务进程提前退出");
    try {
      const r = await fetch(base + "trips", {
        signal: AbortSignal.timeout(1000),
      });
      if (r.status === 401 && (await r.json()).error.code === "SESSION_EXPIRED")
        return;
    } catch {}
    await sleep(100);
  }
  throw Error("本地启动超时");
}
async function stop() {
  if (!proc || proc.exitCode !== null) return;
  const closed = once(proc, "close");
  proc.kill("SIGTERM");
  const fallback = setTimeout(() => proc.kill("SIGKILL"), 6000);
  try {
    const [code] = await closed;
    assert.equal(code, 0, "服务未正常退出");
  } finally {
    clearTimeout(fallback);
    proc = undefined;
  }
}
async function request(
  token,
  path,
  body,
  status = 200,
  method = body ? "POST" : "GET",
  key = randomUUID(),
  extra = {},
) {
  const headers = { ...extra };
  if (token) headers.authorization = "Bearer " + token;
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET" && token) headers["idempotency-key"] = key;
  const r = await fetch(base + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  requests++;
  const result = [204, 304].includes(r.status) ? {} : await r.json();
  assert.equal(
    r.status,
    status,
    method + " " + path + " " + (result.error?.code ?? ""),
  );
  if (result.request_id)
    assert.equal(result.request_id, r.headers.get("x-request-id"));
  return result;
}
try {
  for (let i = 0; i < 2; i++)
    execFileSync(process.execPath, ["dist/server.js", "--migrate"], { env });
  await start();
  console.log("临时 PostgreSQL 已迁移两次，服务已启动");
  const guest = async () => (await request(null, "sessions/guest", {})).data;
  const first = await guest(),
    second = await guest();
  assert.notEqual(first.user.id, second.user.id);
  const a = first.session_token,
    b = second.session_token;
  await request(null, "sessions/wechat", { code: "disabled" }, 503);
  const draft = await request(
    a,
    "drafts",
    {
      timezone: "Asia/Shanghai",
      trip: {
        city: "杭州",
        planned_people: 2,
        start_date: "2027-03-01",
        end_date: "2027-03-02",
      },
    },
    201,
  );
  assert.equal(draft.data.weather.status, "unavailable");
  assert.match(draft.data.weather_note, /未获取到天气/);
  const unavailable = await request(a, "trips", {
    mode: "group",
    expected_revision: 0,
    draft_id: draft.data.draft_id,
    generate: true,
  });
  assert.equal(unavailable.data.generation_error, "PROVIDER_UNAVAILABLE");
  assert.equal(unavailable.data.trip_id, undefined);
  assert.deepEqual((await request(a, "trips")).data.items, []);
  const trip = await request(
    a,
    "trips",
    {
      mode: "group",
      display_name: "小李",
      expected_revision: 0,
      draft_id: draft.data.draft_id,
      generate: false,
      additions: [
        { scope: "personal", name: "充电器", unit: "个", quantity: 1 },
      ],
    },
    201,
  );
  const root = "trips/" + trip.data.trip_id;
  const post = (u, url, v, body = {}, status = 200, key) =>
    request(
      u,
      root + "/" + url,
      { expected_revision: v, ...body },
      status,
      "POST",
      key,
    );
  const change = (u, v, operations, status, key) =>
    post(u, "changes", v, { operations }, status, key);
  const read = async (u) => (await request(u, root + "/checklist")).data;
  const initial = (await read(a)).items[0];
  assert.equal(initial.portions[0].state, "planned");
  console.log("天气未获取提示、生成不可用时保留草稿、手动确认创建通过");
  const invitation = await post(a, "invites", 1, {}, 201);
  const preview = await request(b, "invites/preview", {
    token: invitation.data.token,
  });
  assert.equal(preview.data.inviter_display_name, "小李");
  assert.equal(preview.data.joined_people, 1);
  assert.equal(preview.data.items, undefined);
  const join = {
    token: invitation.data.token,
    confirm: true,
    display_name: "小王",
  };
  const member = (await request(b, "invites/join", join)).data;
  assert.equal(
    (await request(b, "invites/join", join)).data.join_state,
    "already_active",
  );
  const added = await change(a, 3, [
    {
      op: "add_item",
      scope: "shared",
      target_qty: 2,
      name: "饮用水",
      unit: "瓶",
    },
    ...[
      ["身份证", "张"],
      ["薄外套", "件"],
      ["泳衣", "件"],
      ["洗发水", "瓶"],
    ].map(([name, unit]) => ({
      op: "add_item",
      scope: "personal",
      name,
      unit,
    })),
  ]);
  const water = added.data.changed_items.find((i) => i.scope === "shared");
  const personals = (await read(b)).items.filter((i) => i.scope === "personal");
  const charger = personals.find((i) => i.name === "充电器");
  assert.equal(
    charger.portions.find((p) => p.member_id === member.member_id).state,
    "pending",
  );
  assert.equal(added.data.quantity_gaps[0].gap_qty, 2);
  assert.equal(water.gap_qty, 2);
  assert.equal(added.data.progress.unclaimed_items, 1);
  assert.equal(added.data.progress.team_remaining, 11);
  const batch = [
    { op: "claim", item_id: water.item_id, qty: 1 },
    ...personals.map((i) => ({ op: "confirm", item_id: i.item_id, qty: 1 })),
  ];
  const key = randomUUID();
  const partial = await change(a, 4, batch, 200, key);
  assert.equal(partial.data.quantity_gaps[0].item_id, water.item_id);
  assert.equal(
    partial.data.quantity_gaps[0].reason,
    "全队需要 2 瓶，小李已认领 1 瓶。",
  );
  assert.equal((await change(a, 4, batch, 200, key)).revision, 5);
  assert.equal(
    (await change(b, 4, batch, 409)).error.code,
    "REVISION_CONFLICT",
  );
  assert.deepEqual((await change(b, 5, batch)).data.quantity_gaps, []);
  console.log("共用品缺口从 2 瓶变为 1 瓶，按原行定位，补齐后移除提示");
  await request(b, root, { expected_revision: 6, city: "苏州" }, 403, "PATCH");
  const tripEdit = await request(
    a,
    root,
    { expected_revision: 6, city: "苏州", activities: ["温泉"] },
    200,
    "PATCH",
  );
  assert.equal(tripEdit.revision, 7);
  assert.equal((await read(b)).trip.city, "苏州");
  assert.equal(
    (await request(b, "invites/preview", { token: join.token })).data.city,
    "苏州",
  );
  console.log("两位独立游客入队，目的地修改权限、清单和邀请预览同步通过");
  await request(a, root + "/checklist", undefined, 304, "GET", undefined, {
    "if-none-match": '"7"',
  });
  const pack = (mid, last = false) =>
    [water, ...personals].map((i) => ({
      op: "set_state",
      portion_id: both.items
        .find((x) => x.item_id === i.item_id)
        .portions.find((p) => p.member_id === mid).portion_id,
      state: last && i === charger ? "last" : "packed",
    }));
  const both = await read(a);
  assert.deepEqual(
    both.members.map((m) => m.display_name),
    ["小李", "小王"],
  );
  assert.equal(both.progress.personal_total, 6);
  assert.equal(both.progress.unclaimed_items, 0);
  await change(a, 7, pack(trip.data.member_id));
  const late = pack(member.member_id, true);
  const before = (await change(b, 8, late)).data.progress;
  assert.equal(before.team_complete, false);
  assert.equal(before.personal_packed, 5);
  assert.equal(before.personal_total, 6);
  assert.equal(before.personal_last, 1);
  assert.equal(before.team_remaining, 1);
  console.log(
    "邀请预览、昵称、认领、幂等重发和版本冲突通过。出门前收 1 项，本人 5/6，全队剩 1 项",
  );
  await stop();
  await start();
  const list = await request(b, "trips?limit=1");
  assert.equal(list.data.items[0].revision, 9);
  assert.deepEqual(list.data.items[0].progress, before);
  const final = await change(b, 9, [
    { ...late.find((x) => x.state === "last"), state: "carried" },
  ]);
  assert.equal(final.data.progress.team_complete, true);
  assert.equal(final.data.progress.personal_packed, 6);
  assert.equal(final.data.progress.team_remaining, 0);
  assert.equal((await read(a)).progress.team_complete, true);
  console.log("重启后恢复第 9 版，确认充电器随身后本人 6/6，两端全队收齐");
  const leaveKey = randomUUID();
  for (let n = 0; n < 2; n++)
    assert.deepEqual((await post(b, "leave", 10, {}, 200, leaveKey)).data, {
      released_count: 1,
    });
  await request(b, root + "/checklist", undefined, 403);
  assert.equal(
    (await read(a)).items.find((i) => i.item_id === water.item_id).gap_qty,
    1,
  );
  const rejoined = await request(b, "invites/join", join);
  assert.equal(rejoined.data.membership_epoch, 2);
  const restored = await read(b);
  assert.equal(
    restored.items
      .find((i) => i.item_id === charger.item_id)
      .portions.find((p) => p.member_id === member.member_id).state,
    "pending",
  );
  await post(a, "owner-transfer", 12, { target_member_id: member.member_id });
  const intent = await post(b, "closure-intents", 13);
  await post(b, "dissolve", 13, {
    confirm: true,
    confirmation_token: intent.data.confirmation_token,
  });
  await request(a, root + "/checklist", undefined, 403, "GET", undefined, {
    "if-none-match": '"13"',
  });
  await request(a, "invites/join", join, 410);
  await request(a, "invites/preview", { token: join.token }, 410);
  assert.deepEqual((await request(b, "trips")).data.items, []);
  await request(a, "sessions/current", undefined, 204, "DELETE");
  await request(a, "trips", undefined, 401);
  await stop();
  for (const value of [
    a,
    b,
    invitation.data.token,
    intent.data.confirmation_token,
  ])
    assert.ok(!logs.includes(value), "敏感凭证出现在日志中");
  const pool = new Pool({ connectionString: pg.url });
  try {
    const counts = (
      await pool.query(
        "SELECT (SELECT count(*)::int FROM trip_events) events,(SELECT count(*)::int FROM ai_runs) runs,(SELECT count(*)::int FROM provider_budget) batches",
      )
    ).rows[0];
    assert.deepEqual(counts, { events: 14, runs: 0, batches: 0 });
    console.log(
      "退出重入、转让、解散、注销通过；" +
        requests +
        " 次业务 HTTP 请求，14 条版本事件，0 次模型任务，0 个计费批次",
    );
  } finally {
    await pool.end();
  }
} finally {
  try {
    await stop();
  } finally {
    await pg.close();
  }
}
