-- An item edit invalidates previous votes even if the user later restores the old value.
CREATE FUNCTION stale_item_proposals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE share_proposals SET status='stale'
 WHERE trip_id=NEW.trip_id AND status='pending' AND EXISTS (
  SELECT FROM portions p WHERE p.item_id=NEW.id AND p.id=ANY(source_refs)
 );
 RETURN NEW;
END $$;
CREATE TRIGGER item_changed AFTER UPDATE OF row_revision,archived_at ON items
 FOR EACH ROW EXECUTE FUNCTION stale_item_proposals();

ALTER TABLE portions ADD UNIQUE (trip_id,id,item_id,member_id);
ALTER TABLE item_profiles ADD FOREIGN KEY(trip_id,portion_id,item_id,member_id)
 REFERENCES portions(trip_id,id,item_id,member_id);
ALTER TABLE items ADD CONSTRAINT valid_audience CHECK(
 audience='all' OR (audience='specific' AND scope='personal'));
ALTER TABLE operations ADD COLUMN dispatched_batch text;
ALTER TABLE ai_runs ADD FOREIGN KEY(trip_id,operation_id) REFERENCES operations(trip_id,id);
ALTER TABLE check_reuse ADD COLUMN weather_digest text;
CREATE INDEX ON weather_snapshots(trip_id,fetched_at DESC);
CREATE INDEX ON portions(trip_id,item_id) WHERE revoked_at IS NULL;
CREATE INDEX ON operations(draft_id) WHERE draft_id IS NOT NULL;
CREATE FUNCTION invalidate_weather() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE check_reuse c SET status='inactive'
 FROM ai_runs r JOIN weather_snapshots w ON w.id=r.weather_id
 WHERE c.operation_id=r.operation_id AND c.trip_id=NEW.trip_id AND r.status='succeeded'
 AND c.status='active' AND (w.place_id,w.start_date,w.end_date,w.status,w.source,w.detail)
 IS DISTINCT FROM (NEW.place_id,NEW.start_date,NEW.end_date,NEW.status,NEW.source,NEW.detail);
 RETURN NEW;
END $$;
CREATE TRIGGER weather_changed AFTER INSERT ON weather_snapshots FOR EACH ROW EXECUTE FUNCTION invalidate_weather();
