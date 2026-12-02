const { z } = require('zod');

const developmentSecret = 'local-development-only';
const integer = (min, max) =>
  z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().min(min).max(max));
const url = (...protocols) =>
  z.url().refine((value) => {
    const parsed = URL.parse(value);
    return parsed?.hostname && protocols.includes(parsed.protocol);
  }, 'Invalid service URL or protocol');

const schema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: integer(1, 65535).default(3000),
    HOST: z.enum(['127.0.0.1', '0.0.0.0']).default('127.0.0.1'),
    DATABASE_URL: url('postgres:', 'postgresql:'),
    MONGODB_URL: url('mongodb:'),
    MONGODB_DB: z.string().regex(/^[a-zA-Z0-9_-]+$/),
    REDIS_URL: url('redis:', 'rediss:'),
    JWT_SECRET: z.string().trim().min(16),
    JWT_EXPIRES_SECONDS: integer(1, 900).default(900),
    REFRESH_TOKEN_EXPIRES_SECONDS: integer(1, 31536000).default(2592000),
    SMTP_HOST: z.string().trim().min(1),
    SMTP_PORT: integer(1, 65535).default(1025),
    SMTP_SECURE: z.stringbool().default(false),
    SMTP_FROM: z.email(),
    MAX_MONITORS_PER_USER: integer(1, 10000).default(25),
    MAX_ALERT_CHANNELS_PER_USER: integer(1, 100).default(10),
    MIN_CHECK_INTERVAL_SECONDS: integer(1, 86400).default(60),
    HTTP_TIMEOUT_MS: integer(1, 120000).default(10000),
  })
  .superRefine((config, context) => {
    if (config.NODE_ENV !== 'production') return;
    const secret = config.JWT_SECRET;
    // Require a generated 32-byte key encoded as hex or base64url.
    const hex = /^[a-f0-9]{64}$/i.test(secret);
    const base64url =
      /^[A-Za-z0-9_-]{43}$/.test(secret) &&
      Buffer.from(secret, 'base64url').toString('base64url') === secret;
    if (
      secret === developmentSecret ||
      !(hex || base64url) ||
      new Set(secret).size < 10
    ) {
      context.addIssue({
        code: 'custom',
        path: ['JWT_SECRET'],
        message: 'Use a randomly generated 32-byte JWT key',
      });
    }
  });

function parseEnv(input = process.env) {
  const { success, data, error } = schema.safeParse(input);
  if (success) return Object.freeze(data);
  throw new Error(
    'Invalid environment: ' +
      error.issues
        .map((issue) => issue.path.join('.') + ' (' + issue.message + ')')
        .join(', '),
  );
}

module.exports = { parseEnv };
