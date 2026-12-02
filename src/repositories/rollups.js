const { transaction } = require('./transaction');

const hourMs = 60 * 60 * 1000;
const empty = {
  completed: 0,
  successes: 0,
  samples: 0,
  total: 0,
  min: null,
  max: null,
};

async function markRollup(pool, { monitorId, scheduledAt }) {
  // The conflict update waits behind a concurrent aggregator instead of losing a dirty notification.
  await pool.query(
    "INSERT INTO monitor_rollup_pending(monitor_id,hour_start) SELECT id,date_trunc('hour',$2::timestamptz,'UTC') FROM monitors WHERE id=$1 AND $2 > statement_timestamp() - interval '29 days' ON CONFLICT (monitor_id,hour_start) DO UPDATE SET hour_start=excluded.hour_start",
    [monitorId, scheduledAt],
  );
}

async function runRollups(pool, collection) {
  const { rows } = await pool.query(
    "SELECT monitor_id,hour_start FROM monitor_rollup_pending WHERE hour_start < date_trunc('hour',statement_timestamp(),'UTC') ORDER BY hour_start,monitor_id LIMIT 50",
  );
  for (const { monitor_id: id, hour_start: start } of rows) {
    await transaction(pool, async (db) => {
      const owner = await db.query(
        'SELECT id FROM monitors WHERE id=$1 FOR KEY SHARE',
        [id],
      );
      if (!owner.rowCount) return;
      const locked = await db.query(
        'SELECT 1 FROM monitor_rollup_pending WHERE monitor_id=$1 AND hour_start=$2 FOR UPDATE SKIP LOCKED',
        [id, start],
      );
      if (!locked.rowCount) return;
      const [summary = empty] = await collection
        .aggregate(
          [
            {
              $match: {
                monitorId: id,
                scheduledAt: {
                  $gte: start,
                  $lt: new Date(start.getTime() + hourMs),
                },
              },
            },
            {
              $group: {
                _id: null,
                completed: { $sum: 1 },
                successes: { $sum: { $cond: ['$success', 1, 0] } },
                samples: {
                  $sum: { $cond: [{ $isNumber: '$durationMs' }, 1, 0] },
                },
                total: { $sum: '$durationMs' },
                min: { $min: '$durationMs' },
                max: { $max: '$durationMs' },
              },
            },
          ],
          { maxTimeMS: 3000 },
        )
        .toArray();
      await db.query(
        'INSERT INTO monitor_hourly_rollups (monitor_id,hour_start,completed,successes,duration_samples,duration_sum_ms,duration_min_ms,duration_max_ms) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (monitor_id,hour_start) DO UPDATE SET completed=excluded.completed,successes=excluded.successes,duration_samples=excluded.duration_samples,duration_sum_ms=excluded.duration_sum_ms,duration_min_ms=excluded.duration_min_ms,duration_max_ms=excluded.duration_max_ms',
        [
          id,
          start,
          summary.completed,
          summary.successes,
          summary.samples,
          summary.total,
          summary.min,
          summary.max,
        ],
      );
      await db.query(
        'DELETE FROM monitor_rollup_pending WHERE monitor_id=$1 AND hour_start=$2',
        [id, start],
      );
    });
  }
}

async function readAnalytics(pool, userId, monitorId, start, end) {
  const args = [userId, monitorId, start, end];
  const { rows } = await pool.query(
    'SELECT r.* FROM monitor_hourly_rollups r JOIN monitors m ON m.id=r.monitor_id WHERE m.user_id=$1 AND m.id=$2 AND r.hour_start >= $3 AND r.hour_start < $4 ORDER BY r.hour_start',
    args,
  );
  const {
    rows: [incidents],
  } = await pool.query(
    'SELECT count(*)::int AS count, COALESCE(sum(EXTRACT(epoch FROM LEAST(COALESCE(i.resolved_at,$4),$4)-GREATEST(i.opened_at,$3))),0)::double precision AS downtime FROM incidents i JOIN monitors m ON m.id=i.monitor_id WHERE m.user_id=$1 AND m.id=$2 AND i.opened_at < $4 AND (i.resolved_at IS NULL OR i.resolved_at > $3)',
    args,
  );
  let completed = 0,
    successes = 0,
    samples = 0,
    duration = 0;
  const hours = rows.map((row) => {
    completed += row.completed;
    successes += row.successes;
    samples += row.duration_samples;
    duration += row.duration_sum_ms;
    return {
      hour: row.hour_start,
      completed: row.completed,
      successful: row.successes,
      failed: row.completed - row.successes,
      successPercentage: row.completed
        ? (100 * row.successes) / row.completed
        : null,
      averageResponseMs: row.duration_samples
        ? row.duration_sum_ms / row.duration_samples
        : null,
      minimumResponseMs: row.duration_min_ms,
      maximumResponseMs: row.duration_max_ms,
    };
  });
  const windowSeconds = (end - start) / 1000;
  const observedHours = rows.filter((row) => row.completed > 0).length;
  return {
    hours,
    summary: {
      completed,
      successful: successes,
      failed: completed - successes,
      successPercentage: completed ? (100 * successes) / completed : null,
      averageResponseMs: samples ? duration / samples : null,
      incidentCount: incidents.count,
      recordedDowntimeSeconds: incidents.downtime,
      incidentBasedAvailabilityPercentage:
        observedHours === windowSeconds / 3600
          ? Math.max(0, 100 * (1 - incidents.downtime / windowSeconds))
          : null,
      observedHours,
    },
  };
}

module.exports = { hourMs, markRollup, runRollups, readAnalytics };
