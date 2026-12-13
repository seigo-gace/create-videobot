import { menuPage } from './menuPanel.mjs';
import { openCreatorEditor, editCreatorDraft, creatorEditorPanel, creatorDescriptionPanel, creatorReviewPanel, myVideosPanel, videoInfoPanel, creatorFieldPanel, CREATOR_TERMS_VERSION } from './creatorUi.mjs';
import { randomUUID } from 'node:crypto';
import {salesOverviewPanel,salesWithdrawalPanel,salesHistoryPanel} from './salesPanel.mjs';

function privateUser(update) {
  const message=update?.message??update?.callback_query?.message;
  const from=update?.callback_query?.from??update?.message?.from;
  if(!message || message.chat?.type!=='private' || !Number.isSafeInteger(message.chat.id) ||
     message.chat.id<=0 || from?.id!==message.chat.id)
    throw new Error('PRIVATE_OWNER_REQUIRED');
  return {ownerId:message.chat.id,messageId:message.message_id};
}
function requireFunctions(store,names) {
  for(const name of names) if(typeof store?.[name]!=='function')throw new Error('session store missing '+name);
}
function validateRevision(action,session) {
  const m=/^(.*)\|r([1-9][0-9]*)$/.exec(action||'');
  if(!m || !session || Number(m[2])!==session.revision)throw new Error('STALE_CREATOR_BUTTON');
  return m[1];
}
function expectSession(session,screenMessageId) {
  if(!session?.draft || session.screenMessageId!==screenMessageId)throw new Error('CREATOR_SCREEN_STALE');
}
function safePreviewFailure(error) {
  const message=String(error instanceof Error?error.message:'');
  if(/file exceeds Bot API download limit|download exceeds configured limit|file is too big/i.test(message))
    return '⚠️ 動画がBot APIの20MB取得上限を超えています。元動画は保持していますが、現在の取得方式ではサムネとサンプルを生成できません。';
  if(/video too short|invalid video duration|invalid sample length/i.test(message))
    return '⚠️ 動画が短すぎる、または再生時間を確認できないため、無料サンプルを生成できませんでした。';
  if(/download failed|file path invalid|getFile|ETELEGRAM|timeout|fetch failed/i.test(message))
    return '⚠️ Telegramから動画を取得できませんでした。動画を保持したまま再試行できます。';
  if(/ffmpeg|ffprobe|thumbnail not generated|sample|spawn|invalid data found|conversion/i.test(message))
    return '⚠️ 動画の変換処理に失敗しました。元動画を保持しています。';
  if(/upload|sendPhoto|sendVideo|storage/i.test(message))
    return '⚠️ 自動生成した素材をTelegramへ登録できませんでした。元動画は保持しています。';
  return '⚠️ サムネ・サンプルの自動生成に失敗しました。元動画は保持されています。';
}
function statusPanel(draft,rev,extra='',screen='editor') {
  const p=creatorEditorPanel(draft,rev,screen);
  return {...p,text:p.text+(extra?'\n\n'+extra:'')};
}
/**
 * Connects VideoBot-specific draft actions to the EXISTING shared DM screen
 * transport contract. screenTransport.show owns edit/fallback/delete-old as
 * implemented by GateApp-Bot PR#11; VideoBot does not clone its transport.
 * sessionStore owns durable optimistic CAS, must not use GATE admin sessions.
 */
