import test from 'node:test';
import assert from 'node:assert/strict';
import {createStickerSalesFlow} from '../src/telegram/stickerSales.mjs';
import {PRICE_PRESETS} from '../src/telegram/creatorUi.mjs';

const productId='sp_'+'a'.repeat(24);
const orderId='so_'+'b'.repeat(24);
function fixture(stickerShopBaseUrl=null,{failInvoice=false}={}){
 const states=new Map();
 const calls=[];
 const panels=[];
 const rows=[{item_index:0,status:'pending'},{item_index:1,status:'pending'}];
 const init=user=>states.get(user)??{revision:1,screen:'home',screenMessageId:301,draft:{paidVideo:{id:'preserve'}}};
 const store={
  read:async user=>structuredClone(init(user)),
  write:async(user,rev,next)=>{
    assert.equal(rev,init(user).revision);
    states.set(user,structuredClone(next));
  },
  setScreen:async(user,rev,id)=>{assert.equal(rev,init(user).revision);states.get(user).screenMessageId=id;}
 };
 let phase='none',paid=false,invoiceCount=0,sellerPublished=null,supportCases=[];
 const gifts=new Map(),giftDeliveries=new Map();
 let giftPrepares=0;
 const salesStore={
  getPublished:async id=>id===productId?{product_id:productId,title:'Demo pack',
    price_stars:50,version:1,status:'published',pack_name:'demo_by_CreateVdobot',kind:'regular',management_fee_bps:3000,fee_policy_id:'sticker-admin-30-20261113',fee_terms_accepted_at:'2026-11-13'}:
    sellerPublished?.productId===id?{product_id:id,pack_name:'pack',
      seller_user_id:42,price_stars:50,version:1,title:'Demo pack',status:'published',management_fee_bps:3000,fee_policy_id:'sticker-admin-30-20261113',fee_terms_accepted_at:'2026-11-13'}:null,
  reserveOrder:async({buyerId})=>{
    assert.equal(buyerId,81);
    if(phase==='none'){phase='prepared';return {order_id:orderId,price_stars:50,invoice_state:'prepared'};}
    return {order_id:orderId,price_stars:50,invoice_state:phase};
  },
  startInvoice:async()=>{assert.equal(phase,'prepared');phase='sending';return {price_stars:50};},
  invoiceSent:async()=>{phase='sent';},
  invoiceUnknown:async()=>{phase='unknown';},
  checkPreCheckout:async q=>phase==='sent'&&q.currency==='XTR'&&q.total_amount===50&&q.from?.id===81,
  capturePayment:async({buyerId,successfulPayment})=>{
    assert.equal(buyerId,81);assert.equal(successfulPayment.currency,'XTR');
    const duplicate=paid;paid=true;phase='paid';return {orderId,duplicate};
  },
  getPaidOrder:async(id,buyer)=>id===orderId&&buyer===81&&paid?
    {order_id:orderId,items:[{file_id:'file1'},{file_id:'file2'}]}:null,
  getDeliveryRows:async()=>structuredClone(rows),
  claimItem:async({index})=>{
    if(rows[index].status!=='pending')return null;
    rows[index].status='sending';return {file_id:'file'+(index+1)};
  },
  itemSent:async({index,messageId})=>{assert.ok(messageId>0);rows[index].status='sent';},
  itemUnknown:async({index})=>{rows[index].status='unknown';},
  createRedelivery:async()=>({attempt:2}),
  listPurchases:async()=>paid?[{order_id:orderId,title:'Demo pack',version:1}]:[],
  createPaymentSupport:async data=>{supportCases.push(data);return {ticketId:'ss_'+ 'f'.repeat(24)};}
 };
 const giftStore={
  async prepare({giftId,donorId,donorOrderId,token}){
    assert.equal(donorId,81);assert.equal(donorOrderId,orderId);
    assert.equal(paid,true);
    const current=gifts.get(giftId);
    if(current){
      assert.equal(current.token,token);
      return {giftId,created:false};
    }
    giftPrepares++;
    gifts.set(giftId,{giftId,token,recipientId:null});
    return {giftId,created:true};
  },
  async status({giftId,donorId}){
    const g=gifts.get(giftId);
    return donorId===81&&g?{gift_id:giftId,recipient_user_id:g.recipientId}:null;
  },
  async redeem({token,recipientId}){
    const gift=[...gifts.values()].find(g=>g.token===token);
    if(!gift)throw Error('STICKER_GIFT_LINK_NOT_FOUND');
    if(recipientId===81)throw Error('STICKER_GIFT_SELF_RECEIPT_DENIED');
    if(gift.recipientId&&gift.recipientId!==recipientId)
      throw Error('STICKER_GIFT_ALREADY_RECEIVED');
    const newReceipt=gift.recipientId===null;
    gift.recipientId=recipientId;
    if(newReceipt)giftDeliveries.set(gift.giftId+':1',
      [{item_index:0,status:'pending'},{item_index:1,status:'pending'}]);
    return {giftId:gift.giftId,newReceipt};
  },
  async getReceived(gid,recipientId){
    const g=gifts.get(gid);
    return g?.recipientId===recipientId?{
      gift_id:gid,items:[{file_id:'file1'},{file_id:'file2'}],title:'Demo pack',version:1}:null;
  },
  async listReceived(recipientId){
    return [...gifts.values()].filter(g=>g.recipientId===recipientId)
      .map(g=>({gift_id:g.giftId,title:'Demo pack',version:1}));
  },
  async deliveryRows(gid,attempt){return structuredClone(giftDeliveries.get(gid+':'+attempt)??[]);},
  async claimItem({giftId,recipientId,attempt,index}){
    if(gifts.get(giftId)?.recipientId!==recipientId)return null;
    const rows=giftDeliveries.get(giftId+':'+attempt);
    if(rows[index].status!=='pending')return null;
    rows[index].status='sending';
    return {file_id:'file'+(index+1)};
  },
  async itemSent({giftId,attempt,index,messageId}){
    assert.ok(messageId>0);
    giftDeliveries.get(giftId+':'+attempt)[index].status='sent';
  },
  async itemUnknown({giftId,attempt,index}){
    giftDeliveries.get(giftId+':'+attempt)[index].status='unknown';
  },
  async redeliver(gid,recipientId){
    if(gifts.get(gid)?.recipientId!==recipientId)throw Error('STICKER_GIFT_NOT_RECEIVED');
    giftDeliveries.set(gid+':2',[{item_index:0,status:'pending'},{item_index:1,status:'pending'}]);
    return {attempt:2};
  }
 };
 const api=async(method,args)=>{
   calls.push({method,args});
   if(method==='sendInvoice'){invoiceCount++;if(failInvoice)throw Error('TEST_SIMULATED_TELEGRAM_TIMEOUT');return {message_id:500};}
   if(method==='sendSticker')return {message_id:600+calls.length};
   if(method==='getMe')return {is_bot:true,username:'CreateVdobot'};
   return true;
 };
 const flow=createStickerSalesFlow({
   api,sessionStore:store,screenTransport:{show:async(_id,_old,panel)=>{panels.push(panel);return {messageId:301};}},
   salesStore,giftStore,stickerShopBaseUrl,packInventory:{getOwnedPack:async()=>({pack_name:'pack',title:'Demo pack',kind:'regular'})},
   publishSnapshot:async args=>{sellerPublished={productId:args.productId};return {productId:args.productId,version:1};}
 });
 const msg=(user,text)=>({message:{from:{id:user},chat:{id:user,type:'private'},message_id:302,text}});
 const cb=(user,action)=>({callback_query:{id:'query',data:action+'|r'+init(user).revision,
   from:{id:user},message:{chat:{id:user,type:'private'},message_id:301}}});
 return {flow,calls,panels,msg,cb,state:init,salesStore,supportCases,gifts,
   seed:(user,patch)=>states.set(user,{...structuredClone(init(user)),...patch}),
   get giftPrepares(){return giftPrepares;},get phase(){return phase;},
   get invoiceCount(){return invoiceCount;}};
}

