-- Only exact, observed private DM navigation/command IDs; never sale receipts.
CREATE TABLE IF NOT EXISTS videobot_creator_dm_cleanup (
 owner_user_id BIGINT NOT NULL CHECK(owner_user_id>0),
 message_id BIGINT NOT NULL CHECK(message_id>0),
 kind TEXT NOT NULL CHECK(kind IN ('screen','command','aux','input')),
 status TEXT NOT NULL CHECK(status IN ('current','pending','removed','retired','expired')),
 anchor_id BIGINT NULL CHECK(anchor_id>0),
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

-- Recover only exact private command IDs and bot-authored editor callbacks
-- already observed in existing history. Never infer neighboring message IDs.
WITH history AS (
 SELECT payload FROM videobot_owner_update_jobs
 UNION ALL SELECT payload FROM videobot_poll_quarantine
), cmd AS (
 SELECT DISTINCT (payload->'message'->'chat'->>'id')::bigint AS owner_id,
  (payload->'message'->>'message_id')::bigint AS msg
 FROM history
 WHERE payload->'message'->'chat'->>'type'='private'
 AND payload->'message'->'chat'->>'id'=payload->'message'->'from'->>'id'
 AND payload->'message'->'chat'->>'id' ~ '^[1-9][0-9]{0,14}$'
 AND payload->'message'->>'message_id' ~ '^[1-9][0-9]{0,14}$'
 AND payload->'message'->>'text' ~ '^/start(@[A-Za-z0-9_]+)?([[:space:]]|$)'
 AND NOT (payload->'message' ? 'successful_payment')
 AND CASE WHEN payload->'message'->>'date' ~ '^[0-9]{1,12}$'
 THEN (payload->'message'->>'date')::bigint>EXTRACT(EPOCH FROM NOW()-INTERVAL '48 hours') ELSE false END
)
INSERT INTO videobot_creator_dm_cleanup(owner_user_id,message_id,kind,status)
SELECT owner_id,msg,'command','pending' FROM cmd
ON CONFLICT(owner_user_id,message_id) DO NOTHING;

WITH history AS (
 SELECT payload FROM videobot_owner_update_jobs
 UNION ALL SELECT payload FROM videobot_poll_quarantine
), observed AS (
 SELECT DISTINCT (payload->'callback_query'->'message'->'chat'->>'id')::bigint AS owner_id,
  (payload->'callback_query'->'message'->>'message_id')::bigint AS msg
 FROM history WHERE payload->'callback_query'->'message'->'chat'->>'type'='private'
 AND payload->'callback_query'->'message'->'chat'->>'id'=payload->'callback_query'->'from'->>'id'
 AND payload->'callback_query'->'message'->'chat'->>'id' ~ '^[1-9][0-9]{0,14}$'
 AND payload->'callback_query'->'message'->>'message_id' ~ '^[1-9][0-9]{0,14}$'
 AND payload->'callback_query'->'message'->'from'->>'is_bot'='true'
 AND lower(payload->'callback_query'->'message'->'from'->>'username')='createvdobot'
 AND payload->'callback_query'->>'data' ~ '^(menu:|edit:|entry:|review:|preview:|video:|sticker:|pk:|sales:)'
)
INSERT INTO videobot_creator_dm_cleanup(owner_user_id,message_id,kind,status)
SELECT owner_id,msg,'screen','pending' FROM observed o
WHERE NOT EXISTS(SELECT 1 FROM videobot_creator_sessions s WHERE s.owner_user_id=o.owner_id AND s.screen_message_id=o.msg)
ON CONFLICT(owner_user_id,message_id) DO NOTHING;
