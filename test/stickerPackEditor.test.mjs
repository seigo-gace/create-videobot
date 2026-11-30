import test from 'node:test';
import assert from 'node:assert/strict';
import {createStickerPackEditor,PACK_SELLER_TERMS_VERSION} from '../src/telegram/stickerPackEditor.mjs';
import {PRICE_PRESETS} from '../src/telegram/creatorUi.mjs';

const owner=42,termsUrl='https://example.test/terms.html';
function fixture({fail=false,dmCleanup,events=[],canSetStars}={}){
 let state=null,panel=null,seq=100,applyCalls=[],prepared=0,apiCalls=[],rows={regular:[{packName:'demo_by_CreateVdobot',title:'既存パック',count:2,price:50,saleStatus:'published'}],custom_emoji:[]};
 const owned={kind:'regular',packName:'demo_by_CreateVdobot',title:'既存パック',baseTitle:'既存パック',description:'説明',price:50,accepted:true,termsVersion:PACK_SELLER_TERMS_VERSION,termsUrl,termsAcceptedAt:'2026-11-30T00:00:00Z',saleStatus:'published',items:[{file_id:'asset1',file_unique_id:'u1',emoji:'😀',existing:true},{file_id:'asset2',file_unique_id:'u2',emoji:'😢',existing:true}]};
 const clone=x=>structuredClone(x);
 const store={read:async()=>clone(state),write:async(id,rev,next)=>{assert.equal(id,owner);assert.equal(rev,state?.revision??0);assert.equal(next.revision,rev+1);state=clone(next);events.push('persist');},setScreen:async(id,rev,messageId)=>{assert.equal(rev,state.revision);state.screenMessageId=messageId;}};
 const editor=createStickerPackEditor({canSetStars,dmCleanup,api:async(method,params)=>{apiCalls.push({method,params});return true;},sessionStore:store,screenTransport:{show:async(id,prev,p)=>{events.push('render');panel=p;return {messageId:prev??++seq};}},
  catalog:{list:async(id,kind)=>clone(rows[kind]),open:async(id,name)=>name===owned.packName?clone(owned):null},
  prepare:async({owner,kind,sourceFileId})=>({owner,sourceFileId,file_id:'converted_'+(++prepared),file_unique_id:'new_'+prepared,format:'static'}),
  preview:async item=>({type:'photo',bytes:new Uint8Array([Number(item.file_id.at(-1))||1])}),termsUrl,
  apply:async({pending,checkpoint})=>{
   applyCalls.push(clone(pending));
   if(fail&&applyCalls.length===1){await checkpoint({...pending,step:1,work:{type:'add'}});throw Error('unknown');}
   const d=pending.draft;
   if(pending.mode==='delete'){rows[d.kind]=rows[d.kind].filter(x=>x.packName!==d.packName);}
   else{rows[d.kind]=[{packName:d.packName??'new_by_CreateVdobot',title:d.title,count:d.items.length,price:d.price,saleStatus:'published'}];}
   return {verified:true};
  }});
 const msg=payload=>editor.handle({message:{chat:{id:owner,type:'private'},from:{id:owner},message_id:++seq,...payload}});
 const tap=async a=>{
  const btn=panel.reply_markup.inline_keyboard.flat().find(b=>b.callback_data?.startsWith('pk:'+a+'|'));
  assert.ok(btn,'missing '+a);
  return editor.handle({callback_query:{id:'cb_'+(++seq),from:{id:owner},message:{chat:{id:owner,type:'private'},message_id:state.screenMessageId},data:btn.callback_data}});
 };
 const field=async a=>{
  const e=panel.entities?.find(e=>e.url.includes('ved_pk_'+a+'_r'));
  assert.ok(e,'missing field '+a);
  return msg({text:'/start '+e.url.split('start=')[1]});
 };
 return {tap,field,msg,apiCalls,media:id=>msg({photo:[{file_id:id,file_size:100}]}),editor,applyCalls,get state(){return state},get panel(){return panel},get prepared(){return prepared}};
}
test('first screen switches kind and new pack inherits selection; material creation is separate',async()=>{
 const f=fixture();
 await f.msg({text:'/start sticker'});
 assert.match(f.panel.text,/ステッカー一覧/);
 assert.deepEqual(f.panel.reply_markup.inline_keyboard.map(r=>r.map(b=>b.text)),[['✓ 🎨 ステッカー','😀 絵文字'],['🔙 戻る','🆕 新規パック作成']]);
 await f.tap('kind_custom_emoji');assert.match(f.panel.text,/絵文字一覧/);
 await f.tap('new');assert.match(f.panel.text,/新規絵文字パック作成/);
 assert.deepEqual(f.panel.reply_markup.inline_keyboard.map(r=>r.map(b=>b.text)),[['❌ キャンセル']]);
 await f.msg({text:'新しい絵文字'});assert.match(f.panel.text,/収録素材：0個/);
 assert.equal(f.prepared,0);assert.equal(f.applyCalls.length,0);
 await f.tap('add');await f.media('raw1');await f.media('raw2');await f.media('raw3');
 assert.match(f.panel.text,/プレビュー：3 \/ 3/);assert.equal(f.prepared,3);
 assert.equal(f.state.packEditor.draft.items.length,0);assert.equal(f.state.packEditor.batch.length,3);
 const first=f.panel.stickerSalePreview.bytes[0];await f.tap('page_0');assert.notEqual(f.panel.stickerSalePreview.bytes[0],first);
 await f.tap('add_done');assert.match(f.panel.text,/収録素材：3個/);
 await f.field('price');await f.tap('price_'+PRICE_PRESETS[0]);await f.tap('save');
 assert.match(f.panel.text,/投稿前の規約/);assert.equal(f.applyCalls.length,0);
 await f.tap('agree');assert.equal(f.applyCalls.length,1);
 assert.equal(f.applyCalls[0].draft.kind,'custom_emoji');assert.equal(f.applyCalls[0].draft.items.length,3);
 assert.match(f.panel.text,/^✅ 登録が完了しました。\n\n😀 絵文字一覧/);
 assert.equal(f.state.packEditor.pending,null);
});
test('existing pack edit buttons, staged changes and cancellation, then modify and return directly',async()=>{
 const f=fixture();await f.msg({text:'/start sticker'});await f.field('open_0');
 assert.deepEqual(f.panel.reply_markup.inline_keyboard.at(-1).map(b=>b.text),['✅ 変更','❌ キャンセル','🗑 削除']);
 await f.field('items');await f.field('emoji');await f.msg({text:'💖'});
 assert.equal(f.state.packEditor.draft.items[0].emoji,'💖');
 await f.tap('editor');await f.tap('add');await f.media('raw1');await f.tap('add_done');
 assert.equal(f.state.packEditor.draft.items.length,3);await f.tap('cancel');
 assert.equal(f.applyCalls.length,0);
 await f.field('open_0');assert.equal(f.state.packEditor.draft.items.length,2);assert.equal(f.state.packEditor.draft.items[0].emoji,'😀');
 await f.field('price');await f.tap('price_'+PRICE_PRESETS[1]);await f.tap('save');
 assert.equal(f.applyCalls.length,1);assert.equal(f.applyCalls[0].mode,'change');
 assert.match(f.panel.text,/^✅ 変更が完了しました。\n\n🎨 ステッカー一覧/);
 await f.field('open_0');await f.tap('delete');assert.equal(f.applyCalls.length,1);
 await f.tap('delete_confirm');assert.equal(f.applyCalls[1].mode,'delete');
 assert.match(f.panel.text,/^✅ 削除が完了しました。\n\n🎨 ステッカー一覧/);
});
test('unknown operation retains checkpoint and resumes same pending identity, not a new commit',async()=>{
 const f=fixture({fail:true});await f.msg({text:'/start sticker'});await f.field('open_0');
 await f.tap('save');assert.equal(f.state.packEditor.view,'pending');assert.equal(f.state.packEditor.pending.step,1);
 const id=f.state.packEditor.pending.id;await f.tap('resume');assert.equal(f.applyCalls[1].id,id);assert.equal(f.applyCalls[1].step,1);
 assert.match(f.panel.text,/^✅ 変更が完了しました。/);
});
test('unowned DM and stale callback do not mutate a pack',async()=>{
 const f=fixture();await f.msg({text:'/start sticker'});
 const before=f.state.revision;
 const r=await f.editor.handle({callback_query:{id:'bad',from:{id:99},message:{chat:{id:owner,type:'private'},message_id:f.state.screenMessageId},data:'pk:new|r'+before}});
 assert.equal(r.handled,false);assert.equal(f.state.revision,before);
 await f.editor.handle({callback_query:{id:'stale',from:{id:owner},message:{chat:{id:owner,type:'private'},message_id:f.state.screenMessageId},data:'pk:new|r999'}});
 assert.equal(f.state.revision,before);assert.equal(f.applyCalls.length,0);
});

