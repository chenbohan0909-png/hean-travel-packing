import { Db, digest } from "../../adapters/db";
import {
  actions,
  check,
  input,
  Failure,
  renameMember,
  trip,
} from "../../contracts/manual";
import { apply, initialize, snapshot } from "../checklist/service";
import { z } from "zod";
export type Context = {
  db: Db;
  user: string;
  request: string;
  token: string;
  inviteHours?: number;
  inviteUses?: number;
};
export type Result = {
  data: unknown;
  status?: number;
  revision?: number;
  tripId?: string;
  epoch?: number;
  secret?: string;
  operationId?: string;
};
export function validate(d: z.infer<typeof trip>, prefix = "trip.") {
  if (d.start_date && d.end_date)
    input(
      d.start_date <= d.end_date,
      prefix + "start_date",
      prefix + "end_date",
    );
  return (["city", "start_date", "end_date"] as const).filter((k) => !d[k]);
}
export async function event(
  c: Context,
  t: string,
  m: string,
  op: string,
  delta: unknown = {},
  initial = false,
) {
  const { db } = c;
  const revision = initial
    ? 1
    : (
        await db.query(
          "UPDATE trips SET revision=revision+1,updated_at=clock_timestamp() WHERE id=$1 RETURNING revision",
          [t],
        )
      ).rows[0].revision;
  await db.query("INSERT INTO trip_events VALUES($1,$2,$3,$4,$5,$6)", [
    t,
    revision,
    m,
    op,
    JSON.stringify(delta),
    c.request,
  ]);
  return revision as number;
}
export async function load(db: Db, t: string, user: string, join = false) {
  const a = (await db.query("SELECT * FROM trips WHERE id=$1 FOR UPDATE", [t]))
    .rows[0];
  check(
    a?.status === "active",
    join ? "INVITE_INVALID" : "FORBIDDEN",
    join ? 410 : 403,
  );
  const members = (
    await db.query<{
      member_id: string;
      user_id: string;
      display_name: string;
      role: string;
      membership_epoch: number;
    }>(
      "SELECT id AS member_id,user_id,display_name,role,membership_epoch FROM trip_members WHERE trip_id=$1 AND participating ORDER BY joined_at,id",
      [t],
    )
  ).rows;
  const me = members.find((m) => m.user_id === user);
  if (!join) check(me, "FORBIDDEN", 403);
  const waiting =
    a.planned_people == null ? null : a.planned_people - members.length;
  const contextVersion = (
    await db.query(
      "SELECT coalesce(max(revision),0) version FROM trip_events WHERE trip_id=$1 AND op IN ('update','join','leave')",
      [t],
    )
  ).rows[0].version;
  return { a, members, me, waiting, contextVersion };
}
export async function rename(
  c: Context,
  t: string,
  body: unknown,
): Promise<Result> {
  const x = renameMember.parse(body);
  const { a, me, members } = await load(c.db, t, c.user);
  check(
    x.expected_revision === a.revision,
    "REVISION_CONFLICT",
    409,
    a.revision,
  );
  const member = me!;
  if (
    members.some(
      (m) =>
        m.member_id !== member.member_id && m.display_name === x.display_name,
    )
  )
    throw new Failure("DISPLAY_NAME_TAKEN", 409, a.revision, ["display_name"]);
  const data = { member_id: member.member_id, display_name: x.display_name };
  let revision = a.revision;
  if (member.display_name !== x.display_name) {
    await c.db.query("UPDATE trip_members SET display_name=$2 WHERE id=$1", [
      member.member_id,
      x.display_name,
    ]);
    revision = await event(c, t, member.member_id, "rename", {
      member_id: member.member_id,
    });
  }
  return { tripId: t, epoch: member.membership_epoch, revision, data };
}

async function invitation(c: Context, token: string) {
  const { db, user } = c;
  const hash = digest(token);
  const t = (
    await db.query("SELECT trip_id FROM invites WHERE token_digest=$1", [hash])
  ).rows[0]?.trip_id;
  check(t, "INVITE_INVALID", 410);
  const { a, me, waiting, members } = await load(db, t, user, true);
  const invite = (
    await db.query(
      "SELECT * FROM invites WHERE token_digest=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp()",
      [hash],
    )
  ).rows[0];
  check(invite && a.mode === "group", "INVITE_INVALID", 410);
  if (!me) {
    check(
      invite.max_uses == null || invite.used_count < invite.max_uses,
      "INVITE_INVALID",
      410,
    );
    check(waiting === null || waiting > 0, "TRIP_FULL", 409);
  }
  return { t, a, me, members, invite };
}

export async function previewInvite(
  c: Context,
  token: string,
): Promise<Result> {
  const { a, me, members, invite } = await invitation(c, token);
  // Explicit allowlist: never send member IDs, activities, constraints or a checklist.
  return {
    data: {
      city: a.city,
      start_date: a.start_date,
      end_date: a.end_date,
      timezone: a.timezone,
      planned_people: a.planned_people,
      joined_people: members.length,
      inviter_display_name:
        members.find((m) => m.user_id === invite.created_by)?.display_name ??
        null,
      owner_display_name: members.find((m) => m.role === "owner")!.display_name,
      expires_at: invite.expires_at,
      already_joined: !!me,
    },
  };
}

