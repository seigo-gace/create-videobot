import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {createStickerShopServer} from '../src/stickers/shopHttp.mjs';
const token='987654321:'+'b'.repeat(40),pid='sp_'+'e'.repeat(24),now=1700000000000;
function signed(){
 const d={auth_date:String(Math.floor(now/1000)),user:JSON.stringify({id:71,first_name:'Shopper'})};
 const secret=createHmac('sha256','WebAppData').update(token).digest();
 const data=Object.entries(d).sort(([a],[b])=>a.localeCompare(b,'en')).map(([k,v])=>k+'='+v).join('\n');
 return new URLSearchParams({...d,hash:createHmac('sha256',secret).update(data).digest('hex')}).toString();
}
test('legacy buyer MiniApp enters the same native DM and never creates an invoice',async()=>{
 const calls=[];
 const product={product_id:pid,version:1,title:'ちびキャラ',kind:'regular',status:'published',
  price_stars:50,management_fee_bps:3000,fee_policy_id:'sticker-admin-30-20261113',
  fee_terms_accepted_at:'2026-11-13',items:[{file_id:'aBcDEF_10'},{file_id:'aBcDEF_11'}]};
 const pool={query:async(sql,args)=>{
  if(sql.includes('videobot_sticker_paid_photo_sales'))return {rowCount:0,rows:[]};
  if(sql.includes('videobot_sticker_orders')&&sql.includes("invoice_state='paid'"))
   return {rowCount:0,rows:[]};
  throw Error('Unexpected SQL');
 }};
 const salesStore={
  getPublished:async id=>{assert.equal(id,pid);return product;},
  reserveOrder:async()=>{throw Error('legacy order reservation forbidden');},
  startInvoice:async()=>{throw Error('legacy invoice creation forbidden');}
 };
 const api=async(name,body)=>{
  assert.equal(name,'getMe');assert.deepEqual(body,{});calls.push(name);
  return {is_bot:true,username:'CreateVdobot'};
 };
 const server=createStickerShopServer({pool,salesStore,telegramApi:api,botToken:token,
  preview:async()=>Buffer.from('GIF89a'),now:()=>now});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+server.address().port;
 const post=async(path,body)=>{
  const r=await fetch(base+path,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({initData:signed(),productId:pid,...body})});
  return {status:r.status,data:await r.json()};
 };
 try{
  let page=await fetch(base+'/shop?product='+pid);
  assert.equal(page.status,200);assert.match(await page.text(),/パックを読み込み中/);
  assert.match(page.headers.get('content-security-policy')??'',/frame-ancestors https:\/\/web\.telegram\.org/);
  assert.equal(page.headers.has('x-frame-options'),false);
  let catalog=await post('/api/catalog');
  assert.equal(catalog.status,200);
  assert.equal(catalog.data.items.length,2);
  assert.equal(catalog.data.priceStars,50);
  assert.ok(catalog.data.items[0].url.includes('/api/preview/'));
  const pic=await fetch(base+catalog.data.items[0].url);
  assert.equal(pic.status,200);assert.equal(pic.headers.get('content-type'),'image/gif');
  const dmUrl='https://t.me/CreateVdobot?start=buy_'+pid;
  const native=await post('/api/catalog',{nativeEntry:true});
  assert.deepEqual(native,{status:200,data:{botUrl:dmUrl}});
  for(const acceptTerms of [true,false]){
   const legacy=await post('/api/invoice',{acceptTerms});
   assert.deepEqual(legacy,{status:409,data:{error:'native_dm_required',botUrl:dmUrl}});
  }
  assert.deepEqual(calls,['getMe','getMe','getMe']);
  const invalid=await post('/api/catalog',{nativeEntry:true,productId:'invalid'});
  assert.equal(invalid.status,403);
  const forged=await post('/api/invoice',{initData:'auth_date=123&hash=abc',acceptTerms:true});
  assert.equal(forged.status,403);
  const js=await fetch(base+'/shop/app.js?v=native-dm-20261130');
  assert.equal(js.status,200);assert.equal(js.headers.get('cache-control'),'no-store');
  const script=await js.text();
  assert.match(script,/openTelegramLink/);assert.doesNotMatch(script,/openInvoice/);
  const owner=await fetch(base+'/shop/my-pack');
  assert.equal(owner.status,200);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
