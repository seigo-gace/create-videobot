import test from 'node:test';
import assert from 'node:assert/strict';
import {createCleanupFixture} from './fixtures/creatorDmCleanupDb.mjs';
import {createVideoBotSourceModule} from '../src/telegram/creatorWiring.mjs';

const secret='v'.repeat(32);
function offline(){
 const sessions=new Map(),updates=new Map(),calls=[];
 const cleanup=createCleanupFixture();
 const pool={async connect(){return {query:this.query.bind(this),release(){}};},async query(sql,params){
  const dm=cleanup.query(sql,params);if(dm)return dm;
   const id=params?.[0];
   if(sql.startsWith('INSERT INTO videobot_webhook_updates')){
     if(updates.has(id))return {rowCount:0,rows:[]};
     updates.set(id,{payload_sha256:params[1],status:'processing',handled:null});
     return {rowCount:1,rows:[{update_id:id}]};
   }
   if(sql.startsWith('SELECT payload_sha256')){
     const x=updates.get(id);return {rows:x?[x]:[]};
   }
   if(sql.startsWith("UPDATE videobot_webhook_updates SET status='completed'")){
     const x=updates.get(id);assert.equal(x.status,'processing');
     x.status='completed';x.handled=params[1];return {rowCount:1};
   }
   if(sql.startsWith("UPDATE videobot_webhook_updates SET status='needs_reconcile'")){
     const x=updates.get(id);x.status='needs_reconcile';return {rowCount:1};
   }
   if(sql.startsWith('SELECT revision,screen_message_id,state FROM videobot_creator_sessions')){
     const x=sessions.get(id);
     return {rows:x?[{revision:x.revision,screen_message_id:x.screenMessageId,
       state:x.payload}]:[]};
   }
   if(sql.startsWith('INSERT INTO videobot_creator_sessions')){
     if(sessions.has(id))return {rowCount:0};
     sessions.set(id,{revision:params[1],screenMessageId:params[2],payload:JSON.parse(params[3])});
     return {rowCount:1};
   }
   if(sql.startsWith('UPDATE videobot_creator_sessions SET revision=')){
     const old=sessions.get(id);
     if(!old||old.revision!==params[4])return {rowCount:0};
     sessions.set(id,{revision:params[1],screenMessageId:params[2],payload:JSON.parse(params[3])});
     return {rowCount:1};
   }
   if(sql.startsWith('UPDATE videobot_creator_sessions SET screen_message_id=')){
     const old=sessions.get(id);
     if(old?.revision!==params[1])return {rowCount:0};
     old.screenMessageId=params[2];return {rowCount:1};
   }
   throw Error('Unexpected read/write in offline creator flow: '+sql.slice(0,70));
 }};
 const telegramApi=async(method,params)=>{
  calls.push({method,params});
  if(method==='sendMessage')return {message_id:101};
  if(method==='editMessageText'||method==='deleteMessage'||method==='answerCallbackQuery')
   return true;
  throw Error('Unexpected external Telegram call: '+method);
 };
 const instance=createVideoBotSourceModule({
  pool,telegramApi,webhookSecret:secret,
  mediaPorts:{
   fetchSource:async()=>{throw Error('preview media unavailable');},
   saveGenerated:async()=>{throw Error('media storage unavailable');}
  },
  gateOwner:{verifyStarsPriceOwner:async()=>true,
   getVerifiedVideoTopic:async()=>{throw Error('No live topic');},
   verifyMembership:async()=>false,
   verifyReview:async()=>false,
   verifyRelease:async()=>false
  }
 });
 const send=async update=>{
   const body=Buffer.from(JSON.stringify(update));
   return instance.handleTelegramWebhook({secretHeader:secret,body});
 };
 return {send,calls,updates,sessions,cleanup};
}
function callback(id,data) {
 return {update_id:id,callback_query:{
  id:'cb_'+id,data,from:{id:33},
  message:{chat:{id:33,type:'private'},message_id:101}
 }};
}
test('source-composed offline Telegram webhook drives real wizard route with durable revision and no GATE bypass',async()=>{
 const x=offline();
 let r=await x.send({update_id:1,message:{message_id:1,from:{id:33},
  chat:{id:33,type:'private'},text:'/start'}});
 assert.equal(r.accepted,true);
 const home=x.calls.find(x=>x.method==='sendMessage');
 assert.ok(home.params.text.includes('クリエーター投稿'));
 assert.ok(home.params.reply_markup.inline_keyboard[0].some(x=>x.callback_data==='menu:video'));
 assert.ok(home.params.reply_markup.inline_keyboard[0].some(x=>x.callback_data==='menu:stickers'));
 assert.equal(x.calls[0].method,'deleteMessage');
 assert.equal(x.calls[0].params.message_id,1);
 r=await x.send(callback(2,'menu:listing'));
 assert.equal(r.handled,true);
 const state=()=>x.sessions.get(33);
 assert.equal(state().revision,2);
 assert.equal(state().payload.draft.mode,'create');
 assert.ok(x.calls.some(y=>y.method==='editMessageText'&&
  y.params.text.includes('タイトルと動画を投稿してください')));
 r=await x.send({update_id:3,message:{message_id:11,
  from:{id:33},chat:{id:33,type:'private'},video:{file_id:'main_001'},caption:'夏の思い出'}});
 assert.equal(r.handled,true);
 assert.equal(state().revision,3);
 assert.equal(state().payload.draft.title,'夏の思い出');
 assert.equal(state().payload.screen,'description');
 assert.equal(state().payload.waiting,'description');
 assert.equal(x.calls.some(y=>y.method==='deleteMessage'&&y.params.message_id===11),false,
   'failed preview fetch must retain the only visible source video despite durable draft save');
 assert.equal(state().payload.previewMessageId,11);
 assert.notEqual(x.cleanup.rows.get('33:11')?.status,'removed');
 const descriptionScreen=x.calls.filter(y=>['sendMessage','editMessageText'].includes(y.method)).at(-1);
 assert.match(descriptionScreen.params.text,/説明は省略できます/);
 await x.send(callback(4,'entry:skip|r3'));
 assert.equal(state().revision,4);
 assert.equal(state().payload.screen,'editor');
 const finalScreen=x.calls.filter(y=>['sendMessage','editMessageText'].includes(y.method)).at(-1);
 assert.ok(finalScreen.params.entities.some(e=>e.url.endsWith('ved_description_r4')));
  assert.equal(finalScreen.params.entities.length,6);
  assert.equal(finalScreen.params.reply_markup.inline_keyboard.length,1);
 await x.send(callback(5,'edit:price|r4'));
 assert.equal(state().revision,5);
 await x.send(callback(6,'edit:price:300|r5'));
 assert.equal(state().payload.draft.priceStars,300);
 assert.equal(state().revision,6);
 const screen=x.calls.filter(y=>y.method==='editMessageText').at(-1);
 assert.equal(screen.params.text.includes('管理費'),false,'preview keeps fees for review step');
 const replay=await x.send(callback(6,'edit:price:300|r5'));
 assert.equal(replay.duplicate,true);
 assert.equal(state().revision,6);
 assert.ok(!x.calls.some(y=>y.method==='sendPaidMedia'||y.method==='sendMediaGroup'));
});
