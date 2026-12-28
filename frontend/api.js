import { ref } from "vue";

// The shared link grants access only to this running local demo. Invitations
// use the fragment separately, so navigation and reload keep this path.
export const previewKey = location.pathname.match(
  /^\/demo\/([\w-]{22})\/$/,
)?.[1];
const previewVisitor = import.meta.env.DEV || !!previewKey;

// A separate tab can act as a second visitor in the local demo only.
if (
  previewVisitor &&
  new URLSearchParams(location.hash.slice(1)).get("visitor") === "new"
)
  sessionStorage.setItem("demoVisitor", "1");
export const identityStore =
  previewVisitor && sessionStorage.demoVisitor ? sessionStorage : localStorage;
const base = previewKey
  ? ""
  : (import.meta.env.VITE_API_BASE || "").replace(/\/$/, "");

function requestId() {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  // Browsers on a LAN HTTP origin may not expose randomUUID().
  const b = globalThis.crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  return Array.from(
    b,
    (v, i) =>
      ([4, 6, 8, 10].includes(i) ? "-" : "") + v.toString(16).padStart(2, "0"),
  ).join("");
}
export const assistantMode = ref("unknown");
const messages = {
  SESSION_EXPIRED: "游客身份已过期，请返回首页重新进入。原游客行程无法找回。",
  INVITE_INVALID: "邀请已失效，请联系发起人。",
  TRIP_FULL: "同行人数已满",
  DISPLAY_NAME_TAKEN: "已有同行人使用这个昵称，请换一个",
  REVISION_CONFLICT: "同行人刚更新了清单，请核对后再操作",
  PROPOSAL_STALE: "请检查双方的物品、用途、规格与共用意愿",
  FORBIDDEN: "无权限执行此操作，或行程已失效",
  RATE_LIMITED: "操作较频繁，请稍后重试",
  STALE_SUGGESTION: "建议已变化，请重新检查",
  CLAIM_EXCEEDS_GAP: "认领量不能超过当前缺口",
  TARGET_BELOW_CLAIMED: "共用总量不能低于已认领数量",
  PREVIEW_EXPIRED: "草稿建议已过期，请返回行程重新生成",
  RESULT_UNKNOWN:
    "AI 服务连接中断，结果未确认。请先核对当前内容，再决定是否重试",
  TIMEOUT: "处理超时，请稍后重试或继续手动编辑",
  PROVIDER_UNAVAILABLE: "暂时无法整理行程，请手动填写",
  AI_OUTPUT_INVALID: "未能读懂本次结果，请重试或手动填写",
  BUDGET_EXHAUSTED: "本次可用额度已用完，可以继续手动编辑",
  DRAFT_PROCESSING: "行程还在整理中，请稍后重试",
  INVALID_INPUT: "请检查填写的日期、人数和物品信息",
  CLOSURE_CHANGED: "行程已变化，请重新核对后再确认",
  CONFIRMATION_EXPIRED: "确认已过期，请重新操作",
  NETWORK: "连接失败，请检查网络后重试",
};
function failure(error, revision) {
  return Object.assign(
    Error(messages[error.code] || "操作未完成，请刷新后重试"),
    {
      code: error.code,
      revision,
      draft_id: error.draft_id,
      fields: error.fields,
    },
  );
}

async function request(path, body, method = body ? "POST" : "GET", version) {
  const headers = {};
  if (previewKey) headers["X-Hean-Preview"] = previewKey;
  if (path !== "sessions/guest")
    headers.Authorization = "Bearer " + identityStore.guest;
  if (version !== undefined) headers["If-Match"] = '"' + version + '"';
  if (method !== "GET" && path !== "sessions/guest")
    headers["Idempotency-Key"] = requestId();
  if (body) headers["Content-Type"] = "application/json";
  for (let retry = 0; retry < 2; retry++) {
    let res, json;
    try {
      res = await fetch(base + "/v1/" + path, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        // The initial sentence may finish inline, including live weather.
        signal: AbortSignal.timeout(
          import.meta.env.DEV ||
            import.meta.env.VITE_CLOUD === "1" ||
            (body?.text && path.startsWith("drafts"))
            ? 145000
            : 20000,
        ),
      });
      const mode = res.headers.get("X-Packing-Assistant");
      assistantMode.value = mode || "legacy";
      if (res.status === 204) return null;
      json = await res.json();
    } catch {
      if (retry || path === "sessions/guest")
        throw failure({ code: "NETWORK" });
      continue;
    }
    if (json.error) {
      if (json.error.code === "SESSION_EXPIRED")
        identityStore.removeItem("guest");
      if (
        path === "sessions/guest" &&
        json.error.code === "PROVIDER_UNAVAILABLE"
      )
        throw Error("当前服务未开放游客体验");
      throw failure(json.error, json.revision);
    }
    if (!res.ok || !json.data) throw failure({ code: "NETWORK" });
    return json.data;
  }
}
let starting;
export async function api(...args) {
  if (!identityStore.guest)
    await (starting ??= request("sessions/guest", {})
      .then((d) => (identityStore.guest = d.session_token))
      .finally(() => (starting = null)));
  return request(...args);
}
export async function result(d) {
  if (!d.poll_url) return d;
  let transientErrors = 0;
  for (let n = 0; n < 90; n++) {
    await new Promise((r) => setTimeout(r, 1200));
    // Retry only the status read. Never resubmit an AI job or retry a terminal failure.
    let task;
    try {
      task = await api("operations/" + d.operation_id);
    } catch (error) {
      if (
        ["INTERNAL_ERROR", "NETWORK"].includes(error.code) &&
        transientErrors < 2
      ) {
        transientErrors++;
        continue;
      }
      throw error;
    }
    if (task.status === "succeeded") return task.result_ref;
    if (!["queued", "running"].includes(task.status))
      throw failure(
        { code: task.error_code, draft_id: d.draft_id },
        d.revision,
      );
  }
  throw Error("处理超时，稍后请刷新核对结果");
}
