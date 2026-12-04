-- Sub-agent float credit (MMK). Masters leave at 0 / unused.
ALTER TABLE "admin_users" ADD COLUMN IF NOT EXISTS "balance_mmk" DECIMAL(18,2) NOT NULL DEFAULT 0;

-- Sub → Master balance top-up requests
CREATE TABLE IF NOT EXISTS "sub_agent_balance_requests" (
    "id" SERIAL NOT NULL,
    "sub_agent_id" INTEGER NOT NULL,
    "master_id" INTEGER NOT NULL,
    "amount_mmk" DECIMAL(18,2) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'pending',
    "note" VARCHAR(255),
    "reviewer_note" VARCHAR(255),
    "reviewed_by_id" INTEGER,
    "reviewed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sub_agent_balance_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "sub_agent_balance_requests_master_id_status_created_at_idx"
  ON "sub_agent_balance_requests"("master_id", "status", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "sub_agent_balance_requests_sub_agent_id_status_created_at_idx"
  ON "sub_agent_balance_requests"("sub_agent_id", "status", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "sub_agent_balance_requests_status_created_at_idx"
  ON "sub_agent_balance_requests"("status", "created_at" DESC);

DO $$ BEGIN
  ALTER TABLE "sub_agent_balance_requests"
    ADD CONSTRAINT "sub_agent_balance_requests_sub_agent_id_fkey"
    FOREIGN KEY ("sub_agent_id") REFERENCES "admin_users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "sub_agent_balance_requests"
    ADD CONSTRAINT "sub_agent_balance_requests_master_id_fkey"
    FOREIGN KEY ("master_id") REFERENCES "admin_users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "sub_agent_balance_requests"
    ADD CONSTRAINT "sub_agent_balance_requests_reviewed_by_id_fkey"
    FOREIGN KEY ("reviewed_by_id") REFERENCES "admin_users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
