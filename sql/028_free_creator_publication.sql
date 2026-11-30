-- Existing paid listings and all accounting/order records are preserved.
DO $$
DECLARE c record;
BEGIN
 FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='videobot_listings'::regclass
 AND contype='c' AND pg_get_constraintdef(oid) ILIKE '%price_stars IS NOT NULL%'
 AND pg_get_constraintdef(oid) ILIKE '%published%'
 AND pg_get_constraintdef(oid) ILIKE '%rights_verified%'
 LOOP
  EXECUTE format('ALTER TABLE videobot_listings DROP CONSTRAINT %I',c.conname);
 END LOOP;
END $$;
ALTER TABLE videobot_listings DROP CONSTRAINT IF EXISTS videobot_publication_required_assets_ck;
ALTER TABLE videobot_listings ADD CONSTRAINT videobot_publication_required_assets_ck CHECK(
 status NOT IN ('ready','published') OR
 (title<>'' AND thumbnail_file_id IS NOT NULL AND sample_file_id IS NOT NULL
 AND paid_video_file_id IS NOT NULL AND rights_verified=TRUE AND adult_consent_verified=TRUE)
);
ALTER TABLE videobot_sticker_products ALTER COLUMN price_stars DROP NOT NULL;
