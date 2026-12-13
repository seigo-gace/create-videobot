-- Explicit aggregate-editor seller agreement. Never fabricate legacy consent.
ALTER TABLE videobot_sticker_products
 ADD COLUMN IF NOT EXISTS seller_terms_version TEXT NULL CHECK(seller_terms_version IS NULL OR char_length(seller_terms_version) BETWEEN 1 AND 64),
 ADD COLUMN IF NOT EXISTS seller_terms_url TEXT NULL CHECK(seller_terms_url IS NULL OR char_length(seller_terms_url) BETWEEN 1 AND 512),
 ADD COLUMN IF NOT EXISTS seller_terms_accepted_at TIMESTAMPTZ NULL;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='videobot_sticker_products'::regclass AND conname='videobot_sticker_seller_terms_complete') THEN
  ALTER TABLE videobot_sticker_products ADD CONSTRAINT videobot_sticker_seller_terms_complete
   CHECK ((seller_terms_version IS NULL AND seller_terms_url IS NULL AND seller_terms_accepted_at IS NULL) OR
          (seller_terms_version IS NOT NULL AND seller_terms_url IS NOT NULL AND seller_terms_accepted_at IS NOT NULL));
 END IF;
END $$;
