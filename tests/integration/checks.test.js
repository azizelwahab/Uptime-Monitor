const { randomUUID, createHmac } = require('node:crypto');
const { spawn } = require('node:child_process');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { setTimeout: sleep } = require('node:timers/promises');
const { Pool } = require('pg');
const { Queue, Worker } = require('bullmq');
const request = require('supertest');
const { parseEnv } = require('../../src/config/env');
const { createRedis } = require('../../src/config/redis');
const { createMongo, ensureCheckIndexes } = require('../../src/config/mongodb');
const { createApp } = require('../../src/app');
const { createMonitorRepository } = require('../../src/repositories/monitors');
const {
  createAlertChannelRepository,
} = require('../../src/repositories/alertChannels');
const { createAuthRepository } = require('../../src/repositories/auth');
const { createAuthService } = require('../../src/services/auth');
const {
  createHeartbeatRepository,
} = require('../../src/repositories/heartbeats');
const {
  hourMs,
  runRollups,
  readAnalytics,
} = require('../../src/repositories/rollups');
const {
  createCheckProcessor,
  probeHttp,
} = require('../../src/services/checks');
const { createAlertDispatcher } = require('../../src/queues/alerts');
const {
  schedulerId,
  queueName,
  createMonitorScheduler,
} = require('../../src/queues/monitors');
const {
  createWorkerMetrics,
  createApiMetrics,
} = require('../../src/services/metrics');
const {
  createEmailProcessor,
  createAlertProcessor,
  createSmtp,
} = require('../../src/workers/alerts');
const { createWebhookProcessor } = require('../../src/workers/webhooks');

const namespace = 'check_test_' + randomUUID().replaceAll('-', '');
const metricKey = namespace + ':metrics';
let config,
  admin,
  pool,
  mongo,
  collection,
  redis,
  checks,
  alerts,
  owner,
  monitor,
  email;
let occurrence = Date.now() - 60000;
const record = async () => {};
const read = async () =>
  (
    await pool.query(
      'SELECT status, consecutive_failures, enabled, revision FROM monitors WHERE id=$1',
      [monitor],
    )
  ).rows[0];
const incidents = async () =>
  (await pool.query('SELECT * FROM incidents WHERE monitor_id=$1', [monitor]))
    .rows;
const fixture = (success) => async () => ({
  success,
  statusCode: success ? 200 : 503,
  failure: success ? null : 'http_status',
  startedAt: new Date(),
  checkedAt: new Date(),
  durationMs: 4,
});
function job(ms = (occurrence += 1000)) {
  const key = schedulerId(monitor);
  return {
    id: 'repeat:' + key + ':' + ms,
    repeatJobKey: key,
    data: { monitorId: monitor, revision: 1 },
    name: 'check-monitor',
    opts: { prevMillis: ms },
  };
}
function processor(probe, overrides = {}) {
  return createCheckProcessor({
    pool,
    collection,
    probe,
    record,
    dispatchAlert: async () => {},
    ...overrides,
  });
}

