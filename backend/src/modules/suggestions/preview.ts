import { randomUUID } from "node:crypto";
import { z } from "zod";
import { normalizeItemName } from "../../checks/checks";
import { check, op, qty, str, validText } from "../../contracts/manual";
import { previewBody } from "../../contracts/phase";
import { Db } from "../../adapters/db";
import { Context, event, load, Result } from "../trips/service";
import { apply } from "../checklist/service";
import { context } from "./projection";

const candidate = z.object({
  name: str,
  unit: str,
  scope: z.enum(["personal", "shared"]),
  priority: z.enum(["required", "recommended", "optional"]),
  quantity: qty,
  reason: z.string().trim().min(1).max(1000).refine(validText),
});
export type Candidate = z.infer<typeof candidate> & { candidate_id: string };
function bundleChargers(items: z.infer<typeof candidate>[]) {
  const charger = /^(?:手机)?(?:充电器|充电头|充电插头|电源适配器|充电器套装)(?:[（(]?含?(?:和|及|与|、|[+＋/])?(?:手机)?(?:数据线|充电线)[）)]?)?$/;
  const cable = /^(?:手机)?(?:数据线|充电线|充电数据线)$/;
  const key = (name: string) => name.replace(/\s/g, "");
  if (!items.some(i => charger.test(key(i.name)))) return items;
  if (items.filter(i => charger.test(key(i.name)) || cable.test(key(i.name))).length < 2) return items;
  const output: typeof items = [];
  const rank = { required: 2, recommended: 1, optional: 0 };
  for (const item of items) {
    const name = key(item.name);
    if (!charger.test(name) && !cable.test(name)) {
      output.push(item);
      continue;
    }
    const kit = "充电器（含充电线）";
    const prev = output.find(i => i.name === kit);
    if (!prev) output.push({...item, name: kit, unit: "套"});
    else {
      prev.quantity = Math.max(prev.quantity, item.quantity);
      if (item.scope === "personal") prev.scope = "personal";
      if (rank[item.priority] > rank[prev.priority]) prev.priority = item.priority;
      prev.reason = "手机充电，带齐充电头和充电线";
    }
  }
  return output;
}
export const candidates = (input: unknown) =>
  bundleChargers(z
    .array(candidate)
    .min(1)
    .max(100)
    .parse(input))
    .map((i) => ({ ...i, candidate_id: randomUUID() }));
