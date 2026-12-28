<script setup>
import { ref, computed, nextTick, onMounted, onUnmounted, watch } from "vue";
import {
  MoreHorizontal,
  ChevronLeft,
  ChevronDown,
  MapPin,
  CalendarDays,
  UsersRound,
  NotebookPen,
  Sparkles,
  LockKeyhole,
  Plus,
  UserRoundPlus,
  RefreshCw,
  Check,
  Clock3,
  X,
  CloudOff,
  CloudSun,
  QrCode,
  Luggage,
  ArrowUpRight,
  Lightbulb,
  Search,
  ListChecks,
  LoaderCircle,
  Hand,
  CircleDashed,
  Waves,
  Mountain,
  Briefcase,
  Baby,
  Backpack,
  UserRound,
} from "lucide-vue-next";
import { Capacitor } from "@capacitor/core";
import Step from "./Step.vue";
import { api, result, assistantMode, identityStore, previewKey } from "./api";
const dev = import.meta.env.DEV;
const locationIsLocal = ["localhost", "127.0.0.1"].includes(location.hostname);
const oldDemo = computed(
  () =>
    dev &&
    ["localhost", "127.0.0.1"].includes(location.hostname) &&
    location.port === "5173" &&
    assistantMode.value === "legacy",
);
const localRules = computed(() => assistantMode.value === "local-rules");
const liveAI = computed(() => assistantMode.value === "enabled");
const sharedURL = ref(previewKey || import.meta.env.VITE_CLOUD === "1" ? location.origin + location.pathname : "");
const qrImage = ref("");
const qrTitle = ref("");
const qrDialog = ref(null);
async function showQR(link, title) {
  const { default: QRCode } = await import("qrcode");
  qrImage.value = await QRCode.toDataURL(link, {
    width: 320,
    margin: 3,
    color: { dark: "#163451" },
  });
  qrTitle.value = title;
  qrDialog.value.showModal();
}
const working = ref("");
const generationIssue = ref(""),
  checkIssue = ref("");
const manualOnly = computed(
  () => assistantMode.value === "disabled" || oldDemo.value,
);
const syncingFailed = ref(false),
  historyFailed = ref(false),
  cursor = ref(null);
const question = ref(""),
  clarification = ref(""),
  optionalOpen = ref(false);
const diff = ref(null),
  additions = ref([]);
const search = ref(""),
  showSearch = ref(false);
const page = ref("首页"),
  sheet = ref(""),
  busy = ref(false),
  notice = ref(""),
  historyList = ref([]),
  text = ref(""),
  nick = ref(identityStore.nick || ""),
  extra = ref(""),
  weather = ref("");
const blank = () => ({
  city: "",
  start_date: "",
  end_date: "",
  planned_people: 1,
  activities: [],
  constraints: [],
});
const form = ref(blank()),
  draft = ref({}),
  rows = ref([]),
  preview = ref(""),
  manual = ref(false);
const inviteId = ref(""),
  inviteExpiry = ref(""),
  draftIndex = ref(-1),
  newNick = ref(""),
  successor = ref(""),
  closure = ref(null);
const team = ref(null),
  id = ref(""),
  invite = ref(""),
  incoming = ref(null),
  filter = ref("全部"),
  focus = ref(null),
  portion = ref(null),
  qty = ref(1),
  item = ref({}),
  advice = ref([]),
  failed = ref(false),
  votes = ref([]),
  profile = ref({}),
  partner = ref("");
const staged = ref(""),
  onlyMe = ref(false),
  vote = ref(null),
  suggestion = ref(null),
  substitute = ref(""),
  expanded = ref(true),
  gaps = ref(false),
  collapsed = ref({}),
  tableArea = ref(),
  inviteError = ref("");
const planning = computed(() => page.value === "确认我的物品");
watch(page, () => window.scrollTo(0, 0), { flush: "post" });
const inviting = computed(() => ["邀请同行", "接受邀请"].includes(page.value));
const duration = computed(
  () =>
    1 +
    (Date.parse(trip.value.end_date) - Date.parse(trip.value.start_date)) /
      86400000,
);
const longDate = (d) =>
  new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "short",
    timeZone: "UTC",
  }).format(new Date(d));
const memberName = (id) =>
  members.value.find((m) => m.member_id === id)?.display_name || "同行人";
const claimDetails = (i) =>
  i.portions
    .filter((p) => p.kind === "claim")
    .map((p) => memberName(p.member_id) + "已认领 " + p.qty + " " + i.unit)
    .join("，");
const pendingLast = computed(() =>
  visible.value.flatMap((i) =>
    mine(i)
      .filter((p) => p.state === "last")
      .map((p) => ({ ...p, name: i.name })),
  ),
);
const available = computed(() =>
  team.value.items.filter((i) =>
    i.portions.some(
      (p) => p.qty && (p.kind === "claim" || p.member_id === me.value),
    ),
  ),
);
const highlightMember = ref("");
const memberColumns = computed(() => {
  const items = team.value.items.filter(i => i.audience === "all");
  const query = search.value.trim().toLowerCase();
  return members.value.map(m => {
    const entries = items.flatMap(i => mine(i,m.member_id)
      .filter(p => p.selection_state === "selected" && p.state && p.state !== "declined")
      .map(p => ({i,p,done: ["packed","carried"].includes(p.state)})));
    const done = entries.filter(e => e.done).length;
    return {m, done, total:entries.length, rows:entries.filter(e =>
      e.i.name.toLowerCase().includes(query)).sort((a,b) => Number(a.done)-Number(b.done))};
  });
});
async function viewMember(id) {
  switchTab("分栏");
  highlightMember.value = id;
  await nextTick();
  const column = document.getElementById("member-" + id);
  column?.scrollIntoView({block:"nearest",inline:"nearest"});
  column?.focus({preventScroll:true});
}
function switchTab(f) {
  highlightMember.value = "";
  filter.value = f;
  search.value = "";
  collapsed.value = {};
  gaps.value = false;
  tableArea.value?.scrollTo(0, 0);
}
async function locate(key) {
  switchTab("全部");
  await nextTick();
  const row = document.getElementById("row-" + key);
  row?.scrollIntoView({ block: "center", inline: "nearest" });
  row?.animate([{ background: "#ffe597" }, { background: "transparent" }], {
    duration: 1600,
  });
}
function showGaps() {
  switchTab("全部");
  gaps.value = true;
}
function suggestionReason(s) {
  return s.kind === "duplicate"
    ? s.reason.replace(/（r[0-9]+）/g, "")
    : s.reason;
}
function review(s) {
  suggestion.value = s;
  item.value = { name: s.name, unit: s.unit || "件", scope: "personal" };
  qty.value = s.quantity || 1;
  onlyMe.value = false;
  substitute.value = "";
  sheet.value =
    s.kind === "duplicate" || s.action === "review"
      ? "核对物品"
      : (s.kind === "quantity" ? "补认领" : "加入") + s.name;
}
function reviewVote(v) {
  vote.value = {
    ...v,
    sources: [...v.sources].sort(
      (a, b) =>
        Number(b.member_id === me.value) - Number(a.member_id === me.value),
    ),
  };
  qty.value = 0;
  sheet.value = "要共用一" + v.unit + "吗？";
}
const remaining = computed(
  () =>
    vote.value.target_qty -
    vote.value.votes.reduce((n, v) => n + v.claim_qty, 0),
);
async function cast(choice) {
  await write("/share-proposals/" + vote.value.proposal_id + "/votes", {
    choice,
    claim_qty: choice === "accept" ? qty.value : 0,
  });
}
async function storeState() {
  const pid = portion.value.portion_id;

  await change({ op: "set_state", portion_id: pid, state: staged.value });
}
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const token = new URLSearchParams(location.hash.slice(1)).get("invite");
const root = () => "trips/" + id.value;
const trip = computed(() => team.value?.trip || incoming.value || form.value);
const progress = computed(() => team.value.progress);
const weatherClock = ref(Date.now());
const sameLocation = (a, b) =>
  ["city", "start_date", "end_date"].every((k) => a?.[k] === b?.[k]);
const forecastMatches = computed(
  () =>
    sameLocation(form.value, draft.value.trip) &&
    (!draft.value.weather_expires_at ||
      Date.parse(draft.value.weather_expires_at) > weatherClock.value),
);
const forecastDetails = computed(() =>
  forecastMatches.value && draft.value.weather?.status === "forecast"
    ? draft.value.weather.detail.split("；")
    : [],
);
const boardWeather = ref(null);
const weatherKey = () => "outlook:" + id.value;
function useOutlook(outlook, expires) {
  boardWeather.value =
    outlook?.status === "forecast"
      ? {
          ...outlook,
          location: {
            city: trip.value.city,
            start_date: trip.value.start_date,
            end_date: trip.value.end_date,
          },
          id: id.value,
          expires: expires ? Date.parse(expires) : Date.now() + 300000,
        }
      : null;
  try {
    if (boardWeather.value)
      sessionStorage.setItem(weatherKey(), JSON.stringify(boardWeather.value));
    else sessionStorage.removeItem(weatherKey());
  } catch {
    /* Storage may be unavailable in a private tab. */
  }
}
const activeOutlook = computed(() => {
  const w = boardWeather.value;
  return w &&
    w.id === id.value &&
    w.expires > weatherClock.value &&
    sameLocation(w.location, trip.value)
    ? w
    : null;
});
const currentWeather = computed(() => {
  const d = draft.value;
  const same = ["city", "start_date", "end_date"].every(
    (k) => d.trip?.[k] === form.value[k],
  );
  if (!same || !weather.value) return "补齐或修改行程后再核对天气。";
  if (liveAI.value && d.weather?.status === "unavailable") {
    const today = new Intl.DateTimeFormat("sv-SE", {
      timeZone: timezone,
    }).format(weatherClock.value);
    if (
      form.value.start_date < today ||
      Date.parse(form.value.end_date) - Date.parse(today) > 15 * 86400000
    )
      return "出行日期超出天气预报范围。可先列清单，临近出发再检查。";
  }
  if (
    d.weather_expires_at &&
    Date.parse(d.weather_expires_at) <= weatherClock.value
  )
    return "天气信息已过期，将在保存时重新获取。";
  return (
    weather.value +
    (d.weather?.status === "forecast" ? " · " + d.weather.source : "")
  );
});
const title = computed(() => {
  const t = trip.value,
    days = (Date.parse(t.end_date) - Date.parse(t.start_date)) / 86400000 + 1;
  return (
    (t.city || "我的") +
    (days > 0
      ? (["", "一", "两", "三", "四", "五", "六", "七", "八", "九", "十"][
          days
        ] || days) + "日游"
      : "旅行")
  );
});
const dates = (t) =>
  [t.start_date, t.end_date]
    .map((d) => d?.slice(5, 10).replace("-", "."))
    .join(" – ");
