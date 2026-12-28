import { Context, validate, Result } from "../trips/service";
import { Db } from "../../adapters/db";
import { check } from "../../contracts/manual";
import { draft, patch } from "../../contracts/phase";
import { ParseInput, parse } from "../../skills/understand-trip";

export async function saveDraft(
  db: Db,
  id: string,
  data: ParseInput["data"],
  clarification: string,
  prompted: boolean,
  parsed?: ReturnType<typeof parse>,
) {
  const missing = validate(data);
  const needCity = missing.includes("city");
  let question = parsed?.question ?? null;
  if (needCity)
    question = prompted
      ? null
      : question && /哪里|目的地|哪座|哪儿|城市/.test(question)
        ? question
        : "这次旅行去哪里？";
  else if (question && clarification === "unused") clarification = "asked";
  else question = null;
  const row = (
    await db.query(
      `UPDATE drafts SET trip_data=$2,missing=$3,clarification=$4,destination_prompted=$5,updated_at=now() WHERE id=$1 RETURNING revision`,
      [id, data, missing, clarification, prompted || needCity],
    )
  ).rows[0];
  return {
    draft_id: id,
    revision: row.revision,
    trip: data,
    changes: parsed?.changes ?? [],
    missing,
    question,
    clarification,
    issues: parsed?.missing ?? [],
  };
}
export async function prepareDraft(
  c: Context,
  t: string,
  body: unknown,
  enqueue: (id: string, v: number, input: ParseInput) => Promise<Result>,
): Promise<Result> {
  const { db, user } = c;
  const b = t ? patch.parse(body) : draft.parse(body);
  const old = t
    ? (
        await db.query(
          "SELECT * FROM drafts WHERE id=$1 AND user_id=$2 AND status='open' FOR UPDATE",
          [t, user],
        )
      ).rows[0]
    : (
        await db.query(
          "INSERT INTO drafts(user_id,trip_data,missing) VALUES($1,'{}','{}') RETURNING *",
          [user],
        )
      ).rows[0];
  check(old, "FORBIDDEN", 403);
  if ("expected_revision" in b)
    check(
      old.revision === b.expected_revision,
      "REVISION_CONFLICT",
      409,
      old.revision,
    );
  const data = {
    ...old.trip_data,
    ...b.trip,
    ...(b.timezone ? { timezone: b.timezone } : {}),
  };
  if (b.trip?.city && b.trip.city !== old.trip_data.city && !b.trip.place_id)
    delete data.place_id;
  if ((b.trip?.start_date || b.trip?.end_date) && !b.trip.date_text)
    delete data.date_text;
  if (data.start_date && data.end_date)
    data.days =
      1 + (Date.parse(data.end_date) - Date.parse(data.start_date)) / 86400000;
  const clarification =
    "clarification" in b && b.clarification === "skipped"
      ? "skipped"
      : old.clarification;
  if (t) {
    await db.query("UPDATE drafts SET revision=revision+1 WHERE id=$1", [t]);
    await db.query(
      `UPDATE operations SET status='cancelled',error_code='PREVIEW_EXPIRED'
       WHERE draft_id=$1 AND module='G' AND status IN ('queued','running')`,
      [t],
    );
  }
  const revision = old.revision + (t ? 1 : 0);
  if (b.text) {
    await db.query(
      "UPDATE drafts SET trip_data=$2,missing=$3,clarification=$4 WHERE id=$1",
      [old.id, data, validate(data), clarification],
    );
    return enqueue(old.id, revision, {
      text: b.text,
      data,
      clarification,
      now: new Date().toISOString(),
    });
  }
  return {
    status: t ? 200 : 201,
    revision,
    data: await saveDraft(
      db,
      old.id,
      data,
      clarification,
      old.destination_prompted,
    ),
  };
}
