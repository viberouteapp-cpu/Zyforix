-- Social challenges, share tracking, Referrals 2.0 (qualification, milestones, fraud flags) and acquisition attribution.
-- Written only by the API. RLS on, no policies. Idempotent.

ALTER TABLE duels ADD COLUMN IF NOT EXISTS message TEXT;

-- Clicks, views and shares (no raw IPs: visitor is a keyed hash that changes every day).
CREATE TABLE IF NOT EXISTS share_events (
    id         BIGSERIAL PRIMARY KEY,
    kind       TEXT NOT NULL,          -- ref_click | duel_view | share
    ref        TEXT,                   -- referral code, duel id, or what was shared
    user_id    BIGINT,
    channel    TEXT,                   -- whatsapp | telegram | x | copy | native | direct | ...
    campaign   TEXT,
    visitor    TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS share_events_dedupe ON share_events(kind, ref, visitor) WHERE visitor IS NOT NULL AND kind IN ('ref_click', 'duel_view');
CREATE INDEX IF NOT EXISTS share_events_ref_idx ON share_events(kind, ref);
CREATE INDEX IF NOT EXISTS share_events_time_idx ON share_events(created_at);

-- First-touch attribution and hashed network fingerprints (for duplicate-account checks only).
ALTER TABLE users ADD COLUMN IF NOT EXISTS acq_source TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS acq_campaign TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_ip_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_ip_hash TEXT;

-- Referrals 2.0
ALTER TABLE referrals ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE referrals ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending';   -- pending | qualified | held | rejected
ALTER TABLE referrals ADD COLUMN IF NOT EXISTS qualified_at TIMESTAMPTZ;
ALTER TABLE referrals ADD COLUMN IF NOT EXISTS source TEXT;
ALTER TABLE referrals ADD COLUMN IF NOT EXISTS campaign TEXT;
ALTER TABLE referrals ADD COLUMN IF NOT EXISTS fraud_flags TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE referrals ADD COLUMN IF NOT EXISTS coins_earned NUMERIC(24,4) NOT NULL DEFAULT 0;
ALTER TABLE referrals ADD COLUMN IF NOT EXISTS reviewed_by TEXT;
CREATE INDEX IF NOT EXISTS referrals_referrer_idx ON referrals(referrer_id, status);

CREATE TABLE IF NOT EXISTS referral_milestones_paid (
    user_id   BIGINT NOT NULL,
    milestone INTEGER NOT NULL,
    coins     INTEGER NOT NULL DEFAULT 0,
    forge     NUMERIC(36,18) NOT NULL DEFAULT 0,
    paid_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, milestone)
);

ALTER TABLE share_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE referral_milestones_paid ENABLE ROW LEVEL SECURITY;
