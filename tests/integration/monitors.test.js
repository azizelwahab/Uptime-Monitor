const { randomUUID } = require('node:crypto');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const { Pool } = require('pg');
const { Queue } = require('bullmq');
const request = require('supertest');
const { parseEnv } = require('../../src/config/env');
const { createRedis } = require('../../src/config/redis');
const { createApp } = require('../../src/app');
const { createMonitorRepository } = require('../../src/repositories/monitors');
const {
  createAlertChannelRepository,
} = require('../../src/repositories/alertChannels');
const { validateMonitorTarget } = require('../../src/services/monitorTarget');
const {
  createMonitorScheduler,
  schedulerId,
  queueName,
  loadScheduledMonitor,
} = require('../../src/queues/monitors');

const base = '/api/v1/monitors';
const config = { MIN_CHECK_INTERVAL_SECONDS: 10, HTTP_TIMEOUT_MS: 1000 };
const input = {
  name: 'Portfolio',
  url: 'https://8.8.8.8/',
  intervalSeconds: 30,
};
const schema = 'monitor_test_' + randomUUID().replaceAll('-', '');
let admin, pool, redis, queue, scheduler, owner, other, api;

function client(schedule = scheduler) {
  const verifyAccess = (token) => (token === 'owner' ? owner : other);
  return request(
    createApp({
      checkReadiness: async () => {},
      alertChannels: {
        verifyAccess,
        repository: createAlertChannelRepository(pool, 2),
      },
      monitors: {
        verifyAccess,
        config,
        scheduler: schedule,
        repository: createMonitorRepository(pool, 2),
        validateTarget: (url) =>
          validateMonitorTarget(url, (_host, _options, callback) =>
            callback(null, [{ address: '127.0.0.1', family: 4 }]),
          ),
      },
    }),
  );
}

beforeAll(async () => {
  const env = parseEnv();
  const database = new URL(env.DATABASE_URL);
  const redisUrl = new URL(env.REDIS_URL);
  if (
    !['127.0.0.1', 'localhost', 'postgres', '[::1]'].includes(
      database.hostname,
    ) ||
    database.search ||
    !['127.0.0.1', 'localhost', 'redis', '[::1]'].includes(redisUrl.hostname)
  )
    throw new Error('Use local test services');
  admin = new Pool({ connectionString: env.DATABASE_URL });
  await admin.query('CREATE SCHEMA ' + schema);
  pool = new Pool({
    connectionString: env.DATABASE_URL,
    options: '-c search_path=' + schema,
  });
  const directory = join(__dirname, '..', '..', 'migrations');
  for (const file of readdirSync(directory)
    .filter((name) => name.endsWith('.sql'))
    .sort()) {
    await pool.query(readFileSync(join(directory, file), 'utf8'));
  }
  redis = createRedis(env);
  queue = new Queue(queueName, { connection: redis, prefix: schema });
  await queue.waitUntilReady();
  scheduler = createMonitorScheduler(pool, queue);
});
beforeEach(async () => {
  const { rows } = await pool.query(
    "INSERT INTO users (email, password_hash) VALUES ($1, 'fixture'), ($2, 'fixture') RETURNING id",
    [randomUUID() + '@example.test', randomUUID() + '@example.test'],
  );
  [owner, other] = rows.map(({ id }) => id);
  api = client();
});
afterEach(async () => {
  if (owner && other)
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [
      [owner, other],
    ]);
  await scheduler?.reconcile();
});
afterAll(async () => {
  try {
    if (queue) {
      try {
        await queue.obliterate({ force: true });
      } finally {
        await queue.close();
      }
    }
  } finally {
    redis?.disconnect();
    await pool?.end();
    if (admin) {
      try {
        await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      } finally {
        await admin.end();
      }
    }
  }
});

const auth = (req, token = 'owner') =>
  req.set('Authorization', 'Bearer ' + token);
async function create(data = input) {
  const response = await auth(api.post(base)).send(data).expect(201);
  expect(response.body.schedulerSync).toBe('synced');
  return response.body.monitor;
}

