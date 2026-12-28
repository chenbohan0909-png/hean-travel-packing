import { Pool } from "pg";
import { Db, transaction, fingerprint } from "../../adapters/db";
import { Providers } from "../../adapters/providers";
import { weather, draftWeather, abortable } from "./weather";
import { check, Failure, validText } from "../../contracts/manual";
import { claim, configHash, Job } from "./queue";
import { Context, load } from "../trips/service";
import { saveDraft } from "../drafts/service";
import { context, mapSuggestions, project } from "../suggestions/projection";
import { saveChecks } from "../suggestions/service";
import { candidates, saveGeneration } from "../suggestions/preview";
import { parse, prompt } from "../../skills/understand-trip";
import { retrieve } from "../../skills/travel-packing";
import { model, route } from "../../checks/route";
import { generate } from "../../demo";

type Audit = {
  stage: string;
  degraded: string[];
  retrieved: string[] | null;
  projection?: string;
  refs?: unknown;
  usage?: object;
  providerId?: string;
  weatherId?: string;
};
async function audit(db: Db, j: Job, a: Audit, failed = false) {
  const run = (
    await db.query(
      `UPDATE ai_runs SET degraded_tools=$2,retrieved_ids=$3,projection_digest=$4,reference_map=$5,
 usage=$6,weather_id=$7,failure_stage=$8 WHERE operation_id=$1 RETURNING id`,
      [
        j.id,
        a.degraded,
        a.retrieved,
        a.projection,
        a.refs,
        a.usage,
        a.weatherId,
        failed ? a.stage : null,
      ],
    )
  ).rows[0];
  return run.id as string;
}
// Lock the business resource before the job, both at dispatch and at commit.
async function guard(db: Db, j: Job) {
  const actor = await db.query(
    "SELECT FROM users WHERE id=$1 AND status='active' FOR SHARE",
    [j.actor_id],
  );
  check(actor.rowCount, "FORBIDDEN", 403);
  if (j.draft_id) {
    const draft = (
      await db.query(
        "SELECT * FROM drafts WHERE id=$1 AND user_id=$2 AND status='open' FOR UPDATE",
        [j.draft_id, j.actor_id],
      )
    ).rows[0];
    check(draft?.revision === j.input_revision, "REVISION_CONFLICT", 409);
  } else {
    const access = await load(db, j.trip_id, j.actor_id);
    check(access.me!.membership_epoch === j.membership_epoch, "FORBIDDEN", 403);
    if (j.module === "G")
      check(context(access) === j.context_digest, "PREVIEW_EXPIRED", 409);
    else
      check(access.a.revision === j.input_revision, "REVISION_CONFLICT", 409);
  }
  const lock = await db.query(
    `SELECT FROM operations WHERE id=$1 AND lease_id=$2 AND status='running' AND lease_until>clock_timestamp() AND deadline_at>clock_timestamp() FOR UPDATE`,
    [j.id, j.lease_id],
  );
  check(lock.rowCount, "LEASE_LOST", 409);
}
type Commit = (db: Db, c: Context, run: string) => Promise<object>;
export async function runOnce(pool: Pool, p: Providers, id?: string) {
  const j = await transaction(pool, (db) => claim(db, id));
  if (!j) return false;
  const a: Audit = { stage: "config", degraded: [], retrieved: null };
  let dispatchFailure: unknown,
    unknownResult = false;
  const knowledge: typeof retrieve = (s) => {
    try {
      const hits = (p.retrieve ?? retrieve)(s);
      a.retrieved = hits.map((h) => h.id);
      return hits;
    } catch {
      a.degraded.push("knowledge");
      return [];
    }
  };
  const complete = async (modelName: string, system: string, user: string) => {
    try {
      a.stage = "dispatch";
      a.projection = fingerprint(JSON.parse(user));
      await transaction(pool, async (db) => {
        await guard(db, j);
        if (p.budget) {
          check(
            p.budget.batch.trim() &&
              Number.isSafeInteger(p.budget.limit) &&
              p.budget.limit > 0,
            "BUDGET_EXHAUSTED",
            503,
          );
          const result = await db.query(
            `INSERT INTO provider_budget VALUES($1,1) ON CONFLICT(batch_id) DO UPDATE SET used=provider_budget.used+1 WHERE provider_budget.used<$2`,
            [p.budget.batch, p.budget.limit],
          );
          check(result.rowCount, "BUDGET_EXHAUSTED", 503);
        }
        const result = await db.query(
          "UPDATE operations SET sent_at=clock_timestamp(),dispatched_batch=$2 WHERE id=$1 AND sent_at IS NULL",
          [j.id, p.budget?.batch],
        );
        check(result.rowCount, "LEASE_LOST", 409);
        await audit(db, j, a);
      });
      a.stage = "model";
      const signal = AbortSignal.timeout(
        Math.max(
          1,
          Math.min(p.timeoutMs ?? 30000, +j.deadline_at - Date.now()),
        ),
      );
      const response = await abortable(
        p.complete!({
          module: j.module,
          model: modelName,
          system,
          user,
          signal,
        }),
        signal,
      );
      a.providerId = response.providerId;
      a.usage = response.usage;
      a.stage = "output";
      check(validText(response.text), "AI_OUTPUT_INVALID", 502);
      return response.text;
    } catch (e) {
      dispatchFailure = e;
      unknownResult = a.stage === "model" && !(e instanceof Failure);
      throw e;
    }
  };
  try {
    check(
      p.complete && j.config_digest === configHash(p),
      "PROVIDER_UNAVAILABLE",
      503,
    );
    let commit: Commit;
    if (j.module === "P") {
      const x = j.input.parse;
      a.stage = "input";
      const request = prompt(x);
      const parsed = parse(
        x,
        await complete(model, request.system, request.user),
      );
      const outlook = await draftWeather(
        pool,
        p,
        j.draft_id,
        j.input_revision,
        parsed.data,
      );
      commit = async (db) => {
        const draft = (
          await db.query(
            "SELECT destination_prompted FROM drafts WHERE id=$1",
            [j.draft_id],
          )
        ).rows[0];
        return {
          ...(await saveDraft(
            db,
            j.draft_id,
            parsed.data,
            x.clarification,
            draft.destination_prompted,
            parsed,
          )),
          ...outlook,
        };
      };
    } else {
      await transaction(pool, (db) => guard(db, j));
      a.stage = "weather";
      const initial = j.input.initial;
      const source = initial ?? j.input.v;
      const w = await weather(pool, p, source.location, j, (db) =>
        guard(db, j),
      );
      a.weatherId = w.id;
      if (w.value.status === "unavailable") a.degraded.push("weather");
      const common = {
        actor: j.actor_id,
        tripId: j.trip_id ?? j.draft_id,
        revision: j.input_revision,
        request_id: j.request_id,
        now: new Date().toISOString(),
        timezone: source.location.timezone,
      };
      const tools = {
        complete,
        knowledge,
        getWeather: async () => w.value,
        stillAuthorized: async () => {
          // This read only rejects early. The final guard also locks the row before writing.
          try {
            await transaction(pool, (db) => guard(db, j));
            return true;
          } catch (e) {
            dispatchFailure = e;
            return false;
          }
        },
      };
      a.stage = "input";
      if (j.module === "G") {
        const { response } = await generate(
          { ...common, action: "generate" },
          {
            ...tools,
            readConfirmedTrip: async () => ({
              trip: source.trip,
              revision: j.input_revision,
            }),
          },
        );
        if (dispatchFailure) throw dispatchFailure;
        check(response.data, "AI_OUTPUT_INVALID", 502);
        const rows = candidates(response.data.items);
        const note = response.data.weather_note;
        commit = async (db, c) => {
          check(+w.expires > Date.now(), "PREVIEW_EXPIRED", 409);
          if (initial)
            return {
              draft_id: j.draft_id,
              preview_id: j.id,
              revision: j.input_revision,
              mode: initial.mode,
              display_name: initial.display_name,
              expires_at: w.expires,
              weather: w.value,
              weather_note: note,
              items: rows.map((i) => ({
                ...i,
                selected: i.priority !== "optional",
              })),
            };
          return {
            ...(await saveGeneration(
              c,
              j.trip_id,
              j.id,
              j.input_revision,
              j.input.base,
              rows,
              j.input.previewOnly,
              w.expires,
            )),
            weather_note: note,
          };
        };
      } else {
        const v = j.input.v;
        v.weatherKey = fingerprint(w.value);
        const projection = project(v);
        a.refs = { people: projection.people, items: projection.refs };
        const { response } = await route(
          { ...common, action: "check" },
          { ...tools, readChecklist: async () => projection.f },
        );
        if (dispatchFailure) throw dispatchFailure;
        if (!response.data) {
          a.stage = response.error?.code ?? "output";
          throw ["reconcile", "computeGaps", "input"].includes(a.stage)
            ? new Failure("CHECK_TOOL_FAILED", 503)
            : new Failure("AI_OUTPUT_INVALID", 502);
        }
        const suggestions = mapSuggestions(
          v,
          projection,
          response.data.suggestions,
        );
        commit = async (db, c, run) => {
          check(+w.expires > Date.now(), "STALE_SUGGESTION", 409);
          const added = await saveChecks(
            db,
            j.trip_id,
            run,
            v,
            suggestions,
            j.actor_id,
            j.membership_epoch,
          );
          await db.query(
            "UPDATE check_reuse SET status=$2,weather_digest=$4,valid_until=least($3,clock_timestamp()+interval '5 minutes') WHERE operation_id=$1",
            [
              j.id,
              a.degraded.length ? "inactive" : "active",
              w.expires,
              v.weatherKey,
            ],
          );
          return {
            run_id: run,
            new_suggestion_ids: added,
            url: "/v1/trips/" + j.trip_id + "/checks/" + run,
            meta: {
              degraded_tools: a.degraded,
              warnings: a.degraded.map((x) =>
                x === "weather" ? "天气未获取" : "知识未加载",
              ),
            },
          };
        };
      }
    }
    a.stage = "commit";
    await transaction(pool, async (db) => {
      await guard(db, j);
      if (a.weatherId) {
        const current = await db.query(
          `SELECT FROM weather_snapshots w WHERE w.id=$1 AND w.expires_at>clock_timestamp()
 AND NOT EXISTS(SELECT FROM weather_snapshots newer WHERE newer.trip_id=w.trip_id AND newer.fetched_at>w.fetched_at
 AND (newer.status,newer.detail,newer.source) IS DISTINCT FROM (w.status,w.detail,w.source))`,
          [a.weatherId],
        );
        check(
          current.rowCount,
          j.module === "G" ? "PREVIEW_EXPIRED" : "STALE_SUGGESTION",
          409,
        );
      }
      const run = await audit(db, j, a);
      const ref = await commit(
        db,
        { db, user: j.actor_id, request: j.request_id, token: "" },
        run,
      );
      const result = await db.query(
        `UPDATE operations SET status='succeeded',result_ref=$2,provider_request_id=$3 WHERE id=$1 AND lease_until>clock_timestamp()`,
        [j.id, ref, a.providerId],
      );
      check(result.rowCount, "LEASE_LOST", 409);
    });
  } catch (e) {
    const code = unknownResult
      ? "RESULT_UNKNOWN"
      : e instanceof Failure
        ? e.code
        : a.stage === "output"
          ? "AI_OUTPUT_INVALID"
          : "CHECK_TOOL_FAILED";
    await transaction(pool, async (db) => {
      const updated = await db.query(
        `UPDATE operations SET status=$3,error_code=$4,provider_request_id=$5
 WHERE id=$1 AND lease_id=$2 AND status='running' AND lease_until>clock_timestamp()`,
        [
          j.id,
          j.lease_id,
          unknownResult ? "uncertain" : "failed",
          code,
          a.providerId,
        ],
      );
      if (updated.rowCount) await audit(db, j, a, true);
    });
  }
  return true;
}

export function startWorker(pool: Pool, providers: Providers) {
  let stopped = false;
  let timer: NodeJS.Timeout;
  let running: Promise<void>;
  const tick = async () => {
    let found = false;
    try {
      found = await runOnce(pool, providers);
    } catch {
      console.error("任务队列暂不可用");
    }
    if (!stopped)
      timer = setTimeout(
        () => {
          running = tick();
        },
        found ? 0 : 500,
      );
  };
  running = tick();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}
