ALTER TABLE portions ADD UNIQUE(trip_id,id),
 ADD COLUMN row_revision int NOT NULL DEFAULT 1,
 ADD CHECK (selection_state IN ('selected','unselected')),
 ADD CHECK ((state IN ('planned','last','packed','carried')) IS NOT DISTINCT FROM
 (CASE WHEN state IS NULL THEN NULL ELSE qty IS NOT NULL END)),
 ADD CHECK ((state IS NULL)=(selection_state='unselected') AND
 ((kind='personal') OR (qty IS NOT NULL AND state IS NOT NULL)));
CREATE TABLE item_audience (
 trip_id uuid NOT NULL, item_id uuid NOT NULL, member_id uuid NOT NULL, membership_epoch int NOT NULL,
 PRIMARY KEY(trip_id,item_id,member_id,membership_epoch),
 FOREIGN KEY(trip_id,item_id) REFERENCES items(trip_id,id),
 FOREIGN KEY(trip_id,member_id) REFERENCES trip_members(trip_id,id)
);
CREATE TABLE item_profiles (
 trip_id uuid NOT NULL, portion_id uuid PRIMARY KEY, item_id uuid NOT NULL, member_id uuid NOT NULL,
 use text NOT NULL, spec text NOT NULL, usage_group text NOT NULL,
 source text NOT NULL CHECK(source IN ('confirmed','catalog')), revision int NOT NULL DEFAULT 1,
 FOREIGN KEY(trip_id,portion_id) REFERENCES portions(trip_id,id),
 FOREIGN KEY(trip_id,item_id) REFERENCES items(trip_id,id),
 FOREIGN KEY(trip_id,member_id) REFERENCES trip_members(trip_id,id)
);
CREATE TABLE share_proposals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),trip_id uuid NOT NULL REFERENCES trips,
 source_refs uuid[] NOT NULL CHECK(cardinality(source_refs)=2),source_fingerprint text NOT NULL,
 sources jsonb NOT NULL,proposed_name text NOT NULL,unit text NOT NULL,target_qty numeric(12,3) NOT NULL CHECK(target_qty>0),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','converted','rejected','expired','stale')),
 expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',result_item_id uuid UNIQUE,
 UNIQUE(trip_id,id), FOREIGN KEY(trip_id,result_item_id) REFERENCES items(trip_id,id)
);
CREATE INDEX ON share_proposals(trip_id,status);
CREATE TABLE proposal_votes (
 trip_id uuid NOT NULL,proposal_id uuid NOT NULL,member_id uuid NOT NULL,membership_epoch int NOT NULL,
 choice text NOT NULL CHECK(choice IN ('accept','reject')), claim_qty numeric(12,3) NOT NULL CHECK(claim_qty>=0),
 voted_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(proposal_id,member_id),
 FOREIGN KEY(trip_id,proposal_id) REFERENCES share_proposals(trip_id,id),
 FOREIGN KEY(trip_id,member_id) REFERENCES trip_members(trip_id,id)
);
CREATE FUNCTION guard_portion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  NEW.row_revision:=OLD.row_revision+1;
  UPDATE share_proposals SET status='stale' WHERE trip_id=NEW.trip_id AND status='pending' AND NEW.id=ANY(source_refs);
 END IF;
 IF NEW.revoked_at IS NULL AND NOT EXISTS (
  SELECT FROM items i JOIN trip_members m USING(trip_id)
  WHERE i.id=NEW.item_id AND i.trip_id=NEW.trip_id AND i.archived_at IS NULL AND (i.scope='personal')=(NEW.kind='personal')
  AND m.id=NEW.member_id AND m.participating AND m.membership_epoch=NEW.membership_epoch
 ) THEN RAISE EXCEPTION 'invalid portion' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER portion_guard BEFORE INSERT OR UPDATE ON portions FOR EACH ROW EXECUTE FUNCTION guard_portion();
