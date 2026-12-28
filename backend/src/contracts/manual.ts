import { z } from "zod";
export class Failure extends Error {
  constructor(
    public code: string,
    public status = 409,
    public revision?: number,
    public fields?: string[],
  ) {
    super(code);
  }
}
export function check(
  value: unknown,
  code = "INVALID_INPUT",
  status = 400,
  revision?: number,
): asserts value {
  if (!value) throw new Failure(code, status, revision);
}
export function input(value: unknown, ...fields: string[]): asserts value {
  if (!value) throw new Failure("INVALID_INPUT", 400, undefined, fields);
}
// PostgreSQL text and jsonb cannot contain NUL or unpaired surrogates.
export function validText(value: string) {
  return !/[\u0000\uD800-\uDFFF]/u.test(value);
}
export const id = z.uuid().toLowerCase(),
  str = z.string().trim().min(1).max(100).refine(validText),
  rev = z.int().min(0).max(2147483647);
export const displayName = z
  .string()
  .normalize("NFKC")
  .trim()
  .min(1)
  .max(24)
  .refine(
    (s) =>
      validText(s) &&
      !/[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(s) &&
      /[^\s\p{Cf}]/u.test(s),
  );
export const renameMember = z.strictObject({
  expected_revision: rev,
  display_name: displayName,
});
export const qty = z
  .number()
  .positive()
  .max(999999999.999)
  .refine((n) => Number(n.toFixed(3)) === n);
const fields = { name: str, unit: str, target_qty: qty };
const item = { item_id: id },
  portion = { portion_id: id };
const preference = z.enum(["unknown", "willing", "unwilling"]);
export const audience = z.array(id).min(1).max(1000).optional();
export const op = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("set_profile"),
    ...portion,
    use: str,
    spec: str,
    usage_group: str,
    sharing_preference: preference,
  }),
  z.strictObject({
    op: z.literal("add_item"),
    ...fields,
    audience_member_ids: audience,
    target_qty: qty.default(1),
    scope: z.enum(["personal", "shared"]),
    priority: z
      .enum(["required", "recommended", "optional"])
      .default("required"),
  }),
  z
    .strictObject({
      op: z.literal("edit_item"),
      ...item,
      ...z.object(fields).partial().shape,
    })
    .refine((x) => Object.keys(x).length > 2, { path: ["name"] }),
  z.strictObject({ op: z.enum(["remove_item", "decline", "make_private", "make_personal"]), ...item }),
  z.strictObject({
    op: z.literal("select_optional"),
    ...item,
    selected: z.boolean(),
  }),
  z.strictObject({
    op: z.literal("confirm"),
    ...item,
    qty,
    sharing_preference: preference.default("unknown"),
  }),
  z.strictObject({ op: z.enum(["claim", "bring_self"]), ...item, qty }),
  z.strictObject({ op: z.literal("release"), ...portion }),
  z.strictObject({ op: z.literal("set_quantity"), ...portion, qty }),
  z.strictObject({
    op: z.literal("set_state"),
    ...portion,
    state: z.enum(["planned", "last", "packed", "carried"]),
  }),
]);
export type Change = z.infer<typeof op>;
const list = z.array(str).max(50);
export const trip = z
  .strictObject({
    city: str,
    place_id: str,
    date_text: str,
    start_date: z.iso.date().refine((x) => !x.startsWith("0000-")),
    end_date: z.iso.date().refine((x) => !x.startsWith("0000-")),
    planned_people: z.int().positive().max(1000).nullable(),
    activities: list,
    constraints: list,
  })
  .partial();
export const timezone = str.refine((t) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: t });
    return !/^[+-]/.test(t);
  } catch {
    return false;
  }
});
const version = { expected_revision: rev },
  mode = z.enum(["solo", "group"]);
export const actions = {
  changes: z.strictObject({
    ...version,
    operations: z.array(op).min(1).max(100),
  }),
  invites: z.strictObject({
    ...version,
    expires_at: z.iso.datetime({ offset: true }).optional(),
    max_uses: z.int().positive().max(1000).optional(),
  }),
  "owner-transfer": z.strictObject({ ...version, target_member_id: id }),
  leave: z.strictObject(version),
  "closure-intents": z.strictObject(version),
  dissolve: z.strictObject({
    ...version,
    confirmation_token: str,
    confirm: z.literal(true),
  }),
  update: z
    .strictObject({
      ...version,
      ...trip.shape,
      place_id: str.nullish(),
      timezone: timezone.optional(),
      mode: mode.optional(),
    })
    .refine((x) => Object.keys(x).length > 1, { path: ["trip"] }),
  revoke: z.strictObject(version),
};
export const create = z
  .strictObject({
    ...version,
    display_name: displayName.optional(),
    draft_id: id,
    mode,
    generate: z.boolean().default(false),
    preview_id: id.optional(),
    selections: z
      .array(z.strictObject({ candidate_id: id, quantity: qty.optional() }))
      .max(100)
      .optional(),
    additions: z
      .array(
        z.strictObject({
          name: str,
          unit: str,
          quantity: qty,
          scope: z.enum(["personal", "shared"]),
          only_me: z.boolean().optional(),
        }),
      )
      .max(100)
      .optional(),
  })
  .refine(
    (x) => !x.generate || !(x.preview_id || x.selections || x.additions),
    { path: ["generate"] },
  )
  .refine((x) => !!x.preview_id === !!x.selections, { path: ["selections"] });
