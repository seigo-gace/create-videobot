import test from 'node:test';
import assert from 'node:assert/strict';
import {createTelegramBotApi} from '../src/telegram/botApi.mjs';
const token='123456789:'+'A'.repeat(35);
test('getMe uses HTTPS Telegram endpoint and returns result without logging',async()=>{
 let called;const api=createTelegramBotApi({token,fetchImpl:async(url,options)=>{called={url,options};return {status:200,json:async()=>({ok:true,result:{id:777}})}}});
 const r=await api('getMe'); assert.equal(r.id,777);
 assert.equal(called.url,'https://api.telegram.org/bot'+token+'/getMe');
 assert.equal(called.options.redirect,'error');
});
test('official bot Stars balance is readable without disclosure or seller payout',async()=>{
 let observed=null;
 const api=createTelegramBotApi({token,fetchImpl:async(url,params)=>{
   observed={url,params};return {status:200,json:async()=>({
     ok:true,result:{amount:173,nanostar_amount:0}
   })};
 }});
 assert.deepEqual(await api('getMyStarBalance',{}),{amount:173,nanostar_amount:0});
 assert.match(observed.url,/\/getMyStarBalance$/);
 assert.equal(observed.params.body,'{}');
 assert.equal(observed.params.redirect,'error');
});
test('native video album elements can be edited without changing posts or revealing Bot credentials',async()=>{
 const requests=[];
 const api=createTelegramBotApi({token,fetchImpl:async(url,opt)=>{
  requests.push({url,body:JSON.parse(opt.body)});
  return {status:200,json:async()=>({ok:true,result:{
   message_id:4699,chat:{id:-1002373696859},media_group_id:'album_123',
   has_media_spoiler:false
  }})};
 }});
 const result=await api('editMessageMedia',{chat_id:-1002373696859,message_id:4699,
  media:{type:'photo',media:'photo123',caption:''}});
 assert.equal(result.message_id,4699);
 assert.match(requests[0].url,/\/editMessageMedia$/);
 assert.equal(requests[0].body.media.type,'photo');
 assert.equal(requests[0].body.media.has_spoiler,undefined);
 assert.equal(requests.length,1);
});
test('arbitrary Telegram methods cannot execute',async()=>{
 let called=false;const api=createTelegramBotApi({token,fetchImpl:async()=>{called=true}});
 await assert.rejects(()=>api('deleteWebhook'));
 assert.equal(called,false);
});
test('Telegram API failure does not print URL or token',async()=>{
 const api=createTelegramBotApi({token,fetchImpl:async()=>({status:401})});
 await assert.rejects(()=>api('getMe'),err=>!err.message.includes(token)&&err.message==='Telegram API request failed');
});
test('Telegram API reports denied result without dumping body',async()=>{
 const api=createTelegramBotApi({token,fetchImpl:async()=>({status:200,json:async()=>({ok:false,description:'secret'})})});
 await assert.rejects(()=>api('getMe'),err=>!err.message.includes('secret'));
});

test('Telegram DM edit maps only known not-editable failures for safe screen replacement',async()=>{
 const api=createTelegramBotApi({token,fetchImpl:async()=>({
   status:400,json:async()=>({ok:false,description:'Bad Request: message to edit not found'})
 })});
 await assert.rejects(()=>api('editMessageText',{chat_id:1,message_id:2,text:'new'}),/message cannot be edited/);
 const unchanged=createTelegramBotApi({token,fetchImpl:async()=>({
   status:400,json:async()=>({ok:false,description:'Bad Request: message is not modified'})
 })});
 await assert.rejects(()=>unchanged('editMessageText',{chat_id:1,message_id:2,text:'old'}),/message is not modified/);
});
test('sticker DM can replace an old photo screen after definitive Telegram non-text denial',async()=>{
 for(const description of [
   'Bad Request: there is no text in the message to edit',
   'Bad Request: message is not a text message'
 ]){
  const api=createTelegramBotApi({token,fetchImpl:async()=>({
    status:400,json:async()=>({ok:false,description})
  })});
  await assert.rejects(()=>api('editMessageText',{chat_id:42,message_id:301,text:'🎨 ステッカー'}),
    /message cannot be edited/);
 }
});
test('definitive unknown HTTP 400 edit can replace screen without leaking the response',async()=>{
 const untrusted='private text '+token;
 const api=createTelegramBotApi({token,fetchImpl:async()=>({
   status:400,json:async()=>({ok:false,description:'Bad Request: '+untrusted})
 })});
 await assert.rejects(()=>api('editMessageText',{chat_id:1,message_id:2,text:'new'}),
   error=>error.message==='message cannot be edited'&&!error.message.includes(untrusted));
 await assert.rejects(()=>api('sendMessage',{chat_id:1,text:'x'}),
   /Telegram API request failed/);
});

