import test from 'node:test';
import assert from 'node:assert/strict';
import {createCreatorPollingConsumer} from '../src/runtime/creatorPollingConsumer.mjs';
import {creatorOwnerUpdate,creatorUpdateJobKind} from '../src/runtime/creatorOwnerUpdateJobs.mjs';

function fixture({webhook='',updates=[],failOn=null,reconcileOn=null,quarantineFail=false,quarantineConflict=false,initial=null}={}){
 let cursor=initial,calls=[],seen=[],quarantined=new Map();
 const api=async(name,params)=>{
  calls.push({name,params});
  if(name==='getWebhookInfo')return {url:webhook,pending_update_count:updates.length};
  if(name==='getUpdates')return updates.filter(x=>cursor===null||x.update_id>cursor);
  throw Error('INVALID_METHOD');
 };
 const pool={query:async(sql,params)=>{
  if(sql.includes('INSERT INTO videobot_poll_quarantine')){
   if(quarantineFail)throw Error('QUARANTINE_WRITE_FAILED');
   if(quarantineConflict)return {rowCount:0,rows:[]};
   quarantined.set(params[0],{digest:params[1],payload:JSON.parse(params[2])});
   return {rowCount:1,rows:[{update_id:params[0]}]};
  }
  if(sql.startsWith('SELECT last_update_id FROM videobot_poll_cursor'))
    return {rows:cursor===null?[]:[{last_update_id:cursor}]};
  if(sql.includes('INSERT INTO videobot_poll_cursor')){
   cursor=Math.max(cursor??0,params[0]);
   return {rowCount:1,rows:[{last_update_id:cursor}]};
  }
  throw Error('UNEXPECTED_SQL');
 }};
 const consume=async({secretHeader,body})=>{
  assert.equal(secretHeader,'a'.repeat(32));
  const update=JSON.parse(body.toString());
  seen.push(update.update_id);
  if(update.update_id===failOn)throw Error('HANDLE_FAILED');
  if(update.update_id===reconcileOn)throw Error('WEBHOOK_UPDATE_NEEDS_RECONCILE');
  return {accepted:true,updateId:update.update_id,handled:true};
 };
 return {client:createCreatorPollingConsumer({
  telegramApi:api,pool,handleTelegramWebhook:consume,
  webhookSecret:'a'.repeat(32)}),get calls(){return calls},get cursor(){return cursor},seen,quarantined};
}
test('CreatorBot poller consumes pending deep link then commits durable offsets',async()=>{
 const f=fixture({updates:[{update_id:101,message:{text:'/start sticker'}},
  {update_id:102,callback_query:{id:'test'}}]});
 const r=await f.client.pollBatch({timeout:0});
 assert.equal(r.accepted,2);
 assert.equal(f.cursor,102);
 assert.deepEqual(f.seen,[101,102]);
 assert.equal(f.calls[0].name,'getWebhookInfo');
 const q=f.calls.find(x=>x.name==='getUpdates');
 assert.deepEqual(q.params.allowed_updates,['message','callback_query',
  'pre_checkout_query','purchased_paid_media']);
});
test('Existing webhook must never be deleted or competed against',async()=>{
 const f=fixture({webhook:'https://example.net/webhook'});
 await assert.rejects(f.client.pollBatch(),/EXISTING_WEBHOOK/);
 assert.equal(f.calls.filter(x=>x.name==='getUpdates').length,0);
});
test('Failure leaves unacknowledged update and all later updates untouched',async()=>{
 const f=fixture({updates:[{update_id:101},{update_id:102},{update_id:103}],failOn:102});
 await assert.rejects(f.client.pollBatch(),/HANDLE_FAILED/);
 assert.equal(f.cursor,101);
 assert.deepEqual(f.seen,[101,102]);
});
test('Replayed older update does not execute owner handler twice',async()=>{
 const f=fixture({initial:200,updates:[{update_id:199},{update_id:201}]});
 await f.client.pollBatch({timeout:0});
 assert.deepEqual(f.seen,[201]);
 assert.equal(f.cursor,201);
});

