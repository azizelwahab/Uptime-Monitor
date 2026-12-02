const { randomUUID } = require('node:crypto');
const { parseEnv } = require('../../src/config/env');
const { createPool } = require('../../src/config/postgres');
const { createMongo, checkResults } = require('../../src/config/mongodb');
const { createReadiness } = require('../../src/services/readiness');
const { appendCheckResult } = require('../../src/repositories/checkResults');
const { migrate } = require('../../scripts/migrate');

let config;

beforeAll(() => {
  config = parseEnv();
  const endpoints = [
    [new URL(config.DATABASE_URL).hostname, 'postgres'],
    [new URL(config.MONGODB_URL).hostname, 'mongo'],
    [new URL(config.REDIS_URL).hostname, 'redis'],
    [config.SMTP_HOST, 'mailpit'],
  ];
  if (
    endpoints.some(
      ([host, service]) =>
        !['127.0.0.1', 'localhost', '[::1]', service].includes(host),
    )
  ) {
    throw new Error(
      'Infrastructure tests require local or Compose service addresses',
    );
  }
});

test('PostgreSQL, MongoDB, Redis and Mailpit SMTP respond', async () => {
  const readiness = createReadiness(config);
  try {
    await readiness.check();
  } finally {
    await readiness.close();
  }
});

test('migrations can be applied repeatedly', async () => {
  await migrate(config);
  expect(await migrate(config)).toEqual([]);
});

test('PostgreSQL enforces monitor, incident, user and refresh-token constraints', async () => {
  const pool = createPool(config);
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const email = randomUUID() + '@example.test';
    const user = (
      await client.query(
        'INSERT INTO users(email, password_hash) VALUES ($1, $2) RETURNING id',
        [email, 'test-hash'],
      )
    ).rows[0];
    const monitor = (
      await client.query(
        "INSERT INTO monitors(user_id, url, interval_seconds) VALUES ($1, 'https://example.test', 60) RETURNING id, status, consecutive_failures",
        [user.id],
      )
    ).rows[0];
    expect(monitor).toMatchObject({
      status: 'unknown',
      consecutive_failures: 0,
    });
    await client.query(
      'INSERT INTO incidents(monitor_id, opened_at) VALUES ($1, now())',
      [monitor.id],
    );

    async function rejectsSql(sql, params, code) {
      await client.query('SAVEPOINT invalid_write');
      await expect(client.query(sql, params)).rejects.toMatchObject({ code });
      await client.query('ROLLBACK TO SAVEPOINT invalid_write');
      await client.query('RELEASE SAVEPOINT invalid_write');
    }

    await rejectsSql(
      "UPDATE monitors SET status = 'degraded' WHERE id = $1",
      [monitor.id],
      '23514',
    );
    await rejectsSql(
      'UPDATE monitors SET consecutive_failures = -1 WHERE id = $1',
      [monitor.id],
      '23514',
    );
    await rejectsSql(
      "UPDATE monitors SET last_check_id = 'id' WHERE id = $1",
      [monitor.id],
      '23514',
    );
    await rejectsSql(
      'INSERT INTO incidents(monitor_id, opened_at) VALUES ($1, now())',
      [monitor.id],
      '23505',
    );
    await rejectsSql(
      'INSERT INTO incidents(monitor_id, opened_at) VALUES ($1, now())',
      [randomUUID()],
      '23503',
    );
    await rejectsSql(
      "INSERT INTO users(email, password_hash) VALUES ($1, 'duplicate')",
      [email.toUpperCase()],
      '23505',
    );
    await rejectsSql(
      'INSERT INTO refresh_tokens(user_id, family_id, token_hash, expires_at) VALUES ($1, $2, $3, now())',
      [user.id, randomUUID(), randomUUID()],
      '23514',
    );
    await rejectsSql(
      "INSERT INTO alert_channels(user_id, kind, destination) VALUES ($1, 'invalid', 'dest')",
      [user.id],
      '23514',
    );

    await client.query(
      'UPDATE incidents SET resolved_at = now() WHERE monitor_id = $1',
      [monitor.id],
    );
    await client.query(
      'INSERT INTO incidents(monitor_id, opened_at) VALUES ($1, now())',
      [monitor.id],
    );
    const indexes = await client.query(
      "SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND tablename IN ('users', 'refresh_tokens', 'monitors', 'incidents', 'alert_channels')",
    );
    expect(indexes.rows.map(({ indexname }) => indexname)).toEqual(
      expect.arrayContaining([
        'users_email_ci',
        'refresh_tokens_user_family',
        'refresh_tokens_expiry',
        'monitors_user',
        'incidents_monitor_history',
        'incidents_one_open',
      ]),
    );
  } finally {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } finally {
        client.release(true);
      }
    }
    await pool.end();
  }
});

test('MongoDB enforces check deduplication and defines 30-day retention', async () => {
  const mongo = createMongo(config);
  const collection = checkResults(mongo, config);
  const checkId = randomUUID();
  let inserted = false;
  try {
    const indexes = await collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: { checkId: 1 }, unique: true }),
        expect.objectContaining({
          key: { checkedAt: 1 },
          expireAfterSeconds: 2592000,
        }),
      ]),
    );
    const checkedAt = new Date();
    inserted = await appendCheckResult(collection, {
      checkId,
      checkedAt,
      statusCode: 200,
    });
    expect(inserted).toBe(true);
    expect(
      await appendCheckResult(collection, {
        checkId,
        checkedAt,
        statusCode: 500,
      }),
    ).toBe(false);
    expect(await collection.findOne({ checkId })).toMatchObject({
      statusCode: 200,
    });
  } finally {
    try {
      if (inserted) await collection.deleteOne({ checkId });
    } finally {
      await mongo.close();
    }
  }
});
