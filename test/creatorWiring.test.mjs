import test from 'node:test';
import assert from 'node:assert/strict';
import {createVideoBotSourceModule} from '../src/telegram/creatorWiring.mjs';

const secret='a'.repeat(28);
function deps(){
  const calls=[];
  const moduleConfig={
    pool:{async query(sql,args){calls.push({type:'sql',sql,args});throw new Error('DB query not expected in blocked test');},async connect(){return {query:this.query.bind(this),release(){}};}},
    telegramApi:async(method)=>{calls.push({type:'telegram',method});throw new Error('network not expected');},
    screenTransport:{show:async()=>{calls.push({type:'screen'});return {messageId:50};}},
    gateOwner:{verifyStarsPriceOwner:async()=>true,
      async getVerifiedVideoTopic(){calls.push({type:'topic'});return {
        id:9,purpose:'video_sale',board:'video_chat',chatId:-100123,threadId:11,
        title:'Verified sale topic',enabled:true,verified:true
      };},
      async verifyMembership(){calls.push({type:'membership'});return false;}

    },
    mediaPorts:{fetchSource:async()=>{throw Error('no media reads');},
      saveGenerated:async()=>{throw Error('no media saves');}},
    webhookSecret:secret
  };
  return {moduleConfig,calls};
}
function listing() {
  return {id:'video001',sellerId:'44',revision:1,title:'Example',priceStars:300,
    thumbnail:{fileId:'photo001',secondFileId:'photo002'},sample:{fileId:'sample001',durationSeconds:30},
    paidVideo:{fileId:'main001'},rightsVerified:true,adultConsentVerified:true,
    feeTermsAccepted:true,managementFeeBps:3000,ownerConfirmedPublish:true};
}
test('Source composition refuses missing verified GATE and screen providers',()=>{
 const x=deps();
 for(const key of ['getVerifiedVideoTopic','verifyMembership']){
  const previous=x.moduleConfig.gateOwner[key];
  delete x.moduleConfig.gateOwner[key];
  assert.throws(()=>createVideoBotSourceModule(x.moduleConfig),/verified GATE owner provider missing/);
  x.moduleConfig.gateOwner[key]=previous;
 }
 assert.ok(typeof createVideoBotSourceModule({...x.moduleConfig,screenTransport:null}).handleTelegramWebhook==='function');
 assert.throws(()=>createVideoBotSourceModule({...x.moduleConfig,mediaPorts:null}),/Telegram fetcher credentials unavailable/);
});
test('a configured topic can be read from the composed publisher without developer release checks',async()=>{
 const x=deps();
 const bot=createVideoBotSourceModule(x.moduleConfig);
 assert.ok(typeof bot.handleTelegramWebhook==='function');
 assert.ok(typeof bot.handleCreatorUpdate==='function');
 await assert.rejects(()=>bot.publishListing(listing()),/DB query not expected/);
 assert.deepEqual(x.calls.map(c=>c.type),['topic','sql']);
});
test('fee agreement denial precedes all GATE, DB and Telegram side effects',async()=>{
 const x=deps();const bot=createVideoBotSourceModule(x.moduleConfig);
 const l=listing();l.feeTermsAccepted=false;
 await assert.rejects(()=>bot.publishListing(l),/fee agreement required/);
 assert.equal(x.calls.length,0);
});
test('invalid webhook token is rejected before decoding payload or querying database',async()=>{
 const x=deps();const bot=createVideoBotSourceModule(x.moduleConfig);
 await assert.rejects(()=>bot.handleTelegramWebhook({
   secretHeader:'wrong'+'x'.repeat(25),body:Buffer.from('not json')
 }),/webhook authorization failed/);
 assert.deepEqual(x.calls,[]);
});

test('source wiring accepts the concrete Telegram file adapters only with token and verified private storage provider',()=>{
 const x=deps(),token='1234:'+('A'.repeat(36));
 delete x.moduleConfig.mediaPorts;
 assert.throws(()=>createVideoBotSourceModule(x.moduleConfig),/Telegram fetcher credentials unavailable/);
 const built=createVideoBotSourceModule({...x.moduleConfig,
  botToken:token,verifyPrivateMediaStore:async()=>({
    kind:'private_video_media_store',verified:true,private:true,chatId:-100123
  }),storageApproved:false,
  fetchImpl:async()=>{throw Error('unexpected network');}
 });
 assert.equal(typeof built.handleCreatorUpdate,'function');
 assert.equal(x.calls.length,0);
});

test('unverified or failing Stars Owner provider refuses paid publication before side effects',async()=>{
 for(const verifier of [undefined,async()=>false,async()=>{throw Error('offline')},()=>{throw Error('offline')}]){
  const x=deps();x.moduleConfig.gateOwner.verifyStarsPriceOwner=verifier;
  const bot=createVideoBotSourceModule(x.moduleConfig);
  await assert.rejects(()=>bot.publishListing(listing()),e=>e.code==='VIDEO_PUBLICATION_PRE_SEND_REJECTED'&&e.message==='STARS_PRICING_OWNER_ONLY');
  assert.deepEqual(x.calls,[]);
 }
});