beforeAll(async () => {
  config = parseEnv();
  for (const [key, alias] of [
    ['DATABASE_URL', 'postgres'],
    ['MONGODB_URL', 'mongo'],
    ['REDIS_URL', 'redis'],
  ]) {
    const url = new URL(config[key]);
    if (
      !['localhost', '127.0.0.1', '[::1]', alias].includes(url.hostname) ||
      url.search
    )
      throw new Error('Local test services required');
  }
  if (!['mailpit', 'localhost', '127.0.0.1'].includes(config.SMTP_HOST))
    throw new Error('Local Mailpit required');
  admin = new Pool({ connectionString: config.DATABASE_URL });
  await admin.query('CREATE SCHEMA ' + namespace);
  pool = new Pool({
    connectionString: config.DATABASE_URL,
    options: '-c search_path=' + namespace,
  });
  const dir = join(__dirname, '..', '..', 'migrations');
  for (const name of readdirSync(dir)
    .filter((x) => x.endsWith('.sql'))
    .sort())
    await pool.query(readFileSync(join(dir, name), 'utf8'));
  mongo = createMongo(config);
  collection = mongo.db(namespace).collection('checks');
  await ensureCheckIndexes(collection);
  redis = createRedis(config);
  checks = new Queue(queueName, { connection: redis, prefix: namespace });
  alerts = new Queue('monitor-alerts', {
    connection: redis,
    prefix: namespace,
  });
  await Promise.all([checks.waitUntilReady(), alerts.waitUntilReady()]);
});
beforeEach(async () => {
  email = randomUUID() + '@example.test';
  ({
    rows: [{ id: owner }],
  } = await pool.query(
    "INSERT INTO users (email,password_hash) VALUES ($1,'test') RETURNING id",
    [email],
  ));
  ({
    rows: [{ id: monitor }],
  } = await pool.query(
    "INSERT INTO monitors (user_id,name,url,interval_seconds,timeout_ms) VALUES ($1,'fixture','http://8.8.8.8/?private=hidden',1,500) RETURNING id",
    [owner],
  ));
});
afterAll(async () => {
  try {
    for (const queue of [checks, alerts]) {
      if (!queue) continue;
      try {
        await queue.obliterate({ force: true });
      } finally {
        await queue.close();
      }
    }
    if (redis) await redis.del(metricKey);
  } finally {
    redis?.disconnect();
    await mongo?.db(namespace).dropDatabase();
    await mongo?.close();
    await pool?.end();
    if (admin) {
      try {
        await admin.query('DROP SCHEMA IF EXISTS ' + namespace + ' CASCADE');
      } finally {
        await admin.end();
      }
    }
  }
});

test('transitions after three failures and resolves exactly one incident on recovery', async () => {
  const dispatched = jest.fn();
  const fail = processor(fixture(false), { dispatchAlert: dispatched });
  const success = processor(fixture(true), { dispatchAlert: dispatched });
  await success(job());
  expect(await read()).toMatchObject({ status: 'up', consecutive_failures: 0 });
  await fail(job());
  expect(await read()).toMatchObject({
    status: 'failing',
    consecutive_failures: 1,
  });
  await success(job());
  expect(dispatched).not.toHaveBeenCalled();
  await fail(job());
  await fail(job());
  expect(await read()).toMatchObject({
    status: 'failing',
    consecutive_failures: 2,
  });
  expect(await incidents()).toHaveLength(0);
  await fail(job());
  await fail(job());
  expect(await read()).toMatchObject({
    status: 'down',
    consecutive_failures: 4,
  });
  expect(await incidents()).toHaveLength(1);
  await success(job());
  expect(await read()).toMatchObject({ status: 'up', consecutive_failures: 0 });
  const [incident] = await incidents();
  expect(incident.resolved_at).toBeInstanceOf(Date);
  const { rows: intents } = await pool.query(
    'SELECT event FROM alert_outbox WHERE incident_id=$1 ORDER BY event',
    [incident.id],
  );
  expect(intents).toEqual([{ event: 'failure' }, { event: 'recovery' }]);
  expect(dispatched.mock.calls.map(([event]) => event.event)).toEqual([
    'failure',
    'recovery',
  ]);
});

test('an outbox insert failure rolls back the HTTP incident and allows replay', async () => {
  const fail = processor(fixture(false));
  await fail(job());
  await fail(job());
  const thirdOccurrence = job();
  await pool.query(
    'ALTER TABLE alert_outbox ADD CONSTRAINT fixture_reject_intent CHECK (false) NOT VALID',
  );
  try {
    await expect(fail(thirdOccurrence)).rejects.toMatchObject({
      code: '23514',
    });
    expect(await incidents()).toHaveLength(0);
    expect(await read()).toMatchObject({
      status: 'failing',
      consecutive_failures: 2,
    });
  } finally {
    await pool.query(
      'ALTER TABLE alert_outbox DROP CONSTRAINT fixture_reject_intent',
    );
  }
  await fail(thirdOccurrence);
  const [incident] = await incidents();
  const { rows } = await pool.query(
    'SELECT event FROM alert_outbox WHERE incident_id=$1',
    [incident.id],
  );
  expect(rows).toEqual([{ event: 'failure' }]);
});

