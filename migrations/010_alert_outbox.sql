-- Durable dispatch intents; dispatched means queued, not delivered.
-- Composite references prevent an intent from being assigned to another tenant.
ALTER TABLE monitors ADD CONSTRAINT monitors_outbox_owner_key UNIQUE (id, user_id);
ALTER TABLE incidents ADD CONSTRAINT incidents_outbox_monitor_key UNIQUE (id, monitor_id);

CREATE TABLE alert_outbox (
  intent_id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  monitor_id uuid NOT NULL,
  incident_id uuid NOT NULL,
  -- Historical recipient identity: intentionally no FK to alert_channels.
  -- Deletion must not erase this identity or prevent deleting a channel.
  channel_id uuid,
  channel_revision integer,
  event text NOT NULL CHECK (event IN ('failure', 'recovery')),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'claimed', 'dispatched', 'failed', 'abandoned')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 4),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claim_token uuid,
  lease_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz,
  FOREIGN KEY (monitor_id, user_id) REFERENCES monitors(id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (incident_id, monitor_id) REFERENCES incidents(id, monitor_id) ON DELETE CASCADE,
  CHECK ((channel_id IS NULL AND channel_revision IS NULL) OR
         (channel_id IS NOT NULL AND channel_revision IS NOT NULL AND channel_revision > 0)),
  CHECK ((status = 'claimed' AND claim_token IS NOT NULL AND lease_expires_at IS NOT NULL) OR
         (status <> 'claimed' AND claim_token IS NULL AND lease_expires_at IS NULL)),
  CHECK ((status = 'dispatched') = (dispatched_at IS NOT NULL))
);

CREATE UNIQUE INDEX alert_outbox_recipient_event
  ON alert_outbox (incident_id, channel_id, event) NULLS NOT DISTINCT;
CREATE INDEX alert_outbox_due ON alert_outbox (next_attempt_at, created_at, intent_id)
  WHERE status = 'pending';
CREATE INDEX alert_outbox_expired ON alert_outbox (lease_expires_at, intent_id)
  WHERE status = 'claimed';