test('definitive Telegram 400 for sticker mutation is classified without leaking description',async()=>{
 const api=createTelegramBotApi({token,fetchImpl:async()=>({
   status:400,json:async()=>({ok:false,description:'private content '+token})
 })});
 await assert.rejects(
   ()=>api('createNewStickerSet',{user_id:42,name:'set_by_CreateVdobot',title:'X',stickers:[]}),
   error=>error.definitiveTelegramRejection===true &&
     error.message==='STICKER_TELEGRAM_REGISTRATION_REJECTED' &&
     !error.message.includes(token));
});
test('Telegram server failure is not a confirmed sticker rejection',async()=>{
 const api=createTelegramBotApi({token,fetchImpl:async()=>({status:503})});
 await assert.rejects(
   ()=>api('addStickerToSet',{user_id:42,name:'set_by_CreateVdobot',sticker:{}}),
   error=>error.definitiveTelegramRejection!==true);
});

test('native sticker photo edit treats exact Telegram no-op as a confirmed current state',async()=>{
 const api=createTelegramBotApi({token,fetchImpl:async()=>({
   status:400,json:async()=>({ok:false,description:'Bad Request: message is not modified'})
 })});
 for(const [method,args] of [
  ['editMessageCaption',{chat_id:-1002373696859,message_id:4663,caption:'🎨 ちびキャラ'}],
  ['editMessageReplyMarkup',{chat_id:-1002373696859,message_id:4663}]
 ]){
  const result=await api(method,args);
  assert.deepEqual(result,{alreadyCurrent:true});
 }
});
test('paid photo edit rejects any non-idempotent 400 without leaking Telegram descriptions',async()=>{
 const api=createTelegramBotApi({token,fetchImpl:async()=>({
   status:400,json:async()=>({ok:false,description:'Bad Request: private content '+token})
 })});
 for(const method of ['editMessageCaption','editMessageReplyMarkup'])
  await assert.rejects(()=>api(method,{chat_id:-1002373696859,message_id:4663}),
   error=>error.message==='Telegram API request failed'&&!error.message.includes(token));
});

test('HTTP 400 edit denial replaces the DM screen once; HTTP 503 never does',async()=>{
 const {createVideoBotScreenTransport}=await import('../src/telegram/creatorScreenTransport.mjs');
 const panel={text:'通常メニュー',reply_markup:{inline_keyboard:[
  [{text:'🎨 ステッカー・絵文字',callback_data:'menu:stickers'}]]}};
 const calls=[];
 const api=createTelegramBotApi({token,fetchImpl:async(url)=>{
  const method=url.split('/').pop();calls.push(method);
  if(method==='editMessageText')return {status:400,json:async()=>({ok:false,description:'Bad Request: unspecified edit rejection'})};
  if(method==='sendMessage')return {status:200,json:async()=>({ok:true,result:{message_id:9}})};
  return {status:200,json:async()=>({ok:true,result:true})};
 }});
 const transport=createVideoBotScreenTransport(api);
 assert.deepEqual(await transport.show(33,8,panel),{messageId:9,replaced:false});
 assert.deepEqual(calls,['editMessageText','sendMessage','deleteMessage']);
 const unavailable=createTelegramBotApi({token,fetchImpl:async()=>({status:503})});
 const safe=createVideoBotScreenTransport(unavailable);
 await assert.rejects(()=>safe.show(33,8,panel),/WIZARD_EDIT_RESULT_UNKNOWN/);
});

