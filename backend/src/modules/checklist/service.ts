import { Db } from "../../adapters/db";
import { Change, check, input } from "../../contracts/manual";
export async function initialize(
  db: Db,
  t: string,
  item?: string,
  member?: string,
) {
  await db.query(
    `INSERT INTO portions(trip_id,item_id,member_id,membership_epoch,kind,selection_state,state)
 SELECT i.trip_id,i.id,m.id,m.membership_epoch,'personal',
 CASE WHEN priority='optional' THEN 'unselected' ELSE 'selected' END,
 CASE WHEN priority!='optional' THEN 'pending' END
 FROM items i JOIN trip_members m USING(trip_id)
 WHERE i.trip_id=$1 AND i.scope='personal' AND i.archived_at IS NULL AND m.participating AND (i.audience='all' OR EXISTS (SELECT FROM item_audience au WHERE au.trip_id=i.trip_id AND au.item_id=i.id AND au.member_id=m.id AND au.membership_epoch=m.membership_epoch))
 AND NOT EXISTS (SELECT FROM converted_sources s WHERE s.trip_id=i.trip_id AND s.item_id=i.id)
 AND ($2::uuid IS NULL OR i.id=$2) AND ($3::uuid IS NULL OR m.id=$3)
 ON CONFLICT (trip_id,item_id,member_id,kind) WHERE revoked_at IS NULL DO NOTHING`,
    [t, item, member],
  );
}
type Portion = {
  id: string;
  item_id: string;
  member_id: string;
  qty: number | null;
  state: string | null;
  kind: string;
  selection_state: string;
  sharing_preference: string;
  membership_epoch: number;
  row_revision: number;
  profile: {
    use: string;
    spec: string;
    usage_group: string;
    revision: number;
  } | null;
};
type Item = {
  id: string;
  name: string;
  reason: string | null;
  scope: string;
  priority: string;
  unit: string;
  target_qty: number;
  activation_state: string;
  audience: string;
  row_revision: number;
};
const milli = (n: number) => Math.round(n * 1000);
const done = (p: Portion) => p.state === "packed" || p.state === "carried";
const active = (p: Portion) =>
  p.selection_state === "selected" && p.state !== "declined";
