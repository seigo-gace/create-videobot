import test from 'node:test';
import assert from 'node:assert/strict';
import {createPostgresOwnerUpdateQueue} from '../src/runtime/creatorOwnerUpdateJobs.mjs';

function fixture({completionFails=false}={}){
 let state='queued',receipt='absent',calls=0,unknown=0;
 const payload={update_id:101,message:{chat:{id:9,type:'private'},from:{id:9},text:'owner DM'}};
 const pool={query:async sql=>{
  if(sql.includes('WITH candidate AS')){
   if(state!=='queued')return {rowCount:0,rows:[]};
   state='running';return {rowCount:1,rows:[{update_id:101,owner_id:9,job_kind:'normal',payload}]};
  }
  if(sql.includes("SET status='completed'")&&sql.includes('EXISTS (SELECT 1')){
   if(state==='running'&&receipt==='completed'){state='completed';return {rowCount:1};}
   return {rowCount:0};
  }
  if(sql.includes("SET status='queued'"))return {rowCount:0};
  if(sql.includes("SET status='completed'")){
   if(completionFails)throw Error('DB_COMPLETION_WRITE_FAILED');
   state='completed';return {rowCount:1};
  }
  if(sql.includes("SET status='needs_reconcile'")){
   if(state==='running'){state='needs_reconcile';unknown++;return {rowCount:1};}
   return {rowCount:0};
  }
  throw Error('unexpected SQL');
 }};
 const handler=async()=>{calls++;receipt='completed';return {accepted:true,updateId:101};};
 return {pool,handler,read:()=>({state,receipt,calls,unknown})};
}
test('accepted durable webhook receipt plus queue completion write failure is recoverable without replay',async()=>{
 const f=fixture({completionFails:true});
 const queue=createPostgresOwnerUpdateQueue(f.pool);
 await assert.rejects(()=>queue.runOne(f.handler,'a'.repeat(32)),/DB_COMPLETION_WRITE_FAILED/);
 assert.deepEqual(f.read(),{state:'running',receipt:'completed',calls:1,unknown:0});
 const restarted=createPostgresOwnerUpdateQueue(f.pool);
 assert.deepEqual(await restarted.recover(),{confirmed:1,unstarted:0,needsReconcile:0});
 assert.deepEqual(await restarted.runOne(f.handler,'a'.repeat(32)),{hadWork:false});
 assert.deepEqual(f.read(),{state:'completed',receipt:'completed',calls:1,unknown:0});
});
test('handler outcome unknown remains blocked and is never replayed',async()=>{
 const f=fixture();
 const queue=createPostgresOwnerUpdateQueue(f.pool);
 const result=await queue.runOne(async()=>{throw Error('WEBHOOK_UPDATE_NEEDS_RECONCILE');},'a'.repeat(32));
 assert.equal(result.needsReconcile,true);assert.equal(f.read().state,'needs_reconcile');
 assert.deepEqual(await queue.runOne(f.handler,'a'.repeat(32)),{hadWork:false});
 assert.equal(f.read().calls,0);
});
test('normal completion returns confirmed only after queue receipt is written',async()=>{
 const f=fixture();
 const queue=createPostgresOwnerUpdateQueue(f.pool);
 assert.equal((await queue.runOne(f.handler,'a'.repeat(32))).confirmed,true);
 assert.deepEqual(f.read(),{state:'completed',receipt:'completed',calls:1,unknown:0});
});
