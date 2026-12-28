import test from "node:test";
import assert from "node:assert/strict";
import { config } from "../dist/config/index.js";
import { localPreview } from "../dist/adapters/localPreview.js";

test("本机规则必须显式开启，禁止在生产环境或允许对外调用时混用", () => {
  const env = {
    NODE_ENV: "development",
    TOKEN_KEY: "x".repeat(32),
    DATABASE_URL: "postgres://localhost/test",
  };
  assert.equal(config(env).providers.complete, undefined);
  const local = { ...env, DEMO_RULES: "true" };
  assert.equal(config(local).providers.complete, localPreview);
  assert.equal(config(local).providers.budget, undefined);
  for (const flag of [
    { NODE_ENV: "production" },
    { ALLOW_EXTERNAL: "true" },
    { ALLOW_PAID: "true" },
  ])
    assert.throws(() => config({ ...local, ...flag }), /offline development/);
});
const call = async (module, payload) =>
  JSON.parse(
    (await localPreview({ module, user: JSON.stringify(payload) })).text,
  );
test("本地示例按输入解析人数、时长、活动，地点不清楚时留空", async () => {
  const { trip } = await call("P", {
    text: "下周日去北京玩三天，3人，徒步登山",
  });
  assert.equal(trip.city, "北京");
  assert.equal(trip.days, 3);
  assert.equal(trip.date_text, "下周日");
  assert.equal(trip.planned_people, 3);
  assert.deepEqual(trip.activities, ["徒步登山"]);
  for (const text of ["明天去海边两天", "去上海或杭州两天", "周五出发两天"]) {
    const d = await call("P", { text });
    assert.equal(d.trip.city, null);
    assert.match(d.question, /哪里/);
  }
});
test("本地示例根据天数和同行人数生成，按当前物品和活动返回建议", async () => {
  const trip = {
    days: 3,
    planned_people: 1,
    activities: ["普通观光"],
    constraints: [],
  };
  const { items } = await call("G", { trip });
  assert.equal(items.find((x) => x.name === "换洗衣物").quantity, 2);
  assert(items.every((i) => i.scope === "personal"));
  const snapshot = { trip, items: [], ignored: [], alternatives: [] };
  const check = async () => (await call("C", snapshot)).suggestions;
  assert.deepEqual(await check(), []);
  trip.activities = ["取消温泉", "不去游泳"];
  assert.deepEqual(await check(), []);
  trip.activities = ["场馆要求自备泳衣"];
  assert.equal((await check())[0].name, "泳衣");
  trip.activities = ["无需自备泳衣"];
  assert.deepEqual(await check(), []);
  trip.activities = ["泡温泉"];
  assert.equal((await check())[0].name, "泳衣");
  snapshot.items.push({ name: "泳衣", id: "r1", state: "packed" });
  assert.deepEqual(await check(), []);
  snapshot.items.push({ name: "相机", id: "r2", state: "planned" });
  const [line] = await check();
  assert.equal(line.kind, "accessory");
  assert.deepEqual(line.item_ids, ["r2"]);
});
