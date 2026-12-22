-- Server-side auto-miner: bought in 1, 8 or 24 hour blocks, mines Coins while the player is away.
-- autominer_from is the accrual cursor; autominer_until the end of the paid time. Idempotent.
ALTER TABLE user_shop ADD COLUMN IF NOT EXISTS autominer_until TIMESTAMPTZ;
ALTER TABLE user_shop ADD COLUMN IF NOT EXISTS autominer_from TIMESTAMPTZ;
-- Unused 1-hour charges from the old in-page auto-miner become paid time that starts now (at most 48 hours).
UPDATE user_shop SET autominer_from = NOW(), autominer_until = NOW() + make_interval(hours => LEAST(autominer, 48)), autominer = 0
 WHERE autominer > 0 AND autominer_until IS NULL;
