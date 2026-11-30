import test from 'node:test';
import assert from 'node:assert/strict';
import {salesOverviewPanel,salesWithdrawalPanel,salesHistoryPanel,validateSaleWithdrawalInput,confirmedWithdrawal,WithdrawalInputError} from '../src/telegram/salesPanel.mjs';
const summary={grossStars:10000,videoGrossStars:8000,stickerGrossStars:2000,netRecordedStars:10000,managementFeeTenths:30000,creatorShareTenths:70000,payoutReady:false};
test('approved compact accounting screen, real Telegram bold entities and buttons',()=>{
 const p=salesOverviewPanel(summary,5);
 assert.equal(p.text,['⭐ 売上・引き出し','','📊 売上','','🎬 動画：⭐8,000','','🎨 ステッカー・絵文字：⭐2,000','──────────────────','総売上：⭐10,000','※売上の30%は運営費として差し引かれます','','💰 残高：⭐7,000'].join('\n'));
 assert.deepEqual(p.entities.map(e=>p.text.slice(e.offset,e.offset+e.length)),['⭐ 売上・引き出し','📊 売上','総売上：⭐10,000','💰 残高：⭐7,000']);
 assert.deepEqual(p.reply_markup.inline_keyboard.map(r=>r.map(b=>b.text)),[['⭐ 引き出す','📋 履歴'],['↩️ 戻る']]);
 assert.equal(p.reply_markup.inline_keyboard[0][0].callback_data,'sales:withdraw|r5');
 assert.throws(()=>validateSaleWithdrawalInput('5000',summary),/not enabled/);
 assert.match(salesWithdrawalPanel(summary,5).text,/残高は変更されていません/);
});
test('withdrawal input layout and validation do not move funds',()=>{
 const ready={...summary,payoutReady:true,availableStars:2000};
 assert.match(salesOverviewPanel(ready,5).text,/残高：⭐2,000/);
 assert.match(salesWithdrawalPanel(ready,5).text,/入力例：5000/);
 assert.match(salesWithdrawalPanel(ready,5,'❌ 残高不足です。').text,/残高不足/);
 assert.equal(validateSaleWithdrawalInput('100',ready),100);
 assert.throws(()=>validateSaleWithdrawalInput('3000',ready),e=>e instanceof WithdrawalInputError&&e.code==='INSUFFICIENT');
 assert.throws(()=>confirmedWithdrawal({amount:100,availableBefore:210,officialTransferConfirmed:false}));
});
test('refund-adjusted ledger arithmetic, exact fractional balance and category validation',()=>{
 assert.match(salesOverviewPanel({grossStars:400,videoGrossStars:300,stickerGrossStars:100,netRecordedStars:301,payoutReady:false},6).text,/残高：⭐210\.7/);
 assert.throws(()=>salesOverviewPanel({...summary,managementFeeTenths:9},6),/fee split mismatch/);
 assert.throws(()=>salesOverviewPanel({...summary,videoGrossStars:9},6),/category totals mismatch/);
});
test('history uses net credit, withdrawal without second fee, JST and pagination',()=>{
 const entries=[{type:'sale',stars:500,source:'video',happenedAt:'2026-11-30T06:20:00Z'},{type:'refund',stars:100,source:'sticker_pack'},{type:'withdrawal',stars:50}];
 const p=salesHistoryPanel(entries,12);
 assert.match(p.text,/11\/30　15:20\n\n🎬 動画売上：＋⭐350/);
 assert.match(p.text,/公式決済取消：−⭐70/);
 assert.match(p.text,/引き出し：−⭐50/);
 assert.equal(p.reply_markup.inline_keyboard[0][0].callback_data,'sales:back|r12');
 assert.equal(salesHistoryPanel(Array.from({length:11},()=>entries[0]),13).reply_markup.inline_keyboard[0][0].callback_data,'sales:history_next|r13');
 assert.equal(salesHistoryPanel(entries,14,1).reply_markup.inline_keyboard[0][0].callback_data,'sales:history_prev|r14');
 assert.throws(()=>salesHistoryPanel([{type:'sale',stars:-1}],1),/invalid/);
});
