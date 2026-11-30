import {randomBytes} from 'node:crypto';
import {stickerLandingPanel} from './stickerWizard.mjs';
import {PRICE_PRESETS,parseCreatorStarsPrice} from './creatorUi.mjs';
import {splitStarsExact,formatTenths,STICKER_MANAGEMENT_FEE_POLICY_ID} from '../sales/managementFee.mjs';
import {createStickerPaidPhotoFlow} from './stickerPaidPhotoFlow.mjs';

const button=(text,action,rev)=>({text,callback_data:action+'|r'+rev});
// External Telegram-recognized Stars top-up routes. These are outbound links only:
// no resale, mark-up, affiliate attribution or payment claim is performed by this Bot.
const STAR_TOPUP_LINKS=Object.freeze([
  [{text:'🔗 Starsを購入（Telegram）',url:'https://t.me/PremiumBot'}],
  [{text:'🔗 暗号資産で購入（Fragment）',url:'https://fragment.com/stars'}]
]);
const MONEY_TERMS='Telegramの公開パックは購入者だけに限定できず、第三者への再共有も防止できません。購入対象は現時点の素材版です。素材はBotのDMへ送ります。購入済みの再取得に追加Starsは請求しませんが、Telegramのファイル保持が失効した素材の再送は保証できません。通常の自己都合返金メニューはありません。公式の決済異議は /paysupport で受け付けます。';
function stickerFeeDisclosure(stars=null){
 const rows=['運営管理費：売上の30%／投稿者分：70%'];
 if(stars!==null){
  const s=splitStarsExact(stars);
  rows.push('価格'+stars+' Stars → 管理費'+formatTenths(s.managementFeeTenths)+' Stars／投稿者分'+formatTenths(s.creatorShareTenths)+' Stars（計算上）');
  if(!s.integralSettlementReady)rows.push('※ 1 Star未満の精算端数は未確定です。');
 }
 rows.push('※ 投稿者分の実払出は別途確認が必要です。');
 return rows.join('\n');
}
const validId=id=>typeof id==='string'&&/^sp_[a-f0-9]{24}$/.test(id);
function actor(update){
 const m=update?.callback_query?.message??update?.message;
 const from=update?.callback_query?.from??update?.message?.from;
 if(m?.chat?.type!=='private'||m.chat.id!==from?.id||!Number.isSafeInteger(from.id)||from.id<=0)
   throw Error('STICKER_SALE_OWNER_REQUIRED');
 return {userId:from.id,messageId:m.message_id};
}
export function createStickerSalesFlow({api,sessionStore,screenTransport,salesStore,packInventory,publishSnapshot,topicPublisher,giftStore,paidPhotoStore,stickerShopBaseUrl=null,previewMedia=null,dmCleanup,canSetStars=async()=>true}={}){
 if(typeof api!=='function'||typeof sessionStore?.read!=='function'||
    typeof sessionStore?.write!=='function'||typeof sessionStore?.setScreen!=='function'||
    typeof screenTransport?.show!=='function'||typeof salesStore?.reserveOrder!=='function'||
    typeof salesStore?.capturePayment!=='function'||typeof packInventory?.getOwnedPack!=='function'||
    typeof publishSnapshot!=='function'||(giftStore!==undefined&&giftStore!==null&&
    ['prepare','redeem','getReceived','listReceived','deliveryRows','claimItem','itemSent','itemUnknown','redeliver','status'].some(k=>typeof giftStore[k]!=='function'))||
    (topicPublisher!==undefined&&topicPublisher!==null&&
    (typeof topicPublisher.publish!=='function'||typeof topicPublisher.edit!=='function'||
     typeof topicPublisher.remove!=='function')))throw Error('STICKER_SALE_DEPENDENCIES_MISSING');
 const shopOrigin=()=>{
  if(!stickerShopBaseUrl)return null;
  let url;
  try{url=new URL(stickerShopBaseUrl);}catch{throw Error('STICKER_SHOP_BASE_URL_INVALID');}
  if(url.protocol!=='https:'||url.username||url.password||url.port||
     url.search||url.hash||url.pathname!=='/'||
     !/(^|\.)hentaigay\.org$/.test(url.hostname))
   throw Error('STICKER_SHOP_BASE_URL_INVALID');
  return url.origin;
 };
 const shopUrl=shopOrigin();
 const nativePreview=typeof previewMedia==='function';
 const invoiceLink=url=>typeof url==='string'&&/^https:\/\/t\.me\/\$[A-Za-z0-9_-]+$/.test(url)&&url.length<2048;
 const nativePackPreview=d=>{
   if(typeof d.packName!=='string'||!/^[A-Za-z0-9_]{1,64}$/.test(d.packName)||
      !['regular','custom_emoji'].includes(d.kind))return null;
   return 'https://t.me/'+(d.kind==='custom_emoji'?'addemoji/':'addstickers/')+d.packName;
 };
 async function show(userId,old,patch,media=null){
   const revision=(old?.revision??0)+1,session={...old,...patch,revision};
   await sessionStore.write(userId,revision-1,session);
   const d=session.stickerSale??{},b=(name,action)=>button(name,action,revision);
   let text,keyboard=[];
   switch(session.screen){
    case 'sticker_sale_price':
      text='⭐ '+d.title+'\n販売価格を選択してください。\n'+stickerFeeDisclosure();
      keyboard=[
        PRICE_PRESETS.slice(0,3).map(n=>b(String(n),'sale:price:'+n)),
        [...PRICE_PRESETS.slice(3).map(n=>b(String(n),'sale:price:'+n)),b('自分で決める','sale:custom_price')],
        [b('↩ メニューへ','sale:cancel')]
      ];break;
    case 'sticker_sale_custom_price':
      text='⭐ '+d.title+'\n価格を1〜25000 Starsの整数で送信してください。\n'+stickerFeeDisclosure();
      keyboard=[[b('↩ 価格を選び直す','sale:price')]];break;
    case 'sticker_sale_confirm':
      text='💰 '+d.title+'\n'+stickerFeeDisclosure(d.price)+'\n'+MONEY_TERMS+
        '\n\n［この版を公開］で管理費30%・投稿者分70%に同意します。公開版は後から上書きしません。';
      keyboard=[[b('✅ この版を公開','sale:publish')],[b('↩ 価格を修正','sale:price'),b('中止','sale:cancel')]];break;
    case 'sticker_sale_published':
      text='✅ 商品版を登録しました。購入後の素材受取リンク：\n'+d.link+
        '\n\n'+stickerFeeDisclosure(d.price)+'\n商品版は固定され、パックの編集で購入者の版が変わることはありません。'+
        (d.topicStatus==='sent'?'\n\n投稿先：'+d.groupTitle+'／'+d.topicTitle:
         '\n\n⚠️ 投稿先Topicの接続・公開をまだ確認できません。Topicへの投稿完了ではありません。');
      keyboard=[
        ...(d.topicStatus==='sent'?[
          [b('✏️ 投稿文を編集','sale:post_edit'),b('🗑 投稿を削除','sale:post_delete')],
          [{text:'🔗 投稿先を開く',url:d.topicLink}]
        ]:[[b('📣 Topicへ公開','sale:publish_topic')]]),
        [b('↩ メニューへ','sale:cancel')]
      ];break;
    case 'sticker_sale_post_edit':
      text='✏️ 投稿の紹介文だけを入力してください（400文字以内）。商品素材・価格・購入済み権利は変更しません。';
      keyboard=[[b('↩ 戻る','sale:post_back')]];break;
    case 'sticker_sale_post_delete_confirm':
      text='⚠️ 公開投稿を削除すると新規販売を停止します。すでに購入された商品の再取得権利と決済履歴は残します。';
      keyboard=[[b('🗑 投稿を削除','sale:post_delete_confirm')],[b('↩ やめる','sale:post_back')]];break;
    case 'sticker_sale_post_deleted':
      text='✅ 公開投稿を削除し、商品の新規販売を停止しました。購入済み権利は維持されています。';
      keyboard=[[b('↩ メニューへ','sale:cancel')]];break;
    case 'sticker_sale_post_unknown':
      text='⚠️ Topic投稿または編集・削除の結果を確認できません。二重操作を防ぐため再送しません。管理者による実状態の照合が必要です。';
      keyboard=[[b('↩ メニューへ','sale:cancel')]];break;
    case 'sticker_sale_publish_unknown':
      text='⚠️ 商品版の登録結果を確認できません。二重作成を防ぐため、同じ商品番号で状態を確認します。';
      keyboard=[[b('🔄 登録状態を確認','sale:check_publish')],
        [b('📦 同じ商品番号で続ける','sale:retry_publish')],
        [b('↩ メニューへ','sale:cancel')]];break;
    case 'sticker_sale_offer': {
      if(nativePreview){
        text='🎨 '+d.title+'\nプレビュー：'+(d.index+1)+' / '+d.count+'\n販売価格：'+d.price+' ⭐';
        keyboard=[[b('⬅️','sale:preview_prev'),{text:'⭐ 購入',url:d.invoiceUrl},b('➡️','sale:preview_next')]];
      }else{
        // Compatibility for pre-existing integrations, never disclose a set URL.
        text='📦 '+d.title+'（版'+d.version+'）\n価格：'+d.price+' Stars\n\n'+MONEY_TERMS;
        keyboard=[...(shopUrl?[[{text:'🎨 パックの中身を見る',
          web_app:{url:shopUrl+'/shop?product='+d.productId}}]]:[]),
          [b('同意して購入へ','sale:accept')],...STAR_TOPUP_LINKS,[b('↩ 戻る','sale:cancel')]];
      }break;
    }
    case 'sticker_sale_catalog':
      text='🎨 ステッカーパック一覧'+(d.catalog.length?'':'\n現在販売中のパックはありません。');
      keyboard=[...d.catalog.map((p,i)=>[b(p.title.slice(0,45)+' · '+p.price_stars+' ⭐','sale:catalog_pick:'+i)]),
        [...(d.offset>0?[b('⬅️','sale:catalog_prev')]:[]),...(d.hasNext?[b('➡️','sale:catalog_next')]:[])],
        [b('📦 購入済み商品','sale:purchases')],[b('↩ メニューへ','sale:cancel')]].filter(row=>row.length);
      break;
    case 'sticker_sale_complete':
      text='✅ 購入が完了しました！\n\n🎨 '+d.title+'\n📦 収録数：'+d.count+'個\n⭐ お支払い：'+d.price+' Stars\n\n'+
        (d.registrationUrl?'下のボタンからステッカーパックを登録してご利用ください。':
        '登録用パックを確認できませんでした。購入記録は保存されています。購入済み素材は無料で再取得できます。');
      keyboard=d.registrationUrl?[[{text:'➕ ステッカーパックを登録',url:d.registrationUrl}]]:
        [[b('🔄 登録状態を確認','sale:registration_retry')],[b('📦 購入済み素材を受け取る','sale:download_owned')]];break;
    case 'sticker_sale_link_unavailable':
      text='⭐ 購入画面を確認できません。二重請求を防ぐため、既存の請求書を確認してください。';
      keyboard=[[b('🔄 購入状態を確認','sale:offer')],[b('決済サポート','sale:support')]];break;
    case 'sticker_sale_agreed':
      text='購入内容：'+d.title+'\n価格：'+d.price+
        ' Stars\n購入条件を承諾しました。次にTelegram公式のStars請求へ進みます。';
      keyboard=[[b('⭐ Starsで購入','sale:pay')],...STAR_TOPUP_LINKS,[b('↩ 戻る','sale:offer')]];break;
    case 'sticker_sale_invoice':
      text='⭐ Telegramの請求書を送信しました。お支払い完了後に素材を受け取れます。';
      keyboard=[[b('📦 購入済み商品','sale:purchases'),b('決済サポート','sale:support')],...STAR_TOPUP_LINKS];break;
    case 'sticker_sale_invoice_unknown':
      text='⚠️ 請求書送信結果を確認できません。二重請求防止のため再発行しません。届いた請求書で決済するか、決済状況を確認してください。';
      keyboard=[[b('📦 購入済み商品','sale:purchases')],...STAR_TOPUP_LINKS];break;
    case 'sticker_sale_support':
      text='🆘 Stars購入・納品に関する問題を1〜1000文字で送信してください（5文字以上）。\n決済番号などの個人情報は必要最小限にしてください。'+
        (d.supportError?'\n⚠️ 入力は5〜1000文字にしてください。':'');
      keyboard=[[b('↩ メニューへ','sale:cancel')]];break;
    case 'sticker_sale_support_done':
      text='✅ 決済に関するお問い合わせを受付台帳へ保存しました。運営側で確認が必要です。自動返金・自動解決を約束するものではありません。';
      keyboard=[[b('↩ メニューへ','sale:cancel')]];break;
    case 'sticker_sale_purchases':
      text='📦 購入済み商品（最大10件）\n再取得は追加Stars不要です。';
      keyboard=[...(d.purchases??[]).map((p,i)=>[b(p.title+'（版'+p.version+'）','sale:owned:'+i)]),
        ...(giftStore?[[b('🎁 受け取ったプレゼント','sale:gift_inbox')]]:[]),
        [b('↩ 戻る','sale:cancel')]];break;
    case 'sticker_sale_gift_ready':
      text='🎁 プレゼントの準備ができました。\n'+
        '［相手を選んで送る］からTelegramで送り先を指定してください。\n'+
        '受取リンクは1回限り有効です。最初に開いて受領した人に確定するため、転送されないようご注意ください。\n'+
        '購入済み商品はあなたの手元にも残ります。追加Starsは発生しません。';
      keyboard=[[{text:'🎁 相手を選んで送る',url:d.shareUrl}],
        [b('✅ 受取状況を確認','sale:gift_check')],
        [b('↩ 購入済み商品に戻る','sale:gift_back')]];break;
    case 'sticker_sale_gift_claimed':
      text='✅ プレゼントは相手に受け取られました。\n'+
        'このリンクは他の人には使えません。元の購入済み商品はあなたにも残っています。';
      keyboard=[[b('↩ 購入済み商品へ','sale:gift_back')]];break;
    case 'sticker_sale_gift_unknown':
      text='⚠️ プレゼントの作成結果を確認できません。二重作成防止のため、同じプレゼント番号で再確認します。';
      keyboard=[[b('🔄 同じプレゼントを確認','sale:gift_retry')],
        [b('↩ 購入済み商品に戻る','sale:gift_back')]];break;
    case 'sticker_sale_gift_delivery_unknown':
      text='🎁 プレゼントの受領記録は保存されています。素材の送信結果が一部確認できないため、未送信分だけを確認して続けられます。';
      keyboard=[[b('📥 受取を続ける','sale:gift_continue')],
        [b('🎁 受け取ったプレゼント','sale:gift_inbox')]];break;
    case 'sticker_sale_gift_unavailable':
      text='🎁 このプレゼントは受け取れません。すでに別の人が受領したか、リンクが正しくありません。送り主に確認してください。';
      keyboard=[[b('📦 購入済み・受取済み','sale:purchases')],[b('↩ メニュー','sale:cancel')]];break;
    case 'sticker_sale_gift_inbox':
      text='🎁 受け取ったプレゼント（最大10件）\n再取得にもStarsはかかりません。';
      keyboard=[...(d.receivedGifts??[]).map((g,i)=>[
        b(g.title+'（版'+g.version+'）','sale:received:'+i)]),
        [b('📦 購入済みに戻る','sale:purchases')]];break;
    case 'sticker_sale_paid_unpaid':
      text='⭐ このアカウントでは対象ステッカーパックのStars購入をまだ確認できません。'+
        '\n専用TopicのStars付き写真から購入後、もう一度確認してください。ここで再請求はしません。';
      keyboard=[[b('🔄 購入状態を確認','sale:paid_check')],...STAR_TOPUP_LINKS,[b('↩ メニューへ','sale:cancel')]];break;
    case 'sticker_sale_paid_delivery':
      text='✅ Stars購入済みのステッカーパックです。素材をこのDMで受け取れます。'+
        '\n続きと再取得は追加Stars不要です。'+
        (d.deliveryWarning?'\n⚠️ 送信結果不明の素材は自動再送しません。':'');
      keyboard=[[b('📥 続けて受け取る','sale:paid_next'),b('🔄 無料で再取得','sale:paid_redeliver')],
        [b('📦 購入済み商品','sale:purchases'),b('↩ メニューへ','sale:cancel')]];break;
    case 'sticker_sale_delivery':
      text=(d.giftId?'🎁 プレゼントを受け取りました。':'✅ 購入を確認しました。')+
        '素材はこのDMへ順番に送信します。\n'+
        '途中で止まった場合は［続ける］、受け取り直す場合は［再取得］を選んでください。'+
        (d.deliveryWarning?'\n⚠️ 未確認の送信があります。二重送信を防ぐため自動再送は行いません。':'');
      keyboard=[[b('📥 続けて受け取る','sale:next'),b('🔄 無料で再取得','sale:redeliver')],
        ...(d.orderId&&d.mode==='buyer'&&giftStore?[[b('🎁 プレゼントする','sale:gift')]]:[]),
        [b('📦 購入済み・受取済み','sale:purchases'),b('決済サポート','sale:support')]];break;
    default:throw Error('STICKER_SALE_SCREEN_INVALID');
   }
   const result=await screenTransport.show(userId,session.screenMessageId??null,{
     text,reply_markup:{inline_keyboard:keyboard},...(media?{stickerSalePreview:media,
       editStickerSalePreview:old?.screen==='sticker_sale_offer'&&old?.stickerSale?.productId===d.productId}: {})});
   if(result?.messageId!==session.screenMessageId)
     await sessionStore.setScreen(userId,revision,result.messageId);
   return {handled:true,revision,messageId:result?.messageId};
 }
 const paidPhotoFlow=paidPhotoStore?createStickerPaidPhotoFlow({api,sessionStore,show,paidPhotoStore}):null;
  async function exitSale(userId,old){
   const revision=old.revision+1;
   const next={...old,revision,screen:'sticker_choose',stickerSale:null,stickerDeferred:old?.stickerPending?.status==='needs_reconcile'};
   await sessionStore.write(userId,old.revision,next);
   const result=await screenTransport.show(userId,next.screenMessageId??null,stickerLandingPanel(next,revision));
   if(result?.messageId!==next.screenMessageId)
     await sessionStore.setScreen(userId,revision,result.messageId);
   return {handled:true};
 }
 async function sendToTopic(userId,d){
   if(!topicPublisher)return {topicStatus:'not_connected'};
   try{
     const post=await topicPublisher.publish({
       sellerId:userId,productId:d.productId});
     if(post.posted!==true)return {topicStatus:'unverified'};
     return {topicStatus:'sent',groupTitle:post.groupTitle,
       topicTitle:post.topicTitle,topicLink:post.link};
   }catch{
     return {topicStatus:'unverified'};
   }
 }
 async function finishPublish(userId,d){
   const product=await salesStore.getPublished(d.productId);
   if(!product||String(product.seller_user_id)!==String(userId)||
      product.pack_name!==d.packName||Number(product.price_stars)!==d.price||
      Number(product.management_fee_bps)!==3000||product.fee_policy_id!==STICKER_MANAGEMENT_FEE_POLICY_ID||!product.fee_terms_accepted_at)
     throw Error('STICKER_SALE_PUBLISH_RECEIPT_MISMATCH');
   const me=await api('getMe',{});
   if(me?.is_bot!==true||typeof me.username!=='string')
     throw Error('STICKER_SALE_BOT_IDENTITY_UNAVAILABLE');
   const topic=await sendToTopic(userId,d);
   return show(userId,await sessionStore.read(userId),{
     screen:'sticker_sale_published',stickerSale:{...d,version:product.version,
       link:'https://t.me/'+me.username+'?start=claim_'+d.productId,...topic}
   });
 }
 async function attemptPublish(userId,d){
    if(!(await canSetStars(userId)))return exitSale(userId,await sessionStore.read(userId));
   const existing=await salesStore.getPublished(d.productId);
   if(!existing)
     await publishSnapshot({sellerId:userId,packName:d.packName,
       priceStars:d.price,productId:d.productId,sellerFeeAccepted:d.feeAccepted===true});
   return finishPublish(userId,d);
 }
 async function beginSell({ownerId,packName}){
    if(!(await canSetStars(ownerId)))return exitSale(ownerId,await sessionStore.read(ownerId));
   const pack=await packInventory.getOwnedPack(ownerId,packName);
   if(!pack)throw Error('STICKER_SALE_PACK_OWNER_REQUIRED');
   const old=await sessionStore.read(ownerId);
   if(old?.stickerPending||old?.stickerEditPending)return {handled:true,locked:true};
   return show(ownerId,old,{screen:'sticker_sale_price',stickerSale:{
     mode:'seller',packName,title:pack.title,kind:pack.kind
   }});
 }
 async function showCatalog(userId,old,offset=0){
   const rows=await salesStore.listPublished({offset});
   return show(userId,old,{screen:'sticker_sale_catalog',stickerSale:{mode:'buyer',
      offset,catalog:rows.slice(0,10),hasNext:rows.length>10}});
 }
 async function showPurchaseComplete(userId,orderId){
   const order=await salesStore.getPaidOrder(orderId,userId);
   if(!order)throw Error('STICKER_SALE_ENTITLEMENT_REQUIRED');
   const items=typeof order.items==='string'?JSON.parse(order.items):order.items;
   const url=nativePackPreview({packName:order.pack_name,kind:order.kind});
   let registrationUrl=null;
   if(url){
     try{
       const set=await api('getStickerSet',{name:order.pack_name});
       if(set?.name===order.pack_name&&set.sticker_type===order.kind&&
          Array.isArray(set.stickers)&&set.stickers.length===items.length&&
          set.stickers.every((s,i)=>s.file_unique_id===items[i].file_unique_id))registrationUrl=url;
     }catch{/* Paid snapshot is still available through existing redelivery. */}
   }
   const old=await sessionStore.read(userId);
   return show(userId,old,{screen:'sticker_sale_complete',stickerSale:{mode:'buyer',
     orderId,productId:order.product_id,title:order.title,count:items.length,
     price:Number(order.price_stars),registrationUrl}});
 }
 async function prepareNativeInvoice(userId,product){
   const order=await salesStore.reserveOrder({productId:product.product_id,buyerId:userId,deferTerms:true});
   if(order.invoice_state==='paid')return {paid:true,orderId:order.order_id};
   if(order.invoice_state==='link_ready'&&invoiceLink(order.invoice_url))
     return {url:order.invoice_url,orderId:order.order_id};
   if(order.invoice_state!=='prepared')return {orderId:order.order_id};
   const claimed=await salesStore.startInvoice(order.order_id,userId);
   if(!claimed)return {orderId:order.order_id};
   try{
     const url=await api('createInvoiceLink',{
       title:String(product.title).slice(0,32),
       description:'ステッカーパック固定版の素材一式。支払いで購入条件に同意します。通常の自己都合返金なし（正当な異議申立てを除く）。',
       payload:'stk:'+order.order_id,currency:'XTR',
       prices:[{label:String(product.title).slice(0,32),amount:Number(claimed.price_stars)}]});
     if(!invoiceLink(url))throw Error('STICKER_INVOICE_LINK_INVALID');
     await salesStore.invoiceLinkReady(order.order_id,userId,url);
     return {url,orderId:order.order_id};
   }catch{
     await salesStore.invoiceUnknown(order.order_id);
     return {orderId:order.order_id};
   }
 }
 async function showBuyerPreview(userId,old,product,index=0){
   const existing=await salesStore.getOrderForProduct({productId:product.product_id,buyerId:userId});
   if(existing?.invoice_state==='paid')return showPurchaseComplete(userId,existing.order_id);
   if(product.status!=='published')return {handled:true,unavailable:true};
   const items=typeof product.items==='string'?JSON.parse(product.items):product.items;
   if(!Array.isArray(items)||!items.length||items.length>200)throw Error('STICKER_CATALOG_ITEMS_INVALID');
   index=(index+items.length)%items.length;
   const media=await previewMedia({productId:product.product_id,index,item:items[index]});
   const invoice=await prepareNativeInvoice(userId,product);
   if(invoice.paid)return showPurchaseComplete(userId,invoice.orderId);
   const draft={mode:'buyer',productId:product.product_id,title:product.title,
     version:product.version,price:Number(product.price_stars),count:items.length,index,
     invoiceUrl:invoice.url??null,orderId:invoice.orderId};
   if(!invoice.url)return show(userId,old,{screen:'sticker_sale_link_unavailable',stickerSale:draft});
   return show(userId,old,{screen:'sticker_sale_offer',stickerSale:draft},media);
 }
 async function openOffer(userId,productId){
   if(!validId(productId))return {handled:true,invalidProduct:true};
   const product=await salesStore.getPublished(productId);
   if(!product||product.price_stars===null||(!nativePreview&&product.status!=='published'))
     return {handled:true,unavailable:true};
   const old=await sessionStore.read(userId);
   if(old?.stickerPending||old?.stickerEditPending)return {handled:true,locked:true};
   if(paidPhotoStore&&await paidPhotoStore.getEntitlement({buyerId:userId,productId}))
      return paidPhotoFlow.claim(userId,productId);
   if(nativePreview)return showBuyerPreview(userId,old,product);
    return show(userId,old,{screen:'sticker_sale_offer',stickerSale:{
     mode:'buyer',productId:product.product_id,title:product.title,
     version:product.version,price:Number(product.price_stars),
     packName:product.pack_name,kind:product.kind
   }});
 }
 async function sendInvoice(userId,session){
   const draft=session.stickerSale;
   const order=await salesStore.reserveOrder({productId:draft.productId,buyerId:userId});
   if(order.invoice_state==='paid')
     return receiveOrder(userId,order.order_id,1);
   if(order.invoice_state!=='prepared'){
     return show(userId,await sessionStore.read(userId),{
       screen:order.invoice_state==='sent'?'sticker_sale_invoice':'sticker_sale_invoice_unknown',
       stickerSale:{...draft,orderId:order.order_id}
     });
   }
   const claimed=await salesStore.startInvoice(order.order_id,userId);
   if(!claimed)
     return show(userId,await sessionStore.read(userId),{
       screen:'sticker_sale_invoice_unknown',stickerSale:{...draft,orderId:order.order_id}
     });
   try{
     const message=await api('sendInvoice',{
       chat_id:userId,title:String(draft.title).slice(0,32),
       description:'購入したステッカー素材版をBot DMでお届けします。',
       payload:'stk:'+order.order_id,currency:'XTR',
       prices:[{label:String(draft.title).slice(0,32),amount:Number(claimed.price_stars)}]
     });
     if(!Number.isSafeInteger(message?.message_id)||message.message_id<=0)
       throw Error('STICKER_SALE_INVOICE_RESULT_UNKNOWN');
     await salesStore.invoiceSent(order.order_id,userId,message.message_id);
     return show(userId,await sessionStore.read(userId),{
       screen:'sticker_sale_invoice',stickerSale:{...draft,orderId:order.order_id}
     });
   }catch{
     await salesStore.invoiceUnknown(order.order_id);
     return show(userId,await sessionStore.read(userId),{
       screen:'sticker_sale_invoice_unknown',stickerSale:{...draft,orderId:order.order_id}
     });
   }
 }
 async function giftReady(userId,d){
   if(!giftStore||!d.giftId||!d.giftToken||!d.orderId)
     throw Error('STICKER_GIFT_SESSION_INVALID');
   const paid=await salesStore.getPaidOrder(d.orderId,userId);
   if(!paid)throw Error('STICKER_GIFT_PURCHASE_UNVERIFIED');
   await giftStore.prepare({giftId:d.giftId,token:d.giftToken,
     donorOrderId:d.orderId,donorId:userId});
   const status=await giftStore.status({giftId:d.giftId,donorId:userId});
   if(!status)throw Error('STICKER_GIFT_STATUS_NOT_VERIFIED');
   if(status.recipient_user_id!==null)
     return show(userId,await sessionStore.read(userId),{
       screen:'sticker_sale_gift_claimed',
       stickerSale:{...d,giftToken:null,shareUrl:null}
     });
   const me=await api('getMe',{});
   if(me?.is_bot!==true||typeof me.username!=='string'||
      !/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(me.username))
     throw Error('STICKER_GIFT_BOT_NOT_VERIFIED');
   const deepLink='https://t.me/'+me.username+'?start=gift_'+d.giftToken;
   const shareUrl='https://t.me/share/url?url='+encodeURIComponent(deepLink)+
     '&text='+encodeURIComponent('🎁 ステッカーをプレゼントします。Botを開いて受け取ってください。');
   return show(userId,await sessionStore.read(userId),{
     screen:'sticker_sale_gift_ready',
     stickerSale:{...d,shareUrl}
   });
 }
 async function redeemGift(userId,secret){
   if(!giftStore)return {handled:true,unavailable:true};
   const prior=await sessionStore.read(userId);
   if(prior?.stickerPending||prior?.stickerEditPending)
     return {handled:true,registrationLocked:true};
   let receipt;
   try{
     receipt=await giftStore.redeem({token:secret,recipientId:userId});
   }catch(error){
     // Infrastructure failures are not proof of an invalid gift link.
     if(!['STICKER_GIFT_LINK_NOT_FOUND','STICKER_GIFT_SELF_RECEIPT_DENIED',
          'STICKER_GIFT_ALREADY_RECEIVED'].includes(error?.message))throw error;
     return show(userId,prior,{screen:'sticker_sale_gift_unavailable',
       stickerSale:{mode:'gift_recipient'}});
   }
   try{return await receiveOrder(userId,receipt.giftId,1,{gift:true});}
   catch{
     return show(userId,await sessionStore.read(userId),{
       screen:'sticker_sale_gift_delivery_unknown',
       stickerSale:{mode:'gift_recipient',giftId:receipt.giftId,attempt:1}
     });
   }
 }
  async function deliverSome(userId,orderId,attempt,{gift=false}={}){
   const provider=gift?giftStore:salesStore;
   const order=gift?
     await provider?.getReceived(orderId,userId):
     await provider.getPaidOrder(orderId,userId);
   if(!order)throw Error('STICKER_SALE_ENTITLEMENT_REQUIRED');
   const items=typeof order.items==='string'?JSON.parse(order.items):order.items;
   const statuses=gift?
     await provider.deliveryRows(orderId,attempt):
     await provider.getDeliveryRows(orderId,attempt);
   let count=0,warning=false;
   for(const row of statuses){
     if(row.status==='unknown'||row.status==='sending')warning=true;
     if(row.status!=='pending'||count>=3)continue;
     const item=gift?
       await giftStore.claimItem({giftId:orderId,recipientId:userId,attempt,index:row.item_index}):
       await salesStore.claimItem({orderId,buyerId:userId,attempt,index:row.item_index});
     if(!item)continue;
     try{
       const sent=await api('sendSticker',{chat_id:userId,sticker:item.file_id});
       if(!Number.isSafeInteger(sent?.message_id)||sent.message_id<=0)
         throw Error('STICKER_SALE_DELIVERY_UNKNOWN');
       if(gift)
         await giftStore.itemSent({giftId:orderId,attempt,index:row.item_index,messageId:sent.message_id});
       else
         await salesStore.itemSent({orderId,attempt,index:row.item_index,messageId:sent.message_id});
     }catch{
       if(gift)
         await giftStore.itemUnknown({giftId:orderId,attempt,index:row.item_index}).catch(()=>{});
       else
         await salesStore.itemUnknown({orderId,attempt,index:row.item_index}).catch(()=>{});
       warning=true;
     }
     count++;
   }
   return {warning,remaining:Math.max(0,items.length-statuses.filter(r=>r.status==='sent').length-count)};
 }
 async function receiveOrder(userId,orderId,attempt,{gift=false}={}){
   const current=await sessionStore.read(userId);
   const result=await deliverSome(userId,orderId,attempt,{gift});
   return show(userId,current,{screen:'sticker_sale_delivery',
     stickerSale:{...current?.stickerSale,mode:gift?'gift_recipient':'buyer',
       orderId:gift?null:orderId,giftId:gift?orderId:null,
       attempt,deliveryWarning:result.warning}});
 }
 async function payments(update){
   if(update?.pre_checkout_query){
     const q=update.pre_checkout_query;
     const ok=await salesStore.checkPreCheckout(q).catch(()=>false);
     await api('answerPreCheckoutQuery',{pre_checkout_query_id:q.id,ok,
       ...(ok?{}:{error_message:'注文内容を確認できません。重複決済を防ぐため購入を中止しました。'})});
     return {handled:true,preCheckoutApproved:ok};
   }
   const m=update?.message,sp=m?.successful_payment;
   if(!sp||!/^(?:stk:so_|stkpub:sp_)[a-f0-9]{24}$/.test(String(sp.invoice_payload??'')))
     return {handled:false};
   const isPublic=sp.invoice_payload.startsWith('stkpub:');
   const userId=isPublic?m?.from?.id:actor(update).userId;
   if(!Number.isSafeInteger(userId)||userId<=0)throw Error('STICKER_SALE_PAYMENT_ACTOR_INVALID');
   const saved=await salesStore.capturePayment({
     buyerId:userId,successfulPayment:sp,updateId:update.update_id});
   // A verified paid receipt MUST be acknowledged even if Telegram delivery
   // fails: payment retry must never become a second charge.
   try{
     if(nativePreview){if(!saved.duplicate)await showPurchaseComplete(userId,saved.orderId);}
     else await receiveOrder(userId,saved.orderId,1);
   }catch{/* paid receipt stays durable */}
   return {handled:true,paymentRecorded:true,duplicate:saved.duplicate};
 }
 async function handle(update){
   const m=update?.message,cb=update?.callback_query;
   if(m?.text&&/^\/start(?:@[A-Za-z0-9_]+)?\s+gift_[A-Za-z0-9_-]{32}$/.test(m.text.trim())){
     const {userId}=actor(update);
     return redeemGift(userId,m.text.trim().split('gift_')[1]);
   }
   if(m?.text&&/^\/paysupport(?:@[A-Za-z0-9_]+)?$/.test(m.text.trim())){
     const {userId}=actor(update);
     const old=await sessionStore.read(userId);
     return show(userId,old,{screen:'sticker_sale_support',
       stickerSale:{...old?.stickerSale,mode:'buyer',supportError:false}});
   }
   if(m?.text&&/^\/start(?:@[A-Za-z0-9_]+)?\s+claim_sp_[a-f0-9]{24}$/.test(m.text.trim())){
     const {userId}=actor(update);
     if(!paidPhotoFlow)throw Error('STICKER_PAID_PHOTO_NOT_CONNECTED');
     return paidPhotoFlow.claim(userId,m.text.trim().split('claim_')[1]);
   }
   if(m?.text&&/^\/start(?:@[A-Za-z0-9_]+)?\s+buy_sp_[a-f0-9]{24}$/.test(m.text.trim())){
     const {userId}=actor(update);
     return openOffer(userId,m.text.trim().split('buy_')[1]);
   }
   if(m?.text&&/^\/start(?:@[A-Za-z0-9_]+)?(?:\s|$)/.test(m.text.trim())){
     const {userId}=actor(update);
     const old=await sessionStore.read(userId);
     if(old?.screen==='sticker_sale_publishing'||old?.screen==='sticker_sale_publish_unknown')
       return show(userId,old,{screen:'sticker_sale_publish_unknown'});
     if((old?.screen==='sticker_sale_gift_preparing'||old?.screen==='sticker_sale_gift_unknown')&&
        old?.stickerSale?.giftId&&old.stickerSale.giftToken&&giftStore){
       try{return await giftReady(userId,old.stickerSale);}
       catch{return show(userId,await sessionStore.read(userId),{
         screen:'sticker_sale_gift_unknown'});}
     }
   }
   if(!cb?.data?.startsWith('sale:')) {
     if(m?.chat?.type==='private'){
       const old=await sessionStore.read(m.chat.id);
       if(old?.screen==='sticker_sale_support'){
         const {userId}=actor(update);
         try{
           const details=String(m.text??'').trim();
           if(details.length<5||details.length>1000)
             return show(userId,old,{screen:'sticker_sale_support',
               stickerSale:{...old.stickerSale,supportError:true}});
           await salesStore.createPaymentSupport({buyerId:userId,
             orderId:old.stickerSale?.orderId??null,details});
           return show(userId,old,{screen:'sticker_sale_support_done',
             stickerSale:{...old.stickerSale,supportError:false}});
         }finally{if(dmCleanup)await dmCleanup.retire(userId,m.message_id);else await api('deleteMessage',{chat_id:userId,message_id:m.message_id}).catch(()=>{});}
       }
       if(old?.screen==='sticker_sale_post_edit'&&old?.stickerSale?.mode==='seller'){
         const {userId}=actor(update);
         try{
           const desc=String(m.text??'').trim();
           if(desc.length>400||!desc)
             return show(userId,old,{screen:'sticker_sale_post_edit'});
           try{
             if(!topicPublisher)throw Error('STICKER_TOPIC_OWNER_UNAVAILABLE');
             await topicPublisher.edit({sellerId:userId,
               productId:old.stickerSale.productId,description:desc});
             return show(userId,old,{screen:'sticker_sale_published',
               stickerSale:{...old.stickerSale,description:desc}});
           }catch{
             return show(userId,old,{screen:'sticker_sale_post_unknown'});
           }
         }finally{if(dmCleanup)await dmCleanup.retire(userId,m.message_id);else await api('deleteMessage',{chat_id:userId,message_id:m.message_id}).catch(()=>{});}
       }
       if(['sticker_sale_price','sticker_sale_custom_price'].includes(old?.screen)&&old?.stickerSale?.mode==='seller'){
         const {userId}=actor(update);
         try{
           if(!(await canSetStars(userId)))return exitSale(userId,old);
            if(old.screen==='sticker_sale_price')return show(userId,old,{screen:'sticker_sale_price'});
           let stars;
           try { stars=parseCreatorStarsPrice(m.text); }
           catch { return show(userId,old,{screen:'sticker_sale_custom_price'}); }
           return show(userId,old,{screen:'sticker_sale_confirm',
             stickerSale:{...old.stickerSale,price:stars,priceMode:'custom',feeAccepted:false}});
         }finally{if(dmCleanup)await dmCleanup.retire(userId,m.message_id);else await api('deleteMessage',{chat_id:userId,message_id:m.message_id}).catch(()=>{});}
       }
     }
     return {handled:false};
   }
   const {userId,messageId}=actor(update);
   await api('answerCallbackQuery',{callback_query_id:cb.id});
   const old=await sessionStore.read(userId);
   const match=/^(sale:[a-z_]+(?::[0-9]+)?)\|r([1-9][0-9]*)$/.exec(cb.data);
   if(!match||Number(match[2])!==old?.revision||old?.screenMessageId!==messageId)
     return {handled:true,staleButton:true};
   if(old.stickerPending||old.stickerEditPending)return {handled:true,locked:true};
   const action=match[1],d=old.stickerSale??{};
    if(d.mode==='seller'&&(/^(sale:price|sale:custom_price|sale:publish|sale:confirm|sale:accept)/.test(action))&&!(await canSetStars(userId)))return exitSale(userId,old);
   if(action==='sale:cancel')return exitSale(userId,old);
   if(action==='sale:support')
     return show(userId,old,{screen:'sticker_sale_support',
       stickerSale:{...d,mode:'buyer',supportError:false}});
   if(action==='sale:publish_topic'&&old.screen==='sticker_sale_published'&&
      d.mode==='seller'&&d.topicStatus!=='sent'&&validId(d.productId))
      return finishPublish(userId,d);
   if(action.startsWith('sale:paid_')){
     if(!paidPhotoFlow)throw Error('STICKER_PAID_PHOTO_NOT_CONNECTED');
     return paidPhotoFlow.callback({action,userId,old,d});
   }
   if(action==='sale:post_edit'&&old.screen==='sticker_sale_published'&&
      d.mode==='seller'&&d.topicStatus==='sent'&&topicPublisher)
     return show(userId,old,{screen:'sticker_sale_post_edit'});
   if(action==='sale:post_delete'&&old.screen==='sticker_sale_published'&&
      d.mode==='seller'&&d.topicStatus==='sent'&&topicPublisher)
     return show(userId,old,{screen:'sticker_sale_post_delete_confirm'});
   if(action==='sale:post_back'&&['sticker_sale_post_edit','sticker_sale_post_delete_confirm'].includes(old.screen))
     return show(userId,old,{screen:'sticker_sale_published'});
   if(action==='sale:post_delete_confirm'&&old.screen==='sticker_sale_post_delete_confirm'&&
      d.mode==='seller'&&d.topicStatus==='sent'&&topicPublisher){
     // Claim the DM revision before Telegram deletion, preserving old
     // purchase entitlements and avoiding a repeat from a stale button.
     await sessionStore.write(userId,old.revision,{
       ...old,revision:old.revision+1,screen:'sticker_sale_post_deleting'});
     try{
       const removed=await topicPublisher.remove({sellerId:userId,productId:d.productId});
       if(removed.verified!==true)throw Error('STICKER_TOPIC_DELETE_NOT_VERIFIED');
       return show(userId,await sessionStore.read(userId),{
         screen:'sticker_sale_post_deleted',stickerSale:{...d,topicStatus:'deleted'}});
     }catch{
       return show(userId,await sessionStore.read(userId),{
         screen:'sticker_sale_post_unknown',stickerSale:{...d,topicStatus:'unverified'}});
     }
   }
   if(action==='sale:gift_continue'&&old.screen==='sticker_sale_gift_delivery_unknown'&&
      d.giftId&&giftStore)
     return receiveOrder(userId,d.giftId,d.attempt??1,{gift:true});
   if(action==='sale:gift'&&old.screen==='sticker_sale_delivery'&&
      d.mode==='buyer'&&d.orderId&&giftStore){
     // The one-time link is prepared after CAS saves the operation ID and
     // 192-bit bearer secret; the same operation can be retried after a crash.
     const pending={...d,giftId:'sg_'+randomBytes(12).toString('hex'),
       giftToken:randomBytes(24).toString('base64url')};
     await sessionStore.write(userId,old.revision,{
       ...old,revision:old.revision+1,
       screen:'sticker_sale_gift_preparing',stickerSale:pending});
     try{return await giftReady(userId,pending);}
     catch{return show(userId,await sessionStore.read(userId),{
       screen:'sticker_sale_gift_unknown',stickerSale:pending});}
   }
   if(action==='sale:gift_retry'&&old.screen==='sticker_sale_gift_unknown'&&
      d.orderId&&d.giftToken&&giftStore){
     try{return await giftReady(userId,d);}
     catch{return show(userId,await sessionStore.read(userId),{
       screen:'sticker_sale_gift_unknown'});}
   }
   if(action==='sale:gift_check'&&old.screen==='sticker_sale_gift_ready'&&
      d.giftId&&d.giftToken&&giftStore)
     return giftReady(userId,d);
   if(action==='sale:gift_back'&&
      ['sticker_sale_gift_ready','sticker_sale_gift_unknown','sticker_sale_gift_claimed'].includes(old.screen)&&
      d.orderId)
     return receiveOrder(userId,d.orderId,d.attempt??1);
   if(action==='sale:gift_inbox'&&giftStore){
     const receivedGifts=await giftStore.listReceived(userId);
     return show(userId,old,{screen:'sticker_sale_gift_inbox',
       stickerSale:{...d,receivedGifts,mode:'gift_recipient'}});
   }
   if(action.startsWith('sale:received:')&&old.screen==='sticker_sale_gift_inbox'&&giftStore){
     const i=Number(action.slice('sale:received:'.length));
     const entry=d.receivedGifts?.[i];
     if(!entry)return {handled:true,staleButton:true};
     return receiveOrder(userId,entry.gift_id,1,{gift:true});
   }
   if(action==='sale:price'&&d.mode==='seller')
     return show(userId,old,{screen:'sticker_sale_price'});
   if(action==='sale:custom_price'&&d.mode==='seller'&&old.screen==='sticker_sale_price')
     return show(userId,old,{screen:'sticker_sale_custom_price'});
   if(action.startsWith('sale:price:')&&d.mode==='seller'&&old.screen==='sticker_sale_price'){
     const stars=Number(action.slice('sale:price:'.length));
     if(!PRICE_PRESETS.includes(stars))return {handled:true,staleButton:true};
     return show(userId,old,{screen:'sticker_sale_confirm',
       stickerSale:{...d,price:stars,priceMode:'preset',feeAccepted:false}});
   }
   if(action==='sale:publish'&&old.screen==='sticker_sale_confirm'&&d.mode==='seller'){
     if(!Number.isSafeInteger(d.price)||d.price<1||d.price>25000)return {handled:true,staleButton:true};
     const pending={...d,feeAccepted:true,productId:'sp_'+randomBytes(12).toString('hex')};
     await sessionStore.write(userId,old.revision,{
       ...old,revision:old.revision+1,screen:'sticker_sale_publishing',
       stickerSale:pending});
     try{return await attemptPublish(userId,pending);}
     catch{
       return show(userId,await sessionStore.read(userId),{
         screen:'sticker_sale_publish_unknown',stickerSale:pending});
     }
   }
   if((action==='sale:check_publish'||action==='sale:retry_publish')&&
      old.screen==='sticker_sale_publish_unknown'&&d.mode==='seller'&&validId(d.productId)){
     if(action==='sale:check_publish'){
       try{return await finishPublish(userId,d);}
       catch{return show(userId,old,{screen:'sticker_sale_publish_unknown'});}
     }
     try{return await attemptPublish(userId,d);}
     catch{return show(userId,await sessionStore.read(userId),{
       screen:'sticker_sale_publish_unknown'});}
   }
   if(nativePreview&&action==='sale:catalog')return showCatalog(userId,old);
   if(nativePreview&&old.screen==='sticker_sale_catalog'){
     if(action==='sale:catalog_prev')return showCatalog(userId,old,Math.max(0,d.offset-10));
     if(action==='sale:catalog_next'&&d.hasNext)return showCatalog(userId,old,d.offset+10);
     if(action.startsWith('sale:catalog_pick:')){
       const entry=d.catalog?.[Number(action.slice('sale:catalog_pick:'.length))];
       if(entry)return openOffer(userId,entry.product_id);
     }
   }
   if(nativePreview&&old.screen==='sticker_sale_offer'&&['sale:preview_prev','sale:preview_next'].includes(action)){
     const product=await salesStore.getPublished(d.productId);
     if(!product)return {handled:true,unavailable:true};
     return showBuyerPreview(userId,old,product,d.index+(action==='sale:preview_prev'?-1:1));
   }
   if(nativePreview&&old.screen==='sticker_sale_complete'&&action==='sale:registration_retry')
     return showPurchaseComplete(userId,d.orderId);
   if(nativePreview&&old.screen==='sticker_sale_complete'&&action==='sale:download_owned')
     return receiveOrder(userId,d.orderId,1);
   if(action==='sale:offer'&&d.mode==='buyer')
     return openOffer(userId,d.productId);
   if(nativePreview&&['sale:accept','sale:pay'].includes(action)&&d.mode==='buyer')return openOffer(userId,d.productId);
   if(action==='sale:accept'&&old.screen==='sticker_sale_offer')
     return show(userId,old,{screen:'sticker_sale_agreed',
       stickerSale:{...d,accepted:true}});
   if(action==='sale:pay'&&old.screen==='sticker_sale_agreed'&&d.accepted===true)
     return sendInvoice(userId,old);
   if(action==='sale:purchases'){
     const invoices=await salesStore.listPurchases(userId);
     const photos=paidPhotoFlow?await paidPhotoFlow.listPurchases(userId):[];
     const purchases=[...photos,...invoices].slice(0,10);
     return show(userId,old,{screen:'sticker_sale_purchases',
       stickerSale:{...d,mode:'buyer',purchases}});
   }
   if(action.startsWith('sale:owned:')&&old.screen==='sticker_sale_purchases'){
     const idx=Number(action.slice('sale:owned:'.length));
     const selected=d.purchases?.[idx];
     if(!selected)return {handled:true,staleButton:true};
     if(selected.paid_photo===true){
       if(!paidPhotoFlow)throw Error('STICKER_PAID_PHOTO_NOT_CONNECTED');
       const saleId=Number(String(selected.order_id).slice('paidphoto:'.length));
       if(!Number.isSafeInteger(saleId)||saleId<=0)return {handled:true,staleButton:true};
       return paidPhotoFlow.receive(userId,saleId,1);
     }
     return receiveOrder(userId,selected.order_id,1);
   }
   if(action==='sale:next'&&old.screen==='sticker_sale_delivery')
     return receiveOrder(userId,d.giftId??d.orderId,d.attempt??1,
       {gift:Boolean(d.giftId)});
   if(action==='sale:redeliver'&&old.screen==='sticker_sale_delivery'){
     const gift=Boolean(d.giftId);
     const created=gift?
       await giftStore.redeliver(d.giftId,userId):
       await salesStore.createRedelivery(d.orderId,userId);
     return receiveOrder(userId,d.giftId??d.orderId,created.attempt,{gift});
   }
   return {handled:true,staleButton:true};
 }
 return Object.freeze({handle,payments,paidMediaPurchase:paidPhotoFlow?.purchased,beginSell,openOffer,receiveOrder});
}
