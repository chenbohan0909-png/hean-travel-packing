import { z } from "zod";
import {
  audience,
  id,
  qty,
  rev,
  str,
  timezone,
  trip,
  validText,
} from "./manual";
const v = { expected_revision: rev };
export const proposal = z.strictObject({
  ...v,
  source_portion_ids: z.array(id).length(2),
  proposed_name: str,
  unit: str,
  target_qty: qty,
});
export const vote = z
  .strictObject({
    ...v,
    choice: z.enum(["accept", "reject"]),
    claim_qty: z.union([qty, z.literal(0)]).optional(),
  })
  .refine(
    (x) => (x.choice === "accept" ? x.claim_qty !== undefined : !x.claim_qty),
    { path: ["claim_qty"] },
  );
export const generateBody = z.strictObject({
  ...v,
  preview_only: z.boolean().default(false),
});
export const checkBody = z.strictObject(v);
export const previewBody = z.strictObject({
  ...v,
  candidate_ids: z.array(id).min(1).max(100),
});
export const decision = z
  .strictObject({
    ...v,
    action: z.enum(["accept", "modify", "ignore", "substitute"]),
    audience_member_ids: audience,
    substitute_item_id: id.optional(),
    changes: z
      .strictObject({
        name: str.optional(),
        unit: str.optional(),
        target_qty: qty.optional(),
        scope: z.enum(["personal", "shared"]).optional(),
        audience_member_ids: audience,
      })
      .optional(),
  })
  .refine((x) => !x.audience_member_ids || x.action === "accept", {
    path: ["audience_member_ids"],
  })
  .refine((x) => (x.action === "substitute") === !!x.substitute_item_id, {
    path: ["substitute_item_id"],
  })
  .refine(
    (x) =>
      x.action === "modify"
        ? !!x.changes && Object.keys(x.changes).length > 0
        : !x.changes,
    { path: ["changes"] },
  );
const partial = {
  text: z.string().trim().min(1).max(2000).refine(validText).optional(),
  trip: trip.optional(),
};
export const draft = z
  .strictObject({ ...partial, timezone })
  .refine((x) => x.trip || x.text, { path: ["trip"] });
export const patch = z
  .strictObject({
    ...partial,
    ...v,
    timezone: timezone.optional(),
    clarification: z.enum(["skipped", "answered"]).optional(),
  })
  .refine((x) => x.trip || x.text || x.clarification || x.timezone, {
    path: ["trip"],
  });
