const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const request = require('supertest');
const { createApp } = require('../../src/app');
const { parseEnv } = require('../../src/config/env');
const { createPool } = require('../../src/config/postgres');
const { createAuthRepository } = require('../../src/repositories/auth');
const { createAuthService } = require('../../src/services/auth');

const endpoint = '/api/v1/auth';
const password = 'a strong local test password';
const hashToken = (token) => createHash('sha256').update(token).digest('hex');
const unknownToken = () => randomBytes(32).toString('base64url');
const jwtOptions = { issuer: 'uptime-monitor', audience: 'uptime-monitor-api' };
let config;
let pool;
let repository;
let api;
const emails = [];

beforeAll(() => {
  config = parseEnv();
  const url = new URL(config.DATABASE_URL);
  if (
    !['127.0.0.1', 'localhost', '[::1]', 'postgres'].includes(url.hostname) ||
    url.search
  ) {
    throw new Error(
      'Authentication integration tests require a local PostgreSQL URL',
    );
  }
  pool = createPool(config);
  repository = createAuthRepository(pool);
});

function appWith(authRepository = repository, authLimit) {
  return request(
    createApp({
      checkReadiness: async () => {},
      auth: createAuthService(authRepository, config),
      authLimit,
    }),
  );
}
beforeEach(() => {
  api = appWith();
});
afterEach(async () => {
  if (emails.length) {
    await pool.query('DELETE FROM users WHERE email = ANY($1::text[])', [
      emails.splice(0),
    ]);
  }
});
afterAll(async () => {
  await pool?.end();
});

function credentials(overrides = {}) {
  const email = randomUUID() + '@example.test';
  emails.push(email);
  return { email, password, ...overrides };
}

async function register(input = credentials()) {
  const response = await api
    .post(endpoint + '/register')
    .send(input)
    .expect(201);
  return response.body.user;
}
async function login(input = credentials()) {
  const user = await register(input);
  const response = await api
    .post(endpoint + '/login')
    .send(input)
    .expect(200);
  return { user, input, ...response.body };
}
const session = (action, refreshToken) =>
  api.post(endpoint + '/' + action).send({ refreshToken });
const profile = (token) =>
  api.get(endpoint + '/me').set('Authorization', 'Bearer ' + token);

test('registration normalizes email, stores a bcrypt hash, and exposes only the profile', async () => {
  const input = credentials();
  const user = await register({
    ...input,
    email: ' ' + input.email.toUpperCase() + ' ',
  });
  expect(user).toEqual({
    id: expect.any(String),
    email: input.email,
    createdAt: expect.any(String),
  });
  const {
    rows: [row],
  } = await pool.query('SELECT password_hash FROM users WHERE id = $1', [
    user.id,
  ]);
  expect(bcrypt.getRounds(row.password_hash)).toBe(12);
  await expect(bcrypt.compare(password, row.password_hash)).resolves.toBe(true);
});

test('the database rejects concurrent case-insensitive duplicate registration', async () => {
  const input = credentials();
  const responses = await Promise.all([
    api.post(endpoint + '/register').send(input),
    api
      .post(endpoint + '/register')
      .send({ ...input, email: input.email.toUpperCase() }),
  ]);
  expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
  expect(responses.find((r) => r.status === 409).body.error.code).toBe(
    'EMAIL_IN_USE',
  );
});

test('accepts exactly 72 UTF-8 bytes and rejects overlong registration and login passwords', async () => {
  const input = credentials({ password: 'é'.repeat(36) });
  await register(input);
  await api
    .post(endpoint + '/login')
    .send(input)
    .expect(200);
  for (const action of ['register', 'login']) {
    await api
      .post(endpoint + '/' + action)
      .send({ ...input, password: input.password + 'a' })
      .expect(400);
  }
});

test('request validators reject extra fields, malformed JSON and oversized bodies without reflecting input', async () => {
  const marker = 'sensitive-test-marker';
  const bad = await api
    .post(endpoint + '/register')
    .send({ ...credentials(), role: marker })
    .expect(400);
  const json = await api
    .post(endpoint + '/login')
    .type('json')
    .send('{"password":"' + marker)
    .expect(400);
  await api
    .post(endpoint + '/login')
    .send({ ...credentials(), password: 'a'.repeat(9000) })
    .expect(413);
  await session('refresh', 'malformed').expect(400);
  for (const response of [bad, json])
    expect(response.text).not.toContain(marker);
});

