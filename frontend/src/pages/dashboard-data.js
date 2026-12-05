const HOUR = 60 * 60 * 1000;

export const dashboardWindows = [
  { label: '24h', name: '24 hours', hours: 24 },
  { label: '7d', name: '7 days', hours: 168 },
  { label: '30d', name: '30 days', hours: 720 },
];

export function completedHour(now = Date.now()) {
  return Math.floor(now / HOUR) * HOUR;
}

export function coverageWindow(hours, end) {
  return {
    start: new Date(end - hours * HOUR).toISOString(),
    end: new Date(end).toISOString(),
  };
}

export function monitorHealth(monitor) {
  return monitor.enabled === false ? 'paused' : monitor.status;
}

export function summarizeMonitors(monitors) {
  const counts = { up: 0, failing: 0, down: 0, unknown: 0, paused: 0 };
  for (const monitor of monitors) {
    const state = monitorHealth(monitor);
    counts[Object.hasOwn(counts, state) ? state : 'unknown'] += 1;
  }
  return {
    ...counts,
    total: monitors.length,
    active: monitors.length - counts.paused,
  };
}

export function hourlySamples(hours, start, end) {
  const samples = new Map(hours.map((row) => [Date.parse(row.hour), row]));
  const series = [];
  for (let time = Date.parse(start); time < Date.parse(end); time += HOUR) {
    const source = samples.get(time);
    series.push({
      time,
      hour: new Date(time).toISOString(),
      completed: source?.completed ?? 0,
      averageResponseMs: source?.averageResponseMs ?? null,
      successPercentage: source?.successPercentage ?? null,
    });
  }
  return series;
}

export function certificateState(monitor) {
  if (monitor.certificateError) return 'Verification failed';
  if (monitor.certificateRemainingSeconds == null) return 'No observation';
  if (monitor.certificateRemainingSeconds <= 0) return 'Expired';
  if (monitor.certificateRemainingSeconds <= 7 * 24 * 60 * 60)
    return 'Expiring soon';
  return 'Valid';
}

export function heartbeatWindowSeconds(monitor) {
  return monitor.intervalSeconds + monitor.graceSeconds;
}
