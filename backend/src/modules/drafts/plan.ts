import { z } from "zod";
import { Db } from "../../adapters/db";
import { check, create, input, op, Change } from "../../contracts/manual";
import { Context } from "../trips/service";
import { apply } from "../checklist/service";
import type { Candidate } from "../suggestions/preview";

type Request = z.infer<typeof create>;
type Row = {
  name: string;
  scope: "personal" | "shared";
  quantity: number;
  unit: string;
  reason?: string;
  priority?: "required" | "recommended" | "optional";
  only_me?: boolean;
};

export async function latestGeneration(
  { db, user }: Context,
  draftId: string,
  revision: number,
) {
  return (
    await db.query(
      `SELECT o.id,o.status,o.result_ref,w.expires_at>clock_timestamp() AS fresh
     FROM operations o JOIN ai_runs r ON r.operation_id=o.id
     JOIN drafts d ON d.id=o.draft_id AND d.user_id=o.actor_id AND d.status='open' AND d.revision=o.input_revision
     LEFT JOIN weather_snapshots w ON w.id=r.weather_id
     WHERE o.draft_id=$1 AND o.actor_id=$2 AND o.module='G' AND o.input_revision=$3
     ORDER BY o.created_at DESC LIMIT 1`,
      [draftId, user, revision],
    )
  ).rows[0];
}

// The caller has already checked the owner and holds the open draft FOR UPDATE.
export async function initialPlan(c: Context, x: Request) {
  const latest = await latestGeneration(c, x.draft_id, x.expected_revision);
  check(
    !["queued", "running"].includes(latest?.status),
    "DRAFT_PROCESSING",
    409,
    x.expected_revision,
  );
  const rows: Row[] = [];
  let display_name: string | undefined;
  if (latest?.status === "succeeded" && !x.preview_id)
    input(x.additions?.length, "preview_id", "selections");
  if (x.preview_id) {
    check(
      latest?.id === x.preview_id &&
        latest.status === "succeeded" &&
        latest.fresh &&
        latest.result_ref.mode === x.mode,
      "PREVIEW_EXPIRED",
      409,
      x.expected_revision,
    );
    display_name = latest.result_ref.display_name;
    const offered = new Map(
      (latest.result_ref.items as Candidate[]).map((i) => [i.candidate_id, i]),
    );
    for (const [index, selection] of x.selections!.entries()) {
      const candidate = offered.get(selection.candidate_id);
      input(candidate, `selections.${index}.candidate_id`);
      offered.delete(selection.candidate_id);
      rows.push({
        ...candidate,
        quantity: selection.quantity ?? candidate.quantity,
      });
    }
  }
  for (const [index, item] of (x.additions ?? []).entries()) {
    input(
      item.scope === "personal" || !item.only_me,
      `additions.${index}.only_me`,
    );
    input(
      x.mode !== "solo" || item.scope === "personal",
      `additions.${index}.scope`,
    );
    rows.push(item);
  }
  input(
    rows.length <= 100 && (!x.preview_id || rows.length > 0),
    "selections",
    "additions",
  );
  return { rows, display_name };
}

// Publish exactly the selected rows. Only the creator's personal portions are
// confirmed. Future members get their own pending plan via initialize().
export async function saveInitialPlan(
  db: Db,
  t: string,
  me: string,
  rows: Row[],
) {
  const ids: string[] = [];
  const confirmations: Change[] = [];
  for (const row of rows) {
    const added = await apply(
      db,
      t,
      me,
      1,
      [
        {
          ...op.parse({
            op: "add_item",
            name: row.name,
            scope: row.scope,
            unit: row.unit,
            target_qty: row.quantity,
            priority: row.priority,
            audience_member_ids: row.only_me ? [me] : undefined,
          }),
          reason: row.reason,
        },
      ],
      1,
      row.reason ? "generation" : "manual",
    );
    const [item_id] = added.changed;
    ids.push(item_id);
    if (row.priority === "optional")
      confirmations.push({ op: "select_optional", item_id, selected: true });
    if (row.scope === "personal")
      confirmations.push({
        op: "confirm",
        item_id,
        qty: row.quantity,
        sharing_preference: "unknown",
      });
  }
  if (confirmations.length) await apply(db, t, me, 1, confirmations, 1);
  return ids;
}
