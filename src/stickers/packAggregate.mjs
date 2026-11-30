import {randomBytes} from 'node:crypto';
import {createStickerSetShortName} from './packRegistration.mjs';

const itemsOf=p=>typeof p?.items==='string'?JSON.parse(p.items):p?.items;
const setItems=set=>set.stickers.map(s=>({file_id:s.file_id,file_unique_id:s.file_unique_id,emoji:s.emoji??'🙂',format:s.is_video?'video':'static',existing:true}));
const signature=rows=>JSON.stringify(rows.map(x=>[x.file_unique_id,x.emoji,x.format]));
const refusal=userMessage=>Object.assign(Error('PACK_AGGREGATE_PREFLIGHT_REFUSED'),{beforeMutation:true,userMessage});
const nonempty=x=>typeof x==='string'&&x.length>0;
const desc=(p,receipt)=>{
 if(!p)return '';
 const n=itemsOf(p)?.length??0;
 const first='🎨 '+p.title+'\nプレビュー：1 / '+n+'\n販売価格：'+(p.price_stars==null?'無料':Number(p.price_stars)+' ⭐');
 const legacy='🎨 '+p.title+'\n⭐ '+Number(p.price_stars)+' Stars · '+n+'個';
 const text=String(receipt??'');
 for(const prefix of [first,legacy]){if(text===prefix)return '';if(text.startsWith(prefix+'\n'))return text.slice(prefix.length+1);}
 return null;
};
const saleSql="SELECT p.*,t.status AS post_status,t.display_text,t.telegram_message_id FROM videobot_sticker_products p LEFT JOIN videobot_sticker_topic_posts t ON t.product_id=p.product_id WHERE p.pack_name=$1 AND p.seller_user_id=$2 ORDER BY CASE WHEN t.status IN ('sent','sending','needs_reconcile') THEN 0 WHEN p.status='published' THEN 1 ELSE 2 END,p.version DESC";
export function createStickerPackCatalog({pool,inventory,api}){
 return {
  async list(owner,kind,page){
   if(!Number.isSafeInteger(page)||page<0||!['regular','custom_emoji'].includes(kind))throw Error('PACK_LIST_INPUT_INVALID');
   const r=await pool.query("SELECT p.pack_name,p.title,(SELECT count(*)::int FROM videobot_sticker_items i WHERE i.pack_name=p.pack_name) AS count,s.price_stars,s.sale_status,s.post_status FROM videobot_sticker_packs p LEFT JOIN LATERAL (SELECT q.price_stars,q.status AS sale_status,t.status AS post_status FROM videobot_sticker_products q LEFT JOIN videobot_sticker_topic_posts t ON t.product_id=q.product_id WHERE q.pack_name=p.pack_name AND q.seller_user_id=p.owner_user_id ORDER BY CASE WHEN t.status IN ('sent','sending','needs_reconcile') THEN 0 ELSE 1 END,q.version DESC LIMIT 1) s ON true WHERE p.owner_user_id=$1 AND p.kind=$2 AND p.status='active' ORDER BY p.created_at DESC,p.pack_name LIMIT 11 OFFSET $3",[owner,kind,page*10]);
   const rows=[];
   for(const x of r.rows){
    let count=null,title=x.title;
    try{
     const set=await api('getStickerSet',{name:x.pack_name});
     if(set?.name===x.pack_name&&set.sticker_type===kind&&Array.isArray(set.stickers)){
      await inventory.syncOwnedPackSnapshot({ownerId:owner,packName:x.pack_name,set});
      count=set.stickers.length;title=set.title;
     }
    }catch{/* Never display a stale DB count as confirmed Telegram inventory. */}
    rows.push({packName:x.pack_name,title,count,price:x.price_stars==null?null:Number(x.price_stars),saleStatus:x.post_status==='sent'&&x.sale_status==='published'?'published':['sending','needs_reconcile'].includes(x.post_status)?'unknown':x.sale_status==='paused'?'paused':'unposted'});
   }
   return rows;
  },
  async open(owner,packName,kind){
   const own=await inventory.getOwnedPack(owner,packName);if(!own||own.kind!==kind)return null;
   const set=await api('getStickerSet',{name:packName});
   if(set?.name!==packName||set.sticker_type!==kind||!Array.isArray(set.stickers))return null;
   await inventory.syncOwnedPackSnapshot({ownerId:owner,packName,set});
   const q=await pool.query(saleSql,[packName,owner]);
   const posts=q.rows.filter(x=>['sent','sending','needs_reconcile'].includes(x.post_status));
   // Never pick an arbitrary post when legacy duplicate publication is present.
   const p=posts[0]??q.rows[0]??null;
   const rows=setItems(set),description=p?.post_status==='sent'?desc(p,p.display_text):'';
   return {kind,packName,title:set.title,description:description??'',price:p?.price_stars==null?null:Number(p.price_stars),
    productId:p?.product_id??null,postStatus:p?.post_status??null,saleStatus:p?.post_status==='sent'&&p.status==='published'?'published':p?.status==='paused'?'paused':'unposted',
    saleConflict:description===null||posts.length>1||q.rows.filter(x=>x.status==='published').length>1||['sending','needs_reconcile'].includes(p?.post_status),
    accepted:!!p?.seller_terms_accepted_at,termsVersion:p?.seller_terms_version??null,termsUrl:p?.seller_terms_url??null,termsAcceptedAt:p?.seller_terms_accepted_at??null,baseTitle:set.title,baseItems:rows,items:rows.map(x=>({...x}))};
  }
 };
}