export async function joinTrip(
  c: Context,
  token: string,
  requested?: string,
): Promise<Result> {
  const { db, user } = c;
  const { t, a, me, members, invite } = await invitation(c, token);
  if (me)
    return {
      tripId: t,
      epoch: me.membership_epoch,
      revision: a.revision,
      data: {
        trip_id: t,
        member_id: me.member_id,
        display_name: me.display_name,
        membership_epoch: me.membership_epoch,
        join_state: "already_active",
      },
    };
  const base: string =
    requested ??
    (await db.query("SELECT display_name FROM users WHERE id=$1", [user]))
      .rows[0].display_name;
  const used = new Set(members.map((m) => m.display_name));
  if (requested && used.has(requested))
    throw new Failure("DISPLAY_NAME_TAKEN", 409, undefined, ["display_name"]);
  let name = Array.from(base).slice(0, 24).join("");
  for (let n = 2; used.has(name); n++) {
    const suffix = "·" + n;
    name =
      Array.from(base)
        .slice(0, 24 - suffix.length)
        .join("") + suffix;
  }
  const m = (
    await db.query(
      `INSERT INTO trip_members(trip_id,user_id,display_name) VALUES($1,$2,$3)
 ON CONFLICT(trip_id,user_id) DO UPDATE SET display_name=excluded.display_name,participating=true,left_at=null,joined_at=now(),membership_epoch=trip_members.membership_epoch+1 RETURNING id,membership_epoch`,
      [t, user, name],
    )
  ).rows[0];
  await initialize(db, t, undefined, m.id);
  await db.query("UPDATE invites SET used_count=used_count+1 WHERE id=$1", [
    invite.id,
  ]);
  return {
    tripId: t,
    epoch: m.membership_epoch,
    revision: await event(c, t, m.id, "join"),
    data: {
      trip_id: t,
      member_id: m.id,
      display_name: name,
      membership_epoch: m.membership_epoch,
      join_state: m.membership_epoch === 1 ? "joined" : "rejoined",
    },
  };
}
export async function mutate(
  c: Context,
  t: string,
  action: keyof typeof actions,
  body: unknown,
  inviteId?: string,
): Promise<Result> {
  const { db, user, token } = c;
  const { a, members, me, waiting } = await load(db, t, user);
  const m = me!.member_id,
    epoch = me!.membership_epoch;
  const b = actions[action].parse(body);
  if (action !== "changes" && action !== "leave" && action !== "update")
    check(user === a.owner_id, "FORBIDDEN", 403);
  check(
    b.expected_revision === a.revision,
    action === "dissolve" ? "CLOSURE_CHANGED" : "REVISION_CONFLICT",
    409,
    a.revision,
  );
  const r: Result = { tripId: t, epoch, data: { trip_id: t } };
  let delta: unknown = {};
  switch (action) {
    case "changes": {
      const edits = await apply(
        db,
        t,
        m,
        epoch,
        actions.changes.parse(body).operations,
        a.revision,
      );
      const { items, progress, quantity_gaps } = await snapshot(
        db,
        t,
        m,
        waiting,
      );
      r.data = {
        quantity_gaps,
        changed_items: items.filter((i) => edits.changed.has(i.item_id)),
        progress,
      };
      delta = edits.delta;
      break;
    }
    case "update": {
      const x = actions.update.parse(body);
      if (user !== a.owner_id)
        check(
          Object.keys(x).every((k) =>
            ["activities", "expected_revision"].includes(k),
          ),
          "FORBIDDEN",
          403,
        );
      const next = { ...a, ...x };
      // A geocoding identifier is specific to the old city. Never carry it over implicitly.
      if (next.city !== a.city && x.place_id === undefined)
        next.place_id = null;
      const moved =
        next.city !== a.city ||
        next.place_id !== a.place_id ||
        next.timezone !== a.timezone;
      if ((x.start_date || x.end_date) && !x.date_text) next.date_text = null;
      if (user !== a.owner_id)
        check(
          a.activities.every((value: string) =>
            next.activities.includes(value),
          ),
          "FORBIDDEN",
          403,
        );
      validate(next, "");
      input(
        next.planned_people == null || next.planned_people >= members.length,
        "planned_people",
      );
      input(
        next.mode !== "solo" || next.planned_people === 1,
        "mode",
        "planned_people",
      );
      if (next.mode === "group" && a.mode === "solo")
        input(next.planned_people > 1, "planned_people");
      if (next.mode === "solo")
        await db.query(
          "UPDATE invites SET revoked_at=now() WHERE trip_id=$1 AND revoked_at IS NULL",
          [t],
        );
      await db.query(
        `UPDATE trips SET mode=$2,planned_people=$3,activities=$4,constraints=$5,start_date=$6,end_date=$7,
         date_text=$8,city=$9,place_id=$10,timezone=$11 WHERE id=$1`,
        [
          t,
          next.mode,
          next.planned_people,
          next.activities,
          next.constraints,
          next.start_date,
          next.end_date,
          next.date_text,
          next.city,
          next.place_id,
          next.timezone,
        ],
      );
      if (moved) {
        // Retire derived results under the trip lock, even for A → B → A.
        // An uncertain provider call must never be automatically dispatched again.
        await db.query(
          `UPDATE operations SET status='cancelled',
           error_code=CASE WHEN module='G' THEN 'PREVIEW_EXPIRED' ELSE 'STALE_SUGGESTION' END
           WHERE trip_id=$1 AND status IN ('queued','running')`,
          [t],
        );
        await db.query(
          "UPDATE weather_snapshots SET expires_at=clock_timestamp() WHERE trip_id=$1 AND expires_at>clock_timestamp()",
          [t],
        );
        await db.query(
          "UPDATE generation_previews SET status='expired' WHERE trip_id=$1 AND status='pending'",
          [t],
        );
        await db.query(
          "UPDATE suggestions SET status='expired' WHERE trip_id=$1 AND status='pending'",
          [t],
        );
        await db.query(
          "UPDATE check_reuse SET status='inactive' WHERE trip_id=$1 AND status='active'",
          [t],
        );
      }
      delta = moved
        ? {
            ...x,
            city: next.city,
            place_id: next.place_id,
            timezone: next.timezone,
          }
        : x;
      r.data = { changes: delta };
      break;
    }
    case "invites": {
      input(a.mode === "group", "mode");
      const x = actions.invites.parse(body);
      const expires = x.expires_at
        ? new Date(x.expires_at)
        : new Date(Date.now() + (c.inviteHours ?? 24) * 3600000);
      input(expires.getTime() > Date.now(), "expires_at");
      r.data = (
        await db.query(
          "INSERT INTO invites(trip_id,created_by,token_digest,expires_at,max_uses) VALUES($1,$2,$3,$4,$5) RETURNING id AS invite_id,expires_at,max_uses",
          [t, user, digest(token), expires, x.max_uses ?? c.inviteUses],
        )
      ).rows[0];
      r.secret = "token";
      r.status = 201;
      break;
    }
    case "revoke":
      check(
        (
          await db.query(
            "UPDATE invites SET revoked_at=now() WHERE trip_id=$1 AND id=$2 AND revoked_at IS NULL",
            [t, inviteId],
          )
        ).rowCount,
        "INVITE_INVALID",
        410,
      );
      break;
    case "owner-transfer": {
      const target = members.find(
        (x) => x.member_id === actions[action].parse(body).target_member_id,
      );
      input(target && target.member_id !== m, "target_member_id");
      await db.query("UPDATE trip_members SET role='member' WHERE id=$1", [m]);
      await db.query("UPDATE trip_members SET role='owner' WHERE id=$1", [
        target.member_id,
      ]);
      await db.query("UPDATE trips SET owner_id=$2 WHERE id=$1", [
        t,
        target.user_id,
      ]);
      delta = r.data = { owner_id: target.user_id };
      break;
    }
    case "leave": {
      check(user !== a.owner_id, "OWNER_TRANSFER_REQUIRED", 409);
      const old = await db.query(
        "UPDATE portions SET revoked_at=now() WHERE member_id=$1 AND revoked_at IS NULL RETURNING kind",
        [m],
      );
      await db.query(
        "UPDATE trip_members SET participating=false,left_at=now() WHERE id=$1",
        [m],
      );
      await db.query(
        "SELECT refresh_optional_shared($1), retire_converted_sources($1)",
        [t],
      );
      delta = r.data = {
        released_count: old.rows.filter((p) => p.kind === "claim").length,
      };
      break;
    }
    case "closure-intents": {
      const expires = new Date(Date.now() + 300000);
      await db.query(
        "INSERT INTO closure_intents(token_digest,trip_id,actor_id,membership_epoch,base_revision,expires_at) VALUES($1,$2,$3,$4,$5,$6)",
        [digest(token), t, user, epoch, a.revision, expires],
      );
      return {
        ...r,
        revision: a.revision,
        secret: "confirmation_token",
        data: { expires_at: expires, affected_people: members.length },
      };
    }
    case "dissolve":
      check(
        (
          await db.query(
            "UPDATE closure_intents SET consumed_at=now() WHERE token_digest=$1 AND trip_id=$2 AND actor_id=$3 AND membership_epoch=$4 AND base_revision=$5 AND consumed_at IS NULL AND expires_at>clock_timestamp()",
            [
              digest(actions.dissolve.parse(body).confirmation_token),
              t,
              user,
              epoch,
              a.revision,
            ],
          )
        ).rowCount,
        "CONFIRMATION_EXPIRED",
        410,
      );
      await db.query(
        "UPDATE invites SET revoked_at=now() WHERE trip_id=$1 AND revoked_at IS NULL",
        [t],
      );
      r.data = (
        await db.query(
          "UPDATE trips SET status='deleted',deleted_by=$2,deleted_at=now() WHERE id=$1 RETURNING id AS trip_id,status,deleted_at",
          [t, user],
        )
      ).rows[0];
  }
  r.revision = await event(c, t, m, action, delta);
  return r;
}
