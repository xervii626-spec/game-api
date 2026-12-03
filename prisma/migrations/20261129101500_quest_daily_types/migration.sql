-- AlterTable: daily/streak quest progress keys
ALTER TABLE "quest_progress" ADD COLUMN "period_key" VARCHAR(16) NOT NULL DEFAULT 'legacy';
ALTER TABLE "quest_progress" ADD COLUMN "last_event_date" CHAR(10);

-- DropIndex
DROP INDEX IF EXISTS "quest_progress_player_id_quest_id_key";

-- CreateIndex
CREATE UNIQUE INDEX "quest_progress_player_id_quest_id_period_key_key" ON "quest_progress"("player_id", "quest_id", "period_key");
