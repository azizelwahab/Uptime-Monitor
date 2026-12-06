const { randomUUID } = require('node:crypto');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const { Pool } = require('pg');
const { parseEnv } = require('../../src/config/env');
const { createRedis } = require('../../src/config/redis');
const {
  createAlertOutboxRepository,
} = require('../../src/repositories/alertOutbox');
const {
  createAlertOutboxDispatcher,
} = require('../../src/services/alertOutboxDispatcher');
const { openAlertQueue } = require('../../src/queues/alerts');

const namespace = 'dispatch_test_' + randomUUID().replaceAll('-', '');
const repo = createAlertOutboxRepository();
let admin, pool, userId, monitorId, incidentId, redis, queue, dispatcher;
const queuePrefix = 'test_' + randomUUID().replaceAll('-', '');

beforeAll(async () => {
  const config = parseEnv();
  const url = new URL(config.DATABASE_URL);
  const redisUrl = new URL(config.REDIS_URL);
  if (
    !['localhost', '127.0.0.1', '[::1]', 'postgres'].includes(url.hostname) ||
    url.search ||
    !['localhost', '127.0.0.1', '[::1]', 'redis'].includes(redisUrl.hostname)
  ) {
    throw new Error('Local PostgreSQL test service required');
  }
  admin = new Pool({ connectionString: config.DATABASE_URL });
  await admin.query('CREATE SCHEMA ' + namespace);
  pool = new Pool({
    connectionString: config.DATABASE_URL,
    options: '-c search_path=' + namespace,
  });
  redis = createRedis(config);
  queue = openAlertQueue(redis, { prefix: queuePrefix });
  dispatcher = createAlertOutboxDispatcher({ pool, queue });
  const dir = join(__dirname, '..', '..', 'migrations');
  for (const name of readdirSync(dir)
    .filter((x) => x.endsWith('.sql'))
    .sort()) {
    await pool.query(readFileSync(join(dir, name), 'utf8'));
  }
});

async function newUser() {
  return (
    await pool.query(
      "INSERT INTO users (email,password_hash) VALUES ($1,'test') RETURNING id",
      [randomUUID() + '@example.test'],
    )
  ).rows[0].id;
}

async function channel(
  owner,
  kind = 'webhook',
  destination = 'https://webhook.example/test',
  enabled = true,
) {
  return (
    await pool.query(
      "INSERT INTO alert_channels (user_id,kind,destination,enabled,signing_secret) VALUES ($1,$2,$3,$4,'fixture-secret') RETURNING id,revision",
      [owner, kind, destination, enabled],
    )
  ).rows[0];
}

beforeEach(async () => {
  await pool.query('DELETE FROM alert_outbox');
  userId = await newUser();
  monitorId = (
    await pool.query(
      "INSERT INTO monitors (user_id,name,url,interval_seconds,timeout_ms) VALUES ($1,'fixture','http://8.8.8.8/?private=hidden',1,500) RETURNING id",
      [userId],
    )
  ).rows[0].id;
  incidentId = (
    await pool.query(
      "INSERT INTO incidents (monitor_id,opened_at,failure_reason) VALUES ($1,now(),'http_status') RETURNING id",
      [monitorId],
    )
  ).rows[0].id;
});

afterAll(async () => {
  try {
    await dispatcher?.stopScheduler();
  } finally {
    redis?.disconnect();
  }
  try {
    await pool?.end();
  } finally {
    if (admin) {
      try {
        await admin.query('DROP SCHEMA IF EXISTS ' + namespace + ' CASCADE');
      } finally {
        await admin.end();
      }
    }
  }
});

const insert = (db = pool, extra = {}) =>
  repo.insertIntent(db, { userId, incidentId, event: 'failure', ...extra });
const makeDue = (id) =>
  pool.query(
    "UPDATE alert_outbox SET next_attempt_at = now() - interval '1 second' WHERE intent_id=$1",
    [id],
  );

