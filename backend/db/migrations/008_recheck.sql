-- One actionable suggestion may still be present in several later checks.
-- Keep its original decision target and the evidence for each run's membership.
CREATE TABLE check_carryovers (
  trip_id uuid NOT NULL,
  run_id uuid NOT NULL,
  suggestion_id uuid NOT NULL,
  PRIMARY KEY (run_id, suggestion_id),
  FOREIGN KEY (trip_id,run_id) REFERENCES ai_runs(trip_id,id),
  FOREIGN KEY (trip_id,suggestion_id) REFERENCES suggestions(trip_id,id)
);
CREATE INDEX check_carryovers_by_suggestion ON check_carryovers(suggestion_id);
CREATE INDEX suggestions_by_run ON suggestions(run_id);
CREATE INDEX pending_suggestion_subject ON suggestions(trip_id,subject_key)
  WHERE status='pending';

-- A renamed addition can satisfy the original request even when its name no
-- longer matches. Never infer that link from another member's decisions.
ALTER TABLE decisions
  ADD COLUMN added_item_id uuid,
  ADD COLUMN added_name text,
  ADD FOREIGN KEY (trip_id,added_item_id) REFERENCES items(trip_id,id),
  ADD CHECK ((added_item_id IS NULL) = (added_name IS NULL));
