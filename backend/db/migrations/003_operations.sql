ALTER TABLE drafts ADD COLUMN destination_prompted boolean NOT NULL DEFAULT false;
ALTER TABLE idempotency_records ADD COLUMN actor_id uuid REFERENCES users, ADD COLUMN operation text,
 ADD COLUMN resource_key text NOT NULL DEFAULT '', ADD COLUMN expires_at timestamptz DEFAULT now()+interval '30 days';
CREATE TABLE weather_snapshots (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),trip_id uuid NOT NULL REFERENCES trips, place_id text NOT NULL,
 start_date date NOT NULL,end_date date NOT NULL,status text NOT NULL,source text,detail text,
 fetched_at timestamptz DEFAULT clock_timestamp(),expires_at timestamptz NOT NULL,
 CHECK ((status='unavailable' AND source IS NULL AND detail IS NULL) OR
 (status IN ('sample','forecast') AND source IS NOT NULL AND detail IS NOT NULL))
);
CREATE INDEX ON weather_snapshots(place_id,start_date,end_date,expires_at);
CREATE TABLE operations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),actor_id uuid NOT NULL REFERENCES users,
 draft_id uuid REFERENCES drafts,trip_id uuid REFERENCES trips,membership_epoch int,
 module text NOT NULL CHECK(module IN ('P','G','C')),request_id uuid UNIQUE NOT NULL,
 input_revision int NOT NULL, context_digest text NOT NULL, config_digest text NOT NULL,
 input jsonb, status text NOT NULL DEFAULT 'queued'
 CHECK(status IN ('queued','running','succeeded','failed','cancelled','timed_out','uncertain')),
 deadline_at timestamptz NOT NULL,lease_until timestamptz,lease_id uuid, attempt int NOT NULL DEFAULT 0,
 sent_at timestamptz,provider_request_id text, result_ref jsonb,error_code text,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),finished_at timestamptz,
 CHECK ((module='P' AND draft_id IS NOT NULL AND trip_id IS NULL) OR
 (module<>'P' AND trip_id IS NOT NULL AND membership_epoch IS NOT NULL AND draft_id IS NULL)),
 UNIQUE(trip_id,id)
);
CREATE INDEX ON operations(status,lease_until);
CREATE INDEX ON operations(actor_id,created_at);
CREATE INDEX ON operations(trip_id,module,status);
ALTER TABLE idempotency_records ADD COLUMN operation_id uuid REFERENCES operations;
CREATE TABLE ai_runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),operation_id uuid UNIQUE NOT NULL REFERENCES operations,
 trip_id uuid REFERENCES trips,draft_id uuid REFERENCES drafts,request_id uuid UNIQUE NOT NULL,module text NOT NULL,
 input_revision int NOT NULL,model text NOT NULL,prompt_version text NOT NULL,schema_version text NOT NULL,
 skill_version text NOT NULL,tool_versions jsonb NOT NULL,rule_hash text,retrieved_ids text[],
 status text NOT NULL,latency_ms int,usage jsonb,error_code text,failure_stage text,
 degraded_tools text[] NOT NULL DEFAULT '{}',projection_digest text,reference_map jsonb,
 weather_id uuid REFERENCES weather_snapshots,created_at timestamptz DEFAULT clock_timestamp(),
 CHECK(num_nonnulls(draft_id,trip_id)=1),UNIQUE(trip_id,id)
);
CREATE TABLE generation_previews (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),trip_id uuid NOT NULL,operation_id uuid UNIQUE NOT NULL,
 actor_id uuid NOT NULL REFERENCES users,membership_epoch int NOT NULL,base_revision int NOT NULL,
 compared_revision int NOT NULL,context_digest text NOT NULL,candidate_rows jsonb NOT NULL,diff jsonb NOT NULL,
 status text NOT NULL DEFAULT 'pending',expires_at timestamptz NOT NULL,
 FOREIGN KEY(trip_id,operation_id) REFERENCES operations(trip_id,id)
);
CREATE TABLE check_reuse (
 trip_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES users,membership_epoch int NOT NULL,
 visibility_digest text NOT NULL,revision int NOT NULL,context_digest text NOT NULL,config_digest text NOT NULL,
 operation_id uuid PRIMARY KEY,valid_until timestamptz NOT NULL,status text NOT NULL,
 FOREIGN KEY(trip_id,operation_id) REFERENCES operations(trip_id,id)
);
CREATE UNIQUE INDEX one_check ON check_reuse(trip_id,actor_id,membership_epoch,visibility_digest,revision,context_digest,config_digest)
 WHERE status='active';
