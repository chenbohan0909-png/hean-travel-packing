import { demo } from "./demo.mjs";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const { url, close } = await demo();
let browser;
try {
  browser = await chromium.launch({ channel: "chrome" });
  async function visitor() {
    const p = await browser.newPage({
      viewport: { width: 402, height: 874 },
      permissions: ["clipboard-read", "clipboard-write"],
    });
    await p.addInitScript(() =>
      Object.defineProperty(navigator, "share", { value: async () => {} }),
    );
    p.setDefaultTimeout(30000);
    p.on("pageerror", (e) => console.error(e.message));
    p.on("response", async (r) => {
      if (r.status() >= 400)
        console.log(r.status(), r.url(), (await r.json()).error.code);
    });
    return p;
  }
  const a = await visitor(),
    b = await visitor();
  const click = async (p, s) => {
    await p.getByText(s, { exact: true }).first().click();
    await p.locator(".loading").waitFor({ state: "hidden" });
  };
  const refresh = async (p) => {
    await p.getByLabel("刷新").click();
    await p.locator(".loading").waitFor({ state: "hidden" });
  };
  const see = (p, s) => p.getByText(s, { exact: true }).first().waitFor();
  try {
    await a.goto(url);
    await a.waitForSelector("section");
    await a.screenshot({ path: "/tmp/packing-home.png" });
    await a.getByPlaceholder("选择城市").fill("杭州");
    await a.getByLabel("出发日期").fill("2027-05-14");
    await a.getByLabel("返程日期").fill("2027-05-15");
    await a.getByLabel("增加").click();
    for (const s of ["下一步", "泡温泉", "手动列清单"]) await click(a, s);
    await a.getByPlaceholder("选填").fill("小李");
    for (const name of ["充电器", "饮用水"]) {
      await click(a, "添加其他物品");
      await a.getByPlaceholder("物品名称").fill(name);
      if (name === "饮用水") {
        await click(a, "共用物品");
        await a.getByLabel("单位").fill("瓶");
        await a.getByRole("dialog").getByLabel("增加").click();
      }
      await click(a, "确认添加");
    }
    await click(a, "确认并创建清单");
    await click(a, "分享邀请链接");
    const link = await a.locator("input[readonly]").inputValue();
    await click(a, "进入清单");
    await b.goto(link);
    await b.getByPlaceholder("我的昵称").fill("小王");
    await click(b, "确认加入");
    await click(b, "确认我要带的物品");
    async function claim(p) {
      await click(p, "+ 我来带");
      await click(p, "确认认领 1 瓶");
    }
    await refresh(a);
    await click(a, "+ 我来带");
    await claim(b);
    await click(a, "确认认领 1 瓶");
    await see(a, "同行人刚更新了清单，请核对后再操作");
    assert(await a.locator("td:nth-child(3) button").first().isDisabled());
    await see(a, "还差 1 瓶");
    await a.screenshot({ path: "/tmp/packing-board.png" });
    await claim(a);
    await a
      .locator("td:nth-child(2) button")
      .filter({ hasText: "待装包" })
      .first()
      .click();
    await click(a, "已装包");
    await click(a, "保存状态");
    await a
      .locator("td:nth-child(2) button")
      .filter({ hasText: "待装包" })
      .first()
      .click();
    await a.getByRole("dialog").getByText("出门前收").click();
    await click(a, "保存状态");
    await a.locator(".loading").waitFor({ state: "hidden" });
    await refresh(b);
    for (let n = 0; n < 2; n++) {
      await b
        .locator("td:nth-child(2) button")
        .filter({ hasText: "待装包" })
        .first()
        .click();
      await b.getByRole("dialog").getByText("已装包").click();
      await click(b, "保存状态");
      await b.locator(".loading").waitFor({ state: "hidden" });
    }
    await refresh(a);
    await click(a, "出门前收");
    await a.locator("td:nth-child(2) button").first().click();
    await click(a, "已随身");
    await click(a, "保存状态");
    await refresh(b);
    await see(b, "全队收齐，安心出发！");
    await a.reload();
    await a.locator(".row").first().click();
    await see(a, "全队收齐，安心出发！");
    console.log("双游客协作与重载通过");
    await click(a, "杭州两日游");
    await a.getByPlaceholder("补充活动或特殊需求").fill("周六游泳");
    await click(a, "保存行程");
    await click(a, "添加物品");
    await a.getByPlaceholder("物品名称").fill("洗发水");
    await a.getByLabel("单位").fill("瓶");
    await click(a, "确认添加");
    async function profile(p, propose) {
      await refresh(p);
      const cell = p
        .locator("tr")
        .filter({ hasText: "洗发水" })
        .locator("td:nth-child(2) button")
        .first();
      await cell.click();
      await click(p, "确认携带");
      await cell.click();
      await click(p, "转为共用");
      for (const [field, value] of [
        ["用途", "洗头"],
        ["规格", "100ml"],
        ["使用人", "全队"],
      ])
        await p.getByPlaceholder(field).fill(value);
      if (propose) await p.locator("select").selectOption({ index: 1 });
      await click(p, propose ? "发起双方确认" : "我愿意共用");
    }
    await profile(a, false);
    await profile(b, true);
    await click(b, "核对提案");
    await click(b, "同意，稍后认领");
    await refresh(a);
    await click(a, "核对提案");
    await click(a, "同意，稍后认领");
    await see(a, "还差 1 瓶");
    await claim(a);
    await a
      .locator("td:nth-child(2) button")
      .filter({ hasText: "待装包" })
      .first()
      .click();
    await click(a, "撤销认领");
    await see(a, "还差 1 瓶");
    console.log("修改行程、手动添加、双方同意转共用、撤销认领通过");
  } catch (e) {
    for (const p of [a, b]) console.log(await p.locator("body").innerText());
    throw e;
  }
} finally {
  await browser?.close();
  await close();
}
