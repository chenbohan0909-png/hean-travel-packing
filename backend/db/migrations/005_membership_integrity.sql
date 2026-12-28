-- A transfer touches both membership rows and the trip. Check the final state
-- at commit, so neither insert order nor the intermediate transfer is rejected.
CREATE FUNCTION verify_trip_owner() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  t uuid;
BEGIN
  IF TG_TABLE_NAME = 'trips' THEN
    t := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    t := OLD.trip_id;
  ELSE
    t := NEW.trip_id;
    IF TG_OP='UPDATE' AND NEW.trip_id<>OLD.trip_id THEN
      RAISE EXCEPTION 'membership cannot move to another trip' USING ERRCODE='23514';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM trips a WHERE a.id=t AND a.status='active' AND NOT EXISTS (
      SELECT FROM trip_members m WHERE m.trip_id=a.id AND m.user_id=a.owner_id
      AND m.participating AND m.role='owner'
    )
  ) THEN
    RAISE EXCEPTION 'active trip requires a participating owner' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER trip_owner_guard AFTER INSERT OR UPDATE OF owner_id,status ON trips
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verify_trip_owner();
CREATE CONSTRAINT TRIGGER membership_owner_guard AFTER INSERT OR UPDATE OR DELETE ON trip_members
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verify_trip_owner();

ALTER TABLE trip_members ADD CHECK (role IN ('owner','member') AND membership_epoch>=1);
ALTER TABLE portions ADD CHECK (state IS NOT NULL OR qty IS NULL);
ALTER TABLE items ADD CHECK (priority IN ('required','recommended','optional')),
 ADD CHECK (activation_state='active' OR (activation_state='suggested' AND scope='shared' AND priority='optional'));
ALTER TABLE drafts ADD CHECK (revision>=0 AND clarification IN ('unused','asked','skipped'));
ALTER TABLE invites ADD CHECK (used_count>=0);
CREATE INDEX ON trips(updated_at DESC,id DESC) WHERE status='active';
CREATE INDEX ON operations(deadline_at) WHERE status IN ('queued','running');
