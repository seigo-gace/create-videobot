-- A native purchase link can be prepared before a buyer taps Pay.
-- That preparation is not consent or a charge. Keep the same unique order,
-- immutable price and payment receipts. A final Telegram precheckout query
-- records consent and owns the one approval; an unknown result is not retried.
ALTER TABLE videobot_sticker_orders ALTER COLUMN terms_accepted_at DROP NOT NULL;
ALTER TABLE videobot_sticker_orders ADD COLUMN IF NOT EXISTS checkout_query_id TEXT;
DO $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='sticker_paid_terms_receipt_check') THEN
  ALTER TABLE videobot_sticker_orders ADD CONSTRAINT sticker_paid_terms_receipt_check
   CHECK(invoice_state <> 'paid' OR terms_accepted_at IS NOT NULL);
 END IF;
END $$;
