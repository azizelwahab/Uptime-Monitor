const { randomUUID } = require('node:crypto');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const { Pool } = require('pg');
const { parseEnv } = require('../../src/config/env');
const { transaction } = require('../../src/repositories/transaction');
const {
  createAlertOutboxRepository,
} = require('../../src/repositories/alertOutbox');
const { incidentAlertJobId } = require('../../src/utils/checkId');

const namespace = 'outbox_test_' + randomUUID().replaceAll('-', '');
const repo = createAlertOutboxRepository();
let admin, pool, userId, monitorId, incidentId;

beforeAll(async () => {
  const config = parseEnv();
  const url = new URL(config.DATABASE_URL);
  if (
    !['localhost', '127.0.0.1', '[::1]', 'postgres'].includes(url.hostname) ||
    url.search
  ) {
    throw new Error('Local PostgreSQL test service required');
  }
  admin = new Pool({ connectionString: config.DATABASE_URL });
  await admin.query('CREATE SCHEMA ' + namespace);
  pool = new Pool({
    connectionString: config.DATABASE_URL,
    options: '-c search_path=' + namespace,
  });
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

async function channel(owner, enabled = true) {
  return (
    await pool.query(
      "INSERT INTO alert_channels (user_id,kind,destination,enabled) VALUES ($1,'email',$2,$3) RETURNING id,revision",
      [owner, randomUUID() + '@example.test', enabled],
    )
  ).rows[0];
}

beforeEach(async () => {
  // Only this test suite's randomly named schema is affected.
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
const all = async () =>
  (await pool.query('SELECT * FROM alert_outbox ORDER BY event')).rows;
const makeDue = (id) =>
  pool.query(
    "UPDATE alert_outbox SET next_attempt_at = now() - interval '1 second' WHERE intent_id=$1",
    [id],
  );
const expire = (id) =>
  pool.query(
    "UPDATE alert_outbox SET lease_expires_at = now() - interval '1 second' WHERE intent_id=$1",
    [id],
  );

test('commits incident and intent together and rolls both back on failure', async () => {
  await pool.query('DELETE FROM incidents WHERE id=$1', [incidentId]);
  const create = async (db) => {
    const id = (
      await db.query(
        "INSERT INTO incidents (monitor_id,opened_at,failure_reason) VALUES ($1,now(),'http_status') RETURNING id",
        [monitorId],
      )
    ).rows[0].id;
    await insert(db, { incidentId: id });
    return id;
  };
  await expect(
    transaction(pool, async (db) => {
      await create(db);
      throw new Error('forced rollback');
    }),
  ).rejects.toThrow('forced rollback');
  expect(
    (
      await pool.query('SELECT id FROM incidents WHERE monitor_id=$1', [
        monitorId,
      ])
    ).rows,
  ).toHaveLength(0);
  expect(await all()).toHaveLength(0);
  const id = await transaction(pool, create);
  expect(await all()).toHaveLength(1);
  expect((await all())[0].incident_id).toBe(id);
});

test('concurrent duplicate inserts create exactly one intent, with safe metadata', async () => {
  const results = await Promise.all([insert(), insert()]);
  expect(results.filter(Boolean)).toHaveLength(1);
  const rows = await all();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    intent_id: incidentAlertJobId(incidentId, userId, 'failure'),
    channel_id: null,
    payload: { target: 'http://8.8.8.8/' },
  });
  expect(Object.keys(rows[0].payload).sort()).toEqual(
    [
      'event',
      'failure',
      'incidentId',
      'monitorId',
      'name',
      'openedAt',
      'resolvedAt',
      'target',
    ].sort(),
  );
});

test('rejects other-owner incident and channel, and stale revision', async () => {
  const other = await newUser();
  const foreign = await channel(other);
  await expect(insert(pool, { userId: other })).rejects.toThrow('invalid');
  await expect(
    insert(pool, { channelId: foreign.id, channelRevision: foreign.revision }),
  ).rejects.toThrow('invalid');
  const own = await channel(userId);
  await expect(
    insert(pool, { channelId: own.id, channelRevision: own.revision + 1 }),
  ).rejects.toThrow('invalid');
  expect(await all()).toHaveLength(0);
});

test('database composite constraints reject direct cross-user incident assignment', async () => {
  const intent = await insert();
  const other = await newUser();
  await expect(
    pool.query('UPDATE alert_outbox SET user_id=$1 WHERE intent_id=$2', [
      other,
      intent.intent_id,
    ]),
  ).rejects.toMatchObject({ code: '23503' });
});

test('disabled configured channels suppress default email', async () => {
  const disabled = await channel(userId, false);
  await expect(insert()).rejects.toThrow('invalid');
  await expect(
    insert(pool, {
      channelId: disabled.id,
      channelRevision: disabled.revision,
    }),
  ).rejects.toThrow('invalid');
  expect(await all()).toHaveLength(0);
});

test('deleting a configured channel leaves immutable historical recipient identity', async () => {
  const own = await channel(userId);
  const intent = await insert(pool, {
    channelId: own.id,
    channelRevision: own.revision,
  });
  await pool.query('DELETE FROM alert_channels WHERE id=$1', [own.id]);
  expect(await all()).toEqual([
    expect.objectContaining({
      intent_id: intent.intent_id,
      channel_id: own.id,
      channel_revision: own.revision,
    }),
  ]);
});

test('two workers cannot claim the same row and only the current token can complete it', async () => {
  const intent = await insert();
  const results = await Promise.all([
    repo.claimIntents(pool),
    repo.claimIntents(pool),
  ]);
  const claims = results.flat();
  expect(claims).toHaveLength(1);
  expect(claims[0].attempts).toBe(1);
  expect(await repo.markDispatched(pool, intent.intent_id, randomUUID())).toBe(
    false,
  );
  expect(
    await repo.markDispatched(pool, intent.intent_id, claims[0].claim_token),
  ).toBe(true);
  expect(
    await repo.markDispatched(pool, intent.intent_id, claims[0].claim_token),
  ).toBe(false);
  expect((await all())[0].status).toBe('dispatched');
});

test('expired lease is reclaimable and old claim cannot update the new claim', async () => {
  const intent = await insert();
  const [a] = await repo.claimIntents(pool);
  await expire(intent.intent_id);
  expect(await repo.markDispatched(pool, intent.intent_id, a.claim_token)).toBe(
    false,
  );
  expect(await repo.reclaimStaleLeases(pool)).toBe(1);
  expect(await repo.claimIntents(pool)).toEqual([]);
  await makeDue(intent.intent_id);
  const [b] = await repo.claimIntents(pool);
  expect(b.claim_token).not.toBe(a.claim_token);
  expect(b.attempts).toBe(2);
  expect(await repo.markFailed(pool, intent.intent_id, a.claim_token)).toBe(
    false,
  );
  expect(await repo.abandonIntent(pool, intent.intent_id, a.claim_token)).toBe(
    false,
  );
  expect(await repo.markDispatched(pool, intent.intent_id, b.claim_token)).toBe(
    true,
  );
});

test('four attempts exhaust retries, including crash on final claim', async () => {
  const intent = await insert();
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const [claim] = await repo.claimIntents(pool);
    expect(claim.attempts).toBe(attempt);
    if (attempt < 4) {
      expect(
        await repo.markFailed(pool, intent.intent_id, claim.claim_token),
      ).toBe(true);
      const [row] = await all();
      expect(row.status).toBe('pending');
      expect(
        (
          await pool.query(
            'SELECT next_attempt_at > now() AS future FROM alert_outbox WHERE intent_id=$1',
            [intent.intent_id],
          )
        ).rows[0].future,
      ).toBe(true);
      expect(await repo.claimIntents(pool)).toEqual([]);
      await makeDue(intent.intent_id);
    } else {
      await expire(intent.intent_id);
      expect(await repo.reclaimStaleLeases(pool)).toBe(1);
    }
  }
  expect((await all())[0]).toMatchObject({
    status: 'failed',
    attempts: 4,
    claim_token: null,
  });
  expect(await repo.claimIntents(pool)).toEqual([]);
});

test('recovery is not claimed before pending failure for same recipient', async () => {
  const failure = await insert();
  await pool.query('UPDATE incidents SET resolved_at=now() WHERE id=$1', [
    incidentId,
  ]);
  const recovery = await insert(pool, { event: 'recovery' });
  expect(recovery.payload.resolvedAt).not.toBeNull();
  const claims = await repo.claimIntents(pool);
  expect(claims.map((row) => row.intent_id)).toEqual([failure.intent_id]);
  await repo.markDispatched(pool, failure.intent_id, claims[0].claim_token);
  expect((await repo.claimIntents(pool)).map((row) => row.intent_id)).toEqual([
    recovery.intent_id,
  ]);
});
