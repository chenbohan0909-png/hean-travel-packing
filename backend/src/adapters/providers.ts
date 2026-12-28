import { z } from "zod";
import { Failure } from "../contracts/manual";
import { retrieve } from "../skills/travel-packing";
export type Module = "P" | "G" | "C";
export type Weather =
  | { status: "unavailable"; source: null; detail: null }
  | { status: "sample" | "forecast"; source: string; detail: string };
export const unavailable: Weather = {
  status: "unavailable",
  source: null,
  detail: null,
};
export type Location = {
  city: string;
  place_id?: string | null;
  start_date: string;
  end_date: string;
  timezone: string;
};
export type Providers = {
  complete?: (request: {
    module: Module;
    model: string;
    system: string;
    user: string;
    signal: AbortSignal;
  }) => Promise<{
    text: string;
    providerId?: string;
    usage?: Record<string, number>;
  }>;
  weather?: (location: Location, signal: AbortSignal) => Promise<Weather>;
  retrieve?: typeof retrieve;
  budget?: { batch: string; limit: number };
  configId?: string;
  timeoutMs?: number;
};
export function wechat(appId: string, secret: string) {
  return async (code: string) => {
    const url = new URL("https://api.weixin.qq.com/sns/jscode2session");
    url.search = new URLSearchParams({
      appid: appId,
      secret,
      js_code: code,
      grant_type: "authorization_code",
    }).toString();
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(5000),
        redirect: "error",
      });
      if (!res.ok) throw Error();
      const data = await res.json();
      if (data.errcode === 40029 || data.errcode === 40163)
        throw new Failure("INVALID_INPUT", 400, undefined, ["code"]);
      return { appId, subject: z.string().min(1).parse(data.openid) };
    } catch (e) {
      if (e instanceof Failure) throw e;
      throw new Failure("PROVIDER_UNAVAILABLE", 503);
    }
  };
}
export function chatCompletion(
  endpoint: string,
  key: string,
): NonNullable<Providers["complete"]> {
  return async ({ module, model, system, user, signal }) => {
    const res = await fetch(endpoint, {
      method: "POST",
      signal,
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + key,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        ...(module === "G" && model.startsWith("deepseek-v4") ? { thinking: { type: "disabled" } } : {}),
        stream: false,
        response_format: { type: "json_object" },
        max_tokens: 4096,
      }),
    });
    if (res.status >= 400 && res.status < 500 && res.status !== 408)
      throw new Failure("PROVIDER_UNAVAILABLE", 503);
    if (!res.ok) throw Error();
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content;
    if (typeof text !== "string" || data.choices[0].finish_reason !== "stop")
      throw new Failure("AI_OUTPUT_INVALID", 502);
    const { prompt_tokens, completion_tokens, total_tokens } = data.usage ?? {};
    return {
      text,
      providerId: typeof data.id === "string" ? data.id : undefined,
      usage: { prompt_tokens, completion_tokens, total_tokens },
    };
  };
}
export async function forecast(
  location: Location,
  signal: AbortSignal,
): Promise<Weather> {
  const { city, start_date, end_date } = location;
  const name = city.trim().replace(/市$/, "");
  if (!name || end_date < start_date) return unavailable;
  const get = async (base: string, params: Record<string, string>) => {
    const response = await fetch(base + "?" + new URLSearchParams(params), {
      redirect: "error",
      signal,
    });
    if (!response.ok) throw Error();
    return response.json();
  };
  const search = await get("https://geocoding-api.open-meteo.com/v1/search", {
    name,
    count: "10",
    language: "zh",
  });
  const places = z
    .array(
      z.object({
        id: z.number(),
        name: z.string(),
        feature_code: z.string().optional(),
        latitude: z.number(),
        longitude: z.number(),
        timezone: z.string(),
      }),
    )
    .parse(search.results)
    .filter((p) =>
      location.place_id
        ? String(p.id) === location.place_id
        : p.name.replace(/市$/, "").toLowerCase() === name.toLowerCase(),
    );
  // A city can share its name with several small settlements. Do not take
  // the first search hit, or guess between two matching cities.
  const cities = places.filter((p) =>
    /^(PPLC|PPLA|PPLA2)$/.test(p.feature_code ?? ""),
  );
  const matches = cities.length ? cities : places;
  if (matches.length !== 1) return unavailable;
  const { latitude, longitude, timezone } = matches[0];
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone }).format(
    new Date(),
  );
  if (
    start_date < today ||
    Date.parse(end_date) - Date.parse(today) > 15 * 86400000
  )
    return unavailable;
  const { daily, current } = await get(
    "https://api.open-meteo.com/v1/forecast",
    {
      latitude: String(latitude),
      longitude: String(longitude),
      timezone,
      start_date,
      end_date,
      current: "temperature_2m",
      daily:
        "temperature_2m_min,temperature_2m_max,precipitation_probability_max",
    },
  );
  const length = (Date.parse(end_date) - Date.parse(start_date)) / 86400000 + 1;
  const column = z.array(z.number()).length(length);
  const d = z
    .object({
      time: z.array(z.iso.date()).length(length),
      temperature_2m_min: column,
      temperature_2m_max: column,
      precipitation_probability_max: column,
    })
    .parse(daily);
  if (
    d.time.some(
      (v, i) => Date.parse(v) !== Date.parse(start_date) + i * 86400000,
    )
  )
    return unavailable;
  const now = z
    .object({
      time: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
      temperature_2m: z.number(),
    })
    .safeParse(current);
  const currentLine =
    now.success && now.data.time.startsWith(today)
      ? [`当地当前 ${now.data.time.slice(11)} ${now.data.temperature_2m}°C`]
      : [];
  return {
    status: "forecast",
    source: "Open-Meteo",
    detail: currentLine
      .concat(
        d.time.map(
          (date, i) =>
            date +
            " " +
            d.temperature_2m_min[i] +
            "~" +
            d.temperature_2m_max[i] +
            "°C 降水概率" +
            d.precipitation_probability_max[i] +
            "%",
        ),
      )
      .join("；"),
  };
}
