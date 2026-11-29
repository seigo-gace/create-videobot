import test from 'node:test';
import assert from 'node:assert/strict';
import {createStickerTopicPublisher,topicMessageLink} from '../src/stickers/topicPublication.mjs';
const productId='sp_'+'a'.repeat(24);
const live={purpose:'sticker',board:'video_chat',enabled:true,verified:true,
 chatId:-1002373696859,threadId:102,groupTitle:'ビデオChatの掲示板',
 title:'ステッカーの公開と販売'};
function fixture({unknown=false,wrongTopic=false,missingStars=false}={}){
 let receipt=null,paused=false,writes=[];
 const product={product_id:productId,seller_user_id:42,pack_name:'seller_pack',
  status:'published',price_stars:50,title:'Demo',items:[{file_id:'file1'}],
   management_fee_bps:3000,fee_policy_id:'sticker-admin-30-20261113',
   fee_terms_accepted_at:'2026-11-13'};
 const store={
  claim:async({productId,sellerId,topic,text})=>{
   assert.equal(sellerId,42);assert.equal(topic.threadId,102);
   if(receipt)return {claimed:false,status:receipt.status,
     messageId:receipt.telegram_message_id};
   receipt={productId,sellerId,status:'sending',display_text:text,
     chat_id:topic.chatId,message_thread_id:topic.threadId};
   return {claimed:true};
  },
  getOwned:async(id,seller)=>id===productId&&seller===42?receipt:null,
  recorded:async(_p,_s,id)=>{receipt.status='sent';receipt.telegram_message_id=id;},
  unknown:async()=>{receipt.status='needs_reconcile';},
  edited:async(_p,_s,text)=>{receipt.display_text=text;},
  deleted:async()=>{receipt.status='deleted';}
 };
 const api=async(method,params)=>{
   writes.push({method,params});
   if(method==='getMe')return {id:901,is_bot:true,username:'CreateVdobot'};
   if(method==='getChat')return {id:live.chatId,type:'supergroup',is_forum:true};
   if(method==='getChatMember')return {status:'administrator'};
   if(unknown&&method==='sendPaidMedia')throw Error('Telegram timed out');
   if(method==='sendPaidMedia')return {message_id:506,chat:{id:live.chatId},
     message_thread_id:wrongTopic?777:live.threadId,is_topic_message:true,
     from:{id:901},...(missingStars?{}:{
       paid_media:{star_count:50,paid_media:[{type:'preview',width:512,height:512}]}
     })};
   if(method==='editMessageCaption')return {message_id:506};
   if(method==='editMessageReplyMarkup')return {message_id:506};
   if(method==='deleteMessage')return true;
   throw Error('Unexpected Telegram call');
 };
 const pub=createStickerTopicPublisher({
   telegramApi:api,getVerifiedStickerTopic:async()=>({...live}),
   verifyMembership:async()=>true,verifyReview:async()=>true,verifyRelease:async()=>true,
   receiptStore:store,createPaidCover:async()=>new Uint8Array([255,216,255]),salesStore:{
     getPublished:async()=>({...product,status:paused?'paused':'published'}),
     pauseProduct:async()=>{paused=true;return {paused:true};}
   }
 });
 return {pub,writes,get receipt(){return receipt;},get paused(){return paused;}};
}
test('STK-04 verified owner routes to designated Topic only and stores message ID',async()=>{
 const f=fixture();
 const sent=await f.pub.publish({sellerId:42,productId});
 assert.equal(sent.posted,true);
 assert.equal(sent.messageId,506);
 assert.equal(sent.groupTitle,'ビデオChatの掲示板');
 assert.equal(sent.topicTitle,'ステッカーの公開と販売');
 assert.equal(sent.link,'https://t.me/c/2373696859/506');
 const paid=f.writes.find(x=>x.method==='sendPaidMedia').params;
 assert.equal(paid.message_thread_id,102);
 assert.equal(paid.star_count,50);
 assert.equal(paid.caption,'🎨 Demo');
 assert.equal(paid.reply_markup,undefined);
 const repeat=await f.pub.publish({sellerId:42,productId});
 assert.equal(repeat.alreadySent,true);
 assert.equal(f.writes.filter(x=>x.method==='sendPaidMedia').length,1);
});
test('STK-04 edit only alters post text and delete pauses new sales but preserves ownership',async()=>{
 const f=fixture();
 await f.pub.publish({sellerId:42,productId});
 await f.pub.edit({sellerId:42,productId,description:'New description'});
 assert.equal(f.receipt.display_text,'🎨 Demo\nNew description');
 assert.equal(f.writes.filter(x=>x.method==='editMessageCaption').length,1);
 const edit=f.writes.find(x=>x.method==='editMessageCaption');
 assert.equal(edit.params.reply_markup,undefined);
 assert.equal(f.writes.filter(x=>x.method==='editMessageReplyMarkup').length,1);
 assert.deepEqual(f.writes.find(x=>x.method==='editMessageReplyMarkup').params,
   {chat_id:live.chatId,message_id:506});
 const removed=await f.pub.remove({sellerId:42,productId});
 assert.equal(removed.verified,true);
 assert.equal(f.paused,true);
 assert.equal(f.receipt.status,'deleted');
 assert.equal(f.writes.filter(x=>x.method==='deleteMessage').length,1);
});
test('STK-04 uncertain public write is locked without a second Telegram send',async()=>{
 const f=fixture({unknown:true});
 await assert.rejects(()=>f.pub.publish({sellerId:42,productId}),/timed out/);
 assert.equal(f.receipt.status,'needs_reconcile');
 await assert.rejects(()=>f.pub.publish({sellerId:42,productId}),/NEEDS_RECONCILE/);
 assert.equal(f.writes.filter(x=>x.method==='sendPaidMedia').length,1);
});
test('STK-04 rejects unverified board/thread and fabricated links before Telegram mutation',async()=>{
 const f=fixture();
 assert.throws(()=>topicMessageLink(-1002373696859,0),/LINK_INVALID/);
 await assert.rejects(()=>f.pub.publish({sellerId:99,productId}),/OWNER_MISMATCH/);
 assert.equal(f.writes.some(x=>x.method==='sendPaidMedia'),false);
});

