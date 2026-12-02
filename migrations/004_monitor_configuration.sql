ALTER TABLE monitors
  ADD COLUMN name text NOT NULL DEFAULT 'HTTP monitor',
  ADD COLUMN timeout_ms integer NOT NULL DEFAULT 10000,
  ADD COLUMN expected_status integer NOT NULL DEFAULT 200,
  ADD COLUMN revision integer NOT NULL DEFAULT 1,
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT statement_timestamp();

UPDATE monitors
SET timeout_ms = LEAST(timeout_ms, interval_seconds::bigint * 1000 - 1),
    updated_at = created_at;

ALTER TABLE monitors
  ADD CONSTRAINT monitors_name_length CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  ADD CONSTRAINT monitors_timeout CHECK (timeout_ms BETWEEN 1 AND 120000 AND timeout_ms < interval_seconds::bigint * 1000),
  ADD CONSTRAINT monitors_expected_status CHECK (expected_status BETWEEN 200 AND 599),
  ADD CONSTRAINT monitors_revision CHECK (revision > 0);

CREATE INDEX monitors_owner_order ON monitors (user_id, created_at DESC, id DESC);
