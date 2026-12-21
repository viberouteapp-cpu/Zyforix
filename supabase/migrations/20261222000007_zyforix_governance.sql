-- Admin roles, $FORGE testnet-to-mainnet migration (eligibility ledger, snapshots, appeals), treasury.
-- Written only by the API. RLS on, no policies. Idempotent.

-- Role-based admin access (wallet sign-in). The project's deployer wallet is the first owner.
CREATE TABLE IF NOT EXISTS admin_roles (
    wallet_address TEXT PRIMARY KEY,
    role           TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'moderator', 'finance')),
    note           TEXT,
    granted_by     TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO admin_roles (wallet_address, role, note, granted_by)
VALUES ('0x9f43736ac124b30c017d89e5c10a361f7f398733', 'owner', 'Deployer wallet', 'migration') ON CONFLICT DO NOTHING;

-- ── migration programme (inactive until legal, supply and security approvals are recorded) ──
CREATE TABLE IF NOT EXISTS migration_config (
    id                  INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    status              TEXT NOT NULL DEFAULT 'proposed',    -- proposed | approved | snapshot | claims_open | paused | closed
    ratio_num           NUMERIC(36,18),                       -- mainnet tokens per ratio_den test tokens, set only at approval
    ratio_den           NUMERIC(36,18),
    cutoff_at           TIMESTAMPTZ,
    announcement_url    TEXT,
    mainnet_cap         NUMERIC(36,18),                       -- total mainnet $FORGE reserved for the programme
    per_wallet_cap      NUMERIC(36,18),
    claim_contract      TEXT,
    claim_chain_id      INTEGER,
    legal_ok            BOOLEAN NOT NULL DEFAULT FALSE,
    supply_ok           BOOLEAN NOT NULL DEFAULT FALSE,
    security_ok         BOOLEAN NOT NULL DEFAULT FALSE,
    approvals           JSONB NOT NULL DEFAULT '{}'::jsonb,   -- who recorded each approval and when
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO migration_config (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS migration_snapshots (
    id           BIGSERIAL PRIMARY KEY,
    cutoff_at    TIMESTAMPTZ NOT NULL,
    ratio_num    NUMERIC(36,18),
    ratio_den    NUMERIC(36,18),
    merkle_root  TEXT,
    totals       JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_by   TEXT NOT NULL,
    final        BOOLEAN NOT NULL DEFAULT FALSE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS migration_allocations (
    snapshot_id      BIGINT NOT NULL,
    user_id          BIGINT NOT NULL,
    wallet_address   TEXT,
    breakdown        JSONB NOT NULL,                 -- per category: {amount, eligible}
    eligible_amount  NUMERIC(36,18) NOT NULL DEFAULT 0,
    excluded_amount  NUMERIC(36,18) NOT NULL DEFAULT 0,
    fraud            JSONB NOT NULL DEFAULT '[]'::jsonb,
    review_status    TEXT NOT NULL DEFAULT 'ok',     -- ok | review | approved | rejected
    review_note      TEXT,
    reviewed_by      TEXT,
    mainnet_amount   NUMERIC(36,18),
    leaf_index       INTEGER,
    proof            JSONB,
    PRIMARY KEY (snapshot_id, user_id)
);
CREATE INDEX IF NOT EXISTS migration_alloc_status_idx ON migration_allocations(snapshot_id, review_status);
CREATE TABLE IF NOT EXISTS migration_appeals (
    id          BIGSERIAL PRIMARY KEY,
    user_id     BIGINT NOT NULL,
    snapshot_id BIGINT,
    message     TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'open',        -- open | accepted | rejected
    response    TEXT,
    resolved_by TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS migration_appeals_one_open ON migration_appeals(user_id) WHERE status = 'open';

-- ── treasury ──
CREATE TABLE IF NOT EXISTS treasury_categories (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    target_pct NUMERIC(5,2) NOT NULL DEFAULT 0
);
INSERT INTO treasury_categories (id, name, target_pct) VALUES
  ('operating', 'Operating reserve', 30), ('marketing', 'Marketing & user acquisition', 20), ('liquidity', 'Liquidity reserve', 10),
  ('product', 'Product development', 20), ('rewards', 'Player reward funding', 10), ('tax', 'Tax & compliance reserve', 10)
ON CONFLICT DO NOTHING;

-- Income not captured automatically (sponsorships, ads, B2B, developer programme), allocations and expenses.
-- Allocations and expenses need approval by someone other than their creator; large ones need two approvers.
CREATE TABLE IF NOT EXISTS treasury_entries (
    id           BIGSERIAL PRIMARY KEY,
    kind         TEXT NOT NULL CHECK (kind IN ('income', 'allocation', 'expense')),
    source       TEXT,                    -- income: sponsorship | advertising | b2b | developer | other
    category     TEXT,                    -- allocation / expense: treasury_categories.id
    amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
    currency     TEXT NOT NULL DEFAULT 'usd',
    memo         TEXT NOT NULL,
    campaign_id  TEXT,
    onchain      BOOLEAN NOT NULL DEFAULT FALSE,
    safe_tx_url  TEXT,
    tx_hash      TEXT,
    status       TEXT NOT NULL DEFAULT 'pending',   -- pending | approved | rejected
    required_approvals INTEGER NOT NULL DEFAULT 1,
    approvals    TEXT[] NOT NULL DEFAULT '{}',
    created_by   TEXT NOT NULL,
    occurred_on  DATE NOT NULL DEFAULT CURRENT_DATE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    decided_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS treasury_entries_idx ON treasury_entries(kind, status, occurred_on);

ALTER TABLE admin_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE migration_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE migration_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE migration_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE migration_appeals ENABLE ROW LEVEL SECURITY;
ALTER TABLE treasury_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE treasury_entries ENABLE ROW LEVEL SECURITY;