test('concurrent duplicate deliveries use one Mongo result and count only once', async () => {
  const input = job();
  const seen = [];
  let release;
  const ready = new Promise((resolve) => {
    release = resolve;
  });
  const probe = async () => {
    seen.push(1);
    if (seen.length === 2) release();
    await ready;
    return fixture(false)();
  };
  const check = processor(probe);
  await Promise.all([check(input), check(input)]);
  expect(await collection.countDocuments({ monitorId: monitor })).toBe(1);
  expect(await read()).toMatchObject({
    status: 'failing',
    consecutive_failures: 1,
  });
});

test('a PostgreSQL failure after Mongo persistence is retried using canonical telemetry', async () => {
  const input = job();
  const p = {
    query: pool.query.bind(pool),
    connect: async () => {
      throw new Error('database temporarily unavailable');
    },
  };
  await expect(processor(fixture(false), { pool: p })(input)).rejects.toThrow(
    'database temporarily unavailable',
  );
  expect(await collection.countDocuments({ monitorId: monitor })).toBe(1);
  const probe = jest.fn(fixture(true));
  await processor(probe)(input);
  expect(probe).not.toHaveBeenCalled();
  expect(await read()).toMatchObject({
    status: 'failing',
    consecutive_failures: 1,
  });
});

test('out-of-order execution stores older telemetry without overwriting newer state', async () => {
  const older = job();
  await processor(fixture(true))(job());
  await processor(fixture(false))(older);
  expect(await collection.countDocuments({ monitorId: monitor })).toBe(2);
  expect(await read()).toMatchObject({ status: 'up', consecutive_failures: 0 });
});

test.each([
  'DELETE FROM monitors WHERE id=$1',
  'UPDATE monitors SET revision=2 WHERE id=$1',
])(
  'ignores a result if configuration changes in flight with %s',
  async (sql) => {
    await processor(async () => {
      await pool.query(sql, [monitor]);
      return fixture(false)();
    })(job());
    expect(await collection.countDocuments({ monitorId: monitor })).toBe(1);
    const status = await read();
    expect(status?.status ?? 'unknown').toBe('unknown');
    expect(await incidents()).toHaveLength(0);
  },
);

test('simultaneous qualifying failures open one incident and enqueue one event', async () => {
  await pool.query(
    "UPDATE monitors SET status='failing',consecutive_failures=2 WHERE id=$1",
    [monitor],
  );
  const dispatched = jest.fn();
  const fail = processor(fixture(false), { dispatchAlert: dispatched });
  await Promise.all([fail(job()), fail(job())]);
  expect(await incidents()).toHaveLength(1);
  expect(dispatched).toHaveBeenCalledTimes(1);
});

test('checks and incidents require monitor ownership before reading data', async () => {
  const check = job();
  await processor(fixture(false))(check);
  const repository = createMonitorRepository(pool, 5);
  const app = request(
    createApp({
      checkReadiness: async () => {},
      monitors: {
        repository,
        verifyAccess: (token) => (token === 'owner' ? owner : randomUUID()),
        config,
        scheduler: { sync: async () => {} },
        telemetry: collection,
      },
    }),
  );
  for (const path of ['checks', 'incidents']) {
    const route = '/api/v1/monitors/' + monitor + '/' + path;
    await app.get(route).set('Authorization', 'Bearer other').expect(404);
    const response = await app
      .get(route)
      .set('Authorization', 'Bearer owner')
      .expect(200);
    expect(response.body.status).toBe('failing');
    expect(response.body[path]).toHaveLength(path === 'checks' ? 1 : 0);
  }
});