/** No destruction of historical entitlements. Fence approvals before removing
 * a registered asset. All old product/order/receipt records remain immutable.
 * Existing file-id-only delivery is NOT independent durable retention.
 */
async function fenceDestructive(pool,owner,packName,{deletePack=false}={}){
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query("SET LOCAL lock_timeout='3s'");
  await c.query("SET LOCAL statement_timeout='10s'");
  await c.query('LOCK TABLE videobot_sticker_orders,videobot_sticker_paid_photo_sales,videobot_sticker_products IN SHARE ROW EXCLUSIVE MODE');
  const q=await c.query("SELECT 1 FROM videobot_sticker_packs WHERE pack_name=$1 AND owner_user_id=$2 AND status='active' FOR UPDATE",[packName,owner]);
  if(q.rowCount!==1)throw refusal('パックの所有者を確認できません。');
  const r=await c.query("SELECT EXISTS(SELECT 1 FROM videobot_sticker_orders o JOIN videobot_sticker_products p ON p.product_id=o.product_id WHERE p.pack_name=$1 AND p.seller_user_id=$2 AND (o.invoice_state IN ('paid','sending','sent','unknown') OR o.checkout_query_id IS NOT NULL)) OR EXISTS(SELECT 1 FROM videobot_sticker_paid_photo_sales o JOIN videobot_sticker_products p ON p.product_id=o.product_id WHERE p.pack_name=$1 AND p.seller_user_id=$2) AS risk",[packName,owner]);
  const risk=r.rows[0].risk===true;
  if(risk&&!deletePack)throw refusal('購入済み・決済確認中の素材を保持するため、現時点では素材を削除・差し替えできません。追加・並び替え・説明・価格の変更は可能です。');
  await c.query("UPDATE videobot_sticker_products SET status='paused' WHERE pack_name=$1 AND seller_user_id=$2 AND status='published'",[packName,owner]);
  await c.query('COMMIT');return {risk};
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}