function totals(i: Item, ps: Portion[]) {
  const claims = ps.filter((p) => p.kind === "claim");
  const sum = (rows: Portion[]) => rows.reduce((n, p) => n + milli(p.qty!), 0);
  return {
    claimed_qty: sum(claims) / 1000,
    packed_qty: sum(claims.filter(done)) / 1000,
    gap_qty:
      i.activation_state === "active"
        ? (milli(i.target_qty) - sum(claims)) / 1000
        : 0,
  };
}
export async function snapshot(
  db: Db,
  t: string,
  me: string,
  waiting: number | null,
) {
  const items = (
    await db.query<Item & { display_order: string | null }>(
      `SELECT i.*, CASE WHEN scope='shared' AND priority='optional' THEN EXISTS(
 SELECT FROM shared_choices sc JOIN trip_members m ON m.id=sc.member_id AND m.membership_epoch=sc.membership_epoch
 WHERE sc.item_id=i.id AND m.id=$2 AND m.participating) END AS selected_by_me
 FROM items i WHERE trip_id=$1 AND archived_at IS NULL ORDER BY i.display_order NULLS FIRST, i.id`,
      [t, me],
    )
  ).rows;
  const ps = (
    await db.query<Portion>(
      `SELECT p.*, (SELECT json_build_object('use',f.use,'spec',f.spec,'usage_group',f.usage_group,'revision',f.revision) FROM item_profiles f WHERE f.portion_id=p.id) profile FROM portions p WHERE trip_id=$1 AND revoked_at IS NULL ORDER BY id`,
      [t],
    )
  ).rows;
  const byItem = new Map<string, Portion[]>();
  for (const portion of ps) {
    const group = byItem.get(portion.item_id) ?? [];
    group.push(portion);
    byItem.set(portion.item_id, group);
  }
  const rows = items.map(({ id, display_order: _order, ...i }) => {
    const group = byItem.get(id) ?? [];
    const portions = group.map(({ id, ...p }) => ({ portion_id: id, ...p }));
    return {
      item_id: id,
      ...i,
      portions,
      ...(i.scope === "shared" ? totals({ id, ...i }, group) : {}),
    };
  });
  const shared = rows.filter(
    (i) => i.scope === "shared" && i.activation_state === "active",
  );
  const todo = ps.filter(active);
  const mine = todo.filter((p) => p.member_id === me);
  // An explicit decline is a decision. An untouched optional row is not.
  const applicable = new Set(
    ps.filter((p) => p.selection_state === "selected").map((p) => p.member_id),
  );
  const participants = (
    await db.query<{ id: string; display_name: string }>(
      "SELECT id,display_name FROM trip_members WHERE trip_id=$1 AND participating",
      [t],
    )
  ).rows;
  const names = new Map(participants.map((m) => [m.id, m.display_name]));
  const quantity_gaps = shared
    .filter((i) => i.gap_qty! > 0)
    .map((i) => {
      const claims = i.portions
        .filter((p) => p.kind === "claim")
        .map((p) => ({
          member_id: p.member_id,
          display_name: names.get(p.member_id)!,
          qty: p.qty!,
        }));
      const who = claims
        .map((p) => `${p.display_name}已认领 ${p.qty} ${i.unit}`)
        .join("，");
      return {
        item_id: i.item_id,
        name: i.name,
        unit: i.unit,
        target_qty: i.target_qty,
        claimed_qty: i.claimed_qty!,
        gap_qty: i.gap_qty!,
        claims,
        title: `${i.name}还差 ${i.gap_qty} ${i.unit}`,
        reason: `全队需要 ${i.target_qty} ${i.unit}，${who || "尚无人认领"}。`,
      };
    });
  const hasWork = todo.length > 0 || shared.length > 0;
  const personalPacked = mine.filter(done).length;
  const teamPacked = todo.filter(done).length;
  const gaps = quantity_gaps.length;
  // Count responsibilities, never sum quantities across unlike units.
  const teamTotal = todo.length + gaps;
  return {
    quantity_gaps,
    items: rows.filter(
      (i) => i.audience === "all" || i.portions.some((p) => p.member_id === me),
    ),
    progress: {
      waiting_members: waiting,
      personal_total: mine.length,
      personal_packed: personalPacked,
      personal_remaining: mine.length - personalPacked,
      personal_last: mine.filter((p) => p.state === "last").length,
      team_total: teamTotal,
      team_packed: teamPacked,
      team_remaining: teamTotal - teamPacked,
      unclaimed_items: gaps,
      personal_complete:
        hasWork &&
        (applicable.has(me) || (shared.length > 0 && gaps === 0)) &&
        personalPacked === mine.length,
      team_complete:
        hasWork &&
        waiting === 0 &&
        (shared.length > 0 ||
          participants.every((m) => applicable.has(m.id))) &&
        teamPacked === todo.length &&
        shared.every((i) => i.gap_qty === 0 && i.packed_qty === i.target_qty),
    },
  };
}
async function movePersonal(db: Db, portionId: string, destination: string) {
          await db.query("UPDATE portions SET revoked_at=now() WHERE id=$1", [portionId]);
          await db.query(
            `WITH mine AS (
              INSERT INTO portions(trip_id,item_id,member_id,membership_epoch,kind,qty,state,selection_state,sharing_preference)
              SELECT trip_id,$2,member_id,membership_epoch,kind,qty,state,selection_state,'unwilling'
              FROM portions WHERE id=$1 RETURNING id
            ) INSERT INTO item_profiles(trip_id,portion_id,item_id,member_id,use,spec,usage_group,source,revision)
              SELECT trip_id,mine.id,$2,member_id,use,spec,usage_group,source,revision
              FROM item_profiles CROSS JOIN mine WHERE portion_id=$1`, [portionId, destination]);
}

