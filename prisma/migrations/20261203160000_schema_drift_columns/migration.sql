-- Columns present in the Prisma schema (added locally via db push) but never
-- migrated. On Render these are missing, so any query touching them fails
-- with P2022 (column does not exist) -> HTTP 500.

-- announcements: audience targeting (all | master | sub)
ALTER TABLE "announcements" ADD COLUMN "audience_type" VARCHAR(20) NOT NULL DEFAULT 'all';
ALTER TABLE "announcements" ADD COLUMN "target_agent_id" INTEGER;
CREATE INDEX "announcements_audience_type_created_at_idx" ON "announcements"("audience_type", "created_at" DESC);

-- player + admin auth sessions: refresh token expiry
ALTER TABLE "auth_sessions" ADD COLUMN "refresh_expires_at" TIMESTAMP(3);
ALTER TABLE "admin_auth_sessions" ADD COLUMN "refresh_expires_at" TIMESTAMP(3);

-- payment requests: chosen method snapshot
ALTER TABLE "payment_requests" ADD COLUMN "method_id" INTEGER;
ALTER TABLE "payment_requests" ADD COLUMN "method_phone" VARCHAR(30);
ALTER TABLE "payment_requests" ADD CONSTRAINT "payment_requests_method_id_fkey" FOREIGN KEY ("method_id") REFERENCES "agent_payment_methods"("id") ON DELETE SET NULL ON UPDATE CASCADE;