test('seller chooses a preset and accepts 30% fee in the same DM',async()=>{
 const f=fixture();
 await f.flow.beginSell({ownerId:42,packName:'pack'});
 assert.equal(f.state(42).screen,'sticker_sale_price');
 await f.flow.handle(f.cb(42,'sale:price:50'));
 assert.equal(f.state(42).screen,'sticker_sale_confirm');
 await f.flow.handle(f.cb(42,'sale:publish'));
 assert.equal(f.state(42).screen,'sticker_sale_published');
 assert.match(f.state(42).stickerSale.link,/start=claim_sp_/);
 assert.equal(f.state(42).draft.paidVideo.id,'preserve');
 assert.equal(f.calls.filter(c=>c.method==='sendInvoice').length,0);
});
test('sticker Stars presets and custom option use the same creator price contract',async()=>{
 assert.deepEqual(PRICE_PRESETS,[50,100,300,500,1000]);
 const f=fixture();
 await f.flow.beginSell({ownerId:42,packName:'pack'});
 await f.flow.handle(f.cb(42,'sale:custom_price'));
 assert.equal(f.state(42).screen,'sticker_sale_custom_price');
 await f.flow.handle(f.msg(42,'101'));
 assert.equal(f.state(42).stickerSale.price,101);
 await f.flow.handle(f.cb(42,'sale:price'));
 await f.flow.handle(f.cb(42,'sale:price:300'));
 assert.equal(f.state(42).stickerSale.price,300);
 assert.equal(f.state(42).stickerSale.priceMode,'preset');
});
test('TGtumbler shop web app uses hentaigay.org and rejects unrelated domain',async()=>{
 const f=fixture('https://shop.hentaigay.org/');
 await f.flow.handle(f.msg(81,'/start buy_'+productId));
 const buttons=f.panels.at(-1).reply_markup.inline_keyboard.flat();
 assert.equal(buttons.find(b=>b.web_app)?.web_app.url,
   'https://shop.hentaigay.org/shop?product='+productId);
 assert.match(f.panels.at(-1).text,/公開パックは購入者だけに限定できず/);
 assert.equal(f.invoiceCount,0);
 assert.equal(buttons.some(x=>x.callback_data?.startsWith('sale:accept|r')),true);
 await f.flow.handle(f.cb(81,'sale:accept'));
 assert.equal(f.state(81).screen,'sticker_sale_agreed');
 assert.equal(f.invoiceCount,0);
 assert.throws(()=>fixture('https://shop.g-acebot.com/'),
   /STICKER_SHOP_BASE_URL_INVALID/);
 assert.throws(()=>fixture('https://hentaigay.org.evil.example/'),
   /STICKER_SHOP_BASE_URL_INVALID/);
});

