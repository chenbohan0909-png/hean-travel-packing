// One browser journey using the running local backend. Never run this in CI.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { getSharedURL } from "./preview-server.mjs";
if (!process.argv.includes("--live"))
  throw Error("需传入 --live 才会调用真实模型");
const out = "previews/live";
mkdirSync(out, { recursive: true });
const port = process.argv.find((arg) => arg.startsWith("--port="))?.slice(7);
if (
  port !== undefined &&
  (!/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535)
)
  throw Error("请指定本机 Vite 端口，如 --port=5173");
const url = port
  ? `http://localhost:${port}/`
  : (await getSharedURL()) || "http://localhost:5190/";
const browser = await chromium.launch({ channel: "chrome", timeout: 90000 });
let requests = 0,
  weather,
  generated,
  report;
const errors = [];
const guest = async (width, height) => {
  const p = await browser.newPage({
    viewport: { width, height },
    timezoneId: "Asia/Shanghai",
    permissions: ["clipboard-write"],
  });
  p.setDefaultTimeout(90000);
  p.setDefaultNavigationTimeout(90000);
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("response", async (r) => {
    if (!r.url().includes("/v1/")) return;
    requests++;
    const path = new URL(r.url()).pathname.replace(/[a-f\d-]{36}/g, "…");
    const { data, error } = await r.json().catch(() => ({}));
    if (error || r.status() >= 400 || data?.error_code)
      console.log("问题", r.status(), path, error?.code || data?.error_code);
    if (data?.status === "succeeded" || data?.status === "failed")
      console.log("任务", data.module, data.status);
    const result = data?.result_ref || data;
    if (result?.weather?.status && result?.trip?.city) weather = result.weather;
    if (result?.preview_id && result?.items) generated = result.items;
    if (data?.validated_revision !== undefined && data?.suggestions)
      report = data;
  });
  return p;
};
const by = (p, name) => p.getByText(name, { exact: true }).first();
const dir = (p) => p.getByRole("dialog");
const ready = (p) =>
  p.locator(".loading").waitFor({ state: "hidden", timeout: 160000 });
const click = async (p, t) => {
  await (typeof t === "string" ? by(p, t) : t).click();
  await ready(p);
};
const modal = (p, t) => click(p, by(dir(p), t));
const refresh = (p) =>
  click(p, p.getByRole("button", { name: "刷新", exact: true }));
async function shot(p, id) {
  await ready(p);
  await p.evaluate(() =>
    Promise.all([...document.images].map((i) => i.decode())),
  );
  assert(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    "horizontal overflow " + id,
  );
  await p.screenshot({
    path: out + "/" + id + ".png",
    animations: "disabled",
    fullPage: true,
  });
  console.log("通过", id);
}
const act = async (p, select, name) => {
  await click(p, select);
  await modal(p, name);
  await modal(p, "保存状态");
};
const a = await guest(1366, 900),
  b = await guest(390, 844);
