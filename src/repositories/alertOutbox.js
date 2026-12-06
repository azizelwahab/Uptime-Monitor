const { incidentAlertJobId } = require('../utils/checkId');

const MAX_ATTEMPTS = 4;
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuid(value) {
  if (typeof value !== 'string' || !uuidPattern.test(value)) {
    throw new TypeError('Expected a UUID');
  }
  return value.toLowerCase();
}

function boundedInteger(value, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new TypeError('Integer outside allowed bounds');
  }
  return value;
}

function safeTarget(value) {
  if (value == null) return null;
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new TypeError('Invalid alert target protocol');
  }
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  return url.href;
}

// A claim counts as one dispatch attempt, including a worker crash.
// Database time avoids relying on the worker's wall clock.
const retryFields = `status = CASE WHEN attempts >= ${MAX_ATTEMPTS}
    THEN 'failed' ELSE 'pending' END,
  next_attempt_at = statement_timestamp() +
    make_interval(secs => LEAST(300, 2 * power(2, GREATEST(attempts - 1, 0)))),
  claim_token = NULL, lease_expires_at = NULL`;

function createAlertOutboxRepository() {
  // Caller owns the transaction. Invoke alongside the incident transition.
  // Never accept caller-supplied notification metadata or signing credentials.
  async function insertIntent(db, input) {
    const incidentId = uuid(input.incidentId);
    const userId = uuid(input.userId);
    const channelId = input.channelId == null ? null : uuid(input.channelId);
    const channelRevision = input.channelRevision ?? null;
    const event = input.event;
    if (channelId === null) {
      if (channelRevision !== null) throw new TypeError('Unexpected revision');
    } else {
      boundedInteger(channelRevision, 1, 2147483647);
    }
    const intentId = incidentAlertJobId(incidentId, channelId ?? userId, event);
    const {
      rows: [source],
    } = await db.query(
      `SELECT i.id AS incident_id, i.opened_at, i.resolved_at,
              i.failure_reason, m.id AS monitor_id, m.name, m.url
       FROM incidents i JOIN monitors m ON m.id = i.monitor_id
       WHERE i.id = $1 AND m.user_id = $2
         AND ($5::text = 'failure' OR i.resolved_at IS NOT NULL)
         AND (($3::uuid IS NULL AND NOT EXISTS (
           SELECT 1 FROM alert_channels c WHERE c.user_id = m.user_id
         )) OR ($3::uuid IS NOT NULL AND EXISTS (
           SELECT 1 FROM alert_channels c WHERE c.id = $3
             AND c.user_id = m.user_id AND c.revision = $4 AND c.enabled
         )))`,
      [incidentId, userId, channelId, channelRevision, event],
    );
    if (!source) throw new Error('Alert intent source or recipient is invalid');
    const payload = {
      name: source.name,
      target: safeTarget(source.url),
      event,
      monitorId: source.monitor_id,
      incidentId: source.incident_id,
      openedAt: source.opened_at.toISOString(),
      resolvedAt:
        event === 'recovery' ? source.resolved_at.toISOString() : null,
      failure: source.failure_reason,
    };
    const {
      rows: [intent],
    } = await db.query(
      `INSERT INTO alert_outbox
       (intent_id, user_id, monitor_id, incident_id, channel_id, channel_revision, event, payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       ON CONFLICT (intent_id) DO NOTHING RETURNING *`,
      [
        intentId,
        userId,
        source.monitor_id,
        incidentId,
        channelId,
        channelRevision,
        event,
        JSON.stringify(payload),
      ],
    );
    return intent ?? null; // A duplicate is explicitly a no-op, not a new row.
  }

  async function claimIntents(db, { limit = 50, leaseSeconds = 30 } = {}) {
    boundedInteger(limit, 1, 100);
    boundedInteger(leaseSeconds, 1, 300);
    const { rows } = await db.query(
      `WITH due AS (
         SELECT o.intent_id FROM alert_outbox o
         WHERE o.status = 'pending' AND o.attempts < ${MAX_ATTEMPTS}
           AND o.next_attempt_at <= statement_timestamp()
           AND (o.event = 'failure' OR NOT EXISTS (
             SELECT 1 FROM alert_outbox f
             WHERE f.incident_id = o.incident_id
               AND f.channel_id IS NOT DISTINCT FROM o.channel_id
               AND f.event = 'failure' AND f.status IN ('pending', 'claimed')
           ))
         ORDER BY o.next_attempt_at, o.created_at, o.intent_id
         LIMIT $1 FOR UPDATE OF o SKIP LOCKED
       ) UPDATE alert_outbox o SET status = 'claimed', attempts = o.attempts + 1,
         claim_token = gen_random_uuid(),
         lease_expires_at = statement_timestamp() + make_interval(secs => $2::int)
       FROM due WHERE o.intent_id = due.intent_id RETURNING o.*`,
      [limit, leaseSeconds],
    );
    return rows;
  }

  async function reclaimStaleLeases(db, { limit = 100 } = {}) {
    boundedInteger(limit, 1, 100);
    const { rowCount } = await db.query(
      `WITH expired AS (
         SELECT intent_id FROM alert_outbox
         WHERE status = 'claimed' AND lease_expires_at <= statement_timestamp()
         ORDER BY lease_expires_at, intent_id LIMIT $1 FOR UPDATE SKIP LOCKED
       ) UPDATE alert_outbox o SET ${retryFields}
       FROM expired WHERE o.intent_id = expired.intent_id`,
      [limit],
    );
    return rowCount;
  }

  async function finishClaim(db, intentId, claimToken, fields) {
    const { rowCount } = await db.query(
      `UPDATE alert_outbox SET ${fields}
       WHERE intent_id = $1 AND claim_token = $2 AND status = 'claimed'
         AND lease_expires_at > statement_timestamp()`,
      [intentId, uuid(claimToken)],
    );
    return rowCount === 1;
  }

  const markDispatched = (db, id, token) =>
    finishClaim(
      db,
      id,
      token,
      "status = 'dispatched', dispatched_at = statement_timestamp(), claim_token = NULL, lease_expires_at = NULL",
    );
  const markFailed = (db, id, token) => finishClaim(db, id, token, retryFields);
  const abandonIntent = (db, id, token) =>
    finishClaim(
      db,
      id,
      token,
      "status = 'abandoned', claim_token = NULL, lease_expires_at = NULL",
    );

  return {
    insertIntent,
    claimIntents,
    reclaimStaleLeases,
    markDispatched,
    markFailed,
    abandonIntent,
  };
}

module.exports = { createAlertOutboxRepository };