test('Stars top-up links use the Telegram and Fragment official destinations without charging or changing consent',async()=>{
  const f=fixture();
  await f.flow.handle(f.msg(81,'/start buy_'+productId));
  for(const page of ['sticker_sale_offer','sticker_sale_agreed','sticker_sale_invoice']){
    const buttons=f.panels.at(-1).reply_markup.inline_keyboard.flat();
    assert.equal(buttons.find(b=>b.text==='🔗 Starsを購入（Telegram）')?.url,'https://t.me/PremiumBot');
    assert.equal(buttons.find(b=>b.text==='🔗 暗号資産で購入（Fragment）')?.url,'https://fragment.com/stars');
    assert.equal(f.state(81).screen,page);
    if(page==='sticker_sale_offer'){
      assert.equal(f.invoiceCount,0);
      await f.flow.handle(f.cb(81,'sale:accept'));
    }else if(page==='sticker_sale_agreed'){
      assert.equal(f.invoiceCount,0);
      await f.flow.handle(f.cb(81,'sale:pay'));
    }
  }
  assert.equal(f.invoiceCount,1);
});

test('catalog fallback never exposes native Telegram pack before consent and XTR invoice',async()=>{
 const f=fixture();
 await f.flow.handle(f.msg(81,'/start buy_'+productId));
 const panel=f.panels.at(-1);
 const buttons=panel.reply_markup.inline_keyboard.flat();
 assert.doesNotMatch(JSON.stringify(buttons),/addstickers|addemoji/);
 assert.equal(buttons.some(x=>x.callback_data?.startsWith('sale:accept|r')),true);
 assert.equal(f.invoiceCount,0);
 await f.flow.handle(f.cb(81,'sale:accept'));
 await f.flow.handle(f.cb(81,'sale:pay'));
 assert.equal(f.invoiceCount,1);
});
test('buyer must accept terms before a single XTR invoice, then payment delivers',async()=>{
 const f=fixture();
 await f.flow.handle(f.msg(81,'/start buy_'+productId));
 assert.equal(f.state(81).screen,'sticker_sale_offer');
 assert.match(f.state(81).stickerSale.title,/Demo/);
 assert.equal(f.invoiceCount,0);
 const premature=await f.flow.handle(f.cb(81,'sale:pay'));
 assert.equal(premature.staleButton,true);
 assert.equal(f.invoiceCount,0);
 await f.flow.handle(f.cb(81,'sale:accept'));
 assert.equal(f.state(81).screen,'sticker_sale_agreed');
 await f.flow.handle(f.cb(81,'sale:pay'));
 assert.equal(f.state(81).screen,'sticker_sale_invoice');
 assert.equal(f.invoiceCount,1);
 const invoice=f.calls.find(c=>c.method==='sendInvoice').args;
 assert.equal(invoice.currency,'XTR');
 assert.deepEqual(invoice.prices,[{label:'Demo pack',amount:50}]);
 assert.equal(invoice.payload,'stk:'+orderId);
 assert.equal(invoice.provider_token,undefined);
 assert.equal(await f.salesStore.checkPreCheckout({from:{id:81},currency:'XTR',total_amount:50}),true);
 const q=await f.flow.payments({pre_checkout_query:{id:'p1',from:{id:81},currency:'XTR',total_amount:50}});
 assert.equal(q.preCheckoutApproved,true);
 assert.ok(f.calls.some(c=>c.method==='answerPreCheckoutQuery'&&c.args.ok===true));
 const success={invoice_payload:'stk:'+orderId,currency:'XTR',
   total_amount:50,telegram_payment_charge_id:'charge-81'};
 const accepted=await f.flow.payments({update_id:70,message:{
   chat:{id:81,type:'private'},from:{id:81},message_id:400,successful_payment:success}});
 assert.equal(accepted.paymentRecorded,true);
 assert.equal(f.state(81).screen,'sticker_sale_delivery');
 assert.equal(f.calls.filter(c=>c.method==='sendSticker').length,2);
 const again=await f.flow.payments({update_id:71,message:{
   chat:{id:81,type:'private'},from:{id:81},message_id:401,successful_payment:success}});
 assert.equal(again.duplicate,true);
 assert.equal(f.calls.filter(c=>c.method==='sendSticker').length,2);
 assert.equal(f.invoiceCount,1);
});
test('unexpected precheckout is refused instead of charging',async()=>{
 const f=fixture();
 const result=await f.flow.payments({pre_checkout_query:{id:'q-bad',
   currency:'XTR',total_amount:50,from:{id:999}}});
 assert.equal(result.preCheckoutApproved,false);
 assert.ok(f.calls.some(c=>c.method==='answerPreCheckoutQuery'&&c.args.ok===false));
});
test('stale pay button cannot issue another Stars invoice',async()=>{
 const f=fixture();
 await f.flow.handle(f.msg(81,'/start buy_'+productId));
 await f.flow.handle(f.cb(81,'sale:accept'));
 const original=f.cb(81,'sale:pay');
 await f.flow.handle(original);
 const stale=await f.flow.handle(original);
 assert.equal(stale.staleButton,true);
 assert.equal(f.invoiceCount,1);
});

