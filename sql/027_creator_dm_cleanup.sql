-- Only exact, observed private DM navigation/command IDs; never sale receipts.
CREATE TABLE IF NOT EXISTS videobot_creator_dm_cleanup (
 owner_user_id BIGINT NOT NULL CHECK(owner_user_id>0),
 message_id BIGINT NOT NULL CHECK(message_id>0),
 kind TEXT NOT NULL CHECK(kind IN ('screen','command')),
 status TEXT NOT NULL CHECK(status IN ('current','pending','removed','retired','expired')),
 attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),
 next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(owner_user_id,message_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS videobot_dm_one_current_screen
 ON videobot_creator_dm_cleanup(owner_user_id) WHERE kind='screen' AND status='current';
CREATE INDEX IF NOT EXISTS videobot_dm_cleanup_retry
 ON videobot_creator_dm_cleanup(next_attempt_at) WHERE status='pending';
