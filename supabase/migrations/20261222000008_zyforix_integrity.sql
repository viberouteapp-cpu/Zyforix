-- Zyforix: ledger is append-only, Arena runs carry review flags, large daily prizes can be held.

-- 1. The ledger records every Coin and $FORGE movement. Corrections are new rows, never edits.
CREATE OR REPLACE FUNCTION zyforix_ledger_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger is append-only: % is not allowed (add a correcting entry instead)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END $$;
DROP TRIGGER IF EXISTS ledger_append_only ON ledger;
CREATE TRIGGER ledger_append_only BEFORE UPDATE OR DELETE ON ledger
  FOR EACH ROW EXECUTE FUNCTION zyforix_ledger_append_only();

-- The same for the admin audit log.
DROP TRIGGER IF EXISTS admin_audit_append_only ON admin_audit;
CREATE TRIGGER admin_audit_append_only BEFORE UPDATE OR DELETE ON admin_audit
  FOR EACH ROW EXECUTE FUNCTION zyforix_ledger_append_only();

-- 2. Arena run review: anomaly flags from the input-timing check, and a review decision.
ALTER TABLE runs ADD COLUMN IF NOT EXISTS flags TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE runs ADD COLUMN IF NOT EXISTS review TEXT CHECK (review IN ('pending', 'cleared', 'rejected'));
CREATE INDEX IF NOT EXISTS runs_review_idx ON runs(review) WHERE review = 'pending';

-- 3. Daily prizes held for review (instead of paid) when the run is flagged or the prize is large.
CREATE TABLE IF NOT EXISTS prize_holds (
    id          BIGSERIAL PRIMARY KEY,
    user_id     BIGINT NOT NULL,
    run_id      TEXT,
    amount      NUMERIC(36,18) NOT NULL CHECK (amount > 0),
    reason      TEXT NOT NULL,          -- ledger reason the prize will be paid under
    why         TEXT NOT NULL,          -- why it was held
    status      TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'paid', 'forfeited')),
    decided_by  TEXT,
    decided_at  TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (reason)
);
CREATE INDEX IF NOT EXISTS prize_holds_status_idx ON prize_holds(status, created_at);
ALTER TABLE prize_holds ENABLE ROW LEVEL SECURITY;