test('performs authenticated CRUD, preserves unknown status and bounds pagination', async () => {
  await api.get(base).expect(401);
  const monitor = await create();
  expect(monitor).toMatchObject({
    ...input,
    timeoutMs: 1000,
    expectedStatus: 200,
    status: 'unknown',
    createdAt: expect.any(String),
    updatedAt: expect.any(String),
  });
  const second = await create({ ...input, name: 'Second' });
  const page = await auth(api.get(base)).query({ limit: 1 }).expect(200);
  expect(page.body).toEqual({ monitors: [second], nextOffset: 1 });
  const next = await auth(api.get(base))
    .query({ limit: 1, offset: 1 })
    .expect(200);
  expect(next.body).toEqual({ monitors: [monitor], nextOffset: null });
  await auth(api.get(base)).query({ limit: 101 }).expect(400);
  await auth(api.get(base + '/' + monitor.id)).expect(200, { monitor });
  const update = await auth(api.patch(base + '/' + monitor.id))
    .send({ name: 'Renamed' })
    .expect(200);
  expect(update.body.monitor.name).toBe('Renamed');
  await auth(api.delete(base + '/' + monitor.id)).expect(200, {
    deleted: true,
    schedulerSync: 'synced',
  });
  await auth(api.get(base + '/' + monitor.id)).expect(404);
});

test('isolates list, read, update and delete by authenticated owner', async () => {
  const monitor = await create();
  const path = base + '/' + monitor.id;
  await auth(api.get(base), 'other').expect(200, {
    monitors: [],
    nextOffset: null,
  });
  await auth(api.get(path), 'other').expect(404);
  await auth(api.patch(path), 'other')
    .send({ url: 'http://never-resolve.test/' })
    .expect(404);
  await auth(api.delete(path), 'other').expect(404);
  await auth(api.get(path)).expect(200);
});

test.each([
  { url: 'ftp://8.8.8.8/' },
  { url: 'https://secret:secret@8.8.8.8/' },
  { url: 'http://127.0.0.1/' },
  { url: 'https://[::ffff:127.0.0.1]' },
  { url: 'https://private-dns.test/' },
  { name: 'a'.repeat(101) },
  { intervalSeconds: 9 },
  { timeoutMs: 30000 },
  { expectedStatus: 600 },
  { status: 'up' },
])('rejects unsafe or invalid configuration %j', async (patch) => {
  await auth(api.post(base))
    .send({ ...input, ...patch })
    .expect(400);
});

test('concurrent creates cannot overrun the SQL-serialized monitor limit', async () => {
  const results = await Promise.all(
    Array.from({ length: 4 }, () => auth(api.post(base)).send(input)),
  );
  expect(results.map(({ status }) => status).sort()).toEqual([
    201, 201, 409, 409,
  ]);
  expect(await queue.getJobSchedulersCount()).toBe(2);
});

test('upserts the latest configuration, preserves a stable scheduler, and ignores stale and deleted jobs', async () => {
  const monitor = await create();
  const key = schedulerId(monitor.id);
  let state = await queue.getJobScheduler(key);
  expect(state).toMatchObject({
    every: 30000,
    template: { data: { monitorId: monitor.id, revision: 1 } },
  });
  const original = { name: state.name, data: state.template.data };
  expect(await loadScheduledMonitor(pool, original)).toMatchObject({
    id: monitor.id,
  });
  await scheduler.reconcile();
  expect((await queue.getJobScheduler(key)).next).toBe(state.next);
  const path = base + '/' + monitor.id;
  await auth(api.patch(path)).send({ intervalSeconds: 45 }).expect(200);
  state = await queue.getJobScheduler(key);
  expect(state).toMatchObject({
    every: 45000,
    template: { data: { revision: 2 } },
  });
  expect(await loadScheduledMonitor(pool, original)).toBeNull();
  const current = { name: state.name, data: state.template.data };
  await auth(api.delete(path)).expect(200);
  expect(await loadScheduledMonitor(pool, current)).toBeNull();
  expect(await queue.getJobScheduler(key)).toBeUndefined();
});

test('concurrent partial updates merge locked SQL state and synchronize the final revision', async () => {
  const monitor = await create();
  const path = base + '/' + monitor.id;
  await Promise.all([
    auth(api.patch(path)).send({ intervalSeconds: 40 }).expect(200),
    auth(api.patch(path)).send({ timeoutMs: 2000 }).expect(200),
  ]);
  const response = await auth(api.get(path)).expect(200);
  expect(response.body.monitor).toMatchObject({
    intervalSeconds: 40,
    timeoutMs: 2000,
  });
  expect(await queue.getJobScheduler(schedulerId(monitor.id))).toMatchObject({
    every: 40000,
    template: { data: { revision: 3 } },
  });
});

