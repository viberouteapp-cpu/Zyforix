-- Staff accounts show a public DEV badge on leaderboards and profiles, so players can see when the team is playing.
-- Set only by SQL or a future audited admin action; never from the client. Idempotent.
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff TEXT CHECK (staff IS NULL OR staff IN ('dev'));