test('STK-04 blocks a Telegram response that landed in another Topic',async()=>{
 const f=fixture({wrongTopic:true});
 await assert.rejects(()=>f.pub.publish({sellerId:42,productId}),/VERIFIED_TOPIC/);
 assert.equal(f.receipt.status,'needs_reconcile');
 assert.equal(f.writes.filter(x=>x.method==='sendPaidMedia').length,1);
 await assert.rejects(()=>f.pub.publish({sellerId:42,productId}),/NEEDS_RECONCILE/);
});

test('STK-04 cannot mark a plain or non-paid message as a Stars sale',async()=>{
 const f=fixture({missingStars:true});
 await assert.rejects(()=>f.pub.publish({sellerId:42,productId}),/VERIFIED_TOPIC/);
 assert.equal(f.receipt.status,'needs_reconcile');
 assert.equal(f.writes.filter(x=>x.method==='sendPaidMedia').length,1);
});

test('Catalog mode shows actual sticker cover and purchase entry',async()=>{
 const f=fixture();
 const api=async(method,params)=>{
  f.writes.push({method,params});
  if(method==='getMe')return {id:901,is_bot:true,username:'CreateVdobot'};
  if(method==='getChat')return {id:live.chatId,type:'supergroup',is_forum:true};
  if(method==='getChatMember')return {status:'administrator'};
  if(method==='sendPhoto')return {message_id:507,chat:{id:live.chatId},
     message_thread_id:live.threadId,is_topic_message:true,from:{id:901}};
  throw Error('UNEXPECTED_TELEGRAM');
 };
 const pub=createStickerTopicPublisher({telegramApi:api,catalogMode:true,
  getVerifiedStickerTopic:async()=>live,verifyMembership:async()=>true,
  verifyRelease:async()=>true,verifyReview:async()=>true,
  createPaidCover:async()=>new Uint8Array([255,216,255]),
  receiptStore:{claim:async()=>({claimed:true}),recorded:async()=>{},
   unknown:async()=>{},getOwned:async()=>null},
  salesStore:{getPublished:async()=>({product_id:productId,seller_user_id:42,
   status:'published',title:'Demo',price_stars:50,pack_name:'demo_by_CreateVdobot',kind:'regular',
   items:[{file_id:'file1'}],management_fee_bps:3000,
   fee_policy_id:'sticker-admin-30-20261113',fee_terms_accepted_at:'2026-11-13'})}
 });
 const result=await pub.publish({sellerId:42,productId});
 assert.equal(result.messageId,507);
 const post=f.writes.find(x=>x.method==='sendPhoto');
 assert.ok(post);assert.match(post.params.caption,/Stars/);
 assert.equal(post.params.photo,'attach://sticker_cover');
 assert.deepEqual([...post.params.sticker_cover_bytes],[255,216,255]);
 assert.equal(post.params.protect_content,true);
 assert.equal(post.params.reply_markup.inline_keyboard.length,1);
 assert.match(post.params.reply_markup.inline_keyboard[0][0].url,/start=buy_sp_/);
 assert.doesNotMatch(JSON.stringify(post.params.reply_markup),/addstickers|addemoji/);
 assert.equal(f.writes.some(x=>x.method==='sendPaidMedia'),false);
 assert.equal(f.writes.some(x=>x.method==='sendMessage'),false);
});

