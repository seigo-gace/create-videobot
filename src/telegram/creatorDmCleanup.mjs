// One lifecycle for every creator navigation screen, independent of its
// feature/session shape. Never enumerate arbitrary message IDs or payments.
const positive=x=>Number.isSafeInteger(x)&&x>0;
export function startInput(update){
 const m=update?.message;
 if(m?.chat?.type!=='private'||!positive(m.chat.id)||m.from?.id!==m.chat.id||
   !positive(m.message_id)||m.successful_payment)return null;
 const txt=String(m.text??'').trim();
 const command=/^\/start(?:@[A-Za-z0-9_]+)?(?:\s|$)/.test(txt)||
  (m.entities??[]).some(e=>e.type==='bot_command'&&e.offset===0);
 if(!command)return null;
 return {owner:m.chat.id,id:m.message_id};
}
export function createPostgresDmCleanupStore(pool){
 return {
  async status(owner,id){
   const r=await pool.query('SELECT status FROM videobot_creator_dm_cleanup WHERE owner_user_id=$1 AND message_id=$2',[owner,id]);return r.rows?.[0]?.status??null;
  },
  async rememberCommand(owner,id){
   const r=await pool.query("INSERT INTO videobot_creator_dm_cleanup(owner_user_id,message_id,kind,status) VALUES($1,$2,'command','pending') ON CONFLICT(owner_user_id,message_id) DO UPDATE SET updated_at=NOW() WHERE videobot_creator_dm_cleanup.kind='command' RETURNING status",[owner,id]);
   if(r.rowCount!==1)throw Error('DM_COMMAND_IDENTITY_CONFLICT');
   return r.rows[0].status;
  },
  async rememberTransient(owner,id,kind='input'){
   const r=await pool.query("INSERT INTO videobot_creator_dm_cleanup(owner_user_id,message_id,kind,status) VALUES($1,$2,$3,'pending') ON CONFLICT(owner_user_id,message_id) DO UPDATE SET updated_at=NOW() WHERE videobot_creator_dm_cleanup.kind=EXCLUDED.kind AND videobot_creator_dm_cleanup.status<>'current' RETURNING status",[owner,id,kind]);
   return r.rows?.[0]?.status??null;
  },
  async rememberGroup(owner,ids){
   const anchor=ids.at(-1);
   await pool.query("INSERT INTO videobot_creator_dm_cleanup(owner_user_id,message_id,kind,status,anchor_id) SELECT $1,unnest($2::bigint[]),'aux','current',$3 ON CONFLICT(owner_user_id,message_id) DO NOTHING",[owner,ids,anchor]);
  },
  async activate(owner,id,previous,keepAnchor=null){
   const c=await pool.connect();
   try{
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock($1::bigint)',[owner]);
    await c.query("UPDATE videobot_creator_dm_cleanup SET status='pending',next_attempt_at=NOW(),updated_at=NOW() WHERE owner_user_id=$1 AND kind='screen' AND status='current' AND message_id<>$2",[owner,id]);
    if(positive(previous)&&previous!==id)await c.query("INSERT INTO videobot_creator_dm_cleanup(owner_user_id,message_id,kind,status) VALUES($1,$2,'screen','pending') ON CONFLICT(owner_user_id,message_id) DO NOTHING",[owner,previous]);
    await c.query("UPDATE videobot_creator_dm_cleanup SET status='pending',next_attempt_at=NOW(),updated_at=NOW() WHERE owner_user_id=$1 AND kind='aux' AND status='current' AND message_id<>$2 AND ($3::bigint IS NULL OR anchor_id<>$3)",[owner,id,keepAnchor]);
    const r=await c.query("INSERT INTO videobot_creator_dm_cleanup(owner_user_id,message_id,kind,status) VALUES($1,$2,'screen','current') ON CONFLICT(owner_user_id,message_id) DO UPDATE SET kind='screen',status='current',attempts=0,updated_at=NOW() WHERE videobot_creator_dm_cleanup.kind IN ('screen','aux') AND videobot_creator_dm_cleanup.status IN ('current','pending') RETURNING message_id",[owner,id]);
    if(r.rowCount!==1)throw Error('DM_SCREEN_IDENTITY_CONFLICT');
    await c.query('COMMIT');
   }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
  },
  async requeueRetiredScreens(owner=null,limit=5){
   if((owner!==null&&!positive(owner))||!Number.isSafeInteger(limit)||limit<1||limit>5)throw Error('DM_CLEANUP_RETRY_SCOPE_INVALID');
   // Only already-retired, exact editor/aux IDs with a known lifecycle row.
   // Do not resurrect user input, commands, payments, current screens or
   // aux messages anchored to the current screen. At most five attempts.
   const r=await pool.query(`WITH retry AS (
    SELECT d.owner_user_id,d.message_id FROM videobot_creator_dm_cleanup d
    WHERE d.status='retired' AND d.kind IN ('screen','aux') AND d.attempts<5
      AND d.next_attempt_at<=NOW() AND ($1::bigint IS NULL OR d.owner_user_id=$1)
      AND NOT EXISTS (SELECT 1 FROM videobot_creator_sessions s WHERE s.owner_user_id=d.owner_user_id AND
        (s.screen_message_id=d.message_id OR s.screen_message_id=d.anchor_id))
    ORDER BY d.next_attempt_at,d.owner_user_id,d.message_id LIMIT $2 FOR UPDATE OF d SKIP LOCKED
   ) UPDATE videobot_creator_dm_cleanup d SET status='pending',next_attempt_at=NOW(),updated_at=NOW()
   FROM retry WHERE d.owner_user_id=retry.owner_user_id AND d.message_id=retry.message_id AND d.status='retired'
   RETURNING d.message_id`,[owner,limit]);
   return r.rowCount??0;
  },
  async due(owner=null,limit=5){
   const r=await pool.query("SELECT owner_user_id,message_id,kind,attempts FROM videobot_creator_dm_cleanup WHERE status='pending' AND next_attempt_at<=NOW() AND ($1::bigint IS NULL OR owner_user_id=$1) ORDER BY CASE WHEN kind='command' THEN 0 ELSE 1 END,next_attempt_at LIMIT $2",[owner,limit]);
   return r.rows.map(x=>({owner:Number(x.owner_user_id),id:Number(x.message_id),kind:x.kind,attempts:Number(x.attempts)}));
  },
  async mark(row,status){
   await pool.query("UPDATE videobot_creator_dm_cleanup SET status=$3,attempts=attempts+1,next_attempt_at=NOW()+LEAST(300,POWER(2,LEAST(attempts,8))) * INTERVAL '1 second',updated_at=NOW() WHERE owner_user_id=$1 AND message_id=$2 AND kind=$4 AND status='pending'",[row.owner,row.id,status,row.kind]);
  }
 };
}
export function createCreatorDmCleanup({api,store,sessionStore,verifiedLongAgeMutation=false}){
 const busy=new Set();
 // Only a preview we actually sent/edited in this runtime can be reused.
 // Bounded cache, not a second session owner. A restart falls back to a fresh preview.
 const previewScreens=new Map();
 function rememberPreview(owner,id){previewScreens.delete(owner);previewScreens.set(owner,id);if(previewScreens.size>1024)previewScreens.delete(previewScreens.keys().next().value);}
 const absent=e=>e?.message==='DM_MESSAGE_ALREADY_ABSENT';
 const expired=e=>e?.message==='DM_MESSAGE_DELETE_FORBIDDEN';
 async function clean(row){
  if(!positive(row.owner)||!positive(row.id)||!['command','screen','aux','input'].includes(row.kind))throw Error('DM_CLEANUP_ID_INVALID');
  const key=row.owner+':'+row.id;
  if(busy.has(key))return false;
  busy.add(key);
  try{
   // Never delete a screen that is still the durable active session.
   // show() runs before the caller commits the new screen ID, so the
   // immediate replacement path explicitly excludes the new message.
   let outcome='pending';
   try{if(await api('deleteMessage',{chat_id:row.owner,message_id:row.id})===true)outcome='removed';}
   catch(e){
    if(absent(e))outcome='removed';
    else if(expired(e)){
     if(row.kind==='command'||row.kind==='input')outcome='expired';
     else{
      const p={chat_id:row.owner,message_id:row.id,reply_markup:{inline_keyboard:[]}};
      try{await api('editMessageText',{...p,text:'この操作画面は終了しました。',entities:[]});outcome='retired';}
      catch{
       try{await api('editMessageCaption',{...p,caption:'この操作画面は終了しました。',caption_entities:[]});outcome='retired';}
       catch{try{await api('editMessageReplyMarkup',p);outcome='retired';}catch{}}
      }
     }
    }
   }
   await store.mark(row,outcome);
   return outcome==='removed';
  }finally{busy.delete(key);}
 }
 async function retire(owner,id,kind='input'){
  if(!positive(owner)||!positive(id)||!['input','screen'].includes(kind))throw Error('DM_CLEANUP_ID_INVALID');
  const status=await store.rememberTransient(owner,id,kind);
  if(status==='pending')return clean({owner,id,kind});
  return status==='removed';
 }
 async function trackGroup(owner,ids){
  if(!positive(owner)||!Array.isArray(ids)||!ids.length||ids.some(x=>!positive(x))||new Set(ids).size!==ids.length)throw Error('DM_PREVIEW_IDS_INVALID');
  await store.rememberGroup(owner,ids);
 }
 async function consumeCommand(update){
  const x=startInput(update);if(!x)return false;
  const state=await store.rememberCommand(x.owner,x.id);
  if(state==='pending')await clean({...x,kind:'command'});
  return true;
 }
 let sweepInFlight=null;
 function sweep(owner=null){
  if(sweepInFlight)return sweepInFlight;
  sweepInFlight=(async()=>{
   if(verifiedLongAgeMutation===true&&typeof store.requeueRetiredScreens==='function')await store.requeueRetiredScreens(owner,5);
   const rows=await store.due(owner);
   let removed=0;
   for(const row of rows){
    // If the session still points at an old screen during a transition,
    // defer background cleanup; explicit show() retirement follows its
    // new-message receipt instead.
    if(row.kind==='screen'&&(await sessionStore.read(row.owner))?.screenMessageId===row.id)continue;
    if(typeof store.status==='function'&&await store.status(row.owner,row.id)!=='pending')continue;
    if(await clean(row))removed++;
   }
   return {removed,attempted:rows.length};
  })().finally(()=>{sweepInFlight=null;});
  return sweepInFlight;
 }
 function wrap(transport){
  return {async show(owner,previous,panel){
   const before=(await sessionStore.read(owner))?.screenMessageId??null;
   // The raw transport never owns retirement when the lifecycle is active.
   const actual={...panel,retainPrevious:true};
   // A retired album or menu can never be resurrected by an old draft
   // reference. Unknown legacy IDs may be tried once; exact tombstones may not.
   const usable=async id=>!positive(id)||typeof store.status!=='function'||[null,'current'].includes(await store.status(owner,id));
   // Media previews are new private editor messages, not a conversion of
   // a potentially days-old text/menu message. Telegram's deletion deadline
   // is based on the original send date, not edit_date.
   const reusableSticker=!!actual.stickerSalePreview&&actual.editStickerSalePreview===true&&
     positive(previous)&&before===previous&&previewScreens.get(owner)===previous&&
     await usable(previous);
   const freshPreview=!!(actual.stickerSalePreview||actual.mediaPreview)&&!reusableSticker;
   const target=!freshPreview&&await usable(previous)?previous:null;
   if(freshPreview)actual.editStickerSalePreview=false;
   if(!await usable(actual.albumMessageId))delete actual.albumMessageId;
   if(!await usable(actual.replyToMessageId))delete actual.replyToMessageId;
   const result=await transport.show(owner,target,actual);
   if(!positive(result?.messageId))throw Error('DM_SCREEN_RESULT_UNKNOWN');
   await store.activate(owner,result.messageId,positive(previous)?previous:before,actual.albumMessageId??actual.replyToMessageId??null);
   if(actual.stickerSalePreview)rememberPreview(owner,result.messageId);
   else previewScreens.delete(owner);
   for(const row of await store.due(owner)){
    if(row.id===result.messageId)continue;
    if(typeof store.status==='function'&&await store.status(row.owner,row.id)!=='pending')continue;
    await clean(row);
   }
   return result;
  }};
 }
 return {consumeCommand,sweep,wrap,retire,trackGroup};
}
