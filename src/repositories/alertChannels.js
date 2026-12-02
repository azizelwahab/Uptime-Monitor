const { randomBytes } = require('node:crypto');
const { transaction } = require('./transaction');
const { HttpError } = require('../middleware/errors');

const fields = 'id, kind, destination, enabled, created_at AS "createdAt"';
const newSecret = () => randomBytes(32).toString('base64url');

function createAlertChannelRepository(pool, maxPerUser) {
  async function create(userId, input) {
    return transaction(pool, async (db) => {
      const owner = await db.query(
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
      } = await db.query(
        'SELECT count(*)::int AS count FROM alert_channels WHERE user_id = $1',
        [userId],
      );
      if (count >= maxPerUser)
        throw new HttpError(
          409,
          'CHANNEL_LIMIT',
          'Alert channel limit reached',
        );
      const signingSecret = input.kind === 'webhook' ? newSecret() : null;
      const {
        rows: [channel],
      } = await db.query(
        'INSERT INTO alert_channels (user_id, kind, destination, enabled, signing_secret) VALUES ($1, $2, $3, $4, $5) RETURNING ' +
          fields,
        [userId, input.kind, input.destination, input.enabled, signingSecret],
      );
      return signingSecret ? { ...channel, signingSecret } : channel;
    });
  }

  async function list(userId, limit, offset) {
    const { rows } = await pool.query(
      'SELECT ' +
        fields +
        ' FROM alert_channels WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3',
      [userId, limit + 1, offset],
    );
    return rows;
  }

  async function get(userId, id) {
    const {
      rows: [channel],
    } = await pool.query(
      'SELECT ' +
        fields +
        ' FROM alert_channels WHERE user_id = $1 AND id = $2',
      [userId, id],
    );
    return channel;
  }

  async function update(userId, id, patch) {
    return transaction(pool, async (db) => {
      const {
        rows: [current],
      } = await db.query(
        'SELECT kind, destination, enabled, signing_secret FROM alert_channels WHERE user_id=$1 AND id=$2 FOR UPDATE',
        [userId, id],
      );
      if (!current) return null;
      if (patch.rotateSecret && current.kind !== 'webhook')
        throw new HttpError(
          400,
          'INVALID_CHANNEL',
          'Only webhooks have signing keys',
        );
      const enabled = patch.enabled ?? current.enabled;
      const signingSecret =
        current.kind === 'webhook' &&
        (patch.rotateSecret || (enabled && !current.signing_secret))
          ? newSecret()
          : null;
      const destination = patch.destination ?? current.destination;
      const changed = Boolean(
        signingSecret ||
        destination !== current.destination ||
        enabled !== current.enabled,
      );
      const {
        rows: [channel],
      } = await db.query(
        'UPDATE alert_channels SET destination=$3, enabled=$4, signing_secret=COALESCE($5,signing_secret), revision=revision+$6 WHERE user_id=$1 AND id=$2 RETURNING ' +
          fields,
        [userId, id, destination, enabled, signingSecret, Number(changed)],
      );
      return signingSecret ? { ...channel, signingSecret } : channel;
    });
  }

  async function remove(userId, id) {
    const { rowCount } = await pool.query(
      'DELETE FROM alert_channels WHERE user_id=$1 AND id=$2',
      [userId, id],
    );
    return rowCount === 1;
  }

  return { create, list, get, update, remove };
}
module.exports = { createAlertChannelRepository };