test('login returns the same error for unknown email and wrong password', async () => {
  const input = credentials();
  await register(input);
  const wrong = await api
    .post(endpoint + '/login')
    .send({ ...input, password: 'wrong' })
    .expect(401);
  const unknown = await api
    .post(endpoint + '/login')
    .send(credentials())
    .expect(401);
  expect(wrong.body).toEqual(unknown.body);
  expect(unknown.body.error.code).toBe('INVALID_CREDENTIALS');
});

test('issues a 15-minute HS256 access JWT and stores only the opaque refresh token hash', async () => {
  const signedIn = await login();
  const decoded = jwt.decode(signedIn.accessToken, { complete: true });
  expect(decoded.header.alg).toBe('HS256');
  expect(decoded.payload).toMatchObject({
    sub: signedIn.user.id,
    iss: jwtOptions.issuer,
    aud: jwtOptions.audience,
  });
  expect(decoded.payload.exp - decoded.payload.iat).toBe(
    config.JWT_EXPIRES_SECONDS,
  );
  expect(decoded.payload.exp - decoded.payload.iat).toBeLessThanOrEqual(900);
  expect(signedIn.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const { rows } = await pool.query(
    'SELECT token_hash FROM refresh_tokens WHERE user_id = $1',
    [signedIn.user.id],
  );
  expect(rows).toEqual([{ token_hash: hashToken(signedIn.refreshToken) }]);
});

test('me derives the profile from the verified subject, never a caller-supplied ID', async () => {
  const first = await login();
  const secondUser = await register();
  const response = await api
    .get(endpoint + '/me')
    .query({ userId: secondUser.id })
    .set('Authorization', 'Bearer ' + first.accessToken)
    .expect(200);
  expect(response.body).toEqual({ user: first.user });
});

test('rejects missing, malformed, expired, wrongly scoped and incorrectly signed access tokens', async () => {
  const { user } = await login();
  await api
    .get(endpoint + '/me')
    .expect(401)
    .expect('WWW-Authenticate', 'Bearer');
  const sign = (options = {}, secret = config.JWT_SECRET) =>
    jwt.sign({}, secret, {
      ...jwtOptions,
      subject: user.id,
      expiresIn: 900,
      ...options,
    });
  const tokens = [
    'not-a-jwt',
    sign({ algorithm: 'HS384' }),
    sign({ expiresIn: -1 }),
    sign({ audience: 'wrong-audience' }),
    sign({ issuer: 'wrong-issuer' }),
    sign({}, 'wrong-secret'),
    jwt.sign({}, config.JWT_SECRET, { ...jwtOptions, subject: user.id }),
    sign({ subject: 'not-a-uuid' }),
    sign({ subject: randomUUID() }),
  ];
  for (const token of tokens) await profile(token).expect(401);
});

test('rotation keeps the family, and replay revokes that family before returning 401', async () => {
  const signedIn = await login();
  const independent = await api
    .post(endpoint + '/login')
    .send(signedIn.input)
    .expect(200);
  const rotated = await session('refresh', signedIn.refreshToken).expect(200);
  expect(rotated.body.refreshToken).not.toBe(signedIn.refreshToken);
  const hashes = [signedIn.refreshToken, rotated.body.refreshToken].map(
    hashToken,
  );
  const rows = async () =>
    (
      await pool.query(
        'SELECT family_id, revoked_at FROM refresh_tokens WHERE token_hash = ANY($1::text[]) ORDER BY created_at',
        [hashes],
      )
    ).rows;
  const before = await rows();
  expect(before).toEqual([
    { family_id: expect.any(String), revoked_at: expect.any(Date) },
    { family_id: before[0].family_id, revoked_at: null },
  ]);
  const replay = await session('refresh', signedIn.refreshToken).expect(401);
  expect(replay.body.error.code).toBe('INVALID_REFRESH_TOKEN');
  expect((await rows()).every((row) => row.revoked_at)).toBe(true);
  await session('refresh', rotated.body.refreshToken).expect(401);
  await session('refresh', independent.body.refreshToken).expect(200);
});

test('concurrent refresh waits on one user lock and commits replay revocation', async () => {
  const signedIn = await login();
  const holder = await pool.connect();
  let attempts;
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [
      signedIn.user.id,
    ]);
    attempts = Promise.all([
      session('refresh', signedIn.refreshToken).then((response) => response),
      session('refresh', signedIn.refreshToken).then((response) => response),
    ]);
    let waiting = 0;
    for (let tries = 0; tries < 50 && waiting < 2; tries += 1) {
      const {
        rows: [row],
      } = await pool.query(
        "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE $1",
        ['SELECT u.id FROM users u JOIN refresh_tokens t%'],
      );
      waiting = row.waiting;
      if (waiting < 2) await sleep(20);
    }
    expect(waiting).toBe(2);
  } finally {
    try {
      await holder.query('ROLLBACK');
    } finally {
      holder.release();
      await attempts;
    }
  }
  const outcomes = await attempts;
  expect(outcomes.map((response) => response.status).sort()).toEqual([
    200, 401,
  ]);
  const successor = outcomes.find((response) => response.status === 200).body
    .refreshToken;
  const {
    rows: [row],
  } = await pool.query(
    'SELECT count(*)::int AS active FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL',
    [signedIn.user.id],
  );
  expect(row.active).toBe(0);
  await session('refresh', successor).expect(401);
});

