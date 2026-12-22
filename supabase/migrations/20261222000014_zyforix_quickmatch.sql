-- Quick match: duels against a random player on the same level. kind = 'friend' (link) or 'random' (matchmaking).
ALTER TABLE duels ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'friend';
CREATE INDEX IF NOT EXISTS duels_quickmatch_waiting ON duels(game, stake, created_at)
  WHERE kind = 'random' AND status = 'open' AND opponent_id IS NULL;
