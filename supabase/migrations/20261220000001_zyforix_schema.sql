-- Zyforix schema. Idempotent: safe to run on every boot, on a fresh DB or on the
-- old Season 1 DB (the money-type change is done by `python -m app.migrate season2`).

CREATE TABLE IF NOT EXISTS users (
    user_id              BIGINT PRIMARY KEY,          -- >0 Telegram id, <0 web wallet account
    username             TEXT,
    wallet_address       TEXT,                        -- lower-case, set only after a signed proof
    balance              NUMERIC(36,18) NOT NULL DEFAULT 0,
    total_mined          NUMERIC(36,18) NOT NULL DEFAULT 0,
    xp                   INTEGER NOT NULL DEFAULT 0,
    level                INTEGER NOT NULL DEFAULT 1,
    energy               DOUBLE PRECISION DEFAULT 100,
    last_energy_update   TIMESTAMP DEFAULT NOW(),
    mining_session_start TIMESTAMP,
    session_active       BOOLEAN DEFAULT FALSE,
    referral_code        TEXT UNIQUE,
    referred_by          BIGINT,
    last_claim           TIMESTAMP,
    streak               INTEGER DEFAULT 0,
    weapons_owned        INTEGER DEFAULT 1,
    created_at           TIMESTAMP DEFAULT NOW()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS weapons_owned INTEGER DEFAULT 1;
ALTER TABLE users ADD COLUMN IF NOT EXISTS season INTEGER NOT NULL DEFAULT 2;

CREATE TABLE IF NOT EXISTS user_upgrades (
    user_id BIGINT PRIMARY KEY REFERENCES users(user_id) ON DELETE CASCADE,
    pickaxe INTEGER DEFAULT 0,
    drill   INTEGER DEFAULT 0,
    laser   INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS user_shop (
    user_id BIGINT PRIMARY KEY REFERENCES users(user_id) ON DELETE CASCADE,
    autominer INTEGER DEFAULT 0,
    shield INTEGER DEFAULT 0,
    xp_boost_until TIMESTAMP,
    multiplier_actions_left INTEGER DEFAULT 0,
    extralife INTEGER DEFAULT 0,
    timewarp INTEGER DEFAULT 0,
    earn_pass_until TIMESTAMP,
    snakeslow INTEGER DEFAULT 0,
    paddleboost INTEGER DEFAULT 0,
    padwide INTEGER DEFAULT 0,
    mempeek INTEGER DEFAULT 0,
    mathhint INTEGER DEFAULT 0,
    simonslow INTEGER DEFAULT 0,
    loadeddice INTEGER DEFAULT 0
);
ALTER TABLE user_shop ADD COLUMN IF NOT EXISTS airdrop_boost_until TIMESTAMP;

CREATE TABLE IF NOT EXISTS airdrop_cooldowns (
    user_id BIGINT,
    airdrop_type TEXT,
    last_claim TIMESTAMP,
    PRIMARY KEY (user_id, airdrop_type)
);

-- Game scores only (balance changes live in `ledger`).
CREATE TABLE IF NOT EXISTS game_stats (
    user_id BIGINT,
    game TEXT,
    score INTEGER,
    earned DOUBLE PRECISION,
    played_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS referrals (
    referrer_id BIGINT,
    referred_id BIGINT PRIMARY KEY,
    reward_earned NUMERIC(36,18) DEFAULT 0
);

CREATE TABLE IF NOT EXISTS game_weekly (
    user_id BIGINT,
    game TEXT,
    week_start DATE,
    high_score INTEGER DEFAULT 0,
    PRIMARY KEY (user_id, game, week_start)
);

CREATE TABLE IF NOT EXISTS game_weekly_rewards_paid (
    week_start DATE,
    game TEXT,
    paid_at TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY (week_start, game)
);

-- Kept for history; new withdrawals go in `claims`.
CREATE TABLE IF NOT EXISTS reward_claims (
    id SERIAL PRIMARY KEY,
    user_id BIGINT,
    amount NUMERIC,
    tx_hash TEXT,
    claimed_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ── new in v2 ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS ledger (
    id         BIGSERIAL PRIMARY KEY,
    user_id    BIGINT NOT NULL,
    delta      NUMERIC(36,18) NOT NULL,
    reason     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ledger_user_idx ON ledger(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS earn_daily (
    user_id BIGINT NOT NULL,
    day     DATE NOT NULL,
    earned  NUMERIC(36,18) NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day)
);

CREATE TABLE IF NOT EXISTS auth_nonces (
    address    TEXT PRIMARY KEY,
    nonce      TEXT NOT NULL,
    message    TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
);

-- One row per signed withdrawal voucher. `id` is the on-chain claimId.
CREATE TABLE IF NOT EXISTS claims (
    id          BIGSERIAL PRIMARY KEY,
    user_id     BIGINT NOT NULL,
    wallet      TEXT NOT NULL,
    amount      NUMERIC(36,18) NOT NULL,
    amount_wei  NUMERIC(78,0) NOT NULL,
    deadline    BIGINT NOT NULL,
    signature   TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending',   -- pending|submitted|paid|refunded
    tx_hash     TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS claims_user_idx ON claims(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS claims_open_idx ON claims(status) WHERE status IN ('pending','submitted');

CREATE TABLE IF NOT EXISTS stripe_events (
    id           TEXT PRIMARY KEY,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS schema_flags (
    name  TEXT PRIMARY KEY,
    value TEXT,
    set_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── v3: Coins, Arena (verified runs, daily challenge, leagues, duels), cosmetics, Stars ──
ALTER TABLE users ADD COLUMN IF NOT EXISTS coins NUMERIC(24,4) NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS league_tier SMALLINT NOT NULL DEFAULT 0;   -- 0 Bronze … 4 Diamond
ALTER TABLE users ADD COLUMN IF NOT EXISTS pass_until TIMESTAMP;
ALTER TABLE users ADD COLUMN IF NOT EXISTS equipped JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE ledger ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'forge';
ALTER TABLE earn_daily ADD COLUMN IF NOT EXISTS coins NUMERIC(24,4) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS user_activity (
    user_id BIGINT NOT NULL,
    day     DATE NOT NULL,
    PRIMARY KEY (user_id, day)
);

CREATE TABLE IF NOT EXISTS user_items (
    user_id     BIGINT NOT NULL,
    sku         TEXT NOT NULL,
    source      TEXT,
    acquired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, sku)
);

-- Every Arena play. Inputs are stored so any run can be re-verified or watched.
CREATE TABLE IF NOT EXISTS runs (
    id          TEXT PRIMARY KEY,
    user_id     BIGINT NOT NULL,
    game        TEXT NOT NULL,
    mode        TEXT NOT NULL,                 -- daily | duel | practice
    seed        BIGINT NOT NULL,
    day         DATE NOT NULL,
    duel_id     TEXT,
    status      TEXT NOT NULL DEFAULT 'started',   -- started | verified | rejected
    score       INTEGER,
    ticks       INTEGER,
    inputs      JSONB,
    reason      TEXT,
    coins       NUMERIC(24,4) NOT NULL DEFAULT 0,
    started_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS runs_user_day_idx ON runs(user_id, day, game, mode);
CREATE INDEX IF NOT EXISTS runs_day_status_idx ON runs(day, status);

CREATE TABLE IF NOT EXISTS daily_best (
    day     DATE NOT NULL,
    game    TEXT NOT NULL,
    user_id BIGINT NOT NULL,
    score   INTEGER NOT NULL,
    run_id  TEXT NOT NULL,
    at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (day, game, user_id)
);
CREATE INDEX IF NOT EXISTS daily_best_rank_idx ON daily_best(day, game, score DESC, at);

CREATE TABLE IF NOT EXISTS daily_paid (
    day  DATE NOT NULL,
    game TEXT NOT NULL,
    paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (day, game)
);

CREATE TABLE IF NOT EXISTS league_groups (
    id         BIGSERIAL PRIMARY KEY,
    week_start DATE NOT NULL,
    tier       SMALLINT NOT NULL
);
CREATE INDEX IF NOT EXISTS league_groups_week_idx ON league_groups(week_start, tier);

CREATE TABLE IF NOT EXISTS league_members (
    week_start DATE NOT NULL,
    user_id    BIGINT NOT NULL,
    group_id   BIGINT NOT NULL,
    tier       SMALLINT NOT NULL,
    points     INTEGER NOT NULL DEFAULT 0,
    joined_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (week_start, user_id)
);
CREATE INDEX IF NOT EXISTS league_members_group_idx ON league_members(group_id, points DESC);

-- League points: each day, each game's best daily-challenge score counts once.
CREATE TABLE IF NOT EXISTS league_day_points (
    user_id BIGINT NOT NULL,
    day     DATE NOT NULL,
    game    TEXT NOT NULL,
    points  INTEGER NOT NULL,
    PRIMARY KEY (user_id, day, game)
);

CREATE TABLE IF NOT EXISTS league_paid (
    week_start DATE PRIMARY KEY,
    scale      NUMERIC NOT NULL,
    paid_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS duels (
    id            TEXT PRIMARY KEY,
    game          TEXT NOT NULL,
    seed          BIGINT NOT NULL,
    creator_id    BIGINT NOT NULL,
    opponent_id   BIGINT,
    creator_score INTEGER,
    opponent_score INTEGER,
    winner_id     BIGINT,
    status        TEXT NOT NULL DEFAULT 'open',   -- open | done | expired
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at    TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS duels_creator_idx ON duels(creator_id, created_at DESC);
CREATE INDEX IF NOT EXISTS duels_opponent_idx ON duels(opponent_id, created_at DESC);

CREATE TABLE IF NOT EXISTS star_payments (
    charge_id  TEXT PRIMARY KEY,
    user_id    BIGINT NOT NULL,
    sku        TEXT NOT NULL,
    stars      INTEGER NOT NULL,
    refunded   BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── Supabase / Edge Functions additions ──────────────────────────────
-- TIMESTAMP (no tz) columns hold UTC wall-clock time; make NOW() defaults agree.
DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET timezone TO %L', current_database(), 'UTC'); END $$;
CREATE UNIQUE INDEX IF NOT EXISTS users_wallet_unique ON users (wallet_address) WHERE wallet_address IS NOT NULL;
-- per-minute Coin burst cap lives in the DB (edge isolates don't share memory)
ALTER TABLE earn_daily ADD COLUMN IF NOT EXISTS minute_start TIMESTAMPTZ;
ALTER TABLE earn_daily ADD COLUMN IF NOT EXISTS minute_coins NUMERIC(24,4) NOT NULL DEFAULT 0;
-- small per-user state for multi-message bot games (Number Hunt, Scramble)
CREATE TABLE IF NOT EXISTS bot_state (
    user_id BIGINT NOT NULL,
    key     TEXT NOT NULL,
    value   JSONB,
    PRIMARY KEY (user_id, key)
);
-- simple fixed-window rate limits shared by all isolates
CREATE TABLE IF NOT EXISTS rate_limits (
    key          TEXT PRIMARY KEY,
    window_start TIMESTAMPTZ NOT NULL,
    hits         INTEGER NOT NULL
);
INSERT INTO schema_flags (name, value) VALUES ('season2', 'fresh') ON CONFLICT DO NOTHING;
-- claimIds must never repeat on-chain, even if this DB is ever recreated
SELECT setval('claims_id_seq', (extract(epoch from clock_timestamp()) * 1000)::bigint, false)
WHERE NOT (SELECT is_called FROM claims_id_seq);
-- The API talks to Postgres directly with the service connection; keep these tables out of the
-- auto-generated public REST API.
DO $$ DECLARE t record; BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END $$;