test('worker metrics are aggregated on the protected API endpoint', async () => {
  const track = createWorkerMetrics(redis, metricKey);
  await track('checks_success_total', 42);
  await track('outbox_lease_reclaimed_total', undefined, 2);
  const api = request(
    createApp({
      checkReadiness: async () => {},
      metrics: createApiMetrics(redis, [checks], metricKey, pool),
    }),
  );
  const live = await api
    .get('/health/live')
    .set('X-Request-ID', 'caller-controlled')
    .expect(200);
  const missing = await api.get('/phase5-unknown').expect(404);
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  expect(live.headers['x-request-id']).toMatch(uuid);
  expect(missing.headers['x-request-id']).toMatch(uuid);
  expect(missing.headers['x-request-id']).not.toBe(
    live.headers['x-request-id'],
  );
  const metrics = await api.get('/metrics').expect(200);
  expect(metrics.text).toContain('uptime_checks_success_total 1');
  expect(metrics.text).toContain('uptime_check_duration_ms_sum 42');
  expect(metrics.text).toContain('uptime_http_requests_total 2');
  expect(metrics.text).toContain('uptime_http_responses_4xx_total 1');
  expect(metrics.text).toContain('uptime_outbox_lease_reclaimed_total 2');
  expect(metrics.text).toContain('uptime_outbox_intents{status="pending"}');
  expect(metrics.text).not.toContain(email);
});

test('temporary SMTP failures retry and permanent failures stop', async () => {
  const smtp = {
    sendMail: jest
      .fn()
      .mockRejectedValueOnce({ responseCode: 450 })
      .mockRejectedValueOnce({ responseCode: 550 }),
  };
  const send = createEmailProcessor(smtp, config.SMTP_FROM);
  const payload = { data: { to: email, event: 'failure' } };
  await expect(send(payload)).rejects.toThrow('Temporary SMTP failure');
  await expect(send(payload)).rejects.toMatchObject({
    name: 'UnrecoverableError',
  });
});

test('actual BullMQ scheduling observes a local fixture and delivers one failure and one recovery email', async () => {
  email = randomUUID() + '@example.test';
  const credentials = { email, password: 'local phase one test password' };
  const auth = createAuthService(createAuthRepository(pool), config);
  const api = request(
    createApp({
      checkReadiness: async () => {},
      auth,
      monitors: {
        config: {
          ...config,
          MIN_CHECK_INTERVAL_SECONDS: 1,
          HTTP_TIMEOUT_MS: 500,
        },
        verifyAccess: auth.verifyAccess,
        repository: createMonitorRepository(pool, 5),
        scheduler: createMonitorScheduler(pool, checks),
        telemetry: collection,
      },
    }),
  );
  await api.post('/api/v1/auth/register').send(credentials).expect(201);
  const { body: tokens } = await api
    .post('/api/v1/auth/login')
    .send(credentials)
    .expect(200);
  const authorized = (req) =>
    req.set('Authorization', 'Bearer ' + tokens.accessToken);
  const smtp = createSmtp(config);
  const connection = createRedis(config, { worker: true });
  const mailApi = 'http://' + config.SMTP_HOST + ':8025/api/v1';
  const search = mailApi + '/search?query=' + encodeURIComponent('to:' + email);
  let status = 200;
  const target = createServer((_req, res) => {
    res.writeHead(status);
    res.end();
  }).listen(0, '127.0.0.1');
  await once(target, 'listening');
  const url = 'http://127.0.0.1:' + target.address().port;
  const dispatch = createAlertDispatcher(pool, alerts);
  const dispatchTwice = async (transition) => {
    await dispatch(transition);
    await dispatch(transition);
  };
  const monitorWorker = new Worker(
    queueName,
    processor(
      (current) =>
        probeHttp(current, async () => ({
          statusCode: (await fetch(url)).status,
        })),
      { dispatchAlert: dispatchTwice },
    ),
    { connection, prefix: namespace },
  );
  const emailWorker = new Worker(
    'monitor-alerts',
    createEmailProcessor(smtp, config.SMTP_FROM),
    { connection, prefix: namespace },
  );
  let key;
  async function until(predicate) {
    for (let step = 0; step < 65; step++) {
      if (await predicate()) return;
      await sleep(150);
    }
    throw new Error('Scheduled monitor condition timed out');
  }
  try {
    const { body: created } = await authorized(api.post('/api/v1/monitors'))
      .send({
        name: 'Local fixture',
        url: 'http://8.8.8.8/?private=hidden',
        intervalSeconds: 1,
      })
      .expect(201);
    expect(created.schedulerSync).toBe('synced');
    monitor = created.monitor.id;
    key = schedulerId(monitor);
    expect(await checks.getJobScheduler(key)).toBeDefined();
    await until(async () => (await read()).status === 'up');
    status = 503;
    await until(async () => (await read()).consecutive_failures >= 4);
    expect(await incidents()).toHaveLength(1);
    status = 200;
    await until(
      async () =>
        (await read()).status === 'up' &&
        Boolean((await incidents())[0]?.resolved_at),
    );
    await until(
      async () =>
        (await fetch(search).then((response) => response.json())).total === 2,
    );
    const { messages } = await fetch(search).then((response) =>
      response.json(),
    );
    expect(messages.map((item) => item.Subject).sort()).toEqual([
      'Uptime Monitor failure',
      'Uptime Monitor recovery',
    ]);
    expect((await alerts.getJobCounts('completed')).completed).toBe(2);
    expect(
      await collection.countDocuments({ monitorId: monitor }),
    ).toBeGreaterThanOrEqual(6);
    const path = '/api/v1/monitors/' + monitor;
    const history = await authorized(api.get(path + '/incidents')).expect(200);
    expect(history.body.incidents).toHaveLength(1);
    const telemetry = await authorized(api.get(path + '/checks')).expect(200);
    expect(telemetry.body.checks.length).toBeGreaterThanOrEqual(6);
    const { body: rotated } = await api
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: tokens.refreshToken })
      .expect(200);
    await api
      .post('/api/v1/auth/logout')
      .send({ refreshToken: rotated.refreshToken })
      .expect(204);
  } finally {
    if (key) await checks.removeJobScheduler(key);
    await Promise.all([monitorWorker.close(), emailWorker.close()]);
    connection.disconnect();
    smtp.close();
    target.close();
    await fetch(search, { method: 'DELETE' });
  }
}, 30000);