export async function apply(
  db: Db,
  t: string,
  me: string,
  epoch: number,
  ops: (Change & { reason?: string })[],
  revision: number,
  origin: "manual" | "generation" | "suggestion" = "manual",
) {
  const changed = new Set<string>(),
    delta = [];
  for (const [index, o] of ops.entries()) {
    const field = (key: string) =>
      origin === "manual" ? `operations.${index}.${key}` : "changes." + key;
    if (o.op === "add_item") {
      if (o.audience_member_ids)
        input(
          o.scope === "personal" && o.audience_member_ids.includes(me),
          field("audience_member_ids"),
        );
      const { id } = (
        await db.query(
          `INSERT INTO items(trip_id,name,scope,unit,target_qty,priority,activation_state,audience,origin,reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
          [
            t,
            o.name,
            o.scope,
            o.unit,
            o.target_qty,
            o.priority,
            o.scope === "shared" && o.priority === "optional"
              ? "suggested"
              : "active",
            o.audience_member_ids ? "specific" : "all",
            origin,
            origin === "manual" ? null : o.reason,
          ],
        )
      ).rows[0];
      if (o.audience_member_ids) {
        const result = await db.query(
          `INSERT INTO item_audience SELECT trip_id,$2,id,membership_epoch FROM trip_members WHERE trip_id=$1 AND participating AND id=ANY($3::uuid[])`,
          [t, id, o.audience_member_ids],
        );
        input(
          result.rowCount === o.audience_member_ids.length,
          field("audience_member_ids"),
        );
      }
      if (o.scope === "personal") await initialize(db, t, id);
      changed.add(id);
      delta.push({ ...o, item_id: id });
      continue;
    }
    const pid = "portion_id" in o ? o.portion_id : null;
    const i = (
      await db.query<Item>(
        `SELECT * FROM items WHERE trip_id=$1 AND archived_at IS NULL AND id=coalesce($2::uuid,(SELECT item_id FROM portions WHERE trip_id=$1 AND id=$3 AND revoked_at IS NULL)) FOR UPDATE`,
        [t, "item_id" in o ? o.item_id : null, pid],
      )
    ).rows[0];
    input(i, field(pid ? "portion_id" : "item_id"));
    const ps = (
      await db.query<Portion>(
        "SELECT * FROM portions WHERE trip_id=$1 AND item_id=$2 AND revoked_at IS NULL ORDER BY id FOR UPDATE",
        [t, i.id],
      )
    ).rows;
    const p = ps.find((x) =>
      pid ? x.id === pid : x.kind === "personal" && x.member_id === me,
    );
    if (i.audience !== "all")
      check(
        ps.some((x) => x.member_id === me),
        "FORBIDDEN",
        403,
      );
    if (pid) check(p?.member_id === me, "FORBIDDEN", 403);
    const { claimed_qty, gap_qty } = totals(i, ps);
    changed.add(i.id);
    delta.push(
      o.op === "edit_item"
        ? {
            ...o,
            before: { name: i.name, unit: i.unit, target_qty: i.target_qty },
          }
        : o,
    );
    switch (o.op) {
      case "set_profile":
        input(p && p.qty, field("portion_id"));
        await db.query(
          `INSERT INTO item_profiles(trip_id,portion_id,item_id,member_id,use,spec,usage_group,source) VALUES($1,$2,$3,$4,$5,$6,$7,'confirmed')
 ON CONFLICT(portion_id) DO UPDATE SET use=excluded.use,spec=excluded.spec,usage_group=excluded.usage_group,revision=item_profiles.revision+1`,
          [t, p.id, i.id, me, o.use, o.spec, o.usage_group],
        );
        await db.query(
          "UPDATE portions SET sharing_preference=$2 WHERE id=$1",
          [p.id, o.sharing_preference],
        );
        break;
      case "edit_item":
        check(
          (o.target_qty ?? i.target_qty) >= claimed_qty,
          "TARGET_BELOW_CLAIMED",
          409,
          revision,
        );
        if ((o.name && o.name !== i.name) || (o.unit && o.unit !== i.unit))
          check(
            ps.every((x) => x.member_id === me && !x.qty),
            "FORBIDDEN",
            403,
          );
        await db.query(
          `UPDATE items SET reason=CASE WHEN coalesce($2,name)=name AND coalesce($3,unit)=unit THEN reason END,
           name=coalesce($2,name),unit=coalesce($3,unit),target_qty=coalesce($4,target_qty),row_revision=row_revision+1 WHERE id=$1`,
          [i.id, o.name, o.unit, o.target_qty],
        );
        break;
      case "make_personal": {
        check(i.scope === "personal" && i.audience === "specific" &&
          ps.length === 1 && p && p.membership_epoch === epoch, "FORBIDDEN", 403);
        // Rejoin a matching public row only when my slot is still empty.
        const matches = await db.query<{id:string; slot:string}>(
          `SELECT other.id, slot.id AS slot FROM items original
           JOIN items other ON other.trip_id=original.trip_id AND other.normalized_name=original.normalized_name
             AND other.unit=original.unit AND other.priority=original.priority
           JOIN portions slot ON slot.item_id=other.id AND slot.member_id=$2 AND slot.revoked_at IS NULL
           WHERE original.id=$1 AND other.scope='personal' AND other.audience='all'
             AND other.archived_at IS NULL AND slot.qty IS NULL
             AND (slot.state='pending' OR slot.selection_state='unselected')
           FOR UPDATE OF other,slot`, [i.id,me]);
        await db.query("DELETE FROM item_audience WHERE item_id=$1", [i.id]);
        if (matches.rows.length === 1) {
          const target = matches.rows[0];
          await db.query("UPDATE portions SET revoked_at=now() WHERE id=$1", [target.slot]);
          await movePersonal(db, p.id, target.id);
          await db.query("UPDATE items SET archived_at=now() WHERE id=$1", [i.id]);
          await db.query("UPDATE items SET row_revision=row_revision+1 WHERE id=$1", [target.id]);
          changed.add(target.id);
        } else {
          await db.query("UPDATE items SET audience='all',row_revision=row_revision+1 WHERE id=$1", [i.id]);
          await initialize(db,t,i.id);
        }
        break;
      }
      case "make_private": {
        check(i.scope === "personal" && p && p.membership_epoch === epoch, "FORBIDDEN", 403);
        // Keep confirmed plans independent. Unconfirmed invitations must not
        // grant access to this item after the owner makes it private.
        const others = ps.filter(x => x.member_id !== me && x.qty && active(x));
        let privateId = i.id;
        if (others.length) {
          const copy = await db.query<{id:string}>(
            `INSERT INTO items(trip_id,name,scope,unit,target_qty,priority,activation_state,audience,origin,reason)
             SELECT trip_id,name,scope,unit,target_qty,priority,activation_state,'specific',origin,reason
             FROM items WHERE id=$1 RETURNING id`, [i.id]);
          privateId = copy.rows[0].id;
          changed.add(privateId);
          await movePersonal(db, p.id, privateId);
        } else {
          await db.query("UPDATE portions SET sharing_preference='unwilling' WHERE id=$1", [p.id]);
        }
        await db.query("UPDATE items SET audience='specific',row_revision=row_revision+1 WHERE id=$1", [i.id]);
        await db.query("UPDATE portions SET revoked_at=now() WHERE item_id=$1 AND member_id<>$2 AND revoked_at IS NULL AND qty IS NULL", [i.id,me]);
        await db.query("DELETE FROM item_audience WHERE item_id=$1", [i.id]);
        await db.query(`INSERT INTO item_audience(trip_id,item_id,member_id,membership_epoch)
          SELECT trip_id,item_id,member_id,membership_epoch FROM portions
          WHERE item_id IN ($1,$2) AND revoked_at IS NULL`, [i.id,privateId]);
        break;
      }
      case "remove_item":
        check(
          ps.every((x) => x.member_id === me || !active(x)),
          "FORBIDDEN",
          403,
        );
        await db.query("UPDATE items SET archived_at=now() WHERE id=$1", [
          i.id,
        ]);
        await db.query(
          "UPDATE portions SET revoked_at=now() WHERE item_id=$1 AND revoked_at IS NULL",
          [i.id],
        );
        break;
      case "select_optional":
        input(i.priority === "optional", field("item_id"));
        if (i.scope === "shared") {
          if (o.selected) {
            await db.query(
              "INSERT INTO shared_choices VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
              [t, i.id, me, epoch],
            );
          } else {
            input(!ps.some((q) => q.member_id === me), field("selected"));
            const removed = await db.query(
              "DELETE FROM shared_choices WHERE trip_id=$1 AND item_id=$2 AND member_id=$3 AND membership_epoch=$4",
              [t, i.id, me, epoch],
            );
            check(removed.rowCount, "FORBIDDEN", 403);
          }
          await db.query("SELECT refresh_optional_shared($1,$2)", [t, i.id]);
        } else {
          input(p && !p.qty, field("item_id"));
          await db.query(
            "UPDATE portions SET selection_state=$2,state=$3 WHERE id=$1",
            [
              p.id,
              o.selected ? "selected" : "unselected",
              o.selected ? "pending" : null,
            ],
          );
        }
        break;
      case "confirm":
      case "decline":
        input(p && p.selection_state === "selected", field("item_id"));
        await db.query(
          "UPDATE portions SET state=$2,qty=$3,sharing_preference=$4 WHERE id=$1",
          [
            p.id,
            o.op === "confirm" ? "planned" : "declined",
            o.op === "confirm" ? o.qty : null,
            o.op === "confirm" ? o.sharing_preference : "unknown",
          ],
        );
        break;
      case "claim":
      case "bring_self": {
        input(
          i.scope === "shared" && i.activation_state === "active",
          field("item_id"),
        );
        if (o.op === "claim")
          check(o.qty <= gap_qty, "CLAIM_EXCEEDS_GAP", 409, revision);
        const kind = o.op === "claim" ? "claim" : "self";
        input(
          !ps.some((x) => x.member_id === me && x.kind === kind),
          field("item_id"),
        );
        await db.query(
          "INSERT INTO portions(trip_id,item_id,member_id,membership_epoch,kind,qty,state) VALUES($1,$2,$3,$4,$5,$6,'planned')",
          [t, i.id, me, epoch, kind, o.qty],
        );
        break;
      }
      case "release":
        input(p && p.kind !== "personal", field("portion_id"));
        await db.query("UPDATE portions SET revoked_at=now() WHERE id=$1", [
          p.id,
        ]);
        if (i.priority === "optional")
          await db.query("SELECT refresh_optional_shared($1,$2)", [t, i.id]);
        break;
      case "set_quantity":
      case "set_state":
        input(p && p.qty, field("portion_id"));
        if (o.op === "set_quantity") {
          if (p.kind === "claim")
            check(
              milli(o.qty) <= milli(gap_qty) + milli(p.qty),
              "CLAIM_EXCEEDS_GAP",
              409,
              revision,
            );
          await db.query(
            "UPDATE portions SET qty=$2,state='planned' WHERE id=$1",
            [p.id, o.qty],
          );
        } else
          await db.query("UPDATE portions SET state=$2 WHERE id=$1", [
            p.id,
            o.state,
          ]);
    }
  }
  if (
    ops.some(
      (o) => o.op === "decline" || (o.op === "select_optional" && !o.selected),
    )
  )
    await db.query("SELECT retire_converted_sources($1)", [t]);
  return { changed, delta };
}
