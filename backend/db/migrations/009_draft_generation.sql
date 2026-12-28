-- Initial generation belongs to the private draft. Existing trip generation
-- and all checks remain scoped to a participating member and their epoch.
ALTER TABLE operations DROP CONSTRAINT operations_check,
  ADD CONSTRAINT operation_scope CHECK (
    (module IN ('P','G') AND draft_id IS NOT NULL AND trip_id IS NULL AND membership_epoch IS NULL)
    OR (module IN ('G','C') AND trip_id IS NOT NULL AND membership_epoch IS NOT NULL AND draft_id IS NULL)
  );
CREATE UNIQUE INDEX one_draft_generation ON operations(draft_id,input_revision)
  WHERE draft_id IS NOT NULL AND module='G' AND status IN ('queued','running','uncertain');

ALTER TABLE weather_snapshots ALTER COLUMN trip_id DROP NOT NULL,
  ADD COLUMN draft_id uuid REFERENCES drafts,
  ADD CONSTRAINT weather_scope CHECK (num_nonnulls(draft_id,trip_id)=1);
CREATE INDEX draft_forecast ON weather_snapshots(draft_id,place_id,fetched_at DESC)
  WHERE draft_id IS NOT NULL;
