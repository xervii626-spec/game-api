-- Columns present in the Prisma schema (added locally via db push) but never
-- migrated. On Render these are missing, so any query touching them fails
-- with P2022 (column does not exist) -> HTTP 500.
-- Idempotent: the Neon DB already has some of these (partial db push), so
-- every statement skips work that is already done.

-- announcements: audience targeting (all | master | sub)
ALTER TABLE "announcements" ADD COLUMN IF NOT EXISTS "audience_type" VARCHAR(20) NOT NULL DEFAULT 'all';
ALTER TABLE "announcements" ADD COLUMN IF NOT EXISTS "target_agent_id" INTEGER;
CREATE INDEX IF NOT EXISTS "announcements_audience_type_created_at_idx" ON "announcements"("audience_type", "created_at" DESC);

-- player + admin auth sessions: refresh token expiry
ALTER TABLE "auth_sessions" ADD COLUMN IF NOT EXISTS "refresh_expires_at" TIMESTAMP(3);
ALTER TABLE "admin_auth_sessions" ADD COLUMN IF NOT EXISTS "refresh_expires_at" TIMESTAMP(3);

-- payment requests: chosen method snapshot
ALTER TABLE "payment_requests" ADD COLUMN IF NOT EXISTS "method_id" INTEGER;
ALTER TABLE "payment_requests" ADD COLUMN IF NOT EXISTS "method_phone" VARCHAR(30);
DO $$ BEGIN
  ALTER TABLE "payment_requests" ADD CONSTRAINT "payment_requests_method_id_fkey" FOREIGN KEY ("method_id") REFERENCES "agent_payment_methods"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
