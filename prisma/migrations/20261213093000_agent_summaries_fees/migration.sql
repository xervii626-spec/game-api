-- Fee columns on RGS transactions
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "fee_usd" DECIMAL(18,4) NOT NULL DEFAULT 0;
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "fee_percent" DECIMAL(8,4) NOT NULL DEFAULT 0;

-- Fee columns on player payment requests
ALTER TABLE "payment_requests" ADD COLUMN IF NOT EXISTS "fee_usd" DECIMAL(18,4) NOT NULL DEFAULT 0;
ALTER TABLE "payment_requests" ADD COLUMN IF NOT EXISTS "fee_percent" DECIMAL(8,4) NOT NULL DEFAULT 0;
ALTER TABLE "payment_requests" ADD COLUMN IF NOT EXISTS "credited_usd" DECIMAL(18,4);

-- Fee columns on agent payment requests
ALTER TABLE "agent_payment_requests" ADD COLUMN IF NOT EXISTS "fee_usd" DECIMAL(18,4) NOT NULL DEFAULT 0;
ALTER TABLE "agent_payment_requests" ADD COLUMN IF NOT EXISTS "fee_percent" DECIMAL(8,4) NOT NULL DEFAULT 0;
ALTER TABLE "agent_payment_requests" ADD COLUMN IF NOT EXISTS "credited_usd" DECIMAL(18,4);

-- Daily pre-aggregated summaries per agent (Asia/Yangon date_key)
CREATE TABLE IF NOT EXISTS "agent_daily_summaries" (
  "id" SERIAL PRIMARY KEY,
  "date_key" CHAR(10) NOT NULL,
  "agent_id" INTEGER NOT NULL,
  "total_bet_usd" DECIMAL(18,4) NOT NULL DEFAULT 0,
  "total_win_usd" DECIMAL(18,4) NOT NULL DEFAULT 0,
  "total_win_fee_usd" DECIMAL(18,4) NOT NULL DEFAULT 0,
  "total_deposit_usd" DECIMAL(18,4) NOT NULL DEFAULT 0,
  "total_deposit_fee_usd" DECIMAL(18,4) NOT NULL DEFAULT 0,
  "bet_count" INTEGER NOT NULL DEFAULT 0,
  "win_count" INTEGER NOT NULL DEFAULT 0,
  "deposit_count" INTEGER NOT NULL DEFAULT 0,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS "agent_daily_summaries_date_key_agent_id_key"
  ON "agent_daily_summaries"("date_key", "agent_id");
CREATE INDEX IF NOT EXISTS "agent_daily_summaries_agent_id_date_key_idx"
  ON "agent_daily_summaries"("agent_id", "date_key");
CREATE INDEX IF NOT EXISTS "agent_daily_summaries_date_key_idx"
  ON "agent_daily_summaries"("date_key");

DO $$ BEGIN
  ALTER TABLE "agent_daily_summaries"
    ADD CONSTRAINT "agent_daily_summaries_agent_id_fkey"
    FOREIGN KEY ("agent_id") REFERENCES "admin_users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Default fee settings (0% until admin edits)
INSERT INTO "platform_settings" ("key", "value", "updated_at")
VALUES
  ('deposit_fee_percent', '0', CURRENT_TIMESTAMP),
  ('win_fee_percent', '0', CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
