-- An authorization lists at most 200 scopes, so more take rounds: each
-- round's state keeps the scopes left for the next.
ALTER TABLE "login_states" ADD COLUMN "rest" text;