test('a durable unknown update is quarantined before continuing later callbacks',async()=>{
 const original={update_id:102,callback_query:{id:'stale',data:'review:publish|r2'}};
 const f=fixture({updates:[{update_id:101},original,{update_id:103}],reconcileOn:102});
 const r=await f.client.pollBatch({timeout:0});
 assert.deepEqual([r.accepted,r.quarantined,r.lastUpdateId],[2,1,103]);
 assert.deepEqual(f.seen,[101,102,103]);
 assert.deepEqual(f.quarantined.get(102).payload,original);
 assert.match(f.quarantined.get(102).digest,/^[a-f0-9]{64}$/);
});

test('quarantine write rejection never advances cursor or discards update',async()=>{
 const f=fixture({updates:[{update_id:101},{update_id:102},{update_id:103}],
   reconcileOn:102,quarantineFail:true});
 await assert.rejects(()=>f.client.pollBatch({timeout:0}),/QUARANTINE_WRITE_FAILED/);
 assert.equal(f.cursor,101);
 assert.deepEqual(f.seen,[101,102]);
 assert.equal(f.quarantined.size,0);
});

test('durable media enqueue never blocks Telegram payment updates and commits cursor only after save',async()=>{
 let cursor=0,handled=[],queued=[];
 const msg=(id,body)=>({update_id:id,message:{message_id:id,chat:{id, type:'private'},from:{id},...body}});
 const updates=[
  msg(101,{video:{file_id:'large_video'}}),
  {update_id:102,purchased_paid_media:{paid_media_payload:'test'}},
  msg(103,{successful_payment:{currency:'XTR',total_amount:1}}),
  msg(104,{text:'owner DM'})
 ];
 // The valid message sender is a Telegram user, unrelated to update ID.
 updates[0].message.chat.id=9;updates[0].message.from.id=9;
 updates[2].message.chat.id=10;updates[2].message.from.id=10;
 updates[3].message.chat.id=11;updates[3].message.from.id=11;
 const pool={query:async(sql,args)=>{
   if(sql.startsWith('SELECT last_update_id'))return {rows:[{last_update_id:cursor}]};
   if(sql.includes('INSERT INTO videobot_poll_cursor')){
     cursor=args[0];return {rowCount:1,rows:[{last_update_id:cursor}]};
   }
   throw Error('unknown query');
 }};
 const api=async(method)=>{
   if(method==='getWebhookInfo')return {url:''};
   if(method==='getUpdates')return updates;
   throw Error('unexpected method');
 };
 const poller=createCreatorPollingConsumer({
   telegramApi:api,pool,webhookSecret:'a'.repeat(32),
   ownerQueue:{enqueue:async update=>{queued.push(update.update_id);return {enqueued:true,updateId:update.update_id};}},
   handleTelegramWebhook:async({body})=>{
     const u=JSON.parse(body);handled.push(u.update_id);
     return {accepted:true,handled:true,updateId:u.update_id};
   }
 });
 const result=await poller.pollBatch({timeout:0});
 assert.equal(result.accepted,4);
 assert.equal(cursor,104);
 assert.deepEqual(queued,[101,104]);
 assert.deepEqual(handled,[102,103]);
 assert.equal(creatorUpdateJobKind(updates[0]),'heavy');
 assert.equal(creatorOwnerUpdate(updates[1]),null);
});

test('arbitrary handler exception never enters fixed-reason quarantine or advances failed update',async()=>{
 const f=fixture({updates:[{update_id:101},{update_id:102},{update_id:103}],failOn:102});
 await assert.rejects(()=>f.client.pollBatch({timeout:0}),/HANDLE_FAILED/);
 assert.equal(f.quarantined.size,0);
 assert.equal(f.cursor,101);
 assert.deepEqual(f.seen,[101,102]);
});
test('quarantine digest conflict with zero-row receipt cannot advance offset',async()=>{
 const f=fixture({updates:[{update_id:101},{update_id:102},{update_id:103}],reconcileOn:102,quarantineConflict:true});
 await assert.rejects(()=>f.client.pollBatch({timeout:0}),/CREATOR_POLL_QUARANTINE_NOT_DURABLE/);
 assert.equal(f.cursor,101);
 assert.equal(f.quarantined.size,0);
 assert.deepEqual(f.seen,[101,102]);
});

