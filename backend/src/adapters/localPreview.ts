// Offline, development-only adapter. Exercise the normal P/G/C contracts, queue,
// permissions and persistence without contacting a language model.
import type { Providers } from "./providers";
import {
  normalizeItemName,
  type Snapshot,
  type Suggestion,
} from "../checks/checks";
import { retrieve } from "../skills/travel-packing";

function count(s?: string) {
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s) || null;
  const digit = (v: string) =>
    "零一二三四五六七八九".indexOf(v.replace("两", "二"));
  if (!s.includes("十")) return s.length === 1 ? digit(s) || null : null;
  const [a, b] = s.split("十");
  return (a ? digit(a) : 1) * 10 + (b ? digit(b) : 0);
}

function understand(text: string) {
  const line = text.normalize("NFKC").replace(/\s+/g, "");
  const date =
    line.match(
      /\d{4}-\d{2}-\d{2}|(?:下|本)?(?:周|星期)[一二三四五六日天]|今天|明天|后天/,
    )?.[0] ?? null;
  const days = count(
    line.match(/([\d一二两三四五六七八九十]{1,3})(?:天|日游)/)?.[1],
  );
  const people = count(
    line.match(/([\d一二两三四五六七八九十]{1,3})(?:个)?(?:人|位)/)?.[1],
  );
  const party =
    people ??
    (/(?:和|与|跟)(?:小[\u4e00-\u9fff]|妈妈|爸爸|妻子|丈夫|男朋友|女朋友|一位朋友|一个朋友)/.test(
      line,
    )
      ? 2
      : null);
  const place = line
    .replace(
      /\d{4}-\d{2}-\d{2}|\d{1,2}月\d{1,2}[日号]|场馆要求|需要自备|自备/g,
      "|",
    )
    .replace(/([\d一二两三四五六七八九十]+)(?:天|日游|晚|个人|人)/g, "|")
    .replace(
      /旅游|旅行|游玩|出差|出发|度假|周末|玩|泡温泉|爬山|开会|徒步|登山|滑雪|露营|游泳|观光|亲子|商务|(?:下|本)?(?:周|星期)[一二三四五六日天]|今天|明天|后天/g,
      "|",
    );
  const destination =
    place.match(
      /(?:前往|目的地(?:是|为)?|去|到|飞往|在)[:：]?([\p{Script=Han}]{2,8})(?=[^\p{Script=Han}]|$)/u,
    )?.[1] ?? place.match(/^([\p{Script=Han}]{2,6})(?:\||[,，])/u)?.[1];
  const city =
    destination &&
    !/哪里|哪儿|目的地|不知道|没确定|想去|出去|一个地方|还没想好|待定|附近|周边|或者|或|朋友|一起|打算|计划|我们|我要|海边|山区|外地|还没定|不确定|某地/.test(
      destination,
    )
      ? destination
      : null;
  const activities = [
    ...new Set(
      line
        .split(/[,;。!、]/)
        .filter(
          (c) => !/(取消|不去|不泡|不参加|可能|不打算|不游|待定|不滑)/.test(c),
        )
        .flatMap(
          (c) =>
            c.match(
              /泡温泉|温泉|游泳|泳池|水上乐园|徒步登山|徒步|登山|爬山|露营|出差|商务|会议|开会|亲子|带娃|滑雪|浮潜|海边|海滩|观光|自备[\p{Script=Han}]{1,10}/gu,
            ) ?? [],
        ),
    ),
  ];
  return {
    trip: {
      city,
      date_text: date,
      days,
      planned_people: party,
      activities,
      constraints: [],
    },
    missing: city ? [] : ["目的地"],
    changes: [],
    question: !city
      ? "这次旅行去哪里？"
      : activities.length
        ? null
        : "有特别的安排吗？",
  };
}