test('Redis failure preserves the committed CRUD result and reconciliation repairs missing, stale and orphan schedules', async () => {
  const disconnected = createRedis(parseEnv(), { producer: true });
  const unavailableQueue = new Queue(queueName, {
    connection: disconnected,
    prefix: schema,
  });
  await unavailableQueue.waitUntilReady();
  disconnected.disconnect();
  await new Promise((resolve) => disconnected.once('end', resolve));
  const offline = client(
    createMonitorScheduler(pool, unavailableQueue, disconnected),
  );
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  let created;
  try {
    created = await auth(offline.post(base)).send(input).expect(201);
  } finally {
    await unavailableQueue.close();
    log.mockRestore();
  }
  expect(created.body.schedulerSync).toBe('pending');
  const existing = created.body.monitor.id;
  await auth(api.get(base + '/' + existing)).expect(200);
  expect(await queue.getJobScheduler(schedulerId(existing))).toBeUndefined();
  await scheduler.reconcile();
  await queue.upsertJobScheduler(
    schedulerId(existing),
    { every: 90000 },
    { name: 'outdated', data: { revision: 99 } },
  );
  const orphan = schedulerId(randomUUID());
  await queue.upsertJobScheduler(
    orphan,
    { every: 90000 },
    { name: 'check-monitor' },
  );
  await queue.upsertJobScheduler(
    'unrelated',
    { every: 90000 },
    { name: 'unrelated' },
  );
  try {
    await scheduler.reconcile();
    expect(await queue.getJobScheduler(schedulerId(existing))).toMatchObject({
      name: 'check-monitor',
      every: 30000,
    });
    expect(await queue.getJobScheduler(orphan)).toBeUndefined();
    expect(await queue.getJobScheduler('unrelated')).toBeDefined();
  } finally {
    await queue.removeJobScheduler('unrelated');
  }
});

test('pause and resume are owner-scoped, idempotent and keep previous health and incidents', async () => {
  const monitor = await create();
  const path = base + '/' + monitor.id;
  const before = await queue.getJobScheduler(schedulerId(monitor.id));
  await pool.query(
    "UPDATE monitors SET status='down',consecutive_failures=3 WHERE id=$1",
    [monitor.id],
  );
  await pool.query(
    'INSERT INTO incidents(monitor_id,opened_at) VALUES($1,now())',
    [monitor.id],
  );
  await auth(api.post(path + '/pause'), 'other').expect(404);
  for (let i = 0; i < 2; i += 1)
    await auth(api.post(path + '/pause')).expect(200);
  await scheduler.reconcile();
  expect(await queue.getJobScheduler(schedulerId(monitor.id))).toBeUndefined();
  expect(
    await loadScheduledMonitor(pool, {
      name: before.name,
      data: before.template.data,
    }),
  ).toBeNull();
  expect((await auth(api.get(path)).expect(200)).body.monitor).toMatchObject({
    enabled: false,
    status: 'down',
  });
  for (let i = 0; i < 2; i += 1)
    await auth(api.post(path + '/resume')).expect(200);
  expect(await queue.getJobScheduler(schedulerId(monitor.id))).toMatchObject({
    template: { data: { revision: 3 } },
  });
  expect(
    (
      await pool.query(
        'SELECT count(*)::int AS count FROM incidents WHERE monitor_id=$1 AND resolved_at IS NULL',
        [monitor.id],
      )
    ).rows[0].count,
  ).toBe(1);
});

test('channel CRUD returns webhook keys once per issuance and isolates tenants', async () => {
  const root = '/api/v1/alert-channels';
  const payload = { kind: 'webhook', destination: 'https://8.8.8.8/notify' };
  const { body } = await auth(api.post(root)).send(payload).expect(201);
  const channel = body.channel;
  expect(channel.signingSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const path = root + '/' + channel.id;
  expect(
    (await auth(api.get(path)).expect(200)).body.channel.signingSecret,
  ).toBeUndefined();
  expect(
    (await auth(api.get(root)).expect(200)).body.channels[0].signingSecret,
  ).toBeUndefined();
  await auth(api.get(path), 'other').expect(404);
  await auth(api.patch(path), 'other').send({ enabled: false }).expect(404);
  await auth(api.delete(path), 'other').expect(404);
  const rotated = await auth(api.patch(path))
    .send({ rotateSecret: true })
    .expect(200);
  expect(rotated.body.channel.signingSecret).not.toBe(channel.signingSecret);
  await auth(api.post(root)).send(payload).expect(409);
  await auth(api.post(root))
    .send({ ...payload, destination: 'http://127.0.0.1/' })
    .expect(400);
  await auth(api.post(root))
    .send({ ...payload, destination: 'https://8.8.8.8/?token=secret' })
    .expect(400);
  await auth(api.post(root))
    .send({ kind: 'email', destination: 'person@example.test' })
    .expect(201);
  await auth(api.post(root))
    .send({ kind: 'email', destination: 'second@example.test' })
    .expect(409);
  await auth(api.delete(path)).expect(204);
});
