-- Device push tokens (announcement push via Expo)
CREATE TABLE "player_push_tokens" (
    "id" SERIAL NOT NULL,
    "player_id" INTEGER NOT NULL,
    "token" VARCHAR(255) NOT NULL,
    "platform" VARCHAR(20) NOT NULL,
    "device_id" VARCHAR(120),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "player_push_tokens_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "player_push_tokens_token_key" ON "player_push_tokens"("token");
CREATE INDEX "player_push_tokens_player_id_is_active_idx" ON "player_push_tokens"("player_id", "is_active");

ALTER TABLE "player_push_tokens" ADD CONSTRAINT "player_push_tokens_player_id_fkey" FOREIGN KEY ("player_id") REFERENCES "players"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- In-app player notifications (payment results etc.)
CREATE TABLE "player_notifications" (
    "id" SERIAL NOT NULL,
    "player_id" INTEGER NOT NULL,
    "type" VARCHAR(30) NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "body" VARCHAR(500) NOT NULL,
    "ref_type" VARCHAR(40),
    "ref_id" INTEGER,
    "read_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "player_notifications_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "player_notifications_player_id_created_at_idx" ON "player_notifications"("player_id", "created_at" DESC);
CREATE INDEX "player_notifications_player_id_read_at_idx" ON "player_notifications"("player_id", "read_at");

ALTER TABLE "player_notifications" ADD CONSTRAINT "player_notifications_player_id_fkey" FOREIGN KEY ("player_id") REFERENCES "players"("id") ON DELETE CASCADE ON UPDATE CASCADE;
