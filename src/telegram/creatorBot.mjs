import { handleMenuUpdate } from './menuPanel.mjs';
import { createCreatorWizard } from './creatorWizard.mjs';

/**
 * The VideoBot update router composes the EXISTING top-menu handler and the
 * creator-specific wizard. It does not replace GATE/MPB/Topic verification.
 * It is an injectable offline-compatible handler, NOT a webhook or poller.
 */
export function createCreatorBotUpdateHandler(options={}) {
  const wizard=createCreatorWizard(options);
  async function route(update) {
    // Invoice pre-checkout must be approved/rejected promptly.
    if(update?.pre_checkout_query){
      if(typeof update.pre_checkout_query.invoice_payload==='string'&&
         update.pre_checkout_query.invoice_payload.startsWith('vid:')){
        if(typeof options.videoInvoiceHandler!=='function')throw Error('VIDEO_INVOICE_HANDLER_MISSING');
        return options.videoInvoiceHandler(update);
      }
      if(typeof options.stickerSalesPayments!=='function')
        throw Error('STICKER_SALE_PAYMENT_OWNER_MISSING');
      return options.stickerSalesPayments(update);
    }
    // Paid-media purchase updates have no DM message envelope. They are not
    // ordinary creator input and must never be counted without transaction proof.
    if (update?.purchased_paid_media) {
      const payload=update.purchased_paid_media.paid_media_payload;
      // A sticker-photo purchase is owned by the sticker ledger, never
      // by paid-video listings or the video fee ledger.
      if(typeof payload==='string'&&/^stkmedia_sp_[a-f0-9]{24}$/.test(payload)){
        if(typeof options.stickerPaidPhotoPurchase!=='function')
          throw Error('STICKER_PAID_PHOTO_PURCHASE_OWNER_MISSING');
        return options.stickerPaidPhotoPurchase(update);
      }
      if (typeof options.starsLedger?.confirmPurchase !== 'function')
        throw new Error('verified Stars receipt ledger unavailable');
      const receipt=await options.starsLedger.confirmPurchase(update);
      return {handled:true,purchaseRecorded:receipt?.recorded===true,duplicate:receipt?.duplicate===true};
    }
    const message=update?.message;
    if(message?.successful_payment){
      if(typeof message.successful_payment.invoice_payload==='string'&&
         message.successful_payment.invoice_payload.startsWith('vid:')){
        if(typeof options.videoInvoiceHandler!=='function')throw Error('VIDEO_INVOICE_HANDLER_MISSING');
        return options.videoInvoiceHandler(update);
      }
      if(typeof options.stickerSalesPayments!=='function')
        throw Error('STICKER_SALE_PAYMENT_OWNER_MISSING');
      return options.stickerSalesPayments(update);
    }
    if(update?.callback_query?.data?.startsWith('vid:buy:')){
      if(typeof options.videoInvoiceHandler!=='function')throw Error('VIDEO_INVOICE_HANDLER_MISSING');
      return options.videoInvoiceHandler(update);
    }
    if(update?.callback_query?.data?.startsWith('stkpage:')&&typeof options.stickerTopicPreview==='function')return options.stickerTopicPreview(update);
    if (message && message.chat?.type !== 'private') return {handled:false};
    if (update?.callback_query && update.callback_query.message?.chat?.type !== 'private') return {handled:false};
    // Old navigation messages cannot become the active screen again. Only
    // retire the exact verified bot-owned callback, never buyer receipts.
    const cb=update?.callback_query,cm=cb?.message;
    if(options.dmCleanup&&cm?.chat?.type==='private'&&cm.chat.id===cb.from?.id&&
       cm.from?.is_bot===true&&String(cm.from.username??'').toLowerCase()==='createvdobot'&&
       /^(?:menu:|edit:|entry:|review:|preview:|video:|sticker:|pk:|sales:)/.test(cb.data??'')){
      const current=await options.sessionStore.read(cm.chat.id);
      if(current?.screenMessageId&&cm.message_id!==current.screenMessageId){
        await options.api('answerCallbackQuery',{callback_query_id:cb.id});
        await options.dmCleanup.retire(cm.chat.id,cm.message_id,'screen');
        return {handled:true,staleButton:true};
      }
    }
    if(message?.chat?.type==='private' &&
       typeof message.text==='string' &&
       /^\/start(?:@[A-Za-z0-9_]+)?(?:\s|$)/.test(message.text)) {
      // A paid-sticker offer or one-time gift is an explicit sales deep
      // link. Route it before a dormant sticker media-input screen so that
      // recipients need not cancel their unrelated draft to claim the gift.
      // The sales handler itself preserves unresolved registration locks.
      if(/^\/start(?:@[A-Za-z0-9_]+)?\s+(?:buy_sp_[a-f0-9]{24}|claim_sp_[a-f0-9]{24}|gift_[A-Za-z0-9_-]{32})$/
          .test(message.text.trim())&&typeof options.stickerSalesHandler==='function'){
        const sale=await options.stickerSalesHandler(update);
        if(sale?.handled)return sale;
      }
      // A purchased-video offer enters through a button deep link. Route it
      // before generic sticker /start handling, which can absorb the update.
      if(/^\/start(?:@[A-Za-z0-9_]+)?\s+vid_[A-Za-z0-9_-]{1,40}_r[1-9][0-9]*$/.test(message.text.trim())){
        if(typeof options.videoInvoiceHandler!=='function')throw Error('VIDEO_INVOICE_HANDLER_MISSING');
        return options.videoInvoiceHandler(update);
      }
      const inlineEdit=/^\/start(?:@[A-Za-z0-9_]+)?\s+ved_(title|description|paidVideo|thumbnail|sample|price)_r([1-9][0-9]*)$/
        .exec(message.text.trim());
      if(inlineEdit)return wizard.openTextEdit(update,inlineEdit[1],Number(inlineEdit[2]));
      const videoEdit=/^\/start(?:@[A-Za-z0-9_]+)?\s+ved_video_([A-Za-z0-9_-]{1,40})_r([1-9][0-9]*)$/
        .exec(message.text.trim());
      if(videoEdit)return wizard.openOwnedVideo(update,videoEdit[1],Number(videoEdit[2]));
      // The sticker wizard owns unresolved registrations even when a user
      // reopens the generic /start; it must run before the video home page.
      if(typeof options.stickerHandler==='function') {
        const sticker=await options.stickerHandler(update);
        if(sticker?.handled)return sticker;
      }
      if(typeof options.stickerSalesHandler==='function') {
        const sales=await options.stickerSalesHandler(update);
        if(sales?.handled)return sales;
      }
      if(typeof options.videoInvoiceHandler==='function'){
        const invoice=await options.videoInvoiceHandler(update);
        if(invoice?.handled)return invoice;
      }
      // Existing video deep links enter the existing video menu directly.
      // Generic /start now uses the shared video/sticker selector.
      if(/^\/start(?:@[A-Za-z0-9_]+)?\s+video$/.test(message.text.trim()))
        return wizard.openVideoMenu(update);
      return wizard.openHome(update);
    }
    // Sticker-specific private updates share the durable DM screen/session but
    // must not be parsed by the paid-video wizard or sales ledger.
    if(typeof options.stickerHandler==='function') {
      const sticker=await options.stickerHandler(update);
      if(sticker?.handled===true)return sticker;
    }
    if(typeof options.stickerSalesHandler==='function'){
      const sales=await options.stickerSalesHandler(update);
      if(sales?.handled===true)return sales;
    }
    let creatorResult;
    try {
      creatorResult=await wizard.handle(update);
    } catch(error) {
      // Old keyboard revisions and screens are routine Telegram navigation,
      // not a payment or delivery failure. The wizard already acknowledged
      // their callback before checking the stored revision. Never lock the
      // entire webhook update as "needs_reconcile" for a stale tap.
      const harmless=new Set([
        'STALE_CREATOR_BUTTON','CREATOR_SCREEN_STALE','VIDEO_SCREEN_STALE',
        'SALES_SCREEN_STALE','CREATOR_NOT_IN_REVIEW'
      ]);
      if(update?.callback_query&&harmless.has(error?.message))
        return {handled:true,staleButton:true};
      throw error;
    }
    if(creatorResult?.handled)return creatorResult;
    if(update?.callback_query?.data?.startsWith('menu:')){
      // The composed runtime has one menu owner. Never fall through to
      // legacy direct sends/edits that are not registered in the lifecycle.
      if(options.dmCleanup){await options.api('answerCallbackQuery',{callback_query_id:update.callback_query.id});return {handled:true,staleButton:true};}
      return handleMenuUpdate({api:options.api,update});
    }
    return {handled:false};
  }
  return async function handleCreatorBotUpdate(update){
    const m=update?.message;
    // Telegram creates an incoming /start for text deep links. Never ask the
    // user to type it, and clean it even for stale links or failed navigation.
    const cleanup=m?.chat?.type==='private'&&Number.isSafeInteger(m.chat.id)&&m.chat.id>0&&m.from?.id===m.chat.id&&Number.isSafeInteger(m.message_id)&&m.message_id>0&&/^\/start(?:@[A-Za-z0-9_]+)?(?:\s|$)/.test(String(m.text??'').trim());
    if(options.dmCleanup){
      await options.dmCleanup.consumeCommand(update);
      return route(update);
    }
    try{return await route(update);}finally{
      if(cleanup&&typeof options.api==='function')await options.api('deleteMessage',{chat_id:m.chat.id,message_id:m.message_id}).catch(()=>{});
    }
  };
}
