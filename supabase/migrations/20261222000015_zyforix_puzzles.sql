-- Daily chess and draughts puzzles: one row per player, day and puzzle.
CREATE TABLE IF NOT EXISTS puzzle_attempts (
    user_id   BIGINT NOT NULL,
    day       DATE NOT NULL,
    game      TEXT NOT NULL,              -- chess | draughts
    tries     SMALLINT NOT NULL DEFAULT 0,
    solved    BOOLEAN NOT NULL DEFAULT FALSE,
    coins     INTEGER NOT NULL DEFAULT 0,
    solved_at TIMESTAMPTZ,
    PRIMARY KEY (user_id, day, game)
);
ALTER TABLE puzzle_attempts ENABLE ROW LEVEL SECURITY;
