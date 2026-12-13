import test from 'node:test';
import assert from 'node:assert/strict';
import {buildPublishedMetadataEdit,createPublishedVideoMetadataStore} from '../src/sales/publishedVideoMetadata.mjs';
const listing={id:'fixture',sellerId:'123',revision:4,status:'published',priceStars:50,thumbnail:{fileId:'synthetic_photo_1',secondFileId:'synthetic_photo_2'},sample:{fileId:'synthetic_sample',durationSeconds:60},paidVideo:{fileId:'synthetic_paid'}};
const draft={publishedEdit:true,title:'Synthetic title',description:'Synthetic description',dirtyFields:['title','description']};
const receipt={delivery_key:'fixture:1',revision:1,topic_id:42,status:'sent',sale_mode:'invoice',free_message_ids:[100],paid_message_id:100};
const topic={id:42,threadId:42,chatId:-1001234567890,purpose:'video_sale',board:'video_chat',verified:true,enabled:true};
const bot={id:123,is_bot:true,username:'CreateVdobot'};
const p=()=>buildPublishedMetadataEdit({listing,draft,receipt,topic,bot});
test('exact current rich offer shape, original purchase revision and same message',()=>{
 const v=p();assert.equal(v.method,'editMessageText');assert.equal(v.params.message_id,100);
 assert.deepEqual(v.params.rich_message.blocks[0].blocks.map(x=>[x.type,x[x.type].media,x[x.type].has_spoiler]),[['photo','synthetic_photo_1',true],['photo','synthetic_photo_2',true],['video','synthetic_sample',true]]);
 assert.equal(v.params.rich_message.blocks[0].caption.text,'タイトル：Synthetic title\n説明：Synthetic description');
 assert.deepEqual(v.params.reply_markup.inline_keyboard,[[{text:'⭐ 50で購入',url:'https://t.me/CreateVdobot?start=vid_fixture_r1'}]]);
 assert.ok(!JSON.stringify(v.params).includes('synthetic_paid'));
 assert.equal(v.check({rich_message:{blocks:[{type:'collage',blocks:[{type:'photo',has_spoiler:true},{type:'photo',has_spoiler:true},{type:'video',has_spoiler:true}],caption:{text:'タイトル：Synthetic title\n説明：Synthetic description'}}]},reply_markup:v.params.reply_markup}),true);
 assert.equal(v.check({rich_message:{blocks:[]},reply_markup:v.params.reply_markup}),false);
});
test('legacy unknown shape and wrong topic or leaked main cannot be edited',()=>{
 for(const x of [
  {listing:{...listing,thumbnail:{fileId:'photo001'}}},
  {listing:{...listing,sample:{fileId:'synthetic_paid',durationSeconds:60}}},
  {receipt:{...receipt,topic_id:99}},
  {receipt:{...receipt,status:'needs_reconcile'}},
  {receipt:{...receipt,free_message_ids:[100,101]}},
  {bot:{...bot,username:'OtherBot'}}
 ])assert.throws(()=>buildPublishedMetadataEdit({listing,draft,receipt,topic,bot,...x}),/UNVERIFIED/);
});
test('native paid caption preserves price and media, not a new send',()=>{
 const v=buildPublishedMetadataEdit({listing,draft,receipt:{...receipt,sale_mode:'paid_media',free_message_ids:[97,98,99]},topic,bot});
 assert.deepEqual(v.params,{chat_id:topic.chatId,message_id:100,caption:'Synthetic title\nSynthetic description'});
 assert.equal(v.method,'editMessageCaption');
 assert.equal(v.check({caption:v.params.caption,paid_media:{star_count:50,paid_media:[{}]}}),true);
});
function fixture({bad=false,uncertain=false,dbReject=false}={}){
 const calls=[];
 const row={listing_id:'fixture',seller_user_id:123,revision:4,status:'published',title:'old',description:'old',price_stars:50,price_mode:'preset',thumbnail_file_id:'synthetic_photo_1',second_thumbnail_file_id:'synthetic_photo_2',sample_file_id:'synthetic_sample',sample_duration_seconds:60,paid_video_file_id:'synthetic_paid'};
 const c={release(){calls.push('release')},async query(s,args){
  if(s==='BEGIN'||s==='COMMIT'||s==='ROLLBACK'){calls.push(s);return {rowCount:0};}
  if(s.startsWith('SELECT 1 FROM videobot_listings')){calls.push('lock');return {rowCount:1};}
  if(s.startsWith('SELECT l.*'))return {rows:[row]};
  if(s.startsWith('SELECT delivery_key'))return {rowCount:1,rows:[receipt]};
  if(s.startsWith('UPDATE videobot_listings')){calls.push('db-update');if(dbReject)throw Error('PUBLISHED_METADATA_INVALID');assert.equal(args[5],50);assert.equal(args[6],'preset');return {rowCount:1,rows:[{...row,title:args[3],description:args[4],price_stars:args[5],price_mode:args[6],revision:5}]};}
  throw Error('unexpected SQL');
 }};
 const store=createPublishedVideoMetadataStore({pool:{query:c.query,connect:async()=>c},getVerifiedVideoTopic:async()=>topic,telegramApi:async(method,params)=>{
  calls.push(method);if(method==='getMe')return bot;
  if(uncertain)throw Error('timeout');
  return {message_id:bad?999:100,chat:{id:topic.chatId},from:{id:bot.id},message_thread_id:42,rich_message:{blocks:[{type:'collage',blocks:params.rich_message.blocks[0].blocks.map(b=>({type:b.type,has_spoiler:true})),caption:params.rich_message.blocks[0].caption}]},reply_markup:params.reply_markup};
 }});
 return {store,calls};
}
test('metadata validation precedes public edit and commit requires confirmation',async()=>{
 const f=fixture();const r=await f.store.updatePublishedMetadata(123,'fixture',4,draft);
 assert.equal(r.title,draft.title);assert.deepEqual(f.calls,['BEGIN','lock','getMe','db-update','editMessageText','COMMIT','release']);
});
test('unconfirmed edit rolls back uncommitted metadata',async()=>{
 for(const opts of [{bad:true},{uncertain:true}]){
  const f=fixture(opts);await assert.rejects(()=>f.store.updatePublishedMetadata(123,'fixture',4,draft));
  assert.deepEqual(f.calls,['BEGIN','lock','getMe','db-update','editMessageText','ROLLBACK','release']);
 }
});

test('deployed adapter rejects invalid input before Telegram edit, retaining existing price contract',async()=>{
 const f=fixture({dbReject:true});await assert.rejects(()=>f.store.updatePublishedMetadata(123,'fixture',4,draft),/PUBLISHED_METADATA_INVALID/);
 assert.deepEqual(f.calls,['BEGIN','lock','getMe','db-update','ROLLBACK','release']);
});

test('published free and paid sale identities cannot be converted by metadata edit',async()=>{
 for(const mode of ['invoice','paid_media'])assert.throws(()=>buildPublishedMetadataEdit({listing:{...listing,priceStars:null},draft,receipt:{...receipt,sale_mode:mode},topic,bot}),/UNVERIFIED/);
 assert.throws(()=>buildPublishedMetadataEdit({listing,draft,receipt:{...receipt,sale_mode:'free',free_message_ids:[97,98,99]},topic,bot}),/UNVERIFIED/);
 const f=fixture();await assert.rejects(()=>f.store.updatePublishedMetadata(123,'fixture',4,{...draft,dirtyFields:['price'],priceStars:null,priceMode:'preset'}),/UNVERIFIED/);
 assert.deepEqual(f.calls,['BEGIN','lock','ROLLBACK','release']);
});
