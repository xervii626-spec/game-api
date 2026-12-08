-- Speed up custom date-range leaderboard: filter day rows then GROUP BY player.
CREATE INDEX IF NOT EXISTS "leaderboard_stats_period_period_key_player_id_idx"
ON "leaderboard_stats" ("period", "period_key", "player_id");

CREATE INDEX IF NOT EXISTS "leaderboard_stats_period_period_key_agent_player_idx"
ON "leaderboard_stats" ("period", "period_key", "agent_id", "player_id");