test('local Bot API supports zero-copy sendVideo with the same bot and bounded request',async()=>{
 let observed=null;
 const api=createTelegramBotApi({
   token:'1234:'+'A'.repeat(36),
   baseUrl:'http://telegram-bot-api:8081',
   fetchImpl:async(url,params)=>{
     observed={url,params};
     return {status:200,json:async()=>({ok:true,result:{
       message_id:101,video:{file_id:'local_video_101'}
     }})};
   }
 });
 const result=await api('sendVideo',{chat_id:33,video:'file:///var/lib/telegram-bot-api/bot/file.mp4'});
 assert.equal(result.video.file_id,'local_video_101');
 assert.match(observed.url,/\/sendVideo$/);
 assert.equal(JSON.parse(observed.params.body).chat_id,33);
 assert.equal(JSON.parse(observed.params.body).video,'file:///var/lib/telegram-bot-api/bot/file.mp4');
 assert.ok(observed.params.signal instanceof AbortSignal);
});

test('buyer preview upload uses normal GIF media multipart, not a sticker',async()=>{
 const calls=[];
 const api=createTelegramBotApi({token,fetchImpl:async(url,opts)=>{
  calls.push({url,body:opts.body});return {status:200,json:async()=>({ok:true,result:{message_id:42}})};
 }});
 const bytes=new Uint8Array([71,73,70,56,57,97]);
 await api('sendAnimation',{chat_id:81,animation:'attach://sticker_preview',sticker_preview_bytes:bytes,protect_content:true});
 await api('editMessageMedia',{chat_id:81,message_id:42,media:{type:'animation',media:'attach://sticker_preview'},sticker_preview_bytes:bytes});
 assert.equal(calls[0].body.get('protect_content'),'true');
 assert.equal(calls[0].body.get('sticker_preview').type,'image/gif');
 assert.equal(JSON.parse(calls[1].body.get('media')).type,'animation');
});

test('configured MTProto preserves existing rich and public paid-media mutation contracts',async()=>{
 const calls=[];
 const api=createTelegramBotApi({token,messageMutationApi:async(method,params)=>{calls.push(['mtproto',method]);return true;},fetchImpl:async(url,opts)=>{calls.push(['bot',url.split('/').at(-1),JSON.parse(opts.body)]);return {status:200,json:async()=>({ok:true,result:{message_id:9}})};}});
 const rich={chat_id:-100123,message_id:9,rich_message:{blocks:[]},reply_markup:{inline_keyboard:[]}};
 await api('editMessageText',rich);
 await api('editMessageCaption',{chat_id:-100123,message_id:9,caption:'unchanged layout'});
 await api('editMessageText',{chat_id:33,message_id:8,text:'DM'});
 await api('deleteMessage',{chat_id:33,message_id:8});
 assert.deepEqual(calls,[['bot','editMessageText',rich],['bot','editMessageCaption',{chat_id:-100123,message_id:9,caption:'unchanged layout'}],['mtproto','editMessageText'],['mtproto','deleteMessage']]);
});

test('private mutation transport is single-shot and public edits use official Bot API',async()=>{
 const calls=[];const api=createTelegramBotApi({token,messageMutationApi:async(method)=>{calls.push(['mtproto',method]);throw Error('uncertain');},fetchImpl:async(url)=>{calls.push(['bot',url.split('/').at(-1)]);return {status:200,json:async()=>({ok:true,result:{message_id:9}})};}});
 for(const method of ['editMessageText','editMessageCaption','editMessageMedia','editMessageReplyMarkup'])await api(method,{chat_id:-100123,message_id:9});
 await assert.rejects(()=>api('editMessageText',{chat_id:33,message_id:8,text:'DM'}),/uncertain/);
 assert.deepEqual(calls,[['bot','editMessageText'],['bot','editMessageCaption'],['bot','editMessageMedia'],['bot','editMessageReplyMarkup'],['mtproto','editMessageText']]);
});
