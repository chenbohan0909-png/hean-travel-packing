CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), display_name text NOT NULL DEFAULT '旅行者', status text NOT NULL DEFAULT 'active');
CREATE TABLE identities(user_id uuid NOT NULL REFERENCES users, provider text NOT NULL, app_id text NOT NULL, subject text NOT NULL, PRIMARY KEY(provider,app_id,subject));
CREATE TABLE sessions(token_digest text PRIMARY KEY,user_id uuid NOT NULL REFERENCES users, expires_at timestamptz NOT NULL, revoked_at timestamptz);
CREATE INDEX ON sessions(user_id,expires_at);
CREATE TABLE drafts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES users,revision int NOT NULL DEFAULT 0, trip_data jsonb NOT NULL, missing text[] NOT NULL, clarification text DEFAULT 'unused',status text DEFAULT 'open', updated_at timestamptz DEFAULT now());
CREATE INDEX ON drafts(user_id,updated_at);
CREATE TABLE trips(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),draft_id uuid UNIQUE NOT NULL REFERENCES drafts,
 created_by uuid NOT NULL REFERENCES users, owner_id uuid NOT NULL REFERENCES users,
 mode text NOT NULL CHECK(mode IN ('solo','group')),status text NOT NULL DEFAULT 'active',
 deleted_at timestamptz,deleted_by uuid REFERENCES users,revision int NOT NULL DEFAULT 1 CHECK(revision>=0),
 city text NOT NULL,place_id text,start_date date NOT NULL,end_date date NOT NULL CHECK(end_date>=start_date),
 timezone text NOT NULL,date_text text,planned_people int CHECK(planned_people>0),
 activities text[] NOT NULL,constraints text[] NOT NULL,updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE trip_members(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),trip_id uuid NOT NULL REFERENCES trips,user_id uuid NOT NULL REFERENCES users,
 role text NOT NULL DEFAULT 'member', participating boolean NOT NULL DEFAULT true,
 joined_at timestamptz DEFAULT now(), left_at timestamptz,membership_epoch int NOT NULL DEFAULT 1,
 UNIQUE(trip_id,user_id),UNIQUE(trip_id,id));
CREATE UNIQUE INDEX ON trip_members(trip_id) WHERE participating AND role='owner';
CREATE INDEX ON trip_members(user_id,participating);
CREATE TABLE invites(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),trip_id uuid NOT NULL REFERENCES trips,created_by uuid NOT NULL REFERENCES users,
 token_digest text UNIQUE NOT NULL,expires_at timestamptz NOT NULL, revoked_at timestamptz,max_uses int CHECK(max_uses>0),used_count int NOT NULL DEFAULT 0 CHECK(used_count<=max_uses));
CREATE INDEX ON invites(trip_id,expires_at);
CREATE TABLE closure_intents(token_digest text PRIMARY KEY,trip_id uuid NOT NULL REFERENCES trips,actor_id uuid NOT NULL REFERENCES users,membership_epoch int NOT NULL,base_revision int NOT NULL,expires_at timestamptz NOT NULL,consumed_at timestamptz);
CREATE TABLE items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),trip_id uuid NOT NULL REFERENCES trips,
 name text NOT NULL,normalized_name text GENERATED ALWAYS AS (lower(trim(name))) STORED,
 scope text NOT NULL CHECK(scope IN ('personal','shared')),unit text NOT NULL,target_qty numeric(12,3) NOT NULL CHECK(target_qty>0),
 priority text NOT NULL,activation_state text NOT NULL,audience text DEFAULT 'all',origin text DEFAULT 'manual',row_revision int DEFAULT 1,archived_at timestamptz,UNIQUE(trip_id,id));
CREATE TABLE portions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),trip_id uuid NOT NULL,item_id uuid NOT NULL,member_id uuid NOT NULL,
 membership_epoch int NOT NULL,kind text NOT NULL CHECK(kind IN ('personal','claim','self')),qty numeric(12,3) CHECK(qty>0),
 state text CHECK(state IN ('pending','planned','last','packed','carried','declined')),selection_state text NOT NULL DEFAULT 'selected',
 sharing_preference text NOT NULL DEFAULT 'unknown' CHECK(sharing_preference IN ('unknown','willing','unwilling')), revoked_at timestamptz,
 FOREIGN KEY(trip_id,item_id) REFERENCES items(trip_id,id), FOREIGN KEY(trip_id,member_id) REFERENCES trip_members(trip_id,id));
CREATE UNIQUE INDEX ON portions(trip_id,item_id,member_id,kind) WHERE revoked_at IS NULL;
CREATE INDEX ON portions(trip_id,member_id,state);
CREATE TABLE trip_events(trip_id uuid NOT NULL,revision int NOT NULL,actor_member_id uuid NOT NULL,op text NOT NULL,delta jsonb NOT NULL,request_id uuid NOT NULL,PRIMARY KEY(trip_id,revision), FOREIGN KEY(trip_id,actor_member_id) REFERENCES trip_members(trip_id,id));
CREATE TABLE idempotency_records(scope_digest text PRIMARY KEY,request_digest text NOT NULL,result jsonb NOT NULL,trip_id uuid REFERENCES trips,epoch int,created_at timestamptz DEFAULT now());
