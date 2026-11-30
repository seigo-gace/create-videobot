import test from 'node:test';
import assert from 'node:assert/strict';
import {createMtprotoMessageMutation,openMtprotoMessageMutation} from '../src/telegram/mtprotoMessageMutation.mjs';
import {createTelegramBotApi} from '../src/telegram/botApi.mjs';
const token='123:'+ 'x'.repeat(35);
const msg=(chat=45,id=8,extra={})=>({id,chat:{id:chat},sender:{id:123},text:'actual',raw:{},...extra});
function harness(initial=msg()){
 let current=initial;const calls=[];
 const client={getMessages:async(chat,ids)=>{calls.push(['read',chat,ids]);return [current]},getMessagesUnsafe:async(ids)=>{calls.push(['readUnsafe',ids]);return [current]},deleteMessagesById:async(...p)=>{calls.push(['delete',...p]);current=null},editMessage:async p=>{calls.push(['edit',p]);const t=p.text??p.media?.options.caption;const rows=p.replyMarkup??[];current={...current,text:t===undefined?current.text:typeof t==='string'?t:t.text,raw:{...current.raw,replyMarkup:{_:'replyInlineMarkup',rows:rows.map(row=>({buttons:row.map(b=>b.url?{_:'keyboardButtonUrl',text:b.text,url:b.url}:{_:'keyboardButtonCallback',text:b.text,data:Buffer.from(b.data)})}))}}};}};
 const keyboard={inline:rows=>rows,url:(text,url)=>({text,url}),callback:(text,data)=>({text,data})};
 const media=Object.fromEntries(['photo','video','animation'].map(k=>[k,(file,options)=>({type:k,file,options})]));
 return {calls,client,keyboard,media,mutate:createMtprotoMessageMutation({client,botId:123,keyboard,media})};
}
test('only five mutation methods are routed, no HTTP fallback on failure',async()=>{
 const calls=[];const api=createTelegramBotApi({token,messageMutationApi:async(m,p)=>{calls.push(m);if(m==='deleteMessage')throw Error('unknown');return p},fetchImpl:async()=>{calls.push('http');return {status:200,ok:true,json:async()=>({ok:true,result:true})}}});
 for(const m of ['editMessageText','editMessageCaption','editMessageMedia','editMessageReplyMarkup'])await api(m,{chat_id:45,message_id:8});
 await assert.rejects(api('deleteMessage',{chat_id:45,message_id:8}),/unknown/);
 await api('getMe');
 assert.deepEqual(calls,['editMessageText','editMessageCaption','editMessageMedia','editMessageReplyMarkup','deleteMessage','http']);
});
test('deletion verifies exact peer, revocation and actual absence',async()=>{
 const h=harness(msg(45,8,{sender:{id:45}}));
 assert.equal(await h.mutate('deleteMessage',{chat_id:45,message_id:8}),true);
 assert.deepEqual(h.calls,[['readUnsafe',[8]],['delete',45,[8],{revoke:true}],['readUnsafe',[8]]]);
 const wrong=harness(msg(46));await assert.rejects(wrong.mutate('deleteMessage',{chat_id:45,message_id:8}));assert.equal(wrong.calls.length,1);
});
test('text and markup edit preserve ID and verify actual readback',async()=>{
 const h=harness();
 const r=await h.mutate('editMessageText',{chat_id:45,message_id:8,text:'new',entities:[{type:'text_link',offset:0,length:3,url:'https://example.org'}],reply_markup:{inline_keyboard:[[{text:'next',callback_data:'next'}]]}});
 assert.equal(r.text,'new');assert.equal(r.message_id,8);
 assert.deepEqual(h.calls[1][1].text.entities,[{_:'messageEntityTextUrl',offset:0,length:3,url:'https://example.org'}]);
 await h.mutate('editMessageReplyMarkup',{chat_id:45,message_id:8,reply_markup:{inline_keyboard:[]}});
 assert.deepEqual(h.calls.at(-2)[1].replyMarkup,[]);
});
test('caption and media return observed topic, bot, file, caption and keyboard',async()=>{
 const chat=-1001234567890;const h=harness(msg(chat,8,{raw:{media:{_:'messageMediaPhoto'},replyTo:{forumTopic:true,replyToTopId:4},replyMarkup:{_:'replyInlineMarkup',rows:[{buttons:[{_:'keyboardButtonCallback',text:'Next',data:Buffer.from('n')}]}]}},media:{type:'photo',fileId:'actualFile'}}));
 const r=await h.mutate('editMessageMedia',{chat_id:chat,message_id:8,media:{type:'photo',media:'attach://sticker_preview',caption:'new'},sticker_preview_bytes:Buffer.from([1]),reply_markup:{inline_keyboard:[]}});
 assert.deepEqual(r,{message_id:8,chat:{id:chat},from:{id:123},message_thread_id:4,reply_markup:{inline_keyboard:[]},caption:'new',photo:[{file_id:'actualFile'}]});
 assert.equal(h.calls[1][1].media.options.caption,'new');
 assert.equal(h.calls[1][1].media.options.fileName,'preview.png');
 assert.equal(h.calls[1][1].media.options.fileMime,'image/png');
 await h.mutate('editMessageCaption',{chat_id:chat,message_id:8,caption:'changed'});
 assert.equal(h.calls.at(-2)[1].text,'changed');
});
test('unknown RPC error is sanitized and never retried; wrong author is not edited',async()=>{
 const h=harness();h.client.editMessage=async()=>{throw Error('secret provider detail')};
 await assert.rejects(h.mutate('editMessageText',{chat_id:45,message_id:8,text:'x'}),{message:'MTProto message mutation failed'});
 const foreign=harness(msg(45,8,{sender:{id:999}}));await assert.rejects(foreign.mutate('editMessageText',{chat_id:45,message_id:8,text:'x'}));assert.equal(foreign.calls.length,1);
});
test('login uses bot token, disables updates, rejects another identity and closes it',async()=>{
 let opts,login,closed=0;
 const loadSdk=async()=>({TelegramClient:class{constructor(o){opts=o}async start(p){login=p;return {isBot:true,id:456,username:'other'}}async destroy(){closed++}}});
 await assert.rejects(openMtprotoMessageMutation({token,apiId:1,apiHash:'a'.repeat(32),storage:'separate',loadSdk}));
 assert.equal(opts.disableUpdates,true);assert.deepEqual(login,{botToken:token});assert.equal(closed,1);
});