export function createStickerPackAggregate({pool,api,inventory,salesStore,topicPublisher,publishSticker,reconcileSticker,releasePendingSticker,editPack,gateOwner,canSetStars=async()=>true}){
 return async function apply({owner,pending,checkpoint}){
  let p=structuredClone(pending);
  if(p.mode!=='delete'&&p.draft?.price!=null&&!(await canSetStars(owner)))
   throw refusal('Stars価格設定は一時停止中です。既存の取引は保持します。');
  const save=async patch=>{p={...p,...patch};await checkpoint(structuredClone(p));};
  const d=()=>p.draft;
  const readSet=async name=>{
   const s=await api('getStickerSet',{name});
   if(s?.name!==name||s.sticker_type!==d().kind||!Array.isArray(s.stickers))throw Error('PACK_AGGREGATE_SET_NOT_VERIFIED');
   return s;
  };
  if(!p.plan){
   try{
   const draft=d();
   if(!topicPublisher)throw refusal('投稿先を確認できません。');
   if(draft.saleConflict)throw refusal('既存投稿の状態を確定できません。重複投稿防止のため処理を開始していません。');
   if(!['create','change','delete'].includes(p.mode)||!['regular','custom_emoji'].includes(draft.kind))throw refusal('パックの種類を確認できません。');
   if(p.mode!=='delete'&&(!draft.accepted||!draft.termsVersion||!draft.termsUrl||!draft.termsAcceptedAt||!draft.title||(draft.price!=null&&(!Number.isSafeInteger(draft.price)||draft.price<1||draft.price>25000))||!draft.items.length||draft.items.length>(draft.kind==='regular'?120:200)))throw refusal('登録内容を確認してください。');
   const topic=await gateOwner.getVerifiedStickerTopic({sellerId:owner,purpose:'sticker'});
   if(!topic||await gateOwner.verifyMembership({sellerId:String(owner),chatId:topic.chatId})!==true||
      await gateOwner.verifyRelease({purpose:'sticker',chatId:topic.chatId,threadId:topic.threadId})!==true)throw refusal('投稿先または参加権限を確認できません。');
   let name=draft.packName;
   if(name){
    const own=await inventory.getOwnedPack(owner,name);
    if(!own||own.kind!==draft.kind)throw refusal('パックの所有者を確認できません。');
    const s=await readSet(name);
    if(s.title!==draft.baseTitle||signature(setItems(s))!==signature(draft.baseItems))throw refusal('パックが別の操作で変更されています。一覧から開き直してください。');
   }else{
    const me=await api('getMe',{});
    if(me?.is_bot!==true||!draft.items[0]?.nonce)throw refusal('パックの作成先を確認できません。');
    name=createStickerSetShortName({owner,botUsername:me.username,nonce:draft.items[0].nonce});
   }
   const productId='sp_'+randomBytes(12).toString('hex');
   const steps=[];
   if(p.mode==='delete'){
    steps.push({type:'fence',deletePack:true},{type:'delete_post'},{type:'delete_pack'});
   }else{
    const removed=(draft.baseItems??[]).filter(x=>!draft.items.some(y=>y.existing&&y.file_unique_id===x.file_unique_id));
    if(removed.length)steps.push({type:'fence'});
    // Avoid exceeding Telegram's pack limit while replacing an entire pack.
    const leave=removed.length===(draft.baseItems??[]).length&&removed.length>0?removed.at(-1):null;
    for(const x of removed)if(x!==leave)steps.push({type:'edit',action:'delete_item',unique:x.file_unique_id});
    for(const [index,x] of draft.items.entries())if(!x.existing)steps.push({type:'add',index});
    if(leave)steps.push({type:'edit',action:'delete_item',unique:leave.file_unique_id});
    steps.push({type:'edit',action:'title'});
    for(const [index] of draft.items.entries())steps.push({type:'edit',action:'emoji',index},{type:'edit',action:'move_item',index});
    steps.push({type:'publish'});
   }
   await save({plan:steps,name,productId,step:0,work:null});
   }catch(error){if(!p.plan&&!error?.beforeMutation)throw refusal('Telegramまたは投稿先の状態を確認できません。編集内容を保持しています。');throw error;}
  }
  const finish=async patch=>save({step:p.step+1,work:null,...patch});
  while(p.step<p.plan.length){
   const step=p.plan[p.step],draft=d();
   const resumed=!!p.work;
   if(step.type==='fence'){
    // SQL transaction is repeatable. It cannot release a previously approved order.
    try{const f=await fenceDestructive(pool,owner,p.name,{deletePack:step.deletePack===true});await finish({purchaseRisk:f.risk});}
    catch(e){if(e.beforeMutation&&p.step===0){throw e;}throw e;}
    continue;
   }
   if(step.type==='add'){
    const item=draft.items[step.index];
    if(!item||!item.nonce)throw Error('PACK_AGGREGATE_ADD_INVALID');
    const existing=!!(draft.packName||p.registeredFirst);
    const args={kind:draft.kind,title:draft.title,setName:existing?p.name:null,nonce:item.nonce,fileId:item.sourceFileId,prepared:item,emoji:item.emoji};
    let verified=null;
    if(resumed){
     const receipt=await inventory.getRegistration({operationId:'s'+owner+'_'+item.nonce,ownerId:owner});
     if(receipt?.phase==='registered'){
      const s=await readSet(p.name);
      const index=s.stickers.findIndex(x=>x.file_unique_id===receipt.file_unique_id);
      if(index<0)throw Error('PACK_AGGREGATE_REGISTRATION_LOST');
      verified={verified:true,name:p.name,item:{...s.stickers[index],position:index}};
     }else if(receipt&&['submission_started','needs_reconcile'].includes(receipt.phase)){
      const result=await reconcileSticker({owner,pending:{...args,packName:p.name,fileUniqueId:receipt.file_unique_id,format:receipt.format}});
      if(result?.verified!==true||!result.item)throw Error('PACK_AGGREGATE_ADD_RECONCILE_REQUIRED');
      verified=result;
     }else if(receipt){
      const released=await releasePendingSticker({owner,pending:{...args,phase:p.work.phase??'preparing'}});
      if(!released.released)throw Error('PACK_AGGREGATE_ADD_LOCKED');
     }
    }
    if(!verified){
     await save({work:{type:'add',phase:'preparing',index:step.index}});
     verified=await publishSticker({owner,draft:args,onUploaded:async receipt=>save({work:{...p.work,phase:'uploaded',receipt}}),onBeforeMutation:async receipt=>save({work:{...p.work,phase:'submission_started',receipt}})});
    }
    if(verified?.verified!==true||verified.name!==p.name||!verified.item?.file_unique_id)throw Error('PACK_AGGREGATE_ADD_UNKNOWN');
    const rows=draft.items.map((x,i)=>i===step.index?{...x,file_id:verified.item.file_id,file_unique_id:verified.item.file_unique_id,existing:true}:x);
    if(new Set(rows.map(x=>x.file_unique_id)).size!==rows.length)throw Error('PACK_AGGREGATE_DUPLICATE');
    await finish({registeredFirst:true,draft:{...draft,items:rows}});
    continue;
   }
   if(step.type==='edit'){
    const s=await readSet(p.name);
    const item=step.index==null?null:draft.items[step.index];
    const found=s.stickers.find(x=>x.file_unique_id===(step.unique??item?.file_unique_id));
    const command={owner,packName:p.name,action:step.action,stickerUniqueId:step.unique??item?.file_unique_id,title:draft.title,position:step.index,emoji:item?.emoji};
    const observed=step.action==='title'?s.title===draft.title:step.action==='delete_item'?!found:step.action==='emoji'?found?.emoji===item?.emoji:s.stickers[step.index]?.file_unique_id===item?.file_unique_id;
    if(observed){await inventory.syncOwnedPackSnapshot({ownerId:owner,packName:p.name,set:s});await finish();continue;}
    if(resumed)throw Error('PACK_AGGREGATE_EDIT_RECONCILE_REQUIRED');
    await save({work:{type:'edit',command}});
    const r=await editPack(command);
    if(r?.verified!==true)throw Error('PACK_AGGREGATE_EDIT_UNKNOWN');
    await finish();continue;
   }
   if(step.type==='publish'){
    const set=await readSet(p.name);
    if(set.title!==draft.title||signature(setItems(set))!==signature(draft.items))throw Error('PACK_AGGREGATE_FINAL_SET_MISMATCH');
    await inventory.syncOwnedPackSnapshot({ownerId:owner,packName:p.name,set});
    await save({work:{type:'publish'}});
    const old=draft.productId;
    const previous=old?await salesStore.getPublished(old):null;
    // Description-only updates need not mint a new product or invoice.
    const same=previous&&previous.seller_terms_version===draft.termsVersion&&previous.seller_terms_url===draft.termsUrl&&previous.seller_terms_accepted_at&&(previous.price_stars==null?null:Number(previous.price_stars))===draft.price&&previous.title===draft.title&&
      itemsOf(previous)?.length===set.stickers.length&&itemsOf(previous).every((x,i)=>x.file_unique_id===set.stickers[i].file_unique_id);
    if(same&&draft.postStatus==='sent'&&previous.status==='published'){
     const r=await topicPublisher.edit({sellerId:owner,productId:old,description:draft.description??'',retryKnownTarget:true});
     if(r?.verified!==true)throw Error('PACK_AGGREGATE_POST_EDIT_UNKNOWN');
    }else{
     const revision=!!(old&&draft.postStatus==='sent');
     await salesStore.publish({sellerId:owner,packName:p.name,set,priceStars:draft.price,productId:p.productId,sellerFeeAccepted:true,initiallyPaused:revision,sellerTerms:{version:draft.termsVersion,url:draft.termsUrl,acceptedAt:draft.termsAcceptedAt}});
     if(revision){
      const r=await topicPublisher.replaceVersion({sellerId:owner,oldProductId:old,productId:p.productId,description:draft.description??''});
      if(r?.verified!==true)throw Error('PACK_AGGREGATE_POST_REVISION_UNKNOWN');
     }else{
      if(old)await salesStore.pauseProduct(old,owner);
      const r=await topicPublisher.publish({sellerId:owner,productId:p.productId,description:draft.description??'',verifyPreview:true});
      if(r?.posted!==true)throw Error('PACK_AGGREGATE_POST_UNKNOWN');
     }
    }
    await finish();continue;
   }
   if(step.type==='delete_post'){
    if(draft.productId&&draft.postStatus==='sent'){
     const receipt=await topicPublisher.getReceipt({sellerId:owner,productId:draft.productId});
     if(receipt?.status==='deleted'){await finish();continue;}
     if(resumed)throw Error('PACK_AGGREGATE_DELETE_POST_RECONCILE_REQUIRED');
     await save({work:{type:'delete_post'}});
     const r=await topicPublisher.remove({sellerId:owner,productId:draft.productId});
     if(r?.verified!==true)throw Error('PACK_AGGREGATE_DELETE_POST_UNKNOWN');
    }
    await finish();continue;
   }
   if(step.type==='delete_pack'){
    if(p.purchaseRisk){await finish({saleStopped:true});continue;}
    const owned=await inventory.getOwnedPack(owner,p.name);
    if(!owned){if(resumed&&await inventory.isArchived(owner,p.name)){await finish();continue;}throw Error('PACK_AGGREGATE_DELETE_OWNER_UNKNOWN');}
    if(!resumed){
     await save({work:{type:'delete_pack'}});
     if(await api('deleteStickerSet',{name:p.name})!==true)throw Error('PACK_AGGREGATE_DELETE_UNCONFIRMED');
    }
    // A transport failure or generic 400 is not proof of absence.
    const actual=await api('getStickerSet',{name:p.name});
    if(actual!==null)throw Error('PACK_AGGREGATE_DELETE_NOT_OBSERVED');
    await inventory.archiveOwned(owner,p.name);
    await finish();continue;
   }
   throw Error('PACK_AGGREGATE_STEP_INVALID');
  }
  return {verified:true,saleStopped:p.saleStopped===true};
 };
}
