CREATE TABLE monitors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url text NOT NULL CHECK (length(url) > 0),
  interval_seconds integer NOT NULL CHECK (interval_seconds > 0),
  enabled boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'unknown' CHECK (status IN ('unknown', 'up', 'failing', 'down')),
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  last_check_id text,
  last_processed_check_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((last_check_id IS NULL) = (last_processed_check_at IS NULL))
);

CREATE INDEX monitors_user ON monitors (user_id);

CREATE TABLE incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  monitor_id uuid NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  opened_at timestamptz NOT NULL,
  resolved_at timestamptz CHECK (resolved_at >= opened_at)
);

CREATE INDEX incidents_monitor_history ON incidents (monitor_id, opened_at DESC);
CREATE UNIQUE INDEX incidents_one_open ON incidents (monitor_id) WHERE resolved_at IS NULL;
