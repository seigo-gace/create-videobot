/**
 * VideoBot-only listings database adapter. Never edits GATE, MPB or
 * TGtumbler profile tables. Persist Telegram file references, not bytes.
 *
 * Seller ownership is checked in SQL. Public paid content is immutable:
 * post-publication edits require a separate version/republication workflow
 * with purchased-user protection, not an UPDATE on the sold media.
 */
const LISTING_ID=/^[A-Za-z0-9_-]{1,40}$/;
function ownerId(owner) {
  if(!Number.isSafeInteger(owner)||owner<=0)throw new Error('invalid owner');
  return owner;
}
function listingId(id) {
  if(typeof id!=='string'||!LISTING_ID.test(id))throw new Error('invalid listing');
  return id;
}
function revisionNumber(n) {
  if(!Number.isSafeInteger(n)||n<0)throw new Error('invalid revision');
  return n;
}
function recordToListing(row) {
  if(!row)return null;
  return {
    id:row.listing_id,sellerId:String(row.seller_user_id),revision:Number(row.revision),
    title:row.title,description:row.description??'',priceStars:row.price_stars==null?null:Number(row.price_stars),
    priceMode:row.price_mode,
    thumbnail:row.thumbnail_file_id?{fileId:row.thumbnail_file_id,...(row.second_thumbnail_file_id?{secondFileId:row.second_thumbnail_file_id}:{})}:null,
    sample:row.sample_file_id?{fileId:row.sample_file_id,
      durationSeconds:Number(row.sample_duration_seconds)}:null,
    paidVideo:row.paid_video_file_id?{fileId:row.paid_video_file_id}:null,
    rightsVerified:row.rights_verified===true,
    adultConsentVerified:row.adult_consent_verified===true,
    feeTermsAccepted:row.fee_terms_accepted_at!=null,
    termsVersion:row.creator_terms_version??null,
    termsUrl:row.creator_terms_url??null,
    termsAcceptedAt:row.fee_terms_accepted_at instanceof Date
      ?row.fee_terms_accepted_at.toISOString():row.fee_terms_accepted_at??null,
    managementFeeBps:row.management_fee_bps===undefined?null:Number(row.management_fee_bps),
    status:row.status,
    publicationState:row.publication_state??(row.status==='paused'?'paused':row.status==='published'?'unconfirmed':'unposted')
  };
}
function validatedDraft(draft) {
  if(!draft || typeof draft!=='object')throw new Error('listing draft missing');
  if(typeof draft.title!=='string'||draft.title.length>128)throw new Error('invalid title');
  if(typeof (draft.description??'')!=='string'||(draft.description??'').length>800)
    throw new Error('invalid video description');
  if(draft.priceStars!==null && draft.priceStars!==undefined &&
     (!Number.isSafeInteger(draft.priceStars)||draft.priceStars<1||draft.priceStars>25000))
    throw new Error('invalid Stars price');
  if(!['preset','custom'].includes(draft.priceMode))throw new Error('invalid price mode');
  for(const f of ['thumbnail','sample','paidVideo']){
    const v=draft[f];
    if(v!==null && v!==undefined &&
       (typeof v.fileId!=='string'||!/^[A-Za-z0-9_-]{3,256}$/.test(v.fileId)))
      throw new Error('invalid '+f+' reference');
  }
  if(draft.thumbnail?.secondFileId!==undefined&&(!/^[A-Za-z0-9_-]{3,256}$/.test(draft.thumbnail.secondFileId)||draft.thumbnail.secondFileId===draft.thumbnail.fileId))throw Error('invalid second thumbnail');
  if(draft.sample &&
     (!Number.isFinite(draft.sample.durationSeconds)||draft.sample.durationSeconds<=0||
      draft.sample.durationSeconds>60.1))throw new Error('sample longer than 60.1 seconds');
  if(draft.feeTermsAccepted===true &&
     (typeof draft.termsVersion!=='string'||!/^[0-9]+(?:\.[0-9]+){0,2}$/.test(draft.termsVersion)||
      typeof draft.termsAcceptedAt!=='string'||!Number.isFinite(Date.parse(draft.termsAcceptedAt))||
      typeof draft.termsUrl!=='string'||!/^https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9/_-]+\.html$/.test(draft.termsUrl)))
    throw new Error('versioned creator terms agreement required');
  return [
    draft.title,draft.priceStars??null,draft.priceMode,
    draft.thumbnail?.fileId??null,draft.sample?.fileId??null,
    draft.sample?.durationSeconds??null,draft.paidVideo?.fileId??null,
    draft.rightsVerified===true,draft.adultConsentVerified===true,
    draft.feeTermsAccepted===true,draft.description??'',
    draft.feeTermsAccepted===true?draft.termsVersion??null:null,
    draft.feeTermsAccepted===true?draft.termsUrl??null:null,
    draft.feeTermsAccepted===true?draft.termsAcceptedAt??null:null,
    draft.thumbnail?.secondFileId??null
  ];
}
// A stored draft and an acknowledged publication are different facts.
// Derive the owner's visible state from the existing durable receipt table;
// an incomplete or missing receipt is never presented as confirmed delivery.
const publicationStateSql=`CASE
  WHEN l.status='paused' THEN 'paused'
  WHEN l.status='published' AND EXISTS (SELECT 1 FROM videobot_post_receipts r WHERE r.listing_id=l.listing_id AND r.status='sent' AND cardinality(r.free_message_ids) IN (2,3) AND r.paid_message_id>0) THEN 'recorded'
  WHEN l.status='published' OR EXISTS (SELECT 1 FROM videobot_post_receipts r WHERE r.listing_id=l.listing_id AND r.status IN ('sending','sent','needs_reconcile')) THEN 'unconfirmed'
  ELSE 'unposted' END AS publication_state`;