try {
  await a.goto(url);
  if (port) assert.equal(a.url(), url, "发生了跳转，请检查前端端口");
  await by(a, "AI 整理行囊").waitFor();
  const input = a.getByPlaceholder("周五和小王去杭州两天");
  await input.fill("周五和小王去杭州两天，共两人，一起带两瓶饮用水。");
  await shot(a, "01-home");
  await click(a, "AI 整理行囊");
  await by(a, "生成清单").waitFor({ timeout: 5000 });
  assert.equal(await a.getByPlaceholder("选择城市").inputValue(), "杭州");
  console.log(
    "日期",
    await a.getByLabel("出发日期").inputValue(),
    await a.getByLabel("返程日期").inputValue(),
  );
  if (
    !(await a.getByLabel("出发日期").inputValue()) ||
    !(await a.getByLabel("返程日期").inputValue())
  ) {
    const today = new Date();
    for (const [n, field] of [
      [1, "出发日期"],
      [2, "返程日期"],
    ]) {
      await a.getByLabel(field).fill(
        new Intl.DateTimeFormat("sv-SE", {
          timeZone: "Asia/Shanghai",
        }).format(+today + 86400000 * n),
      );
    }
    await click(a, "更新天气");
  }
  if (
    await a
      .locator(".tripFields .step")
      .innerText()
      .then((t) => !t.includes("2 人"))
  )
    await click(a, a.getByLabel("增加"));
  if (await by(a, "跳过").count()) await click(a, "跳过");
  if (weather?.status === "unavailable") {
    console.log("天气暂不可用，等失败缓存过期后重试一次");
    await new Promise((resolve) => setTimeout(resolve, 61000));
    await click(a, "更新天气");
  }
  await shot(a, "02-weather");
  console.log("天气", weather?.status, weather?.source, weather?.detail);
  assert.equal(weather?.status, "forecast");
  assert.match(weather.detail, /降水概率/);
  const started = performance.now();
  await click(a, "生成清单");
  await by(a, "确认并创建清单").waitFor({ timeout: 5000 });
  console.log(
    "生成清单耗时（秒）",
    ((performance.now() - started) / 1000).toFixed(1),
  );
  const charging = generated
    ?.filter((i) => /充电|数据线/.test(i.name))
    .map((i) => i.name);
  console.log("充电相关", charging);
  console.log("生成条数", generated?.length);
  assert(generated?.length);
  await a.getByPlaceholder("选填").fill("小李");
  await shot(a, "03-draft");
  // Keep a short, user-selected list, then test a shared quantity of two.
  const keep = new Set(
    generated
      .filter((i) => i.scope === "personal" && i.selected && !/泳/.test(i.name))
      .slice(0, 3)
      .map((i) => i.name),
  );
  assert(keep.size > 0);
  for (const i of generated.filter((i) => i.selected && !keep.has(i.name))) {
    await a
      .getByRole("checkbox", { name: i.name, exact: true })
      .first()
      .uncheck();
  }
  await click(a, "添加其他物品");
  await modal(a, "共用物品");
  await a.getByPlaceholder("物品名称").fill("出行饮用水");
  await dir(a).getByLabel("单位").fill("瓶");
  await dir(a).getByLabel("增加").click();
  await modal(a, "确认添加");
  await click(a, "确认并创建清单");
  await by(a, "分享邀请链接").waitFor();
  await shot(a, "04-invite");
  await click(a, "分享邀请链接");
  const link = await a.locator("input[readonly]").inputValue();
  assert(link.startsWith(url + "#invite="));
  await click(a, "进入清单");
  await b.goto(link);
  await b.getByPlaceholder("我的昵称").fill("小王");
  await click(b, "确认加入");
  await click(b, "我来带");
  await modal(b, "确认认领 1 瓶");
  await click(b, "确认我要带的物品");
  await refresh(a);
  assert.match(
    await a
      .locator("tbody")
      .allTextContents()
      .then((x) => x.join(" ")),
    /还差 1 瓶/,
  );
  await click(a, "+ 我来带");
  await modal(a, "确认认领 1 瓶");
  await click(a, a.locator("header .title"));
  await a
    .getByPlaceholder("补充活动或特殊需求")
    .fill("周六要去泡温泉，场馆要求自备泳衣。");
  await modal(a, "保存行程");
  await shot(a, "05-board");
  await click(a, "AI 检查");
  await shot(a, "06-check");
  assert(report, "未收到清单检查结果");
  console.log(
    "返回建议数",
    report.suggestions.length,
    "检查天气",
    report.meta?.weather?.status,
  );
  const ideas = a
    .locator(".idea")
    .filter({ hasText: /泳衣|泳装/ })
    .filter({ hasText: "加入" });
  if (await ideas.count()) {
    await click(a, ideas.first().getByText("＋ 加入", { exact: true }));
    await modal(a, "加入清单");
    console.log("已采纳检查建议");
  }
  await refresh(b);
  for (const p of [a, b]) {
    await refresh(p);
    const my = p.locator("tr[id] td:nth-child(2) button");
    const todo = my.filter({ hasText: "未确认" });
    for (let i = 0; i < 10 && (await todo.count()); i++) {
      await click(p, todo.first());
      await modal(p, "确认携带");
    }
    const planned = my.filter({ hasText: "待装包" });
    for (let i = 0; i < 12 && (await planned.count()); i++) {
      const last = (await planned.count()) === 1 && p === b;
      await act(p, planned.first(), last ? "出门前收" : "已装包");
    }
  }
  await click(b, "出门前收");
  await shot(b, "07-mobile");
  await click(b, b.locator(".finalItem button"));
  await click(b, "全部");
  await refresh(a);
  for (const p of [a, b]) await by(p, "全队收齐，安心出发！").waitFor();
  await shot(a, "08-complete");
  await shot(b, "09-complete-mobile");
  await a.reload();
  await click(a, a.locator(".recentTrips .row").first());
  await by(a, "全队收齐，安心出发！").waitFor();
  assert.deepEqual(errors, []);
  console.log("联调成功，两端均已完成，重载通过。接口响应", requests);
} catch (e) {
  console.log("项目页面错误", errors);
  for (const p of [a, b])
    console.log(
      (
        await p
          .locator("body")
          .innerText()
          .catch(() => "")
      )
        .replace(/#invite=[^\s]+/g, "[redacted]")
        .slice(-400),
    );
  throw e;
} finally {
  await browser.close();
}
