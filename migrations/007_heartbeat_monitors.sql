ALTER TABLE monitors
  ALTER COLUMN url DROP NOT NULL,
  ADD COLUMN kind text NOT NULL DEFAULT 'http',
  ADD COLUMN heartbeat_token_hash text,
  ADD COLUMN heartbeat_grace_seconds integer,
  ADD COLUMN heartbeat_started_at timestamptz,
  ADD COLUMN last_heartbeat_at timestamptz;

ALTER TABLE monitors ADD CONSTRAINT monitors_kind_configuration CHECK (
  (kind = 'http' AND url IS NOT NULL AND heartbeat_token_hash IS NULL AND heartbeat_grace_seconds IS NULL AND heartbeat_started_at IS NULL AND last_heartbeat_at IS NULL)
  OR (kind = 'heartbeat' AND url IS NULL AND heartbeat_token_hash IS NOT NULL AND heartbeat_grace_seconds IS NOT NULL AND heartbeat_grace_seconds BETWEEN 0 AND 86400 AND heartbeat_started_at IS NOT NULL)
);
