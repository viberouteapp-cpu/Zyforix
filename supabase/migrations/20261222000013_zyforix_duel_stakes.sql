-- Coins wagers on friend challenges (duels). Both players put in the same stake; the winner takes the pot.
-- Coins only: they can't be withdrawn or converted, so wagers stay inside the game.
ALTER TABLE duels ADD COLUMN IF NOT EXISTS stake INTEGER NOT NULL DEFAULT 0 CHECK (stake >= 0);
ALTER TABLE duels ADD COLUMN IF NOT EXISTS stake_settled BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS duels_unsettled_stakes ON duels(expires_at) WHERE stake > 0 AND NOT stake_settled;
