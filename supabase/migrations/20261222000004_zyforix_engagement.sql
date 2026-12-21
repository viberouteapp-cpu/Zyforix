-- Daily Arcade: configurable quests, daily trivia, personal goals, community goals, budgeted reward pools.
-- Written only by the API (service connection). RLS on, no policies. Idempotent.

-- Budgeted $FORGE pools. Every testnet $FORGE paid by quests, trivia championships, community goals
-- or sponsored campaigns comes out of one of these, and spending can never exceed the budget.
CREATE TABLE IF NOT EXISTS reward_pools (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    kind         TEXT NOT NULL,                          -- trivia | quest | community | sponsor | referral
    budget       NUMERIC(36,18) NOT NULL DEFAULT 0,
    spent        NUMERIC(36,18) NOT NULL DEFAULT 0,
    per_user_cap NUMERIC(36,18) NOT NULL DEFAULT 0,      -- 0 = no per-user cap
    campaign_id  TEXT,
    active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT reward_pools_within_budget CHECK (spent >= 0 AND spent <= budget)
);
CREATE TABLE IF NOT EXISTS pool_payouts (
    id         BIGSERIAL PRIMARY KEY,
    pool_id    TEXT NOT NULL,
    user_id    BIGINT NOT NULL,
    amount     NUMERIC(36,18) NOT NULL,
    reason     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (pool_id, user_id, reason)
);
CREATE INDEX IF NOT EXISTS pool_payouts_user_idx ON pool_payouts(user_id, pool_id);

-- Admin-configurable quests (replaces the hard-coded mission list; same ids, so past claims still count).
CREATE TABLE IF NOT EXISTS quests (
    id          TEXT PRIMARY KEY,
    period      TEXT NOT NULL CHECK (period IN ('daily', 'weekly')),
    title       TEXT NOT NULL,
    descr       TEXT NOT NULL,
    metric      TEXT NOT NULL,
    goal        INTEGER NOT NULL CHECK (goal > 0),
    coins       INTEGER NOT NULL DEFAULT 0 CHECK (coins >= 0),
    xp          INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0),
    forge       NUMERIC(36,18) NOT NULL DEFAULT 0 CHECK (forge >= 0),
    pool_id     TEXT,
    cosmetic    TEXT,
    badge       TEXT,
    sort        INTEGER NOT NULL DEFAULT 100,
    active      BOOLEAN NOT NULL DEFAULT TRUE,
    starts_on   DATE,
    ends_on     DATE,
    campaign_id TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE mission_claims ADD COLUMN IF NOT EXISTS forge NUMERIC(36,18) NOT NULL DEFAULT 0;

-- Daily trivia
CREATE TABLE IF NOT EXISTS trivia_questions (
    id          SERIAL PRIMARY KEY,
    category    TEXT NOT NULL,
    difficulty  SMALLINT NOT NULL CHECK (difficulty BETWEEN 1 AND 3),
    question    TEXT NOT NULL UNIQUE,
    choices     JSONB NOT NULL,                  -- exactly 4 strings
    answer      SMALLINT NOT NULL CHECK (answer BETWEEN 0 AND 3),
    active      BOOLEAN NOT NULL DEFAULT TRUE,
    last_used   DATE,
    campaign_id TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS trivia_days (
    day          DATE PRIMARY KEY,
    question_ids INTEGER[] NOT NULL,
    campaign_id  TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- One attempt per player per day (primary key). Answers are stored as original choice indexes, -1 = timed out.
CREATE TABLE IF NOT EXISTS trivia_attempts (
    user_id     BIGINT NOT NULL,
    day         DATE NOT NULL,
    idx         SMALLINT NOT NULL DEFAULT 0,
    served_at   TIMESTAMPTZ,
    answers     SMALLINT[] NOT NULL DEFAULT '{}',
    correct     SMALLINT NOT NULL DEFAULT 0,
    score       INTEGER NOT NULL DEFAULT 0,
    streak      SMALLINT NOT NULL DEFAULT 0,
    best_streak SMALLINT NOT NULL DEFAULT 0,
    coins       NUMERIC(24,4) NOT NULL DEFAULT 0,
    xp          INTEGER NOT NULL DEFAULT 0,
    started_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    PRIMARY KEY (user_id, day)
);
CREATE INDEX IF NOT EXISTS trivia_attempts_day_idx ON trivia_attempts(day, score DESC);
CREATE TABLE IF NOT EXISTS trivia_weekly_paid (
    week    DATE NOT NULL,
    user_id BIGINT NOT NULL,
    rank    INTEGER NOT NULL,
    score   INTEGER NOT NULL,
    amount  NUMERIC(36,18) NOT NULL DEFAULT 0,
    paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (week, user_id)
);

-- Personal goals the player sets for the week (XP only, max 3 a week).
CREATE TABLE IF NOT EXISTS personal_goals (
    id           BIGSERIAL PRIMARY KEY,
    user_id      BIGINT NOT NULL,
    template     TEXT NOT NULL,
    target       INTEGER NOT NULL CHECK (target > 0),
    week         DATE NOT NULL,
    xp           INTEGER NOT NULL DEFAULT 0,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ,
    UNIQUE (user_id, template, week)
);

-- Community goals with a budgeted reward pool.
CREATE TABLE IF NOT EXISTS community_goals (
    id               TEXT PRIMARY KEY,
    title            TEXT NOT NULL,
    descr            TEXT NOT NULL,
    metric           TEXT NOT NULL,
    target           BIGINT NOT NULL CHECK (target > 0),
    starts_at        TIMESTAMPTZ NOT NULL,
    ends_at          TIMESTAMPTZ NOT NULL,
    pool_id          TEXT,
    forge_total      NUMERIC(36,18) NOT NULL DEFAULT 0,
    per_user_cap     NUMERIC(36,18) NOT NULL DEFAULT 0,
    coins            INTEGER NOT NULL DEFAULT 0,
    xp               INTEGER NOT NULL DEFAULT 0,
    min_contribution INTEGER NOT NULL DEFAULT 1,
    daily_cap        INTEGER NOT NULL DEFAULT 50,
    campaign_id      TEXT,
    status           TEXT NOT NULL DEFAULT 'active',       -- active | succeeded | failed | cancelled
    result           JSONB,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (ends_at > starts_at)
);
CREATE TABLE IF NOT EXISTS community_rewards (
    goal_id      TEXT NOT NULL,
    user_id      BIGINT NOT NULL,
    contribution INTEGER NOT NULL,
    coins        INTEGER NOT NULL DEFAULT 0,
    xp           INTEGER NOT NULL DEFAULT 0,
    forge        NUMERIC(36,18) NOT NULL DEFAULT 0,
    paid_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (goal_id, user_id)
);

-- Accounts can be held back from pooled rewards (bots, duplicates) without deleting anything.
ALTER TABLE users ADD COLUMN IF NOT EXISTS risk_flag TEXT;

CREATE INDEX IF NOT EXISTS game_stats_time_idx ON game_stats(played_at);
CREATE INDEX IF NOT EXISTS runs_finished_idx ON runs(finished_at) WHERE status = 'verified';

ALTER TABLE reward_pools ENABLE ROW LEVEL SECURITY;
ALTER TABLE pool_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE quests ENABLE ROW LEVEL SECURITY;
ALTER TABLE trivia_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE trivia_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE trivia_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE trivia_weekly_paid ENABLE ROW LEVEL SECURITY;
ALTER TABLE personal_goals ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_goals ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_rewards ENABLE ROW LEVEL SECURITY;