test('stale server readback after write is an unknown result, never reported as success',async()=>{const h=harness();h.client.editMessage=async()=>{};await assert.rejects(h.mutate('editMessageText',{chat_id:45,message_id:8,text:'new'}),/MTProto message mutation failed/);});

test('existing preview size and format validation is preserved',async()=>{const h=harness();for(const [type,n] of [['photo',0],['photo',1500001],['video',1]]){await assert.rejects(h.mutate('editMessageMedia',{chat_id:45,message_id:8,media:{type,media:'attach://sticker_preview'},sticker_preview_bytes:new Uint8Array(n)}),/STICKER_PREVIEW_UPLOAD_INVALID/);}assert.equal(h.calls.filter(c=>c[0]==='edit').length,0);});

test('real mtcute 0.32.8 TL representation preserves colored URL, callback and copy buttons',async()=>{
 const {BotKeyboard,thtml}=await import('@mtcute/node');
 let current=msg();const writes=[];
 const client={getMessagesUnsafe:async()=>[current],editMessage:async p=>{
  writes.push(p);
  current={...current,text:typeof p.text==='string'?p.text:p.text.text,
   raw:{replyMarkup:BotKeyboard._convertToTl(p.replyMarkup)}};
 }};
 const mutate=createMtprotoMessageMutation({client,botId:123,keyboard:BotKeyboard,media:{},parseHtml:thtml});
 const reply_markup={inline_keyboard:[[{text:'open',url:'https://example.org',style:'primary'},
  {text:'next',callback_data:'next',style:'danger'}],[{text:'copy',copy_text:{text:'175 80 40'},style:'success'}]]};
 const out=await mutate('editMessageText',{chat_id:45,message_id:8,text:'<b>Heading</b>\n<code>175 80 40</code>',parse_mode:'HTML',reply_markup});
 assert.deepEqual(out.reply_markup,reply_markup);
 assert.equal(out.text,'Heading\n175 80 40');
 assert.equal(writes[0].replyMarkup.buttons[0][0].style.bgPrimary,true);
 // A readback that loses the requested color must be rejected without retry.
 client.editMessage=async p=>{writes.push(p);current={...current,raw:{replyMarkup:BotKeyboard._convertToTl(p.replyMarkup)}};delete current.raw.replyMarkup.rows[0].buttons[0].style;};
 await assert.rejects(mutate('editMessageText',{chat_id:45,message_id:8,text:'Heading\n175 80 40',reply_markup}),/MTProto message mutation failed/);
 assert.equal(writes.length,2);
});
