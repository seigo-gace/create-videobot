import {randomBytes} from 'node:crypto';
import {PRICE_PRESETS,parseCreatorStarsPrice} from './creatorUi.mjs';
import {menuPage} from './menuPanel.mjs';
import {splitStarsExact,formatTenths} from '../sales/managementFee.mjs';
export const PACK_SELLER_TERMS_VERSION='pack-seller-20261130-v1';

const nonce=()=>randomBytes(8).toString('hex');
const kindName=k=>k==='custom_emoji'?'絵文字':'ステッカー';
const cap=k=>k==='custom_emoji'?200:120;
const cleanTitle=v=>typeof v==='string'&&v.trim()&&v.trim().length<=64&&!/[\r\n]/.test(v)?v.trim():null;
const cleanEmoji=v=>typeof v==='string'&&v.trim()&&v.trim().length<=16&&!/[\r\n]/.test(v)&&/\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u20E3]/u.test(v)?v.trim():null;
const source=m=>m?.document??m?.animation??m?.video??m?.photo?.at(-1);
const kinds=['regular','custom_emoji'];
const safeId=x=>Number.isSafeInteger(x)&&x>0;
const wrap=(i,n)=>n?(i+n)%n:0;
const isLink=(s)=>typeof s==='string'&&/^https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9/_-]+\.html$/.test(s);
export const PACK_UI_VERSION=2;
const own=(s)=>s?.screen==='sticker_pack_editor';
const ownedPackScreen=m=>m?.from?.is_bot===true&&String(m.from.username??'').toLowerCase()==='createvdobot'&&
 (m.reply_markup?.inline_keyboard??[]).some(row=>row.some(b=>/^(?:pk:|sticker:)/.test(b.callback_data??'')));

const titleOf=d=>d?.title??'';
const oldLocked=s=>!!(s?.stickerPending||s?.stickerEditPending||s?.stickerSale?.mode==='seller'&&['sticker_sale_publishing','sticker_sale_publish_unknown','sticker_sale_post_unknown','sticker_sale_post_deleting'].includes(s.screen));

/** The aggregate editor owns only the creator's pack draft. The existing
 * inventory, media conversion, payment, topic and shared DM owners remain.
 * All mutations are deferred until the aggregate registration/modify action.
 */
