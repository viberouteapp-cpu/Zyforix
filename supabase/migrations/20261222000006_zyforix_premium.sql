-- Premium memberships (Arcade Plus / VIP), unified purchase records, sponsored campaigns, admin audit log.
-- Written only by the API. RLS on, no policies. Idempotent.

-- Entitlements come only from verified payment webhooks (Stripe), Telegram's successful_payment, or an audited admin grant.
CREATE TABLE IF NOT EXISTS memberships (
    user_id               BIGINT NOT NULL,
    tier                  TEXT NOT NULL CHECK (tier IN ('plus', 'vip')),
    source                TEXT NOT NULL,                  -- stripe | stars | admin
    status                TEXT NOT NULL DEFAULT 'active', -- active | past_due | canceled | refunded
    period_end            TIMESTAMPTZ NOT NULL,
    cancel_at_period_end  BOOLEAN NOT NULL DEFAULT FALSE,
    billing_interval      TEXT,                           -- month | year | 30d
    stripe_customer       TEXT,
    stripe_subscription   TEXT UNIQUE,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, tier, source)
);
CREATE INDEX IF NOT EXISTS memberships_active_idx ON memberships(user_id, period_end);

-- Every commercial transaction (gross, fees, refunds) for the treasury.
CREATE TABLE IF NOT EXISTS purchases (
    id             BIGSERIAL PRIMARY KEY,
    provider       TEXT NOT NULL,                  -- stripe | stars | manual
    provider_ref   TEXT NOT NULL,                  -- checkout session / invoice / Telegram charge id
    user_id        BIGINT,
    sku            TEXT NOT NULL,
    kind           TEXT NOT NULL,                  -- one_time | subscription | renewal
    currency       TEXT NOT NULL,                  -- usd | xtr
    amount_minor   BIGINT NOT NULL,                -- cents, or Stars
    usd_cents      BIGINT NOT NULL,                -- gross in USD cents (Stars converted at the payout estimate)
    fee_cents      BIGINT NOT NULL DEFAULT 0,
    fee_estimated  BOOLEAN NOT NULL DEFAULT TRUE,
    refunded_cents BIGINT NOT NULL DEFAULT 0,
    status         TEXT NOT NULL DEFAULT 'paid',   -- paid | refunded | partially_refunded
    payment_intent TEXT,
    campaign_id    TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (provider, provider_ref)
);
CREATE INDEX IF NOT EXISTS purchases_time_idx ON purchases(created_at);
CREATE INDEX IF NOT EXISTS purchases_user_idx ON purchases(user_id);

ALTER TABLE users ADD COLUMN IF NOT EXISTS theme TEXT;

-- Sponsored campaigns. Sponsor-funded rewards live in their own reward pool (kind 'sponsor').
CREATE TABLE IF NOT EXISTS campaigns (
    id              TEXT PRIMARY KEY,
    sponsor_name    TEXT NOT NULL,
    title           TEXT NOT NULL,
    descr           TEXT NOT NULL,
    brand_color     TEXT,
    logo_url        TEXT,
    link_url        TEXT,
    starts_at       TIMESTAMPTZ NOT NULL,
    ends_at         TIMESTAMPTZ NOT NULL,
    budget_usd      NUMERIC(14,2) NOT NULL DEFAULT 0,      -- sponsor's contract value (reporting)
    pool_id         TEXT,
    audience        JSONB NOT NULL DEFAULT '{}'::jsonb,    -- {min_level, platform: any|telegram|web}
    rules           TEXT,
    featured_game   TEXT,
    prizes_approved BOOLEAN NOT NULL DEFAULT FALSE,        -- no sponsored prize is paid until this is set
    status          TEXT NOT NULL DEFAULT 'draft',         -- draft | active | ended
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (ends_at > starts_at)
);
CREATE TABLE IF NOT EXISTS campaign_events (
    id          BIGSERIAL PRIMARY KEY,
    campaign_id TEXT NOT NULL,
    kind        TEXT NOT NULL,         -- impression | click
    user_id     BIGINT,
    visitor     TEXT,
    day         DATE NOT NULL DEFAULT CURRENT_DATE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS campaign_events_dedupe ON campaign_events(campaign_id, kind, visitor, day) WHERE visitor IS NOT NULL;
CREATE INDEX IF NOT EXISTS campaign_events_idx ON campaign_events(campaign_id, kind, day);

-- Who did what in the admin console (append-only).
CREATE TABLE IF NOT EXISTS admin_audit (
    id         BIGSERIAL PRIMARY KEY,
    actor      TEXT NOT NULL,
    action     TEXT NOT NULL,
    target     TEXT,
    details    JSONB,
    ip_hash    TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS admin_audit_time_idx ON admin_audit(created_at DESC);

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_audit ENABLE ROW LEVEL SECURITY;
