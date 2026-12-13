import test from 'node:test';
import assert from 'node:assert/strict';
import {createCreatorDmCleanup,createPostgresDmCleanupStore,startInput} from '../src/telegram/creatorDmCleanup.mjs';
function fixture(){
 const records=new Map(),calls=[];let failure=false,active=101;
 const k=(owner,id)=>owner+':'+id;
 const store={
  async rememberCommand(owner,id){const key=k(owner,id);if(!records.has(key))records.set(key,{owner,id,kind:'command',status:'pending'});return records.get(key).status;},
  async activate(owner,id,previous){for(const r of records.values())if(r.owner===owner&&r.kind==='screen'&&r.status==='current'&&r.id!==id)r.status='pending';
    if(previous&&previous!==id&&!records.has(k(owner,previous)))records.set(k(owner,previous),{owner,id:previous,kind:'screen',status:'pending'});
    records.set(k(owner,id),{owner,id,kind:'screen',status:'current'});},
  async due(owner){return [...records.values()].filter(r=>r.status==='pending'&&(!owner||r.owner===owner));},
  async mark(r,status){records.get(k(r.owner,r.id)).status=status;}
 };
 const svc=createCreatorDmCleanup({api:async(method,p)=>{calls.push([method,p.message_id]);if(failure)throw Error('offline');return true;},store,sessionStore:{read:async()=>({screenMessageId:active})}});
 return {svc,calls,records,fail:v=>failure=v,setActive:v=>active=v};
}
const command={message:{chat:{type:'private',id:42},from:{id:42},message_id:99,text:'/start ved_pk_title_r2'}};
test('command cleanup is durable and retried independently of navigation, never deletes payment or group input',async()=>{
 const f=fixture();f.fail(true);assert.equal(await f.svc.consumeCommand(command),true);
 assert.equal(f.records.get('42:99').status,'pending');
 f.fail(false);assert.equal((await f.svc.sweep()).removed,1);
 assert.equal(f.records.get('42:99').status,'removed');
 await f.svc.consumeCommand(command);assert.equal(f.calls.length,2);
 assert.equal(startInput({message:{...command.message,successful_payment:{}}}),null);
 assert.equal(startInput({message:{...command.message,chat:{type:'group',id:-42}}}),null);
});
test('all menu features share one active screen and retry deletion of old screen after replacement',async()=>{
 const f=fixture();let next=102;
 const screen=f.svc.wrap({show:async(id,previous,panel)=>{assert.equal(panel.retainPrevious,true);return {messageId:next};}});
 await screen.show(42,101,{text:'video'});
 f.setActive(102);next=103;f.fail(true);
 await screen.show(42,null,{text:'sticker'});
 assert.equal(f.records.get('42:102').status,'pending');
 assert.equal(f.records.get('42:103').status,'current');
 f.setActive(103);f.fail(false);await f.svc.sweep();
 assert.equal(f.records.get('42:102').status,'removed');
 assert.equal(f.calls.some(x=>x[1]===103),false);
 assert.deepEqual([...f.records.values()].filter(x=>x.status==='current').map(x=>x.id),[103]);
});

test('Telegram bot_command entities are removed without interpreting ordinary slash-containing text as commands',()=>{
 const m=command.message;
 assert.deepEqual(startInput({message:{...m,text:'/help',entities:[{type:'bot_command',offset:0,length:5}]}}),{owner:42,id:99});
 assert.equal(startInput({message:{...m,text:'/example/file.txt',entities:[]}}),null);
});

test('private media preview uses a new message, never converts an old screen with expired deletion age',async()=>{
 const f=fixture();let next=102;
 const screen=f.svc.wrap({show:async(id,previous,panel)=>{
  assert.equal(previous,null);
  assert.equal(panel.editStickerSalePreview,false);
  return {messageId:next};
 }});
 await screen.show(42,101,{text:'GIF preview',stickerSalePreview:{type:'animation',bytes:new Uint8Array([1])},editStickerSalePreview:true});
 assert.equal(f.records.get('42:101').status,'removed');
 assert.equal(f.records.get('42:102').status,'current');
 assert.equal(f.calls.some(x=>x[1]===102),false);
});

test('confirmed protected sticker preview edits in place; text transitions invalidate reuse',async()=>{
 const f=fixture(), seen=[];let next=102;
 const screen=f.svc.wrap({show:async(owner,previous,panel)=>{
  seen.push([previous,panel.editStickerSalePreview]);
  return {messageId:previous??next++};
 }});
 const panel={text:'preview',stickerSalePreview:{type:'photo',bytes:new Uint8Array([1])},editStickerSalePreview:true};
 const first=await screen.show(42,101,panel);
 f.setActive(first.messageId);
 const second=await screen.show(42,first.messageId,panel);
 assert.equal(second.messageId,first.messageId);
 assert.deepEqual(seen,[[null,false],[102,true]]);
 assert.equal(f.records.get('42:102').status,'current');
 assert.equal(f.calls.some(x=>x[1]===102),false);
 await screen.show(42,102,{text:'menu'});
 const third=await screen.show(42,102,panel);
 assert.notEqual(third.messageId,102);
 assert.deepEqual(seen.at(-1),[null,false]);
});
test('unknown preview update is not followed by a second send or a retired active screen',async()=>{
 const f=fixture();let calls=0;
 const screen=f.svc.wrap({show:async(owner,previous,panel)=>{
  calls++;
  if(calls===1)return {messageId:102};
  assert.equal(previous,102);
  throw Error('STICKER_PREVIEW_EDIT_RESULT_UNKNOWN');
 }});
 const panel={text:'preview',stickerSalePreview:{type:'photo',bytes:new Uint8Array([1])},editStickerSalePreview:true};
 await screen.show(42,101,panel);f.setActive(102);
 await assert.rejects(()=>screen.show(42,102,panel),/UNKNOWN/);
 assert.equal(calls,2);
 assert.equal(f.records.get('42:102').status,'current');
});

test('retired screen retry is enabled only for verified long-age mutation and never deletes current screen',async()=>{
 for(const enabled of [false,true]){
  const calls=[];let pending=false;
  const svc=createCreatorDmCleanup({verifiedLongAgeMutation:enabled,api:async(method,p)=>{calls.push([method,p.message_id]);return true;},sessionStore:{read:async()=>({screenMessageId:101})},store:{
   async requeueRetiredScreens(owner,limit){assert.equal(limit,5);calls.push(['requeue',owner]);pending=true;},
   async due(){return pending?[{owner:42,id:99,kind:'screen'},{owner:42,id:101,kind:'screen'}]:[];},
   async mark(row,status){assert.equal(row.id,99);assert.equal(status,'removed');}
  }});
  await svc.sweep();
  assert.deepEqual(calls,enabled?[['requeue',null],['deleteMessage',99]]:[]);
 }
});
test('retired-screen SQL is bounded and excludes active screens, active anchors, input and payment history',async()=>{
 let sql,args;const store=createPostgresDmCleanupStore({query:async(s,a)=>{sql=s;args=a;return {rowCount:1};}});
 assert.equal(await store.requeueRetiredScreens(42,5),1);
 assert.deepEqual(args,[42,5]);assert.match(sql,/status='retired'/);assert.match(sql,/kind IN \('screen','aux'\)/);
 assert.match(sql,/screen_message_id=d.message_id OR s.screen_message_id=d.anchor_id/);
 assert.match(sql,/attempts<5/);assert.match(sql,/LIMIT \$2 FOR UPDATE OF d SKIP LOCKED/);
 await assert.rejects(()=>store.requeueRetiredScreens(42,6),/SCOPE_INVALID/);
});
