import {createPostgresListingStore} from './pgListings.mjs';
import {videoOfferLink} from '../telegram/videoInvoiceSales.mjs';

const pos=n=>Number.isSafeInteger(n)&&n>0;
const idOk=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,40}$/.test(s);
const fileOk=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{3,256}$/.test(s);
const fail=()=>{throw Error('PUBLISHED_VIDEO_EDIT_UNVERIFIED');};
function caption(d){return d.title+(d.description?'\n'+d.description:'');}
function richCaption(d){return 'タイトル：'+d.title+(d.description?'\n説明：'+d.description:'');}
function plain(t){
 if(typeof t==='string')return t;
 if(Array.isArray(t))return t.map(plain).join('');
 if(t&&typeof t==='object'&&t.text!==undefined)return plain(t.text);
 if(t?.type==='concat'&&Array.isArray(t.texts))return t.texts.map(plain).join('');
 return null;
}
export function buildPublishedMetadataEdit({listing,draft,receipt,topic,bot}){
 const id=listing?.id,rev=Number(receipt?.revision),mid=Number(receipt?.paid_message_id);
 if(!idOk(id)||!pos(rev)||receipt?.delivery_key!==id+':'+rev||receipt.status!=='sent'||
    !pos(mid)||!Array.isArray(receipt.free_message_ids)||
    receipt.free_message_ids.some(x=>!pos(Number(x)))||
    new Set(receipt.free_message_ids.map(Number)).size!==receipt.free_message_ids.length||
    !topic||topic.purpose!=='video_sale'||topic.board!=='video_chat'||topic.verified!==true||topic.enabled!==true||
    !Number.isSafeInteger(topic.chatId)||topic.chatId>=0||!pos(topic.threadId)||
    Number(receipt.topic_id)!==Number(topic.id)||!pos(bot?.id)||bot?.is_bot!==true||
    String(bot.username).toLowerCase()!=='createvdobot')fail();
 const free=receipt.free_message_ids.map(Number),price=listing.priceStars;
 if(price!==null&&(!pos(price)||price>25000))fail();
 if((receipt.sale_mode==='free')!==(price===null))fail();
 const common={chat_id:topic.chatId,message_id:mid};
 if(receipt.sale_mode==='free'&&price===null&&[2,3].includes(free.length)&&!free.includes(mid)){
  const text=caption(draft);
  return {method:'editMessageCaption',params:{...common,caption:text},check:r=>r?.caption===text&&!!r.video&&!r.paid_media};
 }
 if(receipt.sale_mode==='invoice'&&free.length===1&&free[0]===mid){
  // Current three-block RichMessage contract observed from the live publisher.
  // A legacy one-thumbnail collage is not silently converted to this layout.
  const refs=[listing.thumbnail?.fileId,listing.thumbnail?.secondFileId,listing.sample?.fileId];
  if(refs.some(x=>!fileOk(x))||new Set(refs).size!==3||!fileOk(listing.paidVideo?.fileId)||
     refs.includes(listing.paidVideo.fileId)||!Number.isFinite(listing.sample?.durationSeconds)||
     listing.sample.durationSeconds<=0||listing.sample.durationSeconds>60.1)fail();
  const text=richCaption(draft);
  const keyboard={inline_keyboard:[[{text:'⭐ '+price+'で購入',url:videoOfferLink(bot.username,id,rev)}]]};
  const blocks=[{type:'photo',photo:{type:'photo',media:refs[0],has_spoiler:true}},
    {type:'photo',photo:{type:'photo',media:refs[1],has_spoiler:true}},
    {type:'video',video:{type:'video',media:refs[2],has_spoiler:true,supports_streaming:true}}];
  return {method:'editMessageText',params:{...common,rich_message:{blocks:[{type:'collage',blocks,caption:{text}}]},reply_markup:keyboard},
   check(r){const root=r?.rich_message?.blocks,cl=root?.[0],k=r?.reply_markup?.inline_keyboard;
    return root?.length===1&&cl?.type==='collage'&&cl.blocks?.length===3&&
      cl.blocks.every((b,i)=>b.type===blocks[i].type&&b.has_spoiler===true)&&
      plain(cl.caption?.text)===text&&k?.length===1&&k[0]?.length===1&&
      k[0][0].text===keyboard.inline_keyboard[0][0].text&&k[0][0].url===keyboard.inline_keyboard[0][0].url;
   }};
 }
 if(receipt.sale_mode==='paid_media'&&[2,3].includes(free.length)&&!free.includes(mid)){
  const text=caption(draft);
  return {method:'editMessageCaption',params:{...common,caption:text},
    check:r=>r?.caption===text&&r?.paid_media?.star_count===price&&r.paid_media.paid_media?.length===1};
 }
 // Unknown legacy formats must not be redrawn or silently saved only in DB.
 fail();
}
export function createPublishedVideoMetadataStore({pool,telegramApi,getVerifiedVideoTopic}){
 const store=createPostgresListingStore(pool);
 return {...store,async updatePublishedMetadata(owner,id,expectedRevision,draft){
  if(!pos(owner)||!idOk(id)||!pos(expectedRevision)||!draft?.publishedEdit||
     typeof draft.title!=='string'||!draft.title.trim()||draft.title.length>128||/[\r\n]/.test(draft.title)||
     typeof draft.description!=='string'||draft.description.length>800||
     !Array.isArray(draft.dirtyFields)||draft.dirtyFields.some(x=>!['title','description','price','priceStars','priceMode'].includes(x)))fail();
  if(typeof pool.connect!=='function'||typeof telegramApi!=='function'||typeof getVerifiedVideoTopic!=='function')fail();
  const c=await pool.connect();
  try{
   await c.query('BEGIN');
   // Hold the existing listing row lock across a bounded, idempotent edit.
   // No new listing, send, purchase or deletion. The delivery key is immutable.
   const lock=await c.query("SELECT 1 FROM videobot_listings WHERE seller_user_id=$1 AND listing_id=$2 AND revision=$3 AND status IN ('published','paused') FOR UPDATE",[owner,id,expectedRevision]);
   if(lock.rowCount!==1)fail();
   const local=createPostgresListingStore(c),listing=await local.getOwned(owner,id);
   if(!listing||listing.revision!==expectedRevision||listing.sellerId!==String(owner))fail();
   const priceChanged=draft.dirtyFields.some(x=>['price','priceStars','priceMode'].includes(x));
   const price=priceChanged?draft.priceStars:listing.priceStars;
   const priceMode=priceChanged?draft.priceMode:listing.priceMode;
   if((price!==null&&(!pos(price)||price>25000))||!['preset','custom'].includes(priceMode)||(price===null)!==(listing.priceStars===null))fail();
   const next={...draft,priceStars:price,priceMode,
     dirtyFields:draft.dirtyFields.map(x=>['priceStars','priceMode'].includes(x)?'price':x)};
   // Keep all assets and the old sale identity. Validate the existing DB adapter
   // within the transaction before any Telegram side effect, commit only on ACK.
   let plan=null,topic=null,bot=null;
   if(listing.status==='published'){
    const q=await c.query("SELECT delivery_key,revision,topic_id,status,sale_mode,free_message_ids,paid_message_id FROM videobot_post_receipts WHERE listing_id=$1 AND status IN ('sent','sending','needs_reconcile') FOR UPDATE",[id]);
    if(q.rowCount!==1||q.rows[0]?.status!=='sent')fail();
    if(priceChanged&&q.rows[0].sale_mode!=='invoice'&&price!==listing.priceStars)fail();
    topic=await getVerifiedVideoTopic({purpose:'video_sale',sellerId:String(owner),listingId:id});
    bot=await telegramApi('getMe',{});
    plan=buildPublishedMetadataEdit({listing:{...listing,priceStars:price},draft:next,receipt:q.rows[0],topic,bot});
   }else if(listing.status!=='paused')fail();
   const saved=await local.updatePublishedMetadata(owner,id,expectedRevision,next);
   if(saved.title!==next.title||saved.description!==next.description||saved.priceStars!==price)fail();
   if(plan){
    let ack;
    try{ack=await telegramApi(plan.method,plan.params);}
    catch(e){if(e?.message!=='message is not modified')throw e;ack={alreadyCurrent:true};}
    // Exact official not-modified response is idempotent confirmation of the
    // same request, useful if Telegram applied a previous timed-out update.
    if(ack?.alreadyCurrent!==true&&
      (ack?.message_id!==plan.params.message_id||ack?.chat?.id!==topic.chatId||
       (ack?.message_thread_id!=null&&ack.message_thread_id!==topic.threadId)||
       ack?.from?.id!==bot.id||!plan.check(ack)))fail();
   }
   await c.query('COMMIT');return saved;
  }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}
  finally{c.release();}
 }};
}