test('paysupport stores a buyer case and never invokes a refund API',async()=>{
 const f=fixture();
 await f.flow.handle(f.msg(81,'/paysupport'));
 assert.equal(f.state(81).screen,'sticker_sale_support');
 await f.flow.handle(f.msg(81,'My Stars were charged but no items arrived'));
 assert.equal(f.supportCases.length,1);
 assert.equal(f.supportCases[0].buyerId,81);
 assert.equal(f.state(81).screen,'sticker_sale_support_done');
 assert.equal(f.calls.filter(x=>/refund/i.test(x.method)).length,0);
});

test('purchased sticker can be gifted to a chosen Telegram recipient with a one-time link',async()=>{
 const f=fixture();
 // Use the existing paid order flow; no separate charge or video ledger.
 await f.flow.handle(f.msg(81,'/start buy_'+productId));
 await f.flow.handle(f.cb(81,'sale:accept'));
 await f.flow.handle(f.cb(81,'sale:pay'));
 const payment={invoice_payload:'stk:'+orderId,currency:'XTR',
  total_amount:50,telegram_payment_charge_id:'paid_once'};
 await f.flow.payments({update_id:300,message:{chat:{id:81,type:'private'},
  from:{id:81},message_id:400,successful_payment:payment}});
 assert.equal(f.state(81).screen,'sticker_sale_delivery');
 const click=f.cb(81,'sale:gift');
 await f.flow.handle(click);
 assert.equal(f.state(81).screen,'sticker_sale_gift_ready');
 assert.equal(f.giftPrepares,1);
 const link=f.state(81).stickerSale.shareUrl;
 const parsed=new URL(link);
 assert.equal(parsed.hostname,'t.me');
 assert.equal(parsed.pathname,'/share/url');
 const redeemLink=new URL(parsed.searchParams.get('url'));
 assert.match(redeemLink.searchParams.get('start'),/^gift_[A-Za-z0-9_-]{32}$/);
 const stale=await f.flow.handle(click);
 assert.equal(stale.staleButton,true);
 assert.equal(f.giftPrepares,1);
 const token=redeemLink.searchParams.get('start').slice(5);
 const before=f.calls.filter(x=>x.method==='sendSticker').length;
 await f.flow.handle(f.msg(80,'/start gift_'+token));
 assert.equal(f.state(80).screen,'sticker_sale_delivery');
 assert.equal(f.state(80).stickerSale.mode,'gift_recipient');
 assert.equal(f.calls.filter(x=>x.method==='sendSticker').length,before+2);
 const refresh=await f.flow.handle(f.cb(81,'sale:gift_check'));
 assert.equal(refresh.handled,true);
 assert.equal(f.state(81).screen,'sticker_sale_gift_claimed');
 assert.equal(f.state(81).stickerSale.shareUrl,null);
 assert.equal(f.invoiceCount,1);
 assert.equal((await f.salesStore.getPaidOrder(orderId,81))?.order_id,orderId);
 const second=await f.flow.handle(f.msg(82,'/start gift_'+token));
 assert.equal(f.state(82).screen,'sticker_sale_gift_unavailable');
 assert.equal(f.calls.filter(x=>x.method==='sendInvoice').length,1);
 const self=await f.flow.handle(f.msg(81,'/start gift_'+token));
 assert.equal(f.state(81).screen,'sticker_sale_gift_unavailable');
 assert.ok(self.handled);
 await f.flow.handle(f.cb(80,'sale:purchases'));
 await f.flow.handle(f.cb(80,'sale:gift_inbox'));
 assert.equal(f.state(80).screen,'sticker_sale_gift_inbox');
 await f.flow.handle(f.cb(80,'sale:received:0'));
 assert.equal(f.state(80).screen,'sticker_sale_delivery');
 await f.flow.handle(f.cb(80,'sale:redeliver'));
 assert.equal(f.state(80).stickerSale.attempt,2);
 assert.equal(f.calls.filter(x=>x.method==='sendSticker').length,before+4);
 assert.equal(f.invoiceCount,1);
});
test('unpaid or unowned stickers cannot issue gift links and no invoice is sent',async()=>{
 const f=fixture();
 await f.flow.handle(f.msg(81,'/start buy_'+productId));
 const bad=await f.flow.handle(f.cb(81,'sale:gift'));
 assert.equal(bad.staleButton,true);
 assert.equal(f.giftPrepares,0);
 assert.equal(f.invoiceCount,0);
});