test('invalid persisted cursor prevents polling and all update effects',async()=>{
 for(const raw of [null,undefined,'',false,'NaN','-1','1.5','9007199254740992']){
  let polled=0,handled=0;
  const client=createCreatorPollingConsumer({
   telegramApi:async method=>{if(method==='getWebhookInfo')return {url:''};polled++;return [];},
   pool:{query:async()=>({rows:[{last_update_id:raw}]})},
   webhookSecret:'a'.repeat(32),handleTelegramWebhook:async()=>{handled++;}});
  await assert.rejects(()=>client.pollBatch({timeout:0}),/CREATOR_POLL_CURSOR_INVALID/);
  assert.equal(polled,0);assert.equal(handled,0);
 }
});
test('invalid offset receipt prevents effects of subsequent updates',async()=>{
 for(const raw of [undefined,null,'NaN','9007199254740992',101.5]){
  const seen=[];
  const client=createCreatorPollingConsumer({
   telegramApi:async method=>method==='getWebhookInfo'?{url:''}:[{update_id:101},{update_id:102}],
   pool:{query:async sql=>sql.startsWith('SELECT')?{rows:[]}:{rowCount:1,rows:[{last_update_id:raw}]}},
   webhookSecret:'a'.repeat(32),handleTelegramWebhook:async({body})=>{const id=JSON.parse(body).update_id;seen.push(id);return {accepted:true,updateId:id};}});
  await assert.rejects(()=>client.pollBatch({timeout:0}),/CREATOR_POLL_OFFSET_NOT_DURABLE/);
  assert.deepEqual(seen,[101]);
 }
});
test('duplicate or descending Telegram batch fails before any update effect',async()=>{
 for(const ids of [[101,101],[102,101],[101,Number.MAX_SAFE_INTEGER]]){
  const f=fixture({updates:ids.map(update_id=>({update_id}))});
  await assert.rejects(()=>f.client.pollBatch({timeout:0}),/CREATOR_POLL_UPDATE_(ORDER|ID)_INVALID/);
  assert.equal(f.cursor,null);assert.deepEqual(f.seen,[]);
 }
});
test('PostgreSQL decimal bigint cursor is accepted without losing precision',async()=>{
 const f=fixture({initial:'200',updates:[{update_id:201}]});
 const r=await f.client.pollBatch({timeout:0});
 assert.equal(f.calls.find(x=>x.name==='getUpdates').params.offset,201);
 assert.equal(r.lastUpdateId,201);
});

test('owner queue acknowledgement must identify the exact persisted update before advancing the cursor',async()=>{
 for(const receipt of [null,{}, {enqueued:false,updateId:101},{enqueued:true},{enqueued:true,updateId:102}]){
  let writes=0,handled=0,enqueues=0;
  const update={update_id:101,message:{chat:{id:9,type:'private'},from:{id:9},text:'owner DM'}};
  const poller=createCreatorPollingConsumer({
   telegramApi:async method=>method==='getWebhookInfo'?{url:''}:[update,{update_id:102}],
   pool:{query:async sql=>{if(sql.startsWith('SELECT last_update_id'))return {rows:[]};writes++;throw Error('unexpected offset write');}},
   ownerQueue:{enqueue:async()=>{enqueues++;return receipt;}},
   handleTelegramWebhook:async()=>{handled++;},webhookSecret:'a'.repeat(32)
  });
  await assert.rejects(()=>poller.pollBatch({timeout:0}),/CREATOR_POLL_OWNER_QUEUE_NOT_DURABLE/);
  assert.equal(enqueues,1);assert.equal(writes,0);assert.equal(handled,0);
 }
});
