// Browser acceptance against a fresh local API, including recovery cases.
// No provider credentials, real sharing or production trips.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { demo } from "./demo.mjs";

let { url, close } = await demo();
let browser;
const errors = [];
let requests = 0;
const text = (p, name) => p.getByText(name, { exact: true }).first();
const see = (p, name) => text(p, name).waitFor();
const settle = (p) => p.locator(".loading").waitFor({ state: "hidden" });
const click = async (p, thing) => {
  await (typeof thing === "string" ? text(p, thing) : thing).click();
  await settle(p);
};
const control = (p, name) =>
  p.getByRole("button", { name, exact: true }).first();
const press = (p, name) => click(p, control(p, name));
const dialog = (p) => p.getByRole("dialog");
const modal = (p, name) => click(p, text(dialog(p), name));
const row = (p, name) =>
  p
    .locator("tbody tr")
    .filter({
      has: p.getByRole("button", { name: "设置" + name, exact: true }),
    });
const mine = (p, name) =>
  row(p, name).locator("td:nth-child(2) button").first();
const pass = (s) => console.log("✔", s);
const setup = async (p) => {
  p.setDefaultTimeout(16000);
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("response", (r) => {
    if (r.url().includes("/v1/")) {
      requests++;
      if (
        r.status() >= 400 &&
        ![401, 410, 503].includes(r.status()) &&
        !(r.status() === 429 && r.headers()["x-test-case"] === "nickname")
      )
        errors.push([r.status(), new URL(r.url()).pathname]);
    }
  });
  await p.addInitScript(() =>
    Object.defineProperty(navigator, "share", { value: undefined }),
  );
};
const visitor = async (width = 390) => {
  const p = await browser.newPage({
    viewport: { width, height: 833 },
    permissions: ["clipboard-write"],
  });
  await setup(p);
  await p.goto(url);
  await see(p, "本地规则演示");
  await settle(p);
  return p;
};
async function check(p) {
  await press(p, "检查清单");
  assert.equal(await text(p, "这次检查没成功").count(), 0);
}
async function activity(p, s) {
  await click(p, p.locator("header .title"));
  await p.getByPlaceholder("补充活动或特殊需求").fill(s);
  await modal(p, "保存行程");
}
async function state(p, name, status = "已装包") {
  await click(p, mine(p, name));
  await modal(p, status);
  await modal(p, "保存状态");
}
async function add(p, name, group = false) {
  await press(p, "添加物品");
  if (group) await modal(p, "共用物品");
  await p.getByPlaceholder("物品名称").fill(name);
  await modal(p, "确认添加");
}
const body = (p) => p.locator("body").innerText();
async function manual(p, people) {
  await p.getByPlaceholder("选择城市").fill("成都");
  await p.getByLabel("出发日期").fill("2027-08-01");
  await p.getByLabel("返程日期").fill("2027-08-03");
  if (people === 2) await press(p, "增加");
  const saved = p.waitForResponse(
    (r) => r.url().endsWith("/v1/drafts") && r.status() === 201,
  );
  await click(p, "下一步");
  assert.equal((await (await saved).json()).data.trip.city, "成都");
}
try {
  browser = await chromium.launch({ channel: "chrome" });
  if (!process.argv.includes("--group")) {
    let p = await visitor(360);
    await click(p, "下一步");
    await see(p, "请先填写目的地");
    await click(p, "整理行程");
    await see(p, "先说说你的旅行安排");
    const line = p.getByPlaceholder("周五和小王去杭州两天");
    await line.fill("周五去上海或杭州两天");
    await click(p, "整理行程");
    await see(p, "这次旅行去哪里？");
    assert.equal(await p.getByPlaceholder("选择城市").inputValue(), "");
    assert(await control(p, "生成清单").isDisabled());
    await p.getByPlaceholder("选择城市").fill("苏州");
    await click(p, "跳过");
    assert.equal((await p.getByLabel("出发日期").inputValue()) !== "", true);
    pass("空输入校验、目的地含糊时先补齐、跳过澄清");
    await p.route(
      "**/v1/trips",
      (r) =>
        r.fulfill({
          status: 200,
          json: {
            data: { items: [], generation_error: "PROVIDER_UNAVAILABLE" },
          },
        }),
      { times: 1 },
    );
    await click(p, "生成清单");
    await click(p, "重新生成");
    await click(p, "展开按需物品");
    assert.equal(
      await p.getByLabel("雨伞", { exact: true }).isChecked(),
      false,
    );
    await press(p, "编辑草稿物品雨伞");
    await modal(p, "删除草稿物品");
    assert.equal(await control(p, "编辑草稿物品雨伞").count(), 0);
    await press(p, "编辑草稿物品换洗衣物");
    await p.getByPlaceholder("物品名称").fill("备用衣物");
    await modal(p, "保存修改");
    for (const name of ["备用衣物", "饮用水", "洗发水", "身份证"])
      await p.getByLabel(name, { exact: true }).uncheck();
    await click(p, "确认并创建清单");
    assert.equal(await p.locator("tbody tr[id]").count(), 1);
    assert.equal(await control(p, "邀请").count(), 0);
    pass("生成降级及重试、可选项、修改删除草稿、个人模式跳过邀请");
    await state(p, "充电器", "已随身");
    await see(p, "已收齐，安心出发！");
    await activity(p, "普通观光");
    await check(p);
    await see(p, "暂时没有新的建议");
    await activity(p, "周六泡温泉，场馆要求自备泳衣");
    await check(p);
    assert.match(await p.locator(".suggestions").innerText(), /自备泳衣/);
    await see(p, "已收齐，安心出发！");
    await click(p, "＋ 加入");
    await dialog(p).getByLabel("增加").click();
    await modal(p, "加入清单");
    assert.match(await mine(p, "泳衣").innerText(), /未确认/);
    assert.equal(await text(p, "已收齐，安心出发！").count(), 0);
    await click(p, mine(p, "泳衣"));
    await modal(p, "确认携带");
    assert.match(await mine(p, "泳衣").innerText(), /2 套/);
    await state(p, "泳衣");
    await check(p);
    assert.equal(await p.locator(".suggestions").count(), 0);
    await see(p, "已收齐，安心出发！");
    pass("同表观光与温泉对照、收齐后检查、采纳改量回到待办、已有泳衣不重复");
    await activity(p, "徒步登山");
    await check(p);
    await click(p, "忽略");
    await check(p);
    assert.equal(await p.locator(".suggestions").count(), 0);
    await activity(p, "海边观光");
    await check(p);
    await click(p, "已有替代");
    await dialog(p).locator("select").selectOption({ index: 1 });
    await modal(p, "确认替代");
    await check(p);
    assert.equal(await p.locator(".suggestions").count(), 0);
    pass("同条件忽略、已确认替代后重检不重复提示");
    await press(p, "行程管理");
    await modal(p, "重新生成并对比");
    await see(p, "加入所选物品");
    await modal(p, "加入所选物品");
    assert.equal(await row(p, "充电器").count(), 1);
    assert.match(await mine(p, "充电器").innerText(), /已随身/);
    await press(p, "行程管理");
    await modal(p, "搜索物品");
    await p.getByPlaceholder("搜索物品").fill("充电");
    assert.equal(await p.locator("tbody tr[id]").count(), 1);
    await click(p, "取消");
    await click(p, "我负责的");
    await click(p, "全部");
    await click(p, mine(p, "充电器"));
    await dialog(p).getByLabel("增加").click();
    await modal(p, "保存数量");
    assert.match(await mine(p, "充电器").innerText(), /待装包/);
    assert.match(await mine(p, "泳衣").innerText(), /已装包/);
    pass("增量生成不覆盖已有分工、搜索筛选、改量只重置本人对应物品");
    await add(p, "便签");
    await press(p, "设置便签");
    await p.getByLabel("修改名称").fill("记事本");
    await modal(p, "保存物品");
    await press(p, "设置记事本");
    await modal(p, "删除物品");
    await modal(p, "确认删除物品");
    assert.equal(await row(p, "记事本").count(), 0);
    await p.route("**/checklist", (route) => route.abort(), { times: 2 });
    await press(p, "刷新");
    await click(p, "重新同步");
    assert.match(await mine(p, "充电器").innerText(), /2 个/);
    await p.reload();
    await click(p, p.locator(".row").first());
    assert.match(await mine(p, "充电器").innerText(), /2 个/);
    await press(p, "行程管理");
    await modal(p, "删除行程");
    await modal(p, "确认删除行程");
    await see(p, "整理行程");
    assert.equal(await p.locator(".row").count(), 0);
    pass("新增、改名、删除、模拟断网重试、刷新恢复、仅删除测试游客行程");
    await p.close();
    // Keep the two suites independent, including the API's per-IP rate window.
    await close();
    ({ url, close } = await demo());
  }
  const a = await visitor(402);
  await manual(a, 2);
  await see(a, "未获取到天气，先按行程和人数准备。");
  await click(a, "手动列清单");
  await a.getByPlaceholder("选填").fill("小李");
  await click(a, "添加其他物品");
  await modal(a, "共用物品");
  await a.getByPlaceholder("物品名称").fill("帐篷");
  await modal(a, "确认添加");
  await click(a, "确认并创建清单");
  await click(a, "分享邀请链接");
  const old = await a.locator("input[readonly]").inputValue();
  await click(a, "撤销邀请");
  const invalid = await visitor();
  await invalid.goto(old);
  await see(invalid, "邀请已失效，请联系发起人。");
  await invalid.close();
  await click(a, "分享邀请链接");
  const popup = a.context().waitForEvent("page");
  await click(a, "模拟同行人加入");
  const b = await popup;
  await setup(b);
  await b.getByPlaceholder("我的昵称").fill("小王");
  await click(b, "确认加入");
  await click(b, "确认我要带的物品");
  await click(a, "进入清单");
  await press(a, "刷新");
  assert.match(await a.locator("thead").innerText(), /小王/);
  assert.match(await b.locator("thead").innerText(), /小李/);
  await b.reload();
  await click(b, b.locator(".row").first());
  assert.match(await b.locator("thead th").nth(1).innerText(), /小王/);
  pass("手填真实草稿回执、无天气降级、撤销链接、本机双标签身份隔离与重载");
  await click(a, "待认领");
  await click(a, "+ 我来带");
  await modal(a, "我自己带，不计入共用量");
  assert.match(await row(a, "帐篷").innerText(), /还差 1 个/);
  await click(a, mine(a, "帐篷"));
  await modal(a, "取消自带");
  await press(a, "设置帐篷");
  await dialog(a).getByLabel("增加").click();
  await modal(a, "保存物品");
  await check(a);
  await click(a, "补认领");
  await dialog(a).getByLabel("减少").click();
  await modal(a, "确认补认领");
  assert.match(await row(a, "帐篷").innerText(), /还差 1 个/);
  await press(b, "刷新");
  await click(b, "+ 我来带");
  await modal(b, "确认认领 1 个");
  await state(b, "帐篷");
  await see(b, "我已收齐 1 / 1");
  assert.equal(await text(b, "全队收齐，安心出发！").count(), 0);
  pass("我自己带不抵缺口、共用改量、调整补认领、个人完成与团队完成分开");
  await activity(b, "徒步登山");
  await press(a, "刷新");
  await press(a, "行程管理");
  await a.getByLabel("旅行昵称").fill("李同学");
  await a.route(
    "**/members/me",
    (route) =>
      route.fulfill({
        status: 429,
        headers: { "x-test-case": "nickname", "retry-after": "1" },
        json: { error: { code: "RATE_LIMITED", retryable: true } },
      }),
    { times: 1 },
  );
  await modal(a, "保存");
  await see(a, "操作较频繁，请稍后重试");
  assert.equal(await a.getByLabel("旅行昵称").inputValue(), "李同学");
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await modal(a, "保存");
  await see(a, "旅行昵称已更新");
  assert.match(await a.locator("thead").innerText(), /李同学/);
  pass("限流后保留输入、稍后重试并确认新昵称已写入");
  await press(a, "行程管理");
  await a.getByLabel("新管理人").selectOption({ label: "小王" });
  await modal(a, "转让给小王");
  await modal(a, "确认转让管理权");
  await press(a, "行程管理");
  await modal(a, "退出行程");
  await modal(a, "确认退出行程");
  await press(b, "刷新");
  assert.match(await body(b), /1 人未加入/);
  assert.match(await row(b, "帐篷").innerText(), /还差 1 个/);
  await press(b, "行程管理");
  await modal(b, "解散行程");
  await modal(b, "确认删除行程");
  pass("同行人补充活动、改昵称、转让管理权、退出释放缺口、解散");
  assert.deepEqual(errors, []);
  console.log("验收完成，收到 API 响应", requests);
} catch (e) {
  for (const context of browser?.contexts() ?? [])
    for (const p of context.pages())
      console.error(
        (await body(p)).replace(/#invite=[^\s]+/g, "[邀请]").slice(-550),
      );
  throw e;
} finally {
  await browser?.close();
  await close();
}