export function createPostgresListingStore(pool) {
  if(typeof pool?.query!=='function')throw new Error('VideoBot private SQL pool required');
  return {
    async listByOwner(owner) {
      ownerId(owner);
      const result=await pool.query(
        `SELECT l.*, ${publicationStateSql} FROM videobot_listings l WHERE l.seller_user_id=$1 AND l.status<>'removed' ORDER BY l.updated_at DESC,l.listing_id DESC`,
        [owner]
      );
      return (result.rows||[]).map(recordToListing);
    },
    async getOwned(owner,id) {
      ownerId(owner);listingId(id);
      const result=await pool.query(
        `SELECT l.*, ${publicationStateSql} FROM videobot_listings l WHERE l.seller_user_id=$1 AND l.listing_id=$2 AND l.status<>'removed'`,
        [owner,id]
      );
      return recordToListing(result.rows?.[0]);
    },
    // Do not silently issue a second listing for an unresolved submission of
    // the same stored media. This does not block a distinct, explicit new draft.
    async findUnresolvedRegistration(owner,fileId) {
      ownerId(owner);
      if(typeof fileId!=='string'||!/^[A-Za-z0-9_-]{3,256}$/.test(fileId))throw Error('invalid paidVideo reference');
      const r=await pool.query(
        `SELECT l.*, ${publicationStateSql} FROM videobot_listings l WHERE l.seller_user_id=$1 AND l.paid_video_file_id=$2 AND l.status IN ('draft','ready') AND EXISTS (SELECT 1 FROM videobot_post_receipts r WHERE r.listing_id=l.listing_id AND r.status IN ('sending','sent','needs_reconcile')) ORDER BY l.created_at DESC LIMIT 1`,
        [owner,fileId]);
      return recordToListing(r.rows?.[0]);
    },
    /** Starts a product draft and never overwrites an existing listing ID. */
    async createDraft(owner,id,draft) {
      ownerId(owner);listingId(id);
      const cols=validatedDraft(draft);
      const r=await pool.query(
        "INSERT INTO videobot_listings (listing_id,seller_user_id,revision,title,price_stars,price_mode,thumbnail_file_id,sample_file_id,sample_duration_seconds,paid_video_file_id,rights_verified,adult_consent_verified,fee_terms_accepted_at,description,creator_terms_version,creator_terms_url,second_thumbnail_file_id,status) VALUES ($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10,$11,CASE WHEN $12 THEN $16::timestamptz ELSE NULL END,$13,$14,$15,$17,'draft') ON CONFLICT(listing_id) DO NOTHING RETURNING *",
        [id,owner,...cols]
      );
      if(r?.rowCount!==1)throw new Error('LISTING_ALREADY_EXISTS');
      return recordToListing(r.rows[0]);
    },
    /**
     * Save only private draft/ready data with exact prior revision and owner.
     * Purchased, published, paused and removed assets cannot be overwritten.
     */
    async updateDraft(owner,id,expectedRevision,draft) {
      ownerId(owner);listingId(id);revisionNumber(expectedRevision);
      if(expectedRevision<1)throw new Error('existing revision required');
      const cols=validatedDraft(draft);
      const r=await pool.query(
        "UPDATE videobot_listings SET title=$4,price_stars=$5,price_mode=$6,thumbnail_file_id=$7,sample_file_id=$8,sample_duration_seconds=$9,paid_video_file_id=$10,rights_verified=$11,adult_consent_verified=$12,fee_terms_accepted_at=CASE WHEN $13 THEN $17::timestamptz ELSE NULL END,description=$14,creator_terms_version=$15,creator_terms_url=$16,second_thumbnail_file_id=$18,revision=revision+1,updated_at=NOW() WHERE seller_user_id=$1 AND listing_id=$2 AND revision=$3 AND status IN ('draft','ready') RETURNING *",
        [owner,id,expectedRevision,...cols]
      );
      if(r?.rowCount!==1)throw new Error('LISTING_STALE_OR_PUBLISHED');
      return recordToListing(r.rows[0]);
    },
    /** Edit seller metadata without changing the sold media, price, receipt or buyer entitlement. */
    async updatePublishedMetadata(owner,id,expectedRevision,draft) {
      ownerId(owner);listingId(id);revisionNumber(expectedRevision);
      if(!draft?.publishedEdit||!draft.title?.trim()||draft.title.length>128||/[\r\n]/.test(draft.title)||typeof draft.description!=='string'||draft.description.length>800||
         !Array.isArray(draft.dirtyFields)||draft.dirtyFields.some(f=>!['title','description','price'].includes(f)))throw Error('PUBLISHED_METADATA_INVALID');
      if((draft.priceStars!==null&&(!Number.isSafeInteger(draft.priceStars)||draft.priceStars<1||draft.priceStars>25000))||!['preset','custom'].includes(draft.priceMode))throw Error('PUBLISHED_METADATA_INVALID');
      const r=await pool.query("UPDATE videobot_listings SET title=$4,description=$5,price_stars=$6,price_mode=$7,revision=revision+1,updated_at=NOW() WHERE seller_user_id=$1 AND listing_id=$2 AND revision=$3 AND status IN ('published','paused') RETURNING *",[owner,id,expectedRevision,draft.title,draft.description,draft.priceStars,draft.priceMode]);
      if(r?.rowCount!==1)throw Error('PUBLISHED_EDIT_STALE');
      return recordToListing(r.rows[0]);
    },
    /** Only call after both real Telegram message IDs have durable receipts. */
    async markPublished(owner,id,expectedRevision,receipt) {
      ownerId(owner);listingId(id);revisionNumber(expectedRevision);
      if(expectedRevision<1 || receipt?.posted!==true ||
         !Array.isArray(receipt.freeMessageIds) ||
         ![2,3].includes(receipt.freeMessageIds.length) ||
         receipt.freeMessageIds.some(x=>!Number.isSafeInteger(x)||x<=0) ||
         new Set(receipt.freeMessageIds).size!==receipt.freeMessageIds.length ||
         !Number.isSafeInteger(receipt.paidMessageId) ||
         receipt.paidMessageId<=0)
        throw new Error('verified publish receipt required');
      const r=await pool.query(
        "UPDATE videobot_listings AS l SET status='published',revision=l.revision+1,updated_at=NOW() WHERE l.seller_user_id=$1 AND l.listing_id=$2 AND l.revision=$3 AND l.status IN ('draft','ready') AND l.rights_verified=TRUE AND l.adult_consent_verified=TRUE AND l.fee_terms_accepted_at IS NOT NULL AND l.creator_terms_version='1.0' AND l.creator_terms_url IS NOT NULL AND l.management_fee_bps=3000 AND l.title<>'' AND l.thumbnail_file_id IS NOT NULL AND l.sample_file_id IS NOT NULL AND l.paid_video_file_id IS NOT NULL AND EXISTS (SELECT 1 FROM videobot_post_receipts AS r WHERE r.delivery_key=$2||':'||$3::text AND r.listing_id=l.listing_id AND r.revision=$3 AND r.status='sent' AND ((r.sale_mode='free' AND l.price_stars IS NULL) OR (r.sale_mode IN ('invoice','paid_media') AND l.price_stars IS NOT NULL)) AND r.free_message_ids=$4::bigint[] AND r.paid_message_id=$5) RETURNING l.*",
        [owner,id,expectedRevision,receipt.freeMessageIds,receipt.paidMessageId]
      );
      if(r?.rowCount!==1)throw new Error('PUBLISH_RECEIPT_REQUIRES_RECONCILE');
      return recordToListing(r.rows[0]);
    },
    /** Records visibility suppression without deleting purchase/receipts. */
    async removeUnpublished(owner,id,expectedRevision) {
      ownerId(owner);listingId(id);revisionNumber(expectedRevision);
      const r=await pool.query(
        "UPDATE videobot_listings SET status='removed',revision=revision+1,updated_at=NOW() WHERE seller_user_id=$1 AND listing_id=$2 AND revision=$3 AND status IN ('draft','ready') RETURNING listing_id",
        [owner,id,expectedRevision]
      );
      if(r?.rowCount!==1)throw new Error('LISTING_STALE_OR_PUBLISHED');
      return {removed:true,id};
    }
  };
}
