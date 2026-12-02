const { z } = require('zod');

function monitorSchemas(config) {
  const fields = z.strictObject({
    name: z.string().trim().min(1).max(100),
    url: z.string().max(2048),
    intervalSeconds: z
      .number()
      .int()
      .min(config.MIN_CHECK_INTERVAL_SECONDS)
      .max(86400),
    timeoutMs: z.number().int().min(1).max(120000),
    expectedStatus: z.number().int().min(200).max(599),
  });
  const create = fields.extend({
    timeoutMs: fields.shape.timeoutMs.default(config.HTTP_TIMEOUT_MS),
    expectedStatus: fields.shape.expectedStatus.default(200),
  });
  return {
    create,
    patch: fields.partial().refine((value) => Object.keys(value).length > 0),
  };
}

const queryInteger = (max) =>
  z
    .string()
    .regex(/^\d{1,5}$/)
    .transform(Number)
    .pipe(z.number().int().min(0).max(max));
const pagination = z.strictObject({
  limit: queryInteger(100)
    .refine((n) => n > 0)
    .default(20),
  offset: queryInteger(10000).default(0),
});
const monitorId = z.uuid();

module.exports = { monitorSchemas, pagination, monitorId };