const activityIcons = {
  徒步登山: Mountain,
  泡温泉: Waves,
  商务出行: Briefcase,
  亲子游: Baby,
};
const groups = { shared: "共用物品", personal: "个人物品" };
const states = {
  planned: "待装包",
  last: "出门前收",
  packed: "已装包",
  carried: "已随身",
  declined: "不需要",
  pending: "未确认",
};
const icons = new Set(
  "身份证 薄外套 充电器 饮用水 洗发水 洗发露 雨伞 泳衣".split(" "),
);
const me = computed(() => team.value?.me.member_id);
const members = computed(() => [
  team.value.me,
  ...team.value.members.filter((m) => m.member_id !== me.value),
]);
const mine = (i, m = me.value) => i.portions.filter((p) => p.member_id === m);
const visible = computed(() =>
  team.value.items
    .filter((i) =>
      i.name
        .toLocaleLowerCase()
        .includes(search.value.trim().toLocaleLowerCase()),
    )
    .filter(
      (i) =>
        filter.value === "全部" ||
        (filter.value === "待认领"
          ? i.gap_qty > 0
          : mine(i).some((p) =>
              filter.value === "出门前收"
                ? p.state === "last"
                : p.selection_state === "selected" && p.state !== "declined",
            )),
    ),
);
let timer, interval;
function info(s) {
  notice.value = s;
  clearTimeout(timer);
  timer = setTimeout(() => (notice.value = ""), 4200);
}
async function run(fn) {
  if (busy.value) return;
  busy.value = true;
  notice.value = "";
  try {
    await fn();
  } catch (e) {
    if (e.code === "NETWORK" && team.value) syncingFailed.value = true;
    if (e.code === "REVISION_CONFLICT" && team.value) {
      sheet.value = "";
      await refresh().catch(() => {});
    }
    if (e.code === "PROPOSAL_STALE" && team.value) {
      sheet.value = "";
      await refresh().catch(() => {});
    }
    if (e.code === "STALE_SUGGESTION") {
      sheet.value = "";
      advice.value = advice.value.filter((x) => x !== suggestion.value);
      await refresh().catch(() => {});
    }
    info(e.message);
  } finally {
    working.value = "";
    busy.value = false;
  }
}
async function home() {
  page.value = "首页";
  team.value = null;
  incoming.value = null;
  sheet.value = "";
  id.value = "";
  gaps.value = false;
  collapsed.value = {};
  votes.value = [];
  inviteError.value = "";
  advice.value = [];
  failed.value = false;
  form.value = blank();
  draft.value = {};
  weather.value = "";
  rows.value = [];
  preview.value = "";
  extra.value = "";
  text.value = "";
  filter.value = "全部";
  history.replaceState(null, "", location.pathname);
  question.value = clarification.value = search.value = "";
  showSearch.value = syncingFailed.value = false;
  historyList.value = [];
  invite.value = "";
  cursor.value = null;
  try {
    await loadHistory();
  } catch (e) {
    if (e.code !== "SESSION_EXPIRED") throw e;
    await loadHistory();
    info("原游客身份已过期，已开启新的游客会话。");
  }
}
async function loadHistory() {
  historyFailed.value = false;
  try {
    const next = cursor.value
      ? "&cursor=" + encodeURIComponent(cursor.value)
      : "";
    const data = await api("trips?limit=50" + next);
    historyList.value.push(
      ...data.items.filter(
        (t) => !historyList.value.some((h) => h.trip_id === t.trip_id),
      ),
    );
    cursor.value = data.next_cursor;
  } catch (err) {
    historyFailed.value = true;
    throw err;
  }
}
async function refresh(withVotes = true) {
  let data;
  try {
    data = await api(root() + "/checklist");
    syncingFailed.value = false;
  } catch (e) {
    syncingFailed.value = true;
    throw e;
  }
  team.value = data;
  advice.value = advice.value.filter((s) =>
    s.item_ids.every((key) => data.items.some((i) => i.item_id === key)),
  );
  if (!withVotes) return;
  if (data.trip.mode === "group")
    votes.value = (await api(root() + "/share-proposals")).proposals.filter(
      (p) => p.can_vote,
    );
  else votes.value = [];
}
async function open(key, next = "共享清单") {
  id.value = key;
  await refresh();
  try {
    const w = JSON.parse(sessionStorage.getItem(weatherKey()) || "null");
    boardWeather.value =
      w?.expires > Date.now() && typeof w.detail === "string" ? w : null;
    if (!boardWeather.value) sessionStorage.removeItem(weatherKey());
  } catch {
    boardWeather.value = null;
  }
  incoming.value = null;
  sheet.value = "";
  page.value = next;
}
async function showHistory() {
  await home();
  await nextTick();
  const recent = document.querySelector(".recentTrips");
  if (recent) recent.scrollIntoView({ block: "start" });
  else info("还没有已创建的行程");
}
function back() {
  if (sheet.value) sheet.value = "";
  else if (page.value === "清单草稿") page.value = "确认行程";
  else if (team.value) {
    if (page.value === "共享清单") run(home);
    else page.value = "共享清单";
  } else if (page.value === "确认行程") page.value = "首页";
  else run(home);
}
function valid() {
  const f = form.value;
  if (!f.city) {
    info("请先填写目的地");
    return false;
  }
  if (!f.start_date || !f.end_date || f.end_date < f.start_date) {
    info("请填写目的地和有效的出发、返程日期");
    return false;
  }
  return true;
}
function showDraft(d) {
  weather.value = d.weather_note;
  draft.value = d;
  form.value = Object.fromEntries(
    Object.entries(blank()).map(([k, v]) => [
      k,
      structuredClone(d.trip[k] ?? v),
    ]),
  );
  question.value = d.question || (!form.value.city ? "这次旅行去哪里？" : "");
  page.value = "确认行程";
}
async function parse() {
  if (!text.value) return info("先说说你的旅行安排");
  if (manualOnly.value) return info("当前未启用智能整理，请手动填写");
  working.value = liveAI.value ? "AI 正在整理行程并查询天气" : "正在整理行程";
  try {
    const d = await result(await api("drafts", { text: text.value, timezone }));
    extra.value = clarification.value = "";
    rows.value = [];
    preview.value = "";
    showDraft(d);
  } catch (e) {
    if (e.draft_id && Number.isInteger(e.revision))
      draft.value = { draft_id: e.draft_id, revision: e.revision };
    throw e;
  }
}
async function updateOutlook() {
  if (!valid()) return;
  working.value = "正在查询目的地天气";
  const updated = await saveDraft(true);
  draft.value = updated;
  weather.value = updated.weather_note;
  weatherClock.value = Date.now();
}
async function saveDraft(force = false) {
  const current = draft.value;
  if (!current.draft_id) return api("drafts", { timezone, trip: form.value });
  const unchanged = Object.keys(form.value).every(
    (k) => JSON.stringify(current.trip?.[k]) === JSON.stringify(form.value[k]),
  );
  if (
    !force &&
    unchanged &&
    !clarification.value &&
    (!current.weather_expires_at ||
      Date.parse(current.weather_expires_at) > Date.now())
  )
    return JSON.parse(JSON.stringify(current));
  return api(
    "drafts/" + current.draft_id,
    {
      expected_revision: current.revision,
      trip: form.value,
      timezone,
      ...(clarification.value ? { clarification: clarification.value } : {}),
    },
    "PATCH",
  );
}
async function confirmTrip() {
  if (!valid()) return;
  if (liveAI.value) working.value = "正在查询目的地天气";
  showDraft(await saveDraft());
}
function skipQuestion() {
  clarification.value = "skipped";
  question.value = "";
  extra.value = "";
}
function edit() {
  form.value = Object.fromEntries(
    Object.keys(blank()).map((k) => [
      k,
      Array.isArray(trip.value[k])
        ? [...trip.value[k]]
        : (trip.value[k] ?? blank()[k]),
    ]),
  );
  extra.value = "";
  sheet.value = "修改行程";
}
function toggle(a) {
  let f = form.value;
  f.activities = f.activities.includes(a)
    ? f.activities.filter((x) => x !== a)
    : [...f.activities, a];
}
const base = () => ({
  mode: form.value.planned_people === 1 ? "solo" : "group",
  draft_id: draft.value.draft_id,
  expected_revision: draft.value.revision,
});
async function prepare(generate) {
  if (!valid()) return;
  if (extra.value && !form.value.activities.includes(extra.value))
    toggle(extra.value);
  extra.value = "";
  if (team.value) {
    await write(
      "",
      team.value.can_manage
        ? {
            ...form.value,
            mode: form.value.planned_people > 1 ? "group" : trip.value.mode,
          }
        : { activities: form.value.activities },
      "PATCH",
    );
    page.value = "共享清单";
    advice.value = [];
    info("行程已更新，原清单和分工已保留");
    return;
  }
  if (form.value.planned_people === 1)
    rows.value.forEach((i) => (i.scope = "personal"));
  if (draft.value.clarification === "asked" && !clarification.value)
    clarification.value = form.value.activities.length ? "answered" : "skipped";
  if (liveAI.value)
    working.value = generate ? "AI 正在根据行程和天气生成清单" : "正在保存行程";
  generationIssue.value = "";
  draft.value = await saveDraft();
  clarification.value = "";
  question.value = "";
  optionalOpen.value = false;
  weather.value = draft.value.weather_note;
  rows.value = rows.value.filter((i) => !i.candidate_id);
  preview.value = "";
  manual.value = false;
  if (generate) {
    try {
      const d = await result(await api("trips", { ...base(), generate: true }));
      if (d.generation_error || !d.preview_id || !d.items?.length)
        throw Error();
      if (d.weather?.status === "forecast") {
        draft.value.weather = d.weather;
        draft.value.weather_expires_at = d.expires_at;
        weather.value = d.weather.detail;
      }
      preview.value = d.preview_id;
      rows.value.push(...d.items);
    } catch (e) {
      if (e.code === "SESSION_EXPIRED" || e.code === "REVISION_CONFLICT")
        throw e;
      generationIssue.value = e.code ? e.message : "暂时无法生成";
      manual.value = true;
    }
  }
  page.value = "清单草稿";
}
async function create() {
  const selected = rows.value.filter((i) => i.selected);
  if (!selected.length) return info("请至少选择一件物品");
  if (selected.length > 100) return info("一次最多确认 100 件物品");
  const additions = selected
    .filter((i) => !i.candidate_id)
    .map(({ name, unit, quantity, scope, only_me }) => ({
      only_me,
      name,
      unit,
      quantity,
      scope,
    }));
  const selections = selected
    .filter((i) => i.candidate_id)
    .map(({ candidate_id, quantity }) => ({ candidate_id, quantity }));
  const d = await api("trips", {
    ...base(),
    display_name: nick.value || undefined,
    additions,
    ...(preview.value ? { preview_id: preview.value, selections } : {}),
  });
  identityStore.nick = nick.value;
  await open(d.trip_id, base().mode === "group" ? "邀请同行" : "共享清单");
  if (sameLocation(draft.value.trip, trip.value))
    useOutlook(draft.value.weather, draft.value.weather_expires_at);
  invite.value = "";
}
async function write(path, data, method) {
  const d = await api(
    root() + path,
    { expected_revision: trip.value.revision, ...data },
    method,
  );
  sheet.value = "";
  await refresh(path.startsWith("/share-proposals"));
  return d;
}
const change = (...operations) => write("/changes", { operations });
async function loadDiff(pid) {
  diff.value = await api(root() + "/generation-previews/" + pid);
  additions.value = diff.value.additions
    .filter((i) => i.priority !== "optional")
    .map((i) => i.candidate_id);
  sheet.value = "补充清单";
}
async function suggestAdditions() {
  working.value = liveAI.value ? "AI 正在对比现有物品" : "正在对比清单";
  const d = await result(
    await api(root() + "/generate", {
      preview_only: true,
      expected_revision: trip.value.revision,
    }),
  );
  await loadDiff(d.preview_id);
}
async function applyAdditions() {
  const { preview_id, compared_revision } = diff.value;
  try {
    await api(root() + "/generation-previews/" + preview_id + "/apply", {
      expected_revision: compared_revision,
      candidate_ids: additions.value,
    });
  } catch (e) {
    if (e.code !== "PREVIEW_CONFLICT") throw e;
    await loadDiff(preview_id);
    return info("清单已更新，请重新勾选");
  }
  sheet.value = "";
  advice.value = [];
  switchTab("全部");
  await refresh();
  info("已补充所选物品，请确认各自的携带计划");
}
function manageTrip() {
  newNick.value = team.value.me.display_name;
  successor.value = "";
  sheet.value = "行程管理";
}
async function renameMe() {
  if (!newNick.value) return info("请填写昵称");
  await write("/members/me", { display_name: newNick.value }, "PATCH");
  identityStore.nick = nick.value = newNick.value;
  info("旅行昵称已更新");
}
async function transfer() {
  await write("/owner-transfer", { target_member_id: successor.value });
  invite.value = inviteId.value = "";
  info("已转让管理权限");
}
async function askClosure() {
  const version = trip.value.revision;
  closure.value = {
    ...(await api(root() + "/closure-intents", { expected_revision: version })),
    version,
  };
  sheet.value = "确认解散行程";
}
async function exitTrip() {
  if (team.value.can_manage) {
    await api(root() + "/dissolve", {
      expected_revision: closure.value.version,
      confirmation_token: closure.value.confirmation_token,
      confirm: true,
    });
    closure.value = null;
  } else
    await api(root() + "/leave", { expected_revision: trip.value.revision });
  await home();
}
async function revokeInvite() {
  await api(
    root() + "/invites/" + inviteId.value,
    null,
    "DELETE",
    trip.value.revision,
  );
  invite.value = inviteId.value = inviteExpiry.value = "";
  await refresh();
  info("邀请链接已失效");
}
async function copyInvite() {
  try {
    await navigator.clipboard.writeText(invite.value);
    info("邀请链接已复制，可发给同行人");
  } catch {
    const field = document.querySelector(".postcard input[readonly]");
    if (field) {
      field.select();
      try {
        if (document.execCommand("copy"))
          return info("邀请链接已复制，可发给同行人");
      } catch {
        /* Long press to copy from the field on unsupported browsers. */
      }
    }
    info("请点链接框选中后复制");
  }
}
async function share() {
  if (Capacitor.isNativePlatform() && !import.meta.env.VITE_INVITE_URL)
    return info("请配置邀请页地址");
  if (!invite.value || Date.parse(inviteExpiry.value) <= Date.now()) {
    const d = await write("/invites", {});
    inviteId.value = d.invite_id;
    inviteExpiry.value = d.expires_at;
    invite.value =
      (sharedURL.value ||
        import.meta.env.VITE_INVITE_URL ||
        location.origin + location.pathname) +
      "#invite=" +
      encodeURIComponent(d.token);
  }
  if (navigator.share)
    void navigator
      .share({ title: title.value, url: invite.value })
      .catch((e) => {
        if (e.name !== "AbortError") info("请复制邀请链接后分享");
      });
  else await copyInvite();
}
async function join() {
  const d = await api("invites/join", {
    token,
    confirm: true,
    display_name: nick.value || undefined,
  });
  identityStore.nick = nick.value;
  history.replaceState(null, "", location.pathname);
  const already = incoming.value.already_joined;
  await open(d.trip_id);
  rows.value = team.value.items
    .filter((i) => mine(i).some((p) => p.state === "pending"))
    .map((i) => ({ ...i, quantity: i.target_qty, selected: true }));
  if (!already && team.value.items.length) page.value = "确认我的物品";
}
async function confirmMine() {
  if (rows.value.length)
    await change(
      ...rows.value.map((i) =>
        i.selected
          ? { op: "confirm", item_id: i.item_id, qty: i.quantity }
          : { op: "decline", item_id: i.item_id },
      ),
    );
  page.value = "共享清单";
}
function editDraftRow(i) {
  draftIndex.value = rows.value.indexOf(i);
  item.value = { ...i, only_me: i.only_me ?? false };
  sheet.value = "编辑草稿物品";
}
function editRow(i) {
  focus.value = i;
  item.value = { name: i.name, unit: i.unit, quantity: i.target_qty };
  sheet.value = "物品设置";
}
const canRename = computed(() =>
  focus.value?.portions.every((p) => p.member_id === me.value && !p.qty),
);
const canRemove = computed(() =>
  focus.value?.portions.every(
    (p) =>
      p.member_id === me.value ||
      p.selection_state !== "selected" ||
      p.state === "declined",
  ),
);
const canPrivatize = computed(() => {
  const i = focus.value;
  return i?.scope === "personal" && mine(i).length > 0 &&
    (i.audience === "all" || i.portions.length > 1);
});
const canRestorePersonal = computed(() => {
  const i = focus.value;
  return i?.scope === "personal" && i.audience === "specific" &&
    i.portions.length === 1 && mine(i).length === 1;
});
async function restorePersonal() {
  await change({ op: "make_personal", item_id: focus.value.item_id });
  advice.value = [];
  info("已恢复为普通个人物品");
}
async function makePrivate() {
  await change({ op: "make_private", item_id: focus.value.item_id });
  advice.value = [];
  info("已转为私密，仅你可见");
}
async function saveRow() {
  const { name, unit, quantity } = item.value;
  if (!name || !unit) return info("请填写名称和单位");
  const changes = { target_qty: quantity };
  if (canRename.value) Object.assign(changes, { name, unit });
  await change({ op: "edit_item", item_id: focus.value.item_id, ...changes });
  advice.value = [];
}
async function removeRow() {
  await change({ op: "remove_item", item_id: focus.value.item_id });
  info("物品已删除");
}
function add() {
  draftIndex.value = -1;
  item.value = {
    name: "",
    only_me: planning.value,
    unit: "个",
    quantity: 1,
    scope: "personal",
    selected: true,
  };
  sheet.value = "添加物品";
}
async function save() {
  const { name, unit, quantity, scope } = item.value;
  if (!name || !unit) return info("请输入物品名称与单位");
  if (team.value) {
    const previous = new Set(team.value.items.map((i) => i.item_id));
    const privateItem = scope === "personal" && item.value.only_me;
    await change({
      op: "add_item",
      name,
      unit,
      scope,
      target_qty: quantity,
      ...(privateItem ? { audience_member_ids: [me.value] } : {}),
    });
    if (planning.value) {
      const existing = new Set(rows.value.map((i) => i.item_id));
      for (const i of team.value.items)
        if (
          !existing.has(i.item_id) &&
          mine(i).some((p) => p.state === "pending")
        )
          rows.value.push({ ...i, quantity: i.target_qty, selected: true });
    } else {
      switchTab("全部");
      const added = team.value.items.find(
        (i) => !previous.has(i.item_id) && i.name === name && i.scope === scope,
      );
      if (added) await locate(added.item_id);
    }
  } else {
    const entry = {
      name,
      unit,
      scope,
      quantity,
      selected: true,
      only_me: scope === "personal" && item.value.only_me,
    };
    if (draftIndex.value < 0) rows.value.push(entry);
    else {
      const old = rows.value[draftIndex.value];
      if (
        old.candidate_id &&
        old.name === name &&
        old.scope === scope &&
        old.unit === unit &&
        !entry.only_me
      )
        Object.assign(old, { selected: true, quantity });
      else rows.value.splice(draftIndex.value, 1, entry);
    }
  }
  sheet.value = "";
}
function select(i, p) {
  focus.value = i;
  staged.value = p?.state;
  portion.value = p;
  qty.value = p?.qty || (i.scope === "shared" ? 1 : i.target_qty);
  sheet.value = "detail";
}
const act = (op) =>
  change(
    ...(portion.value?.selection_state === "unselected"
      ? [
          {
            op: "select_optional",
            item_id: focus.value.item_id,
            selected: true,
          },
        ]
      : []),
    {
      op,
      item_id: focus.value.item_id,
      ...(op === "decline" ? {} : { qty: qty.value }),
    },
  );
