import pg from 'pg';
import {applyCreatorSchema,assertCreatorSchemaApplied} from './creatorMigrate.mjs';
import {createPostgresStickerInventory} from '../stickers/pgStickerInventory.mjs';
import {createPostgresStickerSales} from '../stickers/pgStickerSales.mjs';
import {createPostgresStickerGifts} from '../stickers/pgStickerGifts.mjs';
import {createPostgresStickerTopicPosts} from '../stickers/pgStickerTopicPosts.mjs';
import {createPostgresStickerPaidPhoto} from '../stickers/pgStickerPaidPhoto.mjs';
import {createPostgresOwnerUpdateQueue} from './creatorOwnerUpdateJobs.mjs';
import {createPostgresCreatorRefundReconciler} from '../sales/pgCreatorRefundReconciler.mjs';
import {createPostgresUnifiedStarsSales} from '../sales/pgUnifiedStarsSales.mjs';
import {createHash} from 'node:crypto';
import {createPostgresDmCleanupStore,createCreatorDmCleanup} from '../telegram/creatorDmCleanup.mjs';
const {Pool}=pg;
if(process.env.CI_DOCKER_DB_TEST_ONLY!=='YES' ||
   !/^postgres:\/\/videobot_ci:ci_only_not_a_secret@127\.0\.0\.1:5432\/videobot_migration_ci$/.test(process.env.CI_VIDEO_DB_DSN||'')){
 throw new Error('local disposable Docker CI database only');
}
const pool=new Pool({connectionString:process.env.CI_VIDEO_DB_DSN,max:1});
try {
 const result=await applyCreatorSchema({pool});
 assertCreatorSchemaApplied(result);
 const q=await pool.query("SELECT to_regclass('videobot_webhook_updates') IS NOT NULL AS webhook, to_regclass('videobot_stars_ledger') IS NOT NULL AS ledger, to_regclass('videobot_sticker_packs') IS NOT NULL AS packs, to_regclass('videobot_sticker_items') IS NOT NULL AS items, to_regclass('videobot_sticker_registration_receipts') IS NOT NULL AS receipts, to_regclass('videobot_sticker_products') IS NOT NULL AS products, to_regclass('videobot_sticker_orders') IS NOT NULL AS orders, to_regclass('videobot_sticker_delivery_items') IS NOT NULL AS deliveries, to_regclass('videobot_sticker_payment_support') IS NOT NULL AS support, to_regclass('videobot_sticker_topic_posts') IS NOT NULL AS topic_posts, to_regclass('videobot_sticker_gifts') IS NOT NULL AS gifts, to_regclass('videobot_sticker_gift_delivery_items') IS NOT NULL AS gift_deliveries, to_regclass('videobot_sticker_refunds') IS NOT NULL AS sticker_refunds");
 if(q.rows.length!==1||!Object.values(q.rows[0]).every(v=>v===true))
   throw new Error('Docker-installed schema not readable');
 // A second real transaction must be idempotent on a migrated database.
 const repeat=await applyCreatorSchema({pool});
 assertCreatorSchemaApplied(repeat);
 // Real SQL lifecycle, including failed deletion retry, media-group IDs,
 // cross-feature replacement, and historic command recovery.
 const dmStore=createPostgresDmCleanupStore(pool),dmOwner=912345;
 let dmFail=true,dmActive=91001;
 const dmCalls=[];
 const dm=createCreatorDmCleanup({store:dmStore,api:async(method,p)=>{
  if(method!=='deleteMessage')throw Error('unexpected dm test method');
  dmCalls.push(p.message_id);if(dmFail)throw Error('test network loss');return true;
 },sessionStore:{read:async()=>({screenMessageId:dmActive})}});
 const dmCmd={message:{chat:{id:dmOwner,type:'private'},from:{id:dmOwner},message_id:91000,text:'/start'}};
 await dm.consumeCommand(dmCmd);
 const dmRead=async()=> (await pool.query('SELECT message_id,kind,status FROM videobot_creator_dm_cleanup WHERE owner_user_id=$1 ORDER BY message_id',[dmOwner])).rows.map(x=>[Number(x.message_id),x.kind,x.status]);
 if(JSON.stringify(await dmRead())!==JSON.stringify([[91000,'command','pending']]))throw Error('DM_COMMAND_RETRY_NOT_DURABLE');
 await pool.query("UPDATE videobot_creator_dm_cleanup SET next_attempt_at=NOW() WHERE owner_user_id=$1",[dmOwner]);
 dmFail=false;await dm.sweep(dmOwner);
 let nextDm=91002;
 const transport=dm.wrap({show:async()=>({messageId:nextDm})});
 await transport.show(dmOwner,91001,{text:'video'});
 dmActive=91002;await dm.trackGroup(dmOwner,[91003,91004,91005]);
 nextDm=91005;await transport.show(dmOwner,91002,{text:'preview',albumMessageId:91005});
 dmActive=91005;nextDm=91006;await transport.show(dmOwner,91005,{text:'sticker'});
 dmActive=91006;
 const dmRows=await dmRead();
 if(dmRows.filter(x=>x[1]==='screen'&&x[2]==='current').length!==1||!dmRows.some(x=>x[0]===91006&&x[2]==='current')||dmRows.filter(x=>x[0]!==91006).some(x=>x[2]!=='removed')||dmCalls.includes(91006))throw Error('DM_SINGLE_SCREEN_LIFECYCLE_FAILED');
 process.stdout.write('DOCKER_NODE_POSTGRES_DM_CLEANUP=PASS\n');
 // Verify the durable owner-ordered inbox against REAL PostgreSQL.
 const queue=createPostgresOwnerUpdateQueue(pool);
 const updates=[
  {update_id:90101,message:{chat:{id:111,type:'private'},from:{id:111},video:{file_id:'heavy101'}}},
  {update_id:90102,message:{chat:{id:111,type:'private'},from:{id:111},text:'title'}},
  {update_id:90103,message:{chat:{id:222,type:'private'},from:{id:222},text:'other user'}},
  {update_id:90104,message:{chat:{id:333,type:'private'},from:{id:333},document:{mime_type:'video/mp4',file_id:'heavy104'}}}
 ];
 for(const update of updates)await queue.enqueue(update);
 const repeated=await queue.enqueue(updates[0]);
 if(repeated.duplicate!==true)throw Error('OWNER_JOB_DUPLICATE_NOT_IDEMPOTENT');
 const firstJob=await queue.claim();
 const concurrentJob=await queue.claim();
 if(firstJob?.id!==90101||concurrentJob?.id!==90103)
   throw Error('OWNER_JOB_SAME_OWNER_OR_HEAVY_CONCURRENCY_BROKEN');
 await queue.completed(concurrentJob);
 const blocked=await queue.claim();
 if(blocked!==null)throw Error('OWNER_JOB_SAME_OWNER_OR_HEAVY_LOCK_BROKEN');
 await queue.completed(firstJob);
 const secondJob=await queue.claim();
 if(secondJob?.id!==90102)throw Error('OWNER_JOB_OWNER_FIFO_BROKEN');
 await queue.completed(secondJob);
 const fourthJob=await queue.claim();
 if(fourthJob?.id!==90104)throw Error('OWNER_JOB_HEAVY_QUOTA_BROKEN');
 const recovery=await queue.recover();
 if(recovery.unstarted!==1||recovery.needsReconcile!==0)
   throw Error('OWNER_JOB_SAFE_CRASH_REQUEUE_FAILED');
 const reclaimed=await queue.claim();
 if(reclaimed?.id!==90104)throw Error('OWNER_JOB_RECLAIM_FAILED');
 const ownerJobDigest=createHash('sha256').update(JSON.stringify(updates[3])).digest('hex');
 await pool.query("INSERT INTO videobot_webhook_updates(update_id,payload_sha256,status) VALUES($1,$2,'processing')",
   [reclaimed.id,ownerJobDigest]);
 const uncertain=await queue.recover();
 if(uncertain.needsReconcile!==1)
   throw Error('OWNER_JOB_UNCERTAIN_WRITE_MUST_NOT_REPLAY');
 if(await queue.claim()!==null)throw Error('OWNER_JOB_UNCERTAIN_REPLAY_ALLOWED');
 process.stdout.write('DOCKER_NODE_POSTGRES_CREATOR_OWNER_QUEUE=PASS\\n');
 // Real PostgreSQL proof: exceptional update is retained privately,
 // reinsertions with the same fingerprint are idempotent, and mismatches fail.
 const unknown={update_id:88001,callback_query:{data:'review:publish|r3'}};
 const digest='a'.repeat(64);
 const insertUnknown=async(hash,payload)=>pool.query(
   `INSERT INTO videobot_poll_quarantine(update_id,payload_sha256,payload,reason)
      VALUES ($1,$2,$3::jsonb,'WEBHOOK_UPDATE_NEEDS_RECONCILE')
      ON CONFLICT (update_id) DO UPDATE SET updated_at=NOW()
      WHERE videobot_poll_quarantine.payload_sha256=EXCLUDED.payload_sha256
      RETURNING update_id`,[88001,hash,JSON.stringify(payload)]);
 const firstUnknown=await insertUnknown(digest,unknown);
 const duplicateUnknown=await insertUnknown(digest,unknown);
 const wrongUnknown=await insertUnknown('b'.repeat(64),unknown);
 const keptUnknown=await pool.query(
   'SELECT payload_sha256,payload FROM videobot_poll_quarantine WHERE update_id=88001');
 if(firstUnknown.rowCount!==1||duplicateUnknown.rowCount!==1||
    wrongUnknown.rowCount!==0||keptUnknown.rows[0]?.payload_sha256.trim()!==digest||
    keptUnknown.rows[0].payload?.update_id!==88001||
    keptUnknown.rows[0].payload?.callback_query?.data!=='review:publish|r3')
   throw Error('POLL_QUARANTINE_DB_RECEIPT_NOT_DURABLE');
 // Exercise the actual Node adapter against PostgreSQL, not an in-memory fake.
 const inventory=createPostgresStickerInventory(pool);
 // Regression: a failed conversion/upload before the Telegram pack-write
 // may release its receipt, while a submitted/unknown write never may.
 const retryId='s42_ci_retry';
 const retryName='s42_ci_retry_by_CreateVdobot';
 await inventory.beginRegistration({operationId:retryId,ownerId:42,
   packName:retryName,kind:'regular',sourceFileId:'source_for_retry'});
 await inventory.uploaded({operationId:retryId,ownerId:42,format:'static',
   fileUniqueId:'unique_before_mutation'});
 const released=await inventory.abandonBeforeMutation({operationId:retryId,ownerId:42});
 if(released.abandoned!==true||
    await inventory.getRegistration({operationId:retryId,ownerId:42})!==null)
   throw new Error('STICKER_PRE_MUTATION_RELEASE_FAILED');
 await inventory.beginRegistration({operationId:retryId,ownerId:42,
   packName:retryName,kind:'regular',sourceFileId:'source_for_retry'});
 await inventory.uploaded({operationId:retryId,ownerId:42,format:'static',
   fileUniqueId:'unique_before_mutation'});
 await inventory.submitting({operationId:retryId,ownerId:42});
 const uncertainDenied=await inventory.abandonBeforeMutation({
   operationId:retryId,ownerId:42
 }).then(()=>false,e=>e?.message==='STICKER_PRE_MUTATION_ABORT_NOT_CONFIRMED');
 if(!uncertainDenied||
    (await inventory.getRegistration({operationId:retryId,ownerId:42}))?.phase!=='submission_started')
   throw new Error('STICKER_UNKNOWN_RECEIPT_MUST_REMAIN_LOCKED');
 const id='s42_ciabcdef';
 const name='s42_ciabcdef_by_CreateVdobot';
 await inventory.beginRegistration({operationId:id,ownerId:42,
   packName:name,kind:'regular',sourceFileId:'ci_source_file'});
 await inventory.uploaded({operationId:id,ownerId:42,format:'static',
   fileUniqueId:'ci_unique_sticker'});
 await inventory.submitting({operationId:id,ownerId:42});
 await inventory.confirmRegistration({operationId:id,ownerId:42,
   packName:name,kind:'regular',title:'CI Sticker pack',format:'static',
   fileId:'ci_sticker_file_id',fileUniqueId:'ci_unique_sticker',position:0});
 const found=await inventory.listPacks(42);
 const foreign=await inventory.listPacks(99);
 const receipt=await inventory.getRegistration({operationId:id,ownerId:42});
 if(found.length!==1||found[0].pack_name!==name||foreign.length!==0||
    receipt?.phase!=='registered')
   throw new Error('STICKER_PERSISTENT_RECEIPT_READBACK_FAILED');
 await inventory.confirmRegistration({operationId:id,ownerId:42,
   packName:name,kind:'regular',title:'CI Sticker pack',format:'static',
   fileId:'ci_sticker_file_id',fileUniqueId:'ci_unique_sticker',position:0});
 const duplicate=await inventory.beginRegistration({operationId:id,ownerId:42,
   packName:name,kind:'regular',sourceFileId:'ci_source_file'}).then(()=>false,
     error=>error?.message==='STICKER_REGISTRATION_ALREADY_CLAIMED');
 if(!duplicate)throw new Error('STICKER_DUPLICATE_OPERATION_NOT_DENIED');
 // Telegram may normalize file_unique_id when creating a unique new pack.
 // Keep the original upload ID while storing the actual pack-item ID.
 const normalizedId='s43_ci_normalized';
 const normalizedName='s43_ci_normalized_by_CreateVdobot';
 await inventory.beginRegistration({operationId:normalizedId,ownerId:43,
   packName:normalizedName,kind:'regular',sourceFileId:'ci_source_normalized'});
 await inventory.uploaded({operationId:normalizedId,ownerId:43,format:'static',
   fileUniqueId:'ci_uploaded_unique'});
 await inventory.submitting({operationId:normalizedId,ownerId:43});
 await inventory.confirmRegistration({operationId:normalizedId,ownerId:43,
   packName:normalizedName,kind:'regular',title:'CI Normalized pack',format:'static',
   fileId:'ci_registered_file',fileUniqueId:'ci_registered_unique',position:0,
   freshPackProof:true,isDefault:true});
 const normalized=await pool.query(
   "SELECT phase,file_unique_id,uploaded_file_unique_id FROM videobot_sticker_registration_receipts WHERE operation_id=$1",
   [normalizedId]);
 const actual=await inventory.listOwnedItems({ownerId:43,packName:normalizedName});
 if(normalized.rows?.[0]?.phase!=='registered'||
    normalized.rows[0].uploaded_file_unique_id!=='ci_uploaded_unique'||
    normalized.rows[0].file_unique_id!=='ci_registered_unique'||
    actual.length!==1||actual[0].file_unique_id!=='ci_registered_unique')
   throw Error('STICKER_NORMALIZED_FILE_ID_NOT_PRESERVED');
 // STK-02: real PostgreSQL snapshot synchronization is owner-scoped and
 // atomically replaces item positions after verified Telegram readback.
 const snapshot={name,title:'Updated sticker title',sticker_type:'regular',
   stickers:[{file_id:'file_one',file_unique_id:'unique_one',emoji:'🙂'},
             {file_id:'file_two',file_unique_id:'unique_two',emoji:'😀'}]};
 const synced=await inventory.syncOwnedPackSnapshot({
   ownerId:42,packName:name,set:snapshot});
 const storedItems=await inventory.listOwnedItems({ownerId:42,packName:name});
 const storedPack=await inventory.getOwnedPack(42,name);
 const foreignItems=await inventory.listOwnedItems({ownerId:99,packName:name});
 if(!synced.synced||synced.itemCount!==2||storedPack.title!=='Updated sticker title'||
    storedItems.length!==2||storedItems[1].file_unique_id!=='unique_two'||
    storedItems[1].position!==1||foreignItems.length)
   throw new Error('STICKER_PACK_EDIT_SQL_SYNC_FAILED');
 const denied=await inventory.syncOwnedPackSnapshot({
   ownerId:99,packName:name,set:snapshot
 }).then(()=>false,e=>e?.message==='STICKER_PACK_OWNER_CONFLICT');
 if(!denied)throw new Error('STICKER_PACK_EDIT_FOREIGN_OWNER_ALLOWED');
 const reduced=await inventory.syncOwnedPackSnapshot({
   ownerId:42,packName:name,set:{...snapshot,stickers:[snapshot.stickers[1]]}});
 if(!reduced.synced||
    (await inventory.listOwnedItems({ownerId:42,packName:name})).length!==1)
   throw new Error('STICKER_PACK_EDIT_DELETE_SQL_SYNC_FAILED');

 // STK-03: real committed invoice/product/entitlement isolation, not mocks.
 const sales=createPostgresStickerSales(pool);
 const fixedProductId='sp_'+'a'.repeat(24);
 const sold=await sales.publish({sellerId:42,packName:name,set:snapshot,
   priceStars:50,productId:fixedProductId,sellerFeeAccepted:true});
 const repeatedProduct=await sales.publish({sellerId:42,packName:name,set:snapshot,
   priceStars:50,productId:fixedProductId,sellerFeeAccepted:true});
 if(repeatedProduct.productId!==sold.productId||repeatedProduct.duplicate!==true)
   throw new Error('STICKER_STARS_PRODUCT_IDEMPOTENCY_FAILED');
 const product=await sales.getPublished(sold.productId);
 if(!product||product.version!==1||product.price_stars!==50||product.items.length!==2||Number(product.management_fee_bps)!==3000||product.fee_policy_id!=='sticker-admin-30-20261113'||!product.fee_terms_accepted_at)
   throw new Error('STICKER_STARS_PRODUCT_PUBLISH_FAILED');
 const order=await sales.reserveOrder({productId:sold.productId,buyerId:99});
 const second=await sales.reserveOrder({productId:sold.productId,buyerId:99});
 const feeRow=await pool.query('SELECT management_fee_bps,fee_policy_id,management_fee_tenths,creator_share_tenths FROM videobot_sticker_orders WHERE order_id=$1',[order.order_id]);
 if(feeRow.rowCount!==1||Number(feeRow.rows[0].management_fee_bps)!==3000||
    feeRow.rows[0].fee_policy_id!=='sticker-admin-30-20261113'||
    Number(feeRow.rows[0].management_fee_tenths)!==150||
    Number(feeRow.rows[0].creator_share_tenths)!==350)throw Error('STICKER_STARS_FEE_RECEIPT_INVALID');
 if(!order.newOrder||second.newOrder||order.order_id!==second.order_id)
   throw new Error('STICKER_STARS_ORDER_IDEMPOTENCY_FAILED');
 const premature=await sales.checkPreCheckout({
   id:'ci_premature',invoice_payload:'stk:'+order.order_id,currency:'XTR',total_amount:50,from:{id:99}});
 if(premature)throw new Error('STICKER_STARS_PRECHECKOUT_BEFORE_INVOICE_ALLOWED');
 const begun=await sales.startInvoice(order.order_id,99);
 if(!begun||await sales.startInvoice(order.order_id,99)!==null)
   throw new Error('STICKER_STARS_DOUBLE_INVOICE_ALLOWED');
 const pre=await sales.checkPreCheckout({
   id:'ci_checkout',invoice_payload:'stk:'+order.order_id,currency:'XTR',total_amount:50,from:{id:99}});
 const wrongPrice=await sales.checkPreCheckout({
   id:'ci_wrong_price',invoice_payload:'stk:'+order.order_id,currency:'XTR',total_amount:51,from:{id:99}});
 const wrongBuyer=await sales.checkPreCheckout({
   id:'ci_wrong_buyer',invoice_payload:'stk:'+order.order_id,currency:'XTR',total_amount:50,from:{id:98}});
 if(!pre||wrongPrice||wrongBuyer)
   throw new Error('STICKER_STARS_PRECHECKOUT_VALIDATION_FAILED');
 const deferred=await sales.reserveOrder({productId:sold.productId,buyerId:199,deferTerms:true});
 const deferredTerms=async()=> (await pool.query('SELECT terms_accepted_at FROM videobot_sticker_orders WHERE order_id=$1',[deferred.order_id])).rows[0].terms_accepted_at;
 if(await deferredTerms()!==null)throw Error('STICKER_PREVIEW_FALSE_CONSENT');
 await sales.startInvoice(deferred.order_id,199);
 await sales.invoiceLinkReady(deferred.order_id,199,'https://t.me/$ci_preview_invoice');
 const cq={invoice_payload:'stk:'+deferred.order_id,currency:'XTR',total_amount:50,from:{id:199}};
 const claims=await Promise.all([sales.checkPreCheckout({...cq,id:'ci_native_a'}),sales.checkPreCheckout({...cq,id:'ci_native_b'})]);
 if(claims.filter(Boolean).length!==1||!await deferredTerms())throw Error('STICKER_PREVIEW_CHECKOUT_CAS');
 if(!await sales.checkPreCheckout({...cq,id:claims[0]?'ci_native_a':'ci_native_b'}))throw Error('STICKER_CHECKOUT_REPLAY');
 if((await sales.getOrderForProduct({productId:sold.productId,buyerId:199})).invoice_url!=='https://t.me/$ci_preview_invoice')throw Error('STICKER_PREVIEW_LINK_REUSE');
 await sales.invoiceSent(order.order_id,99,333);
 const payment={invoice_payload:'stk:'+order.order_id,
   currency:'XTR',total_amount:50,telegram_payment_charge_id:'ci_stk_charge_1'};
 const recorded=await sales.capturePayment({buyerId:99,successfulPayment:payment,updateId:1000});
 const replay=await sales.capturePayment({buyerId:99,successfulPayment:payment,updateId:1000});
 if(recorded.duplicate||!replay.duplicate)
   throw new Error('STICKER_STARS_DUPLICATE_PAYMENT_FAILED');
 if(await sales.checkPreCheckout({id:'ci_paid_again',invoice_payload:'stk:'+order.order_id,currency:'XTR',total_amount:50,from:{id:99}}))
   throw Error('STICKER_ALREADY_PAID_CHECKOUT_ALLOWED');
 const foreignPaid=await sales.getPaidOrder(order.order_id,98);
 if(foreignPaid!==null)throw new Error('STICKER_STARS_ENTITLEMENT_OWNER_BROKEN');
 const first=await sales.claimItem({orderId:order.order_id,buyerId:99,attempt:1,index:0});
 const double=await sales.claimItem({orderId:order.order_id,buyerId:99,attempt:1,index:0});
 if(first?.file_unique_id!=='unique_one'||double!==null)
   throw new Error('STICKER_STARS_DELIVERY_CAS_BROKEN');
 await sales.itemSent({orderId:order.order_id,attempt:1,index:0,messageId:555});
 const receiptRows=await sales.getDeliveryRows(order.order_id,1);
 if(receiptRows[0].status!=='sent'||receiptRows[1].status!=='pending')
   throw new Error('STICKER_STARS_DELIVERY_RECEIPT_BROKEN');
 const extra=await sales.createRedelivery(order.order_id,99);
 if(extra.attempt!==2||(await sales.getDeliveryRows(order.order_id,2)).length!==2)
   throw new Error('STICKER_STARS_REDELIVERY_BROKEN');
 const unauthorized=await sales.createRedelivery(order.order_id,100)
   .then(()=>false,e=>e?.message==='STICKER_SALE_NOT_PURCHASED');
 if(!unauthorized)throw new Error('STICKER_STARS_UNAUTHORIZED_REDELIVERY');
 const originalVersion=await sales.getPublished(sold.productId);
 if(originalVersion.items[0].file_unique_id!=='unique_one')
   throw new Error('STICKER_STARS_IMMUTABLE_ITEMS_CHANGED');
 const supportCase=await sales.createPaymentSupport({
   buyerId:99,orderId:order.order_id,details:'CI purchase dispute example'});
 const supportRow=await pool.query(
   "SELECT buyer_user_id,order_id,status FROM videobot_sticker_payment_support WHERE ticket_id=$1",
   [supportCase.ticketId]);
 if(supportRow.rowCount!==1||supportRow.rows[0].buyer_user_id!=='99'&&
    String(supportRow.rows[0].buyer_user_id)!=='99')
   throw new Error('STICKER_STARS_SUPPORT_NOT_STORED');
 const foreignSupport=await sales.createPaymentSupport({
   buyerId:98,orderId:order.order_id,details:'Foreign support case'})
   .then(()=>false,e=>e.message==='STICKER_SALE_SUPPORT_OWNER_MISMATCH');
 if(!foreignSupport)throw new Error('STICKER_STARS_SUPPORT_FOREIGN_OWNER');
 // STK-03 gift: only a paid buyer can issue, each 192-bit secret is
 // single-recipient, the donor keeps the original paid entitlement.
 const giftOrderBaseline=await pool.query('SELECT COUNT(*)::integer AS total FROM videobot_sticker_orders');
 const gifts=createPostgresStickerGifts(pool);
 const giftId='sg_'+'d'.repeat(24),secret='R'.repeat(32);
 const prepared=await gifts.prepare({giftId,donorOrderId:order.order_id,
   donorId:99,token:secret});
 const retryGift=await gifts.prepare({giftId,donorOrderId:order.order_id,
   donorId:99,token:secret});
 if(!prepared.created||retryGift.created)
   throw Error('STICKER_GIFT_PREPARE_IDEMPOTENCY');
 const foreignGift=await gifts.prepare({giftId:'sg_'+'e'.repeat(24),
   donorOrderId:order.order_id,donorId:98,token:'S'.repeat(32)})
   .then(()=>false,e=>e?.message==='STICKER_GIFT_OPERATION_CONFLICT_OR_NOT_PAID');
 if(!foreignGift)throw Error('STICKER_GIFT_FOREIGN_DONOR_ISSUED');
 const donorRejection=await gifts.redeem({token:secret,recipientId:99})
   .then(()=>false,e=>e?.message==='STICKER_GIFT_SELF_RECEIPT_DENIED');
 if(!donorRejection)throw Error('STICKER_GIFT_SELF_RECEIPT_GRANTED');
 const received=await gifts.redeem({token:secret,recipientId:98});
 const duplicateReceive=await gifts.redeem({token:secret,recipientId:98});
 if(!received.newReceipt||duplicateReceive.newReceipt||
    received.giftId!==giftId)
   throw Error('STICKER_GIFT_REDEEM_NOT_IDEMPOTENT');
 const thief=await gifts.redeem({token:secret,recipientId:100})
   .then(()=>false,e=>e?.message==='STICKER_GIFT_ALREADY_RECEIVED');
 if(!thief)throw Error('STICKER_GIFT_SECOND_RECIPIENT_ALLOWED');
 const foreignView=await gifts.getReceived(giftId,100);
 const giftOrder=await gifts.getReceived(giftId,98);
 const donorOrder=await sales.getPaidOrder(order.order_id,99);
 const inbox=await gifts.listReceived(98);
 if(foreignView!==null||giftOrder?.items?.length!==2||
    donorOrder?.invoice_state!=='paid'||inbox.length!==1)
   throw Error('STICKER_GIFT_ENTITLEMENT_ISOLATION');
 const receivedItem=await gifts.claimItem({giftId,recipientId:98,attempt:1,index:0});
 const repeatedItem=await gifts.claimItem({giftId,recipientId:98,attempt:1,index:0});
 if(receivedItem?.file_unique_id!=='unique_one'||repeatedItem!==null)
   throw Error('STICKER_GIFT_DELIVERY_CAS_FAILED');
 await gifts.itemSent({giftId,attempt:1,index:0,messageId:556});
 const giftRows=await gifts.deliveryRows(giftId,1);
 if(giftRows[0].status!=='sent'||giftRows[1].status!=='pending')
   throw Error('STICKER_GIFT_RECEIPT_INVALID');
 const redelivery=await gifts.redeliver(giftId,98);
 if(redelivery.attempt!==2||(await gifts.deliveryRows(giftId,2)).length!==2)
   throw Error('STICKER_GIFT_REDELIVERY_INVALID');
 const unauthGiftRedelivery=await gifts.redeliver(giftId,100)
   .then(()=>false,e=>e?.message==='STICKER_GIFT_NOT_RECEIVED');
 if(!unauthGiftRedelivery)
   throw Error('STICKER_GIFT_REDELIVERY_OWNER_BROKEN');
 const allGifts=await pool.query('SELECT COUNT(*)::integer AS total FROM videobot_sticker_gifts');
 const allOrders=await pool.query('SELECT COUNT(*)::integer AS total FROM videobot_sticker_orders');
 if(allGifts.rows[0].total!==1||allOrders.rows[0].total!==giftOrderBaseline.rows[0].total)
   throw Error('STICKER_GIFT_CREATED_EXTRA_CHARGE_OR_ORDER');
 process.stdout.write('DOCKER_NODE_POSTGRES_STICKER_GIFTS=PASS\n');
 const topicStore=createPostgresStickerTopicPosts(pool);
 const topic={chatId:-1002373696859,threadId:102,groupTitle:'ビデオChatの掲示板',
   title:'ステッカーの公開と販売'};
 const topicClaim=await topicStore.claim({productId:sold.productId,
   sellerId:42,topic,text:'Verified sale message'});
 const repeatClaim=await topicStore.claim({productId:sold.productId,
   sellerId:42,topic,text:'Verified sale message'});
 if(!topicClaim.claimed||repeatClaim.claimed||repeatClaim.status!=='sending')
   throw new Error('STICKER_TOPIC_POST_CLAIM_BROKEN');
 await topicStore.recorded(sold.productId,42,444);
  const nativePayload='stkmedia_'+sold.productId;
  const photo=createPostgresStickerPaidPhoto({pool,telegramApi:async(method)=>{
    if(method!=='getStarTransactions')throw Error('STICKER_PAID_PHOTO_UNEXPECTED_METHOD');
    return {transactions:[{id:'ci_native_sticker_tx_1',amount:50,
      source:{type:'user',transaction_type:'paid_media_payment',
      paid_media_payload:nativePayload,user:{id:198}}}]};
  }});
  const update={update_id:20261113,purchased_paid_media:{
    paid_media_payload:nativePayload,from:{id:198}}};
  const photoRecorded=await photo.capturePurchase(update);
  const photoReplay=await photo.capturePurchase(update);
  if(photoRecorded.recorded!==true||photoRecorded.duplicate||!photoReplay.duplicate||
     photoRecorded.saleId!==photoReplay.saleId)throw Error('STICKER_PAID_PHOTO_IDEMPOTENCY_BROKEN');
  const photoRows=await pool.query(
    'SELECT stars,management_fee_tenths,creator_share_tenths FROM videobot_sticker_paid_photo_sales WHERE sale_id=$1',
    [photoRecorded.saleId]);
  if(Number(photoRows.rows[0]?.stars)!==50||
     Number(photoRows.rows[0]?.management_fee_tenths)!==150||
     Number(photoRows.rows[0]?.creator_share_tenths)!==350)
    throw Error('STICKER_PAID_PHOTO_30_70_BROKEN');
  const entitlement=await photo.getEntitlement({buyerId:198,productId:sold.productId});
  const photoForeign=await photo.getEntitlement({buyerId:199,productId:sold.productId});
  if(!entitlement||photoForeign!==null)throw Error('STICKER_PAID_PHOTO_OWNER_LEAK');
  const claimed=await photo.claimItem({saleId:photoRecorded.saleId,buyerId:198,attempt:1,index:0});
  const photoDouble=await photo.claimItem({saleId:photoRecorded.saleId,buyerId:198,attempt:1,index:0});
  if(!claimed||photoDouble!==null)throw Error('STICKER_PAID_PHOTO_DELIVERY_DUPLICATE');
  await photo.itemSent({saleId:photoRecorded.saleId,attempt:1,index:0,messageId:733});
  const next=await photo.redeliver({saleId:photoRecorded.saleId,buyerId:198});
  if(next.attempt!==2||
     (await photo.deliveryRows({saleId:photoRecorded.saleId,attempt:2})).length!==2)
    throw Error('STICKER_PAID_PHOTO_REDELIVERY_BROKEN');
  process.stdout.write('DOCKER_NODE_POSTGRES_STICKER_PAID_PHOTO=PASS\\n');
 const ownedTopic=await topicStore.getOwned(sold.productId,42);
 const foreignTopic=await topicStore.getOwned(sold.productId,99);
 if(ownedTopic.status!=='sent'||Number(ownedTopic.telegram_message_id)!==444||foreignTopic!==null)
   throw new Error('STICKER_TOPIC_POST_OWNER_READBACK_BROKEN');
 await topicStore.edited(sold.productId,42,'Edited verified message');
 await topicStore.deleted(sold.productId,42);
 if((await topicStore.getOwned(sold.productId,42)).status!=='deleted')
   throw new Error('STICKER_TOPIC_DELETE_RECEIPT_BROKEN');
 process.stdout.write('DOCKER_NODE_POSTGRES_STICKER_TOPIC=PASS\n');

 // Finance proof on REAL PostgreSQL: invoice + native photo each
 // receive their independent official negative transaction. There is no
 // refundStarPayment call; no old entitlement ledger is edited.
 const sharedStars=createPostgresUnifiedStarsSales({pool});
 const beforeRefunds=await sharedStars.getSummary(42);
 if(beforeRefunds.grossStars!==100||beforeRefunds.netRecordedStars!==100||
    beforeRefunds.managementFeeTenths!==300||beforeRefunds.creatorShareTenths!==700)
   throw Error('STARS_UNIFIED_BEFORE_REFUND_INVALID');
 const refundTransactions=[
   {id:'ci_stk_charge_1',amount:-50,receiver:{type:'user',
     transaction_type:'invoice_payment',user:{id:99},
     invoice_payload:'stk:'+order.order_id}},
   {id:'ci_native_sticker_tx_1',amount:-50,receiver:{type:'user',
     transaction_type:'paid_media_payment',user:{id:198},
     paid_media_payload:'stkmedia_'+sold.productId}}
 ];
 const creatorRefunds=createPostgresCreatorRefundReconciler({
   pool,telegramApi:async(method)=>{
    if(method!=='getStarTransactions')throw Error('STARS_REFUND_UNEXPECTED_METHOD');
    return {transactions:refundTransactions};
   },
   videoLedger:{confirmRefund:async()=>{throw Error('VIDEO_UNEXPECTED_REFUND');}}
 });
 const refundFirst=await creatorRefunds.reconcileRecent();
 const refundSecond=await creatorRefunds.reconcileRecent();
 const afterRefunds=await sharedStars.getSummary(42);
 const refundHistory=await sharedStars.getHistory(42);
 if(refundFirst.recorded!==2||refundSecond.recorded!==0||
    refundSecond.duplicates!==2||afterRefunds.grossStars!==100||
    afterRefunds.netRecordedStars!==0||
    afterRefunds.managementFeeTenths!==0||afterRefunds.creatorShareTenths!==0||
    refundHistory.filter(x=>x.type==='refund').length!==2)
   throw Error('STARS_UNIFIED_REFUND_DB_REVERSAL_FAILED');
 const refundRows=await pool.query(
   'SELECT source,stars FROM videobot_sticker_refunds ORDER BY refund_id');
 if(refundRows.rowCount!==2||
    refundRows.rows[0].source!=='sticker_pack'||
    refundRows.rows[1].source!=='sticker_paid_photo')
   throw Error('STICKER_OFFICIAL_REFUND_RECEIPTS_NOT_DURABLE');
 process.stdout.write('DOCKER_NODE_POSTGRES_STARS_REFUNDS=PASS\\n');
 // Separate new public product, preserving the original refund fixture totals.
 const publicProduct='sp_'+'b'.repeat(24);
 await sales.publish({sellerId:42,packName:name,set:snapshot,priceStars:50,productId:publicProduct,sellerFeeAccepted:true});
 await topicStore.claim({productId:publicProduct,sellerId:42,topic,text:'Public preview'});
 await topicStore.publicInvoice(publicProduct,'https://t.me/$ci_public');
 await topicStore.recorded(publicProduct,42,445);
 const pq={id:'ci_pub_1',invoice_payload:'stkpub:'+publicProduct,currency:'XTR',total_amount:50,from:{id:87654}};
 if(!await sales.checkPreCheckout(pq)||!await sales.checkPreCheckout(pq)||
    await sales.checkPreCheckout({...pq,id:'ci_pub_2'})||
    await sales.checkPreCheckout({...pq,id:'ci_pub_wrong',total_amount:51,from:{id:87655}}))
   throw Error('STICKER_PUBLIC_CHECKOUT_CAS_BROKEN');
 const publicOrder=await sales.getOrderForProduct({productId:publicProduct,buyerId:87654});
 if(await sales.checkPreCheckout({...pq,id:'ci_pub_legacy',invoice_payload:'stk:'+publicOrder.order_id}))
   throw Error('STICKER_PUBLIC_LEGACY_DOUBLE_CHECKOUT');
 const pp={invoice_payload:pq.invoice_payload,currency:'XTR',total_amount:50,telegram_payment_charge_id:'ci_pub_charge'};
 const publicSaved=await sales.capturePayment({buyerId:87654,successfulPayment:pp,updateId:87654});
 if(publicSaved.orderId!==publicOrder.order_id||publicSaved.duplicate||
    !(await sales.capturePayment({buyerId:87654,successfulPayment:pp,updateId:87654})).duplicate||
    await sales.checkPreCheckout({...pq,id:'ci_pub_after_paid'})||
    await sales.getPaidOrder(publicOrder.order_id,87655))
   throw Error('STICKER_PUBLIC_PAYMENT_RECEIPT');
 if(!await sales.checkPreCheckout({...pq,id:'ci_pub_other',from:{id:87656}}))
   throw Error('STICKER_PUBLIC_SECOND_BUYER');
 // Real PostgreSQL: immutable version switch preserves paid orders and message.
 const revised='sp_'+'c'.repeat(24);
 const sellerTerms={version:'pack-seller-20261130-v1',url:'https://example.test/terms.html',acceptedAt:'2026-11-30T00:00:00.000Z'};
 await sales.publish({sellerId:42,packName:name,set:snapshot,priceStars:100,productId:revised,sellerFeeAccepted:true,initiallyPaused:true,sellerTerms});
 const rebind=await topicStore.rebindVersion({oldProductId:publicProduct,productId:revised,sellerId:42,topic,text:'Revised preview'});
 if(rebind.status!=='sending'||Number(rebind.telegram_message_id)!==445||await topicStore.getOwned(publicProduct,42))throw Error('PACK_VERSION_MESSAGE_ID_NOT_PRESERVED');
 const oldSale=await sales.getPublished(publicProduct),newSale=await sales.getPublished(revised),oldPaid=await sales.getPaidOrder(publicOrder.order_id,87654);
 if(oldSale.status!=='paused'||Number(oldSale.price_stars)!==50||Number(newSale.price_stars)!==100||newSale.seller_terms_version!==sellerTerms.version||new Date(newSale.seller_terms_accepted_at).toISOString()!==sellerTerms.acceptedAt||Number(oldPaid.price_stars)!==50||oldPaid.product_id!==publicProduct)throw Error('PACK_VERSION_IMMUTABLE_ORDERS');
 const nextQ={...pq,id:'ci_revision_1',invoice_payload:'stkpub:'+revised,total_amount:100,from:{id:87657}};
 if(await sales.checkPreCheckout(nextQ)||await sales.checkPreCheckout({...pq,id:'ci_old_rejected',from:{id:87658}}))throw Error('PACK_VERSION_PRECHECKOUT_FENCE');
 await topicStore.publicInvoice(revised,'https://t.me/$ci_revised');
 await topicStore.confirmVersion({productId:revised,sellerId:42,messageId:445,text:'Revised preview'});
 const retry=await topicStore.rebindVersion({oldProductId:publicProduct,productId:revised,sellerId:42,topic,text:'Revised preview'});
 if(retry.status!=='sent'||Number(retry.telegram_message_id)!==445||!await sales.checkPreCheckout(nextQ))throw Error('PACK_VERSION_RESUME_FENCE');
 await topicStore.deleted(revised,42);
 if(await sales.checkPreCheckout({...nextQ,id:'ci_pub_deleted',from:{id:87659}}))throw Error('STICKER_PUBLIC_DELETED_ALLOWED');
 process.stdout.write('DOCKER_NODE_POSTGRES_PACK_VERSION=PASS\n');
 process.stdout.write('DOCKER_NODE_POSTGRES_STICKER_PUBLIC_PAYMENT=PASS\n');
 process.stdout.write('DOCKER_NODE_POSTGRES_STICKER_STARS=PASS\n');

 process.stdout.write('DOCKER_NODE_POSTGRES_STICKER_INVENTORY=PASS\n');
 process.stdout.write('DOCKER_NODE_POSTGRES_MIGRATION=PASS\n');
}finally{await pool.end();}
