const express = require('express');

function createApp({ checkReadiness }) {
  const app = express();
  app.disable('x-powered-by');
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
  return app;
}

module.exports = { createApp };
