const express = require('express');
const { authenticate } = require('../middleware/authenticate');
const { HttpError } = require('../middleware/errors');
const { validateBody } = require('../validators/auth');
const {
  monitorSchemas,
  pagination,
  monitorId,
} = require('../validators/monitors');
const { validateMonitorTarget } = require('../services/monitorTarget');
const logger = require('../utils/logger');

function missing() {
  return new HttpError(404, 'MONITOR_NOT_FOUND', 'Monitor not found');
}

function idFor(request) {
  const parsed = monitorId.safeParse(request.params.id);
  if (!parsed.success) throw missing();
  return parsed.data;
}

function createMonitorRouter({
  verifyAccess,
  repository,
  scheduler,
  config,
  validateTarget = validateMonitorTarget,
}) {
  const router = express.Router();
  const schema = monitorSchemas(config);
  const json = express.json({ limit: '8kb', inflate: false });
  router.use(authenticate(verifyAccess));

  async function schedulerSync(id) {
    try {
      await scheduler.sync(id);
      return 'synced';
    } catch (error) {
      logger.error('monitor.schedule_pending', error);
      return 'pending';
    }
  }

  router.post(
    '/',
    json,
    validateBody(schema.create),
    async (request, response) => {
      const url = await validateTarget(request.body.url);
      const monitor = await repository.create(request.userId, {
        ...request.body,
        url,
      });
      response
        .status(201)
        .json({ monitor, schedulerSync: await schedulerSync(monitor.id) });
    },
  );

  router.get('/', async (request, response) => {
    const page = pagination.safeParse(request.query);
    if (!page.success)
      throw new HttpError(400, 'INVALID_REQUEST', 'Invalid pagination');
    response.json(await repository.list(request.userId, page.data));
  });

  router.get('/:id', async (request, response) => {
    const monitor = await repository.get(request.userId, idFor(request));
    if (!monitor) throw missing();
    response.json({ monitor });
  });

  router.patch(
    '/:id',
    json,
    validateBody(schema.patch),
    async (request, response) => {
      const id = idFor(request);
      if (request.body.url !== undefined) {
        // Scope the lookup before resolving a new target for this resource.
        if (!(await repository.get(request.userId, id))) throw missing();
        request.body.url = await validateTarget(request.body.url);
      }
      const monitor = await repository.update(request.userId, id, request.body);
      if (!monitor) throw missing();
      response.json({ monitor, schedulerSync: await schedulerSync(id) });
    },
  );

  router.delete('/:id', async (request, response) => {
    const id = idFor(request);
    if (!(await repository.remove(request.userId, id))) throw missing();
    response.json({ deleted: true, schedulerSync: await schedulerSync(id) });
  });

  return router;
}

module.exports = { createMonitorRouter };
