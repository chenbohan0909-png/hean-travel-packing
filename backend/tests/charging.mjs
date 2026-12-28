import test from "node:test";
import assert from "node:assert/strict";
import { candidates } from "../dist/modules/suggestions/preview.js";
const item = name => ({ name, quantity: 1, unit: "个", reason: "旅行使用", priority: "recommended", scope: "personal" });
test("充电器和线合为一套，保留专用设备与备用线", () => {
  const separate = ["充电宝", "电脑充电器", "备用充电线", "相机数据线"];
  for (const names of [["手机充电器", "充电线"], ["数据线", "充电头"], ["充电器（含充电线）", "手机数据线"]]) {
    const rows = candidates([...names, ...separate].map(item));
    assert.deepEqual(rows.map(i => i.name), ["充电器（含充电线）", ...separate]);
    assert.equal(rows[0].quantity, 1);
    assert.equal(rows[0].unit, "套");
  }
  assert.equal(candidates([item("数据线")])[0].name, "数据线");
});
