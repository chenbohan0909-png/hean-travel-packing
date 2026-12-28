import { Db, fingerprint } from "../../adapters/db";
import { localPreview } from "../../adapters/localPreview";
import { Module, Providers } from "../../adapters/providers";
import { check } from "../../contracts/manual";
import { checkBody, generateBody } from "../../contracts/phase";
import { model } from "../../checks/route";
import { Context, load, Result } from "../trips/service";
import { context, view, View } from "../suggestions/projection";
import { history } from "../suggestions/preview";
import { known, ParseInput } from "../../skills/understand-trip";
import { draftLocation } from "./weather";
import { latestGeneration } from "../drafts/plan";
import { skillVersion } from "../../skills/travel-packing";
import rules from "../../skills/travel-packing/references/rules.json";

const ruleHash = fingerprint(rules);
const tools = {
  weather: "3",
  projection: "3",
  gaps: "3",
  reconcile: "C-r3",
  calendar: "1",
};
export function configHash(p: Providers) {
  return fingerprint([
    p.complete === localPreview ? "local-rules" : model,
    skillVersion,
    ruleHash,
    tools,
    "v1.3",
    "prompt-1",
    p.configId,
    !!p.weather,
    !!p.complete,
  ]);
}
export type Job = {
  id: string;
  module: Module;
  actor_id: string;
  trip_id: string;
  draft_id: string;
  membership_epoch: number;
  request_id: string;
  input_revision: number;
  context_digest: string;
  config_digest: string;
  lease_id: string;
  deadline_at: Date;
  input: {
    v: View;
    base: Awaited<ReturnType<typeof history>>;
    previewOnly: boolean;
    parse: ParseInput;
    initial?: {
      mode: "solo" | "group";
      display_name?: string;
      trip: ReturnType<typeof known>;
      location: View["location"];
    };
  };
};
async function create(
  c: Context,
  p: Providers,
  module: Module,
  id: string,
  revision: number,
  ctx: string,
  input: Partial<Job["input"]>,
  epoch?: number,
) {
  const isDraft = module === "P" || !!input.initial;
  const t = isDraft ? null : id,
    d = isDraft ? id : null;
  const job = (
    await c.db.query<Job>(
      `INSERT INTO operations(actor_id,trip_id,draft_id,membership_epoch,request_id,module,input_revision,context_digest,config_digest,input,deadline_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,clock_timestamp()+interval '3 minutes') RETURNING *`,
      [
        c.user,
        t,
        d,
        epoch,
        c.request,
        module,
        revision,
        ctx,
        configHash(p),
        input,
      ],
    )
  ).rows[0];
  await c.db.query(
    `INSERT INTO ai_runs(operation_id,trip_id,draft_id,request_id,module,input_revision,model,prompt_version,schema_version,skill_version,tool_versions,rule_hash,status)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,'v1.3',$9,$10,$11,'queued')`,
    [
      job.id,
      t,
      d,
      c.request,
      module,
      revision,
      p.complete === localPreview ? "local-rules" : model,
      module + "-1",
      module === "P" ? "understand-trip-1" : skillVersion,
      tools,
      module === "P" ? null : ruleHash,
    ],
  );
  return job;
}
export function ticket(job: Job, reused = false): Result {
  return {
    status: 202,
    tripId: job.trip_id ?? undefined,
    epoch: job.membership_epoch,
    revision: job.input_revision,
    operationId: job.id,
    data: {
      operation_id: job.id,
      trip_id: job.trip_id ?? undefined,
      draft_id: job.draft_id ?? undefined,
      poll_url: "/v1/operations/" + job.id,
      reused,
    },
  };
}
export async function enqueueParse(
  c: Context,
  p: Providers,
  id: string,
  v: number,
  input: ParseInput,
) {
  return ticket(
    await create(c, p, "P", id, v, fingerprint(input), { parse: input }),
  );
}
// Caller holds the draft lock. No trip, membership, or invitation exists here.
export async function enqueueInitial(
  c: Context,
  p: Providers,
  id: string,
  revision: number,
  data: ParseInput["data"],
  mode: "solo" | "group",
  display_name?: string,
): Promise<Result> {
  const location = draftLocation(data);
  check(location, "TRIP_INCOMPLETE", 422, revision);
  const initial = {
    location,
    trip: known(mode === "solo" ? { ...data, planned_people: 1 } : data),
    mode,
    display_name,
  };
  const ctx = fingerprint(initial);
  const busy = (
    await c.db.query<Job>(
      `SELECT * FROM operations WHERE draft_id=$1 AND input_revision=$2 AND module='G'
     AND status IN ('queued','running','uncertain')`,
      [id, revision],
    )
  ).rows[0];
  if (busy) {
    check(
      busy.actor_id === c.user && busy.context_digest === ctx,
      "DRAFT_PROCESSING",
      409,
      revision,
    );
    return ticket(busy, true);
  }
  if (!p.complete)
    return {
      revision,
      data: {
        draft_id: id,
        mode,
        items: [],
        generation_error: "PROVIDER_UNAVAILABLE",
      },
    };
  return ticket(await create(c, p, "G", id, revision, ctx, { initial }));
}
export async function enqueue(
  c: Context,
  p: Providers,
  t: string,
  module: "G" | "C",
  body: unknown,
): Promise<Result> {
  const { db, user } = c,
    access = await load(db, t, user),
    m = access.me!;
  const v = access.a.revision;
  const x = (module === "G" ? generateBody : checkBody).parse(body);
  check(x.expected_revision === v, "REVISION_CONFLICT", 409, v);
  check(p.complete, "PROVIDER_UNAVAILABLE", 503);
  const ctx = context(access),
    epoch = m.membership_epoch,
    config = configHash(p);
  const data = await view(db, access);
  if (module === "G") {
    const busy = (
      await db.query<Job>(
        "SELECT * FROM operations WHERE trip_id=$1 AND module='G' AND status IN ('queued','running','uncertain') LIMIT 1",
        [t],
      )
    ).rows[0];
    if (busy) {
      check(
        busy.actor_id === user && busy.membership_epoch === epoch,
        "REVISION_CONFLICT",
        409,
        v,
      );
      return ticket(busy, true);
    }
    const previewOnly = generateBody.parse(body).preview_only;
    const base = await history(db, t, m.member_id);
    check(
      !base.some((i) => !i.archived) || previewOnly,
      "PREVIEW_CONFLICT",
      409,
      v,
    );
    return ticket(
      await create(c, p, "G", t, v, ctx, { v: data, base, previewOnly }, epoch),
    );
  }
  // A trip lock serializes equivalent requests from different idempotency keys.
  const visibility = fingerprint([
    data.members,
    data.items.map((i) => i.item_id),
  ]);
  const args = [t, user, epoch, visibility, v, ctx, config];
  await db.query(
    `UPDATE check_reuse r SET status='inactive' FROM operations o
 WHERE r.trip_id=$1 AND r.operation_id=o.id AND r.status='active' AND o.status='succeeded'
 AND (r.valid_until<=clock_timestamp() OR r.revision<>$2)`,
    [t, v],
  );
  const found = (
    await db.query<Job & { status: string; result_ref: object }>(
      `SELECT o.* FROM check_reuse r JOIN operations o ON o.id=r.operation_id
 WHERE r.trip_id=$1 AND r.actor_id=$2 AND r.membership_epoch=$3 AND r.visibility_digest=$4
 AND r.revision=$5 AND r.context_digest=$6 AND (r.config_digest=$7 OR o.status='uncertain') AND r.status='active'
 ORDER BY o.created_at DESC LIMIT 1`,
      args,
    )
  ).rows[0];
  if (found) {
    const r = ticket(found, true);
    if (found.status === "succeeded") {
      r.status = 200;
      r.data = {
        ...(r.data as object),
        ...found.result_ref,
        new_suggestion_ids: [],
      };
    }
    return r;
  }
  const job = await create(c, p, "C", t, v, ctx, { v: data }, epoch);
  await db.query(
    `INSERT INTO check_reuse(trip_id,actor_id,membership_epoch,visibility_digest,revision,context_digest,config_digest,operation_id,valid_until,status)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'active')`,
    [...args, job.id, job.deadline_at],
  );
  return ticket(job);
}
export async function allowDraft(db: Db, user: string, draftId: string) {
  const linked = (
    await db.query("SELECT id FROM trips WHERE draft_id=$1", [draftId])
  ).rows[0];
  if (linked) {
    const { me } = await load(db, linked.id, user);
    check(me?.membership_epoch === 1, "FORBIDDEN", 403);
  }
}
async function verifyPreview(c: Context, job: Job) {
  if (job.draft_id && job.module === "G") {
    const latest = await latestGeneration(c, job.draft_id, job.input_revision);
    check(latest?.id === job.id && latest.fresh, "PREVIEW_EXPIRED", 409);
  }
}
export async function operation(
  c: Context,
  id: string,
  cancel = false,
): Promise<Result> {
  const { db, user } = c;
  const job = (
    await db.query<Job>(
      "SELECT * FROM operations WHERE id=$1 AND actor_id=$2",
      [id, user],
    )
  ).rows[0];
  check(job, "FORBIDDEN", 403);
  if (job.draft_id) await allowDraft(db, user, job.draft_id);
  if (job.trip_id) {
    const { me } = await load(db, job.trip_id, user);
    check(me?.membership_epoch === job.membership_epoch, "FORBIDDEN", 403);
  }
  if (cancel)
    await db.query(
      "UPDATE operations SET status='cancelled' WHERE id=$1 AND status IN ('queued','running')",
      [id],
    );
  const data = (
    await db.query(
      `SELECT o.id operation_id,o.module,o.status,o.deadline_at,o.result_ref,o.error_code,o.input_revision,
 r.degraded_tools,w.status weather_status,w.detail,w.source FROM operations o JOIN ai_runs r ON o.id=r.operation_id
 LEFT JOIN weather_snapshots w ON r.weather_id=w.id AND w.expires_at>clock_timestamp() WHERE o.id=$1`,
      [id],
    )
  ).rows[0];
  if (data.status === "succeeded") await verifyPreview(c, job);
  if (data.module !== "P" && !data.weather_status && data.result_ref) {
    delete data.result_ref.weather_note;
    if (data.module === "C") data.result_ref.new_suggestion_ids = [];
  }
  return {
    tripId: job.trip_id ?? undefined,
    epoch: job.membership_epoch,
    data,
  };
}
export async function replay(c: Context, old: Result, p: Providers) {
  const job = (
    await c.db.query(
      `SELECT o.*, w.expires_at>clock_timestamp() AS weather_current
      FROM operations o JOIN ai_runs r ON r.operation_id=o.id
      LEFT JOIN weather_snapshots w ON w.id=r.weather_id
      WHERE o.id=$1 AND o.actor_id=$2`,
      [old.operationId, c.user],
    )
  ).rows[0];
  check(job, "FORBIDDEN", 403);
  if (job.draft_id) await allowDraft(c.db, c.user, job.draft_id);
  if (job.status === "succeeded") await verifyPreview(c, job);
  if (job.module === "C") {
    const { a } = await load(c.db, job.trip_id, c.user);
    check(
      a.revision === job.input_revision,
      "REVISION_CONFLICT",
      409,
      a.revision,
    );
    if (job.status === "succeeded") {
      const valid = await c.db.query(
        "SELECT FROM check_reuse WHERE operation_id=$1 AND config_digest=$2 AND status='active' AND valid_until>clock_timestamp()",
        [job.id, configHash(p)],
      );
      check(valid.rowCount, "STALE_SUGGESTION", 409, a.revision);
    }
  }
  if (job.status === "succeeded" && job.module === "P")
    return {
      ...old,
      status: job.input_revision === 0 ? 201 : 200,
      data: job.result_ref,
    };
  if (job.module === "G" && job.result_ref && !job.weather_current) {
    delete job.result_ref.weather_note;
  }
  if (job.status === "succeeded")
    return {
      ...old,
      status: 200,
      data: {
        ...(old.data as object),
        ...job.result_ref,
        reused: true,
        ...(job.module === "C" ? { new_suggestion_ids: [] } : {}),
      },
    };
  return {
    ...old,
    data: {
      ...(old.data as object),
      status: job.status,
      error_code: job.error_code,
    },
  };
}
// A live or unresolved operation must never lose its link to the original key.
// The request path holds the scope lock; background collection skips busy rows.
export async function expireReceipts(db: Db, scope?: string) {
  await db.query(
    `DELETE FROM idempotency_records WHERE scope_digest IN (
    SELECT r.scope_digest FROM idempotency_records r
    WHERE r.expires_at <= now() AND ${scope ? "r.scope_digest=$1" : "true"}
      AND NOT EXISTS (SELECT FROM operations o WHERE o.id=r.operation_id
                      AND o.status IN ('queued','running','uncertain'))
    ORDER BY r.expires_at LIMIT 100 FOR UPDATE OF r ${scope ? "" : "SKIP LOCKED"}
  )`,
    scope ? [scope] : [],
  );
}
export async function recover(db: Db) {
  await expireReceipts(db);
  await db.query(`UPDATE operations SET status=CASE WHEN sent_at IS NOT NULL THEN 'uncertain'
 WHEN deadline_at<=clock_timestamp() THEN 'timed_out' ELSE 'queued' END,
 error_code=CASE WHEN sent_at IS NOT NULL THEN 'RESULT_UNKNOWN' WHEN deadline_at<=clock_timestamp() THEN 'TIMEOUT' END,lease_id=NULL,lease_until=NULL
 WHERE (status='running' AND lease_until<=clock_timestamp()) OR (status IN ('queued','running') AND deadline_at<=clock_timestamp())`);
  await db.query(
    "UPDATE share_proposals SET status='expired' WHERE status='pending' AND expires_at<=clock_timestamp()",
  );
  await db.query(
    "UPDATE ai_runs r SET status='queued' FROM operations o WHERE r.operation_id=o.id AND o.status='queued' AND r.status='running'",
  );
}
export async function claim(db: Db, id?: string) {
  await recover(db);
  const job = (
    await db.query<Job>(
      `UPDATE operations SET status='running',attempt=attempt+1,lease_id=gen_random_uuid(),
 lease_until=least(clock_timestamp()+interval '110 seconds',deadline_at)
 WHERE id=(SELECT id FROM operations WHERE status='queued' AND ($1::uuid IS NULL OR id=$1)
 ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`,
      [id],
    )
  ).rows[0];
  if (job)
    await db.query(
      "UPDATE ai_runs SET status='running' WHERE operation_id=$1",
      [job.id],
    );
  return job;
}
