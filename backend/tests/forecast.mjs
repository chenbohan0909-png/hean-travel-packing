import test from "node:test";
import assert from "node:assert/strict";
import { forecast } from "../dist/adapters/providers.js";

test("实际天气按行政城市匹配，保留当前温度并核对完整的行程预报", async (t) => {
  const timezone = "Asia/Shanghai";
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone }).format(
    new Date(),
  );
  const place = {
    id: 1,
    name: "杭州",
    timezone,
    latitude: 30,
    longitude: 120,
    feature_code: "PPLA",
  };
  const other = { ...place, id: 2, latitude: 31, feature_code: "PPL" };
  const request = {
    city: "杭州市",
    start_date: today,
    end_date: today,
    timezone,
  };
  const signal = new AbortController().signal;
  let fetched = 0,
    rightDate = true;
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = new URL(url);
    if (u.host === "geocoding-api.open-meteo.com") {
      assert.equal(u.searchParams.get("name"), "杭州");
      return Response.json({ results: [other, place] });
    }
    fetched++;
    assert.equal(u.searchParams.get("latitude"), "30");
    assert.equal(u.searchParams.get("current"), "temperature_2m");
    return Response.json({
      current: { time: today + "T10:15", temperature_2m: 8.4 },
      daily: {
        time: [rightDate ? today : "2001-01-01"],
        temperature_2m_min: [3],
        temperature_2m_max: [15],
        precipitation_probability_max: [20],
      },
    });
  });
  const res = await forecast(request, signal);
  assert.equal(res.source, "Open-Meteo");
  assert.match(res.detail, /10:15 8.4°C/);
  assert.match(res.detail, /3~15°C 降水概率20%/);
  other.feature_code = "PPLA2";
  assert.equal((await forecast(request, signal)).status, "unavailable");
  assert.equal(fetched, 1);
  assert.equal(
    (await forecast({ ...request, place_id: "1" }, signal)).status,
    "forecast",
  );
  rightDate = false;
  assert.equal(
    (await forecast({ ...request, place_id: "1" }, signal)).status,
    "unavailable",
  );
  assert.equal(
    (
      await forecast(
        { ...request, end_date: "2099-01-01", place_id: "1" },
        signal,
      )
    ).status,
    "unavailable",
  );
  assert.equal(fetched, 3);
});