test('a paused check cannot alter state and valid TLS metadata is scoped to the owner', async () => {
  const repo = createMonitorRepository(pool, 5);
  const expiresAt = new Date(Date.now() + 86400000);
  await processor(async () => ({
    ...(await fixture(true)()),
    certificate: { expiresAt, host: 'example.org' },
  }))(job());
  expect(await repo.get(owner, monitor)).toMatchObject({
    certificateExpiresAt: expiresAt,
    certificateHost: 'example.org',
  });
  expect(await repo.get(randomUUID(), monitor)).toBeUndefined();
  await processor(async () => {
    await repo.setEnabled(owner, monitor, false);
    return fixture(false)();
  })(job());
  expect(await read()).toMatchObject({
    status: 'up',
    enabled: false,
    revision: 2,
  });
  expect(await collection.countDocuments({ monitorId: monitor })).toBe(2);
});

test('a queued webhook retries a local failure with stable signed bytes and skips a rotated destination', async () => {
  const channels = createAlertChannelRepository(pool, 3);
  const channel = await channels.create(owner, {
    kind: 'webhook',
    destination: 'https://8.8.8.8/hook',
    enabled: true,
  });
  const received = [];
  const target = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      received.push({
        body,
        stamp: req.headers['x-uptime-timestamp'],
        signature: req.headers['x-uptime-signature'],
      });
      res.writeHead(received.length === 1 ? 503 : 204);
      res.end();
    });
  }).listen(0, '127.0.0.1');
  await once(target, 'listening');
  const url = 'http://127.0.0.1:' + target.address().port;
  const webhook = createWebhookProcessor(async (_destination, opts) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: opts.headers,
      body: opts.body,
    });
    return { statusCode: res.status };
  });
  const connection = createRedis(config, { worker: true });
  const deliver = createAlertProcessor(pool, null, config.SMTP_FROM, webhook);
  const worker = new Worker('monitor-alerts', deliver, {
    connection,
    prefix: namespace,
  });
  try {
    const check = processor(fixture(false), {
      dispatchAlert: createAlertDispatcher(pool, alerts),
    });
    for (let i = 0; i < 3; i += 1) await check(job());
    for (let i = 0; i < 70 && received.length < 2; i += 1) await sleep(100);
    expect(received).toHaveLength(2);
    expect(received[0].body).toBe(received[1].body);
    const event = JSON.parse(received[0].body);
    expect(event).toMatchObject({ monitorId: monitor, event: 'failure' });
    expect(event.target).not.toContain('?');
    for (const { stamp, body, signature } of received) {
      expect(signature).toBe(
        'v1=' +
          createHmac('sha256', channel.signingSecret)
            .update(stamp + '.' + body)
            .digest('hex'),
      );
    }
    const queued = await alerts.getJob(event.eventId);
    expect(JSON.stringify(queued.data)).not.toContain(channel.signingSecret);
    await channels.update(owner, channel.id, { rotateSecret: true });
    await deliver(queued);
    expect(received).toHaveLength(2);
  } finally {
    await worker.close();
    connection.disconnect();
    target.close();
  }
});

