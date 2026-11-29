-- A public product invoice is reusable; each buyer retains one durable order.
ALTER TABLE videobot_sticker_topic_posts ADD COLUMN IF NOT EXISTS public_invoice_url TEXT;
ALTER TABLE videobot_sticker_orders ADD COLUMN IF NOT EXISTS checkout_payload TEXT;
DO $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='sticker_public_checkout_payload_check') THEN
  ALTER TABLE videobot_sticker_orders ADD CONSTRAINT sticker_public_checkout_payload_check
   CHECK(checkout_payload IS NULL OR (checkout_payload='stkpub:'||product_id AND checkout_query_id IS NOT NULL));
 END IF;
END $$;
