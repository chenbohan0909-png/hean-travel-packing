import { Pool } from "pg";
import { Db, transaction, fingerprint } from "../../adapters/db";
import {
  Location,
  Providers,
  Weather,
  unavailable,
} from "../../adapters/providers";
import { check, validText } from "../../contracts/manual";
import { ParseInput } from "../../skills/understand-trip";

export function draftLocation(trip: ParseInput["data"]): Location | null {
  const { city, place_id, start_date, end_date, timezone } = trip;
  if (!city || !start_date || !end_date) return null;
  return { city, place_id: place_id ?? null, start_date, end_date, timezone };
}

// Always call the provider outside a transaction. Cache only in this draft.
export async function draftWeather(
  pool: Pool,
  p: Providers,
  id: string,
  revision: number,
  trip: ParseInput["data"],
) {
  const loc = draftLocation(trip);
  if (!loc)
    return {
      weather: { status: "not_requested", detail: null, source: null },
      weather_note: null,
    };
  const w = await weather(pool, p, loc, { draft_id: id }, async (db) => {
    const current = await db.query(
      "SELECT FROM drafts WHERE id=$1 AND revision=$2 AND status='open' FOR UPDATE",
      [id, revision],
    );
    check(current.rowCount, "REVISION_CONFLICT", 409);
  });
  const note =
    w.value.status === "unavailable"
      ? "未获取到天气，先按行程和人数准备。"
      : w.value.status === "sample"
        ? "样例天气 · " + w.value.detail
        : w.value.detail;
  return {
    weather: w.value,
    weather_note: note,
    weather_expires_at: w.expires,
  };
}
export async function weather(
  pool: Pool,
  p: Providers,
  loc: Location,
  owner: { trip_id?: string; draft_id?: string },
  lock: (db: Db) => Promise<unknown>,
) {
  const place = fingerprint(loc);
  const args = [
    owner.trip_id,
    place,
    loc.start_date,
    loc.end_date,
    owner.draft_id,
  ];
  const query = `SELECT * FROM weather_snapshots WHERE (trip_id=$1 OR draft_id=$5) AND place_id=$2 AND start_date=$3 AND end_date=$4
 AND expires_at>clock_timestamp() AND (status='forecast' OR (draft_id IS NOT NULL AND
   (status='sample' OR fetched_at>clock_timestamp()-interval '1 minute')))
 ORDER BY fetched_at DESC LIMIT 1`;
  const cached = (await pool.query(query, args)).rows[0];
  if (cached)
    return {
      value: {
        status: cached.status,
        detail: cached.detail,
        source: cached.source,
      } as Weather,
      id: cached.id,
      expires: cached.expires_at as Date,
    };
  let value: Weather = unavailable;
  if (p.weather) {
    try {
      // Geocoding and forecast are two consecutive round trips.
      const signal = AbortSignal.timeout(12000);
      const result = await abortable(p.weather(loc, signal), signal);
      if (
        (result.status === "forecast" || result.status === "sample") &&
        result.detail?.trim() &&
        result.source?.trim() &&
        validText(result.detail) &&
        validText(result.source)
      )
        value = {
          status: result.status,
          detail: result.detail,
          source: result.source,
        };
    } catch {
      value = unavailable;
    }
  }
  const row = await transaction(pool, async (db) => {
    await lock(db);
    return (
      await db.query(
        `INSERT INTO weather_snapshots(trip_id,place_id,start_date,end_date,draft_id,status,detail,source,expires_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp()+interval '15 minutes') RETURNING id,expires_at`,
        [...args, value.status, value.detail, value.source],
      )
    ).rows[0];
  });
  return { value, id: row.id, expires: row.expires_at as Date };
}
export async function abortable<T>(promise: Promise<T>, signal: AbortSignal) {
  signal.throwIfAborted();
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(Error("timeout")), {
        once: true,
      }),
    ),
  ]);
}