function heartbeatApp(dispatchAlert) {
  const verifyAccess = (token) => (token === 'owner' ? owner : randomUUID());
  const settings = { ...config, MIN_CHECK_INTERVAL_SECONDS: 1 };
  const scheduler = createMonitorScheduler(pool, checks);
  return request(
    createApp({
      checkReadiness: async () => {},
      heartbeats: {
        verifyAccess,
        repository: createHeartbeatRepository(pool, 4),
        config: settings,
        scheduler,
        dispatchAlert,
      },
      monitors: {
        verifyAccess,
        repository: createMonitorRepository(pool, 4),
        config: settings,
        scheduler,
        telemetry: collection,
        analytics: (...args) => readAnalytics(pool, ...args),
      },
    }),
  );
}

test('heartbeat credentials are stored hashed, rotated once, scoped, and checked concurrently', async () => {
  const api = heartbeatApp(async () => {});
  const root = '/api/v1/monitors';
  const { body: created } = await api
    .post(root + '/heartbeat')
    .set('Authorization', 'Bearer owner')
    .send({ name: 'cron', intervalSeconds: 5, graceSeconds: 2 })
    .expect(201);
  const id = created.monitor.id;
  const heartbeat = '/api/v1/heartbeats/' + id;
  const {
    rows: [token],
  } = await pool.query(
    'SELECT heartbeat_token_hash FROM monitors WHERE id=$1',
    [id],
  );
  expect(token.heartbeat_token_hash).toHaveLength(64);
  expect(token.heartbeat_token_hash).not.toBe(created.heartbeatToken);
  expect(await checks.getJobScheduler(schedulerId(id))).toMatchObject({
    every: 5000,
  });
  await api
    .post(heartbeat)
    .set('Authorization', 'Bearer ' + randomUUID())
    .expect(401);
  await api
    .post(root + '/' + id + '/heartbeat/rotate')
    .set('Authorization', 'Bearer other')
    .expect(404);
  const { body: rotated } = await api
    .post(root + '/' + id + '/heartbeat/rotate')
    .set('Authorization', 'Bearer owner')
    .expect(200);
  await api
    .post(heartbeat)
    .set('Authorization', 'Bearer ' + created.heartbeatToken)
    .expect(401);
  await Promise.all(
    Array.from({ length: 4 }, () =>
      api
        .post(heartbeat)
        .set('Authorization', 'Bearer ' + rotated.heartbeatToken)
        .expect(204),
    ),
  );
  const {
    body: { monitor: stored },
  } = await api
    .get(root + '/' + id)
    .set('Authorization', 'Bearer owner')
    .expect(200);
  expect(stored).toMatchObject({
    kind: 'heartbeat',
    status: 'up',
    lastHeartbeatAt: expect.any(String),
  });
  expect(stored.heartbeatToken).toBeUndefined();
  expect(stored.heartbeat_token_hash).toBeUndefined();
  const updated = await api
    .patch(root + '/' + id + '/heartbeat')
    .set('Authorization', 'Bearer owner')
    .send({ intervalSeconds: 6 })
    .expect(200);
  expect(updated.body.monitor.intervalSeconds).toBe(6);
  await api
    .delete(root + '/' + id)
    .set('Authorization', 'Bearer owner')
    .expect(200);
});

