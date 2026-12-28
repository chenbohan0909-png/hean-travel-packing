// Functional smoke test of the one shared entry, without any AI request.
import { chromium, devices } from "playwright";
import { getSharedURL } from "./preview-server.mjs";
import assert from "node:assert/strict";
import QRCode from "qrcode";
const url = await getSharedURL();
assert(url, "请先在局域网启动 5190 演示");
const errors = [];
const browser = await chromium.launch({ channel: "chrome", timeout: 80000 });
const visit = async (desktop) => {
  const p = await browser.newPage({
    ...(desktop
      ? { viewport: { width: 1366, height: 890 } }
      : devices["iPhone 13"]),
    timezoneId: "Asia/Shanghai",
  });
  p.setDefaultTimeout(40000);
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("response", (r) => {
    if (r.status() >= 400) errors.push("HTTP " + r.status());
    if (
      r.url().includes("/v1/") &&
      r.headers()["x-packing-assistant"] !== "enabled"
    )
      errors.push("服务模式不一致");
  });
  await p.addInitScript(() =>
    Object.defineProperty(navigator, "share", { value: undefined }),
  );
  await p.goto(url);
  await p.getByText("AI 整理行囊", { exact: true }).waitFor();
  return p;
};
const text = (p, name) => p.getByText(name, { exact: true }).first();
const ready = (p) => p.locator(".loading").waitFor({ state: "hidden" });
const click = async (p, t) => {
  await (typeof t === "string" ? text(p, t) : t).click();
  await ready(p);
};
const mode = async (p, desktop) => {
  const layout = await p.evaluate(() => [
    getComputedStyle(document.querySelector("main")).display,
    document.documentElement.scrollWidth <= innerWidth,
  ]);
  assert.deepEqual(layout, [desktop ? "grid" : "flex", true]);
};
const shot = async (p, name) => {
  if (process.env.PREVIEW_SHOTS)
    await p.screenshot({
      path: process.env.PREVIEW_SHOTS + "/" + name + ".png",
    });
};
const qr = async (p, entry, url) => {
  await click(p, entry);
  const image = p.locator(".previewQR img");
  await image.waitFor();
  await image.evaluate((img) => img.decode());
  const png = await image.getAttribute("src");
  assert(png.startsWith("data:image/png;base64,"));
  // The QR content includes no visitor session token. Match pixel data
  // produced for the intended link using the same encoder on a second canvas.
  const expected = QRCode.create(url).modules;
  const matches = await image.evaluate(
    (img, { size, data }) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = img.naturalWidth;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const unit = canvas.width / (size + 6);
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          const actual =
            ctx.getImageData((x + 3.5) * unit, (y + 3.5) * unit, 1, 1).data[0] <
            125;
          if (actual !== Boolean(data[y * size + x])) return false;
        }
      return true;
    },
    { size: expected.size, data: Array.from(expected.data) },
  );
  assert(matches, "二维码必须对应当前链接");
  await click(p, p.getByRole("button", { name: "关闭二维码" }));
};
try {
  const a = await visit(true),
    b = await visit(false);
  assert(a.url() === b.url() && b.url() === url);
  await mode(a, true);
  await mode(b, false);
  await shot(a, "desktop");
  await shot(b, "phone");
  await qr(a, "手机扫码打开", url);
  console.log("同一入口、电脑双栏、手机单栏和首页二维码通过");
  await b.setViewportSize({ width: 932, height: 430 });
  await mode(b, false);
  await b.setViewportSize({ width: 390, height: 844 });
  await a.getByPlaceholder("选择城市").fill("杭州");
  for (const [index, field] of ["出发日期", "返程日期"].entries()) {
    const date = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Shanghai",
    }).format(Date.now() + (index + 1) * 86400000);
    await a.getByLabel(field).fill(date);
  }
  await click(a, a.getByLabel("增加"));
  await a.setViewportSize({ width: 390, height: 844 });
  await mode(a, false);
  assert.equal(await a.getByPlaceholder("选择城市").inputValue(), "杭州");
  await a.setViewportSize({ width: 1270, height: 860 });
  await mode(a, true);
  await click(a, "下一步");
  await click(a, "手动列清单");
  await a.getByPlaceholder("选填").fill("小李");
  await click(a, "添加其他物品");
  await a.getByPlaceholder("物品名称").fill("雨伞");
  await click(a, "确认添加");
  await click(a, "确认并创建清单");
  await click(a, "分享邀请链接");
  const invite = await a.locator("input[readonly]").inputValue();
  assert(invite.startsWith(url + "#invite="));
  await qr(a, "扫码加入", invite);
  await click(a, "进入清单");
  await b.goto(invite);
  await b.getByPlaceholder("我的昵称").fill("小王");
  await click(b, "确认加入");
  await click(b, "确认我要带的物品");
  console.log("邀约二维码、手机写入和换屏时保留输入通过");
  const pack = async (p) => {
    await click(p, p.locator("tr[id] td:nth-child(2) button").first());
    await click(p, text(p.getByRole("dialog"), "已装包"));
    await click(p, "保存状态");
  };
  const refresh = (p) =>
    click(p, p.getByRole("button", { name: "刷新", exact: true }));
  await pack(b);
  await refresh(a);
  const inspectSplit = async (p,hidden) => {
    await click(p, p.locator("thead .memberJump").nth(1));
    const lanes=p.locator(".packingLane");
    assert.equal(await lanes.count(),2);
    const left=await lanes.first().boundingBox(), right=await lanes.last().boundingBox();
    assert(left.x+left.width<=right.x+1 && right.x+right.width<=p.viewportSize().width+1);
    assert.equal(left.y,right.y);
    assert.equal(await lanes.last().locator(".laneItem").count(),hidden?0:1);
    assert.equal(await lanes.last().locator("button.laneItem").count(),0);
    assert.match(await lanes.last().innerText(),hidden?/0 \/ 0/:p===a?/1 \/ 1/:/0 \/ 1/);
    if(hidden) assert.doesNotMatch(await p.locator(".packingSplit").innerText(),/雨伞/);
    if(!hidden) await shot(p,p===a?"split-desktop":"split-phone");
    await click(p,p.locator(".tabs").getByText("全部",{exact:true}));
  };
  await inspectSplit(a,false);
  await inspectSplit(b,false);
  await pack(a);
  await refresh(b);
  for (const p of [a, b]) {
    await text(p, "全队收齐，安心出发！").waitFor();
    await p.reload();
    await click(p, p.locator(".recentTrips .row").first());
    await text(p, "全队收齐，安心出发！").waitFor();
  }
  await click(b, b.locator("tr[id] td:nth-child(2) button").first());
  await click(b, "转为私密");
  await click(b, "确认转为私密");
  await refresh(a);
  for (const p of [a,b]) {
    await text(p, "全队收齐，安心出发！").waitFor();
    assert.equal(await p.locator("tr[id] td button").count(),1);
    assert.match(await p.locator("tr[id]").first().innerText(), /私密/);
  }
  await inspectSplit(a,true);
  await inspectSplit(b,true);
  for (const p of [b,a]) {
    await refresh(p);
    await click(p, p.locator("tr[id]").filter({hasText:"私密"}).locator(".rowName").first());
    await click(p, "恢复为普通个人物品");
    await click(p, "确认恢复");
  }
  for (const p of [a,b]) {
    await refresh(p);
    await text(p, "全队收齐，安心出发！").waitFor();
    assert.equal(await p.locator("tr[id]").count(),1);
    assert.equal(await p.locator("tr[id] td button").count(),2);
    assert.doesNotMatch(await p.locator("tr[id]").innerText(), /私密/);
  }
  console.log("双方恢复普通个人物品后，同名合并，打包进度保留");
  await shot(a, "desktop-board");
  await shot(b, "phone-board");
  assert.match(await a.locator("thead th").nth(1).innerText(), /小李/);
  assert.match(await b.locator("thead th").nth(1).innerText(), /小王/);
  await click(a, a.getByRole("button", { name: "行程管理", exact: true }));
  await click(a, "解散行程");
  await click(a, "确认删除行程");
  await text(a, "AI 整理行囊").waitFor();
  assert.deepEqual(errors, []);
  console.log("两端进度同步、身份隔离与刷新恢复通过，已清理新建的测试行程");
} catch (e) {
  console.log(errors);
  for (const c of browser.contexts())
    for (const p of c.pages())
      console.log(
        (
          await p
            .locator("body")
            .innerText()
            .catch(() => "")
        ).slice(-360),
      );
  throw e;
} finally {
  await browser.close();
}