test('recipient with an unresolved sticker pack mutation cannot redeem until reconciled',async()=>{
 const f=fixture();
 await f.flow.handle(f.msg(81,'/start buy_'+productId));
 await f.flow.handle(f.cb(81,'sale:accept'));
 await f.flow.handle(f.cb(81,'sale:pay'));
 await f.flow.payments({update_id:311,message:{chat:{id:81,type:'private'},
   from:{id:81},successful_payment:{invoice_payload:'stk:'+orderId,
     currency:'XTR',total_amount:50,telegram_payment_charge_id:'charge-lock'}}});
 await f.flow.handle(f.cb(81,'sale:gift'));
 const gift=[...f.gifts.values()][0];
 f.seed(80,{screen:'sticker_reconcile',stickerPending:{status:'needs_reconcile'}});
 const denied=await f.flow.handle(f.msg(80,'/start gift_'+gift.token));
 assert.equal(denied.registrationLocked,true);
 assert.equal(gift.recipientId,null);
 assert.equal(f.state(80).screen,'sticker_reconcile');
});

test('sales cancel returns to sticker menu, never paid-video home',async()=>{
 const f=fixture();
 await f.flow.handle(f.msg(81,'/start buy_'+productId));
 assert.equal(f.state(81).screen,'sticker_sale_offer');
 await f.flow.handle(f.cb(81,'sale:cancel'));
 assert.equal(f.state(81).screen,'sticker_choose');
 assert.match(f.panels.at(-1).text,/ステッカー・絵文字/);
 assert.doesNotMatch(f.panels.at(-1).text,/クリエータービデオ/);
 assert.deepEqual(f.state(81).draft,{paidVideo:{id:'preserve'}});
});

