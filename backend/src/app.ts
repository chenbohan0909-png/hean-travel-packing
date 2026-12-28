import { Providers } from "./adapters/providers";
import { localPreview } from "./adapters/localPreview";
import {
  proposal,
  vote,
  draft,
  patch,
  checkBody,
  generateBody,
  decision,
  previewBody,
} from "./contracts/phase";
import { proposals } from "./modules/checklist/proposals";
import { prepareDraft, type saveDraft } from "./modules/drafts/service";
import { draftWeather } from "./modules/operations/weather";
import { saveInitialPlan, initialPlan } from "./modules/drafts/plan";
import { checks } from "./modules/suggestions/service";
import { preview } from "./modules/suggestions/preview";
import {
  enqueue,
  enqueueInitial,
  enqueueParse,
  expireReceipts,
  operation,
  replay,
  allowDraft,
} from "./modules/operations/queue";
import { runOnce } from "./modules/operations/worker";
import Fastify, { FastifyRequest } from "fastify";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import { Pool } from "pg";
import { randomUUID, randomBytes, createHmac } from "node:crypto";
import { z } from "zod";
import { transaction, digest, Db } from "./adapters/db";
import {
  actions,
  check,
  input,
  Failure,
  id,
  str,
  create,
  displayName,
  renameMember,
} from "./contracts/manual";
import {
  Context,
  Result,
  event,
  load,
  mutate,
  joinTrip,
  previewInvite,
  rename,
} from "./modules/trips/service";
import { snapshot } from "./modules/checklist/service";
function canonical(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(canonical);
  if (x && typeof x === "object")
    return Object.fromEntries(
      Object.entries(x)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return x;
}
export type Settings = {
  demoGuest?: boolean;
  sessionHours?: number;
  inviteHours?: number;
  inviteUses?: number;
  log?: (record: Record<string, unknown>) => void;
};
type Login = (code: string) => Promise<{ appId: string; subject: string }>;
export async function buildApp(
  pool: Pool,
  key: string,
  login?: Login,
  providers: Providers = {},
  settings: Settings = {},
) {
  check(key.length >= 32);
  const app = Fastify({
    genReqId: () => randomUUID(),
    bodyLimit: 65536,
    ajv: {
      customOptions: {
        removeAdditional: false,
        coerceTypes: false,
        useDefaults: false,
        strict: false,
      },
    },
  });
  await app.register(rateLimit, { max: 120, timeWindow: 60000 });
  await app.register(swagger, {
    openapi: {
      info: { title: "旅行清单 · 第一阶段", version: "1.2.0" },
      components: {
        securitySchemes: { session: { type: "http", scheme: "bearer" } },
      },
    },
  });
  app.addHook("onRequest", async (q, r) => {
    r.header("X-Request-Id", q.id).header("Cache-Control", "private, no-store");
    r.header(
      "X-Packing-Assistant",
      providers.complete === localPreview
        ? "local-rules"
        : providers.complete
          ? "enabled"
          : "disabled",
    );
  });
  if (settings.log) {
    const errors = new WeakMap<FastifyRequest, string>();
    app.addHook("onSend", async (q, r, payload) => {
      if (r.statusCode >= 400 && typeof payload === "string") {
        try {
          errors.set(q, JSON.parse(payload).error?.code);
        } catch {}
      }
      return payload;
    });
    app.addHook("onResponse", async (q, r) => {
      const external = q.headers["x-request-id"];
      settings.log!({
        request_id: q.id,
        client_request_digest:
          typeof external === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(external)
            ? digest(external)
            : undefined,
        route: q.routeOptions.url,
        method: q.method,
        status: r.statusCode,
        latency_ms: Math.round(r.elapsedTime),
        error_code: errors.get(q),
      });
    });
  }
  app.setErrorHandler((err: Error & { statusCode?: number }, q, r) => {
    const status =
      err instanceof Failure
        ? err.status
        : err instanceof z.ZodError
          ? 400
          : (err.statusCode ?? 500);
    const code =
      err instanceof Failure
        ? err.code
        : status === 429
          ? "RATE_LIMITED"
          : status >= 500
            ? "INTERNAL_ERROR"
            : "INVALID_INPUT";
    const fields =
      "validation" in err && Array.isArray(err.validation)
        ? [
            ...new Set(
              err.validation.map(
                (x) =>
                  [
                    ...(x.instancePath ?? "").split("/"),
                    x.params?.missingProperty ?? x.params?.additionalProperty,
                  ]
                    .filter(Boolean)
                    .join(".") || "body",
              ),
            ),
          ]
        : err instanceof z.ZodError
          ? err.issues.map((i) => i.path.join(".") || "body")
          : err instanceof Failure
            ? err.fields
            : undefined;
    r.code(status).send({
      request_id: q.id,
      revision: err instanceof Failure ? err.revision : undefined,
      error: {
        code,
        message:
          (
            {
              REVISION_CONFLICT: "内容已更新，请刷新后确认。",
              STALE_SUGGESTION: "相关条件已改变，请刷新后核对建议。",
              CLAIM_EXCEEDS_GAP: "认领量超过当前缺口。",
              SESSION_EXPIRED: "请重新登录。",
              FORBIDDEN: "无权执行该操作。",
              INVALID_INPUT: "请核对请求字段。",
              PROVIDER_UNAVAILABLE: "服务暂不可用，可继续手动编辑。",
              PREVIEW_EXPIRED: "行程或天气依据已变，请重新确认。",
              PREVIEW_CONFLICT: "清单已更新，请重新查看预览。",
              PROPOSAL_STALE: "提案已失效，请重新核对来源。",
              TRIP_INCOMPLETE: "请补全行程信息。",
              DRAFT_PROCESSING: "草稿仍在解析，请等待完成或取消任务后再确认。",
              TRIP_FULL: "已达计划人数，请联系管理人调整。",
              DISPLAY_NAME_TAKEN: "同行人已使用这个昵称，请换一个。",
              INVITE_INVALID: "邀请已失效，请申请新邀请。",
              OWNER_TRANSFER_REQUIRED: "请先转让管理权。",
              CLOSURE_CHANGED: "旅行已变化，请重新确认。",
              CONFIRMATION_EXPIRED: "确认凭证已失效。",
              TARGET_BELOW_CLAIMED: "目标数量不能低于已认领数量。",
              IDEMPOTENCY_MISMATCH: "同一请求键已用于不同的请求内容。",
              RATE_LIMITED: "请求过于频繁，请稍后再试。",
            } as Record<string, string>
          )[code] ?? code,
        retryable: status === 429 || status === 503,
        fields: fields ?? (code === "INVALID_INPUT" ? ["body"] : undefined),
      },
    });
  });
  const schema = (s: z.ZodType) => {
    const { $schema, ...json } = z.toJSONSchema(s, {
      io: "input",
      target: "draft-7",
    });
    return json;
  };
  app.setNotFoundHandler((q, r) =>
    r.code(404).send({
      request_id: q.id,
      error: { code: "NOT_FOUND", message: "接口不存在。", retryable: false },
    }),
  );
  async function createUser(db: Db, name?: string) {
    return (
      name
        ? await db.query(
            "INSERT INTO users(display_name) VALUES($1) RETURNING *",
            [name],
          )
        : await db.query("INSERT INTO users DEFAULT VALUES RETURNING *")
    ).rows[0];
  }
  async function issueSession(
    db: Db,
    request_id: string,
    user: { id: string; display_name: string; status: string },
  ) {
    check(user.status === "active", "FORBIDDEN", 403);
    const token = randomBytes(32).toString("base64url");
    const expires_at = new Date(
      Date.now() + (settings.sessionHours ?? 168) * 3600000,
    );
    await db.query(
      "INSERT INTO sessions(token_digest,user_id,expires_at) VALUES($1,$2,$3)",
      [digest(token), user.id, expires_at],
    );
    return {
      request_id,
      data: {
        session_token: token,
        expires_at,
        user: { id: user.id, display_name: user.display_name },
      },
    };
  }
  const guestBody = z.strictObject({
    display_name: displayName.optional(),
  });
  app.post(
    "/v1/sessions/guest",
    { schema: { body: schema(guestBody) } },
    async (q) => {
      check(settings.demoGuest, "PROVIDER_UNAVAILABLE", 503);
      const { display_name } = guestBody.parse(q.body);
      // Guests never claim a client-supplied identity, even with identical nicknames.
      return transaction(pool, async (db) =>
        issueSession(db, q.id, await createUser(db, display_name)),
      );
    },
  );
  const loginBody = guestBody.extend({ code: str });
  app.post(
    "/v1/sessions/wechat",
    { schema: { body: schema(loginBody) } },
    async (q) => {
      check(login, "PROVIDER_UNAVAILABLE", 503);
      const credentials = loginBody.parse(q.body);
      const { appId, subject } = await login(credentials.code);
      return transaction(pool, async (db) => {
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
          JSON.stringify([appId, subject]),
        ]);
        let user = (
          await db.query(
            "SELECT id,display_name,status FROM identities JOIN users ON users.id=user_id WHERE provider='wechat' AND app_id=$1 AND subject=$2",
            [appId, subject],
          )
        ).rows[0];
        if (!user) {
          user = await createUser(db, credentials.display_name);
          await db.query("INSERT INTO identities VALUES($1,'wechat',$2,$3)", [
            user.id,
            appId,
            subject,
          ]);
        }
        return issueSession(db, q.id, user);
      });
    },
  );
  function route(
    method: "GET" | "PATCH" | "POST" | "DELETE",
    path: string,
    body: z.ZodType | null,
    handler: (c: Context, q: FastifyRequest, t: string) => Promise<Result>,
  ) {
    // The token belongs in a POST body. Always revalidate this read, even on retry.
    const write = method !== "GET" && path !== "invites/preview";
    app.route({
      method,
      url: "/v1/" + path,
      schema: {
        security: [{ session: [] }],
        ...(body ? { body: schema(body) } : {}),
        ...(write
          ? {
              headers: {
                type: "object",
                required: ["idempotency-key"],
                properties: {
                  "idempotency-key": {
                    type: "string",
                    minLength: 1,
                    pattern: "\\S",
                    maxLength: 128,
                  },
                },
              },
            }
          : {}),
      },
      handler: async (q, r) => {
        const session = digest(
          /^Bearer (\S+)$/.exec(q.headers.authorization ?? "")?.[1] ?? "",
        );
        const params = Object.fromEntries(
          Object.entries(q.params as Record<string, string>).map(([k, v]) => {
            const parsed = id.safeParse(v);
            input(parsed.success, k);
            return [k, parsed.data] as const;
          }),
        );
        const t = params.id ?? "";
        if (!body && write)
          check(
            q.body === undefined ||
              z.strictObject({}).safeParse(q.body).success,
          );
        let draftReceipt: { scope: string; nonce: string } | undefined;
        const result = await transaction<Result>(pool, async (db) => {
          if (path === "trips" && !write)
            await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
          const user = (
            await db.query(
              "SELECT user_id FROM sessions JOIN users ON users.id=user_id WHERE token_digest=$1 AND revoked_at IS NULL AND expires_at>now() AND status='active'",
              [session],
            )
          ).rows[0]?.user_id;
          check(user, "SESSION_EXPIRED", 401);
          const scope = digest(
            JSON.stringify([
              user,
              method,
              path,
              params,
              path === "sessions/current" ? session : null,
              q.headers["idempotency-key"],
            ]),
          );
          const hash = digest(
            JSON.stringify([canonical(q.body), q.headers["if-match"]]),
          );
          const c = {
            db,
            user,
            request: q.id,
            token: "",
            inviteHours: settings.inviteHours,
            inviteUses: settings.inviteUses,
          };
          if (!write) return handler(c, q, t);
          await db.query(
            "SELECT pg_advisory_xact_lock(hashtextextended($1,1))",
            [scope],
          );
          await expireReceipts(db, scope);
          const old = (
            await db.query(
              "SELECT * FROM idempotency_records WHERE scope_digest=$1 FOR UPDATE",
              [scope],
            )
          ).rows[0];
          const nonce = old ? old.secret_nonce : randomUUID();
          c.token = createHmac("sha256", key)
            .update(scope + hash + (nonce ?? ""))
            .digest("base64url");
          let value: Result;
          if (old) {
            if (path === "trips/:id/leave") {
              const departed = await db.query(
                `SELECT FROM trips a JOIN trip_members m ON m.trip_id=a.id
                 WHERE a.id=$1 AND a.status='active' AND m.user_id=$2
                 AND m.membership_epoch=$3 AND NOT m.participating FOR UPDATE OF a,m`,
                [t, user, old.epoch],
              );
              check(
                departed.rowCount && old.actor_id === user && old.trip_id === t,
                "FORBIDDEN",
                403,
              );
              check(hash === old.request_digest, "IDEMPOTENCY_MISMATCH", 409);
              return {
                revision: old.result.revision,
                data: { released_count: old.result.data.released_count },
              };
            }
            if (path === "operations/:op_id/cancel")
              await operation(c, params.op_id);
            if (old.trip_id && !path.endsWith("/dissolve")) {
              const { me, a } = await load(db, old.trip_id, user);
              check(me?.membership_epoch === old.epoch, "FORBIDDEN", 403);
              if (old.result.secret)
                check(a.owner_id === user, "FORBIDDEN", 403);
            }
            if (
              path.startsWith("drafts") &&
              old.result.data.draft_id &&
              !old.operation_id
            )
              await allowDraft(db, user, old.result.data.draft_id);
            check(hash === old.request_digest, "IDEMPOTENCY_MISMATCH", 409);
            value = old.operation_id
              ? await replay(c, old.result, providers)
              : old.result;
          } else {
            value = await handler(c, q, t);
            await db.query(
              "INSERT INTO idempotency_records(scope_digest,request_digest,result,trip_id,epoch,actor_id,operation,resource_key,operation_id,secret_nonce) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
              [
                scope,
                hash,
                value,
                value.tripId,
                value.epoch,
                user,
                method + " " + path,
                JSON.stringify(params),
                value.operationId,
                nonce,
              ],
            );
          }
          if (
            path.startsWith("drafts") &&
            !value.operationId &&
            nonce &&
            !Object.hasOwn(value.data as object, "weather")
          )
            draftReceipt = { scope, nonce };
          if (value.secret)
            value.data = { ...(value.data as object), [value.secret]: c.token };
          return value;
        });
        if (
          path.startsWith("drafts") &&
          result.operationId &&
          result.status === 202
        ) {
          // P usually completes inline. The durable job is committed before any network call.
          await runOnce(pool, providers, result.operationId);
          const job = await transaction(pool, async (db) => {
            const sessionUser = (
              await db.query(
                "SELECT user_id FROM sessions JOIN users ON users.id=user_id WHERE token_digest=$1 AND revoked_at IS NULL AND expires_at>now() AND users.status='active'",
                [session],
              )
            ).rows[0]?.user_id;
            check(sessionUser, "SESSION_EXPIRED", 401);
            return (
              await operation(
                { db, user: sessionUser, request: q.id, token: "" },
                result.operationId!,
              )
            ).data as {
              status: string;
              result_ref: unknown;
              error_code: string;
            };
          });
          if (job.status === "succeeded") {
            result.status = method === "POST" ? 201 : 200;
            result.data = job.result_ref;
          } else if (job.status === "failed") {
            const code = job.error_code;
            const status =
              code === "AI_OUTPUT_INVALID"
                ? 502
                : code === "REVISION_CONFLICT"
                  ? 409
                  : 503;
            return r.code(status).send({
              request_id: q.id,
              revision: result.revision,
              error: {
                code,
                message: "需求理解未完成，可继续手动填写",
                retryable: false,
                draft_id: (result.data as { draft_id: string }).draft_id,
                operation_id: result.operationId,
              },
            });
          }
        }
        if (draftReceipt) {
          const draftResult = result.data as Awaited<
            ReturnType<typeof saveDraft>
          >;
          Object.assign(
            draftResult,
            await draftWeather(
              pool,
              providers,
              draftResult.draft_id,
              draftResult.revision,
              draftResult.trip,
            ),
          );
          // Store the first completed forecast with the original receipt. A
          // retry after a later edit must not re-query weather for old dates.
          const stored = await pool.query(
            `UPDATE idempotency_records SET result=CASE WHEN (result->'data') ? 'weather'
             THEN result ELSE jsonb_set(result,'{data}',$3::jsonb) END
             WHERE scope_digest=$1 AND secret_nonce=$2 RETURNING result->'data' AS data`,
            [draftReceipt.scope, draftReceipt.nonce, draftResult],
          );
          result.data = stored.rows[0]?.data ?? draftResult;
        }
        const { status = 200, data, revision } = result;
        if (status === 202 && result.operationId)
          r.header("Location", "/v1/operations/" + result.operationId);
        if (path.endsWith("/checklist")) {
          const etag = '"' + revision + '"';
          r.header("ETag", etag);
          if (q.headers["if-none-match"] === etag) return r.code(304).send();
        }
        return r
          .code(status)
          .send(
            status === 204 ? undefined : { request_id: q.id, data, revision },
          );
      },
    });
  }
  route("DELETE", "sessions/current", null, async ({ db }, q) => {
    await db.query(
      "UPDATE sessions SET revoked_at=now() WHERE token_digest=$1",
      [digest(q.headers.authorization!.slice(7))],
    );
    return { status: 204, data: null };
  });
  for (const edit of [true, false])
    route(
      edit ? "PATCH" : "POST",
      edit ? "drafts/:id" : "drafts",
      edit ? patch : draft,
      (c, q, t) =>
        prepareDraft(c, t, q.body, (id, v, input) =>
          enqueueParse(c, providers, id, v, input),
        ),
    );
  route("POST", "trips", create, async (c, q) => {
    const { db, user } = c,
      x = create.parse(q.body);
    const d = (
      await db.query(
        "SELECT * FROM drafts WHERE id=$1 AND user_id=$2 FOR UPDATE",
        [x.draft_id, user],
      )
    ).rows[0];
    check(d, "FORBIDDEN", 403);
    const pending = await db.query(
      "SELECT FROM operations WHERE draft_id=$1 AND module='P' AND input_revision=$2 AND status IN ('queued','running')",
      [d.id, d.revision],
    );
    check(!pending.rowCount, "DRAFT_PROCESSING", 409, d.revision);
    check(
      d.status === "open" && x.expected_revision === d.revision,
      "REVISION_CONFLICT",
      409,
      d.revision,
    );
    if (d.missing.length)
      throw new Failure("TRIP_INCOMPLETE", 422, d.revision, d.missing);
    const a = d.trip_data;
    input(
      x.mode !== "solo" || !a.planned_people || a.planned_people === 1,
      "mode",
      "trip.planned_people",
    );
    if (x.generate)
      return enqueueInitial(
        c,
        providers,
        d.id,
        d.revision,
        a,
        x.mode,
        x.display_name,
      );
    const plan = await initialPlan(c, x);
    const t = (
      await db.query(
        `INSERT INTO trips(draft_id,created_by,owner_id,mode,city,place_id,start_date,end_date,timezone,date_text,planned_people,activities,constraints)
 VALUES($1,$2,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [
          d.id,
          user,
          x.mode,
          a.city,
          a.place_id,
          a.start_date,
          a.end_date,
          a.timezone,
          a.date_text,
          x.mode === "solo" ? 1 : a.planned_people,
          a.activities ?? [],
          a.constraints ?? [],
        ],
      )
    ).rows[0].id;
    const { id: m, display_name } = (
      await db.query(
        `INSERT INTO trip_members(trip_id,user_id,role,display_name)
         SELECT $1,id,'owner',coalesce($3,left(display_name,24)) FROM users WHERE id=$2 RETURNING id,display_name`,
        [t, user, x.display_name ?? plan.display_name],
      )
    ).rows[0];
    await db.query("UPDATE drafts SET status='confirmed' WHERE id=$1", [d.id]);
    const item_ids = await saveInitialPlan(db, t, m, plan.rows);
    const revision = await event(
      c,
      t,
      m,
      "create",
      { preview_id: x.preview_id, item_ids },
      true,
    );
    return {
      status: 201,
      tripId: t,
      epoch: 1,
      revision,
      data: { trip_id: t, member_id: m, display_name, item_ids },
    };
  });
  const inviteBody = z.strictObject({ token: str });
  route("POST", "invites/preview", inviteBody, (c, q) =>
    previewInvite(c, inviteBody.parse(q.body).token),
  );
  const join = inviteBody.extend({
    confirm: z.literal(true),
    display_name: displayName.optional(),
  });
  route("POST", "invites/join", join, (c, q) => {
    const x = join.parse(q.body);
    return joinTrip(c, x.token, x.display_name);
  });
  route("PATCH", "trips/:id/members/me", renameMember, (c, q, t) =>
    rename(c, t, q.body),
  );
  for (const name of Object.keys(actions) as (keyof typeof actions)[]) {
    const revoke = name === "revoke",
      update = name === "update";
    route(
      revoke ? "DELETE" : update ? "PATCH" : "POST",
      "trips/:id" + (update ? "" : revoke ? "/invites/:invite_id" : "/" + name),
      revoke ? null : actions[name],
      async (c, q, t) => {
        if (!revoke) return mutate(c, t, name, q.body);
        const version = q.headers["if-match"];
        input(
          typeof version === "string" && /^(?:"\d+"|\d+)$/.test(version),
          "If-Match",
        );
        return mutate(
          c,
          t,
          name,
          { expected_revision: Number(version.replaceAll('"', "")) },
          id.parse((q.params as Record<string, string>).invite_id),
        );
      },
    );
  }
  for (const list of [true, false])
    route(
      "GET",
      "trips/:id" + (list ? "/checklist" : ""),
      null,
      async ({ db, user }, q, t) => {
        const { a, members, me, waiting } = await load(db, t, user);
        return {
          revision: a.revision,
          data: {
            trip: a,
            members,
            me,
            joined_people: members.length,
            can_manage: user === a.owner_id,
            ...(list
              ? await snapshot(db, t, me!.member_id, waiting)
              : {
                  operations: (
                    await db.query(
                      "SELECT id operation_id,module,status,deadline_at,input_revision FROM operations WHERE trip_id=$1 AND actor_id=$2 AND membership_epoch=$3 ORDER BY created_at DESC LIMIT 10",
                      [t, user, me!.membership_epoch],
                    )
                  ).rows,
                }),
          },
        };
      },
    );
  route("GET", "trips", null, async ({ db, user }, q) => {
    const { cursor, mode, limit } = z
      .strictObject({
        cursor: str.optional(),
        mode: z.enum(["solo", "group"]).optional(),
        limit: z.coerce.number().int().min(1).max(50).default(20),
      })
      .parse(q.query);
    const [time, last, extra] = cursor ? cursor.split("|") : [];
    if (cursor)
      input(
        extra === undefined &&
          z.iso.datetime().safeParse(time).success &&
          id.safeParse(last).success,
        "cursor",
      );
    const rows = (
      await db.query(
        `SELECT t.id trip_id,t.city,t.mode,t.revision,m.id member_id,t.planned_people-(SELECT count(*)::int FROM trip_members WHERE trip_id=t.id AND participating) waiting,
 to_char(t.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') stamp FROM trips t JOIN trip_members m ON t.id=m.trip_id
 WHERE m.user_id=$1 AND m.participating AND t.status='active' AND ($2::text IS NULL OR t.mode=$2)
 AND ($3::timestamptz IS NULL OR (t.updated_at,t.id)<($3,$4::uuid)) ORDER BY t.updated_at DESC,t.id DESC LIMIT $5`,
        [user, mode, time, last, limit + 1],
      )
    ).rows;
    const items = [];
    for (const row of rows.slice(0, limit))
      items.push({
        ...row,
        progress: (await snapshot(db, row.trip_id, row.member_id, row.waiting))
          .progress,
      });
    const end = items.at(-1);
    return {
      data: {
        items,
        next_cursor: rows.length > limit ? end.stamp + "|" + end.trip_id : null,
      },
    };
  });
  const param = (q: FastifyRequest, k: string) =>
    id.parse((q.params as Record<string, string>)[k]);
  const base = "trips/:id/";
  route("POST", base + "share-proposals", proposal, (c, q, t) =>
    proposals(c, t, q.body),
  );
  route("GET", base + "share-proposals", null, (c, q, t) => proposals(c, t));
  route("POST", base + "share-proposals/:pid/votes", vote, (c, q, t) =>
    proposals(c, t, q.body, param(q, "pid")),
  );
  route("GET", "operations/:op_id", null, (c, q) =>
    operation(c, param(q, "op_id")),
  );
  route("POST", "operations/:op_id/cancel", null, (c, q) =>
    operation(c, param(q, "op_id"), true),
  );
  for (const name of ["generate", "checks"]) {
    route(
      "POST",
      base + name,
      name === "generate" ? generateBody : checkBody,
      (c, q, t) => {
        return enqueue(
          c,
          providers,
          t,
          name === "generate" ? "G" : "C",
          q.body,
        );
      },
    );
  }
  route("GET", base + "checks/:run_id", null, (c, q, t) =>
    checks(c, t, param(q, "run_id")),
  );
  route("POST", base + "suggestions/:sid/decisions", decision, (c, q, t) =>
    checks(c, t, param(q, "sid"), q.body),
  );
  route("GET", base + "generation-previews/:pid", null, (c, q, t) =>
    preview(c, t, param(q, "pid")),
  );
  route(
    "POST",
    base + "generation-previews/:pid/apply",
    previewBody,
    (c, q, t) => preview(c, t, param(q, "pid"), q.body),
  );
  return app;
}
