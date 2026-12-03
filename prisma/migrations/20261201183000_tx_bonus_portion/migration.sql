-- Track how much of a normal-play bet came from bonusMoney (for rollback)
ALTER TABLE "transactions"
ADD COLUMN "bonus_portion" DECIMAL(18,4) NOT NULL DEFAULT 0;
