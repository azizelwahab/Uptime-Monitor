const { HttpError } = require('../middleware/errors');
const { transaction } = require('./transaction');

const fields =
  'id, kind, name, url, interval_seconds AS "intervalSeconds", timeout_ms AS "timeoutMs", expected_status AS "expectedStatus", heartbeat_grace_seconds AS "graceSeconds", last_heartbeat_at AS "lastHeartbeatAt", status, enabled, created_at AS "createdAt", updated_at AS "updatedAt", certificate_expires_at AS "certificateExpiresAt", certificate_host AS "certificateHost", certificate_error AS "certificateError", floor(extract(epoch FROM certificate_expires_at - statement_timestamp()))::double precision AS "certificateRemainingSeconds"';
const values = (monitor) => [
  monitor.name,
  monitor.url,
  monitor.intervalSeconds,
  monitor.timeoutMs,
  monitor.expectedStatus,
];

function validateTiming(monitor) {
  if (monitor.timeoutMs >= monitor.intervalSeconds * 1000) {
    throw new HttpError(
      400,
      'INVALID_MONITOR_TIMING',
      'Timeout must be shorter than the check interval',
    );
  }
}

function createMonitorRepository(pool, maxPerUser) {
  async function create(userId, monitor) {
    validateTiming(monitor);
    return transaction(pool, async (client) => {
      // Lock the owner before counting so concurrent registrations share the same budget.
      const owner = await client.query(
        'SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE',
        [userId],
      );
      if (!owner.rowCount)
        throw new HttpError(
          401,
          'INVALID_ACCESS_TOKEN',
          'Invalid access token',
        );
      const {
        rows: [{ count }],
      } = await client.query(
        'SELECT count(*)::int AS count FROM monitors WHERE user_id = $1',
        [userId],
      );
      if (count >= maxPerUser)
        throw new HttpError(409, 'MONITOR_LIMIT', 'Monitor limit reached');
      const {
        rows: [result],
      } = await client.query(
        'INSERT INTO monitors (user_id, name, url, interval_seconds, timeout_ms, expected_status) VALUES ($1, $2, $3, $4, $5, $6) RETURNING ' +
          fields,
        [userId, ...values(monitor)],
      );
      return result;
    });
  }

  async function list(userId, { limit, offset }) {
    const { rows } = await pool.query(
      'SELECT ' +
        fields +
        ' FROM monitors WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3',
      [userId, limit + 1, offset],
    );
    return {
      monitors: rows.slice(0, limit),
      nextOffset:
        rows.length > limit && offset + limit <= 10000 ? offset + limit : null,
    };
  }

  async function get(userId, id) {
    const {
      rows: [result],
    } = await pool.query(
      'SELECT ' + fields + ' FROM monitors WHERE user_id = $1 AND id = $2',
      [userId, id],
    );
    return result;
  }

  async function update(userId, id, patch) {
    return transaction(pool, async (client) => {
      const {
        rows: [current],
      } = await client.query(
        'SELECT ' +
          fields +
          ' FROM monitors WHERE user_id = $1 AND id = $2 FOR UPDATE',
        [userId, id],
      );
      if (!current) return null;
      if (current.kind !== 'http')
        throw new HttpError(
          400,
          'INVALID_MONITOR_TYPE',
          'Use the heartbeat configuration endpoint',
        );
      const updated = { ...current, ...patch };
      validateTiming(updated);
      const revisionChanged = [
        'url',
        'intervalSeconds',
        'timeoutMs',
        'expectedStatus',
      ].some((key) => updated[key] !== current[key]);
      const {
        rows: [result],
      } = await client.query(
        'UPDATE monitors SET name = $3, url = $4, interval_seconds = $5, timeout_ms = $6, expected_status = $7, revision = revision + $8, updated_at = statement_timestamp(), certificate_expires_at = CASE WHEN url = $4 THEN certificate_expires_at END, certificate_host = CASE WHEN url = $4 THEN certificate_host END, certificate_error = CASE WHEN url = $4 THEN certificate_error END WHERE user_id = $1 AND id = $2 RETURNING ' +
          fields,
        [userId, id, ...values(updated), Number(revisionChanged)],
      );
      return result;
    });
  }

  async function remove(userId, id) {
    const { rowCount } = await pool.query(
      'DELETE FROM monitors WHERE user_id = $1 AND id = $2',
      [userId, id],
    );
    return rowCount === 1;
  }

  async function setEnabled(userId, id, enabled) {
    const {
      rows: [result],
    } = await pool.query(
      "UPDATE monitors SET enabled = $3, revision = revision + (enabled <> $3)::int, updated_at = CASE WHEN enabled <> $3 THEN statement_timestamp() ELSE updated_at END, heartbeat_started_at = CASE WHEN kind='heartbeat' AND NOT enabled AND $3 THEN statement_timestamp() ELSE heartbeat_started_at END WHERE user_id = $1 AND id = $2 RETURNING " +
        fields,
      [userId, id, enabled],
    );
    return result;
  }

  async function incidents(userId, id, { offset, limit }) {
    const { rows } = await pool.query(
      'SELECT i.id, i.opened_at AS "openedAt", i.resolved_at AS "resolvedAt", i.failure_reason AS "failure" FROM incidents i JOIN monitors m ON m.id = i.monitor_id WHERE m.id = $1 AND m.user_id = $2 ORDER BY i.opened_at DESC, i.id DESC LIMIT $3 OFFSET $4',
      [id, userId, limit + 1, offset],
    );
    return rows;
  }

  return { create, list, get, update, remove, incidents, setEnabled };
}

module.exports = { createMonitorRepository };
