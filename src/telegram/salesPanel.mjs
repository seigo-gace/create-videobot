import {splitStarsExact,formatTenths} from '../sales/managementFee.mjs';
import {validateWithdrawalText,confirmedWithdrawal,WithdrawalInputError} from './creatorUi.mjs';

const separator='──────────────────';
function nonnegative(value,name) {
  if(!Number.isSafeInteger(value)||value<0)throw new Error('invalid '+name);
  return value;
}
function cb(action,revision) {
  if(!Number.isSafeInteger(revision)||revision<1)throw new Error('invalid sales screen revision');
  return action+'|r'+revision;
}
const stars=value=>'⭐'+nonnegative(value,'Stars').toLocaleString('en-US');
function tenths(value){
  const [whole,fraction]=formatTenths(value).split('.');
  return '⭐'+Number(whole).toLocaleString('en-US')+(fraction===undefined?'':'.'+fraction);
}
function panel(lines,keyboard){
  const entities=[]; let text='';
  for(const [index,line] of lines.entries()){
    if(index)text+='\n';
    const [body,bold]=Array.isArray(line)?line:[line,false];
    if(bold)entities.push({type:'bold',offset:text.length,length:body.length});
    text+=body;
  }
  return {text,entities,reply_markup:{inline_keyboard:keyboard}};
}
const back=revision=>[{text:'↩️ 戻る',callback_data:cb('sales:back',revision)}];
/** The recorded creator share is an accounting balance, not a transferable Telegram wallet. */
export function salesOverviewPanel(summary,revision) {
  if(!summary||typeof summary!=='object')throw Error('sales summary unavailable');
  const gross=nonnegative(summary.grossStars,'gross Stars');
  const ready=summary.payoutReady===true;
  const available=ready?nonnegative(summary.availableStars,'available Stars'):null;
  const net=summary.netRecordedStars===undefined?null:nonnegative(summary.netRecordedStars,'refund-adjusted Stars');
  if(net!==null&&net>gross)throw Error('refund-adjusted Stars exceed gross');
  const split=net===null?null:splitStarsExact(net);
  if(split&&((summary.managementFeeTenths!==undefined&&summary.managementFeeTenths!==split.managementFeeTenths)||
    (summary.creatorShareTenths!==undefined&&summary.creatorShareTenths!==split.creatorShareTenths)))throw Error('ledger fee split mismatch');
  const categories=summary.videoGrossStars!==undefined&&summary.stickerGrossStars!==undefined;
  if(categories&&nonnegative(summary.videoGrossStars,'video gross Stars')+nonnegative(summary.stickerGrossStars,'sticker gross Stars')!==gross)
    throw Error('ledger category totals mismatch');
  return panel([['⭐ 売上・引き出し',true],'',['📊 売上',true],'',
    '🎬 動画：'+(categories?stars(summary.videoGrossStars):'未確認'),'',
    '🎨 ステッカー・絵文字：'+(categories?stars(summary.stickerGrossStars):'未確認'),
    separator,['総売上：'+stars(gross),true],
    '※売上の30%は運営費として差し引かれます','',
    ['💰 残高：'+(ready?stars(available):split?tenths(split.creatorShareTenths):'未確認'),true]
  ],[[{text:'⭐ 引き出す',callback_data:cb('sales:withdraw',revision)},{text:'📋 履歴',callback_data:cb('sales:history',revision)}],
      [{text:'↩️ 戻る',callback_data:cb('menu:home',revision)}]]);
}
function dateLabel(value){
  if(value===undefined||value===null)return '';
  const d=new Date(value);
  if(!Number.isFinite(d.getTime()))throw Error('invalid history date');
  const p=Object.fromEntries(new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(d).map(p=>[p.type,p.value]));
  return p.month+'/'+p.day+'　'+p.hour+':'+p.minute;
}
export function salesHistoryPanel(history,revision,page=0) {
  if(!Array.isArray(history)||!Number.isSafeInteger(page)||page<0||history.length>11)throw Error('invalid sales history');
  const lines=[['📋 取引履歴',true],''];
  for(const [i,row] of history.slice(0,10).entries()){
    if(!row||!['sale','refund','withdrawal'].includes(row.type)||!Number.isSafeInteger(row.stars)||row.stars<1)throw Error('invalid ledger history event');
    if(i)lines.push(separator);
    const date=dateLabel(row.happenedAt);
    if(date)lines.push(date,'');
    const source=row.source===undefined?'':row.source==='video'?'🎬 動画':['sticker_pack','sticker_paid_photo'].includes(row.source)?'🎨 ステッカー・絵文字':null;
    if(source===null)throw Error('invalid Stars sale source');
    const label=row.type==='withdrawal'?'引き出し':row.type==='refund'?'公式決済取消':source+'売上';
    const value=row.type==='withdrawal'?stars(row.stars):tenths(splitStarsExact(row.stars).creatorShareTenths);
    lines.push([label+'：'+(row.type==='sale'?'＋':'−')+value,true]);
  }
  if(!history.length)lines.push('履歴はありません。');
  const pages=[];
  if(page>0)pages.push({text:'◀️ 前へ',callback_data:cb('sales:history_prev',revision)});
  if(history.length>10)pages.push({text:'次へ ▶️',callback_data:cb('sales:history_next',revision)});
  return panel(lines,[...(pages.length?[pages]:[]),back(revision)]);
}
export function salesWithdrawalPanel(summary,revision,error='') {
  if(summary?.payoutReady!==true)return panel([
    ['⭐ 引き出し',true],'','引き出し処理を開始できません。残高は変更されていません。'
  ],[back(revision)]);
  const lines=[['⭐ 引き出し',true],'',['💰 残高：'+stars(summary.availableStars),true],''];
  if(error)lines.push([error,true],'','金額を変更して送信してください。');
  else lines.push('引き出す金額を数字で入力して送信してください。','','入力例：5000');
  return panel(lines,[back(revision)]);
}
export function validateSaleWithdrawalInput(text,summary) {
  if(summary?.payoutReady!==true)throw Error('official Stars transfer not enabled');
  return validateWithdrawalText(text,nonnegative(summary.availableStars,'available Stars'));
}
export {confirmedWithdrawal,WithdrawalInputError};
