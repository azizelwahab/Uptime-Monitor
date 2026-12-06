const { transaction } = require('./transaction');
const { captureAlertIntents } = require('./alertCapture');

async function applyCheck(pool, check) {
  return transaction(pool, async (db) => {
    const {
      rows: [monitor],
    } = await db.query('SELECT * FROM monitors WHERE id = $1 FOR UPDATE', [
      check.monitorId,
    ]);
    if (
      !monitor?.enabled ||
      monitor.revision !== check.revision ||
      monitor.last_check_id === check.checkId ||
      monitor.last_processed_check_at >= check.scheduledAt
    )
      return null;

    const failures = check.success
      ? 0
      : Math.min(monitor.consecutive_failures + 1, 2147483647);
    const status = check.success
      ? 'up'
      : monitor.kind === 'heartbeat' || failures >= 3
        ? 'down'
        : 'failing';
    await db.query(
      'UPDATE monitors SET status = $2, consecutive_failures = $3, last_check_id = $4, last_processed_check_at = $5, certificate_expires_at = $6, certificate_host = $7, certificate_error = $8 WHERE id = $1',
      [
        monitor.id,
        status,
        failures,
        check.checkId,
        check.scheduledAt,
        check.certificate?.expiresAt,
        check.certificate?.host,
        check.certificateError,
      ],
    );
    let incident;
    let event;
    if (status === 'down' && monitor.status !== 'down') {
      ({
        rows: [incident],
      } = await db.query(
        'INSERT INTO incidents (monitor_id, opened_at, failure_reason) VALUES ($1, $2, $3) ON CONFLICT (monitor_id) WHERE resolved_at IS NULL DO NOTHING RETURNING *',
        [monitor.id, check.scheduledAt, check.failure],
      ));
      event = 'failure';
    } else if (status === 'up' && monitor.status === 'down') {
      ({
        rows: [incident],
      } = await db.query(
        'UPDATE incidents SET resolved_at = $2 WHERE monitor_id = $1 AND resolved_at IS NULL RETURNING *',
        [monitor.id, check.scheduledAt],
      ));
      event = 'recovery';
    }
    const transition = { monitor, incident, event };
    if (incident) await captureAlertIntents(db, transition);
    return transition;
  });
}

module.exports = { applyCheck };