export function createCreatorWizard({api,sessionStore,screenTransport,listingStore,mediaProcessor,publishListing,salesProvider,dmCleanup,canSetStars=async()=>true,termsUrl=process.env.CREATEVDOBOT_TERMS_URL||''}={}) {
  if(typeof api!=='function'||typeof screenTransport?.show!=='function')
    throw new Error('trusted Telegram/screen transport unavailable');
  requireFunctions(sessionStore,['read','write','setScreen']);
  const verifiedTermsUrl=typeof termsUrl==='string'&&/^https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9/_-]+\.html$/.test(termsUrl);
  const reviewPanel=(draft,revision,note='')=>creatorReviewPanel(draft,revision,note,termsUrl);
  if(typeof listingStore?.listByOwner!=='function'||typeof listingStore?.getOwned!=='function')
    throw new Error('owner listing source required');

  async function persistAndRender(ownerId,old,patch,panel,{verifiedResolution=false,acceptedInputId=null}={}) {
    const expected=old?.revision??0;
    // Never let an unrelated menu screen discard an ambiguous Stars
    // publication result. Only the verified reconciliation owner may
    // clear that lock; ordinary UI navigation must preserve it.
    const next={...patch,revision:expected+1,
      ...(['needs_reconcile','in_progress'].includes(old?.publishing)&&!verifiedResolution?{
        publishing:patch.publishing==='needs_reconcile'?'needs_reconcile':old.publishing,
        pendingVideoDraft:patch.pendingVideoDraft??old.pendingVideoDraft??null
      }:{})};
    const drawn=typeof panel==='function'?panel(next.revision):panel;
    if(next.draft&&!(await canSetStars(ownerId))){
      if(Array.isArray(drawn.entities))drawn.entities=drawn.entities.filter(e=>!e.url?.includes('start=ved_price_'));
      if(typeof drawn.text==='string')drawn.text=drawn.text.replace('［編集］ 価格：','［停止］ 価格：').replace('［未登録］ 価格：','［停止中］ 価格：');
    }
    // Keep the editable text screen visually attached to the owner's album preview.
    if(['editor','description'].includes(next.screen) &&
       Number.isSafeInteger(next.previewMessageId) && next.previewMessageId>0)
      drawn.replyToMessageId=next.previewMessageId;
    if(next.screen==='editor'&&
       Number.isSafeInteger(next.albumMessageId)&&next.albumMessageId>0 &&
       drawn.text.length<=1024)
      drawn.albumMessageId=next.albumMessageId;
    await sessionStore.write(ownerId,expected,next);
    // Consume only the validated input after its durable state write and
    // before the updated editor is visible. Failed deletion remains queued
    // by the existing cleanup owner; never replay conversion or input.
    if(dmCleanup&&Number.isSafeInteger(acceptedInputId)&&acceptedInputId>0)
      await dmCleanup.retire(ownerId,acceptedInputId);
    // A text message cannot gain a reply-to-album relation through editMessageText.
    // After the first upload, create one replacement screen replying to the album.
    const firstAlbumScreen=Number.isSafeInteger(next.previewMessageId) &&
      next.previewMessageId>0 && next.previewMessageId!==old?.previewMessageId &&
      ['description','editor'].includes(next.screen);
    // Editing a field must not turn the album's last video into a text
    // screen or delete it as a fallback. Keep album messages as the
    // owner's visual preview; a field-only screen is a separate message.
    const albumToField=next.screen==='field' &&
      Number.isSafeInteger(old?.albumMessageId) &&
      old.screenMessageId===old.albumMessageId;
    // Do not try to edit a former media-group item into the new text-only
    // upload prompt. A new post must not attach to the prior album.
    const albumToFresh=next.screen==='await_video' &&
      Number.isSafeInteger(old?.albumMessageId) &&
      old.albumMessageId===old.screenMessageId;
    const previousScreenId=(albumToField||albumToFresh)?null:
      (patch.screenMessageId??old?.screenMessageId);
    const result=await screenTransport.show(ownerId,firstAlbumScreen?null:previousScreenId,drawn);
    if(!dmCleanup&&firstAlbumScreen && Number.isSafeInteger(previousScreenId) && previousScreenId>0 &&
       previousScreenId!==result.messageId)
      await api('deleteMessage',{chat_id:ownerId,message_id:previousScreenId}).catch(()=>{});
    if(!Number.isSafeInteger(result?.messageId)||result.messageId<=0)throw new Error('WIZARD_SCREEN_UNKNOWN');
    if(result.messageId!==next.screenMessageId)
      await sessionStore.setScreen(ownerId,next.revision,result.messageId);
    return {handled:true,revision:next.revision,messageId:result.messageId};
  }
  async function openHome(update) {
    const {ownerId}=privateUser(update);
    const old=await sessionStore.read(ownerId);
    // /start is a navigation action, not a new Bot conversation.
    // Reuse the current private Bot message and preserve any unresolved
    // paid-media publication lock. Do not reset the creator's owned draft.
    return persistAndRender(ownerId,old,{
      ...old,draft:old?.draft??null,waiting:null,screen:'home'
    },menuPage('home'));
  }
  async function openVideoMenu(update) {
    const {ownerId}=privateUser(update);
    const old=await sessionStore.read(ownerId);
    const items=await listingStore.listByOwner(ownerId);
    return persistAndRender(ownerId,old,{
      ...old,screen:'my_videos',page:0,waiting:null
    },rev=>myVideosPanel({sellerId:String(ownerId),listings:items,page:0,revision:rev}));
  }
  /** Telegram deep links from the inline [編集] text, owner/revision scoped.
   * No pre-registration edit link exists. Old/forwarded links cannot mutate
   * another owner, a replaced screen, or a completed publication.
   */
  async function openTextEdit(update,field,linkRevision) {
    const {ownerId,messageId}=privateUser(update);
    const old=await sessionStore.read(ownerId);
    const fields=old?.draft?.publishedEdit?['title','description']:['title','description','price','paidVideo','thumbnail','sample'];
    if(!fields.includes(field) || !Number.isSafeInteger(linkRevision) ||
      linkRevision<1 || old?.revision!==linkRevision ||
      old?.screen!=='editor' || !old?.draft ||
      !Number.isSafeInteger(old.screenMessageId) || old.screenMessageId<=0)
      return {handled:true,staleTextLink:true};
    const draft=old.draft;
    const registered=!!draft.paidVideo && !!draft.title;
    if(!registered)return {handled:true,staleTextLink:true};
    const isPrice=field==='price';
    if(isPrice&&!(await canSetStars(ownerId)))return persistAndRender(ownerId,old,{...old,screen:'editor',waiting:null,field:null},rev=>statusPanel(draft,rev,'現在、Stars価格は設定できません。'));
    const patch={...old,screen:'field',field,waiting:isPrice?null:field};
    const result=await persistAndRender(ownerId,old,patch,rev=>creatorFieldPanel(draft,field,rev));
    // Telegram deep link generates a /start message; remove only that message.
    if(!dmCleanup)await api('deleteMessage',{chat_id:ownerId,message_id:messageId}).catch(()=>{});
    return result;
  }

  async function openOwnedVideo(update,listingId,linkRevision) {
    const {ownerId,messageId}=privateUser(update);
    const old=await sessionStore.read(ownerId);
    if(!old || old.revision!==linkRevision || old.screen!=='my_videos')
      return {handled:true,staleTextLink:true};
    const owned=await listingStore.getOwned(ownerId,listingId);
    if(!owned||owned.status==='removed')return {handled:true,staleTextLink:true};
    const draft=openCreatorEditor({sellerId:String(ownerId),existing:owned});
    const result=await persistAndRender(ownerId,old,{...old,draft,originalDraft:draft,screen:'editor',waiting:null,field:null,previewMessageId:null,albumMessageId:null},
      rev=>statusPanel(draft,rev));
    if(!dmCleanup)await api('deleteMessage',{chat_id:ownerId,message_id:messageId}).catch(()=>{});
    return result;
  }

  async function registerVideo(ownerId,old,draft) {
        if(draft.priceStars!=null&&!(await canSetStars(ownerId))){
          const free=editCreatorDraft(draft,{type:'clearPrice'});
          return persistAndRender(ownerId,old,{...old,draft:free,screen:'review',waiting:null},rev=>reviewPanel(free,rev,'Stars価格設定は一時停止中です。無料投稿としてご確認ください。'));
        }

        if(['needs_reconcile','in_progress'].includes(old.publishing))throw new Error('PUBLISH_NEEDS_RECONCILE');
        const valid=draft.mode==='create'&&!!draft.thumbnail?.secondFileId&&!!draft.sample&&!!draft.paidVideo&&
          !!draft.title&&(draft.priceStars==null||Number.isSafeInteger(draft.priceStars)&&draft.priceStars>=1&&draft.priceStars<=25000)&&
          draft.rightsVerified===true&&draft.adultConsentVerified===true&&
          draft.feeTermsAccepted===true&&draft.termsVersion===CREATOR_TERMS_VERSION&&
           typeof draft.termsAcceptedAt==='string'&&draft.termsUrl===termsUrl&&verifiedTermsUrl;
        if(!valid)return persistAndRender(ownerId,old,{...old,draft},
          rev=>old.screen==='review'
            ?reviewPanel(draft,rev,'未登録項目と権利の確認を完了してください。')
            :statusPanel(draft,rev,'⚠️ 本編・サムネ・サンプルを登録してから［登録］してください。'));
        if(typeof publishListing!=='function' ||
          typeof listingStore?.createDraft!=='function' ||
          typeof listingStore?.updateDraft!=='function' ||
          typeof listingStore?.markPublished!=='function')
          return persistAndRender(ownerId,old,{...old,draft},
            rev=>old.screen==='review'
              ?reviewPanel(draft,rev,'公開用の既存GATE・Topic・売上DB接続はまだ検証されていません。投稿は行われません。')
              :statusPanel(draft,rev,'⚠️ 公開先と売上DBの接続が未確認です。投稿は行われていません。'));
        const pending=old.pendingVideoDraft;
        if(typeof listingStore.findUnresolvedRegistration==='function'){
          let unresolved;
          try{unresolved=await listingStore.findUnresolvedRegistration(ownerId,draft.paidVideo.fileId);}
          catch{return persistAndRender(ownerId,old,{...old,draft,screen:'review',waiting:null},
            rev=>reviewPanel(draft,rev,'⚠️ 登録記録を確認できません。投稿は実行していません。'));}
          if(unresolved)return persistAndRender(ownerId,old,{...old,draft,screen:'review',waiting:null},
            rev=>reviewPanel(draft,rev,'⚠️ 同じ動画の以前の投稿結果が未確認です。新規登録・再投稿は行っていません。'));
        }
        // Persist the chosen identity BEFORE the first database insert or
        // external send. Even a restart cannot turn this into another ID.
        const reservedId=pending?.listingId??randomUUID();
        const reservation={...old,draft,revision:old.revision+1,publishing:'in_progress',
          pendingVideoDraft:{listingId:reservedId,revision:pending?.revision??0}};
        await sessionStore.write(ownerId,old.revision,reservation);
        let stored=null;
        let failureStage='draft_save';
        try {
          // The price and 30% deduction are shown beside the final 登録 button.
          // Explicit tapping of 登録 records fee
          // acceptance; no extra button or user command is introduced.
          const acceptedDraft=draft;
          // Reuse the persisted draft after a proven pre-send denial.
          stored=draft.mode==='edit'
            ? await listingStore.updateDraft(ownerId,draft.listingId,draft.revision,acceptedDraft)
            : pending?.listingId&&pending.revision>=1
              ? await listingStore.updateDraft(ownerId,pending.listingId,pending.revision,acceptedDraft)
              : await listingStore.createDraft(ownerId,reservedId,acceptedDraft);
          failureStage='delivery';
          const published=await publishListing({
            ...stored,ownerConfirmedPublish:true,
            rightsVerified:draft.rightsVerified,
            adultConsentVerified:draft.adultConsentVerified
          });
          if(published?.posted!==true || !Number.isSafeInteger(published.paidMessageId))
            throw new Error('publication not confirmed');
          failureStage='receipt_save';
          await listingStore.markPublished(ownerId,stored.id,stored.revision,published);
          // The publication transaction is complete here; DM rendering is a separate outcome.
        } catch(e) {
          const current=await sessionStore.read(ownerId);
          const pending=stored&&draft.mode==='create'
            ?{listingId:stored.id,revision:stored.revision}
            :current.pendingVideoDraft??null;
          if(e?.code==='VIDEO_PUBLICATION_PRE_SEND_REJECTED'&&stored){
            return persistAndRender(ownerId,current,{
              ...current,publishing:null,waiting:null,screen:'review',draft,
              pendingVideoDraft:pending
            },rev=>reviewPanel(draft,rev,
              '⚠️ 公開先または投稿審査を確認できないため、Telegramへ投稿していません。下書きは保存済みです。設定の復旧後、同じ下書きから投稿できます。'),{verifiedResolution:true});
          }
          return persistAndRender(ownerId,current,{
            ...current,publishing:'needs_reconcile',waiting:null,
            screen:'review',draft,pendingVideoDraft:pending
          },rev=>reviewPanel(draft,rev,
            '⚠️ 登録完了は確認できません。'+({
              draft_save:'登録情報の保存結果を確認できません。投稿処理には進んでいません。',
              delivery:'投稿先への送信結果を確認できません。',
              receipt_save:'送信応答は取得しましたが、投稿完了記録の保存結果を確認できません。'
            }[failureStage])+'重複投稿を防止するため、再投稿しません。'));
        }
        // A Telegram confirmation-screen failure does not undo the confirmed
        // publication or create another sale. Preserve the durable outcome.
        try{
          const current=await sessionStore.read(ownerId);
          const items=await listingStore.listByOwner(ownerId);
          return await persistAndRender(ownerId,current,{...current,draft:null,
            screen:'my_videos',page:0,publishing:null,waiting:null,pendingVideoDraft:null},
            rev=>myVideosPanel({sellerId:String(ownerId),listings:items,page:0,
              revision:rev,notice:'新規動画を登録しました。トピックへの投稿も完了しました。',
              updatedId:stored.id}),{verifiedResolution:true});
        }catch{
          return {handled:true,publicationRecorded:true,screenDelivery:'not_confirmed'};
        }
  }

  async function handleCallback(update) {
    const {ownerId,messageId}=privateUser(update);
    const cb=update.callback_query;
    if(typeof cb.id!=='string'||!cb.id)throw new Error('invalid callback');
    await api('answerCallbackQuery',{callback_query_id:cb.id});
    const code=cb.data??'';
    const old=await sessionStore.read(ownerId);
    // Older bot screens can remain visible after a deployment. If the owner
    // taps an obsolete video-editor control, recover the current durable
    // draft instead of silently swallowing a stale-screen rejection.
    const legacyEditorTap=/^edit:(?:price|back)(?:\|r[1-9][0-9]*)?$/.test(code);
    const actionRevision=/\|r([1-9][0-9]*)$/.exec(code);
    const oldScreen=old?.screenMessageId!==messageId ||
      (actionRevision && Number(actionRevision[1])!==old?.revision);
    if((code.startsWith('entry:register') || code.startsWith('edit:cancel')) &&
       old?.draft?.paidVideo && oldScreen) {
      // Obsolete destructive/publishing buttons can never execute the old
      // action. Refresh the saved draft and require a fresh explicit tap.
      return persistAndRender(ownerId,old,{
        ...old,screen:'editor',waiting:null
      },rev=>statusPanel(old.draft,rev,
        '前の画面のボタンでした。現在の登録内容を表示しました。もう一度選択してください。'));
    }
    if(legacyEditorTap && old?.draft?.paidVideo && oldScreen) {
      const recovered=(!old.draft.thumbnail?.secondFileId||!old.draft.sample)
        ?await autoPreview(ownerId,old.draft)
        :{draft:old.draft,warning:'',previewMessageId:old.previewMessageId??null};
      return persistAndRender(ownerId,old,{
        ...old,screen:'editor',waiting:null,draft:recovered.draft,
        previewMessageId:recovered.previewMessageId??old.previewMessageId??null
      },rev=>statusPanel(recovered.draft,rev,recovered.warning));
    }
    if(code==='menu:video') {
      const items=await listingStore.listByOwner(ownerId);
      return persistAndRender(ownerId,old,{
        ...old,screenMessageId:messageId,screen:'my_videos',page:0,waiting:null
      },rev=>myVideosPanel({sellerId:String(ownerId),listings:items,page:0,revision:rev}));
    }
    if(/^menu:listing(?:\|r[1-9][0-9]*)?$/.test(code)) {
      if(code!=='menu:listing')validateRevision(code,old);
      // A former publication can have reached Telegram despite a failed
      // client response. Never clear its duplicate-send guard on navigation.
      // Only a product marked published by the receipt-gated markPublished()
      // operation proves the old pending send has already been completed.
      let resolvedPrevious=false,detachedHistorical=false;
      if(['needs_reconcile','in_progress'].includes(old?.publishing)){
        const pending=old.pendingVideoDraft;
        if(pending?.listingId&&Number.isSafeInteger(pending.revision)){
          try{
            const posted=await listingStore.getOwned(ownerId,pending.listingId);
            resolvedPrevious=posted?.status==='published' &&
              Number.isSafeInteger(posted.revision)&&posted.revision>pending.revision;
          }catch{/* Unknown owner/ledger state must remain locked. */}
        }
        // A legacy session can retain a global lock but have neither its
        // draft nor its reference. The historical receipt must remain
        // untouched. Detach only that orphaned session lock after proving
        // the unknown attempt is already durable, and start a fresh draft.
        if(!resolvedPrevious&&old.publishing==='needs_reconcile'&&!old.draft&&!pending?.listingId&&typeof listingStore.findUnresolvedRegistration==='function'){
          const retained=await listingStore.listByOwner(ownerId);
          detachedHistorical=retained.some(v=>['draft','ready'].includes(v.status)&&v.publicationState==='unconfirmed');
        }
        if(!resolvedPrevious&&!detachedHistorical){
          const items=old.draft?null:await listingStore.listByOwner(ownerId);
          // The terms/review panel requires a valid Stars price. A legacy
          // unresolved draft may have no price yet; render its editor with
          // the explicit reconciliation warning instead of throwing.
          const canReview=old.draft?.priceStars!=null;
          return persistAndRender(ownerId,old,{
            ...old,waiting:null,
            screen:old.draft?(canReview?'review':'editor'):'my_videos'
          },rev=>old.draft
            ?(canReview
              ?reviewPanel(old.draft,rev,'⚠️ 前の投稿結果が未確定です。購入履歴を確認するまで重複登録は行いません。')
              :statusPanel(old.draft,rev,'⚠️ 前の投稿結果が未確定です。購入履歴を確認するまで重複登録は行いません。'))
            :myVideosPanel({sellerId:String(ownerId),
              listings:items,page:0,revision:rev,
              notice:'⚠️ 前の投稿結果を確認中です。購入履歴の照合が必要です。'}));
        }
      }
      // A verified completed old sale is kept in its original listing and
      // purchase ledger. This brand-new product gets no inherited media,
      // listing ID, previews, or unresolved pending-reference.
      const draft=openCreatorEditor({sellerId:String(ownerId)});
      return persistAndRender(ownerId,old,{
        ...old,screenMessageId:messageId,publishing:resolvedPrevious||detachedHistorical?null:old?.publishing??null,
        draft,originalDraft:null,pendingVideoDraft:null,
        previewMessageId:null,albumMessageId:null,
        field:null,detailId:null,deleteId:null,descriptionEntered:false,
        screen:'await_video',waiting:'paidVideo'
      },rev=>statusPanel(draft,rev),{verifiedResolution:resolvedPrevious||detachedHistorical});
    }
    // Both the current and previously emitted versioned Back/Cancel buttons
    // navigate without ever publishing or deleting a product.
    if(/^menu:manage(?:\|r[1-9][0-9]*)?$/.test(code)||/^edit:cancel(?:\|r[1-9][0-9]*)?$/.test(code)) {
      const active=!old||(old.screenMessageId===messageId && (!actionRevision||Number(actionRevision[1])===old.revision));
      const cancelled=active && ['await_video','editor','description','field','review'].includes(old?.screen);
      const preserve=['needs_reconcile','in_progress'].includes(old?.publishing);
      const items=await listingStore.listByOwner(ownerId);
      return persistAndRender(ownerId,old,{...old,screenMessageId:active?messageId:old.screenMessageId,
        screen:'my_videos',page:0,waiting:null,field:null,previewMessageId:null,albumMessageId:null,
        ...(cancelled&&!preserve?{draft:null,originalDraft:null,pendingVideoDraft:null}:{} )},
        rev=>myVideosPanel({sellerId:String(ownerId),listings:items,page:0,revision:rev}));
    }
    if(code==='menu:sales'||code==='menu:home'||code==='menu:purchase') {
      const target=code.slice('menu:'.length);
      const summary=target==='sales'&&typeof salesProvider?.getSummary==='function'
        ? await salesProvider.getSummary(ownerId):null;
      const panel=summary
        ? rev=>salesOverviewPanel(summary,rev)
        :menuPage(target);
      return persistAndRender(ownerId,old,{
        ...old,screenMessageId:messageId,draft:old?.draft??null,waiting:null,
        screen:target
      },panel);
    }
        if(code.startsWith('sales:')||code.startsWith('menu:home|r')) {
      if(old?.screenMessageId!==messageId || !['sales','sales_history','sales_withdrawal'].includes(old?.screen))
        throw new Error('SALES_SCREEN_STALE');
      const action=validateRevision(code,old);
      if(action==='menu:home')return persistAndRender(ownerId,old,
        {...old,screen:'home',waiting:null},menuPage('home'));
      if(typeof salesProvider?.getSummary!=='function')
        throw new Error('verified sales ledger unavailable');
      const summary=await salesProvider.getSummary(ownerId);
      if(['sales:history','sales:history_prev','sales:history_next'].includes(action)) {
        if(typeof salesProvider.getHistory!=='function')throw new Error('sales history unavailable');
        if(action!=='sales:history'&&old.screen!=='sales_history')throw Error('SALES_SCREEN_STALE');
        const page=action==='sales:history'?0:Math.max(0,(old.salesHistoryPage??0)+(action==='sales:history_next'?1:-1));
        const history=await salesProvider.getHistory(ownerId,page);
        return persistAndRender(ownerId,old,{...old,screen:'sales_history',salesHistoryPage:page,waiting:null},
          rev=>salesHistoryPanel(history,rev,page));
      }
      if(action==='sales:withdraw') {
        // Do not enable a third-party Stars transfer based on an ordinary
        // internal balance. The official creator payout path is not verified.
        return persistAndRender(ownerId,old,{...old,screen:'sales_withdrawal',waiting:null},
          rev=>salesWithdrawalPanel({...summary,payoutReady:false},rev));
      }
      if(action==='sales:back')return persistAndRender(ownerId,old,
        {...old,screen:'sales',waiting:null},rev=>salesOverviewPanel(summary,rev));
      throw new Error('UNKNOWN_SALES_ACTION');
    }
    // Old review keyboards survive a deployment. Telegram can deliver their
    // callbacks after the owning session has advanced to another screen.
    // Reconstruct a current owner-only panel, but do NOT publish, delete or
    // approve rights from an obsolete callback.
    if(code.startsWith('review:') && !old?.draft) {
      // A completed publication has no editable draft. Old buttons must
      // respond with the owner's current listing screen, never repeat a sale.
      const items=await listingStore.listByOwner(ownerId);
      return persistAndRender(ownerId,old,{
        ...old,screen:'my_videos',page:0,waiting:null
      },rev=>myVideosPanel({sellerId:String(ownerId),
        listings:items,page:0,revision:rev}));
    }
    if(code.startsWith('review:') && old?.draft) {
      const receivedRevision=/\|r([1-9][0-9]*)$/.exec(code);
      const obsolete=old.screen!=='review' || old.screenMessageId!==messageId ||
        !receivedRevision || Number(receivedRevision[1])!==old.revision;
      if(obsolete) {
        return persistAndRender(ownerId,old,{
          ...old,screen:'review',waiting:null
        },rev=>reviewPanel(old.draft,rev,
          '前の画面のボタンでした。現在の登録内容を表示しました。もう一度選択してください。'));
      }
    }
    if(code.startsWith('entry:')) {
      expectSession(old,messageId);
      const action=validateRevision(code,old);
      if(action==='entry:skip'&&old.screen==='description') {
        return persistAndRender(ownerId,old,
          {...old,screen:'editor',waiting:null,descriptionEntered:true},
          rev=>statusPanel(old.draft,rev));
      }
      if(action==='entry:register'&&old.screen==='editor') {
        if(old.draft.paidVideo&&(!old.draft.thumbnail?.secondFileId||!old.draft.sample)){
          const recovery=await autoPreview(ownerId,old.draft);
          return persistAndRender(ownerId,old,{...old,draft:recovery.draft,previewMessageId:recovery.previewMessageId??old.previewMessageId,albumMessageId:recovery.previewMessageId??old.albumMessageId,waiting:null},rev=>statusPanel(recovery.draft,rev,recovery.warning||'無料サンプルを確認してから投稿してください。'));
        }
        // Publishing is impossible until a separate visible agreement step.
        const draft=old.draft.priceStars!=null&&!(await canSetStars(ownerId))?editCreatorDraft(old.draft,{type:'clearPrice'}):old.draft;
        return persistAndRender(ownerId,old,
          {...old,draft,screen:'review',waiting:null},
          rev=>reviewPanel(draft,rev));
      }
      throw new Error('UNKNOWN_CREATOR_ENTRY_ACTION');
    }
    if(code.startsWith('edit:')) {
      expectSession(old,messageId);
      const action=validateRevision(code,old);
      const draft=old.draft;
      const value=action.slice(5);
      if((value==='price'||value.startsWith('price:')||value==='clear:price')&&!(await canSetStars(ownerId)))
        return persistAndRender(ownerId,old,{...old,screen:'editor',waiting:null,field:null},rev=>statusPanel(draft,rev,'現在、Stars価格は設定できません。'));
      if(draft?.publishedEdit&&!['cancel','return','save','back','title','description','clear:description'].includes(value))
        return persistAndRender(ownerId,old,{...old,screen:'editor',waiting:null,field:null},rev=>statusPanel(draft,rev,'購入済みの価格・素材は保持します。'));
      if(value==='cancel') {
        const items=await listingStore.listByOwner(ownerId);
        return persistAndRender(ownerId,old,{...old,draft:null,originalDraft:null,
          screen:'my_videos',page:0,waiting:null,field:null,pendingVideoDraft:null},
          rev=>myVideosPanel({sellerId:String(ownerId),listings:items,page:0,revision:rev}));
      }
      if(value==='return' && draft?.mode==='edit' &&
         (!draft.dirtyFields || draft.dirtyFields.length===0)) {
        const items=await listingStore.listByOwner(ownerId);
        return persistAndRender(ownerId,old,{...old,draft:null,originalDraft:null,
          screen:'my_videos',page:0,waiting:null},
          rev=>myVideosPanel({sellerId:String(ownerId),listings:items,page:0,revision:rev}));
      }
      if(value==='save' && draft?.mode==='edit' && draft.listingId) {
        if(!(await canSetStars(ownerId))&&draft.priceStars!==old.originalDraft?.priceStars)
          return persistAndRender(ownerId,old,{...old,screen:'editor',waiting:null},rev=>statusPanel(draft,rev,'Stars価格の変更は一時停止中です。'));
        if(!draft.publishedEdit&&typeof listingStore.updateDraft!=='function')throw Error('LISTING_UPDATE_UNAVAILABLE');
        if(!draft.title || !draft.paidVideo)throw Error('INCOMPLETE_VIDEO_EDIT');
        if(['needs_reconcile','in_progress'].includes(old.publishing))
          return persistAndRender(ownerId,old,{...old,screen:'editor',waiting:null},
            rev=>statusPanel(draft,rev,'⚠️ 前の投稿結果を確認中です。変更は実行していません。'));
        let saved;
        if(draft.publishedEdit){
          if(typeof listingStore.updatePublishedMetadata!=='function')throw Error('PUBLISHED_EDITOR_UNAVAILABLE');
          try{saved=await listingStore.updatePublishedMetadata(ownerId,draft.listingId,draft.revision,draft);}
          catch{return persistAndRender(ownerId,old,{...old,screen:'editor',waiting:null},
            rev=>statusPanel(draft,rev,'⚠️ 公開投稿の変更結果を確認できません。下書きは保持しています。'));}
        }else saved=await listingStore.updateDraft(ownerId,draft.listingId,draft.revision,draft);
        const items=await listingStore.listByOwner(ownerId);
        return persistAndRender(ownerId,old,{...old,draft:null,originalDraft:null,
          waiting:null,screen:'my_videos',page:0},
          rev=>myVideosPanel({sellerId:String(ownerId),listings:items,page:0,
            revision:rev,notice:'動画を編集／更新しました。',updatedId:saved.id}));
      }
      if(value==='delete' && draft?.mode==='edit' && draft.listingId) {
        const v=await listingStore.getOwned(ownerId,draft.listingId);
        if(!v)throw Error('LISTING_NOT_OWNED');
        if(v.status==='published'||v.status==='paused')
          return persistAndRender(ownerId,old,{...old,screen:'editor',waiting:null},
            rev=>statusPanel(draft,rev,'⚠️ 購入済み動画は取引履歴保護のため削除できません。'));
        return persistAndRender(ownerId,old,{...old,screen:'delete_confirm',deleteId:v.id,waiting:null},
          rev=>({text:'🗑 登録した動画を削除しますか？\n'+v.title,
            reply_markup:{inline_keyboard:[[
              {text:'🗑 削除する',callback_data:'video:confirmDelete:'+v.id+'|r'+rev},
              {text:'🔙 戻る',callback_data:'video:cancelDelete:'+v.id+'|r'+rev}
            ]]}}));
      }
      if(value.startsWith('clear:') && old.screen==='field') {
        const field=value.slice(6);
        const changed=field==='description'
          ?editCreatorDraft(draft,{type:'descriptionInput',text:''})
          :field==='title'?editCreatorDraft(draft,{type:'clearTitle'})
          :field==='price'?editCreatorDraft(draft,{type:'clearPrice'})
          :field==='thumbnail'||field==='sample'
            ?editCreatorDraft(draft,{type:field==='thumbnail'?'removeThumbnail':'removeSample'})
            :null;
        if(!changed)throw Error('CREATOR_FIELD_DELETE_NOT_ALLOWED');
        return persistAndRender(ownerId,old,{...old,draft:changed,screen:'editor',waiting:null,field:null},
          rev=>statusPanel(changed,rev));
      }
      if(value==='back') {
        // Existing drafts from the former UI can be repaired by returning
        // from Stars settings, without losing their stored main video.
        const recovery=!draft.publishedEdit && draft.paidVideo && (!draft.thumbnail?.secondFileId || !draft.sample)
          ?await autoPreview(ownerId,draft)
          :{draft,warning:'',previewMessageId:old.previewMessageId??null};
        return persistAndRender(ownerId,old,{
          ...old,screen:'editor',waiting:null,draft:recovery.draft,
          previewMessageId:recovery.previewMessageId??old.previewMessageId??null,
          albumMessageId:recovery.previewMessageId??old.albumMessageId??null
        },rev=>statusPanel(recovery.draft,rev,recovery.warning));
      }
      if(value==='price')return persistAndRender(ownerId,old,{...old,screen:'field',field:'price',waiting:null},
        rev=>creatorFieldPanel(draft,'price',rev));
      if(['thumbnail','sample','paidVideo','title','description'].includes(value)&&old.screen==='editor') {
        return persistAndRender(ownerId,old,{...old,screen:'field',field:value,waiting:value},
          rev=>creatorFieldPanel(draft,value,rev));
      }
      if(value==='price:custom') {
        const changed=editCreatorDraft(draft,{type:'custom'});
        return persistAndRender(ownerId,old,{...old,draft:changed,waiting:'customPrice'},
          rev=>creatorFieldPanel(changed,'price',rev));
      }
      if(/^price:(50|100|300|500|1000)$/.test(value)) {
        const changed=editCreatorDraft(draft,{type:'preset',stars:Number(value.slice(6))});
        return persistAndRender(ownerId,old,{...old,draft:changed,screen:'editor',waiting:null},
          rev=>statusPanel(changed,rev));
      }
      if(value==='preview') {
        let prepared=draft;
        let warning='';
        if(draft.paidVideo && (!draft.thumbnail?.secondFileId || !draft.sample)) {
          if(typeof mediaProcessor?.prepareMissingPreviews==='function') {
            try {
              const refs=await mediaProcessor.prepareMissingPreviews(draft);
              if(!draft.thumbnail?.secondFileId && refs?.thumbnail) prepared=editCreatorDraft(prepared,{type:'thumbnail',media:refs.thumbnail});
              if(!draft.sample && refs?.sample) prepared=editCreatorDraft(prepared,{type:'sample',media:refs.sample});
            } catch(e) {warning='自動生成に失敗しました：'+(e instanceof Error?e.message:'処理できません');}
          } else warning='自動生成サービスが未接続です。';
        }
        if(prepared.mode==='edit'){
          // An existing listing preview is an editor, never a new-sale review.
          // Do not expose a second publish path for a previously saved item.
          return persistAndRender(ownerId,old,{...old,draft:prepared,waiting:null,screen:'editor'},
            rev=>statusPanel(prepared,rev,warning));
        }
        if(prepared.priceStars!=null&&!(await canSetStars(ownerId)))prepared=editCreatorDraft(prepared,{type:'clearPrice'});
        const missing=['paidVideo','thumbnail','sample','title'].filter(k=>!prepared[k]||(k==='thumbnail'&&!prepared.thumbnail.secondFileId));
        const note=missing.length ? warning : '本人が規約確認画面で［同意して登録する］を押すまでは公開されません。';
        return persistAndRender(ownerId,old,{...old,draft:prepared,waiting:null,screen:'review'},
          rev=>reviewPanel(prepared,rev,note));
      }
      throw new Error('UNKNOWN_CREATOR_ACTION');
    }
    if(code.startsWith('review:')) {
      expectSession(old,messageId);
      if(old.screen!=='review')throw new Error('CREATOR_NOT_IN_REVIEW');
      const action=validateRevision(code,old);
      const draft=old.draft;
      if(action==='review:edit'){
        // An older saved review can contain a one-thumbnail draft. Reuse
        // the ordinary preview recovery when the owner explicitly returns
        // to the editor, without publishing or modifying a stored receipt.
        const recover=draft.mode==='create' && draft.paidVideo &&
          (!draft.thumbnail?.secondFileId||!draft.sample) &&
          !['needs_reconcile','in_progress'].includes(old.publishing);
        const recovery=recover?await autoPreview(ownerId,draft):
          {draft,warning:'',previewMessageId:null};
        return persistAndRender(ownerId,old,{
          ...old,screen:'editor',waiting:null,draft:recovery.draft,
          previewMessageId:recovery.previewMessageId??old.previewMessageId??null,
          albumMessageId:recovery.previewMessageId??old.albumMessageId??null
        },rev=>statusPanel(recovery.draft,rev,recovery.warning));
      }
      if(action==='review:cancel') {
        const items=await listingStore.listByOwner(ownerId);
        return persistAndRender(ownerId,old,
          {...old,waiting:null,screen:'my_videos',page:0,pendingVideoDraft:null},
          rev=>myVideosPanel({sellerId:String(ownerId),listings:items,page:0,revision:rev}));
      }
      // Missing terms configuration is a recoverable UI condition, not a fatal
      // process error. Never consent or register without verified configuration.
      const confirmation=['review:agree','review:rights','review:publish'].includes(action);
      if(confirmation&&!verifiedTermsUrl)
        return persistAndRender(ownerId,old,{...old,screen:'review',waiting:null},
          rev=>reviewPanel(draft,rev,'⚠️ 規約本文を確認できません。登録は実行していません。プレビューに戻るか、キャンセルしてください。'));
      if(confirmation&&['needs_reconcile','in_progress'].includes(old.publishing))
        return persistAndRender(ownerId,old,{...old,screen:'review',waiting:null},
          rev=>reviewPanel(draft,rev,'⚠️ 前の投稿結果を確認中です。重複登録は行いません。'));
      if(action==='review:agree'||action==='review:rights') {
        if(draft?.mode!=='create')return persistAndRender(ownerId,old,{...old,screen:'editor',waiting:null},
          rev=>statusPanel(draft,rev,'既存動画は［変更］で保存してください。新規投稿は行っていません。'));
        if(!draft.paidVideo||!draft.title||!draft.thumbnail?.secondFileId||!draft.sample||
           (draft.priceStars!=null&&(!Number.isSafeInteger(draft.priceStars)||draft.priceStars<1||draft.priceStars>25000)))
          return persistAndRender(ownerId,old,{...old,screen:'editor',waiting:null},
            rev=>statusPanel(draft,rev,'未登録項目を確認してください。登録は実行していません。'));
        const agreed={...editCreatorDraft(draft,{type:'confirmTerms'}),termsUrl};
        return registerVideo(ownerId,old,agreed);
      }
      if(action==='review:publish'&&draft?.mode==='edit'){
        // A stale review created by an older runtime must not republish an edit.
        return persistAndRender(ownerId,old,{...old,screen:'editor',waiting:null},
          rev=>statusPanel(draft,rev,'既存動画は［変更］で保存してください。新規投稿は行っていません。'));
      }
      if(action==='review:publish')return registerVideo(ownerId,old,draft);
      throw new Error('UNKNOWN_REVIEW_ACTION');
    }
    if(code.startsWith('video:')) {
      if(old?.screenMessageId!==messageId || !['my_videos','delete_confirm','video_detail'].includes(old?.screen))
        throw new Error('VIDEO_SCREEN_STALE');
      const action=validateRevision(code,old);
      const parts=action.split(':');
      if(parts[0]!=='video')throw new Error('unknown video action');
      if(parts[1]==='page') {
        if(old.screen!=='my_videos'||!/^\d+$/.test(parts[2]||''))throw new Error('invalid video page');
        const page=Number(parts[2]),items=await listingStore.listByOwner(ownerId);
        return persistAndRender(ownerId,old,{...old,screen:'my_videos',page},
          rev=>myVideosPanel({sellerId:String(ownerId),listings:items,page,revision:rev}));
      }
      const id=parts[2];
      if(!id || !/^[A-Za-z0-9_-]{1,40}$/.test(id))throw new Error('invalid video listing id');
      const v=await listingStore.getOwned(ownerId,id);
      if(!v)throw new Error('LISTING_NOT_OWNED');
      if(parts[1]==='edit' && old.screen==='my_videos') {
        const draft=openCreatorEditor({sellerId:String(ownerId),existing:v});
        return persistAndRender(ownerId,old,{...old,screenMessageId:messageId,draft,originalDraft:draft,waiting:null,field:null,previewMessageId:null,albumMessageId:null,screen:'editor'},
          rev=>statusPanel(draft,rev));
      }
      if(parts[1]==='delete'&&old.screen==='my_videos') {
        if(v.status==='published'||v.status==='paused')return persistAndRender(ownerId,old,{...old},
          {text:'購入済み有料動画は、購入者の権利と取引履歴を保護する処理が未検証のため、ここから削除しません。',
           reply_markup:{inline_keyboard:[[{
             text:'↩ 戻る',callback_data:'menu:manage'
           }]]}});
        return persistAndRender(ownerId,old,{...old,screen:'delete_confirm',deleteId:id},
          rev=>({text:'🗑 この動画を削除しますか？\n'+v.title+'\n※未公開の商品だけを非表示にし、売上や購入履歴を消しません。',
            reply_markup:{inline_keyboard:[
              [{text:'🗑 削除する',callback_data:'video:confirmDelete:'+id+'|r'+rev}],
              [{text:'↩ 中止',callback_data:'video:cancelDelete:'+id+'|r'+rev}]
            ]}}));
      }
      if(parts[1]==='cancelDelete'&&old.screen==='delete_confirm'&&old.deleteId===id) {
        if(old.draft?.mode==='edit' && old.draft.listingId===id)
          return persistAndRender(ownerId,old,{...old,screen:'editor',deleteId:null,waiting:null},
            rev=>statusPanel(old.draft,rev));
        const items=await listingStore.listByOwner(ownerId);
        return persistAndRender(ownerId,old,{...old,screen:'my_videos',deleteId:null},
          rev=>myVideosPanel({sellerId:String(ownerId),listings:items,page:old.page??0,revision:rev}));
      }
      if(parts[1]==='confirmDelete'&&old.screen==='delete_confirm'&&old.deleteId===id) {
        if(typeof listingStore.removeUnpublished!=='function')throw new Error('safe listing deletion unavailable');
        await listingStore.removeUnpublished(ownerId,id,v.revision);
        const items=await listingStore.listByOwner(ownerId);
        return persistAndRender(ownerId,old,{...old,screen:'my_videos',deleteId:null,page:0},
          rev=>myVideosPanel({sellerId:String(ownerId),listings:items,page:0,revision:rev}));
      }
      if((parts[1]==='price'||parts[1]==='open')&&old.screen==='my_videos') {
        // Obsolete Details buttons only navigate back to the listing; they
        // must not convert a public sale to an editor or create a new sale.
        const items=await listingStore.listByOwner(ownerId);
        return persistAndRender(ownerId,old,{
          ...old,screen:'my_videos',detailId:null,waiting:null,page:0
        },rev=>myVideosPanel({sellerId:String(ownerId),listings:items,page:0,
          revision:rev}));
      }
      if(parts[1]==='back'&&old.screen==='video_detail'&&old.detailId===id) {
        const items=await listingStore.listByOwner(ownerId);
        return persistAndRender(ownerId,old,{...old,screen:'my_videos',detailId:null},
          rev=>myVideosPanel({sellerId:String(ownerId),listings:items,page:old.page??0,revision:rev}));
      }
      throw new Error('VIDEO_ACTION_NOT_CONNECTED');
    }
    return {handled:false};
  }

  async function autoPreview(ownerId,draft) {
    let prepared=draft,warning='',previewMessageId=null;
    if(!draft.paidVideo)return {draft:prepared,warning,previewMessageId};
    if((!draft.thumbnail?.secondFileId||!draft.sample)&&typeof mediaProcessor?.prepareMissingPreviews==='function'){
      try{
        const refs=await mediaProcessor.prepareMissingPreviews(draft);
        if(!prepared.thumbnail?.secondFileId&&refs?.thumbnail)
          prepared=editCreatorDraft(prepared,{type:'thumbnail',media:refs.thumbnail});
        if(!prepared.sample&&refs?.sample)
          prepared=editCreatorDraft(prepared,{type:'sample',media:refs.sample});
      }catch(e){
        warning=safePreviewFailure(e);
      }
    }
    if(!prepared.thumbnail?.secondFileId||!prepared.sample){
      if(!warning)warning='⚠️ サムネイル2枚とサンプル動画1本の取得が完了していません。元動画は保持しています。';
      return {draft:prepared,warning,previewMessageId};
    }
    if(prepared.thumbnail?.secondFileId&&prepared.sample){
      // Only the owner receives this three-item preview. No paid-media
      // publication/charge is triggered until the final registration.
      try{
        const response=await api('sendMediaGroup',{chat_id:ownerId,
          protect_content:true,disable_notification:true,
          media:[
            {type:'photo',media:prepared.thumbnail.fileId,caption:'🖼 サムネ'},
            ...(prepared.thumbnail.secondFileId?[{type:'photo',media:prepared.thumbnail.secondFileId,caption:'🖼 サムネ'}]:[]),
            {type:'video',media:prepared.sample.fileId,caption:'🎞 サンプル',supports_streaming:true},
            {type:'video',media:prepared.paidVideo.fileId,caption:'🎬 本動画（作成者向けプレビュー）'}
          ]});
        if(!Array.isArray(response)||response.length!==(prepared.thumbnail.secondFileId?4:3)||
          response.some(m=>!Number.isSafeInteger(m?.message_id)||m.message_id<1))
          warning+='\n⚠️ アルバム表示の応答を確認できません。重複送信は行いません。';
        else {
          if(dmCleanup)await dmCleanup.trackGroup(ownerId,response.map(m=>m.message_id));
          previewMessageId=response.at(-1).message_id;
        }
      }catch{
        warning+='\n⚠️ プレビューアルバムの表示を確認できません。重複送信は行いません。';
      }
    }
    return {draft:prepared,warning,previewMessageId};
  }

  async function handleInput(update) {
    const {ownerId,messageId}=privateUser(update);
    const old=await sessionStore.read(ownerId);
    if(!old?.draft)return {handled:false};
    if(old.screen==='await_video' && !old.waiting && !old.draft.paidVideo && (update.message.video?.file_id || update.message.document?.file_id)){
      // Incoming captioned video on the new-listing screen, without extra title step.
      old.waiting='paidVideo';
    }
    if(!old.waiting)return {handled:false};
    if(old.waiting==='customPrice'&&!(await canSetStars(ownerId)))return persistAndRender(ownerId,old,{...old,screen:'editor',waiting:null,field:null},rev=>statusPanel(old.draft,rev,'現在、Stars価格は設定できません。'));
    let draft=old.draft,error=null,previewWarning='',
      previewMessageId=old.previewMessageId??null,albumMessageId=old.albumMessageId??null;
    try {
      if(old.waiting==='title') {
        draft=editCreatorDraft(draft,{type:'captionTitle',text:update.message.text});
      } else if(old.waiting==='description') {
        draft=editCreatorDraft(draft,{type:'descriptionInput',text:update.message.text});
      } else if(old.waiting==='customPrice') {
        draft=editCreatorDraft(draft,{type:'customPriceInput',text:update.message.text});
      } else if(old.waiting==='thumbnail') {
        const p=update.message.photo?.at(-1);
        if(!p?.file_id)throw new Error('サムネイル画像を送信してください。');
        draft=editCreatorDraft(draft,{type:'thumbnail',media:{fileId:p.file_id,...(draft.thumbnail?.secondFileId&&draft.thumbnail.secondFileId!==p.file_id?{secondFileId:draft.thumbnail.secondFileId}:{})}});
      } else if(old.waiting==='paidVideo') {
        if(!update.message.video?.file_id && !update.message.document?.file_id)
          throw new Error('本編動画（MP4）を送信してください。');
        // A document file_id cannot be passed to Telegram as video media.
        // Keep the original owner message visible if private normalization
        // fails and do not persist a document ID as a paid-video product.
        const caption=update.message.caption;
        const withTitle=caption?editCreatorDraft(draft,{type:'captionTitle',text:caption}):
          draft.title?draft:editCreatorDraft(draft,{type:'captionTitle',text:caption});
        let incomingVideo=update.message.video;
        if(update.message.document){
          const document=update.message.document;
          if(typeof mediaProcessor?.normalizeVideoDocument!=='function')
            throw new Error('MP4ファイルの動画変換サービスは未接続です。');
          incomingVideo=await mediaProcessor.normalizeVideoDocument(document,ownerId);
        } else if(typeof mediaProcessor?.optimizeMainVideo==='function') {
          try{
            incomingVideo=await mediaProcessor.optimizeMainVideo(incomingVideo,ownerId);
          }catch(e){
            // Optimization is non-destructive. Never reject an already valid
            // Telegram video because the optional compression step failed.
            previewWarning='⚠️ 本編圧縮は完了していません。元動画を保持します。';
          }
        }
        draft=editCreatorDraft(withTitle,{type:'paidVideo',media:{fileId:incomingVideo.file_id}});
        // A replacement invalidates automatically-derived previews from the previous source video.
        if(old.draft.paidVideo?.fileId!==incomingVideo.file_id){
          draft=editCreatorDraft(editCreatorDraft(draft,{type:'removeThumbnail'}),{type:'removeSample'});
        }
        const preview=await autoPreview(ownerId,draft);
        draft=preview.draft;
        previewWarning=[previewWarning,preview.warning].filter(Boolean).join('\n');
        previewMessageId=preview.previewMessageId;
        albumMessageId=preview.previewMessageId;
      } else if(old.waiting==='sample') {
        if(!update.message.video?.file_id)throw new Error('サンプル動画を送信してください。');
        if(typeof mediaProcessor?.prepareUserSample!=='function')throw new Error('サンプル生成サービスは未接続です。');
        const processed=await mediaProcessor.prepareUserSample({...update.message.video,ownerId});
        draft=editCreatorDraft(draft,{type:'sample',media:processed});
      } else throw new Error('UNKNOWN_CREATOR_INPUT');
    } catch(e){error=e instanceof Error?e.message:'入力を確認できません。';}
    const firstVideo=old.waiting==='paidVideo' && old.screen==='await_video';
    // Never erase the only visible video while three-item album creation failed.
    // Preserve the original video as the visible editor anchor until an album exists.
    const keepOriginalVideo=firstVideo && !previewMessageId && (!dmCleanup||!!error);
    if(keepOriginalVideo && !error)previewMessageId=messageId;
    let inputDeleteFailed=false;
    if(!dmCleanup&&!keepOriginalVideo){
      try{await api('deleteMessage',{chat_id:ownerId,message_id:messageId});}
      catch{inputDeleteFailed=true;}
    }
    // Initial upload always offers the optional description *after* the
    // real private album. A replacement of an already registered main video
    // returns to the existing field/editor, not the create-only entry step.
    const nextScreen=error?old.screen:firstVideo?'description':'editor';
    const next={...old,draft,previewMessageId,albumMessageId,
      waiting:error?old.waiting:firstVideo?'description':null,
      screen:nextScreen,
      ...(nextScreen==='editor'&&old.waiting==='description'?{descriptionEntered:true}:{})};
    const note=(error?'⚠️ '+error:firstVideo||previewWarning?'': '✅ 反映しました。')+
      (previewWarning?'\n'+previewWarning:'')+
      (inputDeleteFailed?'\n入力メッセージを自動削除できませんでした。手動で削除してください。':'');
    const rendered=await persistAndRender(ownerId,old,next,
      rev=>nextScreen==='field'
        ?creatorFieldPanel(draft,old.field||old.waiting,rev,note)
        :nextScreen==='description'
          ?creatorDescriptionPanel(draft,rev,note)
          :statusPanel(draft,rev,note,nextScreen),
      {acceptedInputId:!error&&!keepOriginalVideo?messageId:null});
    // Invalid or unconfirmed media is preserved; only durable accepted input
    // was queued and removed before the editor was updated.
    return rendered;
  }
  return {
    openHome,
    openVideoMenu,
    openTextEdit,
    openOwnedVideo,
    async handle(update){
      if(update?.callback_query)return handleCallback(update);
      if(update?.message && (update.message.text||update.message.photo||update.message.video||update.message.document))return handleInput(update);
      return {handled:false};
    }
  };
}
