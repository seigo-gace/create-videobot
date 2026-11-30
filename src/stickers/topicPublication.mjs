// STK-04. GateApp-Bot remains the only authority for live Topic routing,
// membership, release policy and pinned entry. No t.me URL suffix is an ID.
import {STICKER_MANAGEMENT_FEE_POLICY_ID} from '../sales/managementFee.mjs';
function validProduct(p){
 if(!p||typeof p.product_id!=='string'||!/^sp_[a-f0-9]{24}$/.test(p.product_id)||
    (p.price_stars!==null&&(!Number.isSafeInteger(Number(p.price_stars))||Number(p.price_stars)<1||
    Number(p.price_stars)>25000))||typeof p.title!=='string'||!p.title)
   throw Error('STICKER_TOPIC_PRODUCT_INVALID');
}
function stickerPaidCaption({product,description=''}={}){
 validProduct(product);
 if(Number(product.management_fee_bps)!==3000||
    product.fee_policy_id!==STICKER_MANAGEMENT_FEE_POLICY_ID||
    !product.fee_terms_accepted_at)throw Error('STICKER_PAID_PHOTO_FEE_NOT_VERIFIED');
 if(typeof description!=='string'||description.length>400||/[\0]/.test(description))
   throw Error('STICKER_TOPIC_DESCRIPTION_INVALID');
 // Telegram owns the native Stars/paywall UI. The topic shows only the
 // seller's title (and seller-authored caption, if explicitly provided).
 // Terms and fee disclosure remain in the private seller editor, not here.
 const message='🎨 '+product.title+(description?'\n'+description:'');
 if(message.length>1024)throw Error('STICKER_PAID_PHOTO_CAPTION_LIMIT');
 return message;
}
function catalogText({product,description=''}={}){
 validProduct(product);
 if(Number(product.management_fee_bps)!==3000||
    product.fee_policy_id!==STICKER_MANAGEMENT_FEE_POLICY_ID||
    !product.fee_terms_accepted_at)throw Error('STICKER_CATALOG_FEE_NOT_VERIFIED');
 if(typeof description!=='string'||description.length>400)throw Error('STICKER_CATALOG_DESCRIPTION_INVALID');
 const items=typeof product.items==='string'?JSON.parse(product.items):product.items;
 if(!Array.isArray(items)||items.length<1||items.length>200)throw Error('STICKER_CATALOG_ITEMS_INVALID');
 return '🎨 '+product.title+'\n'+(product.price_stars===null?'無料':'⭐ '+Number(product.price_stars)+' Stars')+' · '+items.length+'個'+
   (description?'\n'+description:'');
}
function previewCaption(product,index,description=''){
 validProduct(product);
 const items=typeof product.items==='string'?JSON.parse(product.items):product.items;
 if(!Array.isArray(items)||items.length<1||items.length>200||!Number.isSafeInteger(index)||index<0||index>=items.length)throw Error('STICKER_TOPIC_PREVIEW_INDEX');
 return '🎨 '+product.title+'\nプレビュー：'+(index+1)+' / '+items.length+'\n販売価格：'+(product.price_stars===null?'無料':Number(product.price_stars)+' ⭐')+(description?'\n'+description:'');
}
function previewKeyboard(product,index,url){
 const n=typeof product.items==='string'?JSON.parse(product.items).length:product.items.length;
 const free=product.price_stars===null;
 if(free?!/^https:\/\/t\.me\/(?:addstickers|addemoji)\/[A-Za-z0-9_]{1,64}$/.test(url):!/^https:\/\/t\.me\/\$[A-Za-z0-9_-]+$/.test(url))throw Error('STICKER_PUBLIC_INVOICE_INVALID');
 const nav=(text,i)=>({text,callback_data:'stkpage:'+product.product_id+':'+i});
 return {inline_keyboard:[[nav('⬅️',(index+n-1)%n),{text:free?'追加する':'⭐ 購入',url},nav('➡️',(index+1)%n)]]};
}
function catalogKeyboard(product,username){
 validProduct(product);
 // Do not expose the native addstickers/addemoji URL before purchase.
 // The buyer opens the same bot's protected preview instead.
 return {inline_keyboard:[
   [{text:'🎨 パックの中身を見る',url:'https://t.me/'+username+'?start=buy_'+product.product_id}]
 ]};
}
function topicGuard(topic){
 if(!topic||topic.board!=='video_chat'||topic.purpose!=='sticker'||
    topic.enabled!==true||topic.verified!==true||
    !Number.isSafeInteger(topic.chatId)||topic.chatId>=0||
    !Number.isSafeInteger(topic.threadId)||topic.threadId<=0||
    topic.groupTitle!=='ビデオChatの掲示板'||
    topic.title!=='ステッカーの公開と販売')
   throw Error('STICKER_TOPIC_NOT_VERIFIED');
 return topic;
}
const botName=s=>{if(typeof s!=='string'||!/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(s))
 throw Error('STICKER_TOPIC_BOT_INVALID');return s;};
