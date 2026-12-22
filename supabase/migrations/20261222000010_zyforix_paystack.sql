-- Zyforix: Paystack payments (one-off packs and 30/365-day passes), webhook de-duplication, partial refunds.
CREATE TABLE IF NOT EXISTS paystack_events (
    id          TEXT PRIMARY KEY,                 -- '<event>:<data.id>:<status>'
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE paystack_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS refunded_minor BIGINT NOT NULL DEFAULT 0;
-- Fixed search path for the append-only trigger function (database advisor).
ALTER FUNCTION zyforix_ledger_append_only() SET search_path = public, pg_temp;