test('real watchdog scheduling opens one missed-heartbeat incident and an inbound ping recovers it', async () => {
  const dispatch = jest.fn();
  const api = heartbeatApp(dispatch);
  const connection = createRedis(config, { worker: true });
  const httpMonitor = monitor;
  const worker = new Worker(
    queueName,
    processor(fixture(true), { dispatchAlert: dispatch }),
    { connection, prefix: namespace },
  );
  let id;
  try {
    await createMonitorScheduler(pool, checks).sync(httpMonitor);
    const { body: created } = await api
      .post('/api/v1/monitors/heartbeat')
      .set('Authorization', 'Bearer owner')
      .send({ name: 'watchdog', intervalSeconds: 1, graceSeconds: 1 })
      .expect(201);
    monitor = id = created.monitor.id;
    const {
      rows: [row],
    } = await pool.query(
      'SELECT heartbeat_started_at FROM monitors WHERE id=$1',
      [id],
    );
    expect(await read()).toMatchObject({ status: 'unknown' });
    for (let i = 0; i < 60 && (await read()).consecutive_failures < 2; i += 1)
      await sleep(100);
    expect(await read()).toMatchObject({ status: 'down' });
    const history = await incidents();
    expect(history).toHaveLength(1);
    expect(
      history[0].opened_at - row.heartbeat_started_at,
    ).toBeGreaterThanOrEqual(2000);
    expect(history[0].failure_reason).toBe('heartbeat_missed');
    await api
      .post('/api/v1/heartbeats/' + id)
      .set('Authorization', 'Bearer ' + created.heartbeatToken)
      .expect(204);
    expect(await read()).toMatchObject({
      status: 'up',
      consecutive_failures: 0,
    });
    expect((await incidents())[0].resolved_at).toBeInstanceOf(Date);
    const { rows: intents } = await pool.query(
      'SELECT event FROM alert_outbox WHERE incident_id=$1 ORDER BY event',
      [history[0].id],
    );
    expect(intents).toEqual([{ event: 'failure' }, { event: 'recovery' }]);
    const {
      rows: [http],
    } = await pool.query('SELECT status FROM monitors WHERE id=$1', [
      httpMonitor,
    ]);
    expect(http.status).toBe('up');
    expect(dispatch.mock.calls.map(([item]) => item.event)).toEqual([
      'failure',
      'recovery',
    ]);
  } finally {
    if (id) await checks.removeJobScheduler(schedulerId(id));
    await checks.removeJobScheduler(schedulerId(httpMonitor));
    await worker.close();
    connection.disconnect();
  }
});

test('hourly UTC rollups are idempotent, incorporate late results, and report missing windows honestly', async () => {
  const end = Math.floor(Date.now() / hourMs) * hourMs;
  const start = end - 2 * hourMs;
  const check = processor(fixture(true));
  const event = job(start + 1000);
  await check(event);
  await check(event);
  await Promise.all([
    runRollups(pool, collection),
    runRollups(pool, collection),
  ]);
  let result = await readAnalytics(
    pool,
    owner,
    monitor,
    new Date(start),
    new Date(end),
  );
  expect(result.hours).toHaveLength(1);
  expect(result.hours[0]).toMatchObject({
    hour: new Date(start),
    completed: 1,
    successPercentage: 100,
    averageResponseMs: 4,
  });
  expect(result.summary).toMatchObject({
    observedHours: 1,
    incidentBasedAvailabilityPercentage: null,
  });
  await processor(async () => ({
    ...(await fixture(false)()),
    durationMs: 20,
  }))(job(start + 500));
  await runRollups(pool, collection);
  result = await readAnalytics(
    pool,
    owner,
    monitor,
    new Date(start),
    new Date(end),
  );
  expect(result.hours[0]).toMatchObject({
    completed: 2,
    failed: 1,
    successPercentage: 50,
    averageResponseMs: 12,
    minimumResponseMs: 4,
    maximumResponseMs: 20,
  });
  await runRollups(pool, collection);
  expect(
    await readAnalytics(pool, owner, monitor, new Date(start), new Date(end)),
  ).toEqual(result);
  const empty = await readAnalytics(
    pool,
    owner,
    monitor,
    new Date(start + hourMs),
    new Date(end),
  );
  expect(empty).toMatchObject({
    hours: [],
    summary: {
      completed: 0,
      successPercentage: null,
      incidentBasedAvailabilityPercentage: null,
    },
  });
  const api = heartbeatApp(async () => {});
  const path = '/api/v1/monitors/' + monitor + '/analytics';
  const range = {
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
  };
  await api
    .get(path)
    .query(range)
    .set('Authorization', 'Bearer other')
    .expect(404);
  await api
    .get(path)
    .query({ ...range, start: 'invalid' })
    .set('Authorization', 'Bearer owner')
    .expect(400);
  await api
    .get(path)
    .query({ ...range, start: range.start.replace('.000Z', '.000001Z') })
    .set('Authorization', 'Bearer owner')
    .expect(400);
  const response = await api
    .get(path)
    .query(range)
    .set('Authorization', 'Bearer owner')
    .expect(200);
  expect(response.body.hours[0].completed).toBe(2);
});