type Trip = Snapshot["trip"] & { days?: number; planned_people?: number };
function extras(trip: Trip, items: Snapshot["items"] = []) {
  const hits = retrieve({ trip, items });
  const reasons = [...trip.activities, ...trip.constraints];
  const out: { name: string; unit: string; reason: string; source?: string }[] =
    [];
  // Only extract an item explicitly requested by an affirmative clause.
  for (const clause of reasons.flatMap((a) => a.split(/[，,。；;！!\n]/))) {
    if (
      /取消|不去|不必|无需|不用|不需要|已经提供|不参加|可能|如果/.test(clause)
    )
      continue;
    const request = clause.match(
      /(?:自备|务必携带|必须带上?)([\p{Script=Han}A-Za-z0-9]{1,12})$/u,
    );
    if (!request || out.some((x) => x.name === request[1])) continue;
    const name = request[1];
    const unit = /衣|泳装/.test(name)
      ? "套"
      : /鞋|手套/.test(name)
        ? "双"
        : /伞/.test(name)
          ? "把"
          : "件";
    out.push({ name, unit, reason: "行程中注明「" + clause + "」。" });
  }
  function suggest(tag: string, name: string, unit: string, basis: string) {
    const hit = hits.find((h) => h.id === tag);
    if (
      !hit ||
      out.some((x) => x.name === name) ||
      reasons.some(
        (s) =>
          s.includes(name) &&
          /无需|不需要|不用|免费提供|已提供|可租|不带/.test(s),
      )
    )
      return;
    const activity =
      reasons.find((s) => s.includes(name)) ??
      reasons.find((s) => hit.tags.some((t) => s.includes(t)));
    const source = items.find(
      (i) =>
        hit.items.some((n) => i.name.includes(n)) && i.state !== "declined",
    );
    if (!activity && !source) return;
    out.push({
      name,
      unit,
      reason: "「" + (activity ?? source!.name) + "」" + basis,
      source: source?.id,
    });
  }
  suggest("water", "泳衣", "套", "需要泳装，确认是否自备。");
  suggest("hike", "徒步鞋", "双", "要步行较长距离，请核对合适的鞋。");
  suggest("camp", "照明灯", "盏", "可提前确认营地照明。");
  suggest("coast", "遮阳帽", "顶", "户外活动时可用来遮阳。");
  suggest("snow", "防水手套", "双", "接触积雪时可保持双手干燥。");
  suggest("meeting", "参会凭证", "份", "请核对是否需要出示凭证。");
  suggest("family", "备用衣物", "套", "途中弄湿时方便更换。");
  suggest("dive", "防水袋", "个", "方便收纳湿物。");
  if (
    !/自充气|内置泵|有气泵/.test(
      [...reasons, ...items.map((i) => i.name)].join(" "),
    )
  )
    suggest("pump", "气泵", "个", "请核对是否需要单独的充气设备。");
  suggest("power", "设备电源线", "根", "请确认已有线材能否适配设备。");
  return out;
}

function generate(trip: Trip) {
  const items: {
    name: string;
    unit: string;
    reason: string;
    priority: string;
    selected: boolean;
    scope: string;
    quantity: number;
  }[] = [];
  const add = (
    name: string,
    unit: string,
    reason: string,
    priority = "recommended",
    quantity = 1,
    scope = "personal",
  ) =>
    items.push({
      name,
      unit,
      reason,
      priority,
      selected: priority !== "optional",
      scope,
      quantity,
    });
  add("身份证", "张", "按出行和住宿要求核对证件", "required");
  add("充电器", "个", "给手机等随身设备充电", "required");
  if ((trip.days ?? 1) > 1) {
    add(
      "换洗衣物",
      "套",
      "按过夜天数准备，可自行调整",
      "recommended",
      Math.min(7, trip.days! - 1),
    );
    add("洗发水", "瓶", "住宿未提供时使用");
  }
  add("雨伞", "把", "按需要选择，未获取天气", "optional");
  add(
    "饮用水",
    "瓶",
    "出发前备水，按需调整",
    "recommended",
    1,
    (trip.planned_people ?? 1) > 1 ? "shared" : "personal",
  );
  for (const x of extras(trip)) {
    const existing = items.find(
      (i) => normalizeItemName(i.name) === normalizeItemName(x.name),
    );
    if (existing) {
      existing.reason = x.reason;
      existing.priority = "required";
      existing.selected = true;
    } else if (items.length < 100) add(x.name, x.unit, x.reason);
  }
  return { weather_note: "天气未获取", items };
}

function inspect(input: Snapshot) {
  const covered = new Set(
    [
      ...input.items.map((i) => i.name),
      ...input.ignored.filter((i) => i.active).map((i) => i.name),
      ...input.alternatives.filter((i) => i.active).map((i) => i.original),
    ].map(normalizeItemName),
  );
  const suggestions: Suggestion[] = extras(input.trip, input.items)
    .filter((x) => !covered.has(normalizeItemName(x.name)))
    .map(({ name, reason, unit, source }) => ({
      name,
      reason,
      unit,
      member: null,
      kind: source ? "accessory" : "missing",
      item_ids: source ? [source] : [],
      action: "add",
      quantity: 1,
    }));
  // Quantity gaps and equivalent items are computed by the backend from its locked snapshot.
  return { suggestions };
}

export const localPreview: NonNullable<Providers["complete"]> = async ({
  module,
  user,
}) => {
  const input = JSON.parse(user);
  const output =
    module === "P"
      ? understand(input.text)
      : module === "G"
        ? generate(input.trip)
        : inspect(input);
  return { text: JSON.stringify(output), providerId: "local-rules" };
};