test('reopen pack list sends a fresh screen and retires the previous message, without deleting purchases',async()=>{
 const f=fixture();await f.msg({text:'/start sticker'});const old=f.state.screenMessageId;
 await f.msg({text:'/start'});assert.notEqual(f.state.screenMessageId,old);
 assert.match(f.panel.text,/ステッカー一覧/);
 assert.deepEqual(f.apiCalls.filter(x=>x.method==='deleteMessage').map(x=>x.params.message_id),[old]);
});

test('obsolete bot-owned pack screen is retired, while latest draft and revision are preserved',async()=>{
 const f=fixture();await f.msg({text:'/start sticker'});const old=f.state.screenMessageId;
 await f.msg({text:'/start'});const current=f.state.screenMessageId;
 await f.editor.handle({callback_query:{id:'old',from:{id:owner},message:{chat:{id:owner,type:'private'},message_id:old,from:{is_bot:true,username:'CreateVdobot'},reply_markup:{inline_keyboard:[[{callback_data:'pk:new|r1'}]]}},data:'pk:new|r1'}});
 assert.equal(f.state.screenMessageId,current);assert.equal(f.state.packEditor.view,'list');
 assert.equal(f.applyCalls.length,0);
 assert.ok(f.apiCalls.some(x=>x.method==='deleteMessage'&&x.params.message_id===old));
});