test('sales cannot erase unresolved sticker registration by exiting',async()=>{
 const f=fixture();
 await f.flow.handle(f.msg(81,'/start buy_'+productId));
 const pending={status:'needs_reconcile',kind:'regular',nonce:'deadbeef'};
 f.seed(81,{stickerPending:pending});
 const denied=await f.flow.handle(f.cb(81,'sale:cancel'));
 assert.equal(denied.locked,true);
 assert.equal(f.state(81).screen,'sticker_sale_offer');
 assert.deepEqual(f.state(81).stickerPending,pending);
});

test('zero-Stars payment simulation: Telegram invoice timeout cannot trigger a second invoice',async()=>{
 const f=fixture(null,{failInvoice:true});
 await f.flow.handle(f.msg(81,'/start buy_'+productId));
 await f.flow.handle(f.cb(81,'sale:accept'));
 assert.equal(f.invoiceCount,0);
 await f.flow.handle(f.cb(81,'sale:pay'));
 assert.equal(f.state(81).screen,'sticker_sale_invoice_unknown');
 assert.equal(f.phase,'unknown');
 assert.equal(f.invoiceCount,1);
 // Only Telegram reconciliation can resolve an ambiguous invoice; this
 // state must not offer a second charge from a stale pay button.
 const second=await f.flow.handle(f.cb(81,'sale:pay'));
 assert.equal(second.staleButton,true);
 assert.equal(f.invoiceCount,1);
 assert.equal(f.calls.filter(x=>x.method==='sendSticker').length,0);
});

