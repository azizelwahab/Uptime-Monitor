function observeHeartbeat(monitor, scheduledAt) {
  const accepted = monitor.last_heartbeat_at;
  const started = monitor.heartbeat_started_at;
  if (scheduledAt < started || (accepted && scheduledAt <= accepted))
    return null;
  const last = accepted && accepted >= started ? accepted : null;
  const deadline =
    (last ?? started).getTime() +
    (monitor.interval_seconds + monitor.heartbeat_grace_seconds) * 1000;
  if (!last && scheduledAt < deadline) return null; // Await the first heartbeat within its initial grace window.
  const success = scheduledAt < deadline;
  const now = new Date();
  return {
    startedAt: now,
    checkedAt: now,
    durationMs: null,
    statusCode: null,
    success,
    failure: success ? null : 'heartbeat_missed',
  };
}
module.exports = { observeHeartbeat };
