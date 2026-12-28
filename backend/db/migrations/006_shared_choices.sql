-- Separate members' opt-ins from claims. A returning member has a new epoch.
CREATE TABLE shared_choices (
 trip_id uuid NOT NULL,
 item_id uuid NOT NULL,
 member_id uuid NOT NULL,
 membership_epoch integer NOT NULL CHECK (membership_epoch>0),
 PRIMARY KEY(trip_id,item_id,member_id,membership_epoch),
 FOREIGN KEY(trip_id,item_id) REFERENCES items(trip_id,id),
 FOREIGN KEY(trip_id,member_id) REFERENCES trip_members(trip_id,id)
);
-- Restore the last recorded activation only if it belongs to the current stay.
WITH choices AS (
 SELECT DISTINCT ON (e.trip_id, i.id)
   e.trip_id,i.id item_id,e.actor_member_id,e.revision
 FROM trip_events e
 CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN e.op='changes' AND jsonb_typeof(e.delta)='array'
   THEN e.delta ELSE '[]'::jsonb END) WITH ORDINALITY choice(entry,pos)
 JOIN items i ON i.id::text=lower(entry->>'item_id') AND i.trip_id=e.trip_id
 WHERE entry->>'op'='select_optional' AND entry->>'selected'='true'
   AND i.scope='shared' AND i.activation_state='active' AND i.archived_at IS NULL
 ORDER BY e.trip_id,i.id,e.revision DESC,pos DESC
)
INSERT INTO shared_choices
 SELECT c.trip_id,c.item_id,m.id,m.membership_epoch FROM choices c
 JOIN trip_members m ON c.actor_member_id=m.id AND m.participating
 WHERE NOT EXISTS(SELECT FROM trip_events x WHERE x.trip_id=c.trip_id
  AND x.actor_member_id=m.id AND x.op='leave' AND x.revision>c.revision);

-- A context change cannot be undone by changing the dates back later.
CREATE INDEX trip_context_changes ON trip_events(trip_id,revision DESC)
 WHERE op IN ('update','join','leave');
