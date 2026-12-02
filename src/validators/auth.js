const { z } = require('zod');
const { HttpError } = require('../middleware/errors');

const email = z
  .string()
  .trim()
  .max(254)
  .pipe(z.email())
  .transform((value) => value.toLowerCase());
const password = (min) =>
  z
    .string()
    .min(min)
    .max(72)
    .refine(
      (value) => value.isWellFormed() && Buffer.byteLength(value, 'utf8') <= 72,
    );
const credentials = (min) => z.strictObject({ email, password: password(min) });

const registration = credentials(12);
const login = credentials(1);
const session = z.strictObject({
  refreshToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

function validateBody(schema) {
  return (request, _response, next) => {
    const result = schema.safeParse(request.body);
    if (!result.success)
      return next(
        new HttpError(400, 'INVALID_REQUEST', 'Invalid request body'),
      );
    request.body = result.data;
    next();
  };
}

module.exports = { registration, login, session, validateBody };
