const { createHash, randomBytes } = require('node:crypto');
const { scheduledCheckId } = require('../utils/checkId');
const { HttpError } = require('../middleware/errors');
const { transaction } = require('./transaction');
const { captureAlertIntents } = require('./alertCapture');

const hash = (token) => createHash('sha256').update(token).digest('hex');
const credential = () => randomBytes(32).toString('base64url');
const fields =
  'id, kind, name, interval_seconds AS "intervalSeconds", heartbeat_grace_seconds AS "graceSeconds", last_heartbeat_at AS "lastHeartbeatAt", enabled, status, created_at AS "createdAt", updated_at AS "updatedAt"';

function createHeartbeatRepository(pool, maxPerUser) {
  async function create(userId, data) {
    const token = credential();
    return transaction(pool, async (db) => {
      const owner = await db.query(
        'SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE',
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
      } = await db.query(
        'SELECT count(*)::int AS count FROM monitors WHERE user_id=$1',
        [userId],
      );
      if (count >= maxPerUser)
        throw new HttpError(409, 'MONITOR_LIMIT', 'Monitor limit reached');
      const {
        rows: [monitor],
      } = await db.query(
        "INSERT INTO monitors (user_id,kind,name,interval_seconds,timeout_ms,heartbeat_token_hash,heartbeat_grace_seconds,heartbeat_started_at) VALUES ($1,'heartbeat',$2,$3,1,$4,$5,statement_timestamp()) RETURNING " +
          fields,
        [
          userId,
          data.name,
          data.intervalSeconds,
          hash(token),
          data.graceSeconds,
        ],
      );
      return { monitor, heartbeatToken: token };
    });
  }

  async function update(userId, id, data) {
    const {
      rows: [monitor],
    } = await pool.query(
      "UPDATE monitors SET name=COALESCE($3,name), interval_seconds=COALESCE($4,interval_seconds), heartbeat_grace_seconds=COALESCE($5,heartbeat_grace_seconds), revision=revision+(COALESCE($4,interval_seconds)<>interval_seconds OR COALESCE($5,heartbeat_grace_seconds)<>heartbeat_grace_seconds)::int, heartbeat_started_at=CASE WHEN COALESCE($4,interval_seconds)<>interval_seconds OR COALESCE($5,heartbeat_grace_seconds)<>heartbeat_grace_seconds THEN statement_timestamp() ELSE heartbeat_started_at END, updated_at=statement_timestamp() WHERE user_id=$1 AND id=$2 AND kind='heartbeat' RETURNING " +
        fields,
      [userId, id, data.name, data.intervalSeconds, data.graceSeconds],
    );
    return monitor;
  }

  async function rotate(userId, id) {
    const token = credential();
    const result = await pool.query(
      "UPDATE monitors SET heartbeat_token_hash=$3,updated_at=statement_timestamp() WHERE user_id=$1 AND id=$2 AND kind='heartbeat'",
      [userId, id, hash(token)],
    );
    return result.rowCount ? token : null;
  }

  async function receive(id, token) {
    return transaction(pool, async (db) => {
      const {
        rows: [monitor],
      } = await db.query(
        "SELECT * FROM monitors WHERE id=$1 AND kind='heartbeat' AND heartbeat_token_hash=$2 FOR UPDATE",
        [id, hash(token)],
      );
      if (!monitor) return null;
      if (!monitor.enabled) return {};
      const {
        rows: [{ now }],
      } = await db.query('SELECT clock_timestamp() AS now');
      if (
        monitor.last_heartbeat_at &&
        now - monitor.last_heartbeat_at < 1000 &&
        monitor.last_heartbeat_at >= monitor.heartbeat_started_at
      )
        return {};
      await db.query(
        "UPDATE monitors SET last_heartbeat_at=$2,last_processed_check_at=$2,last_check_id=$3,status='up',consecutive_failures=0 WHERE id=$1",
        [id, now, scheduledCheckId(id, 'heartbeat-' + now.toISOString())],
      );
      if (monitor.status !== 'down') return {};
      const {
        rows: [incident],
      } = await db.query(
        'UPDATE incidents SET resolved_at=$2 WHERE monitor_id=$1 AND resolved_at IS NULL RETURNING *',
        [id, now],
      );
      const transition = { monitor, incident, event: 'recovery' };
      if (incident) await captureAlertIntents(db, transition);
      return transition;
    });
  }

  return { create, update, rotate, receive };
}
module.exports = { createHeartbeatRepository };
