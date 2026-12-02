const profile = 'id, email, created_at AS "createdAt"';

function createAuthRepository(pool) {
  async function createUser(email, passwordHash) {
    const {
      rows: [user],
    } = await pool.query(
      'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING ' +
        profile,
      [email, passwordHash],
    );
    return user;
  }

  async function findCredentials(email) {
    const {
      rows: [user],
    } = await pool.query(
      'SELECT id, password_hash FROM users WHERE lower(email) = $1',
      [email],
    );
    return user;
  }

  async function findProfile(userId) {
    const {
      rows: [user],
    } = await pool.query('SELECT ' + profile + ' FROM users WHERE id = $1', [
      userId,
    ]);
    return user;
  }

  async function insertRefresh(
    { userId, familyId, hash, expiresIn },
    db = pool,
  ) {
    await db.query(
      "INSERT INTO refresh_tokens (user_id, family_id, token_hash, created_at, expires_at) VALUES ($1, $2, $3, statement_timestamp(), statement_timestamp() + $4::integer * interval '1 second')",
      [userId, familyId, hash, expiresIn],
    );
  }

  async function changeRefresh(hash, operation) {
    const client = await pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      // Every rotation or logout for this user takes the same lock first.
      const { rowCount } = await client.query(
        'SELECT u.id FROM users u JOIN refresh_tokens t ON t.user_id = u.id WHERE t.token_hash = $1 FOR NO KEY UPDATE OF u',
        [hash],
      );
      let result = null;
      if (rowCount) {
        // A separate statement sees revocations committed while the lock was held elsewhere.
        const {
          rows: [token],
        } = await client.query(
          'SELECT id, user_id, family_id, revoked_at, expires_at <= statement_timestamp() AS expired FROM refresh_tokens WHERE token_hash = $1',
          [hash],
        );
        if (token) result = await operation(client, token);
      }
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  async function revokeRefresh(client, id) {
    await client.query(
      'UPDATE refresh_tokens SET revoked_at = statement_timestamp() WHERE id = $1',
      [id],
    );
  }

  async function revokeFamily(client, { user_id, family_id }) {
    // Time is evaluated after locking, including when a waiter started before a successor was inserted.
    await client.query(
      'UPDATE refresh_tokens SET revoked_at = statement_timestamp() WHERE user_id = $1 AND family_id = $2 AND revoked_at IS NULL',
      [user_id, family_id],
    );
  }

  return {
    createUser,
    findCredentials,
    findProfile,
    insertRefresh,
    changeRefresh,
    revokeRefresh,
    revokeFamily,
  };
}
module.exports = { createAuthRepository };
