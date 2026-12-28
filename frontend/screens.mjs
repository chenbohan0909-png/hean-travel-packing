import { chromium } from "playwright";
import { createServer } from "vite";
import { harness } from "../backend/tests/helpers/harness.mjs";
import { startWorker } from "../backend/dist/modules/operations/worker.js";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, copyFileSync } from "node:fs";
import { localPreview } from "../backend/dist/adapters/localPreview.js";
const useRules = process.argv.includes("--rules");
const repo = process.cwd();
const out = repo + (useRules ? "/previews/demo" : "/previews/screens");
process.chdir("../backend");
mkdirSync(out, { recursive: true });
const refs = repo + "/../设计稿/第三版-赫安行囊-雾蓝珍珠白/单屏";
mkdirSync(repo + "/previews/designs", { recursive: true });
for (const filename of readdirSync(refs).filter((f) =>
  /^\d{2}-.*\.png$/.test(f),
)) {
  copyFileSync(
    refs + "/" + filename,
    repo + "/previews/designs/" + filename.slice(0, 2) + ".png",
  );
}
const fixed = {
  P: {
    trip: {
      city: "杭州",
      date_text: "2027-05-14",
      days: 2,
      planned_people: 2,
      activities: [],
      constraints: [],
    },
    missing: [],
    question: null,
    changes: [],
  },
  G: {
    weather_note: "天气未获取",
    items: [
      "身份证 张",
      "充电器 个",
      "薄外套 件",
      "洗发水 瓶",
      "雨伞 把",
      "饮用水 瓶",
    ].map((x) => {
      const [name, unit] = x.split(" ");
      return {
        name,
        unit,
        scope: name === "饮用水" ? "shared" : "personal",
        quantity: 1,
        priority: name === "雨伞" ? "optional" : "required",
        selected: name !== "雨伞",
        reason: name === "身份证" ? "住宿登记要用" : "出行准备",
      };
    }),
  },
  C: {
    suggestions: [
      {
        name: "泳衣",
        kind: "missing",
        member: null,
        item_ids: [],
        action: "add",
        quantity: 1,
        unit: "套",
        reason: "周六泡温泉，场馆要求自备泳衣。",
      },
    ],
  },
};
const providers = {
  complete: useRules
    ? localPreview
    : async ({ module }) => ({ text: JSON.stringify(fixed[module]) }),
};
const cleanup = [];
try {
  const { app, pool } = await harness(
    { after: (f) => cleanup.unshift(f) },
    providers,
    { demoGuest: true },
  );
  process.env.API_TARGET = await app.listen({ host: "127.0.0.1", port: 0 });
  cleanup.unshift(startWorker(pool, providers));
  const vite = await createServer({
    root: repo,
    cacheDir: "node_modules/.vite-screens",
    server: { host: "127.0.0.1", port: 0 },
  });
  await vite.listen();
  cleanup.unshift(() => vite.close());
  const browser = await chromium.launch({ channel: "chrome" });
  cleanup.unshift(() => browser.close());
  const errors = [];
  async function visitor() {
    const p = await browser.newPage({ viewport: { width: 402, height: 874 } });
    await p.addInitScript(() =>
      Object.defineProperty(navigator, "share", { value: async () => {} }),
    );
    p.setDefaultTimeout(12000);
    p.on("pageerror", (e) => {
      errors.push(e);
      console.log(e.message);
    });
    p.on("response", async (r) => {
      if (
        r.status() >= 400 &&
        !(r.status() === 503 && r.url().endsWith("/checks"))
      )
        errors.push(r.status());
      if (r.status() >= 400)
        console.log(r.status(), r.url(), (await r.json()).error?.code);
    });
    return p;
  }
  const a = await visitor(),
    b = await visitor();
  const ready = (p) => p.locator(".loading").waitFor({ state: "hidden" });
  async function shot(p, n) {
    await ready(p);
    await p.evaluate(() =>
      Promise.all([...document.images].map((i) => i.decode())),
    );
    for (const width of [360, 768, 900, 1024, 1440, 402]) {
      await p.setViewportSize({
        width,
        height: width === 360 ? 780 : width === 1024 ? 680 : 874,
      });
      assert(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        "overflow " + n + " at " + width,
      );
      if (width >= 900) {
        const desktop = await p.evaluate(() => {
          const main = document.querySelector("main").getBoundingClientRect();
          const grid = document
            .querySelector(".boardContent")
            ?.getBoundingClientRect();
          const panel = document
            .querySelector(".boardDetails")
            ?.getBoundingClientRect();
          return (
            main.width > 800 &&
            (!grid ||
              (grid.left >= panel.right &&
                grid.height > 240 &&
                grid.right <= innerWidth &&
                grid.bottom <= innerHeight + 1))
          );
        });
        assert(desktop, "desktop grid " + n + " at " + width);
      }
    }
    await p.screenshot({
      path: out + "/" + String(n).padStart(2, "0") + ".png",
      animations: "disabled",
    });
    console.log("screen", n);
  }
  let actions = 0;
  async function click(p, s) {
    actions++;
    await (
      typeof s === "string" ? p.getByText(s, { exact: true }).first() : s
    ).click();
    await ready(p);
  }
  const refresh = (p) => click(p, p.getByLabel("刷新"));
  const row = (p, s) =>
    p
      .locator("tbody tr")
      .filter({ hasText: s })
      .locator("td:nth-child(2) button")
      .first();
  const modal = (p, s) =>
    click(p, p.getByRole("dialog").getByText(s, { exact: true }));
  async function state(p, name, s) {
    await click(p, row(p, name));
    await modal(p, s);
    await modal(p, "保存状态");
  }
  async function profile(p, name, propose = false) {
    await refresh(p);
    await click(p, row(p, name));
    await modal(p, "转为共用");
    for (const [f, v] of [
      ["用途", "洗发用"],
      ["规格", "100 毫升 / 瓶"],
      ["使用人", "两人共用"],
    ])
      await p.getByPlaceholder(f).fill(v);
    if (propose) await p.locator("select").selectOption({ index: 1 });
    await modal(p, propose ? "发起双方确认" : "我愿意共用");
  }
  try {
    await a.goto(vite.resolvedUrls.local[0]);
    await a
      .getByPlaceholder("周五和小王去杭州两天")
      .fill("周五和小王去杭州两天");
    await shot(a, 1);
    await click(a, useRules ? "整理行程" : "AI 整理行囊");
    await a.getByText("生成清单").waitFor();
    await shot(a, 2);
    const started = Date.now();
    await click(a, "生成清单");
    console.log("首次生成至草稿耗时", Date.now() - started, "ms");
    await a.getByPlaceholder("选填").fill("小李");
    await click(
      a,
      a.locator(".row").filter({ hasText: "饮用水" }).getByLabel("增加"),
    );
    await shot(a, 3);
    await click(a, "确认并创建清单");
    await shot(a, 4);
    await click(a, "分享邀请链接");
    const link = await a.locator("input[readonly]").inputValue();
    await click(a, "进入清单");
    await b.goto(link);
    await b.getByPlaceholder("我的昵称").fill("小王");
    await shot(b, 5);
    await click(b, "确认加入");
    await click(
      b,
      b.locator(".row").filter({ hasText: "洗发水" }).locator("input"),
    );
    await click(b, "添加其他物品");
    await b.getByPlaceholder("物品名称").fill("洗发露");
    await b.getByLabel("单位").fill("瓶");
    await modal(b, "个人物品");
    await modal(b, "确认添加");
    assert.deepEqual(await b.locator(".itemName").allTextContents(), [
      "身份证",
      "充电器",
      useRules ? "换洗衣物" : "薄外套",
      "洗发水",
      "洗发露",
    ]);
    await shot(b, 6);
    await click(b, "我来带");
    await modal(b, "确认认领 1 瓶");
    await click(b, "确认我要带的物品");
    await state(b, "身份证", "已随身");
    await state(b, "充电器", "已装包");
    await refresh(a);
    await click(a, row(a, "洗发露"));
    await modal(a, "不需要");
    await state(a, "身份证", "已随身");
    await state(a, useRules ? "换洗衣物" : "薄外套", "已装包");
    await shot(a, 7);
    await click(a, a.locator(".progress button").filter({ hasText: "待认领" }));
    await shot(a, 16);
    await click(a, "定位");
    await click(a, "+ 我来带");
    await shot(a, 8);
    await modal(a, "确认认领 1 瓶");
    await click(a, "杭州两日游");
    await a
      .getByPlaceholder("补充活动或特殊需求")
      .fill("周六去泡温泉，场馆要求自备泳衣。");
    await shot(a, 9);
    await modal(a, "保存行程");
    await profile(a, "洗发水");
    await profile(b, "洗发露");
    await refresh(a);
    await a.route(
      "**/checks",
      (r) =>
        r.fulfill({
          status: 503,
          json: { error: { code: "PROVIDER_UNAVAILABLE" } },
        }),
      { times: 1 },
    );
    await click(a, useRules ? "检查清单" : "AI 检查");
    await shot(a, 17);
    await click(a, "再试一次");
    await a.locator(".suggestions").waitFor();
    assert.match(await a.locator(".suggestions").innerText(), /泳衣/);
    assert.match(await a.locator(".suggestions").innerText(), /洗发露/);
    await shot(a, 10);
    await click(a, "＋ 加入");
    await shot(a, 11);
    await modal(a, "加入清单");
    await click(a, row(a, "泳衣"));
    await modal(a, "确认携带");
    await refresh(b);
    await click(b, row(b, "泳衣"));
    await modal(b, "确认携带");
    await profile(b, "洗发露", true);
    await click(b, "核对提案");
    await modal(b, "同意，稍后认领");
    await refresh(a);
    await click(a, "核对提案");
    await click(a, a.getByRole("dialog").getByLabel("增加"));
    await shot(a, 12);
    await modal(a, "同意并认领 1 瓶");
    await refresh(b);
    for (const p of [b, a]) {
      await refresh(p);
      for (const name of p === a
        ? ["泳衣", "饮用水", "洗发露"]
        : [useRules ? "换洗衣物" : "薄外套", "泳衣", "饮用水"])
        await state(p, name, "已装包");
    }
    await click(a, row(a, "充电器"));
    await modal(a, "出门前收");
    await click(a, a.getByRole("dialog").getByLabel("关闭"));
    assert.match(await row(a, "充电器").innerText(), /待装包/);
    await click(a, row(a, "充电器"));
    await modal(a, "出门前收");
    await shot(a, 13);
    await modal(a, "保存状态");
    await click(a, a.locator(".tabs").getByText("出门前收"));
    await shot(a, 14);
    await click(a, "充电器已随身");
    await click(a, "全部");
    await a.getByText("全队收齐，安心出发！").waitFor();
    await shot(a, 15);
    console.log(
      "到首次全队收齐，双方合计点击",
      actions,
      "次，含回退、同步和错误恢复，不含输入和选择器",
    );
    await refresh(b);
    await b.getByText("全队收齐，安心出发！").waitFor();
    await click(a, "添加物品");
    await a.getByPlaceholder("物品名称").fill("雨伞");
    await modal(a, "私密物品");
    await a.getByLabel("单位").fill("把");
    await shot(a, 18);
    await modal(a, "确认添加");
    assert.equal(await a.getByRole("alert").count(), 0);
    await refresh(b);
    assert.equal(await row(b, "雨伞").count(), 0);
    assert.equal(await row(a, "雨伞").count(), 1);
    assert.deepEqual(errors, []);
    await click(a, a.getByRole("button", {name:"设置充电器",exact:true}));
    await modal(a, "转为私密");
    await modal(a, "确认转为私密");
    await refresh(a);
    await refresh(b);
    assert.match(await a.locator("tbody tr").filter({hasText:"充电器"}).innerText(), /私密/);
    assert.match(await row(a,"充电器").innerText(), /已随身/);
    assert.match(await row(b,"充电器").innerText(), /已装包/);
    assert.doesNotMatch(await b.locator("tbody tr").filter({hasText:"充电器"}).innerText(), /已随身/);
    assert.deepEqual(errors, []);
    console.log("18 屏检查完成，转为私密后双方各自保留打包状态");
  } catch (e) {
    for (const p of [a, b]) console.log(await p.locator("body").innerText());
    throw e;
  }
} finally {
  for (const f of cleanup) await f();
}
