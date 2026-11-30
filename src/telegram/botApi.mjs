/**
 * Telegram Bot API HTTPS transport. Only explicit allowed methods are exposed.
 * Do not log request URL: it contains the Bot Token.
 */
const METHODS = new Set(['editMessageCaption', 'editMessageMedia', 'editMessageReplyMarkup', 'getMe', 'sendPaidMedia', 'sendPhoto', 'sendAnimation', 'sendVideo', 'sendMediaGroup', 'deleteMessage', 'getFile', 'getStarTransactions', 'getMyStarBalance', 'getMyName', 'getMyDescription', 'getMyShortDescription', 'getMyCommands', 'deleteMyCommands', 'getChatMenuButton', 'setChatMenuButton', 'getWebhookInfo', 'getUpdates', 'setWebhook', 'setMyName', 'setMyDescription', 'setMyShortDescription', 'setMyCommands', 'sendMessage', 'editMessageText', 'answerCallbackQuery', 'uploadStickerFile', 'getStickerSet', 'createNewStickerSet', 'addStickerToSet', 'replaceStickerInSet', 'deleteStickerFromSet', 'setStickerPositionInSet', 'setStickerEmojiList', 'setStickerSetTitle', 'deleteStickerSet', 'sendInvoice', 'createInvoiceLink', 'answerPreCheckoutQuery', 'sendSticker', 'getChat', 'getChatMember', 'pinChatMessage']);
export function createTelegramBotApi({token, fetchImpl=globalThis.fetch, timeoutMs=8000,
 baseUrl='https://api.telegram.org', messageMutationApi=null}) {
 if(typeof token!=='string' || !/^\d+:[A-Za-z0-9_-]{30,}$/.test(token)) throw new Error('invalid Bot Token');
 if(typeof fetchImpl!=='function') throw new Error('fetch implementation required');
 if(!['https://api.telegram.org','http://telegram-bot-api:8081'].includes(baseUrl))
   throw Error('unverified Bot API endpoint');
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>30000) throw new Error('invalid API timeout');
 if(messageMutationApi!==null && typeof messageMutationApi!=='function') throw new Error('invalid message mutation transport');
 const mutationMethods=new Set(['deleteMessage','editMessageText','editMessageCaption','editMessageMedia','editMessageReplyMarkup']);
 return async function telegramBotApi(method, params={}) {
  if(!METHODS.has(method)) throw new Error('Telegram method not allowed');
  if(!params || typeof params!=='object'||Array.isArray(params)) throw new Error('invalid Telegram parameters');
  // RichMessage and public paid-media ACKs require the existing official
  // Bot API representation. Select the transport BEFORE the request; never
  // fall back to a second mutation after an uncertain result.
  const requiresBotApi=(method==='editMessageText'&&params.rich_message!==undefined)||
    (method==='editMessageCaption'&&Number.isSafeInteger(params.chat_id)&&params.chat_id<0);
  if(messageMutationApi && mutationMethods.has(method)&&!requiresBotApi) return messageMutationApi(method,params);
  // Telegram sticker-file upload is multipart, while all existing methods
  // remain JSON. Keep one authenticated/sanitized transport for both.
  let body,headers;
  if(params.sticker_preview_bytes!==undefined){
    const bytes=params.sticker_preview_bytes;
    const type=method==='sendPhoto'?'photo':method==='sendAnimation'?'animation':
      method==='editMessageMedia'?params.media?.type:null;
    const target=method==='editMessageMedia'?params.media?.media:params[type];
    if(!['photo','animation'].includes(type)||target!=='attach://sticker_preview'||
       !(bytes instanceof Uint8Array)||bytes.byteLength<1||bytes.byteLength>1_500_000)
      throw Error('STICKER_PREVIEW_UPLOAD_INVALID');
    const form=new FormData();
    for(const [key,value] of Object.entries(params)){
      if(key==='sticker_preview_bytes')continue;
      form.set(key,typeof value==='object'?JSON.stringify(value):String(value));
    }
    form.set('sticker_preview',new Blob([bytes],{type:type==='photo'?'image/png':'image/gif'}),
      type==='photo'?'preview.png':'preview.gif');
    body=form;headers=undefined;
  } else if((method==='sendPaidMedia'||method==='sendPhoto')&&params.sticker_cover_bytes!==undefined){
    const cover=params.sticker_cover_bytes;
    if(!(cover instanceof Uint8Array)||cover.byteLength<1||cover.byteLength>10_000_000||
       (method==='sendPaidMedia'
         ?(!Array.isArray(params.media)||params.media.length!==1||
           params.media[0]?.type!=='photo'||
           params.media[0]?.media!=='attach://sticker_cover')
         :params.photo!=='attach://sticker_cover'))
      throw new Error('STICKER_PAID_PHOTO_UPLOAD_INVALID');
    const form=new FormData();
    for(const [key,value] of Object.entries(params)){
      if(key==='sticker_cover_bytes')continue;
      form.set(key,typeof value==='object'?JSON.stringify(value):String(value));
    }
    form.set('sticker_cover',new Blob([cover],{type:'image/jpeg'}),'sticker-cover.jpg');
    body=form;headers=undefined;
  } else if(method==='uploadStickerFile'){
    const bytes=params.sticker;
    const fmt=params.sticker_format;
    if(!Number.isSafeInteger(params.user_id)||params.user_id<=0||
       !(bytes instanceof Uint8Array)||bytes.byteLength===0||
       !['static','video'].includes(fmt)||
       bytes.byteLength>(fmt==='video'?256*1024:512*1024))
      throw new Error('invalid Telegram sticker upload');
    const form=new FormData();
    form.set('user_id',String(params.user_id));
    form.set('sticker_format',fmt);
    form.set('sticker',new Blob([bytes],{type:fmt==='video'?'video/webm':'image/png'}),
      fmt==='video'?'sticker.webm':'sticker.png');
    body=form;
    headers=undefined; // fetch provides the multipart boundary
  } else {
    body=JSON.stringify(params);
    headers={'content-type':'application/json'};
  }
  const response=await fetchImpl(baseUrl+'/bot'+token+'/'+method,{
   method:'POST',...(headers?{headers}:{}),
   body,signal:AbortSignal.timeout(
     baseUrl==='http://telegram-bot-api:8081' && method==='sendVideo' &&
     typeof params.video==='string' &&
     params.video.startsWith('file:///var/lib/telegram-bot-api/')
       ?900000:timeoutMs),redirect:'error'
  });
  if(!response)throw new Error('Telegram API request failed');
  // Definitively rejected edit-screen requests may safely use the shared
  // replacement path. Network/5xx ambiguity remains unknown; never expose
  // Telegram descriptions containing user-supplied data.
  // Telegram can confirm that the existing paid-media caption/keyboard
  // already matches the requested appearance. Treat only that exact reply
  // as an idempotent success; do not mark a paid Topic post as UNKNOWN.
  if(response.status===400&&method==='editMessageReplyMarkup'){
    let reply;
    try{reply=await response.json();}catch{throw new Error('Telegram API request failed');}
    const description=typeof reply?.description==='string'?reply.description.toLowerCase():'';
    if(/^bad request: message is not modified$/.test(description))
      return {alreadyCurrent:true};
    throw new Error('Telegram API request failed');
  }
  if(response.status===400&&method==='editMessageCaption'){
    // A confirmed Telegram 400 is a definitive caption rejection, unlike
    // transport timeout/5xx. It is safe to present the editor as text.
    let reply;
    try{reply=await response.json();}catch{throw Error('Telegram API request failed');}
    const description=typeof reply?.description==='string'?reply.description.toLowerCase():'';
    if(/^bad request: message is not modified$/.test(description))
      return {alreadyCurrent:true};
    // Positive owner DM is a reversible editor presentation failure.
    // Public sales/sticker caption edits retain their distinct safety contract.
    if(Number.isSafeInteger(params.chat_id)&&params.chat_id>0)
      throw Error('message cannot be edited');
    throw Error('Telegram API request failed');
  }
  if(response.status===400&&method==='editMessageMedia'&&params.sticker_preview_bytes!==undefined){
    let reply;
    try{reply=await response.json();}catch{throw Error('Telegram API request failed');}
    const description=typeof reply?.description==='string'?reply.description.toLowerCase():'';
    if(/^bad request: message is not modified$/.test(description))return {alreadyCurrent:true};
    if(/^bad request: (message to edit not found|message to be edited not found|message can.t be edited|message cannot be edited|message_id_invalid)$/.test(description)||
       (Number.isSafeInteger(params.chat_id)&&params.chat_id>0&&/^bad request: (there is no media in the message to edit|message is not a media message|message content type cannot be edited)$/.test(description)))
      throw Error('message cannot be edited');
    throw Error('Telegram API request failed');
  }
  if(response.status===400&&method==='editMessageText'){
    let reply;
    try{reply=await response.json();}catch{throw new Error('Telegram API request failed');}
    const description=typeof reply?.description==='string'?reply.description.toLowerCase():'';
    if(/^bad request: message is not modified$/.test(description))
      throw new Error('message is not modified');
    if(/^bad request: (message to edit not found|message to be edited not found|message can.t be edited|message cannot be edited|message_id_invalid|there is no text in the message to edit|message is not a text message)$/.test(description))
      throw new Error('message cannot be edited');
    // HTTP 400 definitively rejected this edit. The shared DM transport may
    // replace the screen with sendMessage, but a timeout/5xx still must not
    // cause a duplicate. Never expose Telegram's untrusted description.
    throw new Error('message cannot be edited');
  }
  // An explicit HTTP 400 for a set mutation is a confirmed rejection,
  // unlike a network timeout or an unreadable success response. Keep Telegram
  // descriptions (which can contain private user data) out of logs and UI.
  if(response.status===400&&
     (method==='createNewStickerSet'||method==='addStickerToSet')){
    const error=new Error('STICKER_TELEGRAM_REGISTRATION_REJECTED');
    error.definitiveTelegramRejection=true;
    throw error;
  }
  if(response.status===400&&method==='deleteMessage'&&Number.isSafeInteger(params.chat_id)&&params.chat_id>0){
    let reply;try{reply=await response.json();}catch{throw Error('Telegram API request failed');}
    const description=String(reply?.description??'').toLowerCase();
    if(/^bad request: message to delete not found$/.test(description))throw Error('DM_MESSAGE_ALREADY_ABSENT');
    if(/^bad request: message can.t be deleted(?: for everyone)?$/.test(description))throw Error('DM_MESSAGE_DELETE_FORBIDDEN');
    throw Error('Telegram API request failed');
  }
  if(response.status===400&&method==='getStickerSet'){
    let reply;try{reply=await response.json();}catch{throw Error('Telegram API request failed');}
    const description=String(reply?.description??'').toLowerCase();
    if(/^bad request: (stickerset_invalid|sticker set not found)$/.test(description))return null;
    throw Error('Telegram API request failed');
  }
  if(response.status!==200)throw new Error('Telegram API request failed');
  const reply=await response.json();
  if(reply?.ok!==true || !reply.result) throw new Error('Telegram API rejected request');
  return reply.result;
 };
}