export function stickerPackPanel(state,revision,{termsUrl=''}={}){
 const p=state.packEditor??{},d=p.draft??{},name=kindName(p.kind);
 const lines=[],entities=[],keys=[];
 const btn=(text,a)=>({text,callback_data:'pk:'+a+'|r'+revision});
 const line=(s)=>lines.push(s);
 const field=(label,value,a,registered=!!value)=>{
  const mark=registered?'［編集］':'［未登録］';
  entities.push({type:'text_link',offset:lines.reduce((n,s)=>n+s.length+1,0),length:mark.length,
    url:'https://t.me/CreateVdobot?start=ved_pk_'+a+'_r'+revision});
  line(mark+' '+label+'：'+(value??''));
 };
 const link=(label,a)=>{
  entities.push({type:'text_link',offset:lines.reduce((n,s)=>n+s.length+1,0),length:label.length,
    url:'https://t.me/CreateVdobot?start=ved_pk_'+a+'_r'+revision});
  line(label);
 };
 const nav=(i,n)=>[btn('⬅️','page_'+wrap(i-1,n)),btn('➡️','page_'+wrap(i+1,n))];
 let item=null;
 switch(p.view){
 case 'list':
  if(p.notice){line(p.notice);line('');}
  line((p.kind==='regular'?'🎨 ':'😀 ')+name+'一覧');
  if(!p.rows?.length)line('登録済みのパックはありません。');
  for(const [i,r] of (p.rows??[]).entries()){
   line('');
   field(r.title,'','open_'+i,true);
   // The list uses title only, not the editor field's colon separator.
   lines[lines.length-1]='［編集］ '+r.title;
   line('　'+(r.count===null?'収録数確認不可':r.count+'個')+'｜'+(r.saleStatus==='published'?(r.price==null?'無料公開中':'販売中：'+r.price+' ⭐'):r.saleStatus==='unknown'?'投稿結果未確認':r.saleStatus==='paused'?'販売停止':'未投稿'));
  }
  keys.push([btn((p.kind==='regular'?'✓ ':'')+'🎨 ステッカー','kind_regular'),btn((p.kind==='custom_emoji'?'✓ ':'')+'😀 絵文字','kind_custom_emoji')],
    [btn('🔙 戻る','home'),btn('🆕 新規パック作成','new')]);
  if(p.page>0||p.hasNext)keys.push([...(p.page>0?[btn('◀ 前へ','list_prev')]:[]),...(p.hasNext?[btn('次へ ▶','list_next')]:[])]);
  break;
 case 'name':
  line('📦 新規'+name+'パック作成');line('');line('パック名を入力して送信してください（1〜64文字）。');
  keys.push([btn('❌ キャンセル','cancel')]);break;
 case 'editor':
  line('📦 パック編集');line('');
  field('パック名',d.title,'title');
  field('説明',d.description,'description');
  field('収録素材',String(d.items?.length??0)+'個','items',!!d.items?.length);
  if(p.starsPricingAllowed===false)line('販売価格：'+(d.price==null?'無料':d.price+' ⭐（既存）'));
  else field('販売価格',d.price==null?'無料':d.price+' ⭐','price',d.price!=null);
  if(d.packName){line('');line('状態：'+(d.saleStatus==='published'?'販売中':d.saleStatus==='paused'?'販売停止':'未投稿'));if(d.accepted&&d.termsVersion===PACK_SELLER_TERMS_VERSION&&d.termsUrl===termsUrl)line('☑ 規約約款同意済み');}
  line('');line(d.packName?'📝 編集方法':'📝 登録方法');
  line('変更したい項目の［編集］をタップしてください。');
  line(d.packName?'変更が終わったら［変更］を押してください。':'内容を確認したら［登録する］を押してください。');
  keys.push([btn('➕ 新規'+name+'作成','add')],
    [btn(d.packName?'✅ 変更':'✅ 登録する','save'),btn('❌ キャンセル','cancel'),...(d.packName?[btn('🗑 削除','delete')]:[])]);
  break;
 case 'title':case 'description':case 'price':case 'custom':
  line(p.view==='title'?'パック名：'+d.title:p.view==='description'?'説明：'+(d.description||'未登録'):'販売価格：'+(d.price==null?'未設定':d.price+' ⭐'));
  line('──────────');
  line(p.view==='title'?'変更後のパック名を入力して送信してください。':p.view==='description'?'パックの説明文を送信してください（400文字以内）。説明は省略できます。':p.view==='custom'?'希望するStars数（1〜25000）を送信してください。':'販売価格を選択してください。');
  if(p.view==='price')keys.push(PRICE_PRESETS.slice(0,3).map(n=>btn(n+' ⭐','price_'+n)),[...PRICE_PRESETS.slice(3).map(n=>btn(n+' ⭐','price_'+n)),btn('自分で決める','custom')]);
  keys.push([btn('🔙 戻る',p.view==='custom'?'price':'editor'),...(p.view==='description'&&d.description?[btn('🗑 削除','clear_description')]:p.view==='price'&&d.price!=null?[btn('🗑 削除','clear_price')]:[])]);
  break;
 case 'add':
  line('🎨 新規'+name+'作成');line('');line('追加先：'+d.title);
  line('作成する画像・GIF・動画を送信してください。複数の素材をまとめて送信できます。');
  line('動画は先頭3秒まで自動調整します。');
  keys.push([btn('🔙 戻る','editor'),btn('❌ キャンセル','discard_batch')]);break;
 case 'batch':case 'items': {
  const batch=p.view==='batch',rows=batch?p.batch:d.items,i=wrap(p.index??0,rows?.length??0);
  if(!rows?.length){line('収録素材はありません。');keys.push([btn('🔙 戻る','editor')]);break;}
  item=rows[i];line(batch?'👁 '+name+'プレビュー':'🎨 '+d.title);
  line(batch?'追加先：'+d.title:'');line('プレビュー：'+(i+1)+' / '+rows.length);
  field('素材の差し替え','登録済み','replace');
  field('関連絵文字',item.emoji,'emoji');field('並び順',(i+1)+'番目','position');
  link('［削除］ この素材','remove_item');
  if(batch)line('続けて画像・GIF・動画を送信できます。');
  if(batch)keys.push([btn('⬅️','page_'+wrap(i-1,rows.length)),btn('✅ パックに追加','add_done'),btn('➡️','page_'+wrap(i+1,rows.length))],[btn('🔙 戻る','add_back'),btn('❌ キャンセル','discard_batch')]);
  else keys.push([btn('⬅️','page_'+wrap(i-1,rows.length)),btn('🔙 戻る','editor'),btn('➡️','page_'+wrap(i+1,rows.length))]);
  break;}
 case 'replace':case 'emoji':case 'position':
  line(p.view==='replace'?'素材の差し替え':p.view==='emoji'?'関連絵文字の変更':'並び順の変更');line('');
  line(p.view==='replace'?'新しい画像・GIF・動画を送信してください。':p.view==='emoji'?'関連付ける絵文字を1つ送信してください。':'移動先の番号を入力してください。');
  keys.push([btn('🔙 戻る','item_back')]);break;
 case 'terms':
  line('📋 投稿前の規約・約款確認');line('');
  line('🎨 パック名：'+d.title);line('📦 収録数：'+d.items.length+'個');line('販売価格：'+(d.price==null?'無料':d.price+' ⭐'));line('');
  if(d.price!=null){
  const fee=splitStarsExact(d.price);
  line('💰 売上の内訳');line('運営管理費（30%）：'+formatTenths(fee.managementFeeTenths)+' Stars');
  line('投稿者分（70%）：'+formatTenths(fee.creatorShareTenths)+' Stars（計算上）');
  if(!fee.integralSettlementReady)line('※ 1 Star未満の精算端数の取扱いは未確定です。');
  line('※ 実際の払出方法は未確定です。');line('');
  }
  line('■ 投稿・販売に関する注意事項');
  line('・投稿者は、使用素材の著作権・肖像権など、公開および販売に必要な権利を有していることを保証します。');
  line('・無断転載、第三者の権利を侵害する素材、違法な素材の販売は禁止します。');
  line(d.price==null?'・無料公開です。Stars決済は発生しません。':'・Telegram公式Starsで販売し、売上の30%を運営管理費とします。');
  line('・Telegramの仕様上、登録パックの第三者への共有を完全には制限できません。');
  line('・パックの変更や販売停止後も、既存購入者の購入済み素材の取得権利を維持します。');
  if(d.price!=null)line('・通常の自己都合返金はありません（法令・Telegram公式の正当な例外を除く）。');
  if(isLink(termsUrl)){entities.push({type:'text_link',offset:lines.reduce((n,s)=>n+s.length+1,0),length:'［規約・約款全文］'.length,url:termsUrl});line('［規約・約款全文］');keys.push([btn('✅ 同意して登録する','agree')]);}
  else line('⚠️ 規約全文を確認できないため、登録を開始できません。');
  keys.push([btn('🔙 戻る','editor'),btn('❌ キャンセル','cancel')]);break;
 case 'delete':
  line('🗑 パック削除');line('');line('🎨 '+d.title);line('📦 収録数：'+d.items.length+'個');line('');
  line('このパックを削除しますか？');line('パック内の素材と販売投稿が削除対象になります。');
  line('※ 購入済み素材・取得権利・売上履歴は保持します。保持できない場合は販売停止と投稿撤去のみを行います。');
  keys.push([btn('🗑 削除する','delete_confirm'),btn('🔙 戻る','editor')]);break;
 case 'pending':
  line('⏳ パックの処理状況');line('');line(p.notice||'登録・変更の結果を確認しています。');
  keys.push([btn('🔄 処理状況を確認','resume')]);break;
 default:throw Error('PACK_EDITOR_VIEW_INVALID');
 }
 if(p.error){line('');line('⚠️ '+p.error);}
 return {text:lines.join('\n'),...(entities.length?{entities}:{}),...(p.view==='terms'&&isLink(termsUrl)?{termsUrl}:{}),reply_markup:{inline_keyboard:keys},...(item?{item}: {})};
}