test('public sticker preview is the actual post, with shared payment URL and bound page edits',async()=>{
 const product={product_id:productId,seller_user_id:42,status:'published',title:'Demo',price_stars:50,
   items:[{file_id:'file1'},{file_id:'file2'}],management_fee_bps:3000,fee_policy_id:'sticker-admin-30-20261113',fee_terms_accepted_at:'yes'};
 let receipt={product_id:productId,seller_user_id:42,chat_id:live.chatId,message_thread_id:live.threadId,
   status:'sending',telegram_message_id:null,display_text:'',public_invoice_url:null};
 const calls=[];
 const response={message_id:507,chat:{id:live.chatId,type:'supergroup'},message_thread_id:live.threadId,is_topic_message:true,from:{id:901}};
 const pub=createStickerTopicPublisher({catalogMode:true,
   telegramApi:async(method,params)=>{calls.push({method,params});
     if(method==='getMe')return {id:901,is_bot:true,username:'CreateVdobot'};
     if(method==='getChat')return {id:live.chatId,type:'supergroup',is_forum:true};
     if(method==='getChatMember')return {status:'administrator'};
     if(method==='createInvoiceLink')return 'https://t.me/$public_ci';
     if(['sendPhoto','sendAnimation','editMessageMedia'].includes(method))return response;
     if(method==='answerCallbackQuery')return true;
     throw Error('UNEXPECTED '+method);
   },
   getVerifiedStickerTopic:async()=>live,verifyMembership:async()=>true,verifyReview:async()=>true,verifyRelease:async()=>true,
   receiptStore:{claim:async({text})=>{receipt.display_text=text;return {claimed:true};},getOwned:async()=>receipt,getPublic:async()=>receipt,
     publicInvoice:async(_p,url)=>receipt.public_invoice_url=url,recorded:async(_p,_s,id)=>{receipt.status='sent';receipt.telegram_message_id=id;},
     unknown:async()=>{},edited:async(_p,_s,text)=>{receipt.display_text=text;},listPublishedPosts:async()=>[receipt]},
   salesStore:{getPublished:async()=>product},createPaidCover:async()=>{throw Error('legacy cover');},
   previewMedia:async({index})=>({type:index?'animation':'photo',bytes:new Uint8Array([1])})
 });
 await pub.publish({sellerId:42,productId});
 const post=calls.find(c=>c.method==='sendPhoto').params;
 assert.equal(post.caption,'🎨 Demo\nプレビュー：1 / 2\n販売価格：50 ⭐');
 assert.deepEqual(post.reply_markup.inline_keyboard[0].map(b=>b.text),['⬅️','⭐ 購入','➡️']);
 assert.equal(post.reply_markup.inline_keyboard[0][1].url,'https://t.me/$public_ci');
 assert.equal(calls.find(c=>c.method==='createInvoiceLink').params.payload,'stkpub:'+productId);
 const callback={id:'page',from:{id:100},message:response,data:post.reply_markup.inline_keyboard[0][2].callback_data};
 assert.equal((await pub.handlePreview({callback_query:{...callback,message:{...response,message_id:999}}})).stale,true);
 assert.equal(calls.filter(c=>c.method==='editMessageMedia').length,0);
 assert.equal((await pub.handlePreview({callback_query:callback})).index,1);
 const edit=calls.find(c=>c.method==='editMessageMedia').params;
 assert.equal(edit.message_id,507);assert.equal(edit.media.type,'animation');
 assert.match(edit.media.caption,/2 \/ 2/);
 assert.equal(calls.filter(c=>c.method==='createInvoiceLink').length,1);
 receipt.display_text='🎨 Demo\n⭐ 50 Stars · 2個';
 assert.deepEqual(await pub.migratePublished({chatId:live.chatId,threadId:live.threadId}),{total:1,updated:1,skipped:0,failed:0});
 assert.equal(calls.filter(c=>c.method==='sendPhoto').length,1);
 assert.equal(calls.filter(c=>c.method==='createInvoiceLink').length,1);
});
