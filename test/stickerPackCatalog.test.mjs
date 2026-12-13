import test from 'node:test';
import assert from 'node:assert/strict';
import {createStickerPackCatalog} from '../src/stickers/packAggregate.mjs';
test('list uses actual registered set count and does not present cached count on read failure',async()=>{
 const rows=[{pack_name:'one',title:'old',count:1,sale_status:'published',post_status:'sent',price_stars:50},{pack_name:'two',title:'second',count:8}];
 const sync=[];
 const catalog=createStickerPackCatalog({pool:{query:async()=>({rows})},inventory:{syncOwnedPackSnapshot:async x=>sync.push(x)},api:async(method,{name})=>{assert.equal(method,'getStickerSet');if(name==='two')throw Error('offline');return {name,sticker_type:'regular',title:'actual',stickers:[{},{},{}]};}});
 const list=await catalog.list(42,'regular',0);
 assert.equal(list[0].count,3);assert.equal(list[0].title,'actual');assert.equal(list[1].count,null);assert.equal(sync.length,1);assert.equal(sync[0].ownerId,42);
});
