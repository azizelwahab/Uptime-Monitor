const express = require('express');
const helmet = require('helmet');
const { createAuthRouter } = require('./routes/auth');
const { createMonitorRouter } = require('./routes/monitors');
const { createAlertChannelRouter } = require('./routes/alertChannels');
const { createHeartbeatRouters } = require('./routes/heartbeats');
const { HttpError, handleError } = require('./middleware/errors');
const { requestId } = require('./middleware/requestId');

function createApp({
  checkReadiness,
  auth,
  authLimit,
  monitors,
  alertChannels,
  heartbeats,
  metrics,
  production = false,
}) {
  const app = express();
  app.use(requestId);
  if (metrics) app.use(metrics.measure);
  app.use(
    helmet({
      strictTransportSecurity: production,
      contentSecurityPolicy: {
        directives: { upgradeInsecureRequests: production ? [] : null },
      },
    }),
  );
  app.get('/health/live', (_request, response) =>
    response.json({ status: 'ok' }),
  );
  app.get('/health/ready', async (_request, response) => {
    try {
      await checkReadiness();
      response.json({ status: 'ready' });
    } catch {
      response.status(503).json({ status: 'unavailable' });
    }
  });
  if (auth) app.use('/api/v1/auth', createAuthRouter(auth, authLimit));
  if (heartbeats) {
    const { inbound, management } = createHeartbeatRouters(heartbeats);
    app.use('/api/v1/heartbeats', inbound);
    app.use('/api/v1/monitors', management);
  }
  if (monitors) app.use('/api/v1/monitors', createMonitorRouter(monitors));
  if (alertChannels)
    app.use('/api/v1/alert-channels', createAlertChannelRouter(alertChannels));
  if (metrics) app.get('/metrics', metrics.expose);
  app.use((_request, _response, next) =>
    next(new HttpError(404, 'NOT_FOUND', 'Route not found')),
  );
  app.use(handleError);
  return app;
}

module.exports = { createApp };