const update = (op, fields = {}) =>
  change({ op, portion_id: portion.value.portion_id, ...fields });
async function check() {
  working.value = liveAI.value
    ? "AI 正在检查遗漏、重复和数量缺口"
    : "正在检查清单";
  checkIssue.value = "";
  failed.value = false;
  expanded.value = true;
  switchTab("全部");
  try {
    const d = await result(
      await api(root() + "/checks", { expected_revision: trip.value.revision }),
    );
    const report = await api(root() + "/checks/" + d.run_id);
    if (report.meta?.weather)
      useOutlook(report.meta.weather, report.meta.weather_expires_at);
    if (report.validated_revision !== trip.value.revision) await refresh();
    advice.value = [...report.suggestions, ...report.pending_suggestions]
      .filter((s) => s.valid)
      .map((s) => ({ ...s, is_new: s.is_new && !d.reused }));
    gaps.value = !!team.value.quantity_gaps.length;
    if (!advice.value.length && !gaps.value) info("暂时没有新的建议");
  } catch (e) {
    if (e.code === "REVISION_CONFLICT") throw e;
    checkIssue.value = e.code ? e.message : "";
    failed.value = true;
  }
}
async function decide(s, action) {
  const fields = {};
  if (action === "substitute") fields.substitute_item_id = substitute.value;
  if (action === "accept") {
    if (
      onlyMe.value &&
      s.kind !== "quantity" &&
      item.value.scope === "personal"
    )
      fields.audience_member_ids = [me.value];
    const edited =
      s.kind !== "quantity" &&
      (item.value.name !== s.name ||
        item.value.unit !== (s.unit || "件") ||
        item.value.scope !== "personal");
    if (edited && (!item.value.name || !item.value.unit))
      return info("请填写名称和单位");
    if (qty.value !== (s.quantity || 1) || edited) {
      action = "modify";
      fields.changes = {
        target_qty: qty.value,
        ...fields,
        ...(edited ? { ...item.value } : {}),
      };
      delete fields.audience_member_ids;
    }
  }
  await write("/suggestions/" + s.suggestion_id + "/decisions", {
    action,
    ...fields,
  });
  advice.value = advice.value.filter((x) => x !== s);
}
const peers = computed(() =>
  team.value.items.flatMap((i) =>
    i.portions
      .filter(
        (p) =>
          p.member_id !== me.value &&
          p.profile &&
          p.state === "planned" &&
          p.sharing_preference === "willing",
      )
      .map((p) => ({
        id: p.portion_id,
        label:
          i.name +
          " · " +
          members.value.find((m) => m.member_id === p.member_id)?.display_name +
          " · " +
          [p.profile.use, p.profile.spec, p.profile.usage_group].join("/"),
      })),
  ),
);
function sharing() {
  profile.value = {
    use: "",
    spec: "",
    usage_group: "",
    ...portion.value.profile,
  };
  partner.value = "";
  sheet.value = "转为共用";
}
async function propose() {
  const { use, spec, usage_group } = profile.value;
  if (!use || !spec || !usage_group) return info("请填写完整共用信息");
  await update("set_profile", {
    use,
    spec,
    usage_group,
    sharing_preference: "willing",
  });
  if (partner.value)
    await write("/share-proposals", {
      source_portion_ids: [portion.value.portion_id, partner.value],
      proposed_name: focus.value.name,
      unit: focus.value.unit,
      target_qty: qty.value,
    });
  else info("已保存意愿，双方填写后可发起提案");
}
function sync() {
  if (
    !busy.value &&
    !sheet.value &&
    page.value === "共享清单" &&
    !document.hidden
  )
    run(refresh);
}
// Pasting an invitation into an already open app only changes the fragment.
function onInviteChange() {
  const next = new URLSearchParams(location.hash.slice(1)).get("invite");
  if (next || page.value === "接受邀请") location.reload();
}
onMounted(() => {
  if (dev && locationIsLocal && location.port === "5190") {
    fetch("/__packing_url", { cache: "no-store" })
      .then((r) => (r.ok ? r.text() : ""))
      .then((address) => {
        if (/^http:\/\/[\d.]+:5190\/demo\/[\w-]{22}\/$/.test(address))
          sharedURL.value = address;
      })
      .catch(() => {});
  }
  window.addEventListener("hashchange", onInviteChange);
  run(async () => {
    if (token) {
      page.value = "接受邀请";
      try {
        try {
          incoming.value = await api("invites/preview", { token });
        } catch (error) {
          if (error.code !== "SESSION_EXPIRED") throw error;
          incoming.value = await api("invites/preview", { token });
        }
      } catch (e) {
        inviteError.value = e.message;
      }
    } else await home();
  });
  interval = setInterval(() => {
    weatherClock.value = Date.now();
    sync();
  }, 10000);
  document.addEventListener("visibilitychange", sync);
  window.addEventListener("focus", sync);
});
onUnmounted(() => {
  clearInterval(interval);
  window.removeEventListener("hashchange", onInviteChange);
  document.removeEventListener("visibilitychange", sync);
  window.removeEventListener("focus", sync);
});
</script>
<template>
  <main
    :class="{
      board: page === '共享清单',
      homePage: page === '首页',
      tripPage: page === '确认行程',
      draftPage: planning || page === '清单草稿',
      invitePage: inviting,
    }"
    :inert="busy"
  >
    <div v-if="page !== '首页'" class="deskBrand">
      <button @click="run(home)" aria-label="回到首页">
        <Luggage />赫安行囊
      </button>
      <button class="link" @click="run(showHistory)">
        我的行程<ArrowUpRight />
      </button>
    </div>
    <template v-if="page === '首页'">
      <div class="homeHero">
        <img
          class="cover"
          src="/01.svg"
          alt="赫安行囊 · 下一站，去哪儿？告诉我行程，打包更轻"
        />
        <div v-if="!manualOnly" class="examples">
          <h3><Lightbulb />试试这样说</h3>
          <button
            v-for="example in [
              '周五和小王去杭州两天',
              '明天去成都出差三天，要参加会议',
              '下周六两个人去三亚玩四天，想浮潜',
            ]"
            @click="text = example"
          >
            {{ example }} <ArrowUpRight />
          </button>
        </div>
      </div>
      <section class="smartEntry">
        <h3>
          <NotebookPen />一句话生成清单<small class="mode" v-if="localRules"
            >本地规则演示</small
          >
        </h3>
        <p v-if="manualOnly" class="helper">
          未启用 AI 服务，请在下方手动填写行程。
        </p>
        <template v-else>
          <div class="sentence">
            <input
              maxlength="2000"
              v-model.trim="text"
              placeholder="周五和小王去杭州两天"
              @keyup.enter="run(parse)"
            /><button v-if="text" aria-label="清空" @click="text = ''">
              <X />
            </button>
          </div>
          <button class="primary" @click="run(parse)">
            <Sparkles />{{ liveAI ? "AI 整理行囊" : "整理行程" }}
          </button>
        </template>
      </section>
      <div class="divider">也可以手动填写</div>
    </template>
    <nav v-else>
      <button aria-label="返回" @click="back"><ChevronLeft /></button
      >{{
        planning
          ? "我的携带计划"
          : page === "接受邀请"
            ? "行程邀请"
            : page === "邀请同行"
              ? "邀请同行人"
              : page
      }}<button
        v-if="page === '共享清单'"
        aria-label="刷新"
        @click="run(refresh)"
      >
        <RefreshCw /></button
      ><span v-else />
    </nav>
    <div v-if="planning" class="planTitle">
      <img class="avatar" src="/小王.svg" />
      <h2>{{ team.me.display_name }}，你打算带哪些？</h2>
      <small>勾选你要带的，收好后再确认装包。</small>
    </div>
    <header
      v-else-if="page !== '首页' && !inviting"
      :class="{
        draftTop: page === '清单草稿',
        complete: team?.progress.team_complete,
      }"
    >
      <button class="invite editDraft" v-if="page === '清单草稿'" @click="back">
        改行程
      </button>
      <button
        :class="{ plain: !team }"
        class="title"
        @click="page === '共享清单' && edit()"
      >
        {{ title }}<ChevronDown v-if="team" />
      </button>
      <div>
        <template v-if="page === '确认行程' && duration > 0"
          >{{ trip.start_date.slice(0, 4) }} 年
          {{ Number(trip.start_date.slice(5, 7)) }} 月 · {{ duration }} 天
          {{ duration - 1 }} 晚</template
        ><template v-else>{{ dates(trip) }}</template>
        <button
          v-if="page === '共享清单'"
          aria-label="行程管理"
          class="invite manage"
          @click="manageTrip"
        >
          <MoreHorizontal />
        </button>
        <button
          v-if="page === '共享清单' && trip.mode === 'group' && team.can_manage"
          class="invite"
          @click="page = '邀请同行'"
        >
          <UserRoundPlus />邀请</button
        ><small v-else-if="page !== '确认行程'">
          · {{ trip.planned_people }} 人同行</small
        >
      </div>
    </header>
    <template v-if="['首页', '确认行程'].includes(page)">
      <section class="tripFields">
        <h3 class="deskHeading">
          <MapPin />{{ page === "首页" ? "手动填写" : "行程信息" }}
        </h3>
        <p
          v-if="page === '确认行程' && !draft.trip?.city && !form.city"
          class="helper"
          role="status"
        >
          {{ question || "这次旅行去哪里？" }}
        </p>
        <label
          ><MapPin />目的地<input
            maxlength="60"
            placeholder="选择城市"
            v-model.trim="form.city"
        /></label>
        <label
          ><CalendarDays />日期<span
            class="dates"
            :class="{ empty: !form.start_date && !form.end_date }"
            ><input
              aria-label="出发日期"
              type="date"
              v-model="form.start_date"
              @change="
                form.end_date < form.start_date &&
                (form.end_date = form.start_date)
              " />–<input
              aria-label="返程日期"
              type="date"
              v-model="form.end_date"
              :min="form.start_date" /></span
        ></label>
        <label
          ><UsersRound />人数<Step
            v-model="form.planned_people"
            unit="人"
            :max="1000"
        /></label>
        <button v-if="page === '首页'" class="light" @click="run(confirmTrip)">
          下一步
        </button>
      </section>
      <template v-if="page === '首页'">
        <p class="privacy">
          <LockKeyhole />清单仅你和加入的同行人可见
          <button
            v-if="sharedURL"
            class="scanApp"
            @click="showQR(sharedURL, '手机打开赫安行囊')"
          >
            <QrCode />手机扫码打开
          </button>
        </p>
        <button v-if="historyFailed" class="link" @click="run(loadHistory)">
          行程未能加载，点击重试
        </button>
        <section v-if="historyList.length" class="recentTrips">
          <h3>我的行程</h3>
          <button
            class="row"
            v-for="t in historyList"
            @click="run(() => open(t.trip_id))"
          >
            {{ t.city }} · {{ t.mode === "solo" ? "独自出行" : "同行"
            }}<small
              >已收好 {{ t.progress.personal_packed }} /
              {{ t.progress.personal_total }}　〉</small
            >
          </button>
          <button
            v-if="cursor && !historyFailed"
            class="link"
            @click="run(loadHistory)"
          >
            加载更多
          </button>
        </section>
      </template>
      <template v-else>
        <section class="activityForm">
          <h3>
            <Sparkles />{{
              question && draft.trip?.city
                ? question
                : form.activities.length || clarification === "skipped"
                  ? "活动和特殊需求"
                  : "有特别的安排吗？"
            }}<button
              class="link"
              v-if="!form.activities.length && clarification !== 'skipped'"
              @click="skipQuestion"
            >
              跳过
            </button>
          </h3>
          <small>选填，方便帮你想想还要带些什么。</small>
          <div class="chips">
            <button
              v-for="a in new Set([
                '徒步登山',
                '泡温泉',
                '商务出行',
                '亲子游',
                ...form.activities,
              ])"
              :class="{ on: form.activities.includes(a) }"
              @click="toggle(a)"
            >
              <component v-if="activityIcons[a]" :is="activityIcons[a]" />{{
                a
              }}</button
            ><button
              :class="{ on: !form.activities.length }"
              @click="
                form.activities = [];
                extra = '';
              "
            >
              <Check v-if="!form.activities.length" />暂不确定
            </button>
          </div>
          <button
            v-for="c in form.constraints"
            class="pill"
            @click="form.constraints = form.constraints.filter((x) => x !== c)"
          >
            {{ c }} ×
          </button>
          <input
            maxlength="100"
            v-model.trim="extra"
            placeholder="补充活动或特殊需求"
          />
        </section>
        <template v-if="!team">
          <section class="outlook" v-if="forecastDetails.length">
            <h3>
              <CloudSun />{{ form.city }}天气
              <small>{{ draft.weather.source }}</small>
            </h3>
            <div v-for="line in forecastDetails" class="weatherLine">
              <span>{{
                line.startsWith("当地当前")
                  ? line.slice(0, 10)
                  : line.slice(5, 10).replace("-", "月") + "日"
              }}</span>
              <strong>{{
                line
                  .slice(11)
                  .replace("~", " – ")
                  .replace("降水概率", " · 降水 ")
              }}</strong>
            </div>
          </section>
          <div class="missingWeather" v-else>
            <p><CloudOff />{{ currentWeather }}</p>
            <button
              class="link"
              v-if="liveAI && form.city && form.start_date && form.end_date"
              @click="run(updateOutlook)"
            >
              <RefreshCw />更新天气
            </button>
          </div>
          <footer>
            <button
              v-if="!manualOnly"
              class="primary"
              :disabled="!form.city"
              @click="run(() => prepare(true))"
            >
              <Sparkles />生成清单</button
            ><button
              :class="manualOnly ? 'primary' : 'link'"
              :disabled="!form.city"
              @click="run(() => prepare(false))"
            >
              手动列清单
            </button>
          </footer></template
        >
        <footer v-else>
          <button class="primary" @click="run(() => prepare(false))">
            保存行程
          </button>
        </footer>
      </template>
    </template>
    <template v-else-if="['清单草稿', '确认我的物品'].includes(page)">
      <div class="banner" v-if="manual" role="status">
        {{ generationIssue }}。行程已保留，可手动添加物品。<button
          class="link"
          @click="run(() => prepare(true))"
        >
          重新生成
        </button>
      </div>
      <section v-if="!team" class="nickname">
        <label
          ><UserRound />我的昵称<input placeholder="选填" v-model.trim="nick"
        /></label>
      </section>
      <div class="draftRows">
        <template v-for="scope in ['personal', 'shared']">
          <section v-if="rows.some((i) => i.scope === scope)">
            <h3>
              <component
                :is="scope === 'personal' ? UserRound : UsersRound"
              />{{ groups[scope]
              }}<small>{{
                scope === "shared"
                  ? "全队所需总量"
                  : planning
                    ? "仅确认自己要带的"
                    : "每人建议数量"
              }}</small>
            </h3>
            <button
              class="link"
              v-if="
                !planning &&
                rows.some((i) => i.scope === scope && i.priority === 'optional')
              "
              @click="optionalOpen = !optionalOpen"
            >
              {{ optionalOpen ? "收起按需物品" : "展开按需物品" }}
            </button>
            <div
              class="row"
              v-for="i in rows.filter(
                (i) =>
                  i.scope === scope &&
                  (planning ||
                    optionalOpen ||
                    i.priority !== 'optional' ||
                    i.selected),
              )"
            >
              <input
                type="checkbox"
                :aria-label="i.name"
                v-model="i.selected"
              /><img
                v-if="icons.has(i.name)"
                class="icon"
                :src="'/' + i.name + '.svg'"
                alt=""
              /><Backpack v-else />
              <button
                v-if="!planning"
                class="itemName editName"
                :aria-label="'编辑草稿物品' + i.name"
                @click="editDraftRow(i)"
              >
                {{ i.name }}<small v-if="i.only_me">私密 · 仅你可见</small><small v-if="i.reason">{{ i.reason }}</small>
              </button>
              <div v-else class="itemName">{{ i.name }}</div>
              <Step
                v-if="i.selected"
                v-model="i.quantity"
                :unit="i.unit"
              /><small v-else>{{ planning ? "不需要" : "按需添加" }}</small>
            </div>
          </section></template
        >
        <section
          v-if="planning && team.items.some((i) => i.scope === 'shared')"
        >
          <h3><UsersRound />共用物品<small>在表内也能认领</small></h3>
          <div
            class="row"
            v-for="i in team.items.filter((i) => i.scope === 'shared')"
          >
            <img
              v-if="icons.has(i.name)"
              class="icon"
              :src="'/' + i.name + '.svg'"
            />
            <div>
              {{ i.name
              }}<small class="gap" v-if="i.gap_qty"
                >还差 {{ i.gap_qty }} {{ i.unit }}</small
              >
            </div>
            <button
              class="claim"
              v-if="i.gap_qty && !mine(i).some((p) => p.kind === 'claim')"
              @click="select(i, null)"
            >
              我来带</button
            ><small v-else>{{
              mine(i).some((p) => p.kind === "claim") ? "已认领" : "回清单查看"
            }}</small>
          </div>
        </section>
      </div>
      <div class="summaryPanel">
        <h3><ListChecks />{{ planning ? "我的携带计划" : "清单概览" }}</h3>
        <div
          class="countLine"
          v-for="scope in ['personal', 'shared'].filter((s) =>
            rows.some((i) => i.scope === s),
          )"
        >
          <span>{{ groups[scope] }}</span><strong
            >{{
              rows.filter((i) => i.selected && i.scope === scope).length
            }}
            项已选</strong
          >
        </div>
        <p v-if="!planning && forecastDetails.length">
          <CloudSun />{{ forecastDetails[0] }}
        </p>
      </div>
      <button class="link addDraft" @click="add"><Plus />添加其他物品</button>
      <footer>
        <p v-if="!team && rows.length" class="editHelp">
          点物品名称可修改或删除
        </p>
        <p>
          {{
            planning
              ? "未选的个人物品会记为「不需要」。"
              : form.planned_people > 1
                ? "先确认自己要带的，同行人加入后再选"
                : "先确认自己要带的物品"
          }}
        </p>
        <button class="primary" @click="run(team ? confirmMine : create)">
          {{ team ? "确认我要带的物品" : "确认并创建清单" }}
        </button>
      </footer>
    </template>
    <template v-else-if="['邀请同行', '接受邀请'].includes(page)">
      <img class="inviteCover" src="/invite.svg" alt="同行击掌" />
      <template v-if="team || incoming">
        <section class="postcard">
          <b class="sticker">{{ incoming ? "TRIP INVITE" : "TRIP BUDDY" }}</b>
          <h2>
            {{
              incoming
                ? (incoming.inviter_display_name || "同行人") + "邀请你一起打包"
                : "清单建好啦！"
            }}
          </h2>
          <p>
            {{
              incoming
                ? "加入后就能一起分配行李了"
                : "把清单发给同行人，一起分担行李吧"
            }}
          </p>
          <div class="lake">
            <h2>{{ title }}</h2>
            {{ duration }} 天 {{ duration - 1 }} 晚 ·
            {{ trip.planned_people }} 人
          </div>
          <div class="row">
            <CalendarDays />{{ trip.start_date.slice(0, 4) }} 年
            {{ longDate(trip.start_date) }} – {{ longDate(trip.end_date) }}
          </div>
          <div class="row people">
            <img src="/小李.svg" />
            <div>
              {{
                incoming?.owner_display_name ||
                team?.members.find((m) => m.role === "owner")?.display_name
              }}<small>创建人</small>
            </div>
            <template v-if="incoming"
              ><img src="/小王.svg" /><input
                v-if="!incoming.already_joined"
                placeholder="我的昵称"
                v-model.trim="nick"
              /><span v-else>已加入</span></template
            >
            <template v-else
              ><UserRoundPlus />
              <div>
                已加入 {{ team.joined_people }} / {{ trip.planned_people
                }}<small>还差 {{ progress.waiting_members }} 人</small>
              </div></template
            >
          </div>
          <input
            v-if="invite && !incoming"
            readonly
            :value="invite"
            @click="$event.target.select()"
          />
        </section>
        <div class="actions" v-if="invite && !incoming">
          <button class="link" @click="run(copyInvite)">复制链接</button>
          <button class="link" @click="run(revokeInvite)">撤销邀请</button>
          <a
            v-if="
              (dev && (localRules || (liveAI && locationIsLocal))) || previewKey
            "
            class="link"
            :href="invite + '&visitor=new'"
            target="_blank"
            rel="noopener noreferrer"
            >模拟同行人加入</a
          >
          <button
            v-if="sharedURL"
            class="link joinQR"
            @click="showQR(invite, '扫码加入这次行程')"
          >
            <QrCode />扫码加入
          </button>
        </div>
        <footer v-if="incoming">
          <p>同行人能看到公开物品和装包状态，每个人只能修改自己的份额。</p>
          <button class="primary" @click="run(join)">
            <UserRoundPlus />{{
              incoming.already_joined ? "打开清单" : "确认加入"
            }}</button
          ><button class="link" @click="back">暂不加入</button>
        </footer>
        <footer v-else>
          <p>
            {{
              invite
                ? "有效期至 " + new Date(inviteExpiry).toLocaleString("zh-CN")
                : "邀请链接默认 24 小时内有效"
            }}，满员后不可加入。
          </p>
          <button
            class="primary"
            v-if="progress.waiting_members !== 0"
            @click="run(share)"
          >
            <UserRoundPlus />{{ invite ? "再次分享" : "分享邀请链接" }}</button
          ><button class="link" @click="run(() => open(id))">进入清单</button>
        </footer>
      </template>
      <section v-else>
        <p>{{ inviteError || "正在核对邀请…" }}</p>
        <button class="link" @click="back">返回首页</button>
      </section>
    </template>
    <template v-else-if="page === '共享清单'">
      <aside class="boardDetails">
        <h3>
          <UsersRound />{{
            team.trip.mode === "group" ? "同行成员" : "个人行程"
          }}
        </h3>
        <button class="memberLine" v-for="m in members" :key="m.member_id"
          :aria-label="'查看' + m.display_name + '的公开清单'" @click="viewMember(m.member_id)">
          <span>{{ m.display_name.slice(0, 1) }}</span>{{ m.display_name
          }}<small>{{
            m.member_id === me ? "我" : m.role === "owner" ? "创建人" : "同行人"
          }}</small>
        </button>
        <small v-if="progress.waiting_members"
          >等待 {{ progress.waiting_members }} 位同行人加入</small
        >
        <div class="tripActivities" v-if="trip.activities?.length">
          <span class="pill" v-for="v in trip.activities">{{ v }}</span>
        </div>
        <div v-if="activeOutlook" class="boardOutlook">
          <h3>
            <CloudSun />{{ trip.city }}天气<small>{{
              activeOutlook.source
            }}</small>
          </h3>
          <div v-for="line in activeOutlook.detail.split('；')">{{ line }}</div>
        </div>
      </aside>
      <div class="boardContent">
        <div class="tabs">
          <button
            v-for="f in ['全部', ...(team.trip.mode === 'group' ? ['分栏'] : []), '我负责的', '待认领', '出门前收']"
            :class="{ active: f === filter }"
            @click="switchTab(f)"
          >
            {{ f }}
          </button>
          <button
            class="deskSearch"
            @click="
              showSearch = !showSearch;
              search = '';
            "
            aria-label="搜索清单"
          >
            <Search />搜索
          </button>
        </div>
        <div class="banner" v-if="syncingFailed" role="status">
          未能确认最新状态，请刷新后再操作。<button
            class="link"
            @click="run(refresh)"
          >
            重新同步
          </button>
        </div>
        <div class="searchBox" v-if="showSearch">
          <input
            type="search"
            placeholder="搜索物品"
            aria-label="搜索物品"
            v-model="search"
          /><button
            class="link"
            @click="
              search = '';
              showSearch = false;
            "
          >
            取消
          </button>
        </div>
        <div class="scroll" ref="tableArea">
          <p
            v-if="progress.waiting_members && progress.unclaimed_items"
            class="waiting"
          >
            还有 {{ progress.waiting_members }} 人未加入
          </p>
          <div class="banner" v-if="failed">
            <h3>
              <CloudOff />这次检查没成功<button
                aria-label="关闭提示"
                @click="failed = false"
              >
                <X />
              </button>
            </h3>
            {{ checkIssue }} 清单已保留，可以继续手动添加和打包。<button
              @click="run(check)"
            >
              再试一次
            </button>
          </div>
          <div
            class="banner suggestions"
            v-if="advice.length && filter === '全部'"
          >
            <h3>
              <Sparkles />{{ advice.length }} 项待核对<button
                @click="run(check)"
              >
                重新检查</button
              ><button @click="expanded = !expanded">
                {{ expanded ? "收起" : "展开" }}
              </button>
            </h3>
            <template v-if="expanded"
              ><div class="idea" v-for="s in advice">
                <button class="claim" @click="review(s)">
                  {{
                    s.kind === "duplicate" || s.action === "review"
                      ? "核对"
                      : s.kind === "quantity"
                        ? "补认领"
                        : "＋ 加入"
                  }}
                </button>
                <strong
                  ><img
                    class="icon"
                    v-if="icons.has(s.name)"
                    :src="'/' + s.name + '.svg'"
                  />{{ s.kind === "missing" ? "可能漏了" : ""
                  }}{{ s.name }}</strong
                ><small
                  >{{ s.is_new ? "" : "待处理 · "
                  }}{{ suggestionReason(s) }}</small
                >
                <button
                  v-if="
                    ['missing', 'accessory'].includes(s.kind) &&
                    available.length
                  "
                  @click="
                    review(s);
                    sheet = '已有替代';
                  "
                >
                  已有替代</button
                ><button @click="run(() => decide(s, 'ignore'))">忽略</button>
              </div></template
            >
          </div>
          <div class="banner" v-if="gaps && team.quantity_gaps.length">
            <h3>
              <Sparkles />还有 {{ team.quantity_gaps.length }} 项数量不足<button
                @click="gaps = false"
              >
                收起
              </button>
            </h3>
            <div class="idea" v-for="g in team.quantity_gaps">
              <button class="claim" @click="locate(g.item_id)">定位</button
              ><strong>{{ g.title }}</strong
              ><small>{{ g.reason }}</small>
            </div>
          </div>
          <div class="banner" v-for="v in votes">
            {{ v.proposed_name }} · {{ v.target_qty }}{{ v.unit }} 转共用<button
              @click="reviewVote(v)"
            >
              核对提案
            </button>
          </div>
          <div v-if="filter === '分栏'" class="packingSplit">
            <div class="splitNote"><LockKeyhole />仅统计公开物品，私密物品不计入进度</div>
            <div class="packingLanes">
              <section v-for="{m,done,total,rows:entries} in memberColumns" :key="m.member_id"
                :id="'member-' + m.member_id" tabindex="-1"
                class="packingLane" :class="{chosen:highlightMember === m.member_id}">
                <div class="laneTop">
                  <button @click="viewMember(m.member_id)">
                    <img class="avatar" :src="m.member_id === me ? '/小李.svg' : '/小王.svg'" alt="" />
                    {{ m.display_name }}{{ m.member_id === me ? '（我）' : '' }}
                  </button>
                  <small>已收好 {{ done }} / {{ total }}</small>
                  <progress :value="done" :max="total || 1" :aria-label="m.display_name + '公开物品进度'"></progress>
                </div>
                <p v-if="!entries.length">{{ search ? '没有匹配的物品' : '暂无公开物品' }}</p>
                <component v-for="{i,p,done:packed} in entries" :key="p.portion_id"
                  :is="m.member_id === me ? 'button' : 'div'" class="laneItem"
                  @click="m.member_id === me && select(i,p)">
                  <strong>{{ i.name }}</strong>
                  <small>{{ p.kind === 'claim' ? '共用 · ' : p.kind === 'self' ? '自带 · ' : '' }}{{ p.qty ? p.qty + ' ' + i.unit : '数量待确认' }}</small>
                  <span :class="{ready:packed}"><Check v-if="packed"/>{{ states[p.state] }}</span>
                </component>
              </section>
            </div>
          </div>
          <table v-else>
            <thead>
              <tr>
                <th>物品</th>
                <th v-for="m in members">
                  <button class="memberJump" :aria-label="'查看'+m.display_name+'的公开清单'" @click="viewMember(m.member_id)">
                  <img
                    class="avatar"
                    :src="m.member_id === me ? '/小李.svg' : '/小王.svg'"
                    alt=""
                  />
                  {{ m.display_name }} <em v-if="m.member_id === me">我</em></button>
                </th>
              </tr>
            </thead>
            <tbody v-for="(label, scope) in groups">
              <template v-if="visible.some((i) => i.scope === scope)">
                <tr
                  class="toggle"
                  @click="collapsed[scope] = !collapsed[scope]"
                >
                  <th colspan="1" class="group">
                    <button :aria-expanded="!collapsed[scope]">
                      <component
                        :is="scope === 'personal' ? UserRound : UsersRound"
                      />
                      {{ label }}　{{
                        visible.filter((i) => i.scope === scope).length
                      }}
                      项
                    </button>
                  </th>
                  <td :colspan="members.length" class="group">
                    <ChevronDown :class="{ up: collapsed[scope] }" />
                  </td>
                </tr>
                <tr
                  v-for="i in visible.filter((i) => i.scope === scope)"
                  :key="i.item_id"
                  :id="'row-' + i.item_id"
                  v-show="!collapsed[scope]"
                >
                  <th>
                    <button
                      class="rowName"
                      :aria-label="'设置' + i.name"
                      @click="editRow(i)"
                    >
                      <img
                        v-if="icons.has(i.name)"
                        class="icon"
                        :src="'/' + i.name + '.svg'"
                        alt=""
                      /><Backpack v-else /> {{ i.name }}</button
                    ><small v-if="i.audience === 'specific' && i.portions.length === 1">私密</small><small class="gap" v-if="i.gap_qty"
                      >还差 {{ i.gap_qty }} {{ i.unit }}</small
                    ><small v-else-if="scope === 'shared'"
                      >共 {{ i.target_qty }} {{ i.unit }}</small
                    >
                  </th>
                  <td v-for="m in members">
                    <button
                      v-for="p in mine(i, m.member_id)"
                      :disabled="m.member_id !== me"
                      @click="select(i, p)"
                    >
                      {{ p.kind === "self" ? "自带 " : ""
                      }}{{ p.qty ? p.qty + " " + i.unit : "" }}
                      <small :class="p.state"
                        ><Check
                          v-if="['packed', 'carried'].includes(p.state)"
                        /><Clock3 v-if="p.state === 'last'" />{{
                          states[p.state] || "按需添加"
                        }}</small
                      >
                    </button>
                    <button
                      v-if="
                        scope === 'shared' &&
                        m.member_id === me &&
                        i.activation_state !== 'active'
                      "
                      class="claim"
                      @click="
                        run(() =>
                          change({
                            op: 'select_optional',
                            item_id: i.item_id,
                            selected: true,
                          }),
                        )
                      "
                    >
                      按需添加
                    </button>
                    <button
                      v-else-if="
                        scope === 'shared' &&
                        m.member_id === me &&
                        !mine(i).some((p) => p.kind === 'claim')
                      "
                      :class="i.gap_qty ? 'claim' : 'covered'"
                      :disabled="
                        !i.gap_qty && mine(i).some((p) => p.kind === 'self')
                      "
                      @click="select(i, null)"
                    >
                      {{ i.gap_qty ? "+ 我来带" : "已带 · 共用" }}
                    </button>
                    <span v-else-if="!mine(i, m.member_id).length">{{
                      scope === "shared" &&
                      i.activation_state === "active" &&
                      !i.gap_qty
                        ? "已带 · 共用"
                        : "—"
                    }}</span>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
          <div
            class="finalItem"
            v-if="filter === '出门前收' && pendingLast.length === 1"
          >
            <img src="/蓝鸟出发.png" />
            <h2>
              {{
                progress.personal_remaining === 1
                  ? "还差最后一件！"
                  : "出门前别忘了"
              }}
            </h2>
            <p>把{{ pendingLast[0].name }}放进包里或随身带上。</p>
            <button
              class="light"
              @click="
                run(() =>
                  change({
                    op: 'set_state',
                    portion_id: pendingLast[0].portion_id,
                    state: 'carried',
                  }),
                )
              "
            >
              {{ pendingLast[0].name }}已随身
            </button>
          </div>
          <p v-if="filter !== '分栏' && !visible.length">
            {{
              search
                ? "没有找到这件物品"
                : filter === "全部"
                  ? "从添加第一件物品开始吧"
                  : "暂无符合条件的物品"
            }}
          </p>
        </div>
      </div>
      <div class="progress">
        <button @click="sheet = '全队进度'">
          {{
            progress.personal_complete && !progress.team_complete
              ? "我已收齐"
              : "我已收好"
          }}
          {{ progress.personal_packed }} / {{ progress.personal_total }}
        </button>
        <span class="segments" :class="{ finished: progress.team_complete }"
          ><i
            v-for="n in Math.min(10, progress.personal_total)"
            :class="{
              full:
                n <=
                (progress.personal_packed *
                  Math.min(10, progress.personal_total)) /
                  progress.personal_total,
            }"
        /></span>
        <button v-if="progress.unclaimed_items" class="gap" @click="showGaps">
          {{ progress.unclaimed_items }} 项待认领 〉
        </button>
        <small v-else-if="progress.team_complete" class="done"
          ><Check />{{
            trip.mode === "solo" ? "已收齐" : "全队收齐"
          }}，安心出发！</small
        >
        <button v-else @click="sheet = '全队进度'">
          {{
            progress.waiting_members
              ? "待加入 " + progress.waiting_members + " 人"
              : "全队还剩 " + progress.team_remaining + " 件"
          }}
          〉
        </button>
      </div>
      <footer class="actions">
        <button @click="add"><Plus />添加物品</button
        ><button class="primary" :disabled="manualOnly" @click="run(check)">
          <Sparkles />{{
            localRules ? "检查清单" : manualOnly ? "AI 未开启" : "AI 检查"
          }}
        </button>
      </footer>
    </template>
    <div
      v-if="sheet"
      class="shade"
      @keydown.esc="back"
      @click.self="sheet = ''"
    >
      <article
        role="dialog"
        aria-modal="true"
        :aria-label="sheet === 'detail' ? focus.name : sheet"
      >
        <h2>
          <img
            class="icon"
            v-if="sheet.startsWith('加入') && icons.has(suggestion?.name)"
            :src="'/' + suggestion.name + '.svg'"
          />
          <img
            class="icon"
            v-if="sheet === 'detail' && icons.has(focus.name)"
            :src="'/' + focus.name + '.svg'"
          />
          {{ sheet === "detail" ? focus.name : sheet
          }}<button aria-label="关闭" @click="sheet = ''"><X /></button>
        </h2>
        <template v-if="sheet === '行程管理'">
          <label
            >旅行昵称<input
              aria-label="旅行昵称"
              v-model.trim="newNick"
              maxlength="24"
            /><button class="link" @click="run(renameMe)">保存</button></label
          >
          <button class="row" @click="edit">
            {{ team.can_manage ? "修改行程" : "补充活动" }}
          </button>
          <button
            class="row"
            @click="
              sheet = '';
              showSearch = true;
            "
          >
            搜索物品
          </button>
          <button class="row" @click="sheet = '全队进度'">查看进度</button>
          <button v-if="!manualOnly" class="row" @click="run(suggestAdditions)">
            重新生成并对比
          </button>
          <template v-if="team.can_manage">
            <template v-if="members.length > 1">
              <label
                >转让管理权<select aria-label="新管理人" v-model="successor">
                  <option value="">选择同行人</option>
                  <option v-for="m in members.slice(1)" :value="m.member_id">
                    {{ m.display_name }}
                  </option>
                </select></label
              >
              <button class="link" v-if="successor" @click="sheet = '确认转让'">
                转让给{{ memberName(successor) }}
              </button>
            </template>
            <button class="link danger" @click="run(askClosure)">
              {{ trip.mode === "solo" ? "删除行程" : "解散行程" }}
            </button>
          </template>
          <button v-else class="link danger" @click="sheet = '确认退出'">
            退出行程
          </button>
        </template>
        <template v-else-if="sheet === '补充清单'">
          <p>仅加入你选中的新物品，已保存的数量和分工保持不变。</p>
          <label v-for="i in diff.additions" :key="i.candidate_id">
            <input
              type="checkbox"
              :value="i.candidate_id"
              v-model="additions"
            />{{ i.name }} · {{ i.quantity }} {{ i.unit
            }}<small>{{ groups[i.scope] }}</small>
          </label>
          <p v-if="!diff.additions.length">没有可新增的物品</p>
          <p v-if="diff.skipped.length">
            已跳过 {{ diff.skipped.length }} 项已有物品
          </p>
          <p v-if="diff.conflicts.length">
            以下物品有差异或已删除，保持原状。{{
              diff.conflicts.map((i) => i.name).join("、")
            }}
          </p>
          <button
            class="primary"
            :disabled="!additions.length"
            @click="run(applyAdditions)"
          >
            加入所选物品
          </button>
        </template>
        <template v-else-if="sheet === '确认转让'">
          <p>
            转让后，{{ memberName(successor) }} 将成为管理人，你仍会留在行程中。
          </p>
          <button class="primary" @click="run(transfer)">确认转让管理权</button>
        </template>
        <template v-else-if="sheet === '确认退出' || sheet === '确认解散行程'">
          <p>
            {{
              team.can_manage
                ? "解散后，" +
                  closure.affected_people +
                  " 人将无法再访问这份清单。此操作无法撤销。"
                : "退出后会释放你认领的共用物品，重新加入需要有效邀请。"
            }}
          </p>
          <button class="primary danger" @click="run(exitTrip)">
            {{ team.can_manage ? "确认删除行程" : "确认退出行程" }}
          </button>
          <button class="link" @click="sheet = ''">取消</button>
        </template>
        <template v-else-if="sheet === '物品设置'">
          <label
            >名称<input
              maxlength="100"
              aria-label="修改名称"
              :disabled="!canRename"
              v-model.trim="item.name"
          /></label>
          <label
            >单位<input
              maxlength="100"
              aria-label="修改单位"
              :disabled="!canRename"
              v-model.trim="item.unit"
          /></label>
          <label
            >{{ focus.scope === "shared" ? "全队总量" : "每人建议数量"
            }}<Step v-model="item.quantity" :unit="item.unit"
          /></label>
          <p v-if="focus.reason">{{ focus.reason }}</p>
          <p v-if="!canRename">
            已有携带计划，名称和单位不可改。点自己的格子可改单人数量。
          </p>
          <button v-if="canPrivatize" class="link" @click="sheet = '转为私密'">转为私密</button>
          <button v-else-if="canRestorePersonal" class="link" @click="sheet = '恢复为普通个人物品'">恢复为普通个人物品</button>
          <button class="primary" @click="run(saveRow)">保存物品</button>
          <button
            v-if="canRemove"
            class="link danger"
            @click="sheet = '删除物品'"
          >
            删除物品
          </button>
          <p v-else>其他人仍有待办或已携带，不能删除整行。</p>
        </template>
        <template v-else-if="sheet === '恢复为普通个人物品'">
          <p>恢复后，所有同行人都能看到「{{ focus.name }}」以及你的携带数量和打包状态。</p>
          <p>你的进度会保留。如果清单中有匹配的同名物品，会优先使用你尚未确认的空位。其他人的私密记录不会公开。</p>
          <button class="primary" @click="run(restorePersonal)">确认恢复</button>
          <button class="link" @click="sheet = ''">取消</button>
        </template>
        <template v-else-if="sheet === '转为私密'">
          <p>将「{{ focus.name }}」转为私密？你的数量和打包状态会保留，只有你能看到自己的记录。</p>
          <p>同行人已确认的同名物品会保留，未确认的待办会移除。全队进度仍包含你的份额。</p>
          <button class="primary" @click="run(makePrivate)">确认转为私密</button>
          <button class="link" @click="sheet = ''">取消</button>
        </template>
        <template v-else-if="sheet === '删除物品'">
          <p>从行程中删除「{{ focus.name }}」及相关分工？</p>
          <button class="primary danger" @click="run(removeRow)">
            确认删除物品
          </button>
          <button class="link" @click="sheet = ''">取消</button>
        </template>
        <template v-else-if="sheet === '修改行程'">
          <template v-if="team.can_manage">
            <label
              >目的地<input
                v-model.trim="form.city"
                maxlength="60"
                placeholder="选择城市"
            /></label>
            <label
              >日期<span class="dates"
                ><input
                  type="date"
                  v-model="form.start_date"
                  aria-label="出发日期" />–<input
                  type="date"
                  v-model="form.end_date"
                  aria-label="返程日期"
                  :min="form.start_date" /></span
            ></label>
            <label
              >人数<Step
                v-model="form.planned_people"
                :min="team.joined_people"
                unit="人"
                :max="1000"
            /></label>
          </template>
          <h3>活动和特殊需求</h3>
          <button
            class="pill"
            v-for="a in form.activities"
            :disabled="!team.can_manage"
            @click="toggle(a)"
          >
            {{ a }} {{ team.can_manage ? "×" : "" }}
          </button>
          <button
            class="pill"
            v-for="c in form.constraints"
            :disabled="!team.can_manage"
            @click="form.constraints = form.constraints.filter((x) => x !== c)"
          >
            {{ c }} {{ team.can_manage ? "×" : "" }}
          </button>
          <textarea
            maxlength="100"
            placeholder="补充活动或特殊需求"
            v-model.trim="extra"
          ></textarea>
          <p>保存后可在原清单中检查遗漏，已确认的分工会保留。</p>
          <button class="primary" @click="run(() => prepare(false))">
            保存行程
          </button>
        </template>
        <template v-else-if="sheet === '全队进度'"
          ><div class="row" v-for="m in members">
            {{ m.display_name
            }}<small
              >待收
              {{
                team.items
                  .flatMap((i) => mine(i, m.member_id))
                  .filter((p) =>
                    ["planned", "pending", "last"].includes(p.state),
                  ).length
              }}
              件</small
            >
          </div>
          <p v-if="progress.waiting_members">
            还有 {{ progress.waiting_members }} 人未加入
          </p></template
        >
        <template v-else-if="sheet === '添加物品' || sheet === '编辑草稿物品'">
          <small>物品名称</small>
          <div class="nameBox">
            <img
              class="icon"
              v-if="icons.has(item.name)"
              :src="'/' + item.name + '.svg'"
            /><input placeholder="物品名称" v-model.trim="item.name" />
          </div>
          <template v-if="trip.planned_people > 1 || trip.mode === 'group'">
            <small>物品类型</small>
            <div class="chips scope privacyChoices">
              <button v-for="key in ['personal', 'shared', 'private']" :key="key"
                :aria-pressed="(item.only_me ? 'private' : item.scope) === key"
                :class="{ on: (item.only_me ? 'private' : item.scope) === key }"
                @click="item.only_me = key === 'private'; item.scope = key === 'shared' ? 'shared' : 'personal'">
                {{ key === 'private' ? '私密物品' : groups[key] }}
              </button>
            </div>
            <small>{{ item.only_me ? '仅你可见，数量计入全队进度。' : item.scope === 'shared' ? '全队可见，大家分担总量。' : '全队可见，每人单独确认是否携带。' }}</small>
          </template>
          <label
            >{{ item.scope === "shared" ? "全队总量" : "携带数量"
            }}<Step v-model="item.quantity" /><input
              class="unit"
              aria-label="单位"
              v-model.trim="item.unit"
          /></label>
          <p>
            {{
              team
                ? "添加后在自己的格子里确认携带状态"
                : "添加后可在草稿中调整数量"
            }}
          </p>
          <button class="primary" @click="run(save)">
            {{ draftIndex < 0 ? "确认添加" : "保存修改" }}
          </button>
          <button
            v-if="draftIndex >= 0"
            class="link danger"
            @click="
              rows.splice(draftIndex, 1);
              sheet = '';
            "
          >
            删除草稿物品
          </button>
        </template>
        <template v-else-if="sheet === '已有替代'">
          <select v-model="substitute">
            <option value="">选择已携带或已认领物品</option>
            <option v-for="i in available" :value="i.item_id">
              {{ i.name }}
            </option>
          </select>
          <button
            class="primary"
            :disabled="!substitute"
            @click="run(() => decide(suggestion, 'substitute'))"
          >
            确认替代
          </button>
        </template>
        <template v-else-if="sheet === '核对物品'">
          <p>{{ suggestionReason(suggestion) }}</p>
          <button
            class="row"
            v-for="i in team.items.filter((i) =>
              suggestion.item_ids.includes(i.item_id),
            )"
            @click="
              sheet = '';
              locate(i.item_id);
            "
          >
            {{ i.name }}<small>回表核对 〉</small>
          </button>
          <p v-if="suggestion.kind === 'duplicate'">
            双方分别在待装包物品中填写共用意愿后，再发起转共用。
          </p>
        </template>
        <template
          v-else-if="sheet.startsWith('加入') || sheet.startsWith('补认领')"
        >
          <p>{{ suggestionReason(suggestion) }}</p>
          <template v-if="suggestion.kind !== 'quantity'">
            <label
              >名称<input
                maxlength="100"
                aria-label="建议名称"
                v-model.trim="item.name"
            /></label>
            <label
              >单位<input
                maxlength="100"
                aria-label="建议单位"
                v-model.trim="item.unit"
            /></label>
            <label v-if="trip.mode === 'group'"
              >分类<select v-model="item.scope" aria-label="建议分类">
                <option value="personal">个人物品</option>
                <option value="shared">共用物品</option>
              </select></label
            >
          </template>
          <label
            >{{
              suggestion.kind === "quantity"
                ? "我补认领"
                : item.scope === "shared"
                  ? "全队总量"
                  : "每人建议数量"
            }}<Step v-model="qty" :unit="item.unit || '件'"
          /></label>
          <template
            v-if="
              suggestion.kind !== 'quantity' &&
              trip.mode === 'group' &&
              item.scope === 'personal'
            "
            ><label
              >加入每个人的清单<input
                type="radio"
                v-model="onlyMe"
                :value="false" /></label
            ><label
              >只加到我的清单<input type="radio" v-model="onlyMe" :value="true"
            /></label>
            <p>加入后仍需确认数量，再分别打包。</p></template
          >
          <button
            class="primary"
            @click="run(() => decide(suggestion, 'accept'))"
          >
            {{ suggestion.kind === "quantity" ? "确认补认领" : "加入清单" }}
          </button>
        </template>
        <template v-else-if="sheet.startsWith('要共用')">
          <p>你们都愿意共用，用途和规格也一致。</p>
          <div class="row" v-for="r in vote.sources">
            <img
              class="avatar"
              :src="r.member_id === me ? '/小李.svg' : '/小王.svg'"
            />{{ r.member_id === me ? "我" : memberName(r.member_id) }}　<img
              class="icon"
              v-if="icons.has(r.name)"
              :src="'/' + r.name + '.svg'"
            />{{ r.name }}<small>{{ r.qty }} {{ r.unit }}</small>
          </div>
          <p>
            {{ vote.sources[0].use }} · {{ vote.sources[0].spec }} ·
            {{ vote.sources[0].usage_group }}
          </p>
          <label
            >转为共用后我带<Step
              v-model="qty"
              :min="0"
              :max="remaining"
              :unit="vote.unit"
          /></label>
          <p v-for="v in vote.votes">
            {{ memberName(v.member_id) }}已同意，认领 {{ v.claim_qty }}
            {{ vote.unit }}
          </p>
          <p>双方同意后才会合并，仍需确认装包。</p>
          <div class="actions">
            <button @click="run(() => cast('reject'))">各自带</button
            ><button class="primary" @click="run(() => cast('accept'))">
              {{
                qty ? "同意并认领 " + qty + " " + vote.unit : "同意，稍后认领"
              }}
            </button>
          </div>
        </template>
        <template v-else-if="sheet === '转为共用'">
          <input placeholder="用途" v-model.trim="profile.use" /><input
            placeholder="规格"
            v-model.trim="profile.spec"
          /><input placeholder="使用人" v-model.trim="profile.usage_group" />
          <select v-model="partner">
            <option value="">先记录我的共用意愿</option>
            <option v-for="p in peers" :value="p.id">{{ p.label }}</option>
          </select>
          <label v-if="partner"
            >共用总量<Step v-model="qty" :unit="focus.unit"
          /></label>
          <button class="primary" @click="run(propose)">
            {{ partner ? "发起双方确认" : "我愿意共用" }}
          </button>
        </template>
        <template v-else>
          <p v-if="focus.scope === 'shared'">
            全队需要 {{ focus.target_qty }} {{ focus.unit }}，{{
              claimDetails(focus) || "尚无人认领"
            }}。
          </p>
          <label
            >{{ portion ? "我带" : "我为大家带"
            }}<Step v-model="qty" :unit="focus.unit"
          /></label>
          <template v-if="!portion">
            <div class="allocation" v-if="focus.gap_qty">
              我 {{ qty }} {{ focus.unit }}
              <span
                v-for="p in focus.portions.filter((p) => p.kind === 'claim')"
              >
                + {{ memberName(p.member_id) }} {{ p.qty }}
                {{ focus.unit }}</span
              >
              <b>{{
                qty === focus.gap_qty
                  ? "刚好够"
                  : qty > focus.gap_qty
                    ? "已超出"
                    : "还差 " + (focus.gap_qty - qty) + " " + focus.unit
              }}</b>
            </div>
            <p v-if="focus.gap_qty">认领后还要确认装包，随时可改量或撤销。</p>
            <button
              v-if="focus.gap_qty"
              class="primary"
              :disabled="qty > focus.gap_qty"
              @click="run(() => act('claim'))"
            >
              确认认领 {{ qty }} {{ focus.unit }}
            </button>
            <button
              v-if="!mine(focus).some((p) => p.kind === 'self')"
              class="link"
              @click="run(() => act('bring_self'))"
            >
              我自己带，不计入共用量
            </button>
          </template>
          <template v-else>
            <button
              class="primary"
              v-if="!portion.qty"
              @click="run(() => act('confirm'))"
            >
              确认携带
            </button>
            <button
              class="primary"
              v-else-if="qty !== portion.qty"
              @click="run(() => update('set_quantity', { qty }))"
            >
              保存数量
            </button>
            <template v-else
              ><label
                v-for="state in ['planned', 'packed', 'carried', 'last']"
                class="stateChoice"
                :class="{ last: state === 'last' }"
                ><component
                  :is="
                    {
                      planned: CircleDashed,
                      packed: Luggage,
                      carried: Hand,
                      last: Clock3,
                    }[state]
                  " />{{ states[state]
                }}<input type="radio" :value="state" v-model="staged"
              /></label>
              <p v-if="staged === 'last'">
                出门时再拿，暂时不算收好。
              </p></template
            >
            <button
              v-if="
                portion.kind === 'personal' &&
                portion.state === 'planned' &&
                staged === 'planned' &&
                qty === portion.qty &&
                trip.mode === 'group'
              "
              class="link"
              @click="sharing"
            >
              转为共用
            </button>
            <div :class="{ actions: portion.qty && qty === portion.qty }">
              <button
                class="link"
                v-if="portion.kind === 'personal'"
                @click="run(() => act('decline'))"
              >
                不需要
              </button>
              <button class="link" v-else @click="run(() => update('release'))">
                {{
                  portion.kind === "self" ? "取消自带" : "撤销认领"
                }}</button><button
                v-if="portion.qty && qty === portion.qty"
                class="primary"
                @click="run(storeState)"
              >
                保存状态
              </button>
            </div>
            <button v-if="canPrivatize" class="link" @click="sheet = '转为私密'">转为私密</button>
          <button v-else-if="canRestorePersonal" class="link" @click="sheet = '恢复为普通个人物品'">恢复为普通个人物品</button>
          </template>
        </template>
      </article>
    </div>
  </main>
  <dialog
    class="previewQR"
    ref="qrDialog"
    @click.self="qrDialog.close()"
    aria-labelledby="qrTitle"
  >
    <div>
      <h2 id="qrTitle">
        {{ qrTitle
        }}<button aria-label="关闭二维码" @click="qrDialog.close()">
          <X />
        </button>
      </h2>
      <img v-if="qrImage" :src="qrImage" alt="手机扫码访问" />
      <p>手机和电脑需连接同一 Wi-Fi</p>
    </div>
  </dialog>
  <div class="loading" v-if="busy"></div>
  <div class="working" v-if="busy && working" role="status">
    <LoaderCircle />{{ working }}
  </div>
  <div class="toast" role="alert" v-if="notice">{{ notice }}</div>
</template>
