import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createPostgresOwnerUpdateQueue} from '../src/runtime/creatorOwnerUpdateJobs.mjs';

function fixture({completionFails=false,receiptMismatch=false,recoveryWriteFails=false}={}){
 let state='queued',receipt='absent',calls=0,unknown=0;
 const payload={update_id:101,message:{chat:{id:9,type:'private'},from:{id:9},text:'owner DM'}};
 const digest=createHash('sha256').update(JSON.stringify(payload)).digest('hex');
 const pool={query:async (sql,params)=>{
  if(sql.includes('WITH candidate AS')){
   if(state!=='queued')return {rowCount:0,rows:[]};
   state='running';return {rowCount:1,rows:[{update_id:101,owner_id:9,job_kind:'normal',payload}]};
  }
  if(sql.includes('SELECT j.update_id,j.owner_id,j.payload,w.payload_sha256')){
   return {rows:state==='running'&&receipt==='completed'?
    [{update_id:101,owner_id:9,payload,receipt_sha:receiptMismatch?'f'.repeat(64):digest}]:[]};
  }
  if(sql.includes("SET status='completed'")&&sql.includes('EXISTS (SELECT 1')){
   assert.deepEqual(params,[101,9,digest]);
   if(recoveryWriteFails)return {rowCount:0,rows:[]};
   if(state==='running'&&receipt==='completed'&&!receiptMismatch){state='completed';return {rowCount:1,rows:[{update_id:101}]};}
   return {rowCount:0,rows:[]};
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

test('same update ID with a different payload receipt never confirms a crashed job',async()=>{
 const f=fixture({completionFails:true,receiptMismatch:true});
 const queue=createPostgresOwnerUpdateQueue(f.pool);
 await assert.rejects(()=>queue.runOne(f.handler,'a'.repeat(32)),/DB_COMPLETION_WRITE_FAILED/);
 assert.deepEqual(await createPostgresOwnerUpdateQueue(f.pool).recover(),{confirmed:0,unstarted:0,needsReconcile:1});
 assert.deepEqual(f.read(),{state:'needs_reconcile',receipt:'completed',calls:1,unknown:1});
});
test('recovery requires a durable exact CAS result, not merely the candidate receipt',async()=>{
 const f=fixture({completionFails:true,recoveryWriteFails:true});
 const queue=createPostgresOwnerUpdateQueue(f.pool);
 await assert.rejects(()=>queue.runOne(f.handler,'a'.repeat(32)),/DB_COMPLETION_WRITE_FAILED/);
 await assert.rejects(()=>createPostgresOwnerUpdateQueue(f.pool).recover(),/OWNER_JOB_RECOVERY_NOT_DURABLE/);
 assert.deepEqual(f.read(),{state:'running',receipt:'completed',calls:1,unknown:0});
});
