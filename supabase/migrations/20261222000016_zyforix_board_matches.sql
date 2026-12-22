-- Turn-based chess and draughts matches between players (friend link or random opponent), with optional Coins stakes.
CREATE TABLE IF NOT EXISTS board_matches (
    id            TEXT PRIMARY KEY,
    game          TEXT NOT NULL,                 -- chess | draughts
    kind          TEXT NOT NULL DEFAULT 'friend',-- friend | random
    creator_id    BIGINT NOT NULL,
    white_id      BIGINT,
    black_id      BIGINT,
    stake         INTEGER NOT NULL DEFAULT 0 CHECK (stake >= 0),
    stake_settled BOOLEAN NOT NULL DEFAULT FALSE,
    status        TEXT NOT NULL DEFAULT 'open',  -- open | active | done | expired | cancelled
    moves         JSONB NOT NULL DEFAULT '[]'::jsonb,
    fen           TEXT NOT NULL,
    message       TEXT,
    draw_offer    BIGINT,
    result        TEXT,                          -- white | black | draw
    reason        TEXT,
    winner_id     BIGINT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at    TIMESTAMPTZ,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    turn_deadline TIMESTAMPTZ,
    expires_at    TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS board_matches_white ON board_matches(white_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS board_matches_black ON board_matches(black_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS board_matches_creator ON board_matches(creator_id, status);
CREATE INDEX IF NOT EXISTS board_matches_waiting ON board_matches(game, stake, created_at) WHERE kind = 'random' AND status = 'open';
CREATE INDEX IF NOT EXISTS board_matches_deadline ON board_matches(turn_deadline) WHERE status = 'active';
ALTER TABLE board_matches ENABLE ROW LEVEL SECURITY;
