const { parseEnv } = require('./config/env');
const { createReadiness } = require('./services/readiness');
const { createApp } = require('./app');
const logger = require('./utils/logger');

async function closeServer(server, closeReadiness, graceMs = 5000) {
  const drained = new Promise((resolve) => server.close(resolve));
  // An incomplete HTTP request can otherwise hold the process past Docker's stop deadline.
  const deadline = setTimeout(() => server.closeAllConnections(), graceMs);
  try {
    await drained;
  } finally {
    clearTimeout(deadline);
    await closeReadiness();
  }
}

function start() {
  const config = parseEnv();
  const readiness = createReadiness(config);
  const server = createApp({ checkReadiness: readiness.check }).listen(
    config.PORT,
    config.HOST,
    () => logger.info('api.listening'),
  );
  let closing;
  const close = () => {
    closing ??= closeServer(server, readiness.close).catch((error) => {
      logger.error('api.shutdown', error);
      process.exitCode = 1;
    });
  };
  server.on('error', (error) => {
    logger.error('api.listen', error);
    process.exitCode = 1;
    close();
  });
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}

if (require.main === module) {
  try {
    start();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { closeServer };
