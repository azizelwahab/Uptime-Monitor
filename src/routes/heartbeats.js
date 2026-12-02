const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { z } = require('zod');
const { authenticate } = require('../middleware/authenticate');
const { HttpError } = require('../middleware/errors');
const { validateBody } = require('../validators/auth');
const { monitorId } = require('../validators/monitors');
const logger = require('../utils/logger');

const missing = () =>
  new HttpError(404, 'MONITOR_NOT_FOUND', 'Monitor not found');
function idFor(req) {
  const id = monitorId.safeParse(req.params.id);
  if (!id.success) throw missing();
  return id.data;
}

function createHeartbeatRouters({
  verifyAccess,
  repository,
  scheduler,
  dispatchAlert,
  config,
}) {
  const inbound = express.Router();
  const management = express.Router();
  const fields = z.strictObject({
    name: z.string().trim().min(1).max(100),
    intervalSeconds: z
      .number()
      .int()
      .min(config.MIN_CHECK_INTERVAL_SECONDS)
      .max(86400),
    graceSeconds: z.number().int().min(0).max(86400),
  });
  const patch = fields
    .partial()
    .refine((value) => Object.keys(value).length > 0);
  const json = express.json({ limit: '8kb', inflate: false });
  const auth = authenticate(verifyAccess);
  const noStore = (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  };

  async function sync(id) {
    try {
      await scheduler.sync(id);
      return 'synced';
    } catch (error) {
      logger.error('heartbeat.schedule_pending', error);
      return 'pending';
    }
  }

  management.post(
    '/heartbeat',
    auth,
    noStore,
    json,
    validateBody(fields),
    async (req, res) => {
      const result = await repository.create(req.userId, req.body);
      res
        .status(201)
        .json({ ...result, schedulerSync: await sync(result.monitor.id) });
    },
  );
  management.patch(
    '/:id/heartbeat',
    auth,
    noStore,
    json,
    validateBody(patch),
    async (req, res) => {
      const monitor = await repository.update(req.userId, idFor(req), req.body);
      if (!monitor) throw missing();
      res.json({ monitor, schedulerSync: await sync(monitor.id) });
    },
  );
  management.post('/:id/heartbeat/rotate', auth, noStore, async (req, res) => {
    const heartbeatToken = await repository.rotate(req.userId, idFor(req));
    if (!heartbeatToken) throw missing();
    res.json({ heartbeatToken });
  });

  const limiter = rateLimit({
    windowMs: 60000,
    limit: 120,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, _res, next) =>
      next(new HttpError(429, 'RATE_LIMITED', 'Too many heartbeat requests')),
  });
  inbound.post('/:id', limiter, async (req, res) => {
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(
      req.get('Authorization') ?? '',
    )?.[1];
    const id = monitorId.safeParse(req.params.id);
    const transition =
      token && id.success && (await repository.receive(id.data, token));
    if (!transition)
      throw new HttpError(
        401,
        'INVALID_HEARTBEAT_TOKEN',
        'Invalid heartbeat credentials',
      );
    if (transition.incident) {
      try {
        await dispatchAlert(transition);
      } catch (error) {
        // The heartbeat committed. The incident-to-queue crash gap also applies here.
        logger.error('heartbeat.alert_enqueue_failed', error);
      }
    }
    res.status(204).end();
  });

  return { inbound, management };
}

module.exports = { createHeartbeatRouters };
