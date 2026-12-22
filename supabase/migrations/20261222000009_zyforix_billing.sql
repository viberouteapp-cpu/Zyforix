-- Zyforix: test-mode card payments never count as revenue; one Stripe product per tier for in-place plan changes.
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS test_mode BOOLEAN NOT NULL DEFAULT FALSE;
-- Every card payment so far was made with sandbox keys (no live key has been configured yet).
UPDATE purchases SET test_mode = TRUE WHERE provider = 'stripe' AND test_mode = FALSE
  AND created_at < TIMESTAMPTZ '2026-12-23 00:00:00+00';
CREATE TABLE IF NOT EXISTS stripe_products (
    key         TEXT PRIMARY KEY,           -- '<tier>:<live|test>'
    product_id  TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE stripe_products ENABLE ROW LEVEL SECURITY;
