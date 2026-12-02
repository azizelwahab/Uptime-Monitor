const { rmSync } = require('node:fs');
const { parseEnv } = require('./config/env');
const { createPool } = require('./config/postgres');
const { createRedis } = require('./config/redis');
const { ensureHealthSchedule } = require('./queues/health');
const { startHealthWorker, heartbeatFile } = require('./workers/health');
const {
  openMonitorQueue,
  createMonitorScheduler,
  startSchedulerReconciliation,
} = require('./queues/monitors');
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
  const pool = createPool(config);
  const producer = createRedis(config, { producer: true });
  const queue = openMonitorQueue(producer);
  let stopReconciliation;
  const beginReconciliation = () => {
    stopReconciliation = startSchedulerReconciliation(
      createMonitorScheduler(pool, queue, producer),
    );
  };
  producer.once('ready', beginReconciliation);

  const close = async () => {
    try {
      producer.off('ready', beginReconciliation);
      await Promise.all([worker.close(), stopReconciliation?.()]);
      await queue.close();
      await pool.end();
      rmSync(heartbeatFile, { force: true });
    } catch (error) {
      logger.error('worker.shutdown', error);
      process.exitCode = 1;
    } finally {
      connection.disconnect();
      producer.disconnect();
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
