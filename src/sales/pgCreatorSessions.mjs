/** Persistent VideoBot-only session adapter. Matches the owner-revision
 * semantics used by TGtumbler's existing publicPostRepository, but keeps
 * the separate SalesBot's customer drafts in its own database.
 */
function validOwner(ownerId) {
  if(!Number.isSafeInteger(ownerId)||ownerId<=0)throw new Error('invalid creator ID');
  return ownerId;
}
function validRevision(revision) {
  if(!Number.isSafeInteger(revision)||revision<0)throw new Error('invalid revision');
  return revision;
}
export function createPostgresCreatorSessionStore(pool) {
  if(typeof pool?.query!=='function')throw new Error('private SQL pool required');
  return {
    async read(ownerId) {
      validOwner(ownerId);
      const r=await pool.query(
        'SELECT revision,screen_message_id,state FROM videobot_creator_sessions WHERE owner_user_id=$1',
        [ownerId]
      );
      if(!r.rows?.length)return null;
      const row=r.rows[0];
      const state=row.state;
      if(!state||typeof state!=='object')throw new Error('invalid stored creator state');
      return {...state,revision:Number(row.revision),
        screenMessageId:row.screen_message_id===null?null:Number(row.screen_message_id)};
    },
    async write(ownerId,expectedRevision,next) {
      validOwner(ownerId);validRevision(expectedRevision);
      if(!next||next.revision!==expectedRevision+1)throw new Error('creator revision mismatch');
      const {revision,screenMessageId,...payload}=next;
      const sql=expectedRevision===0
        ? "INSERT INTO videobot_creator_sessions (owner_user_id,revision,screen_message_id,state) VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT(owner_user_id) DO NOTHING RETURNING revision"
        : "UPDATE videobot_creator_sessions SET revision=$2,screen_message_id=$3,state=$4::jsonb,updated_at=NOW() WHERE owner_user_id=$1 AND revision=$5 RETURNING revision";
      const params=[ownerId,revision,screenMessageId??null,JSON.stringify(payload)];
      if(expectedRevision!==0)params.push(expectedRevision);
      const r=await pool.query(sql,params);
      if(r?.rowCount!==1)throw new Error('CREATOR_SESSION_REVISION_STALE');
    },
    // Recovery is owned by the existing Bot poller, not a second worker.
    // Cursor pagination prevents older unresolved owners from starving.
    async listPendingStickerRegistrations({afterOwnerId=0,limit=10}={}) {
      if(!Number.isSafeInteger(afterOwnerId)||afterOwnerId<0||
         !Number.isInteger(limit)||limit<1||limit>20)
        throw new Error('STICKER_RECOVERY_PAGE_INVALID');
      const r=await pool.query(
        "SELECT owner_user_id,updated_at FROM videobot_creator_sessions"+
        " WHERE owner_user_id>$1"+
        " AND state ? 'stickerPending'"+
        " AND COALESCE((state->'stickerPending'->>'recoveryAttempts')::integer,0)<5"+
        " AND (state->'stickerPending'->>'status'='needs_reconcile'"+
        " OR (state->'stickerPending'->>'status'='in_progress'"+
        " AND updated_at < NOW()-INTERVAL '2 minutes'))"+
        " AND (state->'stickerPending'->>'recoveryLastAttemptAt' IS NULL"+
        " OR (state->'stickerPending'->>'recoveryLastAttemptAt')::timestamptz"+
        " < NOW()-INTERVAL '30 seconds')"+
        " ORDER BY owner_user_id ASC LIMIT $2",[afterOwnerId,limit]);
      return (r.rows??[]).map(row=>({ownerId:Number(row.owner_user_id),
        updatedAt:row.updated_at}));
    },
    async listPackListsForUiRefresh({version=2,limit=20}={}){
      if(!Number.isInteger(version)||version<1||!Number.isInteger(limit)||limit<1||limit>20)throw Error('PACK_UI_REFRESH_INVALID');
      const q=await pool.query("SELECT owner_user_id FROM videobot_creator_sessions WHERE state->>'screen'='sticker_pack_editor' AND state->'packEditor'->>'view'='list' AND COALESCE(state->'packEditor'->>'uiVersion','')<>$1::text AND (state->'packEditor'->'pending' IS NULL OR state->'packEditor'->'pending'='null'::jsonb) ORDER BY owner_user_id LIMIT $2",[version,limit]);
      return (q.rows??[]).map(x=>Number(x.owner_user_id)).filter(x=>Number.isSafeInteger(x)&&x>0);
    },
    async listPriorPackScreens(ownerId){
      validOwner(ownerId);
      // Only recorded callbacks from this owner's DM to this bot's own pack
      // editor. Never infer message IDs from a range or touch buyer receipts.
      const q=await pool.query(
       "SELECT DISTINCT (payload->'callback_query'->'message'->>'message_id')::bigint AS message_id FROM (SELECT payload FROM videobot_owner_update_jobs WHERE owner_id=$1 UNION ALL SELECT payload FROM videobot_poll_quarantine WHERE payload->'callback_query'->'from'->>'id'=$1::text) history WHERE payload->'callback_query'->'message'->'chat'->>'type'='private' AND payload->'callback_query'->'message'->'chat'->>'id'=$1::text AND payload->'callback_query'->'message'->'from'->>'is_bot'='true' AND lower(payload->'callback_query'->'message'->'from'->>'username')='createvdobot' AND payload->'callback_query'->>'data' ~ '^(pk:|sticker:)' AND payload->'callback_query'->'message'->>'message_id' ~ '^[1-9][0-9]{0,14}$' ORDER BY message_id DESC LIMIT 100",[ownerId]);
      return (q.rows??[]).map(x=>Number(x.message_id)).filter(x=>Number.isSafeInteger(x)&&x>0);
    },
    async recordRetiredPackScreens(ownerId,current,ids){
      validOwner(ownerId);
      if(!Number.isSafeInteger(current)||current<=0||!Array.isArray(ids)||ids.length>100||ids.some(x=>!Number.isSafeInteger(x)||x<=0||x===current))throw Error('PACK_SCREEN_HISTORY_INVALID');
      await pool.query("UPDATE videobot_creator_sessions SET state=jsonb_set(jsonb_set(state,'{packEditor,retiredScreenIds}',$3::jsonb,true),'{packEditor,priorScreenIds}',COALESCE((SELECT jsonb_agg(v) FROM jsonb_array_elements(COALESCE(state->'packEditor'->'priorScreenIds','[]'::jsonb)) AS e(v) WHERE NOT ($3::jsonb @> jsonb_build_array(v)) AND v<>to_jsonb($2::bigint)),'[]'::jsonb),true) WHERE owner_user_id=$1 AND screen_message_id=$2 AND state->>'screen'='sticker_pack_editor'",[ownerId,current,JSON.stringify(ids)]);
    },
    async setPackScreen(ownerId,revision,messageId,previous){
      validOwner(ownerId);validRevision(revision);
      if(!Number.isSafeInteger(messageId)||messageId<=0||previous!==null&&(!Number.isSafeInteger(previous)||previous<=0))throw Error('PACK_SCREEN_ID_INVALID');
      const q=await pool.query("UPDATE videobot_creator_sessions SET screen_message_id=$3, state=jsonb_set(state,'{packEditor,priorScreenIds}',COALESCE(state->'packEditor'->'priorScreenIds','[]'::jsonb)||CASE WHEN $4::bigint IS NULL OR $4=$3 THEN '[]'::jsonb ELSE jsonb_build_array($4::bigint) END,true),updated_at=NOW() WHERE owner_user_id=$1 AND revision=$2 AND state->>'screen'='sticker_pack_editor' RETURNING owner_user_id",[ownerId,revision,messageId,previous]);
      if(q.rowCount!==1)throw Error('CREATOR_SCREEN_REVISION_STALE');
    },
    async setScreen(ownerId,revision,messageId) {
      validOwner(ownerId);validRevision(revision);
      if(!Number.isSafeInteger(messageId)||messageId<=0)throw new Error('invalid screen message');
      const r=await pool.query(
        'UPDATE videobot_creator_sessions SET screen_message_id=$3,updated_at=NOW() WHERE owner_user_id=$1 AND revision=$2 RETURNING owner_user_id',
        [ownerId,revision,messageId]
      );
      if(r?.rowCount!==1)throw new Error('CREATOR_SCREEN_REVISION_STALE');
    }
  };
}
