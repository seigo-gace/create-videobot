import test from 'node:test';
import assert from 'node:assert/strict';
import {publishVideoListing} from '../src/telegram/paidListingPublisher.mjs';
function deps(receipt,claim={claimed:false}){
 const calls=[];
 return {calls,listing:{id:'sale001',sellerId:'creator1',revision:1,title:'fixture',priceStars:300,thumbnail:{fileId:'photo001',secondFileId:'photo002'},sample:{fileId:'sample001',durationSeconds:60},paidVideo:{fileId:'main001'},rightsVerified:true,adultConsentVerified:true,ownerConfirmedPublish:true,feeTermsAccepted:true,managementFeeBps:3000},
  getVerifiedVideoTopic:async()=>({id:9,purpose:'video_sale',board:'video_chat',chatId:-100123,threadId:777,title:'sale',enabled:true,verified:true}),
  store:{read:async()=>receipt,claim:async()=>{calls.push('claim');return claim;},recordFree:async()=>{},recordPaid:async()=>{},markUnknown:async()=>{}},telegramApi:async()=>{calls.push('telegram');throw Error('unexpected send');}};
}
test('invalid sent receipts from an injected store never produce success or authorize a claim',async()=>{
 for(const [freeMessageIds,paidMessageId] of [[[21,22],0],[[21,21],23],[[21],23],[[21,22],-1],[[21,22],null],[null,23]]){
  const d=deps({status:'sent',freeMessageIds,paidMessageId});
  await assert.rejects(()=>publishVideoListing(d),/PUBLISH_NEEDS_RECONCILE/);assert.deepEqual(d.calls,[]);
 }
});
test('valid rich and historical sent receipts remain idempotent',async()=>{
 for(const [freeMessageIds,paidMessageId] of [[[21],21],[[21,22],22],[[21,22,23],24]]){
  const d=deps({status:'sent',freeMessageIds,paidMessageId});assert.equal((await publishVideoListing(d)).alreadySent,true);assert.deepEqual(d.calls,[]);
 }
});
test('fresh claim with an existing external effect cannot authorize a second send',async()=>{
 for(const receipt of [{status:'sending',freeMessageIds:[21,22],paidMessageId:null},{status:'sending',freeMessageIds:null,paidMessageId:23}]){
  const d=deps(receipt,{claimed:true});await assert.rejects(()=>publishVideoListing(d),/PUBLISH_NEEDS_RECONCILE/);assert.ok(!d.calls.includes('telegram'));
 }
});