export function createStickerPackEditor({api,sessionStore,screenTransport,catalog,prepare,preview,apply,dmCleanup,termsUrl='',canSetStars=async()=>true}={}){
 if(![api,prepare,preview,apply,catalog?.list,catalog?.open].every(x=>typeof x==='function'))throw Error('PACK_EDITOR_PORTS_MISSING');
 async function retire(id,messageId){
  if(!safeId(messageId))return false;
  if(dmCleanup)return dmCleanup.retire(id,messageId,'screen');
  try{if(await api('deleteMessage',{chat_id:id,message_id:messageId})===true)return true;}catch{}
  // Telegram cannot delete messages older than its deletion window. Retire
  // only known bot-owned navigation screens, not receipts or buyer media.
  const text='この操作画面は終了しました。',reply_markup={inline_keyboard:[]};
  try{await api('editMessageText',{chat_id:id,message_id:messageId,text,reply_markup});return true;}catch{}
  try{await api('editMessageCaption',{chat_id:id,message_id:messageId,caption:text,reply_markup});return true;}catch{}
  try{await api('editMessageReplyMarkup',{chat_id:id,message_id:messageId,reply_markup});return true;}catch{}
  return false;
 }
 async function cleanHistory(id,current,old){
  if(typeof sessionStore.listPriorPackScreens!=='function')return;
  const known=[...new Set([...(old?.packEditor?.priorScreenIds??[]),...await sessionStore.listPriorPackScreens(id).catch(()=>[])])];
  const already=new Set(old?.packEditor?.retiredScreenIds??[]);
  for(const msg of known.filter(x=>x!==current&&!already.has(x)).slice(0,10)){
   if(msg===current||already.has(msg))continue;
   if(await retire(id,msg))already.add(msg);
  }
  if(typeof sessionStore.recordRetiredPackScreens==='function')
   await sessionStore.recordRetiredPackScreens(id,current,[...already].slice(-100)).catch(()=>{});
 }
 async function write(id,old,patch,{draw=true,fresh=false,acceptedInputId=null}={}){
  const next={...old,screen:'sticker_pack_editor',waiting:null,packEditor:{...old?.packEditor,...patch,starsPricingAllowed:await canSetStars(id),uiVersion:PACK_UI_VERSION},revision:(old?.revision??0)+1};
  await sessionStore.write(id,old?.revision??0,next);
  // Same acceptance boundary as the video editor: persist, consume input,
  // then update the existing screen. Do not delete invalid media or text.
  if(safeId(acceptedInputId))try{
   if(dmCleanup)await dmCleanup.retire(id,acceptedInputId);
   else await api('deleteMessage',{chat_id:id,message_id:acceptedInputId});
  }catch{/* existing durable cleanup retries; never replay the conversion */}
  if(!draw)return next;
  let panel=stickerPackPanel(next,next.revision,{termsUrl});
  if(panel.item){try{const media=await preview(panel.item);panel={...panel,stickerSalePreview:media,editStickerSalePreview:true};}catch{panel.text+='\n⚠️ 画像を取得できません。素材は保持されています。';}}
  const previous=next.screenMessageId??null;
  const result=await screenTransport.show(id,fresh?null:previous,{...panel,retainPrevious:true});
  if(result.messageId!==previous){
   if(typeof sessionStore.setPackScreen==='function')await sessionStore.setPackScreen(id,next.revision,result.messageId,previous);
   else await sessionStore.setScreen(id,next.revision,result.messageId);
  }
  if(!dmCleanup&&previous&&previous!==result.messageId){
   if(await retire(id,previous)&&typeof sessionStore.recordRetiredPackScreens==='function')
    await sessionStore.recordRetiredPackScreens(id,result.messageId,[...new Set([...(old?.packEditor?.retiredScreenIds??[]),previous])].slice(-100)).catch(()=>{});
  }
  if(next.packEditor.view==='list')await cleanHistory(id,result.messageId,await sessionStore.read(id));
  return {handled:true};
 }
 async function list(id,old,{kind=old?.packEditor?.kind??'regular',page=0,notice='',fresh=false}={}){
  let rows=await catalog.list(id,kind,page);
  if(page>0&&!rows.length){page--;rows=await catalog.list(id,kind,page);}
  return write(id,old,{view:'list',kind,page,rows:rows.slice(0,10),hasNext:rows.length>10,notice,error:'',draft:null,batch:[],pending:null},{fresh});
 }
 async function home(id,old){
  const next={...old,screen:'home',waiting:null,packEditor:null,revision:old.revision+1};
  await sessionStore.write(id,old.revision,next);
  const result=await screenTransport.show(id,old.screenMessageId??null,menuPage('home'));
  if(result.messageId!==old.screenMessageId)await sessionStore.setScreen(id,next.revision,result.messageId);
  return {handled:true};
 }
 async function commit(id,old,mode){
  let current=old;
  if(mode!=='resume'){
   const d=old.packEditor.draft;
   current=await write(id,old,{view:'pending',notice:'処理を確認しています。',error:'',pending:{id:nonce(),mode,step:0,work:null,draft:structuredClone(d)}},{draw:false});
  }
  try{
   const result=await apply({owner:id,pending:current.packEditor.pending,checkpoint:async pending=>{
    current=await write(id,current,{pending},{draw:false});
   }});
   if(result?.verified!==true)throw Error('PACK_EDITOR_RESULT_UNKNOWN');
   return list(id,current,{page:current.packEditor.page??0,notice:result.saleStopped?'✅ 販売を停止しました。購入済み素材を保持するためパックは残しています。':current.packEditor.pending.mode==='delete'?'✅ 削除が完了しました。':current.packEditor.pending.mode==='create'?'✅ 登録が完了しました。':'✅ 変更が完了しました。'});
  }catch(error){
   // A preflight refusal is explicitly proven to precede any mutation.
   if(error?.beforeMutation===true&&!current.packEditor.pending.work&&current.packEditor.pending.step===0)
    return write(id,current,{view:'editor',pending:null,error:error.userMessage??'内容を確認できません。編集内容は保持しています。'});
   return write(id,current,{view:'pending',notice:'処理結果を確認できていません。二重登録を防ぐため同じ処理を確認します。',error:''});
  }
 }
 const viewItem=p=>p.view==='batch'||p.itemOrigin==='batch';
 const rowsFor=p=>viewItem(p)?p.batch:p.draft.items;
 const validDraft=d=>d?.title&&d.items?.length>0&&(d.price==null||Number.isSafeInteger(d.price)&&d.price>=1&&d.price<=25000);
 async function handle(update){
  const m=update?.message??update?.callback_query?.message,cb=update?.callback_query;
  const from=cb?.from??update?.message?.from;
  if(m?.chat?.type!=='private'||!safeId(m.chat.id)||from?.id!==m.chat.id)return {handled:false};
  const id=m.chat.id,old=await sessionStore.read(id),p=old?.packEditor??{},d=p.draft;
  if(oldLocked(old))return {handled:false};
  const plainStart=/^\/start(?:@[A-Za-z0-9_]+)?$/.test(m.text?.trim()??'');
  if(plainStart&&own(old)){
   if(p.pending)return write(id,old,{view:'pending'},{fresh:true});
   if(p.view==='list')return list(id,old,{page:p.page??0,fresh:true});
   return write(id,old,{},{fresh:true});
  }
  const entry=cb?.data==='menu:stickers'||/^\/start(?:@[A-Za-z0-9_]+)?\s+sticker$/.test(m.text?.trim()??'');
  const deep=/^\/start(?:@[A-Za-z0-9_]+)?\s+ved_pk_([a-z0-9_]+)_r([1-9][0-9]*)$/.exec(m.text?.trim()??'');
  const action=cb?/^pk:([a-z0-9_]+)\|r([1-9][0-9]*)$/.exec(cb.data??''):deep;
  if(entry){
   if(cb)await api('answerCallbackQuery',{callback_query_id:cb.id});
   if(cb&&old?.screenMessageId&&m.message_id!==old.screenMessageId)return {handled:true,stale:true};
   if(p.pending)return write(id,old,{view:'pending'});
   return list(id,old,{kind:kinds.includes(p.kind)?p.kind:'regular',fresh:!cb});
  }
  // Legacy unresolved receipts still go to their original owner. An obsolete
  // ordinary creator keyboard enters the aggregate list, not an immediate write.
  if(cb&&(cb.data?.startsWith('sticker:')||cb.data?.startsWith('sale:')&&old?.stickerSale?.mode==='seller')&&!action){
   await api('answerCallbackQuery',{callback_query_id:cb.id});
   const m2=/\|r([1-9][0-9]*)$/.exec(cb.data);
   if(!m2||Number(m2[1])!==old?.revision||m.message_id!==old?.screenMessageId)return {handled:true,stale:true};
   if(p.pending)return write(id,old,{view:'pending'});
   return list(id,old,{kind:kinds.includes(p.kind)?p.kind:'regular'});
  }
  if(action){
   if(cb)await api('answerCallbackQuery',{callback_query_id:cb.id});
   if(!own(old)||Number(action[2])!==old.revision||cb&&m.message_id!==old.screenMessageId){
    if(cb&&m.message_id!==old?.screenMessageId&&ownedPackScreen(m)){
     await retire(id,m.message_id);
     if(own(old))return p.view==='list'?list(id,old,{page:p.page??0}):write(id,old,{});
    }
    return {handled:true,stale:true};
   }
   const a=action[1],v=p.view,change=(patch)=>write(id,old,{error:'',...patch});
   if(p.pending)return a==='resume'?commit(id,old,'resume'):{handled:true,locked:true};
   if((a==='price'||a==='custom'||a.startsWith('price_'))&&!(await canSetStars(id)))return change({view:'editor',error:'現在、Stars価格は設定できません。'});
   if(v==='list'){
    if(a==='home')return home(id,old);
    if(a==='kind_regular'||a==='kind_custom_emoji')return list(id,old,{kind:a.slice(5)});
    if(a==='list_next'&&p.hasNext)return list(id,old,{page:p.page+1});
    if(a==='list_prev'&&p.page>0)return list(id,old,{page:p.page-1});
    if(a==='new')return change({view:'name',draft:{kind:p.kind,title:'',description:'',price:null,items:[],packName:null}});
    if(/^open_[0-9]+$/.test(a)){
     const row=p.rows?.[Number(a.slice(5))];if(!row)return {handled:true,stale:true};
     const data=await catalog.open(id,row.packName,p.kind).catch(()=>null);
     if(!data)return list(id,old,{page:p.page,notice:'パックの状態を確認できません。'});
     return change({view:'editor',draft:data,batch:[],index:0});
    }
   }
   if(a==='cancel'&&['name','editor','terms'].includes(v))return list(id,old,{page:p.page??0});
   if(a==='list'&&v==='name')return list(id,old,{page:p.page??0});
   if(a==='editor'&&['title','description','price','items','delete','terms','add'].includes(v))return change({view:'editor',batch:[],itemOrigin:null});
   if(v==='editor'){
    if(['title','description','price','add','delete'].includes(a))return change({view:a,batch:[],index:0});
    if(a==='items')return d.items.length?change({view:'items',itemOrigin:'items',index:0}):change({view:'add',batch:[],index:0});
    if(a==='save'){
     if(!validDraft(d))return change({error:'パック名・収録素材（1個以上）を設定してください。'});
     if(d.price!=null&&!(await canSetStars(id))){
      if(d.productId)return change({error:'既存の有料パックの再販売設定は一時停止中です。'});
      return change({view:'terms',draft:{...d,price:null,accepted:false}});
     }
     return d.packName&&d.accepted&&d.termsVersion===PACK_SELLER_TERMS_VERSION&&d.termsUrl===termsUrl&&isLink(termsUrl)?commit(id,old,'change'):change({view:'terms'});
    }
   }
   if(v==='terms'&&a==='agree'&&validDraft(d)&&isLink(termsUrl)){
    if(d.price!=null&&!(await canSetStars(id)))return change({view:'editor',error:'Stars価格設定は一時停止中です。'});
    // Persist the terms reference and acceptance before starting any work.
    const accepted=await write(id,old,{draft:{...d,accepted:true,termsVersion:PACK_SELLER_TERMS_VERSION,termsAcceptedAt:new Date().toISOString(),termsUrl}},{draw:false});
    return commit(id,accepted,d.packName?'change':'create');
   }
   if(v==='delete'&&a==='delete_confirm'&&d.packName)return commit(id,old,'delete');
   if(v==='price'){
    if(a==='custom')return change({view:'custom'});
    if(a==='clear_price')return change({view:'editor',draft:{...d,price:null}});
    if(/^price_[0-9]+$/.test(a)&&PRICE_PRESETS.includes(Number(a.slice(6))))return change({view:'editor',draft:{...d,price:Number(a.slice(6))}});
   }
   if(v==='custom'&&a==='price')return change({view:'price'});
   if(v==='description'&&a==='clear_description')return change({view:'editor',draft:{...d,description:''}});
   if(['add','batch'].includes(v)&&a==='discard_batch')return change({view:'editor',batch:[],index:0});
   if(v==='batch'&&a==='add_back')return change({view:'add'});
   if(v==='batch'&&a==='add_done'&&p.batch?.length&&d.items.length+p.batch.length<=cap(p.kind))
    return change({view:'editor',draft:{...d,items:[...d.items,...p.batch]},batch:[],index:0});
   if(['batch','items'].includes(v)){
    const rows=rowsFor(p),idx=wrap(p.index??0,rows.length);
    if(/^page_[0-9]+$/.test(a)&&Number(a.slice(5))<rows.length)return change({index:Number(a.slice(5))});
    if(['replace','emoji','position'].includes(a)&&rows[idx])return change({view:a,itemOrigin:v,index:idx});
    if(a==='remove_item'&&rows[idx]){
     const next=rows.filter((_,i)=>i!==idx);
     return change(v==='batch'?{view:next.length?'batch':'add',batch:next,index:wrap(idx,next.length)}:{view:next.length?'items':'editor',draft:{...d,items:next},index:wrap(idx,next.length)});
    }
   }
   if(['replace','emoji','position'].includes(v)&&a==='item_back')return change({view:p.itemOrigin});
   return {handled:true,stale:true};
  }
  if(cb||!own(old)||/^\/start(?:@[A-Za-z0-9_]+)?(?:\s|$)/.test(m.text?.trim()??''))return {handled:false};
  if(p.pending)return {handled:true,locked:true};
  const change=async patch=>{
   return write(id,old,{error:'',...patch},{acceptedInputId:patch.error?null:m.message_id});
  };
  const val=m.text?.trim();
  if(p.view==='name'||p.view==='title'){
   const title=cleanTitle(val);
   return title?change({view:'editor',draft:{...d,title}}):change({error:'パック名は1行の1〜64文字で入力してください。'});
  }
  if(p.view==='description')return typeof val==='string'&&val.length<=400?change({view:'editor',draft:{...d,description:val}}):change({error:'説明は400文字以内で入力してください。'});
  if(p.view==='custom'){if(!(await canSetStars(id)))return change({view:'editor',error:'現在、Stars価格は設定できません。'});let price;try{price=parseCreatorStarsPrice(val);}catch{return change({error:'1〜25000の整数を入力してください。'});}return change({view:'editor',draft:{...d,price}});}
  if(['add','batch','replace'].includes(p.view)){
   const f=source(m);
   if(!f?.file_id||f.file_size>20_000_000)return change({error:'20MB以下の画像・GIF・動画を送信してください。'});
   const replace=p.view==='replace',batch=replace?p.itemOrigin==='batch':true,rows=batch?(p.batch??[]):d.items;
   if(!replace&&d.items.length+rows.length>=cap(p.kind))return change({error:'パックの収録上限に達しました。'});
   let prepared;try{prepared=await prepare({owner:id,kind:p.kind,sourceFileId:f.file_id});}catch{return change({error:'素材の変換・取得に失敗しました。元の素材と下書きは保持しています。'});}
   if(!prepared?.file_id||!prepared.file_unique_id)return change({error:'変換結果を確認できません。'});
   const i=wrap(p.index??0,rows.length);
   if([...d.items,...(p.batch??[])].some(x=>x.file_unique_id===prepared.file_unique_id&&(!replace||x!==rows[i])))return change({error:'同じ素材が既にあります。'});
   const item={...prepared,nonce:nonce(),existing:false,emoji:replace?rows[i]?.emoji??'🙂':'🙂'};
   const next=replace?rows.map((x,j)=>i===j?item:x):[...rows,item];
   return change(batch?{view:'batch',batch:next,index:replace?i:next.length-1,itemOrigin:'batch'}:{view:'items',draft:{...d,items:next},index:i,itemOrigin:'items'});
  }
  if(['emoji','position'].includes(p.view)){
   const batch=p.itemOrigin==='batch',rows=batch?p.batch:d.items,i=wrap(p.index??0,rows.length),next=[...rows];if(!rows[i])return change({view:'editor'});
   let index=i;
   if(p.view==='emoji'){const emoji=cleanEmoji(val);if(!emoji)return change({error:'関連付ける絵文字を送信してください。'});next[i]={...next[i],emoji};}
   else{index=Number(val)-1;if(!/^[1-9][0-9]*$/.test(val??'')||index<0||index>=rows.length)return change({error:'1〜'+rows.length+'の番号を入力してください。'});next.splice(index,0,next.splice(i,1)[0]);}
   return change(batch?{view:'batch',batch:next,index}:{view:'items',draft:{...d,items:next},index});
  }
  return {handled:true};
 }
 async function refreshExistingList(id){
  const old=await sessionStore.read(id);
  if(!own(old)||oldLocked(old)||old.packEditor?.pending||old.packEditor?.view!=='list'||old.packEditor.uiVersion===PACK_UI_VERSION)return {refreshed:false};
  await list(id,old,{page:old.packEditor.page??0,fresh:true});
  return {refreshed:true};
 }
 return {handle,refreshExistingList};
}
