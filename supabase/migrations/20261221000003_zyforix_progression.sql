-- Progression: achievements, mission claims, profile avatar/title. Idempotent.
-- Everything here is written only by the API (service connection); RLS stays on with no policies.

ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT NOT NULL DEFAULT 'ship';
ALTER TABLE users ADD COLUMN IF NOT EXISTS title  TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS best_streak INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS user_achievements (
    user_id     BIGINT NOT NULL,
    ach_id      TEXT NOT NULL,
    unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, ach_id)
);

-- One row per claimed mission per period (day 'YYYY-MM-DD' or week 'W:YYYY-MM-DD'): the primary key
-- makes a second claim of the same mission in the same period impossible, even under concurrent requests.
CREATE TABLE IF NOT EXISTS mission_claims (
    user_id    BIGINT NOT NULL,
    mission_id TEXT NOT NULL,
    period     TEXT NOT NULL,
    coins      NUMERIC(24,4) NOT NULL DEFAULT 0,
    xp         INTEGER NOT NULL DEFAULT 0,
    claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, mission_id, period)
);

CREATE INDEX IF NOT EXISTS game_stats_user_time_idx ON game_stats(user_id, played_at DESC);
CREATE INDEX IF NOT EXISTS runs_user_day_idx ON runs(user_id, day);

ALTER TABLE user_achievements ENABLE ROW LEVEL SECURITY;
ALTER TABLE mission_claims ENABLE ROW LEVEL SECURITY;
