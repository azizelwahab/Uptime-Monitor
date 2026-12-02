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

function pageFor(request) {
  const page = pagination.safeParse(request.query);
  if (!page.success)
    throw new HttpError(400, 'INVALID_REQUEST', 'Invalid pagination');
  return page.data;
}

function createMonitorRouter({
  verifyAccess,
  repository,
  scheduler,
  config,
  telemetry,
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
    response.json(await repository.list(request.userId, pageFor(request)));
  });

  if (telemetry) {
    for (const name of ['checks', 'incidents']) {
      router.get('/:id/' + name, async (request, response) => {
        const id = idFor(request);
        const { limit, offset } = pageFor(request);
        const monitor = await repository.get(request.userId, id);
        if (!monitor) throw missing();
        const rows =
          name === 'checks'
            ? await telemetry
                .find(
                  { monitorId: id },
                  { projection: { _id: 0, revision: 0 } },
                )
                .sort({ scheduledAt: -1, checkId: -1 })
                .skip(offset)
                .limit(limit + 1)
                .toArray()
            : await repository.incidents(request.userId, id, { offset, limit });
        response.json({
          status: monitor.status,
          [name]: rows.slice(0, limit),
          nextOffset:
            rows.length > limit && offset + limit <= 10000
              ? offset + limit
              : null,
        });
      });
    }
  }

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

  for (const [action, enabled] of [
    ['pause', false],
    ['resume', true],
  ]) {
    router.post('/:id/' + action, async (request, response) => {
      const id = idFor(request);
      const monitor = await repository.setEnabled(request.userId, id, enabled);
      if (!monitor) throw missing();
      response.json({ monitor, schedulerSync: await schedulerSync(id) });
    });
  }

  return router;
}

module.exports = { createMonitorRouter };
