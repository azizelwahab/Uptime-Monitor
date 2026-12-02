CREATE TABLE monitor_hourly_rollups (
  monitor_id uuid NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  hour_start timestamptz NOT NULL,
  completed integer NOT NULL CHECK (completed >= 0),
  successes integer NOT NULL CHECK (successes BETWEEN 0 AND completed),
  duration_samples integer NOT NULL CHECK (duration_samples BETWEEN 0 AND completed),
  duration_sum_ms double precision NOT NULL,
  duration_min_ms double precision,
  duration_max_ms double precision,
  PRIMARY KEY (monitor_id, hour_start)
);

CREATE TABLE monitor_rollup_pending (
  monitor_id uuid NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  hour_start timestamptz NOT NULL,
  PRIMARY KEY (monitor_id, hour_start)
);

CREATE INDEX monitor_rollup_pending_hour ON monitor_rollup_pending (hour_start, monitor_id);
