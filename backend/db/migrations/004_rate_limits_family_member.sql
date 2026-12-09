-- 004: Rate-limit counters (OTP, staff PIN, family PIN) and the phone of the
-- shopper who joined a family cart, so only the two members can read or change it.
-- The app also creates these on cold start, so deploy order does not matter.

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  window_start TIMESTAMPTZ NOT NULL,
  hits INTEGER NOT NULL
);

ALTER TABLE family_sessions ADD COLUMN IF NOT EXISTS member_phone TEXT;
