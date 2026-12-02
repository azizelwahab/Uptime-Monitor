const express = require('express');
const { z } = require('zod');
const { authenticate } = require('../middleware/authenticate');
const { HttpError } = require('../middleware/errors');
const { validateBody } = require('../validators/auth');
const { pagination, monitorId } = require('../validators/monitors');
const { validateMonitorTarget } = require('../services/monitorTarget');

const destination = z.string().trim().min(1).max(2048);
const create = z.strictObject({
  kind: z.enum(['email', 'webhook']),
  destination,
  enabled: z.boolean().default(true),
});
const update = z
  .strictObject({
    destination: destination.optional(),
    enabled: z.boolean().optional(),
    rotateSecret: z.literal(true).optional(),
  })
  .refine((value) => Object.keys(value).length > 0);
const missing = () =>
  new HttpError(404, 'ALERT_CHANNEL_NOT_FOUND', 'Alert channel not found');

function idFor(req) {
  const id = monitorId.safeParse(req.params.id);
  if (!id.success) throw missing();
  return id.data;
}

async function write(operation) {
  try {
    return await operation();
  } catch (error) {
    if (error.code === '23505')
      throw new HttpError(
        409,
        'DUPLICATE_CHANNEL',
        'Alert channel already exists',
      );
    throw error;
  }
}

function createAlertChannelRouter({
  repository,
  verifyAccess,
  validateTarget = validateMonitorTarget,
}) {
  const router = express.Router();
  const json = express.json({ limit: '8kb', inflate: false });
  router.use(authenticate(verifyAccess));
  router.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
  });

  async function validate(kind, value) {
    if (kind === 'webhook') {
      if (URL.parse(value)?.search)
        throw new HttpError(
          400,
          'INVALID_CHANNEL',
          'Webhook destinations cannot include a query string',
        );
      return validateTarget(value);
    }
    const result = z.email().safeParse(value);
    if (!result.success || value.length > 254)
      throw new HttpError(400, 'INVALID_CHANNEL', 'Invalid email destination');
    return result.data.toLowerCase();
  }

  router.post('/', json, validateBody(create), async (req, res) => {
    const input = {
      ...req.body,
      destination: await validate(req.body.kind, req.body.destination),
    };
    const channel = await write(() => repository.create(req.userId, input));
    res.status(201).json({ channel });
  });
  router.get('/', async (req, res) => {
    const result = pagination.safeParse(req.query);
    if (!result.success)
      throw new HttpError(400, 'INVALID_REQUEST', 'Invalid pagination');
    const { limit, offset } = result.data;
    const channels = await repository.list(req.userId, limit, offset);
    res.json({
      channels: channels.slice(0, limit),
      nextOffset:
        channels.length > limit && offset + limit <= 10000
          ? offset + limit
          : null,
    });
  });
  router.get('/:id', async (req, res) => {
    const channel = await repository.get(req.userId, idFor(req));
    if (!channel) throw missing();
    res.json({ channel });
  });
  router.patch('/:id', json, validateBody(update), async (req, res) => {
    const id = idFor(req);
    const current = await repository.get(req.userId, id);
    if (!current) throw missing();
    if (req.body.destination !== undefined)
      req.body.destination = await validate(current.kind, req.body.destination);
    const channel = await write(() =>
      repository.update(req.userId, id, req.body),
    );
    if (!channel) throw missing();
    res.json({ channel });
  });
  router.delete('/:id', async (req, res) => {
    if (!(await repository.remove(req.userId, idFor(req)))) throw missing();
    res.status(204).end();
  });
  return router;
}
module.exports = { createAlertChannelRouter };
