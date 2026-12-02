const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { parseEnv: parseDotEnv } = require('node:util');
const { parseEnv } = require('../../src/config/env');

const sample = parseDotEnv(
  readFileSync(join(__dirname, '..', '..', '.env.example'), 'utf8'),
);

test('the sample produces typed, immutable configuration', () => {
  const config = parseEnv(sample);
  expect(config).toMatchObject({
    PORT: 3000,
    HOST: '127.0.0.1',
    SMTP_SECURE: false,
    HTTP_TIMEOUT_MS: 10000,
  });
  expect(Object.isFrozen(config)).toBe(true);
});

test.each([
  ['DATABASE_URL', 'https://invalid.test'],
  ['MONGODB_URL', 'mongodb:///'],
  ['REDIS_URL', 'file:///tmp/redis'],
  ['PORT', '65536'],
  ['SMTP_SECURE', 'maybe'],
  ['SMTP_FROM', 'invalid'],
  ['HTTP_TIMEOUT_MS', '0'],
  ['MAX_MONITORS_PER_USER', ''],
  ['MIN_CHECK_INTERVAL_SECONDS', '1.5'],
  ['JWT_EXPIRES_SECONDS', '0'],
  ['JWT_EXPIRES_SECONDS', '901'],
  ['REFRESH_TOKEN_EXPIRES_SECONDS', '0'],
])('rejects invalid %s and reports the field', (field, value) => {
  expect(() => parseEnv({ ...sample, [field]: value })).toThrow(field);
});

test.each([sample.JWT_SECRET, 'a'.repeat(64), 'my super secret jwt password'])(
  'rejects insecure production secrets',
  (secret) => {
    expect(() =>
      parseEnv({ ...sample, NODE_ENV: 'production', JWT_SECRET: secret }),
    ).toThrow('JWT_SECRET');
  },
);

test.each(['hex', 'base64url'])(
  'accepts a generated production key encoded as %s',
  (encoding) => {
    expect(() =>
      parseEnv({
        ...sample,
        NODE_ENV: 'production',
        JWT_SECRET: randomBytes(32).toString(encoding),
      }),
    ).not.toThrow();
  },
);
