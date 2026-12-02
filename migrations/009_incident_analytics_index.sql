CREATE INDEX incidents_closed_analytics
  ON incidents (monitor_id, resolved_at)
  WHERE resolved_at IS NOT NULL;