test('an abruptly terminated queue worker replays canonical telemetry after its lock expires', async () => {
  const childCode = [
    "const { Worker } = require('bullmq');",
    "const { Pool } = require('pg');",
    "const { createRedis } = require('./src/config/redis');",
    "const { createMongo } = require('./src/config/mongodb');",
    "const { parseEnv } = require('./src/config/env');",
    "const { createCheckProcessor } = require('./src/services/checks');",
    'const config = parseEnv(), namespace = process.env.CHECK_TEST_NAMESPACE;',
    "const db = new Pool({ connectionString: config.DATABASE_URL, options:'-c search_path=' + namespace });",
    'const mongo = createMongo(config), connection = createRedis(config, { worker:true });',
    "const check = createCheckProcessor({ pool:{ query: db.query.bind(db), connect: () => process.exit(17) }, collection:mongo.db(namespace).collection('checks'), record:async()=>{}, dispatchAlert:async()=>{}, probe:async()=>({success:false,statusCode:503,failure:'http_status',durationMs:2,startedAt:new Date(),checkedAt:new Date()}) });",
    "const worker = new Worker('monitor-checks',check,{connection,prefix:namespace+'_crash',lockDuration:400,stalledInterval:200});",
    "worker.on('error',()=>process.exit(18));",
  ].join('\n');
  const key = schedulerId(monitor);
  const child = spawn(process.execPath, ['-e', childCode], {
    stdio: 'ignore',
    env: { ...process.env, CHECK_TEST_NAMESPACE: namespace },
  });
  const exited = once(child, 'exit');
  const connection = createRedis(config, { worker: true });
  const crashQueue = new Queue(queueName, {
    connection: redis,
    prefix: namespace + '_crash',
  });
  let retried;
  try {
    const scheduled = await crashQueue.upsertJobScheduler(
      key,
      { every: 60000 },
      {
        name: 'check-monitor',
        data: { monitorId: monitor, revision: 1 },
      },
    );
    const code = await Promise.race([
      exited,
      sleep(6000, undefined, { ref: false }).then(() => ['timeout']),
    ]);
    expect(code[0]).toBe(17);
    expect(await collection.countDocuments({ monitorId: monitor })).toBe(1);
    expect(await read()).toMatchObject({ status: 'unknown' });
    const probe = jest.fn(fixture(true));
    retried = new Worker(queueName, processor(probe), {
      connection,
      prefix: namespace + '_crash',
      drainDelay: 0.1,
      stalledInterval: 200,
      lockDuration: 400,
    });
    for (let i = 0; i < 70 && (await read()).status === 'unknown'; i += 1)
      await sleep(100);
    expect(await read()).toMatchObject({
      status: 'failing',
      consecutive_failures: 1,
    });
    expect(probe).not.toHaveBeenCalled();
    expect(await collection.countDocuments({ monitorId: monitor })).toBe(1);
    expect(await crashQueue.getJob(scheduled.id)).toBeDefined();
  } finally {
    if (child.exitCode === null) child.kill();
    await crashQueue.removeJobScheduler(key);
    await retried?.close();
    connection.disconnect();
    await crashQueue.obliterate({ force: true });
    await crashQueue.close();
  }
});
