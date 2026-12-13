import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresPostingReceiptStore } from '../src/sales/pgPostingReceipts.mjs';

function read(row){
  const store=createPostgresPostingReceiptStore({query:async()=>({rows:[row],rowCount:1})});
  return store.read('listing:1');
}
test('malformed persisted paid acknowledgments cannot be returned as sent',async()=>{
  for(const value of ['0','-1','9007199254740993','1.5','1e2',true]){
    await assert.rejects(()=>read({status:'sent',free_message_ids:['21','22'],paid_message_id:value}),/PERSISTED_PAID_MESSAGE_ID_INVALID/);
  }
});
test('sent receipt must contain a complete album and positive acknowledgment',async()=>{
  for(const row of [
    {status:'sent',free_message_ids:null,paid_message_id:'23'},
    {status:'sent',free_message_ids:['21','21'],paid_message_id:'23'},
    {status:'sent',free_message_ids:['21'],paid_message_id:'23'},
    {status:'sent',free_message_ids:['21','22'],paid_message_id:null}
  ])await assert.rejects(()=>read(row),/PERSISTED_(FREE_MESSAGE_IDS|SENT_RECEIPT)_INVALID/);
});
test('valid Rich one-item, historical two-item, current three-item, and unknown receipts remain readable',async()=>{
  for(const ids of [['21'],['21','22'],['21','22','23']]){
    // An invoice may intentionally use the last album message as its acknowledgment.
    const expected=ids.map(Number);
    assert.deepEqual(await read({status:'sent',free_message_ids:ids,paid_message_id:ids.at(-1)}),{status:'sent',freeMessageIds:expected,paidMessageId:expected.at(-1)});
  }
  assert.deepEqual(await read({status:'needs_reconcile',free_message_ids:null,paid_message_id:null}),{status:'needs_reconcile',freeMessageIds:null,paidMessageId:null});
});
