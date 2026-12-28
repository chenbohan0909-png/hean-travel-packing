import { Db, digest } from "../../adapters/db";
import { check } from "../../contracts/manual";
import { proposal, vote } from "../../contracts/phase";
import { Context, event, load, Result } from "../trips/service";
import { normalizeItemName } from "../../checks/checks";

type Source = {
  portion_id: string;
  member_id: string;
  membership_epoch: number;
  name: string;
  unit: string;
  qty: number;
  use: string;
  spec: string;
  usage_group: string;
};
async function sources(
  db: Db,
  t: string,
  ids: string[],
  unit: string,
  me: string,
) {
  const refs = (
    await db.query<Source>(
      `SELECT p.id portion_id,p.member_id,p.membership_epoch,p.row_revision,i.row_revision item_revision,i.name,i.unit,p.qty,f.use,f.spec,f.usage_group,f.revision
 FROM portions p JOIN items i ON p.item_id=i.id JOIN trip_members m ON p.member_id=m.id JOIN item_profiles f ON f.portion_id=p.id
 WHERE p.trip_id=$1 AND p.id=ANY($2::uuid[]) AND p.kind='personal' AND p.state='planned' AND p.sharing_preference='willing'
 AND p.revoked_at IS NULL AND i.archived_at IS NULL AND m.participating AND m.membership_epoch=p.membership_epoch
 AND (i.audience='all' OR EXISTS(SELECT FROM item_audience au JOIN trip_members am ON am.id=au.member_id AND am.membership_epoch=au.membership_epoch WHERE au.item_id=i.id AND au.member_id=$3))
 ORDER BY p.id FOR UPDATE OF p`,
      [t, ids, me],
    )
  ).rows;
  const [a, b] = refs;
  check(
    refs.length === 2 &&
      a.member_id !== b.member_id &&
      refs.some((x) => x.member_id === me) &&
      a.unit === unit &&
      b.unit === unit &&
      a.use === b.use &&
      a.spec === b.spec &&
      a.usage_group === b.usage_group &&
      normalizeItemName(a.name) === normalizeItemName(b.name),
    "PROPOSAL_STALE",
    409,
  );
  return refs;
}
export async function proposals(
  c: Context,
  t: string,
  body?: unknown,
  pid?: string,
): Promise<Result> {
  const { db, user } = c,
    { a, me } = await load(db, t, user);
  const member = me!.member_id,
    epoch = me!.membership_epoch;
  const filter = JSON.stringify([
    { member_id: member, membership_epoch: epoch },
  ]);
  if (!body) {
    const rows = (
      await db.query(
        `SELECT id proposal_id,sources,proposed_name,unit,target_qty,expires_at,result_item_id,
 CASE WHEN status='pending' AND expires_at<=clock_timestamp() THEN 'expired' ELSE status END status,
 coalesce((SELECT json_agg(json_build_object('member_id',member_id,'choice',choice,'claim_qty',claim_qty)) FROM proposal_votes WHERE proposal_id=p.id),'[]') votes
 FROM share_proposals p WHERE trip_id=$1 AND sources @> $2::jsonb ORDER BY expires_at DESC`,
        [t, filter],
      )
    ).rows;
    return {
      revision: a.revision,
      data: {
        proposals: rows.map((p) => ({
          ...p,
          can_vote:
            p.status === "pending" &&
            !p.votes.some((x: Source) => x.member_id === member),
        })),
      },
    };
  }
  const version = (pid ? vote : proposal).parse(body).expected_revision;
  check(version === a.revision, "REVISION_CONFLICT", 409, a.revision);
  if (!pid) {
    const x = proposal.parse(body);
    const refs = await sources(db, t, x.source_portion_ids, x.unit, member);
    // Both parties must already have access to the two source rows.
    await sources(
      db,
      t,
      x.source_portion_ids,
      x.unit,
      refs.find((x) => x.member_id !== member)!.member_id,
    );
    const data = (
      await db.query(
        `INSERT INTO share_proposals(trip_id,source_refs,source_fingerprint,sources,proposed_name,unit,target_qty)
 VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id proposal_id,status,expires_at,sources`,
        [
          t,
          x.source_portion_ids,
          digest(JSON.stringify(refs)),
          JSON.stringify(refs),
          x.proposed_name,
          x.unit,
          x.target_qty,
        ],
      )
    ).rows[0];
    return {
      tripId: t,
      epoch,
      revision: await event(c, t, member, "proposal", {
        proposal_id: data.proposal_id,
      }),
      data,
    };
  }
  const x = vote.parse(body);
  const p = (
    await db.query(
      `SELECT * FROM share_proposals WHERE trip_id=$1 AND id=$2 AND sources @> $3::jsonb AND status='pending' AND expires_at>clock_timestamp() FOR UPDATE`,
      [t, pid, filter],
    )
  ).rows[0];
  check(p, "PROPOSAL_STALE", 409);
  const refs = await sources(db, t, p.source_refs, p.unit, member);
  check(
    digest(JSON.stringify(refs)) === p.source_fingerprint,
    "PROPOSAL_STALE",
    409,
  );
  const inserted = await db.query(
    "INSERT INTO proposal_votes(trip_id,proposal_id,member_id,membership_epoch,choice,claim_qty) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
    [t, pid, member, epoch, x.choice, x.claim_qty ?? 0],
  );
  check(inserted.rowCount, "PROPOSAL_STALE", 409);
  const votes = (
    await db.query(
      "SELECT * FROM proposal_votes WHERE proposal_id=$1 ORDER BY member_id",
      [pid],
    )
  ).rows;
  const gap =
    Math.round(p.target_qty * 1000) -
    votes.reduce((n, v) => n + Math.round(v.claim_qty * 1000), 0);
  check(gap >= 0, "CLAIM_EXCEEDS_GAP", 409, a.revision);
  const status =
    x.choice === "reject"
      ? "rejected"
      : votes.length === 2
        ? "converted"
        : "pending";
  let item_id: string | undefined;
  if (status === "converted") {
    item_id = (
      await db.query(
        `INSERT INTO items(trip_id,name,unit,target_qty,scope,priority,activation_state,origin)
 VALUES($1,$2,$3,$4,'shared','required','active','proposal') RETURNING id`,
        [t, p.proposed_name, p.unit, p.target_qty],
      )
    ).rows[0].id;
    await db.query(
      "UPDATE portions SET revoked_at=now() WHERE trip_id=$1 AND id=ANY($2::uuid[])",
      [t, p.source_refs],
    );
    for (const v of votes)
      if (v.claim_qty > 0)
        await db.query(
          `INSERT INTO portions(trip_id,item_id,member_id,membership_epoch,kind,qty,state) VALUES($1,$2,$3,$4,'claim',$5,'planned')`,
          [t, item_id, v.member_id, v.membership_epoch, v.claim_qty],
        );
  }
  await db.query(
    "UPDATE share_proposals SET status=$2,result_item_id=$3 WHERE id=$1",
    [pid, status, item_id],
  );
  if (status === "converted")
    await db.query("SELECT retire_converted_sources($1)", [t]);
  const data = {
    proposal_id: pid,
    status,
    item_id,
    gap_qty: item_id ? gap / 1000 : undefined,
  };
  return {
    tripId: t,
    epoch,
    revision: await event(c, t, member, "vote", {
      ...data,
      choice: x.choice,
      claim_qty: x.claim_qty,
    }),
    data,
  };
}