test('a failed successor insert rolls back the old token revocation and redacts errors', async () => {
  const signedIn = await login();
  const failing = appWith({
    ...repository,
    insertRefresh: async () => {
      throw new Error('private test SQL or credential details');
    },
  });
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const result = await failing
      .post(endpoint + '/refresh')
      .set('X-Request-ID', 'caller-controlled')
      .send({ refreshToken: signedIn.refreshToken })
      .expect(500);
    expect(result.body).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
    });
    const requestId = result.headers['x-request-id'];
    expect(requestId).toMatch(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
    expect(log.mock.calls.map(([line]) => JSON.parse(line))).toEqual([
      {
        level: 'error',
        event: 'http.request_failed',
        name: 'Error',
        requestId,
      },
    ]);
  } finally {
    log.mockRestore();
  }
  await session('refresh', signedIn.refreshToken).expect(200);
});

test('unknown and expired refresh tokens get the same generic error', async () => {
  const signedIn = await login();
  await pool.query(
    "UPDATE refresh_tokens SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' WHERE token_hash = $1",
    [hashToken(signedIn.refreshToken)],
  );
  const expired = await session('refresh', signedIn.refreshToken).expect(401);
  const unknown = await session('refresh', unknownToken()).expect(401);
  expect(expired.body).toEqual(unknown.body);
});

test('logout revokes the family and is idempotent, including for unknown tokens', async () => {
  const signedIn = await login();
  const rotated = await session('refresh', signedIn.refreshToken).expect(200);
  await session('logout', signedIn.refreshToken).expect(204);
  await session('logout', rotated.body.refreshToken).expect(204);
  await session('logout', unknownToken()).expect(204);
  await session('refresh', rotated.body.refreshToken).expect(401);
  await profile(signedIn.accessToken).expect(200);
});

test('a concurrent logout leaves no active successor', async () => {
  const signedIn = await login();
  const [rotation] = await Promise.all([
    session('refresh', signedIn.refreshToken),
    session('logout', signedIn.refreshToken).expect(204),
  ]);
  expect([200, 401]).toContain(rotation.status);
  const {
    rows: [row],
  } = await pool.query(
    'SELECT count(*)::int AS active FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL',
    [signedIn.user.id],
  );
  expect(row.active).toBe(0);
});

test('Helmet and no-store protect auth responses and the limiter shares a budget across auth mutations', async () => {
  const limited = appWith(repository, 2);
  const input = credentials();
  const response = await limited
    .post(endpoint + '/login')
    .send(input)
    .expect(401);
  expect(response.headers).toMatchObject({
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  expect(response.headers['x-powered-by']).toBeUndefined();
  await limited
    .post(endpoint + '/refresh')
    .send({ refreshToken: unknownToken() })
    .expect(401);
  const limit = await limited
    .post(endpoint + '/logout')
    .send({ refreshToken: unknownToken() })
    .expect(429);
  expect(limit.headers['retry-after']).toBeDefined();
  expect(limit.body.error.code).toBe('RATE_LIMITED');
  await limited.get('/health/live').expect(200);
});
