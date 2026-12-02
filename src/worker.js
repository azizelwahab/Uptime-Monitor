const { rmSync } = require('node:fs');
const { parseEnv } = require('./config/env');
const { createRedis } = require('./config/redis');
const { ensureHealthSchedule } = require('./queues/health');
const { startHealthWorker, heartbeatFile } = require('./workers/health');
const logger = require('./utils/logger');

async function start() {
  const config = parseEnv();
  rmSync(heartbeatFile, { force: true });
  const schedulerConnection = createRedis(config);
  try {
    // Wait for the producer's initial connection before issuing queue commands.
    await new Promise((resolve, reject) => {
      schedulerConnection.once('ready', resolve);
      schedulerConnection.once('error', reject);
    });
    await ensureHealthSchedule(schedulerConnection);
  } finally {
    schedulerConnection.disconnect();
  }
  const connection = createRedis(config, { worker: true });
  const worker = startHealthWorker(connection);
  worker.on('error', (error) => logger.error('worker.error', error));

  const close = async () => {
    try {
      await worker.close();
      rmSync(heartbeatFile, { force: true });
    } catch (error) {
      logger.error('worker.shutdown', error);
      process.exitCode = 1;
    } finally {
      connection.disconnect();
    }
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  logger.info('worker.started');
}

start().catch((error) => {
  if (error.message.startsWith('Invalid environment:'))
    console.error(error.message);
  else logger.error('worker.startup', error);
  process.exitCode = 1;
});
