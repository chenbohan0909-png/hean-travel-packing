import { Facts } from "../../checks/route";
import { normalizeItemName, Suggestion } from "../../checks/checks";
import { Db, fingerprint } from "../../adapters/db";
import { load } from "../trips/service";
import { snapshot } from "../checklist/service";
import { known } from "../../skills/understand-trip";
import { Location } from "../../adapters/providers";
import { check, qty, str } from "../../contracts/manual";

export type Access = Awaited<ReturnType<typeof load>>;
type Item = Awaited<ReturnType<typeof snapshot>>["items"][number];
type Ref = { item_id: string; portion_id?: string; member_id: string | null };
export type Evidence = Suggestion & { refs: Ref[]; needs_profile?: boolean };
type Suppression = {
  subject_key: string;
  condition_key: string;
  action: string;
  added_item_id: string | null;
  added_name: string | null;
  substitute_item_id: string | null;
  substitute_digest: string | null;
  evidence: Evidence;
};
export function context({ a, members, contextVersion }: Access) {
  return fingerprint([
    contextVersion,
    a.city,
    a.place_id,
    a.mode,
    a.timezone,
    a.start_date,
    a.end_date,
    a.date_text,
    a.planned_people,
    a.activities,
    a.constraints,
    members.map((m) => [m.member_id, m.membership_epoch]).sort(),
  ]);
}
export async function view(db: Db, access: Access) {
  const { a, me, members, waiting } = access;
  const { items, quantity_gaps } = await snapshot(
    db,
    a.id,
    me!.member_id,
    waiting,
  );
  const decisions = (
    await db.query<Suppression>(
      `SELECT d.subject_key,d.condition_key,d.action,d.substitute_item_id,d.substitute_digest,
        d.added_item_id,d.added_name,s.evidence
 FROM decisions d JOIN suggestions s ON s.id=d.suggestion_id WHERE d.trip_id=$1 AND d.actor_member_id=$2 AND d.membership_epoch=$3
 AND (d.action IN ('ignore','substitute') OR d.added_item_id IS NOT NULL) ORDER BY d.created_at`,
      [a.id, me!.member_id, me!.membership_epoch],
    )
  ).rows;
  const location: Location = {
    city: a.city,
    place_id: a.place_id,
    start_date: a.start_date,
    end_date: a.end_date,
    timezone: a.timezone,
  };
  return {
    weatherKey: null as string | null,
    actorMemberId: me!.member_id,
    revision: a.revision as number,
    trip: known(a as Parameters<typeof known>[0]),
    location,
    items,
    quantity_gaps,
    decisions,
    members: members.map((m) => ({
      id: m.member_id,
      epoch: m.membership_epoch,
    })),
    context: context(access),
  };
}
export type View = Awaited<ReturnType<typeof view>>;
export function subject(e: Evidence) {
  const refs = e.refs.map((r) => [r.item_id, r.portion_id, r.member_id]).sort();
  return fingerprint([
    e.kind,
    e.kind === "duplicate" ? null : normalizeItemName(e.name),
    e.member,
    refs,
  ]);
}
export function substituteKey(i: Item | undefined, member: string) {
  if (
    !i ||
    i.activation_state !== "active" ||
    !i.portions.some(
      (p) =>
        p.qty &&
        (p.kind === "claim" || p.member_id === member) &&
        p.state !== "declined",
    )
  )
    return null;
  return fingerprint([
    i.item_id,
    i.unit,
    i.name,
    i.portions
      .filter((p) => p.kind === "claim" || p.member_id === member)
      .map((p) => [p.portion_id, p.membership_epoch, p.qty, p.state]),
  ]);
}
export function weatherDependent(e: Evidence) {
  return (
    (e.kind === "missing" || e.kind === "accessory") &&
    /天气|气温|高温|低温|预报|降水|雨|雪|日晒|紫外线|风力|°C|℃/.test(e.reason)
  );
}
export function condition(v: View, e: Evidence, legacy = false) {
  const refs = [...e.refs]
    .sort((a, b) =>
      (a.portion_id ?? a.item_id).localeCompare(b.portion_id ?? b.item_id),
    )
    .map((r) => {
      const i = v.items.find((x) => x.item_id === r.item_id);
      // A rename can keep the same row ID, unit and target. Reject a stale
      // quantity reference without changing the digest of unaffected rows.
      if (!i || (e.kind === "quantity" && i.name !== e.name)) return null;
      if (e.kind === "quantity")
        return [
          i.item_id,
          i.unit,
          i.target_qty,
          i.activation_state,
          i.portions
            .filter((p) => p.kind === "claim")
            .map((p) => [
              p.portion_id,
              p.qty,
              p.member_id === v.actorMemberId ? p.state : null,
            ]),
        ];
      const ps = r.portion_id
        ? i.portions.filter((p) => p.portion_id === r.portion_id)
        : i.portions;
      return [
        i.item_id,
        i.name,
        i.unit,
        i.target_qty,
        ps.map((p) => [
          p.member_id,
          p.membership_epoch,
          p.qty,
          p.state,
          p.sharing_preference,
          p.profile,
        ]),
      ];
    });
  const matches = ["missing", "accessory"].includes(e.kind)
    ? v.items.filter(
        (i) => normalizeItemName(i.name) === normalizeItemName(e.name),
      )
    : [];
  const related = (values: string[]) =>
    values.filter((s) => e.reason.includes(s) || s.includes(e.name));
  const relatedActivities = related(v.trip.activities);
  // Ignore unrelated edits such as luggage restrictions. A new rule naming
  // the item (or a cited activity) must still invalidate the old decision.
  const relevantConstraints = v.trip.constraints.filter(
    (s) =>
      e.reason.includes(s) ||
      s.includes(e.name) ||
      relatedActivities.some((a) => s.includes(a)),
  );
  const trigger =
    e.kind === "quantity"
      ? null
      : e.kind === "duplicate"
        ? [...v.trip.activities, ...v.trip.constraints].filter((s) =>
            e.refs.some((r) =>
              s.includes(
                v.items.find((i) => i.item_id === r.item_id)?.name ?? "",
              ),
            ),
          )
        : [
            {
              ...v.trip,
              activities: legacy
                ? relatedActivities.length
                  ? relatedActivities
                  : v.trip.activities
                : relatedActivities.sort(),
              constraints: legacy
                ? v.trip.constraints
                : relevantConstraints.sort(),
            },
            v.location,
          ];
  return fingerprint([
    trigger,
    weatherDependent(e) ? v.weatherKey : null,
    refs,
    matches,
    e.member ? v.members.find((m) => m.id === e.member) : null,
  ]);
}
export function active(v: View, d: Suppression) {
  if (d.added_item_id) {
    const item = v.items.find((i) => i.item_id === d.added_item_id);
    if (
      !item ||
      item.name !== d.added_name ||
      item.activation_state !== "active" ||
      (item.scope === "personal" &&
        !item.portions.some(
          (p) =>
            p.member_id === v.actorMemberId &&
            p.selection_state === "selected" &&
            p.state !== "declined",
        ))
    )
      return false;
    // Compare the original conditions without counting the item we just added.
    return (
      condition(
        { ...v, items: v.items.filter((i) => i.item_id !== item.item_id) },
        d.evidence,
      ) === d.condition_key
    );
  }
  if (
    condition(v, d.evidence) !== d.condition_key &&
    condition(v, d.evidence, true) !== d.condition_key
  )
    return false;
  return (
    d.action === "ignore" ||
    (!!d.substitute_digest &&
      d.substitute_digest ===
        substituteKey(
          v.items.find((i) => i.item_id === d.substitute_item_id),
          v.actorMemberId,
        ))
  );
}
export function dependency(v: View, e: Evidence) {
  return fingerprint([
    condition(v, e),
    v.decisions
      .filter((d) => d.subject_key === subject(e) && active(v, d))
      .map((d) => [d.action, d.condition_key, d.substitute_digest]),
  ]);
}
export function project(v: View) {
  const people = Object.fromEntries(
    v.members.map((m, i) => ["m" + (i + 1), m.id]),
  );
  const refs: Record<string, Ref> = {};
  const f: Facts = {
    revision: v.revision,
    snapshot: {
      trip: v.trip,
      items: [],
      members: Object.keys(people).map((id) => ({ id, participating: true })),
      ignored: [],
      alternatives: [],
    },
    demands: [],
    profiles: {},
    exclusions: [],
  };
  for (const d of v.decisions) {
    if (d.added_item_id) continue;
    const valid = active(v, d);
    if (d.action === "ignore") {
      if (valid && d.evidence.kind !== "duplicate")
        f.snapshot.ignored.push({
          name: d.evidence.name,
          condition: d.condition_key,
          active: true,
        });
    } else {
      const item = v.items.find((i) => i.item_id === d.substitute_item_id);
      if (item)
        f.snapshot.alternatives.push({
          original: d.evidence.name,
          substitute: item.name,
          active: valid,
          reason: valid ? "成员已确认替代" : "替代条件已改变",
        });
    }
  }
  function add(i: Item, p?: Item["portions"][number]) {
    const id = "r" + (f.snapshot.items.length + 1);
    const member = p
      ? Object.keys(people).find((k) => people[k] === p.member_id)!
      : null;
    refs[id] = {
      item_id: i.item_id,
      portion_id: p?.portion_id,
      member_id: p?.member_id ?? null,
    };
    f.snapshot.items.push({
      id,
      member,
      name: i.name,
      scope: p?.kind ?? "shared",
      unit: i.unit,
      quantity: p?.qty ?? i.claimed_qty!,
      state:
        p?.state ?? (i.packed_qty === i.claimed_qty ? "packed" : "planned"),
      sharing_preference: p?.sharing_preference ?? "unknown",
      note: null,
    });
    if (p?.profile)
      f.profiles[id] = {
        use: p.profile.use,
        spec: p.profile.spec,
        group: p.profile.usage_group,
      };
    if (!p)
      f.demands.push({
        id,
        target: i.target_qty,
        unit: i.unit,
        basis: "团队目标减有效认领",
      });
  }
  for (const i of v.items) {
    if (i.activation_state !== "active") continue;
    if (i.scope === "shared" && i.claimed_qty) add(i);
    for (const p of i.portions)
      if (p.kind !== "claim" && p.selection_state === "selected" && p.qty)
        add(i, p);
  }
  return { f, refs, people };
}
export function mapSuggestions(
  v: View,
  projection: ReturnType<typeof project>,
  suggestions: Suggestion[],
) {
  const result = new Map<string, Evidence>();
  for (const s of suggestions) {
    str.parse(s.name);
    if (s.quantity !== null) {
      qty.parse(s.quantity);
      str.parse(s.unit);
    }
    const refs = s.item_ids.map((k) => projection.refs[k]);
    const member = s.member ? projection.people[s.member] : null;
    check(s.kind !== "accessory" || refs.length > 0, "AI_OUTPUT_INVALID", 502);
    check(
      s.kind !== "quantity" || s.action === "adjust" || s.action === "review",
      "AI_OUTPUT_INVALID",
      502,
    );
    if (s.kind === "quantity") {
      check(
        normalizeItemName(s.name) ===
          normalizeItemName(
            v.items.find((i) => i.item_id === refs[0].item_id)!.name,
          ),
        "AI_OUTPUT_INVALID",
        502,
      );
      // The canonical quantity reminder below is built from the locked snapshot.
      continue;
    }
    if (s.kind === "missing" || s.kind === "accessory") {
      const matching = v.items.filter(
        (i) => normalizeItemName(i.name) === normalizeItemName(s.name),
      );
      if (
        matching.some(
          (i) =>
            i.scope === "shared" &&
            i.activation_state === "active" &&
            i.unit === s.unit &&
            !member &&
            s.kind === "missing" &&
            !refs.length,
        )
      )
        continue;
      if (matching.length) s.action = "review";
    }
    const e: Evidence = {
      ...s,
      member,
      refs,
      item_ids: refs.map((r) => r.item_id),
    };
    if (e.kind === "duplicate")
      e.needs_profile = s.item_ids.some(
        (id) => !Object.hasOwn(projection.f.profiles, id),
      );
    check(
      (e.kind !== "missing" && e.kind !== "accessory") || e.action !== "adjust",
      "AI_OUTPUT_INVALID",
      502,
    );
    const key = subject(e);
    if (v.decisions.some((d) => d.subject_key === key && active(v, d)))
      continue;
    result.set(key, e);
  }
  // Include completely unclaimed rows, which cannot be sent as positive portions.
  // A provider may omit the gap or return the same gap more than once.
  for (const gap of v.quantity_gaps) {
    const e: Evidence = {
      kind: "quantity",
      action: "adjust",
      member: null,
      name: gap.name,
      unit: gap.unit,
      quantity: gap.gap_qty,
      item_ids: [gap.item_id],
      refs: [{ item_id: gap.item_id, member_id: null }],
      reason: gap.title,
    };
    const key = subject(e);
    if (!v.decisions.some((d) => d.subject_key === key && active(v, d)))
      result.set(key, e);
  }
  return [...result.values()];
}
