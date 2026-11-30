import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCreatorSchema,assertCreatorSchemaApplied,CREATOR_SCHEMA_MIGRATION_COUNT} from '../src/runtime/creatorMigrate.mjs';

function pool({failAt}={}){
 const calls=[],released=[];
 return {calls,released,async connect(){return {
  async query(sql){
   calls.push(sql);
   if(failAt&&sql.includes(failAt))throw Error('migration blocked by history');
   return {rows:[],rowCount:0};
  },
  release(){released.push(true);}
 };}};
}
test('all current VideoBot migrations run in one locked transaction with no GATE mutations',async()=>{
 const db=pool(),loaded=[];
 const result=await applyCreatorSchema({pool:db,loadSql:async name=>{
  loaded.push(name);return 'CREATE TABLE IF NOT EXISTS test_'+loaded.length+' (id int)';
 }});
 assert.deepEqual(result,{applied:true,migrations:CREATOR_SCHEMA_MIGRATION_COUNT});
 assert.doesNotThrow(()=>assertCreatorSchemaApplied(result));
 assert.equal(loaded.length,CREATOR_SCHEMA_MIGRATION_COUNT);
 assert.match(loaded[0],/^001_video_post_receipts/);
 assert.match(loaded.at(-1),/^026_sticker_pack_seller_terms/);
 assert.equal(db.calls[0],'BEGIN');
 assert.match(db.calls[1],/pg_advisory_xact_lock/);
 assert.equal(db.calls.at(-1),'COMMIT');
 assert.equal(db.released.length,1);
});
test('historical management-fee conflict rolls back all pending schema changes',async()=>{
 const db=pool({failAt:'test_5'});
 await assert.rejects(()=>applyCreatorSchema({pool:db,loadSql:async name=>{
  const n=Number(name.slice(0,3));
  return 'CREATE TABLE IF NOT EXISTS test_'+n+' (id int)';
 }}),/blocked by history/);
 assert.equal(db.calls.at(-1),'ROLLBACK');
 assert.equal(db.released.length,1);
 assert.equal(db.calls.includes('COMMIT'),false);
});
test('refuse missing files or unowned transaction pool without touching database',async()=>{
 const db=pool();
 await assert.rejects(()=>applyCreatorSchema({pool:db,loadSql:async()=>''}),/migration unavailable/);
 assert.equal(db.calls.length,0);
 await assert.rejects(()=>applyCreatorSchema(),/VideoBot migration pool required/);
});

test('startup rejects incomplete or uncommitted schema and accepts exactly the owned migration set',()=>{
 const n=CREATOR_SCHEMA_MIGRATION_COUNT;
 assert.throws(()=>assertCreatorSchemaApplied({applied:true,migrations:n-1}),/CREATOR_POLL_SCHEMA_INCOMPLETE/);
 assert.throws(()=>assertCreatorSchemaApplied({applied:false,migrations:n}),/CREATOR_POLL_SCHEMA_INCOMPLETE/);
 assert.throws(()=>assertCreatorSchemaApplied({applied:true,migrations:n+1}),/CREATOR_POLL_SCHEMA_INCOMPLETE/);
 assert.doesNotThrow(()=>assertCreatorSchemaApplied({applied:true,migrations:n}));
});
