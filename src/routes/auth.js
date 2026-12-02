const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { authenticate } = require('../middleware/authenticate');
const { HttpError } = require('../middleware/errors');
const {
  registration,
  login,
  session,
  validateBody,
} = require('../validators/auth');

function createAuthRouter(auth, limit = 30) {
  const router = express.Router();
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_request, _response, next) =>
      next(
        new HttpError(429, 'RATE_LIMITED', 'Too many authentication requests'),
      ),
  });
  const json = express.json({ limit: '8kb', inflate: false });
  router.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
  });

  router.post(
    '/register',
    limiter,
    json,
    validateBody(registration),
    async (request, response) => {
      response.status(201).json({ user: await auth.register(request.body) });
    },
  );
  router.post(
    '/login',
    limiter,
    json,
    validateBody(login),
    async (request, response) => {
      response.json(await auth.login(request.body));
    },
  );
  router.post(
    '/refresh',
    limiter,
    json,
    validateBody(session),
    async (request, response) => {
      response.json(await auth.refresh(request.body.refreshToken));
    },
  );
  router.post(
    '/logout',
    limiter,
    json,
    validateBody(session),
    async (request, response) => {
      await auth.logout(request.body.refreshToken);
      response.status(204).end();
    },
  );
  router.get(
    '/me',
    authenticate(auth.verifyAccess),
    async (request, response) => {
      response.json({ user: await auth.profile(request.userId) });
    },
  );

  return router;
}
module.exports = { createAuthRouter };
