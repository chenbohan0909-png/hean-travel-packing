import { Db, fingerprint } from "../../adapters/db";
import { check, input, op } from "../../contracts/manual";
import { decision } from "../../contracts/phase";
import { apply } from "../checklist/service";
import { Context, load, event, Result } from "../trips/service";
import {
  condition,
  dependency,
  Evidence,
  subject,
  substituteKey,
  view,
  View,
  weatherDependent,
} from "./projection";
import { normalizeItemName } from "../../checks/checks";

export async function saveChecks(
  db: Db,
  t: string,
  run: string,
  v: View,
  suggestions: Evidence[],
  actor: string,
  epoch: number,
) {
  const added: string[] = [];
  if (!suggestions.length) return added;
  // The worker holds the trip lock. A teammate's check, or a previous stay
  // by the same user, must never consume a new reminder for this member.
  const previous = (
    await db.query(
      `SELECT s.id,s.subject_key,s.dependency_digest,s.evidence
     FROM suggestions s JOIN ai_runs r ON r.id=s.run_id JOIN operations o ON o.id=r.operation_id
     WHERE s.trip_id=$1 AND o.actor_id=$2 AND o.membership_epoch=$3 AND o.status='succeeded'
       AND s.status='pending' AND s.subject_key=ANY($4::text[])
     ORDER BY o.finished_at DESC,s.id`,
      [t, actor, epoch, suggestions.map(subject)],
    )
  ).rows;
  const expired = new Set(previous.map((row) => row.id));
  const carried: string[] = [];
  for (const e of suggestions) {
    const key = subject(e),
      digest = dependency(v, e);
    const existing = previous.find(
      (row) =>
        row.subject_key === key &&
        row.dependency_digest === digest &&
        dependency(v, row.evidence) === digest,
    );
    if (existing) {
      carried.push(existing.id);
      expired.delete(existing.id);
      continue;
    }
    const inserted = await db.query(
      `INSERT INTO suggestions(trip_id,run_id,base_revision,dependency_digest,kind,evidence,subject_key,condition_key)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [t, run, v.revision, digest, e.kind, e, key, condition(v, e)],
    );
    added.push(inserted.rows[0].id);
  }
  if (carried.length)
    await db.query(
      "INSERT INTO check_carryovers SELECT $1,$2,unnest($3::uuid[])",
      [t, run, carried],
    );
  if (expired.size)
    await db.query(
      "UPDATE suggestions SET status='expired' WHERE trip_id=$1 AND id=ANY($2::uuid[])",
      [t, [...expired]],
    );
  return added;
}
export async function checks(
  c: Context,
  t: string,
  id: string,
  body?: unknown,
): Promise<Result> {
  const { db, user } = c,
    access = await load(db, t, user),
    m = access.me!;
  const x = body ? decision.parse(body) : null;
  const run = (
    await db.query(
      `SELECT r.id,r.input_revision,r.degraded_tools,w.status weather_status,w.source,w.detail,w.expires_at,NOT EXISTS(SELECT FROM weather_snapshots other WHERE other.trip_id=r.trip_id AND other.fetched_at>w.fetched_at AND (other.status,other.detail,other.source) IS DISTINCT FROM (w.status,w.detail,w.source)) weather_current
 FROM ai_runs r JOIN operations o ON r.operation_id=o.id LEFT JOIN weather_snapshots w ON w.id=r.weather_id
 WHERE r.trip_id=$1 AND o.actor_id=$2 AND o.membership_epoch=$3 AND r.module='C' AND o.status='succeeded'
 AND r.id IN (
   SELECT $4::uuid WHERE NOT $5
   UNION ALL SELECT run_id FROM suggestions WHERE $5 AND id=$4 AND trip_id=$1
   UNION ALL SELECT run_id FROM check_carryovers WHERE $5 AND suggestion_id=$4 AND trip_id=$1
 ) ORDER BY o.finished_at DESC LIMIT 1`,
      [t, user, m.membership_epoch, id, !!x],
    )
  ).rows[0];
  check(run, "FORBIDDEN", 403);
  const v = await view(db, access);
  if (run.weather_current && run.expires_at > Date.now())
    v.weatherKey = fingerprint({
      status: run.weather_status,
      source: run.source,
      detail: run.detail,
    });
  const rows = (
    await db.query(
      `SELECT * FROM suggestions WHERE trip_id=$2 AND
      (run_id=$1 OR id IN (SELECT suggestion_id FROM check_carryovers WHERE run_id=$1 AND trip_id=$2))
      ORDER BY id`,
      [run.id, t],
    )
  ).rows;
  const valid = (s: (typeof rows)[number]) =>
    s.status === "pending" &&
    (!weatherDependent(s.evidence) || !!v.weatherKey) &&
    dependency(v, s.evidence) === s.dependency_digest;
  if (!x) {
    const present = (s: (typeof rows)[number]) => ({
      ...s.evidence,
      suggestion_id: s.id,
      status: s.status,
      valid: valid(s),
      is_new: s.run_id === run.id,
    });
    return {
      revision: v.revision,
      data: {
        run_id: run.id,
        base_revision: run.input_revision,
        validated_revision: v.revision,
        quantity_gaps: v.quantity_gaps,
        stale: run.input_revision !== v.revision || !v.weatherKey,
        meta: {
          degraded_tools: run.degraded_tools,
          weather: !v.weatherKey
            ? { status: "unavailable", source: null, detail: null }
            : {
                status: run.weather_status,
                source: run.source,
                detail: run.detail,
              },
        },
        suggestions: rows.filter((s) => s.run_id === run.id).map(present),
        pending_suggestions: rows
          .filter((s) => s.run_id !== run.id && valid(s))
          .map(present),
      },
    };
  }
  const s = rows.find((row) => row.id === id);
  check(
    s &&
      valid(s) &&
      x.expected_revision >= s.base_revision &&
      x.expected_revision <= v.revision,
    "STALE_SUGGESTION",
    409,
    v.revision,
  );
  const e: Evidence = s.evidence;
  let sub: string | null = null,
    addition: { id: string; name: string } | undefined,
    delta: unknown;
  if (x.action === "substitute") {
    input(e.kind === "accessory" || e.kind === "missing", "action");
    sub = substituteKey(
      v.items.find((i) => i.item_id === x.substitute_item_id),
      m.member_id,
    );
    input(sub, "substitute_item_id");
  } else if (x.action !== "ignore") {
    input(e.kind !== "duplicate" && e.action !== "review", "action");
    const fields = x.changes;
    if (e.kind === "quantity") {
      input(!x.audience_member_ids, "audience_member_ids");
      input(
        !fields || Object.keys(fields).every((k) => k === "target_qty"),
        "changes",
      );
      const i = v.items.find((i) => i.item_id === e.item_ids[0])!;
      const mine = i.portions.find(
        (p) => p.kind === "claim" && p.member_id === m.member_id,
      );
      const amount = fields?.target_qty ?? e.quantity!;
      check(amount <= i.gap_qty!, "CLAIM_EXCEEDS_GAP", 409, v.revision);
      const change = mine
        ? {
            op: "set_quantity",
            portion_id: mine.portion_id,
            qty: Number((mine.qty! + amount).toFixed(3)),
          }
        : { op: "claim", item_id: i.item_id, qty: amount };
      delta = (
        await apply(
          db,
          t,
          m.member_id,
          m.membership_epoch,
          [op.parse(change)],
          v.revision,
        )
      ).delta;
    } else {
      const recipients = x.audience_member_ids ?? fields?.audience_member_ids;
      if (recipients) {
        const field =
          x.action === "accept"
            ? "audience_member_ids"
            : "changes.audience_member_ids";
        input(
          fields?.scope !== "shared" &&
            recipients.includes(m.member_id) &&
            new Set(recipients).size === recipients.length &&
            recipients.every((id) =>
              access.members.some((member) => member.member_id === id),
            ),
          field,
        );
      }
      const name = fields?.name ?? e.name;
      check(
        !v.items.some(
          (i) => normalizeItemName(i.name) === normalizeItemName(name),
        ),
        "STALE_SUGGESTION",
        409,
        v.revision,
      );
      const change = op.parse({
        op: "add_item",
        scope: "personal",
        name,
        unit: e.unit ?? "件",
        target_qty: e.quantity ?? 1,
        ...fields,
        audience_member_ids: recipients,
      });
      const edits = await apply(
        db,
        t,
        m.member_id,
        m.membership_epoch,
        // Check evidence can reference private items. Keep it in the actor's check.
        [change],
        v.revision,
        "suggestion",
      );
      delta = edits.delta;
      addition = { id: [...edits.changed][0], name };
    }
  }
  await db.query("UPDATE suggestions SET status=$2 WHERE id=$1", [
    id,
    x.action,
  ]);
  await db.query(
    `INSERT INTO decisions(trip_id,suggestion_id,actor_member_id,membership_epoch,action,subject_key,condition_key,substitute_item_id,substitute_digest,added_item_id,added_name)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      t,
      id,
      m.member_id,
      m.membership_epoch,
      x.action,
      s.subject_key,
      s.condition_key,
      x.substitute_item_id,
      sub,
      addition?.id,
      addition?.name,
    ],
  );
  const revision = await event(c, t, m.member_id, "decision", {
    suggestion_id: id,
    action: x.action,
    delta,
  });
  return {
    tripId: t,
    epoch: m.membership_epoch,
    revision,
    data: {
      suggestion_id: id,
      action: x.action,
      base_revision: s.base_revision,
      validated_revision: v.revision,
      changes: delta,
    },
  };
}
