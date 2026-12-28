-- Upgrade in place. Preserve custom names, and never use a login identifier as a nickname.
CREATE SEQUENCE traveler_number START 1001;
ALTER TABLE users ALTER COLUMN display_name SET DEFAULT ('旅行者' || nextval('traveler_number'));
UPDATE users SET display_name=DEFAULT WHERE display_name='旅行者' OR btrim(display_name)='';
ALTER TABLE trip_members ADD COLUMN display_name text;
UPDATE trip_members m SET display_name=left(btrim(u.display_name),24)
 FROM users u WHERE u.id=m.user_id;
DO $$
DECLARE duplicate_member record; fallback text;
BEGIN
 FOR duplicate_member IN
   SELECT id,trip_id FROM (
     SELECT id,trip_id,row_number() OVER (PARTITION BY trip_id,display_name ORDER BY joined_at,id) n
     FROM trip_members WHERE participating
   ) names WHERE n>1
 LOOP
   LOOP
     fallback:='旅行者' || nextval('traveler_number');
     EXIT WHEN NOT EXISTS (SELECT FROM trip_members WHERE trip_id=duplicate_member.trip_id AND participating AND display_name=fallback);
   END LOOP;
   UPDATE trip_members SET display_name=fallback WHERE id=duplicate_member.id;
 END LOOP;
END $$;
-- Flush deferred membership checks before changing the table in the same transaction.
SET CONSTRAINTS membership_owner_guard IMMEDIATE;
ALTER TABLE trip_members ALTER COLUMN display_name SET NOT NULL,
 ADD CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 24);
CREATE UNIQUE INDEX active_member_name ON trip_members(trip_id,display_name) WHERE participating;
SET CONSTRAINTS membership_owner_guard DEFERRED;

ALTER TABLE items ADD COLUMN reason text CHECK (char_length(reason) BETWEEN 1 AND 1000);
-- Older receipts used a deterministic secret. Only new receipts have a nonce.
ALTER TABLE idempotency_records ADD COLUMN secret_nonce uuid;
CREATE INDEX receipt_expiry ON idempotency_records(expires_at);

-- Caller holds the trip lock. An old membership's choice cannot keep a row active.
CREATE FUNCTION refresh_optional_shared(t uuid, item uuid DEFAULT NULL) RETURNS integer
LANGUAGE sql AS $$
 WITH target AS (
   SELECT i.id, CASE WHEN EXISTS (
     SELECT FROM shared_choices sc JOIN trip_members m ON m.id=sc.member_id
     WHERE sc.item_id=i.id AND sc.membership_epoch=m.membership_epoch AND m.participating
   ) OR EXISTS (SELECT FROM portions p WHERE p.item_id=i.id AND p.revoked_at IS NULL)
   THEN 'active' ELSE 'suggested' END AS activation
   FROM items i WHERE i.trip_id=t AND (item IS NULL OR i.id=item) AND i.archived_at IS NULL
     AND i.scope='shared' AND i.priority='optional'
 ), changed AS (
   UPDATE items i SET activation_state=x.activation FROM target x
   WHERE i.id=x.id AND i.activation_state<>x.activation RETURNING i.id
 )
 SELECT count(*)::integer FROM changed;
$$;

-- Only the two authorized portions are converted. Other live personal duties survive.
CREATE VIEW converted_sources AS
 SELECT DISTINCT p.trip_id,p.item_id FROM share_proposals s
 JOIN portions p ON p.trip_id=s.trip_id AND p.id=ANY(s.source_refs)
 WHERE s.status='converted';
CREATE FUNCTION retire_converted_sources(t uuid) RETURNS integer LANGUAGE sql AS $$
 WITH retired AS (
   UPDATE items i SET archived_at=now() FROM converted_sources s
   WHERE i.trip_id=t AND i.id=s.item_id AND s.trip_id=t AND i.archived_at IS NULL
   AND NOT EXISTS (
     SELECT FROM portions p WHERE p.item_id=i.id AND p.revoked_at IS NULL
       AND p.selection_state='selected' AND p.state<>'declined'
   ) RETURNING i.id
 ), closed AS (
   UPDATE portions SET revoked_at=now() WHERE item_id IN (SELECT id FROM retired)
     AND revoked_at IS NULL
 )
 SELECT count(*)::integer FROM retired;
$$;

-- Repair existing checklists and invalidate their old ETags once, never overwrite history.
DO $$
DECLARE t record; changed integer;
BEGIN
 FOR t IN SELECT a.id,a.revision,m.id AS owner_member FROM trips a
   JOIN trip_members m ON m.trip_id=a.id AND m.user_id=a.owner_id AND m.participating
   WHERE a.status='active' FOR UPDATE OF a
 LOOP
   changed:=refresh_optional_shared(t.id)+retire_converted_sources(t.id);
   IF changed>0 THEN
     UPDATE trips SET revision=revision+1,updated_at=clock_timestamp() WHERE id=t.id;
     INSERT INTO trip_events(trip_id,revision,actor_member_id,op,delta,request_id)
     VALUES(t.id,t.revision+1,t.owner_member,'migration_007',jsonb_build_object('repaired_items',changed),gen_random_uuid());
   END IF;
 END LOOP;
END $$;