test('configured webhook enqueue omits destination/signing secret and uses stable intent ID', async () => {
  const ch = await channel(
    userId,
    'webhook',
    'https://webhook.example/secret/path?key=value',
  );
  const intent = await insert(pool, {
    channelId: ch.id,
    channelRevision: ch.revision,
  });

  const result = await dispatcher.dispatchPass({ batchSize: 10 });

  expect(result.processed).toBe(1);

  const job = await queue.getJob(intent.intent_id);
  expect(job).not.toBeNull();
  expect(job.id).toBe(intent.intent_id);
  expect(job.data.channelId).toBe(ch.id);
  expect(job.data.channelRevision).toBe(ch.revision);
  expect(job.data.userId).toBe(userId);
  expect(job.data.destination).toBeUndefined();
  expect(job.data.signingSecret).toBeUndefined();
  expect(JSON.stringify(job.data)).not.toContain('fixture-secret');
  expect(JSON.stringify(job.data)).not.toContain('webhook.example');
});

test('redelivery of reclaimed intent after lost acknowledgement does not create second job', async () => {
  const ch = await channel(userId, 'webhook', 'https://webhook.example/hook');
  const intent = await insert(pool, {
    channelId: ch.id,
    channelRevision: ch.revision,
  });

  const [claimed] = await repo.claimIntents(pool);
  expect(claimed.intent_id).toBe(intent.intent_id);
  await queue.add('incident-alert', claimed.payload, {
    jobId: intent.intent_id,
  });
  await pool.query(
    "UPDATE alert_outbox SET lease_expires_at = now() - interval '1 second' WHERE intent_id=$1",
    [intent.intent_id],
  );

  expect(await repo.reclaimStaleLeases(pool)).toBe(1);
  await makeDue(intent.intent_id);
  expect((await dispatcher.dispatchPass()).processed).toBe(1);

  const jobs = await queue.getJobs([
    'waiting',
    'active',
    'completed',
    'failed',
  ]);
  const matching = jobs.filter((j) => j.id === intent.intent_id);
  expect(matching).toHaveLength(1);
});

test.each(['deleted', 'revised', 'disabled'])(
  'a %s configured channel never becomes a default email',
  async (change) => {
    const recipient = await channel(userId, 'email', 'fixture@example.test');
    const intent = await insert(pool, {
      channelId: recipient.id,
      channelRevision: recipient.revision,
    });
    const statements = {
      deleted: 'DELETE FROM alert_channels WHERE id=$1',
      revised: 'UPDATE alert_channels SET revision=revision+1 WHERE id=$1',
      disabled: 'UPDATE alert_channels SET enabled=false WHERE id=$1',
    };
    await pool.query(statements[change], [recipient.id]);

    expect((await dispatcher.dispatchPass()).processed).toBe(0);
    expect(await queue.getJob(intent.intent_id)).toBeUndefined();
    const { rows } = await pool.query(
      'SELECT status FROM alert_outbox WHERE intent_id=$1',
      [intent.intent_id],
    );
    expect(rows).toEqual([{ status: 'abandoned' }]);
  },
);

test('a disconnected Redis producer leaves an intent available for retry', async () => {
  const intent = await insert();
  const unavailable = createRedis(parseEnv(), { producer: true });
  const offlineQueue = openAlertQueue(unavailable, { prefix: queuePrefix });
  const offlineDispatcher = createAlertOutboxDispatcher({
    pool,
    queue: offlineQueue,
  });
  try {
    await offlineQueue.waitUntilReady();
    unavailable.disconnect();
    expect((await offlineDispatcher.dispatchPass()).processed).toBe(0);
    const { rows } = await pool.query(
      'SELECT status, attempts FROM alert_outbox WHERE intent_id=$1',
      [intent.intent_id],
    );
    expect(rows).toEqual([{ status: 'pending', attempts: 1 }]);
  } finally {
    await offlineDispatcher.stopScheduler();
    unavailable.disconnect();
  }
  await makeDue(intent.intent_id);
  expect((await dispatcher.dispatchPass()).processed).toBe(1);
  expect((await queue.getJob(intent.intent_id)).data.to).toContain(
    '@example.test',
  );
});