test('accepted pack editor input is durably persisted and consumed before visible render',async()=>{
 const events=[];
 const f=fixture({events,dmCleanup:{retire:async(owner,id)=>{events.push('retire');return true;}}});
 await f.msg({text:'/start sticker'});await f.tap('new');
 events.length=0;
 await f.msg({text:'Test pack'});
 assert.deepEqual(events,['persist','retire','render']);
 await f.field('price');await f.tap('custom');
 events.length=0;
 await f.msg({text:'0'});
 assert.deepEqual(events,['persist','render']);
 assert.match(f.panel.text,/1〜25000/);
 events.length=0;
 await f.msg({text:'101'});
 assert.deepEqual(events,['persist','retire','render']);
 assert.equal(f.state.packEditor.draft.price,101);
});

for(const kind of ['regular','custom_emoji'])test('non-owner free '+kind+' registration and forged price denial',async()=>{
 const f=fixture({canSetStars:async()=>false});await f.msg({text:'/start sticker'});if(kind==='custom_emoji')await f.tap('kind_custom_emoji');await f.tap('new');await f.msg({text:'無料パック'});
 assert.ok(!f.panel.entities?.some(e=>e.url.includes('ved_pk_price_')));
 await f.editor.handle({callback_query:{id:'forged',from:{id:owner},message:{chat:{id:owner,type:'private'},message_id:f.state.screenMessageId},data:'pk:price_50|r'+f.state.revision}});
 assert.equal(f.state.packEditor.draft.price,null);await f.tap('add');await f.media('raw1');await f.tap('add_done');await f.tap('save');assert.match(f.panel.text,/無料/);await f.tap('agree');assert.equal(f.applyCalls.length,1);assert.equal(f.applyCalls[0].draft.price,null);assert.equal(f.applyCalls[0].draft.kind,kind);
});
