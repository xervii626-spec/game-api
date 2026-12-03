-- Admin-managed MMK thresholds for big-win detection (table was in schema but never migrated)
CREATE TABLE "big_win_thresholds" (
    "id" SERIAL NOT NULL,
    "amount_mmk" DECIMAL(18,2) NOT NULL,
    "label" VARCHAR(40),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "big_win_thresholds_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "big_win_thresholds_amount_mmk_key" ON "big_win_thresholds"("amount_mmk");
CREATE INDEX "big_win_thresholds_is_active_amount_mmk_idx" ON "big_win_thresholds"("is_active", "amount_mmk");
