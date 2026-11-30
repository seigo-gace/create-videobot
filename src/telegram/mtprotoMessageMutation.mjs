// MTProto message mutations for the existing bot identity only.
// No update consumer, new bot, user login, send, payment or HTTP retry.
const methods=new Set(['deleteMessage','editMessageText','editMessageCaption','editMessageMedia','editMessageReplyMarkup']);
const failure=()=>new Error('MTProto message mutation failed');
const safeId=n=>Number.isSafeInteger(n)&&n!==0;
const bytes=x=>x instanceof Uint8Array;
function rpcCode(e){return typeof e?.text==='string'?e.text:typeof e?.errorMessage==='string'?e.errorMessage:e?.message}
function ownMessage(m,chat,id){return m&&m.id===id&&m.chat?.id===chat}
function assertKeys(o,keys){if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).some(k=>!keys.includes(k)))throw failure()}
const styles={primary:'bgPrimary',success:'bgSuccess',danger:'bgDanger'};
function styleOf(raw){
 if(!raw)return undefined;
 if(raw._!=='keyboardButtonStyle'||raw.icon!==undefined)throw failure();
 const active=Object.entries(styles).filter(([,k])=>raw[k]===true);
 if(active.length>1)throw failure();
 return active[0]?.[0];
}
function buttonOf(b){
 // mtcute 0.32.8 uses keyboardInlineButton/type; retain the old
 // representation for previously recorded fixtures and compatibility.
 const action=b._==='keyboardInlineButton'?b.type:b;
 const style=styleOf(b.style);
 const out={text:b.text,...(style?{style}:{})};
 if(typeof b.text!=='string'||!action)throw failure();
 if(['keyboardButtonUrl','inlineButtonTypeUrl'].includes(action._)&&typeof action.url==='string')return {...out,url:action.url};
 if(['keyboardButtonCallback','inlineButtonTypeCallback'].includes(action._)&&bytes(action.data)&&!action.requiresPassword)
  return {...out,callback_data:Buffer.from(action.data).toString('utf8')};
 if(['keyboardButtonCopy','inlineButtonTypeCopy'].includes(action._)&&typeof action.copyText==='string')
  return {...out,copy_text:{text:action.copyText}};
 throw failure();
}
function markupOf(m){
 const raw=m.raw?.replyMarkup;
 if(!raw)return undefined;
 if(raw._!=='replyInlineMarkup')throw failure();
 return {inline_keyboard:raw.rows.map(row=>row.buttons.map(buttonOf))};
}
function buttonKey(b){
 return [b.text,b.url??null,b.callback_data??null,b.copy_text?.text??null,b.style??null];
}
function resultOf(m,caption){
 const header=m.raw?.replyTo;
 const r={message_id:m.id,chat:{id:m.chat.id},from:{id:m.sender?.id}};
 if(header?.forumTopic)r.message_thread_id=header.replyToTopId??header.replyToMsgId;
 const markup=markupOf(m);if(markup)r.reply_markup=markup;
 if(caption)r.caption=m.text??'';else r.text=m.text??'';
 if(m.media?.type==='photo'&&typeof m.media.fileId==='string')r.photo=[{file_id:m.media.fileId}];
 if(m.media?.type==='video'&&typeof m.media.fileId==='string'){
  r[m.media.isAnimation||m.media.isLegacyGif?'animation':'video']={file_id:m.media.fileId};
 }
 return r;
}
function inputText(text,entities,parseMode,parseHtml){
 if(typeof text!=='string')throw failure();
 if(parseMode!==undefined){
  if(parseMode!=='HTML'||entities!==undefined||typeof parseHtml!=='function')throw failure();
  return parseHtml(text);
 }
 if(entities===undefined)return text;
 if(!Array.isArray(entities))throw failure();
 const types={bold:'messageEntityBold',italic:'messageEntityItalic',underline:'messageEntityUnderline',strikethrough:'messageEntityStrike',spoiler:'messageEntitySpoiler',code:'messageEntityCode',text_link:'messageEntityTextUrl'};
 return {text,entities:entities.map(e=>{
  assertKeys(e,['type','offset','length','url']);
  if(!types[e.type]||!Number.isSafeInteger(e.offset)||!Number.isSafeInteger(e.length)||e.offset<0||e.length<=0||e.offset+e.length>text.length)throw failure();
  if(e.type==='text_link'&&typeof e.url!=='string')throw failure();
  return {_:types[e.type],offset:e.offset,length:e.length,...(e.type==='text_link'?{url:e.url}:{})};
 })};
}
function inputMarkup(markup,keyboard){
 if(markup===undefined)return undefined;
 assertKeys(markup,['inline_keyboard']);
 if(!Array.isArray(markup.inline_keyboard))throw failure();
 return keyboard.inline(markup.inline_keyboard.map(row=>{
  if(!Array.isArray(row))throw failure();
  return row.map(b=>{
   assertKeys(b,['text','url','callback_data','copy_text','style']);
   const kinds=[b.url!==undefined,b.callback_data!==undefined,b.copy_text!==undefined].filter(Boolean);
   if(typeof b.text!=='string'||kinds.length!==1)throw failure();
   let options;
   if(b.style!==undefined){
    if(!Object.hasOwn(styles,b.style))throw failure();
    options={style:{[styles[b.style]]:true}};
   }
   if(b.url!==undefined){
    if(typeof b.url!=='string')throw failure();
    return keyboard.url(b.text,b.url,options);
   }
   if(b.callback_data!==undefined){
    if(typeof b.callback_data!=='string')throw failure();
    return keyboard.callback(b.text,b.callback_data,options);
   }
   assertKeys(b.copy_text,['text']);
   if(typeof b.copy_text.text!=='string'||typeof keyboard.copy!=='function')throw failure();
   return keyboard.copy({text:b.text,copyText:b.copy_text.text,...options});
  });
 }));
}
export function createMtprotoMessageMutation({client,botId,keyboard,media,parseHtml}){
 if(!Number.isSafeInteger(botId)||botId<=0||!client||!keyboard||!media)throw failure();
 async function read(chat,id){
  // Non-channel message IDs are scoped to the account. Verify the actual
  // peer before performing any operation, including private-chat deletion.
  const found=chat<=-1000000000000?await client.getMessages(chat,[id]):await client.getMessagesUnsafe([id]);
  if(!Array.isArray(found)||found.length!==1)throw failure();
  const m=found[0];if(m==null)return null;
  if(!ownMessage(m,chat,id))throw failure();
  return m;
 }
 return async function mutate(method,p){
  if(!methods.has(method)||!safeId(p?.chat_id)||!Number.isSafeInteger(p?.message_id)||p.message_id<=0)throw failure();
  const chat=p.chat_id,id=p.message_id;
  try{
   const target=await read(chat,id);
   if(method==='deleteMessage'){
    assertKeys(p,['chat_id','message_id']);
    if(target===null)return true;
    await client.deleteMessagesById(chat,[id],{revoke:true});
    if(await read(chat,id)!==null)throw failure();
    return true;
   }
   if(!target)throw new Error('message cannot be edited');
   if(target.sender?.id!==botId)throw failure();
   const opts={chatId:chat,message:id};
   if(method==='editMessageText'){
    assertKeys(p,['chat_id','message_id','text','entities','parse_mode','reply_markup','disable_web_page_preview','link_preview_options']);
    if(target.raw?.media&&!['messageMediaEmpty','messageMediaWebPage'].includes(target.raw.media._))throw new Error('message cannot be edited');
    opts.text=inputText(p.text,p.entities,p.parse_mode,parseHtml);
    if(p.link_preview_options!==undefined){assertKeys(p.link_preview_options,['is_disabled']);if(p.link_preview_options.is_disabled!==undefined)opts.disableWebPreview=p.link_preview_options.is_disabled;}
    if(p.disable_web_page_preview!==undefined)opts.disableWebPreview=p.disable_web_page_preview;
   }else if(method==='editMessageCaption'){
    assertKeys(p,['chat_id','message_id','caption','caption_entities','parse_mode','reply_markup']);
    if(!target.raw?.media||['messageMediaEmpty','messageMediaWebPage'].includes(target.raw.media._))throw new Error('message cannot be edited');
    opts.text=inputText(p.caption??'',p.caption_entities,p.parse_mode,parseHtml);
   }else if(method==='editMessageMedia'){
    assertKeys(p,['chat_id','message_id','media','reply_markup','sticker_preview_bytes']);
    const m=p.media;
    assertKeys(m,['type','media','caption','caption_entities','parse_mode','has_spoiler','supports_streaming','width','height','duration']);
    if(!['photo','animation','video'].includes(m.type)||typeof m.media!=='string')throw failure();
    let file=m.media;
    if(m.media.startsWith('attach://')){
     if(m.media!=='attach://sticker_preview'||!['photo','animation'].includes(m.type)||!bytes(p.sticker_preview_bytes)||p.sticker_preview_bytes.byteLength<1||p.sticker_preview_bytes.byteLength>1_500_000)throw new Error('STICKER_PREVIEW_UPLOAD_INVALID');
     file=Buffer.from(p.sticker_preview_bytes);
    }else if(p.sticker_preview_bytes!==undefined||! /^[A-Za-z0-9_-]+$/.test(file))throw failure();
    const options={caption:inputText(m.caption??'',m.caption_entities,m.parse_mode,parseHtml)};
    if(bytes(file)){options.fileName=m.type==='photo'?'preview.png':'preview.gif';options.fileMime=m.type==='photo'?'image/png':'image/gif';}
    if(m.has_spoiler!==undefined)options.spoiler=m.has_spoiler;
    if(m.supports_streaming!==undefined)options.supportsStreaming=m.supports_streaming;
    for(const k of ['width','height','duration'])if(m[k]!==undefined)options[k]=m[k];
    opts.media=media[m.type](file,options);
   }else assertKeys(p,['chat_id','message_id','reply_markup']);
   if(p.reply_markup!==undefined)opts.replyMarkup=inputMarkup(p.reply_markup,keyboard);
   // The SDK does not retain the old markup when omitted, matching the
   // existing Bot API mutation contract. Never resend an uncertain write.
   await client.editMessage(opts);
   const verified=await read(chat,id);
   if(!verified||verified.sender?.id!==botId)throw failure();
   const actual=resultOf(verified,method!=='editMessageText'&&!!verified.raw?.media);
   const expected=opts.text??opts.media?.caption;
   if(expected!==undefined && verified.text!==(typeof expected==='string'?expected:expected.text))throw failure();
   const expectedRows=p.reply_markup?.inline_keyboard??[];
   const actualRows=actual.reply_markup?.inline_keyboard??[];
   if(JSON.stringify(expectedRows.map(row=>row.map(buttonKey)))!==JSON.stringify(actualRows.map(row=>row.map(buttonKey))))throw failure();
   if(method==='editMessageMedia'&&(!actual[p.media.type]||(p.media.has_spoiler!==undefined&&Boolean(verified.media?.hasSpoiler)!==p.media.has_spoiler)))throw failure();
   return actual;
  }catch(e){
   const code=rpcCode(e);
   if(code==='STICKER_PREVIEW_UPLOAD_INVALID')throw new Error(code);
   if(code==='MESSAGE_NOT_MODIFIED'){
    if(method==='editMessageText')throw new Error('message is not modified');
    if(method!=='deleteMessage')return {alreadyCurrent:true};
   }
   if(method==='deleteMessage'&&chat>0&&['MESSAGE_DELETE_FORBIDDEN','MESSAGE_AUTHOR_REQUIRED'].includes(code))throw new Error('DM_MESSAGE_DELETE_FORBIDDEN');
   if(method!=='deleteMessage'&&['MESSAGE_ID_INVALID','MESSAGE_EDIT_TIME_EXPIRED','MESSAGE_AUTHOR_REQUIRED','message cannot be edited'].includes(code))throw new Error('message cannot be edited');
   throw failure();
  }
 };
}
// Explicit caller-owned credential and separate session storage are required.
// This factory does not read or copy the Local Bot API server's secrets.
export async function openMtprotoMessageMutation({token,apiId,apiHash,storage,expectedUsername='createvdobot',loadSdk=()=>import('@mtcute/node'),parseHtml}){
 if(typeof token!=='string'||!/^\d+:[A-Za-z0-9_-]{30,}$/.test(token)||!Number.isSafeInteger(apiId)||apiId<=0||typeof apiHash!=='string'||! /^[a-f0-9]{32}$/i.test(apiHash)||!storage||typeof expectedUsername!=='string'||! /^[a-z][a-z0-9_]{4,31}$/i.test(expectedUsername))throw failure();
 let client;
 try{
  const sdk=await loadSdk();
  client=new sdk.TelegramClient({apiId,apiHash,storage,disableUpdates:true,logLevel:0});
  const self=await client.start({botToken:token});
  if(self?.isBot!==true||self.id!==Number(token.split(':')[0])||self.username?.toLowerCase()!==expectedUsername.toLowerCase())throw failure();
  return {mutate:createMtprotoMessageMutation({client,botId:self.id,keyboard:sdk.BotKeyboard,media:sdk.InputMedia,parseHtml:parseHtml??sdk.thtml}),close:()=>client.destroy()};
 }catch{try{await client?.destroy()}catch{}throw failure()}
}