test('zero-Stars payment simulation: pre-checkout rejects buyer, price, and currency mismatch',async()=>{
 const f=fixture();
 await f.flow.handle(f.msg(81,'/start buy_'+productId));
 await f.flow.handle(f.cb(81,'sale:accept'));
 await f.flow.handle(f.cb(81,'sale:pay'));
 const cases=[
  {id:'wrong-buyer',from:{id:82},currency:'XTR',total_amount:50},
  {id:'wrong-price',from:{id:81},currency:'XTR',total_amount:51},
  {id:'wrong-currency',from:{id:81},currency:'USD',total_amount:50}
 ];
 for(const query of cases){
  const result=await f.flow.payments({pre_checkout_query:query});
  assert.equal(result.preCheckoutApproved,false);
  const reply=f.calls.find(x=>x.method==='answerPreCheckoutQuery'&&x.args.pre_checkout_query_id===query.id);
  assert.equal(reply.args.ok,false);
  assert.match(reply.args.error_message,/注文内容を確認できません/);
 }
 assert.equal(f.calls.filter(x=>x.method==='sendSticker').length,0);
 assert.equal(f.invoiceCount,1);
});

test('zero-Stars payment simulation: paid entitlement redelivery never raises a second invoice',async()=>{
 const f=fixture();
 await f.flow.handle(f.msg(81,'/start buy_'+productId));
 await f.flow.handle(f.cb(81,'sale:accept'));
 await f.flow.handle(f.cb(81,'sale:pay'));
 const payment={invoice_payload:'stk:'+orderId,currency:'XTR',
  total_amount:50,telegram_payment_charge_id:'test-xtr-one-charge'};
 await f.flow.payments({update_id:509,message:{
  chat:{id:81,type:'private'},from:{id:81},message_id:401,successful_payment:payment}});
 assert.equal(f.state(81).screen,'sticker_sale_delivery');
 assert.equal(f.invoiceCount,1);
 const first=f.calls.filter(x=>x.method==='sendSticker').length;
 assert.equal(first,2);
 await f.flow.handle(f.cb(81,'sale:redeliver'));
 assert.equal(f.state(81).screen,'sticker_sale_delivery');
 // This fixture returns a durable second delivery attempt and no additional
 // charge; a real PostgreSQL test verifies the attempt rows separately.
 assert.equal(f.invoiceCount,1);
 assert.equal(f.calls.filter(x=>x.method==='sendInvoice').length,1);
});