CREATE TABLE suggestions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),trip_id uuid NOT NULL,run_id uuid NOT NULL,
 base_revision int NOT NULL,dependency_digest text NOT NULL,kind text NOT NULL,evidence jsonb NOT NULL,
 subject_key text NOT NULL,condition_key text NOT NULL,status text NOT NULL DEFAULT 'pending',
 FOREIGN KEY(trip_id,run_id) REFERENCES ai_runs(trip_id,id),UNIQUE(trip_id,id)
);
CREATE INDEX ON suggestions(trip_id,base_revision,status);
CREATE TABLE decisions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),trip_id uuid NOT NULL,suggestion_id uuid UNIQUE NOT NULL,
 actor_member_id uuid NOT NULL,membership_epoch int NOT NULL,action text NOT NULL,subject_key text NOT NULL,
 condition_key text NOT NULL,substitute_item_id uuid,substitute_digest text,created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(trip_id,suggestion_id) REFERENCES suggestions(trip_id,id),
 FOREIGN KEY(trip_id,actor_member_id) REFERENCES trip_members(trip_id,id),
 FOREIGN KEY(trip_id,substitute_item_id) REFERENCES items(trip_id,id)
);
CREATE INDEX ON decisions(trip_id,actor_member_id,subject_key,condition_key);
CREATE TABLE provider_budget(batch_id text PRIMARY KEY, used int NOT NULL CHECK(used>0));
-- Every terminal transition closes the corresponding run and fences delayed workers.
CREATE FUNCTION finish_operation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status NOT IN ('queued','running') THEN
  NEW.finished_at:=clock_timestamp(); NEW.input:=NULL; NEW.lease_until:=NULL; NEW.lease_id:=NULL;
  UPDATE ai_runs SET status=NEW.status,error_code=NEW.error_code,
   latency_ms=greatest(0,extract(epoch FROM (NEW.finished_at-created_at))*1000)::int
   WHERE operation_id=NEW.id;
  IF NEW.status NOT IN ('succeeded','uncertain') THEN
   UPDATE check_reuse SET status='inactive' WHERE operation_id=NEW.id;
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER finish BEFORE UPDATE OF status ON operations FOR EACH ROW EXECUTE FUNCTION finish_operation();
CREATE FUNCTION revoke_access() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 t uuid; actor uuid;
BEGIN
 IF TG_TABLE_NAME='trips' THEN
  t:=NEW.id;
  UPDATE share_proposals SET status='stale' WHERE trip_id=t AND status='pending';
 ELSE
  t:=NEW.trip_id; actor:=NEW.user_id;
 END IF;
 UPDATE operations SET status='cancelled',error_code='FORBIDDEN'
 WHERE trip_id=t AND (actor IS NULL OR actor_id=actor) AND status IN ('queued','running');
 UPDATE check_reuse SET status='inactive' WHERE trip_id=t AND (actor IS NULL OR actor_id=actor);
 UPDATE generation_previews SET status='expired' WHERE trip_id=t AND (actor IS NULL OR actor_id=actor) AND status='pending';
 RETURN NEW;
END $$;
CREATE TRIGGER dissolve_trip AFTER UPDATE OF status ON trips FOR EACH ROW WHEN (NEW.status='deleted') EXECUTE FUNCTION revoke_access();
CREATE TRIGGER leave_trip AFTER UPDATE OF participating ON trip_members FOR EACH ROW WHEN (NOT NEW.participating) EXECUTE FUNCTION revoke_access();