export async function history(db: Db, t: string, member: string) {
  return (
    await db.query<{
      name: string;
      unit: string;
      scope: string;
      target_qty: number;
      archived: boolean;
    }>(
      `SELECT name,unit,scope,target_qty,archived_at IS NOT NULL archived FROM items i
 WHERE trip_id=$1 AND (audience='all' OR EXISTS (SELECT FROM item_audience a JOIN trip_members m ON a.member_id=m.id AND m.membership_epoch=a.membership_epoch WHERE a.item_id=i.id AND a.member_id=$2))`,
      [t, member],
    )
  ).rows;
}
type History = Awaited<ReturnType<typeof history>>;
function compare(base: History, now: History, rows: Candidate[]) {
  const additions: Candidate[] = [],
    skipped: Candidate[] = [],
    conflicts: Candidate[] = [];
  for (const row of rows) {
    const key = normalizeItemName(row.name);
    const matches = [...base, ...now].filter(
      (i) => normalizeItemName(i.name) === key,
    );
    const duplicates = rows.filter((i) => normalizeItemName(i.name) === key);
    if (
      duplicates.some(
        (i) =>
          i.unit !== row.unit ||
          i.scope !== row.scope ||
          i.quantity !== row.quantity,
      )
    )
      conflicts.push(row);
    else if (duplicates[0] !== row) skipped.push(row);
    else if (
      matches.some(
        (i) =>
          i.archived ||
          i.unit !== row.unit ||
          i.scope !== row.scope ||
          i.target_qty !== row.quantity,
      )
    )
      conflicts.push(row);
    else if (matches.length) skipped.push(row);
    else additions.push(row);
  }
  return { additions, skipped, conflicts };
}
async function insert(
  c: Context,
  t: string,
  m: string,
  epoch: number,
  v: number,
  rows: Candidate[],
) {
  const changes = rows.map((i) => ({
    ...op.parse({
      op: "add_item",
      name: i.name,
      scope: i.scope,
      unit: i.unit,
      target_qty: i.quantity,
      priority: i.priority,
    }),
    reason: i.reason,
  }));
  const result = await apply(c.db, t, m, epoch, changes, v, "generation");
  return {
    revision: await event(c, t, m, "generate", result.delta),
    item_ids: [...result.changed],
  };
}
export async function saveGeneration(
  c: Context,
  t: string,
  operation: string,
  v: number,
  base: History,
  rows: Candidate[],
  previewOnly: boolean,
  expires: Date,
) {
  const { db, user } = c,
    access = await load(db, t, user),
    m = access.me!;
  const now = await history(db, t, m.member_id);
  const diff = compare(base, now, rows);
  if (
    !previewOnly &&
    v === access.a.revision &&
    !now.length &&
    !diff.conflicts.length
  ) {
    return {
      trip_id: t,
      ...(await insert(
        c,
        t,
        m.member_id,
        m.membership_epoch,
        v,
        diff.additions,
      )),
      url: "/v1/trips/" + t + "/checklist",
    };
  }
  const preview = (
    await db.query(
      `INSERT INTO generation_previews(trip_id,operation_id,actor_id,membership_epoch,base_revision,compared_revision,context_digest,candidate_rows,diff,expires_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [
        t,
        operation,
        user,
        m.membership_epoch,
        v,
        access.a.revision,
        context(access),
        { base, rows },
        diff,
        expires,
      ],
    )
  ).rows[0];
  return {
    preview_id: preview.id,
    url: "/v1/trips/" + t + "/generation-previews/" + preview.id,
  };
}
export async function preview(
  c: Context,
  t: string,
  pid: string,
  body?: unknown,
): Promise<Result> {
  const { db, user } = c,
    access = await load(db, t, user),
    m = access.me!,
    v = access.a.revision;
  const p = (
    await db.query(
      `SELECT p.* FROM generation_previews p JOIN ai_runs r ON r.operation_id=p.operation_id JOIN weather_snapshots w ON w.id=r.weather_id
 WHERE p.id=$1 AND p.trip_id=$2 AND p.actor_id=$3 AND p.membership_epoch=$4 AND p.status='pending' AND p.expires_at>clock_timestamp()
 AND NOT EXISTS (SELECT FROM weather_snapshots other WHERE other.trip_id=p.trip_id AND other.fetched_at>w.fetched_at AND other.expires_at>clock_timestamp()
 AND (other.status,other.detail,other.source) IS DISTINCT FROM (w.status,w.detail,w.source)) FOR UPDATE OF p`,
      [pid, t, user, m.membership_epoch],
    )
  ).rows[0];
  check(p && p.context_digest === context(access), "PREVIEW_EXPIRED", 409, v);
  const diff = compare(
    p.candidate_rows.base,
    await history(db, t, m.member_id),
    p.candidate_rows.rows,
  );
  if (!body) {
    await db.query(
      "UPDATE generation_previews SET compared_revision=$2,diff=$3 WHERE id=$1",
      [pid, v, diff],
    );
    return {
      revision: v,
      data: {
        preview_id: pid,
        base_revision: p.base_revision,
        compared_revision: v,
        ...diff,
      },
    };
  }
  const x = previewBody.parse(body);
  const rows = diff.additions.filter((i) =>
    x.candidate_ids.includes(i.candidate_id),
  );
  check(
    v === x.expected_revision &&
      p.compared_revision === v &&
      rows.length === x.candidate_ids.length,
    "PREVIEW_CONFLICT",
    409,
    v,
  );
  const result = await insert(c, t, m.member_id, m.membership_epoch, v, rows);
  await db.query(
    "UPDATE generation_previews SET status='applied' WHERE id=$1",
    [pid],
  );
  return {
    tripId: t,
    epoch: m.membership_epoch,
    revision: result.revision,
    data: result,
  };
}