test('native protected preview pages and purchase link, verified payment only grants registration',async()=>{
 const product={product_id:productId,title:'Demo pack',price_stars:50,version:1,status:'published',
   pack_name:'demo_by_CreateVdobot',kind:'regular',items:[{file_id:'file1',file_unique_id:'u1'},{file_id:'file2',file_unique_id:'u2'}]};
 const panels=[],calls=[],previews=[];
 let session={revision:1,screen:'home',screenMessageId:301},phase='none',paid=false,link=null;
 const nativeApi=async(method,args)=>{
   calls.push({method,args});
   if(method==='createInvoiceLink')return 'https://t.me/$native_test';
   if(method==='getStickerSet')return {name:product.pack_name,sticker_type:'regular',stickers:product.items};
   return true;
 };
 const salesStore={
   getPublished:async()=>product,
   getOrderForProduct:async()=>phase==='none'?null:{order_id:orderId,invoice_state:phase,invoice_url:link},
   reserveOrder:async args=>{assert.equal(args.deferTerms,true);if(phase==='none')phase='prepared';return {order_id:orderId,invoice_state:phase,invoice_url:link};},
   startInvoice:async()=>{assert.equal(phase,'prepared');phase='sending';return {price_stars:50};},
   invoiceLinkReady:async(_id,_buyer,url)=>{phase='link_ready';link=url;},
   invoiceUnknown:async()=>{phase='unknown';},
   listPublished:async()=>[product],
   capturePayment:async()=>{const duplicate=paid;paid=true;phase='paid';return {orderId,duplicate};},
   getPaidOrder:async(id,buyer)=>paid&&id===orderId&&buyer===81?{...product,order_id:orderId}:null
 };
 const flow=createStickerSalesFlow({api:nativeApi,salesStore,
   sessionStore:{read:async()=>session,write:async(_user,rev,next)=>{assert.equal(rev,session.revision);session=next;},setScreen:async(_u,_r,id)=>{session.screenMessageId=id;}},
   screenTransport:{show:async(_u,_id,panel)=>{panels.push(panel);return {messageId:301};}},
   packInventory:{getOwnedPack:async()=>null},publishSnapshot:async()=>{},
   previewMedia:async({index})=>{previews.push(index);return {type:index?'animation':'photo',bytes:new Uint8Array([1])};}
 });
 const cb=action=>({callback_query:{id:'q',from:{id:81},data:action+'|r'+session.revision,message:{chat:{id:81,type:'private'},message_id:301}}});
 await flow.openOffer(81,productId);
 assert.deepEqual(panels.at(-1).reply_markup.inline_keyboard.map(row=>row.map(b=>b.text)),[['⬅️','⭐ 購入','➡️'],['パック一覧へ戻る']]);
 assert.equal(panels.at(-1).reply_markup.inline_keyboard[0][1].url,'https://t.me/$native_test');
 assert.doesNotMatch(JSON.stringify(panels.at(-1).reply_markup),/addstickers|addemoji/);
 assert.equal(panels.at(-1).stickerSalePreview.type,'photo');
 assert.equal(panels.at(-1).text,'🎨 Demo pack\nプレビュー：1 / 2\n販売価格：50 ⭐');
 await flow.handle(cb('sale:preview_next'));
 assert.equal(panels.at(-1).editStickerSalePreview,true);
 assert.equal(panels.at(-1).stickerSalePreview.type,'animation');
 await flow.handle(cb('sale:preview_prev'));
 assert.deepEqual(previews,[0,1,0]);
 assert.equal(calls.filter(c=>c.method==='createInvoiceLink').length,1);
 assert.equal(calls.filter(c=>c.method==='sendSticker'||c.method==='sendInvoice').length,0);
 await flow.handle(cb('sale:catalog'));
 assert.equal(session.screen,'sticker_sale_catalog');
 await flow.handle(cb('sale:catalog_pick:0'));
 assert.equal(calls.filter(c=>c.method==='createInvoiceLink').length,1);
 const payment={invoice_payload:'stk:'+orderId,currency:'XTR',total_amount:50,telegram_payment_charge_id:'ci_test'};
 await flow.payments({update_id:1,message:{chat:{id:81,type:'private'},from:{id:81},successful_payment:payment}});
 assert.equal(session.screen,'sticker_sale_complete');
 assert.equal(panels.at(-1).reply_markup.inline_keyboard[0][0].url,'https://t.me/addstickers/'+product.pack_name);
 assert.equal(panels.at(-1).text,'✅ 購入が完了しました！\n\n🎨 Demo pack\n📦 収録数：2個\n⭐ お支払い：50 Stars\n\n下のボタンからステッカーパックを登録してご利用ください。');
 assert.deepEqual(panels.at(-1).reply_markup.inline_keyboard.map(row=>row.map(b=>b.text)),[['➕ ステッカーパックを登録'],['パック一覧へ戻る']]);
 assert.equal(calls.filter(c=>c.method==='sendSticker').length,0);
 await flow.openOffer(81,productId);
 assert.equal(session.screen,'sticker_sale_complete');
 assert.equal(calls.filter(c=>c.method==='createInvoiceLink').length,1);
});