export function publicStickerText({product,description=''}={}){
 validProduct(product);
 if(typeof description!=='string'||description.length>400||/[\0]/.test(description))
   throw Error('STICKER_TOPIC_DESCRIPTION_INVALID');
 if(product.price_stars===null)return '🎨 '+product.title+'\n無料'+(description?'\n\n'+description:'');
 return '🎨 '+product.title+'\n⭐ '+Number(product.price_stars)+' Stars\n'+
   '公開パックは購入者限定にできません。購入前に条件を確認してください。'+
   (description?'\n\n'+description:'');
}
export function topicMessageLink(chatId,messageId){
 if(!Number.isSafeInteger(chatId)||chatId>=0||
    !Number.isSafeInteger(messageId)||messageId<=0||
    !String(Math.abs(chatId)).startsWith('100'))
   throw Error('STICKER_TOPIC_LINK_INVALID');
 return 'https://t.me/c/'+String(Math.abs(chatId)).slice(3)+'/'+messageId;
}
export function createStickerTopicPublisher({telegramApi,getVerifiedStickerTopic,
  verifyMembership,verifyRelease,verifyReview,receiptStore,salesStore,createPaidCover,catalogMode=false,previewMedia=null}={}){
 if(typeof telegramApi!=='function'||typeof getVerifiedStickerTopic!=='function'||
    typeof verifyMembership!=='function'||typeof verifyRelease!=='function'||
    typeof verifyReview!=='function'||typeof createPaidCover!=='function'||typeof receiptStore?.claim!=='function'||
    typeof receiptStore?.getOwned!=='function'||typeof salesStore?.getPublished!=='function')
   throw Error('STICKER_TOPIC_TRUSTED_OWNER_MISSING');
 const native=catalogMode&&typeof previewMedia==='function';
 const getItems=p=>typeof p.items==='string'?JSON.parse(p.items):p.items;
 const invoiceFor=async product=>{
   if(product.price_stars===null){
    if(!/^[A-Za-z][A-Za-z0-9_]{1,63}$/.test(product.pack_name)||!['regular','custom_emoji'].includes(product.kind))throw Error('FREE_PACK_LINK_INVALID');
    return 'https://t.me/'+(product.kind==='custom_emoji'?'addemoji/':'addstickers/')+product.pack_name;
   }
   const receipt=await receiptStore.getPublic(product.product_id);
   if(!receipt||!['sending','sent','needs_reconcile'].includes(receipt.status))throw Error('STICKER_PUBLIC_RECEIPT_REQUIRED');
   if(receipt.public_invoice_url)return receipt.public_invoice_url;
   if(receipt.status==='needs_reconcile')throw Error('STICKER_PUBLIC_INVOICE_RECONCILE_REQUIRED');
   const url=await telegramApi('createInvoiceLink',{title:product.title.slice(0,32),
     description:'ステッカーパック固定版の素材一式。支払いで購入条件に同意します。通常の自己都合返金なし（正当な異議申立てを除く）。',
     payload:'stkpub:'+product.product_id,currency:'XTR',prices:[{label:product.title.slice(0,32),amount:Number(product.price_stars)}]});
   return receiptStore.publicInvoice(product.product_id,url);
 };
 const mediaFor=async(product,index)=>{
   const item=getItems(product)[index];
   if(!item)throw Error('STICKER_TOPIC_PREVIEW_INDEX');
   const media=await previewMedia({productId:product.product_id,index,item});
   if(!['photo','animation'].includes(media?.type)||!(media.bytes instanceof Uint8Array)||!media.bytes.length)throw Error('STICKER_TOPIC_PREVIEW_INVALID');
   return media;
 };
 const identity=async()=>{
   const me=await telegramApi('getMe',{});
   if(me?.is_bot!==true||!Number.isSafeInteger(me.id)||me.id<=0)
     throw Error('STICKER_TOPIC_BOT_IDENTITY_INVALID');
   return {id:me.id,username:botName(me.username)};
 };
 const assertOwnPostingAccess=async({topic,botId})=>{
   const chat=await telegramApi('getChat',{chat_id:topic.chatId});
   if(chat?.id!==topic.chatId||chat.type!=='supergroup'||chat.is_forum!==true)
     throw Error('STICKER_TOPIC_GROUP_NOT_VERIFIED');
   const member=await telegramApi('getChatMember',{chat_id:topic.chatId,user_id:botId});
   if(!['administrator','creator'].includes(member?.status))
     throw Error('STICKER_TOPIC_BOT_ADMIN_NOT_VERIFIED');
 };
 const guard=async({sellerId,productId})=>{
   const product=await salesStore.getPublished(productId);
   if(!product||String(product.seller_user_id)!==String(sellerId)||
      product.status!=='published')throw Error('STICKER_TOPIC_PRODUCT_OWNER_MISMATCH');
   validProduct(product);
   const topic=topicGuard(await getVerifiedStickerTopic({
     sellerId,productId,purpose:'sticker'}));
   if(await verifyMembership({sellerId:String(sellerId),chatId:topic.chatId})!==true)
     throw Error('STICKER_TOPIC_MEMBER_UNVERIFIED');
   if(await verifyReview({sellerId:String(sellerId),productId})!==true)
     throw Error('STICKER_TOPIC_REVIEW_UNVERIFIED');
   if(await verifyRelease({purpose:'sticker',chatId:topic.chatId,
     threadId:topic.threadId})!==true)
     throw Error('STICKER_TOPIC_RELEASE_UNVERIFIED');
   return {product,topic};
 };
 async function publish({sellerId,productId,description='',verifyPreview=false}={}){
   const {product,topic}=await guard({sellerId,productId});
   if(product.price_stars===null&&!native)throw Error('FREE_PACK_NATIVE_PREVIEW_REQUIRED');
   const bot=await identity();
   await assertOwnPostingAccess({topic,botId:bot.id});
   const legacyText=catalogMode?catalogText({product,description}):
     stickerPaidCaption({product,description});
   const text=native?previewCaption(product,0,description):legacyText;
   // Preview a real registered item without handing out the sticker file.
   const cover=native?await mediaFor(product,0):await createPaidCover(product);
   if(!native&&(!(cover instanceof Uint8Array)||cover.byteLength<1||cover.byteLength>10000000))
     throw Error('STICKER_PAID_PHOTO_COVER_INVALID');
   const claimed=await receiptStore.claim({productId,sellerId,topic,text});
   if(!claimed.claimed){
     if(claimed.status==='sent'&&Number(claimed.messageId)>0)
       return {posted:true,alreadySent:true,chatId:topic.chatId,
         messageId:Number(claimed.messageId),groupTitle:topic.groupTitle,
         topicTitle:topic.title,link:topicMessageLink(topic.chatId,Number(claimed.messageId))};
     throw Error('STICKER_TOPIC_POST_NEEDS_RECONCILE');
   }
   try{
     const sent=native?await telegramApi(cover.type==='photo'?'sendPhoto':'sendAnimation',{
         chat_id:topic.chatId,message_thread_id:topic.threadId,[cover.type]:'attach://sticker_preview',sticker_preview_bytes:cover.bytes,
         caption:text,protect_content:true,reply_markup:previewKeyboard(product,0,await invoiceFor(product))
       }):catalogMode?
       await telegramApi('sendPhoto',{
         chat_id:topic.chatId,message_thread_id:topic.threadId,
         photo:'attach://sticker_cover',sticker_cover_bytes:cover,
         caption:text,protect_content:true,
         reply_markup:catalogKeyboard(product,bot.username)
       }):await telegramApi('sendPaidMedia',{
         chat_id:topic.chatId,message_thread_id:topic.threadId,
         star_count:Number(product.price_stars),
         media:[{type:'photo',media:'attach://sticker_cover'}],
         sticker_cover_bytes:cover,
         payload:'stkmedia_'+productId,caption:text
       });
     if(!Number.isSafeInteger(sent?.message_id)||sent.message_id<=0||
        sent?.chat?.id!==topic.chatId||
        sent?.message_thread_id!==topic.threadId||
        sent?.is_topic_message!==true||
        sent?.from?.id!==bot.id||
        (!catalogMode&&(!sent?.paid_media||
          Number(sent.paid_media.star_count)!==Number(product.price_stars)||
          !Array.isArray(sent.paid_media.paid_media)||
          sent.paid_media.paid_media.length!==1||
          !['preview','photo'].includes(sent.paid_media.paid_media[0]?.type))))
       throw Error('STICKER_TOPIC_SEND_NOT_IN_VERIFIED_TOPIC');
     if(native&&verifyPreview)assertPreviewReadback(sent,cover.type,text,previewKeyboard(product,0,await invoiceFor(product)));
     await receiptStore.recorded(productId,sellerId,sent.message_id);
     return {posted:true,alreadySent:false,chatId:topic.chatId,
       messageId:sent.message_id,groupTitle:topic.groupTitle,
       topicTitle:topic.title,link:topicMessageLink(topic.chatId,sent.message_id)};
   }catch(e){
     await receiptStore.unknown(productId,sellerId).catch(()=>{});
     throw e;
   }
 }
 async function edit({sellerId,productId,description,retryKnownTarget=false}={}){
   const current=await receiptStore.getOwned(productId,sellerId);
   if((current?.status!=='sent'&&!(native&&retryKnownTarget&&current?.status==='needs_reconcile'))||!Number.isSafeInteger(Number(current.telegram_message_id)))
     throw Error('STICKER_TOPIC_NOT_EDITABLE');
   const product=await salesStore.getPublished(productId);
   if(!product||String(product.seller_user_id)!==String(sellerId))
     throw Error('STICKER_TOPIC_PRODUCT_OWNER_MISMATCH');
   await identity();
   const legacyText=catalogMode?catalogText({product,description}):stickerPaidCaption({product,description});
   const text=native?previewCaption(product,0,description):legacyText;
   const target={chat_id:Number(current.chat_id),message_id:Number(current.telegram_message_id)};
   try{
     const r=native?await renderExisting(product,current,0,description,retryKnownTarget):catalogMode?await telegramApi('editMessageCaption',{
        ...target,caption:text,
        reply_markup:catalogKeyboard(product,(await identity()).username)
       }):await telegramApi('editMessageCaption',{...target,caption:text});
     if(!r)throw Error('STICKER_TOPIC_EDIT_NOT_CONFIRMED');
     // Remove the old deep-link button on this SAME existing paid-media post.
     // Do not create a replacement post or alter Telegram's native paywall.
     if(!catalogMode){
       const clean=await telegramApi('editMessageReplyMarkup',target);
       if(!clean)throw Error('STICKER_TOPIC_BUTTON_REMOVE_NOT_CONFIRMED');
     }
     if(retryKnownTarget&&native)await receiptStore.confirmVersion({productId,sellerId,messageId:Number(current.telegram_message_id),text});
     else await receiptStore.edited(productId,sellerId,text);
     return {verified:true};
   }catch{
     await receiptStore.unknown(productId,sellerId).catch(()=>{});
     throw Error('STICKER_TOPIC_EDIT_RESULT_UNKNOWN');
   }
 }
 function assertPreviewReadback(r,type,caption,markup){
    if(r?.alreadyCurrent===true)return;
    const k=r?.reply_markup?.inline_keyboard,expected=markup.inline_keyboard[0];
    if(r?.caption!==caption||!Array.isArray(k)||k.length!==1||k[0]?.length!==3||!k[0].every((b,i)=>b.text===expected[i].text&&(i===1?b.url===expected[i].url:b.callback_data===expected[i].callback_data))||(type==='photo'?!Array.isArray(r.photo)||!r.photo.length:!r.animation))throw Error('STICKER_TOPIC_PREVIEW_READBACK_MISMATCH');
  }
  async function renderExisting(product,receipt,index,description='',verifyPreview=false){
   const media=await mediaFor(product,index),url=await invoiceFor(product),bot=await identity();
   const caption=previewCaption(product,index,description),markup=previewKeyboard(product,index,url);
   const r=await telegramApi('editMessageMedia',{chat_id:Number(receipt.chat_id),message_id:Number(receipt.telegram_message_id),
     media:{type:media.type,media:'attach://sticker_preview',caption},sticker_preview_bytes:media.bytes,reply_markup:markup});
   if(r?.alreadyCurrent!==true&&(r?.message_id!==Number(receipt.telegram_message_id)||r?.chat?.id!==Number(receipt.chat_id)||
      r?.message_thread_id!==Number(receipt.message_thread_id)||r?.from?.id!==bot.id))throw Error('STICKER_TOPIC_EDIT_NOT_CONFIRMED');
   if(verifyPreview)assertPreviewReadback(r,media.type,caption,markup);
    return r;
 }
 function descriptionOf(product,receipt){
   const old=catalogText({product}),now=previewCaption(product,0);
   const text=String(receipt.display_text??'');
   if(text===old||text===now)return '';
   if(text.startsWith(old+'\n'))return text.slice(old.length+1);
   if(text.startsWith(now+'\n'))return text.slice(now.length+1);
   return null;
 }
 async function handlePreview(update){
   const cb=update?.callback_query,match=/^stkpage:(sp_[a-f0-9]{24}):([0-9]{1,3})$/.exec(cb?.data??'');
   if(!match)return {handled:false};
   if(!native)return {handled:true,unavailable:true};
   const m=cb.message;
   if(typeof cb.id!=='string'||!Number.isSafeInteger(cb.from?.id)||cb.from.id<=0)return {handled:true,invalid:true};
   await telegramApi('answerCallbackQuery',{callback_query_id:cb.id});
   const product=await salesStore.getPublished(match[1]),receipt=await receiptStore.getPublic(match[1]);
   if(!product||product.status!=='published'||receipt?.status!=='sent'||(product.price_stars!==null&&!receipt.public_invoice_url)||
      m?.chat?.type!=='supergroup'||m.chat.id!==Number(receipt.chat_id)||m.message_id!==Number(receipt.telegram_message_id)||
      m.message_thread_id!==Number(receipt.message_thread_id)||m.from?.id!==(await identity()).id)return {handled:true,stale:true};
   const index=Number(match[2]),description=descriptionOf(product,receipt);
   if(index>=getItems(product).length||description===null)return {handled:true,stale:true};
   await renderExisting(product,receipt,index,description);
   return {handled:true,index};
 }
 async function migratePublished({chatId,threadId}={}){
   if(!native)throw Error('STICKER_TOPIC_NATIVE_PREVIEW_REQUIRED');
   const verified=topicGuard(await getVerifiedStickerTopic({purpose:'sticker'}));
   if(verified.chatId!==chatId||verified.threadId!==threadId||await verifyRelease({purpose:'sticker',chatId,threadId})!==true)
     throw Error('STICKER_TOPIC_MIGRATION_DESTINATION_INVALID');
   const bot=await identity();await assertOwnPostingAccess({topic:verified,botId:bot.id});
   const rows=await receiptStore.listPublishedPosts({chatId,threadId});
   let updated=0,skipped=0,failed=0;
   for(const row of rows){
     try{
       const product=await salesStore.getPublished(row.product_id);
       if(!product||product.status!=='published'||String(product.seller_user_id)!==String(row.seller_user_id)){skipped++;continue;}
       const description=descriptionOf(product,row);
       if(description===null){skipped++;continue;}
       await renderExisting(product,row,0,description);
       await receiptStore.edited(row.product_id,Number(row.seller_user_id),previewCaption(product,0,description));
       updated++;
     }catch{failed++;}
   }
   return {total:rows.length,updated,skipped,failed};
 }
 async function remove({sellerId,productId}={}){
   const current=await receiptStore.getOwned(productId,sellerId);
   if(current?.status!=='sent'||!Number.isSafeInteger(Number(current.telegram_message_id)))
     throw Error('STICKER_TOPIC_NOT_DELETABLE');
   // Disallow new orders BEFORE irreversible Telegram deletion.
   await salesStore.pauseProduct(productId,sellerId);
   try{
     const result=await telegramApi('deleteMessage',{
       chat_id:Number(current.chat_id),message_id:Number(current.telegram_message_id)});
     if(result!==true)throw Error('STICKER_TOPIC_DELETE_NOT_CONFIRMED');
     await receiptStore.deleted(productId,sellerId);
     return {verified:true,ordersPreserved:true};
   }catch{
     await receiptStore.unknown(productId,sellerId).catch(()=>{});
     throw Error('STICKER_TOPIC_DELETE_RESULT_UNKNOWN');
   }
 }
 async function replaceVersion({sellerId,oldProductId,productId,description=''}={}){
   if(!native)throw Error('STICKER_TOPIC_NATIVE_PREVIEW_REQUIRED');
   const product=await salesStore.getPublished(productId);
   if(!product||String(product.seller_user_id)!==String(sellerId))throw Error('STICKER_TOPIC_PRODUCT_OWNER_MISMATCH');
   const topic=topicGuard(await getVerifiedStickerTopic({sellerId,productId,purpose:'sticker'}));
   if(await verifyMembership({sellerId:String(sellerId),chatId:topic.chatId})!==true||
      await verifyRelease({purpose:'sticker',chatId:topic.chatId,threadId:topic.threadId})!==true)throw Error('STICKER_TOPIC_VERSION_AUTHORITY_MISSING');
   const bot=await identity();await assertOwnPostingAccess({topic,botId:bot.id});
   const text=previewCaption(product,0,description);
   await mediaFor(product,0);
   const receipt=await receiptStore.rebindVersion({sellerId,oldProductId,productId,topic,text});
   if(await verifyReview({sellerId:String(sellerId),productId})!==true)throw Error('STICKER_TOPIC_REVIEW_UNVERIFIED');
   await renderExisting(product,receipt,0,description,true);
   await receiptStore.confirmVersion({productId,sellerId,messageId:Number(receipt.telegram_message_id),text});
   return {verified:true,messageId:Number(receipt.telegram_message_id)};
 }
 return Object.freeze({publish,edit,remove,handlePreview,migratePublished,replaceVersion,getReceipt:({sellerId,productId})=>receiptStore.getOwned(productId,sellerId)});
}
