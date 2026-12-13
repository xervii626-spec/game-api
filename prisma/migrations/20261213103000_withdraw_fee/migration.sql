-- Withdraw fee columns on daily summaries
ALTER TABLE "agent_daily_summaries"
  ADD COLUMN IF NOT EXISTS "total_withdraw_usd" DECIMAL(18,4) NOT NULL DEFAULT 0;
ALTER TABLE "agent_daily_summaries"
  ADD COLUMN IF NOT EXISTS "total_withdraw_fee_usd" DECIMAL(18,4) NOT NULL DEFAULT 0;
ALTER TABLE "agent_daily_summaries"
  ADD COLUMN IF NOT EXISTS "withdraw_count" INTEGER NOT NULL DEFAULT 0;

-- Default withdraw fee setting (0% until admin edits)
INSERT INTO "platform_settings" ("key", "value", "updated_at")
VALUES ('withdraw_fee_percent', '0', CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
