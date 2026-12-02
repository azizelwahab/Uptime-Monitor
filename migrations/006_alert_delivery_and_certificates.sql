ALTER TABLE alert_channels
  ADD COLUMN signing_secret text,
  ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0);

-- Earlier schema allowed webhook rows without a signing key. Disable those until reconfigured.
UPDATE alert_channels SET enabled = false WHERE kind = 'webhook' AND signing_secret IS NULL;

ALTER TABLE alert_channels ADD CONSTRAINT webhook_signing_key_required
  CHECK (kind <> 'webhook' OR NOT enabled OR signing_secret IS NOT NULL);

ALTER TABLE monitors
  ADD COLUMN certificate_expires_at timestamptz,
  ADD COLUMN certificate_host text,
  ADD COLUMN certificate_error text;
